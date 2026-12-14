//! Router Lightning node operations backed by `MakerServer.lightning`.

use std::str::FromStr;
use std::sync::Arc;

use openswap::bitcoin::secp256k1::PublicKey;
use openswap::bitcoin::{Address, Amount};
use openswap::lightning::{
    ChannelId, ChannelState, InvoiceParams, LightningBackend, LightningError, OpenChannelRequest,
};
use openswap::maker::MakerServer;
use openswap::wallet::{LnMakerDirection, LnMakerPhase};

use crate::error::{AppError, ErrorCode};
use crate::state::AppState;
use crate::types::{
    AddressTypeDto, RouterChannelDto, RouterLightningBalancesDto, RouterLightningDto,
    RouterLightningInvoiceDto, RouterLightningNodeDto, RouterLightningSwapDto,
};

fn map_ln_error(err: LightningError) -> AppError {
    AppError::new(ErrorCode::LightningNodeError, format!("Lightning node error: {err}"))
}

fn running_server(state: &Arc<AppState>, router_id: &str) -> Result<(Arc<MakerServer>, bool), AppError> {
    let makers = state.makers.lock()?;
    let entry = makers
        .get(router_id)
        .ok_or_else(|| AppError::maker_not_found(router_id))?;
    let configured = entry
        .settings
        .ldk_server_url
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());
    let server = entry
        .runtime
        .as_ref()
        .map(|rt| rt.server.clone())
        .ok_or_else(AppError::maker_not_initialized)?;
    Ok((server, configured))
}

fn lightning_backend(state: &Arc<AppState>, router_id: &str) -> Result<Arc<dyn LightningBackend>, AppError> {
    let (server, _) = running_server(state, router_id)?;
    server.lightning.clone().ok_or_else(|| {
        AppError::new(
            ErrorCode::LightningNotConfigured,
            "Lightning node is not connected for this router.",
        )
    })
}

fn swap_phase_label(phase: LnMakerPhase) -> &'static str {
    match phase {
        LnMakerPhase::InAccepted => "awaiting funding",
        LnMakerPhase::InPaid => "invoice paid",
        LnMakerPhase::InSwept => "sweeping on-chain",
        LnMakerPhase::OutAccepted => "awaiting payment",
        LnMakerPhase::OutFunded => "awaiting claim",
    }
}

fn channel_state_label(state: ChannelState) -> &'static str {
    match state {
        ChannelState::Pending => "pending",
        ChannelState::Ready => "ready",
        ChannelState::Closed => "closed",
        ChannelState::OpenFailed => "open_failed",
        ChannelState::Unknown => "unknown",
    }
}

fn parse_peer(peer: &str) -> Result<(PublicKey, String), AppError> {
    let trimmed = peer.trim();
    let (pubkey_str, address) = trimmed.split_once('@').ok_or_else(|| {
        AppError::new(
            ErrorCode::LightningInvalidPeer,
            "Enter a peer URI in the form pubkey@host:port.",
        )
    })?;
    let pubkey = PublicKey::from_str(pubkey_str).map_err(|_| {
        AppError::new(
            ErrorCode::LightningInvalidPeer,
            "Invalid node public key in peer URI.",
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
    let (server, configured) = running_server(state, &router_id)?;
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

    tokio::task::spawn_blocking(move || -> Result<RouterLightningDto, AppError> {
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
                    state: channel_state_label(c.state).to_string(),
                    usable: c.is_usable,
                }
            })
            .collect();

        // Redacted projection: `LnMakerSwap` carries private key material and must never cross IPC.
        let swaps = server
            .ln_swaps
            .lock()
            .map(|map| {
                map.values()
                    .map(|swap| RouterLightningSwapDto {
                        id: swap.payment_hash.to_string(),
                        direction: match swap.direction {
                            LnMakerDirection::SwapIn => "in".to_string(),
                            LnMakerDirection::SwapOut => "out".to_string(),
                        },
                        phase: swap_phase_label(swap.phase).to_string(),
                        amount: swap.amount.to_sat(),
                        fee: swap.fee.to_sat(),
                    })
                    .collect()
            })
            .unwrap_or_default();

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
    .map_err(AppError::internal)?
}

pub async fn get_maker_node_address(
    state: &Arc<AppState>,
    router_id: String,
) -> Result<String, AppError> {
    let ln = lightning_backend(state, &router_id)?;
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
    amount_sats: u64,
    fee_rate: Option<f64>,
) -> Result<String, AppError> {
    if amount_sats == 0 {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Enter an amount greater than 0 sats.",
        ));
    }
    let ln = lightning_backend(state, &router_id)?;
    let node_address = tokio::task::spawn_blocking(move || {
        ln.new_onchain_address()
            .map(|addr| addr.to_string())
            .map_err(map_ln_error)
    })
    .await
    .map_err(AppError::internal)??;

    let result = crate::ops::maker_wallet::send_maker_to_address(
        state,
        router_id,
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
    let ln = lightning_backend(state, &router_id)?;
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
    let push_to_counterparty_msat = match push_sats.filter(|&s| s > 0) {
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
    let ln = lightning_backend(state, &router_id)?;

    tokio::task::spawn_blocking(move || -> Result<String, AppError> {
        let balances = ln.balances().map_err(map_ln_error)?;
        let spendable = balances.spendable_onchain.to_sat();
        if spendable < amount_sats {
            return Err(AppError::new(
                ErrorCode::LightningInsufficientFunds,
                format!(
                    "Node wallet has {spendable} sats spendable, which is less than {amount_sats} sats. Fund the node wallet first."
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
    user_channel_id: String,
    counterparty: String,
    force: bool,
) -> Result<(), AppError> {
    let pubkey = PublicKey::from_str(counterparty.trim()).map_err(|_| {
        AppError::new(
            ErrorCode::LightningInvalidPeer,
            "Invalid peer public key.",
        )
    })?;
    let ln = lightning_backend(state, &router_id)?;
    tokio::task::spawn_blocking(move || -> Result<(), AppError> {
        ln.close_channel(&ChannelId(user_channel_id), &pubkey, force)
            .map_err(map_ln_error)
    })
    .await
    .map_err(AppError::internal)?
}

pub async fn create_maker_lightning_invoice(
    state: &Arc<AppState>,
    router_id: String,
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
    let ln = lightning_backend(state, &router_id)?;
    tokio::task::spawn_blocking(move || -> Result<RouterLightningInvoiceDto, AppError> {
        let created = ln
            .create_invoice(InvoiceParams {
                amount_msat,
                description: description.trim().to_string(),
                expiry_secs: expiry_secs.unwrap_or(3600),
            })
            .map_err(map_ln_error)?;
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
    invoice: String,
    amount_sats: Option<u64>,
) -> Result<String, AppError> {
    let trimmed = invoice.trim().to_string();
    if trimmed.is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Paste a Lightning invoice to pay.",
        ));
    }
    if amount_sats == Some(0) {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Enter an amount greater than 0 sats.",
        ));
    }
    let amount_msat = amount_sats
        .map(|s| {
            s.checked_mul(1000).ok_or_else(|| {
                AppError::new(ErrorCode::InvalidInput, "Payment amount is too large.")
            })
        })
        .transpose()?;
    let ln = lightning_backend(state, &router_id)?;
    tokio::task::spawn_blocking(move || -> Result<String, AppError> {
        let id = ln
            .pay_invoice(&trimmed, amount_msat, None)
            .map_err(map_ln_error)?;
        Ok(id.0)
    })
    .await
    .map_err(AppError::internal)?
}
