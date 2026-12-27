//! The web route table: one explicit entry per exposed operation.
//!
//! Generated against `contracts/operations.json` and core's real signatures, then checked by
//! test. Deliberately not a reflective dispatcher — each entry deserializes its own concrete
//! request type and rejects unknown fields, so a body cannot select behavior the inventory
//! does not list.

use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;

use portal_core::error::{AppError, ErrorCode};
use portal_core::ops;
use portal_core::state::{AppState, MakerRun, SessionId, TakerInstance};
use portal_core::types::*;
use serde_json::Value;
use uuid::Uuid;

type Run = fn(Ctx, Value) -> Pin<Box<dyn Future<Output = Result<Value, AppError>> + Send>>;

/// What every operation runs against: the shared runtime, and the session asking. Wallet
/// operations act on that session's own wallet, never on whichever one happens to be open.
pub struct Ctx {
    pub rt: Arc<AppState>,
    pub session: SessionId,
    /// The router run a durable router operation was accepted against; it must act on no other.
    pub run: Option<MakerRun>,
    /// For a durable operation, the wallet the session was bound to when it was accepted (none
    /// if unbound): the record is owned by that wallet, so a switch before the worker runs must
    /// not let the operation act on the new one.
    pub wallet: Option<Option<PathBuf>>,
}

impl Ctx {
    fn taker(&self) -> Result<Arc<TakerInstance>, AppError> {
        let taker = self.rt.taker_for(&self.session)?;
        if self
            .wallet
            .as_ref()
            .is_some_and(|wallet| wallet.as_deref() != Some(taker.data_dir.as_path()))
        {
            return Err(AppError::new(
                ErrorCode::NotInitialized,
                "The wallet changed after this was requested. Nothing was done. Try again.",
            ));
        }
        Ok(taker)
    }
}

pub struct Operation {
    pub name: &'static str,
    /// Whether a CSRF token is required. Only pure reads are exempt: a probe reaches the
    /// network on the server's behalf, which is worth protecting from a cross-site trigger.
    pub mutates: bool,
    pub run: Run,
}

const fn op(name: &'static str, mutates: bool, run: Run) -> Operation {
    Operation { name, mutates, run }
}

/// Strips the server path from a result before it crosses to the browser.
///
/// Desktop shows it because the user picked the folder; on the web there is exactly one data
/// root and nothing in the UI displays it — it only keys a per-wallet sync timestamp, which
/// stays unique without it. Emptied rather than dropped because the field is not optional,
/// and the frontend already coerces an absent one to the same thing.
fn without_server_path(mut result: InitResult) -> InitResult {
    result.data_dir = String::new();
    result
}

/// The browser never learns the server path (see `without_server_path`), and the web host has
/// one root, so the wallet name alone says which wallet the page is showing.
fn on_server_root(mut wallet: WalletRef, taker: &TakerInstance) -> WalletRef {
    wallet.data_dir = taker.root.to_string_lossy().into_owned();
    wallet
}

fn parse<T: serde::de::DeserializeOwned>(args: Value) -> Result<T, AppError> {
    let args = if args.is_null() {
        Value::Object(Default::default())
    } else {
        args
    };
    serde_json::from_value(args).map_err(|e| {
        AppError::new(
            ErrorCode::InvalidInput,
            format!("invalid request body: {e}"),
        )
    })
}

fn encode<T: serde::Serialize>(value: &T) -> Result<Value, AppError> {
    serde_json::to_value(value).map_err(AppError::internal)
}

pub fn lookup(name: &str) -> Option<&'static Operation> {
    OPERATIONS.iter().find(|op| op.name == name)
}

pub static OPERATIONS: &[Operation] = &[
    op("recovery_phrase_saved", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(
            async move { encode(&ops::taker_wallet::recovery_phrase_saved(&*ctx.taker()?).await?) },
        )
    }),
    // Mutating, though it only reads: a read skips CSRF, and on Umbrel the session cookie reaches
    // every app on the host. The phrase must need the login-only token.
    op("reveal_recovery_phrase", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                wallet: WalletRef,
                wallet_password: String,
            }
            let body: Args = parse(args)?;
            let taker = ctx.taker()?;
            encode(
                &ops::taker_wallet::reveal_recovery_phrase(
                    &taker,
                    &on_server_root(body.wallet, &taker),
                    body.wallet_password,
                )
                .await?,
            )
        })
    }),
    op("confirm_recovery_phrase_saved", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                wallet: WalletRef,
                wallet_password: String,
            }
            let body: Args = parse(args)?;
            let taker = ctx.taker()?;
            encode(
                &ops::taker_wallet::confirm_recovery_phrase_saved(
                    &taker,
                    &on_server_root(body.wallet, &taker),
                    body.wallet_password,
                )
                .await?,
            )
        })
    }),
    op("router_recovery_phrase_saved", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::maker::router_recovery_phrase_saved(
                &ctx.rt,
                &body.router_id,
            )?)
        })
    }),
    op("reveal_router_recovery_phrase", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
                wallet_password: String,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::maker::reveal_router_recovery_phrase(
                    &ctx.rt,
                    &body.router_id,
                    body.wallet_password,
                )
                .await?,
            )
        })
    }),
    op("confirm_router_recovery_phrase_saved", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
                wallet_password: String,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::maker::confirm_router_recovery_phrase_saved(
                    &ctx.rt,
                    &body.router_id,
                    body.wallet_password,
                )
                .await?,
            )
        })
    }),
    op("check_router_config", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                settings: MakerSettingsDto,
            }
            let body: Args = parse(args)?;
            encode(&ops::maker_settings::check_router_config(body.settings)?)
        })
    }),
    op("check_backend", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                config: Option<ChainBackendConfig>,
                socks_port: Option<u16>,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::chain_backend::check_backend(&ctx.session, body.config, body.socks_port)
                    .await?,
            )
        })
    }),
    op("check_maker_ports", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                network_port: u16,
                rpc_port: u16,
            }
            let body: Args = parse(args)?;
            encode(&ops::maker_settings::check_maker_ports(
                body.network_port,
                body.rpc_port,
            )?)
        })
    }),
    op("estimate_fees", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move { encode(&ops::chain_backend::estimate_fees(&ctx.session).await?) })
    }),
    op("estimate_send_fee", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                address: String,
                amount_sats: u64,
                fee_rate: Option<f64>,
                outpoints: Option<Vec<Outpoint>>,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::taker_wallet::estimate_send_fee(
                    &*ctx.taker()?,
                    body.address,
                    body.amount_sats,
                    body.fee_rate,
                    body.outpoints,
                )
                .await?,
            )
        })
    }),
    op("estimate_swap_funding", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                amount_sats: u64,
                protocol: ProtocolVersionDto,
                outpoints: Option<Vec<Outpoint>>,
                tx_count: Option<u32>,
                fee_rate: u64,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::taker_swap::estimate_swap_funding(
                    &*ctx.taker()?,
                    body.amount_sats,
                    body.protocol,
                    body.outpoints,
                    body.tx_count,
                    body.fee_rate,
                )
                .await?,
            )
        })
    }),
    op("get_balances", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move { encode(&ops::taker_wallet::get_balances(&*ctx.taker()?).await?) })
    }),
    op("get_btc_price", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move { encode(&ops::taker_wallet::get_btc_price().await?) })
    }),
    op("check_update", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            encode(
                &tokio::task::spawn_blocking(crate::update::check)
                    .await
                    .map_err(AppError::internal)??,
            )
        })
    }),
    // Restarts the server for every browser on it, not only the one that asked.
    op("install_update", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            let rt = ctx.rt.clone();
            tokio::task::spawn_blocking(move || crate::update::install(&rt))
                .await
                .map_err(AppError::internal)??;
            encode(&())
        })
    }),
    op("update_changes", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            encode(
                &tokio::task::spawn_blocking(portal_core::update::changes)
                    .await
                    .map_err(AppError::internal)??,
            )
        })
    }),
    op("update_blockers", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            let rt = ctx.rt.clone();
            encode(
                &tokio::task::spawn_blocking(move || rt.running_work())
                    .await
                    .map_err(AppError::internal)?,
            )
        })
    }),
    op("get_electrum_presets", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move { encode(&ops::chain_backend::electrum_presets()) })
    }),
    op("get_chain_backend", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move { encode(&ops::chain_backend::get_chain_backend(&ctx.session)) })
    }),
    op("get_incoming_swap_utxo", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                swap_id: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::taker_reports::get_incoming_swap_utxo(&*ctx.taker()?, body.swap_id).await?)
        })
    }),
    op("get_restore_logs", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                /// Accepted and discarded: the web host only ever reads its own data root.
                #[allow(dead_code)]
                data_dir: Option<String>,
                wallet_name: String,
                lines: Option<usize>,
            }
            let body: Args = parse(args)?;
            encode(&ops::logs::get_restore_logs(None, body.wallet_name, body.lines).await?)
        })
    }),
    op("get_logs", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                lines: Option<usize>,
            }
            let body: Args = parse(args)?;
            encode(&ops::logs::get_logs(&*ctx.taker()?, body.lines).await?)
        })
    }),
    op("get_maker_balances", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::maker_wallet::get_maker_balances(&ctx.rt, body.router_id).await?)
        })
    }),
    op("get_maker_lightning", true, |ctx, args| {
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::maker_lightning::get_maker_lightning(&ctx.rt, body.router_id).await?)
        })
    }),
    op("decode_lightning_invoice", false, |_ctx, args| {
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                invoice: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::lightning::decode_lightning_invoice(&body.invoice)?)
        })
    }),
    op("get_maker_lightning_payment", true, |ctx, args| {
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
                payment_hash: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::maker_lightning::get_maker_lightning_payment(&ctx.rt, body.router_id, body.payment_hash).await?)
        })
    }),
    op("get_maker_info", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
            }
            let body: Args = parse(args)?;
            let mut info = ops::maker::get_maker_info(&ctx.rt, body.router_id)?;
            // Server paths, like a wallet's: nothing in a browser needs where the file sits.
            info.wallet_path.clear();
            info.data_dir.clear();
            encode(&info)
        })
    }),
    op("get_maker_logs", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
                lines: Option<usize>,
            }
            let body: Args = parse(args)?;
            encode(&ops::logs::get_maker_logs(&ctx.rt, body.router_id, body.lines).await?)
        })
    }),
    op("get_maker_status", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::maker::get_maker_status(&ctx.rt, body.router_id)?)
        })
    }),
    op("get_maker_swap_report", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
                swap_id: String,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::maker_reports::get_maker_swap_report(&ctx.rt, body.router_id, body.swap_id)
                    .await?,
            )
        })
    }),
    op("get_maker_transactions", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
                count: Option<usize>,
                skip: Option<usize>,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::maker_wallet::get_maker_transactions(
                    &ctx.rt,
                    body.router_id,
                    body.count,
                    body.skip,
                )
                .await?,
            )
        })
    }),
    op("get_offers", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move { encode(&ops::market::get_offers(&*ctx.taker()?)?) })
    }),
    op("get_recovery_status", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                swap_id: Option<String>,
            }
            let body: Args = parse(args)?;
            encode(&ops::taker_swap::get_recovery_status(&*ctx.taker()?, body.swap_id).await?)
        })
    }),
    op("get_saved_maker_settings", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
            }
            let body: Args = parse(args)?;
            let mut settings = ops::maker_settings::get_saved_maker_settings(body.router_id)?;
            if let Some(settings) = settings.as_mut() {
                settings.data_dir = None;
            }
            encode(&settings)
        })
    }),
    op("get_router_defaults", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move { encode(&ops::maker::router_defaults()) })
    }),
    op("get_suggested_maker_ports", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move { encode(&ops::maker_settings::get_suggested_maker_ports()?) })
    }),
    op("get_swap_preparation", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move { encode(&ops::taker_swap::get_swap_preparation(&*ctx.taker()?)?) })
    }),
    op("get_swap_progress", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move { encode(&ops::taker_swap::get_swap_progress(&*ctx.taker()?)?) })
    }),
    op("get_lightning_swap_progress", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            encode(&ops::taker_lightning::get_lightning_swap_progress(
                &*ctx.taker()?,
            )?)
        })
    }),
    op("list_lightning_swap_reports", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            encode(&ops::taker_lightning::list_lightning_swap_reports(&ctx.taker()?).await?)
        })
    }),
    op("list_pending_lightning_swaps", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            encode(&ops::taker_lightning::list_pending_lightning_swaps(&ctx.taker()?).await?)
        })
    }),
    op("get_swap_report", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                swap_id: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::taker_reports::get_swap_report(&*ctx.taker()?, body.swap_id).await?)
        })
    }),
    op("get_swap_tracker", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                swap_id: Option<String>,
            }
            let body: Args = parse(args)?;
            encode(&ops::taker_swap::get_swap_tracker(&*ctx.taker()?, body.swap_id).await?)
        })
    }),
    op("get_transactions", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                count: Option<usize>,
                skip: Option<usize>,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::taker_wallet::get_transactions(&*ctx.taker()?, body.count, body.skip).await?,
            )
        })
    }),
    op("get_session_state", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            // Desktop shows the path because the user chose it; a browser has no business
            // learning where the server keeps its files, and nothing in the web UI reads it.
            let mut state = ops::taker_wallet::get_session_state(&ctx.rt, &ctx.session);
            state.data_dir = None;
            encode(&state)
        })
    }),
    op("get_wallet_info", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move { encode(&ops::taker_wallet::get_wallet_info(&*ctx.taker()?)?) })
    }),
    op("list_maker_fidelity_bonds", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::maker_wallet::list_maker_fidelity_bonds(&ctx.rt, body.router_id).await?)
        })
    }),
    op("list_maker_swap_reports", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::maker_reports::list_maker_swap_reports(&ctx.rt, body.router_id).await?)
        })
    }),
    op("list_maker_addresses", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::maker_wallet::list_maker_addresses(&ctx.rt, body.router_id).await?)
        })
    }),
    op("list_maker_utxos", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::maker_wallet::list_maker_utxos(&ctx.rt, body.router_id).await?)
        })
    }),
    op("list_makers", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            let mut makers = ops::maker_settings::list_makers(&ctx.rt)?;
            for settings in &mut makers {
                settings.data_dir = None;
            }
            encode(&makers)
        })
    }),
    op("list_recoveries", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move { encode(&ops::taker_swap::list_recoveries(&*ctx.taker()?).await?) })
    }),
    op("list_swap_reports", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(
            async move { encode(&ops::taker_reports::list_swap_reports(&*ctx.taker()?).await?) },
        )
    }),
    op("list_addresses", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move { encode(&ops::taker_wallet::list_addresses(&*ctx.taker()?).await?) })
    }),
    op("list_utxos", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move { encode(&ops::taker_wallet::list_utxos(&*ctx.taker()?).await?) })
    }),
    op("list_wallets", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                /// Accepted so the shared frontend can keep one call shape, and then discarded:
                /// a browser naming a directory would enumerate `<anywhere>/wallets` on the host.
                /// The contract calls this out as "redact paths".
                #[allow(dead_code)]
                data_dir: Option<String>,
            }
            let _: Args = parse(args)?;
            encode(&ops::taker_wallet::list_wallets(None)?)
        })
    }),
    op("poll_maker", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                address: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::market::poll_maker(&*ctx.taker()?, body.address).await?)
        })
    }),
    op("validate_address", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                address: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::taker_wallet::validate_address(body.address))
        })
    }),
    op("verify_deniability", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                swap_id: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::taker_reports::verify_deniability(&*ctx.taker()?, body.swap_id).await?)
        })
    }),
    op("verify_maker_deniability", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
                swap_id: String,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::maker_reports::verify_maker_deniability(
                    &ctx.rt,
                    body.router_id,
                    body.swap_id,
                )
                .await?,
            )
        })
    }),
    op("clear_lightning_swap_progress", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            encode(&ops::taker_lightning::clear_lightning_swap_progress(
                &*ctx.taker()?,
            )?)
        })
    }),
    op("cancel_swap", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                swap_id: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::taker_swap::cancel_swap(&*ctx.taker()?, body.swap_id)?)
        })
    }),
    op("check_tor", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move { encode(&ops::setup::check_tor().await?) })
    }),
    op("restart_tor_bootstrap", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move { encode(&ops::setup::restart_tor_bootstrap().await?) })
    }),
    op("set_chain_backend", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                config: ChainBackendConfig,
            }
            let body: Args = parse(args)?;
            encode(&ops::chain_backend::set_chain_backend(
                &ctx.session,
                body.config,
            )?)
        })
    }),
    op("sync_maker_wallet", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::maker_wallet::sync_maker_wallet(&ctx.rt, body.router_id).await?)
        })
    }),
    op("shutdown_taker", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            ops::taker_wallet::release_session(&ctx.rt, &ctx.session);
            encode(&())
        })
    }),
    op("sync_offerbook", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move { encode(&ops::market::sync_offerbook(&*ctx.taker()?).await?) })
    }),
    op("sync_wallet", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move { encode(&ops::taker_wallet::sync_wallet(&*ctx.taker()?).await?) })
    }),
    op("list_taker_blocklist", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            let dir = ctx.taker()?.data_dir.clone();
            encode(&ops::blocklist::list(&ctx.session, &dir).await?)
        })
    }),
    op("import_taker_blocklist", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                csv: String,
            }
            let body: Args = parse(args)?;
            let dir = ctx.taker()?.data_dir.clone();
            encode(&ops::blocklist::import(&ctx.session, dir, body.csv).await?)
        })
    }),
    op("remove_taker_blocklist", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                addresses: Vec<String>,
            }
            let body: Args = parse(args)?;
            let dir = ctx.taker()?.data_dir.clone();
            encode(&ops::blocklist::remove(&ctx.session, dir, body.addresses).await?)
        })
    }),
    op("list_maker_blocklist", false, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
            }
            let body: Args = parse(args)?;
            let dir = ops::blocklist::router_dir(&body.router_id)?;
            encode(&ops::blocklist::list(&ctx.session, &dir).await?)
        })
    }),
    op("import_maker_blocklist", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
                csv: String,
            }
            let body: Args = parse(args)?;
            let dir = ops::blocklist::router_dir(&body.router_id)?;
            encode(&ops::blocklist::import(&ctx.session, dir, body.csv).await?)
        })
    }),
    op("remove_maker_blocklist", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
                addresses: Vec<String>,
            }
            let body: Args = parse(args)?;
            let dir = ops::blocklist::router_dir(&body.router_id)?;
            encode(&ops::blocklist::remove(&ctx.session, dir, body.addresses).await?)
        })
    }),
];

/// Operations that change persistent state or move money. These never run inline: they are
/// admitted to the journal first, so a lost response can be reconciled by the key the client
/// already holds rather than resubmitted blind.
pub static DURABLE: &[Operation] = &[
    op("clear_maker_settings", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::maker_settings::clear_maker_settings(
                &ctx.rt,
                body.router_id,
            )?)
        })
    }),
    op("get_maker_new_address", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
                address_type: AddressTypeDto,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::maker_wallet::get_maker_new_address(
                    &ctx.rt,
                    body.router_id,
                    body.address_type,
                )
                .await?,
            )
        })
    }),
    op("get_new_address", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                address_type: AddressTypeDto,
            }
            let body: Args = parse(args)?;
            encode(&ops::taker_wallet::get_new_address(&*ctx.taker()?, body.address_type).await?)
        })
    }),
    op("init_maker", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                config: MakerInitConfig,
            }
            let mut body: Args = parse(args)?;
            // Nested one level down, and just as much a client-supplied server path: a
            // directory that does not exist yet is created, so this would write a wallet and
            // a Tor data dir wherever the caller pointed.
            body.config.data_dir = None;
            encode(&ops::maker::init_maker(&ctx.rt, &ctx.session, body.config).await?)
        })
    }),
    op("init_taker", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                config: InitConfig,
            }
            let mut body: Args = parse(args)?;
            // Also repoints the debug log at the given directory, so it must be ours.
            body.config.data_dir = None;
            encode(&without_server_path(
                ops::taker_wallet::init_taker(&ctx.rt, &ctx.session, body.config).await?,
            ))
        })
    }),
    op("prepare_swap", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                request: SwapRequest,
            }
            let body: Args = parse(args)?;
            encode(&ops::taker_swap::prepare_swap(&*ctx.taker()?, body.request).await?)
        })
    }),
    op("recover_swap", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move { encode(&ops::taker_swap::recover_swap(&*ctx.taker()?).await?) })
    }),
    op("remove_maker", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                address: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::market::remove_maker(&*ctx.taker()?, body.address).await?)
        })
    }),
    op("restore_wallet", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                /// Accepted and discarded — "no supplied server path", per this operation's
                /// contract entry. The restore always lands in the server-resolved root.
                #[allow(dead_code)]
                data_dir: Option<String>,
                wallet_name: String,
                socks_port: Option<u16>,
                selection_id: Uuid,
                password: String,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::taker_wallet::restore_wallet(
                    &ctx.rt,
                    &ctx.session,
                    None,
                    body.wallet_name,
                    body.socks_port,
                    body.selection_id,
                    body.password,
                )
                .await?,
            )
        })
    }),
    op("restore_wallet_from_mnemonic", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                /// Accepted and discarded, as for `restore_wallet`: the restore always lands in the
                /// server-resolved root.
                #[allow(dead_code)]
                data_dir: Option<String>,
                wallet_name: String,
                socks_port: Option<u16>,
                mnemonic: String,
                password: String,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::taker_wallet::restore_wallet_from_mnemonic(
                    &ctx.rt,
                    &ctx.session,
                    None,
                    body.wallet_name,
                    body.socks_port,
                    body.mnemonic,
                    body.password,
                )
                .await?,
            )
        })
    }),
    op("send_maker_to_address", true, |ctx, args| {
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
                address: String,
                amount_sats: u64,
                fee_rate: Option<f64>,
                outpoints: Option<Vec<portal_core::types::Outpoint>>,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::maker_wallet::send_maker_to_address(
                    &ctx.rt,
                    body.router_id,
                    ctx.run.as_ref(),
                    body.address,
                    body.amount_sats,
                    body.fee_rate,
                    body.outpoints,
                )
                .await?,
            )
        })
    }),
    op("get_maker_node_address", true, |ctx, args| {
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::maker_lightning::get_maker_node_address(
                    &ctx.rt,
                    body.router_id,
                    ctx.run.as_ref(),
                )
                .await?,
            )
        })
    }),
    op("fund_maker_node", true, |ctx, args| {
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
                amount_sats: u64,
                fee_rate: Option<f64>,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::maker_lightning::fund_maker_node(
                    &ctx.rt,
                    body.router_id,
                    ctx.run.as_ref(),
                    body.amount_sats,
                    body.fee_rate,
                )
                .await?,
            )
        })
    }),
    op("sweep_maker_node", true, |ctx, args| {
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
                amount_sats: Option<u64>,
                fee_rate: Option<u64>,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::maker_lightning::sweep_maker_node(
                    &ctx.rt,
                    body.router_id,
                    ctx.run.as_ref(),
                    body.amount_sats,
                    body.fee_rate,
                )
                .await?,
            )
        })
    }),
    op("open_maker_channel", true, |ctx, args| {
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
                peer: String,
                amount_sats: u64,
                push_sats: Option<u64>,
                announce_channel: Option<bool>,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::maker_lightning::open_maker_channel(
                    &ctx.rt,
                    body.router_id,
                    ctx.run.as_ref(),
                    body.peer,
                    body.amount_sats,
                    body.push_sats,
                    body.announce_channel,
                )
                .await?,
            )
        })
    }),
    op("close_maker_channel", true, |ctx, args| {
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
                user_channel_id: String,
                counterparty: String,
                force: bool,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::maker_lightning::close_maker_channel(
                    &ctx.rt,
                    body.router_id,
                    ctx.run.as_ref(),
                    body.user_channel_id,
                    body.counterparty,
                    body.force,
                )
                .await?,
            )
        })
    }),
    op("create_maker_lightning_invoice", true, |ctx, args| {
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
                amount_sats: Option<u64>,
                description: String,
                expiry_secs: Option<u32>,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::maker_lightning::create_maker_lightning_invoice(
                    &ctx.rt,
                    body.router_id,
                    ctx.run.as_ref(),
                    body.amount_sats,
                    body.description,
                    body.expiry_secs,
                )
                .await?,
            )
        })
    }),
    op("pay_maker_lightning_invoice", true, |ctx, args| {
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
                invoice: String,
                amount_sats: Option<u64>,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::maker_lightning::pay_maker_lightning_invoice(
                    &ctx.rt,
                    body.router_id,
                    ctx.run.as_ref(),
                    body.invoice,
                    body.amount_sats,
                )
                .await?,
            )
        })
    }),
    op("send_to_address", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                address: String,
                amount_sats: u64,
                fee_rate: Option<f64>,
                outpoints: Option<Vec<Outpoint>>,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::taker_wallet::send_to_address(
                    &ctx.rt,
                    &*ctx.taker()?,
                    body.address,
                    body.amount_sats,
                    body.fee_rate,
                    body.outpoints,
                )
                .await?,
            )
        })
    }),
    op("start_maker", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
                wallet_password: Option<String>,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::maker::start_maker(
                    &ctx.rt,
                    &ctx.session,
                    body.router_id,
                    body.wallet_password,
                )
                .await?,
            )
        })
    }),
    op("start_lightning_routed_swap", true, |ctx, args| {
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                request: portal_core::types::LightningSwapRequest,
            }
            let body: Args = parse(args)?;
            let taker = ctx.taker()?;
            encode(
                &ops::taker_lightning::start_lightning_routed_swap(&ctx.rt, &taker, body.request)
                    .await?,
            )
        })
    }),
    op("recover_maker_lightning_swaps", true, |ctx, args| {
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
            }
            let body: Args = parse(args)?;
            encode(
                &ops::maker_lightning::recover_maker_lightning_swaps(
                    &ctx.rt,
                    body.router_id,
                    ctx.run.as_ref(),
                )
                .await?,
            )
        })
    }),
    op("recover_lightning_swaps", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            let taker = ctx.taker()?;
            encode(&ops::taker_lightning::recover_lightning_swaps(&ctx.rt, &taker).await?)
        })
    }),
    op("start_swap", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                swap_id: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::taker_swap::start_swap(&ctx.rt, &ctx.taker()?, body.swap_id).await?)
        })
    }),
    op("stop_maker", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
            }
            let body: Args = parse(args)?;
            encode(&ops::maker::stop_maker(&ctx.rt, body.router_id, ctx.run.as_ref()).await?)
        })
    }),
    op("update_maker_settings", true, |ctx, args| {
        let _ = (&ctx, &args);
        Box::pin(async move {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "camelCase", deny_unknown_fields)]
            struct Args {
                router_id: String,
                settings: MakerSettingsDto,
            }
            let mut body: Args = parse(args)?;
            // The browser was never sent the data directory, so it cannot send it back; restore
            // the saved one, or the unchanged-location check would refuse every save.
            body.settings.data_dir =
                ops::maker_settings::get_saved_maker_settings(body.router_id.clone())?
                    .and_then(|saved| saved.data_dir);
            let mut saved =
                ops::maker::update_maker_settings(&ctx.rt, body.router_id, body.settings)?;
            saved.data_dir = None;
            encode(&saved)
        })
    }),
];

pub fn lookup_durable(name: &str) -> Option<&'static Operation> {
    DURABLE.iter().find(|op| op.name == name)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The inventory is the contract; the route table must be exactly its web subset for the
    /// classes this host has audited. A command added to one and not the other fails here.
    #[test]
    fn routes_match_the_audited_subset_of_the_inventory() {
        let contracts = include_str!("../../contracts/operations.json");
        let inventory: serde_json::Value = serde_json::from_str(contracts).unwrap();
        let expected: Vec<&str> = inventory["operations"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|o| o["web"].as_bool().unwrap())
            .filter(|o| {
                matches!(
                    o["executionClass"].as_str(),
                    Some("read" | "probe" | "transient")
                )
            })
            // Served by the specialized backup endpoint, not by a command route.
            .filter(|o| {
                o["webAdaptation"] != "specialized"
                    || !matches!(
                        o["name"].as_str(),
                        Some("backup_wallet" | "backup_maker_wallet")
                    )
            })
            .map(|o| o["name"].as_str().unwrap())
            .collect();

        let mut routed: Vec<&str> = OPERATIONS.iter().map(|o| o.name).collect();
        routed.sort_unstable();
        let mut expected = expected;
        expected.sort_unstable();
        assert_eq!(routed, expected);
    }

    #[test]
    fn a_name_outside_the_table_never_resolves() {
        assert!(lookup("quit_app").is_none());
        assert!(lookup("choose_restore_backup").is_none());
        assert!(lookup("../../etc/passwd").is_none());
        // Durable operations live in their own table behind admission, never inline.
        assert!(lookup("send_to_address").is_none());
        assert!(lookup_durable("send_to_address").is_some());
        assert!(lookup_durable("get_balances").is_none());
        assert!(lookup_durable("recover_maker_lightning_swaps").is_some());
        assert!(lookup("recover_maker_lightning_swaps").is_none());
    }

    /// Reads are exempt from CSRF; anything that reaches the network on the server's behalf
    /// is not.
    #[test]
    fn only_pure_reads_skip_csrf() {
        assert!(!lookup("get_balances").unwrap().mutates);
        assert!(lookup("check_backend").unwrap().mutates);
        assert!(lookup("get_maker_lightning").unwrap().mutates);
        assert!(lookup("get_maker_lightning_payment").unwrap().mutates);
        assert!(!lookup("decode_lightning_invoice").unwrap().mutates);
        assert!(lookup("get_btc_price").unwrap().mutates);
        assert!(lookup("check_update").unwrap().mutates);
        assert!(lookup("install_update").unwrap().mutates);
        assert!(lookup("update_changes").unwrap().mutates);
    }
}
