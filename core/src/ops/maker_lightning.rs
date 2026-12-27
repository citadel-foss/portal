//! Router Lightning node operations backed by `MakerServer.lightning`.

use std::collections::HashMap;
use std::str::FromStr;
use std::sync::{atomic::Ordering, Arc, RwLock};

use openswap::bitcoin::hashes::sha256;
use openswap::bitcoin::secp256k1::PublicKey;
use openswap::bitcoin::{Address, Amount};
use openswap::lightning::PaymentOutcome;
use openswap::lightning::{
    ChannelId, ChannelState, InvoiceParams, LightningBackend, LightningError, OpenChannelRequest,
};
use openswap::maker::{lightning_handlers::ln_recover_now, MakerServer};
use openswap::wallet::{LnMakerDirection, LnMakerPhase, Wallet};

use crate::error::{AppError, ErrorCode};
use crate::state::{AppState, MakerHandle, MakerRun};
use crate::types::{
    AddressTypeDto, LightningPaymentStatus, MakerPhase, RouterChannelDto,
    RouterLightningBalancesDto, RouterLightningDto, RouterLightningInvoiceDto,
    RouterLightningNodeDto, RouterLightningSwapDto,
};

fn map_ln_error(err: LightningError) -> AppError {
    let message = match err {
        LightningError::Connection(_) => {
            "Could not connect to the Lightning node. Check the node and its settings."
        }
        LightningError::Timeout => {
            "The Lightning node did not respond in time. Check its status before retrying."
        }
        LightningError::InsufficientFunds => {
            return AppError::new(
                ErrorCode::LightningInsufficientFunds,
                "Not enough funds in the Lightning node wallet or channels.",
            )
        }
        LightningError::InvalidResponse(_) => "The Lightning node returned an invalid response.",
        LightningError::InvalidInvoice(_) => "The Lightning node could not use this invoice.",
        _ => "The Lightning node could not complete the request. Check its status before retrying.",
    };
    AppError::new(ErrorCode::LightningNodeError, message)
}

fn invoice_network_matches(network: openswap::bitcoin::Network, invoice: &str) -> bool {
    use openswap::bitcoin::Network;
    match network {
        Network::Testnet | Network::Testnet4 => invoice == "testnet",
        _ => invoice == network.to_string(),
    }
}

fn running_server(
    state: &Arc<AppState>,
    router_id: &str,
    run: Option<&MakerRun>,
) -> Result<(Arc<MakerServer>, bool), AppError> {
    let makers = state.makers.lock()?;
    let entry = makers
        .get(router_id)
        .ok_or_else(|| AppError::maker_not_found(router_id))?;
    let configured = entry
        .settings
        .ldk_server_url
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());
    let server = entry.runtime_of(run)?.server.clone();
    Ok((server, configured))
}

fn lightning_backend(server: &MakerServer) -> Result<Arc<dyn LightningBackend>, AppError> {
    server.lightning.clone().ok_or_else(|| {
        AppError::new(
            ErrorCode::LightningNotConfigured,
            "This router is not connected to its Lightning node.",
        )
    })
}

fn parse_peer(peer: &str) -> Result<(PublicKey, String), AppError> {
    let trimmed = peer.trim();
    let (pubkey_str, address) = trimmed.split_once('@').ok_or_else(|| {
        AppError::new(
            ErrorCode::LightningInvalidPeer,
            "Enter the peer as pubkey@host:port.",
        )
    })?;
    let pubkey = PublicKey::from_str(pubkey_str).map_err(|_| {
        AppError::new(
            ErrorCode::LightningInvalidPeer,
            "The peer public key is not valid.",
        )
    })?;
    let (host, port_str) = address.rsplit_once(':').ok_or_else(|| {
        AppError::new(
            ErrorCode::LightningInvalidPeer,
            "Peer address must include a host and port (host:port).",
        )
    })?;
    if host.trim().is_empty() || port_str.parse::<u16>().is_err() {
        return Err(AppError::new(
            ErrorCode::LightningInvalidPeer,
            "Peer address must include a valid host and port.",
        ));
    }
    Ok((pubkey, address.to_string()))
}

pub async fn get_maker_lightning(
    state: &Arc<AppState>,
    router_id: String,
) -> Result<RouterLightningDto, AppError> {
    let (server, configured) = running_server(state, &router_id, None)?;
    let Some(ln) = server.lightning.clone() else {
        return Ok(RouterLightningDto {
            configured,
            connected: false,
            node: None,
            balances: None,
            can_send: 0,
            can_receive: 0,
            channels: Vec::new(),
            swaps: Vec::new(),
        });
    };

    // Weak, and `server` itself moves into the blocking task: if the router stops meanwhile,
    // the last reference must not drop on this async worker (its LDK backend owns a runtime).
    let polled = Arc::downgrade(&server);
    let mut result = tokio::task::spawn_blocking(move || -> Result<RouterLightningDto, AppError> {
        let info = ln.node_info().map_err(map_ln_error)?;
        let balances = ln.balances().map_err(map_ln_error)?;
        let raw_channels = ln.list_channels().map_err(map_ln_error)?;

        let mut can_send = 0u64;
        let mut can_receive = 0u64;
        let channels = raw_channels
            .into_iter()
            .map(|c| {
                let outbound = c.outbound_capacity_msat / 1000;
                let inbound = c.inbound_capacity_msat / 1000;
                if c.is_usable {
                    can_send = can_send.saturating_add(outbound);
                    can_receive = can_receive.saturating_add(inbound);
                }
                RouterChannelDto {
                    channel_id: c.channel_id,
                    user_channel_id: c.user_channel_id.0,
                    counterparty: c.counterparty.to_string(),
                    capacity: c.value.to_sat(),
                    outbound,
                    inbound,
                    is_outbound: c.is_outbound,
                    confirmations: c.confirmations,
                    state: match c.state {
                        ChannelState::Pending => "pending",
                        ChannelState::Ready => "ready",
                        ChannelState::Closed => "closed",
                        ChannelState::OpenFailed => "open_failed",
                        ChannelState::Unknown => "unknown",
                    }
                    .to_string(),
                    usable: c.is_usable,
                }
            })
            .collect();

        // Redacted projection: `LnMakerSwap` carries private key material and must never cross IPC.
        let mut swaps: Vec<_> = server
            .ln_swaps
            .lock()?
            .iter()
            .map(|(id, swap)| RouterLightningSwapDto {
                id: id.clone(),
                direction: match swap.direction {
                    LnMakerDirection::SwapIn => "in".to_string(),
                    LnMakerDirection::SwapOut => "out".to_string(),
                },
                phase: match swap.phase {
                    LnMakerPhase::InAccepted => "awaiting funding",
                    LnMakerPhase::InPaid => "invoice paid",
                    LnMakerPhase::InSwept => "moving to the router wallet",
                    LnMakerPhase::OutAccepted => "awaiting payment",
                    LnMakerPhase::OutFunded => "awaiting claim",
                }
                .to_string(),
                amount: swap.amount.to_sat(),
                fee: swap.fee.to_sat(),
                locktime: swap.locktime,
                funding_outpoint: swap.funding.map(|(point, _)| point.to_string()),
                funding_height: swap.funding_height,
                authorized_height: swap.authorized_height,
                refund_txid: swap.refund_txid.map(|txid| txid.to_string()),
            })
            .collect();
        swaps.sort_by(|a, b| a.id.cmp(&b.id));

        Ok(RouterLightningDto {
            configured: true,
            connected: true,
            node: Some(RouterLightningNodeDto {
                node_id: info.node_id.to_string(),
                block_height: info.block_height,
            }),
            balances: Some(RouterLightningBalancesDto {
                node_onchain_total: balances.total_onchain.to_sat(),
                node_onchain_spendable: balances.spendable_onchain.to_sat(),
                anchor_reserve: balances.anchor_reserve.to_sat(),
                lightning_total: balances.total_lightning.to_sat(),
            }),
            can_send,
            can_receive,
            channels,
            swaps,
        })
    })
    .await
    .map_err(AppError::internal)?;
    let unreachable = matches!(&result, Err(e) if e.code == ErrorCode::LightningNodeError);
    if let Some(runtime) = state
        .makers
        .lock()?
        .get(&router_id)
        .and_then(|entry| entry.runtime.as_ref())
        .filter(|runtime| std::ptr::eq(Arc::as_ptr(&runtime.server), polled.as_ptr()))
    {
        runtime
            .node_unreachable
            .store(unreachable, std::sync::atomic::Ordering::Relaxed);
        if let Ok(view) = result.as_mut() {
            let mut closing = runtime.closing_channels.lock()?;
            closing.retain(|id| view.channels.iter().any(|c| &c.user_channel_id == id));
            for channel in &mut view.channels {
                if channel.state != "closed" && closing.contains(&channel.user_channel_id) {
                    channel.state = "closing".into();
                }
            }
        }
    }
    result
}

pub async fn recover_maker_lightning_swaps(
    state: &Arc<AppState>,
    router_id: String,
    run: Option<&MakerRun>,
) -> Result<usize, AppError> {
    let (server, _) = running_server(state, &router_id, run)?;
    if server.lightning.is_none() || server.ln_router.is_none() {
        return Err(AppError::new(
            ErrorCode::LightningNotConfigured,
            "Connect the router to its Lightning node before running recovery.",
        ));
    }
    tokio::task::spawn_blocking(move || ln_recover_now(&server))
        .await
        .map_err(AppError::internal)
}

pub async fn get_maker_lightning_payment(
    state: &Arc<AppState>,
    router_id: String,
    payment_hash: String,
) -> Result<LightningPaymentStatus, AppError> {
    let hash = sha256::Hash::from_str(&payment_hash)
        .map_err(|_| AppError::new(ErrorCode::InvalidInput, "Invalid Lightning payment hash."))?;
    let (server, _) = running_server(state, &router_id, None)?;
    let ln = lightning_backend(&server)?;
    tokio::task::spawn_blocking(move || {
        ln.payment_outcome(hash)
            .map(LightningPaymentStatus::from)
            .map_err(map_ln_error)
    })
    .await
    .map_err(AppError::internal)?
}

impl From<PaymentOutcome> for LightningPaymentStatus {
    fn from(outcome: PaymentOutcome) -> Self {
        match outcome {
            PaymentOutcome::Settled(_) => Self::Settled,
            PaymentOutcome::Failed => Self::Failed,
            PaymentOutcome::Pending => Self::Pending,
            PaymentOutcome::NotFound => Self::Unknown,
        }
    }
}

pub async fn get_maker_node_address(
    state: &Arc<AppState>,
    router_id: String,
    run: Option<&MakerRun>,
) -> Result<String, AppError> {
    let (server, _) = running_server(state, &router_id, run)?;
    let ln = lightning_backend(&server)?;
    tokio::task::spawn_blocking(move || {
        ln.new_onchain_address()
            .map(|addr| addr.to_string())
            .map_err(map_ln_error)
    })
    .await
    .map_err(AppError::internal)?
}

pub async fn fund_maker_node(
    state: &Arc<AppState>,
    router_id: String,
    run: Option<&MakerRun>,
    amount_sats: u64,
    fee_rate: Option<f64>,
) -> Result<String, AppError> {
    if amount_sats == 0 {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Enter an amount greater than 0 sats.",
        ));
    }
    let (server, _) = running_server(state, &router_id, run)?;
    let ln = lightning_backend(&server)?;
    // Weak for the same reason as the poll: the router's last reference must not drop here.
    let addressed = Arc::downgrade(&server);
    drop(server);
    let node_address = tokio::task::spawn_blocking(move || {
        ln.new_onchain_address()
            .map(|addr| addr.to_string())
            .map_err(map_ln_error)
    })
    .await
    .map_err(AppError::internal)??;

    // A stop and restart may have repointed the router at another node, and the address then
    // belongs to a node this router no longer uses. Checked when the send starts, and again
    // under the wallet's write lock just before it signs.
    let not_current = || {
        AppError::new(
            ErrorCode::RouterNotRunning,
            "The router stopped or restarted while Portal was sending to its Lightning node. Nothing was sent. Try again.",
        )
    };
    let current_wallet = {
        let router_id = router_id.clone();
        move |makers: &HashMap<String, MakerHandle>| {
            makers
                .get(&router_id)
                // A stopping server has made its last wallet save, so the wallet lock no longer
                // holds off the stop and a restart behind it.
                .filter(|entry| matches!(entry.phase, MakerPhase::Starting | MakerPhase::Running))
                .and_then(|entry| entry.runtime.as_ref())
                .filter(|runtime| !runtime.server.shutdown.load(Ordering::Relaxed))
                .filter(|runtime| std::ptr::eq(Arc::as_ptr(&runtime.server), addressed.as_ptr()))
                .map(|runtime| runtime.server.wallet.clone())
                .ok_or_else(not_current)
        }
    };
    let recheck = {
        let state = state.clone();
        let current_wallet = current_wallet.clone();
        move |wallet: &Arc<RwLock<Wallet>>| {
            // Never wait on `makers` while holding the wallet: other paths take them the other way.
            for _ in 0..20 {
                if let Ok(makers) = state.makers.try_lock() {
                    return current_wallet(&makers).and_then(|now| {
                        if Arc::ptr_eq(&now, wallet) {
                            Ok(())
                        } else {
                            Err(not_current())
                        }
                    });
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            Err(AppError::new(
                ErrorCode::RouterBusy,
                "The router was busy with a start or stop while Portal was sending to its Lightning node. Nothing was sent. Try again.",
            ))
        }
    };
    let result = crate::ops::maker_wallet::send_from_maker_wallet(
        state,
        || current_wallet(&*state.makers.lock()?),
        recheck,
        node_address,
        amount_sats,
        fee_rate,
        None,
    )
    .await?;
    Ok(result.txid)
}

pub async fn sweep_maker_node(
    state: &Arc<AppState>,
    router_id: String,
    run: Option<&MakerRun>,
    amount_sats: Option<u64>,
    fee_rate: Option<u64>,
) -> Result<String, AppError> {
    if amount_sats == Some(0) {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Enter an amount greater than 0 sats.",
        ));
    }
    if let Some(rate) = fee_rate {
        if !(1..=500).contains(&rate) {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Fee rate must be between 1 and 500 sat/vB.",
            ));
        }
    }
    let (server, _) = running_server(state, &router_id, run)?;
    let ln = lightning_backend(&server)?;
    let router_addr =
        crate::ops::maker_wallet::get_maker_new_address(state, router_id, AddressTypeDto::P2tr)
            .await?;

    tokio::task::spawn_blocking(move || -> Result<String, AppError> {
        let parsed = Address::from_str(&router_addr.address)
            .map_err(|e| AppError::internal(format!("invalid router address: {e}")))?
            .assume_checked();
        let txid = ln
            .send_onchain(&parsed, amount_sats.map(Amount::from_sat), fee_rate)
            .map_err(map_ln_error)?;
        Ok(txid.to_string())
    })
    .await
    .map_err(AppError::internal)?
}

pub async fn open_maker_channel(
    state: &Arc<AppState>,
    router_id: String,
    run: Option<&MakerRun>,
    peer: String,
    amount_sats: u64,
    push_sats: Option<u64>,
    announce_channel: Option<bool>,
) -> Result<String, AppError> {
    let (node_pubkey, address) = parse_peer(&peer)?;
    if amount_sats == 0 {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Enter a channel amount greater than 0 sats.",
        ));
    }
    let push_to_counterparty_msat =
        match push_sats.filter(|&s| s > 0) {
            Some(push) if push >= amount_sats => {
                return Err(AppError::new(
                    ErrorCode::InvalidInput,
                    "Push amount must be less than the channel amount.",
                ));
            }
            Some(push) => Some(push.checked_mul(1000).ok_or_else(|| {
                AppError::new(ErrorCode::InvalidInput, "Push amount is too large.")
            })?),
            None => None,
        };
    let announce = announce_channel.unwrap_or(false);
    let (server, _) = running_server(state, &router_id, run)?;
    let ln = lightning_backend(&server)?;

    tokio::task::spawn_blocking(move || -> Result<String, AppError> {
        let balances = ln.balances().map_err(map_ln_error)?;
        let spendable = balances.spendable_onchain.to_sat();
        if spendable < amount_sats {
            return Err(AppError::new(
                ErrorCode::LightningInsufficientFunds,
                format!(
                    "The Lightning node wallet has only {spendable} sats spendable, but this needs {amount_sats} sats. Fund the Lightning node wallet first."
                ),
            ));
        }
        let id = ln
            .open_channel(OpenChannelRequest {
                node_pubkey,
                address,
                channel_amount: Amount::from_sat(amount_sats),
                push_to_counterparty_msat,
                announce_channel: announce,
            })
            .map_err(map_ln_error)?;
        Ok(id.0)
    })
    .await
    .map_err(AppError::internal)?
}

pub async fn close_maker_channel(
    state: &Arc<AppState>,
    router_id: String,
    run: Option<&MakerRun>,
    user_channel_id: String,
    counterparty: String,
    force: bool,
) -> Result<(), AppError> {
    let pubkey = PublicKey::from_str(counterparty.trim())
        .map_err(|_| AppError::new(ErrorCode::LightningInvalidPeer, "Invalid peer public key."))?;
    let (server, _) = running_server(state, &router_id, run)?;
    let ln = lightning_backend(&server)?;
    // Same reason as the poll above: the router's last reference must not drop on this worker.
    let closer = Arc::downgrade(&server);
    drop(server);
    let id = user_channel_id.clone();
    tokio::task::spawn_blocking(move || -> Result<(), AppError> {
        ln.close_channel(&ChannelId(id), &pubkey, force)
            .map_err(map_ln_error)
    })
    .await
    .map_err(AppError::internal)??;
    if let Some(runtime) = state
        .makers
        .lock()?
        .get(&router_id)
        .and_then(|entry| entry.runtime.as_ref())
        .filter(|runtime| std::ptr::eq(Arc::as_ptr(&runtime.server), closer.as_ptr()))
    {
        runtime.closing_channels.lock()?.insert(user_channel_id);
    }
    Ok(())
}

pub async fn create_maker_lightning_invoice(
    state: &Arc<AppState>,
    router_id: String,
    run: Option<&MakerRun>,
    amount_sats: Option<u64>,
    description: String,
    expiry_secs: Option<u32>,
) -> Result<RouterLightningInvoiceDto, AppError> {
    if amount_sats == Some(0) {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Enter an amount greater than 0 sats, or leave it blank for an open-amount invoice.",
        ));
    }
    let amount_msat = amount_sats
        .map(|s| {
            s.checked_mul(1000).ok_or_else(|| {
                AppError::new(ErrorCode::InvalidInput, "Invoice amount is too large.")
            })
        })
        .transpose()?;
    let (server, _) = running_server(state, &router_id, run)?;
    let ln = lightning_backend(&server)?;
    tokio::task::spawn_blocking(move || -> Result<RouterLightningInvoiceDto, AppError> {
        let created = ln
            .create_invoice(InvoiceParams {
                amount_msat,
                description: description.trim().to_string(),
                expiry_secs: expiry_secs.unwrap_or(3600),
                min_final_cltv_expiry_delta: None,
            })
            .map_err(map_ln_error)?;
        let decoded = super::lightning::decode_lightning_invoice(&created.invoice)?;
        if !invoice_network_matches(server.config.network, &decoded.network)
            || decoded.amount_msat != amount_msat
            || decoded.payment_hash != created.payment_hash.to_string()
            || decoded.expires_at <= super::taker_journal::now_secs()
        {
            return Err(AppError::new(
                ErrorCode::LightningNodeError,
                "The node returned an expired invoice or different payment details. Check the node network.",
            ));
        }
        Ok(RouterLightningInvoiceDto {
            invoice: created.invoice,
            payment_hash: created.payment_hash.to_string(),
        })
    })
    .await
    .map_err(AppError::internal)?
}

pub async fn pay_maker_lightning_invoice(
    state: &Arc<AppState>,
    router_id: String,
    run: Option<&MakerRun>,
    invoice: String,
    amount_sats: Option<u64>,
) -> Result<String, AppError> {
    let decoded = super::lightning::decode_lightning_invoice(&invoice)?;
    let amount_msat = super::lightning::payment_amount(decoded.amount_msat, amount_sats)?;
    let (server, _) = running_server(state, &router_id, run)?;
    let ln = lightning_backend(&server)?;
    tokio::task::spawn_blocking(move || -> Result<String, AppError> {
        if !invoice_network_matches(server.config.network, &decoded.network) {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "This invoice is for a different network than the router.",
            ));
        }
        let hash = sha256::Hash::from_str(&decoded.payment_hash).map_err(AppError::internal)?;
        if matches!(
            ln.payment_outcome(hash).map_err(|_| AppError::new(
                ErrorCode::LightningPaymentNotSubmitted,
                "Payment not sent: Portal could not check whether it was already paid. Check the Lightning node, then try again.",
            ))?,
            PaymentOutcome::Settled(_) | PaymentOutcome::Pending
        ) {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "This invoice is already paid or in flight.",
            ));
        }
        if decoded.expires_at <= super::taker_journal::now_secs() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "This invoice has expired.",
            ));
        }
        let id = ln
            .pay_invoice(super::lightning::invoice_text(&invoice), amount_msat, None)
            .map_err(map_ln_error)?;
        Ok(id.0)
    })
    .await
    .map_err(AppError::internal)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use openswap::lightning::Preimage;

    #[test]
    fn both_testnets_share_the_bolt11_prefix() {
        use openswap::bitcoin::Network;
        assert!(invoice_network_matches(Network::Testnet4, "testnet"));
        assert!(invoice_network_matches(Network::Testnet, "testnet"));
        assert!(!invoice_network_matches(Network::Signet, "testnet"));
        assert!(!invoice_network_matches(Network::Bitcoin, "testnet"));
    }

    #[test]
    fn node_errors_hide_backend_details() {
        let error = map_ln_error(LightningError::Connection("https://private-host".into()));
        assert!(!error.message.contains("private-host"));
    }

    #[test]
    fn payment_status_is_redacted_and_missing_is_unresolved() {
        let settled = LightningPaymentStatus::from(PaymentOutcome::Settled(Preimage([5; 32])));
        assert_eq!(serde_json::to_string(&settled).unwrap(), r#""settled""#);
        assert_eq!(
            LightningPaymentStatus::from(PaymentOutcome::NotFound),
            LightningPaymentStatus::Unknown
        );
        assert_eq!(
            LightningPaymentStatus::from(PaymentOutcome::Pending),
            LightningPaymentStatus::Pending
        );
        assert_eq!(
            LightningPaymentStatus::from(PaymentOutcome::Failed),
            LightningPaymentStatus::Failed
        );
    }
}
