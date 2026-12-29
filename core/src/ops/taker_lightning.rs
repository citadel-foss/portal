//! Wallet routed Lightning swaps (`Taker::lightning_swap_routed`), live progress,
//! sealed report history, and pending Lightning swap recovery.

use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    rc::Rc,
    sync::{atomic::Ordering, Arc},
    time::Duration,
};

use openswap::bitcoin::{Amount, Txid};
use openswap::wallet::Blockchain;
use openswap::taker::{
    error::TakerError,
    lightning_swap::{LnRoutedSwapParams, LnSwapStatus},
    Taker,
};

use crate::error::{AppError, ErrorCode};
use crate::events::AppEvent;
use crate::ops::taker_journal::{lightning_reports, now_secs, save_lightning_report};
use crate::security::operation::{SensitiveOperation, SensitiveOperationGuard};
use crate::state::{try_lock_taker, AppState, TakerInstance};
use crate::types::{
    LightningReportStatusDto, LightningSwapPhaseDto, LightningSwapProgressDto,
    LightningSwapReportDto, LightningSwapRequest, PendingLightningSwapDto,
};

fn advance_phase(progress: &mut LightningSwapProgressDto, next: LightningSwapPhaseDto) {
    if next > progress.phase {
        progress.phase = next;
    }
}

/// Folds `openswap::taker::lightning_swap` log lines emitted on the swap thread into live
/// progress. Stages only move forward so a changed log line leaves progress behind, never wrong.
fn observe_log_line(progress: &mut LightningSwapProgressDto, line: &str) {
    if let Some(rest) = line.strip_prefix("HTLC funding broadcast: ") {
        if let Some(outpoint) = rest.split(", waiting for ").next() {
            if !outpoint.is_empty() {
                progress.funding_outpoint = Some(outpoint.trim().to_string());
            }
        }
        advance_phase(progress, LightningSwapPhaseDto::Funding);
        return;
    }
    if let Some(rest) = line.strip_prefix("routed swap ") {
        if let Some((swap_id, after)) = rest.split_once(": hop 1 funded at ") {
            progress.swap_id = Some(swap_id.trim().to_string());
            let outpoint = after.trim();
            if !outpoint.is_empty() {
                progress.funding_outpoint = Some(outpoint.to_string());
            }
            advance_phase(progress, LightningSwapPhaseDto::Routing);
        } else if let Some((swap_id, after)) = rest.split_once(": hop 2 claimed in ") {
            progress.swap_id = Some(swap_id.trim().to_string());
            let txid = after.trim();
            if !txid.is_empty() {
                progress.claim_txid = Some(txid.to_string());
            }
            advance_phase(progress, LightningSwapPhaseDto::Claiming);
        }
        return;
    }
    // A fee-bumped replacement of the claim, or the one that confirmed, is logged by the
    // crate's own recovery pass inside the swap.
    let claim = progress
        .swap_id
        .as_deref()
        .and_then(|id| line.strip_prefix(id)?.strip_prefix("-out: "))
        .and_then(|rest| {
            rest.strip_prefix("recovery spend broadcast in ")
                .or_else(|| rest.strip_prefix("recovered via our claim "))
        })
        .and_then(|rest| rest.split_whitespace().next()?.parse::<Txid>().ok());
    if let Some(txid) = claim {
        progress.claim_txid = Some(txid.to_string());
    }
}

/// Runs a two-router Lightning swap (`Taker::lightning_swap_routed`) on a dedicated OS thread.
/// Progress is polled via `get_lightning_swap_progress`; completion fires `ln-swap://finished`
/// or `ln-swap://failed`.
pub async fn start_lightning_routed_swap(
    state: &Arc<AppState>,
    instance: &Arc<TakerInstance>,
    request: LightningSwapRequest,
) -> Result<(), AppError> {
    let _operation = SensitiveOperationGuard::acquire(
        &state.sensitive_operation_active,
        SensitiveOperation::StartSwap,
    )?;

    if request.amount_sats == 0 {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Enter a swap amount greater than 0 sats.",
        ));
    }
    let pick = |router: &Option<String>| {
        router
            .as_deref()
            .map(str::trim)
            .filter(|r| !r.is_empty())
            .map(str::to_owned)
    };
    let first_router = pick(&request.first_router);
    let second_router = pick(&request.second_router);

    if instance.swap_running() {
        return Err(AppError::swap_in_progress());
    }

    let (_, chain) = crate::ops::chain_backend::preflight_active(instance).await?;
    // OpenSwap #1298: a recorded but unsent claim can reveal the preimage too late.
    if !matches!(chain.as_deref(), Some("regtest" | "signet")) {
        return Err(AppError::new(ErrorCode::InvalidInput, "Routed Lightning swaps are limited to regtest and signet until claim recovery is safe."));
    }

    let started_at = now_secs();
    let initial = LightningSwapProgressDto {
        swap_id: None,
        phase: LightningSwapPhaseDto::Negotiating,
        amount_sats: request.amount_sats,
        first_router: first_router.clone(),
        second_router: second_router.clone(),
        min_confirmations: request.min_confirmations,
        funding_outpoint: None,
        claim_txid: None,
        error: None,
        report: None,
        started_at,
    };
    let (ready, started) = tokio::sync::oneshot::channel();

    let params = LnRoutedSwapParams {
        amount: Amount::from_sat(request.amount_sats),
        first_maker: first_router,
        second_maker: second_router,
        locktime: None,
        min_confirmations: request.min_confirmations,
    };

    let swap_state = Arc::clone(state);
    let swap_instance = Arc::clone(instance);
    std::thread::spawn(move || {
        let data_dir = swap_instance.data_dir.clone();
        let _log = crate::logging::wallet_scope(data_dir.clone());
        let mut guard = match try_lock_taker(&swap_instance.taker) {
            Ok(guard) => guard,
            Err(e) => {
                let _ = ready.send(Err(e));
                return;
            }
        };
        let Some(taker) = guard.as_mut() else {
            let _ = ready.send(Err(AppError::not_initialized()));
            return;
        };
        let check = (|| {
            if swap_instance.swap_running() {
                return Err(AppError::swap_in_progress());
            }
            refuse_while_claim_pending(taker)?;
            *swap_instance.active_ln_swap.lock()? = Some(initial);
            Ok(())
        })();
        if let Err(e) = check {
            let _ = ready.send(Err(e));
            return;
        }
        if ready.send(Ok(())).is_err() {
            if let Ok(mut p) = swap_instance.active_ln_swap.lock() {
                *p = None;
            }
            drop(guard);
            super::taker_wallet::release_if_unused(&swap_state, &data_dir);
            return;
        }
        let (recovery_watch, outcomes) = watch_recovery();
        let watched_instance = Arc::clone(&swap_instance);
        let watch = crate::logging::watch_thread_logs(move |target, line| {
            if target != "openswap::taker::lightning_swap" {
                return;
            }
            let Ok(mut guard) = watched_instance.active_ln_swap.lock() else {
                return;
            };
            let Some(progress) = guard.as_mut() else {
                return;
            };
            let before = (progress.swap_id.clone(), progress.claim_txid.clone());
            observe_log_line(progress, line);
            let Some(swap_id) = progress.swap_id.clone() else {
                return;
            };
            // Saved when hop 1 is funded and whenever the claim changes: the crate drops both
            // records before the swap returns, so a crash in between leaves this report as the
            // only evidence of the claim. Never logs: this runs inside the logger.
            if before != (progress.swap_id.clone(), progress.claim_txid.clone()) {
                let _ = save_lightning_report(
                    &watched_instance.data_dir,
                    &watched_instance.journal_key,
                    &pending_report(progress, swap_id),
                );
            }
        });

        // An earlier swap's records can still be open; only ones this swap added are its own.
        let earlier: Option<HashSet<String>> = taker
            .list_lightning_swaps()
            .ok()
            .map(|rows| rows.into_iter().map(|r| r.swap_id).collect());
        let result = taker.lightning_swap_routed(params);
        drop(watch);
        drop(recovery_watch);
        let as_of = now_secs();
        let records = taker.list_lightning_swaps();
        let pending = records.as_ref().map_or(true, |r| !r.is_empty());
        if pending {
            schedule_recovery(&swap_state, &swap_instance);
        }
        let own_id = swap_instance
            .active_ln_swap
            .lock()
            .ok()
            .and_then(|p| p.as_ref()?.swap_id.clone());
        let in_record = records.as_ref().ok().and_then(|rows| {
            rows.iter()
                .find(|r| {
                    r.swap_id.ends_with("-in")
                        && match &own_id {
                            Some(id) => r.swap_id.starts_with(id.as_str()),
                            None => earlier.as_ref().is_some_and(|e| !e.contains(&r.swap_id)),
                        }
                })
                .cloned()
        });
        let funding = in_record.as_ref().and_then(|r| r.funding_outpoint.clone());
        let outcomes = outcomes.take();
        let completed_at = now_secs();
        let duration_seconds = completed_at.saturating_sub(started_at);
        let wallet = swap_instance.data_dir.as_path();

        let result = result
            .map_err(|e| {
                let progress = get_lightning_swap_progress(&swap_instance).ok().flatten();
                let err = swap_error(e, progress.as_ref(), funding.clone(), records.is_err());
                // The hop 1 log line may never have been written, but the record knows the id.
                let swap_id = progress.as_ref().and_then(|p| p.swap_id.clone()).or_else(|| {
                    in_record
                        .as_ref()
                        .and_then(|r| r.swap_id.strip_suffix("-in"))
                        .map(str::to_owned)
                });
                if let (ErrorCode::ContractsBroadcasted, Some(p), Some(swap_id)) =
                    (err.code, progress.as_ref(), swap_id)
                {
                    let mut report = pending_report(p, swap_id);
                    report.sent_sats = in_record.as_ref().and_then(|r| r.value_sat);
                    if let Some(outpoint) = funding.clone() {
                        report.funding_outpoint = outpoint;
                    }
                    if let Err(save_err) =
                        save_lightning_report(wallet, &swap_instance.journal_key, &report)
                    {
                        log::warn!(
                            "could not save pending Lightning swap report: {}",
                            save_err.message
                        );
                    }
                }
                err
            })
            .map(|raw| {
                // A timed-out wait can settle during the crate's final recovery pass.
                let recovered = outcomes
                    .iter()
                    .filter_map(|s| confirmed_claim(s))
                    .find(|(id, _)| *id == raw.swap_id);
                let unresolved = records.as_ref().map_or(true, |rows| {
                    rows.iter().any(|r| r.swap_id.starts_with(raw.swap_id.as_str()))
                }) || outcomes
                        .iter()
                        .any(|s| s.starts_with(&format!("{}-out:", raw.swap_id)));
                let report = LightningSwapReportDto {
                    status: if unresolved && recovered.is_none() {
                        LightningReportStatusDto::Pending
                    } else {
                        LightningReportStatusDto::Finished
                    },
                    swap_id: raw.swap_id,
                    first_router: raw.first_maker,
                    second_router: raw.second_maker,
                    sent_sats: Some(raw.sent.to_sat()),
                    received_sats: raw.received.to_sat(),
                    first_fee_sats: Some(raw.first_fee.to_sat()),
                    second_fee_sats: Some(raw.second_fee.to_sat()),
                    funding_outpoint: raw.funding_outpoint.to_string(),
                    claim_txid: recovered
                        .map_or_else(|| raw.claim_txid.to_string(), |(_, txid)| txid),
                    refund_txids: Vec::new(),
                    min_confirmations: request.min_confirmations,
                    duration_seconds,
                    completed_at,
                };
                if let Err(e) = save_lightning_report(wallet, &swap_instance.journal_key, &report) {
                    log::warn!("could not save Lightning swap report: {}", e.message);
                }
                report
            });

        let mut progress = swap_instance
            .active_ln_swap
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let event = match result {
            Ok(report) => {
                let settling = report.status == LightningReportStatusDto::Pending;
                if settling {
                    schedule_recovery(&swap_state, &swap_instance);
                }
                let event = if settling {
                    AppEvent::LnSwapSettling(report.swap_id.clone())
                } else {
                    AppEvent::LnSwapFinished(report.swap_id.clone())
                };
                if let Some(p) = progress.as_mut() {
                    p.swap_id = Some(report.swap_id.clone());
                    p.first_router = Some(report.first_router.clone());
                    p.second_router = Some(report.second_router.clone());
                    p.funding_outpoint = Some(report.funding_outpoint.clone());
                    p.claim_txid = Some(report.claim_txid.clone());
                    p.phase = if settling {
                        LightningSwapPhaseDto::Settling
                    } else {
                        LightningSwapPhaseDto::Finished
                    };
                    p.report = Some(report);
                }
                event
            }
            Err(err) => {
                if let Some(p) = progress.as_mut() {
                    if funding.is_some() {
                        p.funding_outpoint = funding;
                    }
                    // As for the pending report above: without the id, the refund that settles
                    // that report never reaches this live entry.
                    if p.swap_id.is_none() && err.code == ErrorCode::ContractsBroadcasted {
                        p.swap_id = in_record
                            .as_ref()
                            .and_then(|r| r.swap_id.strip_suffix("-in"))
                            .map(str::to_owned);
                    }
                    p.phase = LightningSwapPhaseDto::Failed;
                    p.error = Some(err.message.clone());
                }
                // Scheduled while `progress` is held, as on success: a worker ending now reads
                // the terminal phase and reschedules, so the swap's earlier call may have been
                // refused only by a worker that has since gone.
                let report_pending =
                    lightning_reports(wallet, &swap_instance.journal_key).map_or(true, |reports| {
                        reports
                            .values()
                            .any(|r| r.status == LightningReportStatusDto::Pending)
                    });
                if pending || report_pending {
                    schedule_recovery(&swap_state, &swap_instance);
                }
                AppEvent::LnSwapFailed(err)
            }
        };
        drop(progress);
        swap_state.events.publish_for(wallet, event);
        // The crate's pass at the end of the swap also settles older swaps' records; a refund
        // it broadcast is only known from these outcomes.
        reconcile(
            &swap_state,
            &swap_instance,
            &outcomes,
            records.as_ref().ok().map(Vec::as_slice),
            as_of,
        );
        // Held until here: a recovery pass taking the taker earlier could settle this swap's
        // report, and the save above would then overwrite it with this thread's older copy.
        drop(guard);
        crate::ops::taker_wallet::release_if_unused(&swap_state, wallet);
    });

    started.await.map_err(AppError::internal)?
}

/// What is known of a routed swap before the crate returns its own numbers: the amount asked
/// for, and nothing received or charged yet.
fn pending_report(p: &LightningSwapProgressDto, swap_id: String) -> LightningSwapReportDto {
    let now = now_secs();
    LightningSwapReportDto {
        status: LightningReportStatusDto::Pending,
        swap_id,
        first_router: p.first_router.clone().unwrap_or_default(),
        second_router: p.second_router.clone().unwrap_or_default(),
        sent_sats: None,
        // Hop 2 pays out exactly the requested amount, so once its claim is out that is what
        // arrives (before the claim's mining fee), whether or not its record survives.
        received_sats: if p.claim_txid.is_some() { p.amount_sats } else { 0 },
        first_fee_sats: None,
        second_fee_sats: None,
        funding_outpoint: p.funding_outpoint.clone().unwrap_or_default(),
        claim_txid: p.claim_txid.clone().unwrap_or_default(),
        refund_txids: Vec::new(),
        min_confirmations: p.min_confirmations,
        duration_seconds: now.saturating_sub(p.started_at),
        completed_at: now,
    }
}

/// Refuses a new swap while a routed swap's hop 2 claim may still need a rebroadcast or fee bump.
/// Any swap holds the taker for its whole run, which pauses Lightning recovery, and a claim left
/// unconfirmed past its window lets the second router refund after the preimage is out. A claim
/// that is not authorized can only end in that refund, so it does not hold swaps back.
pub(crate) fn refuse_while_claim_pending(taker: &Taker) -> Result<(), AppError> {
    let pending = taker.list_lightning_swaps()?.iter().any(|r| {
        r.direction == "swap-out" && r.funding_outpoint.is_some() && r.holds_preimage && r.claim_authorized
    });
    if pending {
        return Err(AppError::new(
            ErrorCode::SwapInProgress,
            "A Lightning swap is still waiting for its claim to confirm. Start this swap once it does, usually within a block or two.",
        ));
    }
    Ok(())
}

fn swap_error(
    error: TakerError,
    progress: Option<&LightningSwapProgressDto>,
    funding: Option<String>,
    records_unavailable: bool,
) -> AppError {
    let cause = AppError::from(error);
    if funding.is_none()
        && !records_unavailable
        && !progress.is_some_and(|p| p.phase >= LightningSwapPhaseDto::Funding)
    {
        return cause;
    }
    let outpoint = funding.or_else(|| progress.and_then(|p| p.funding_outpoint.clone()));
    let reason = cause.message.trim().trim_end_matches('.');
    let message = if reason.is_empty() {
        "Your funds may already be committed. Keep Portal open so it can finish the swap or refund them after the refund delay.".into()
    } else {
        format!(
            "{reason}. Your funds may already be committed. Keep Portal open so it can finish the swap or refund them after the refund delay."
        )
    };
    let mut err = AppError::new(ErrorCode::ContractsBroadcasted, message);
    err.details = Some(serde_json::json!({"fundingOutpoint": outpoint}));
    err
}

pub fn get_lightning_swap_progress(
    instance: &TakerInstance,
) -> Result<Option<LightningSwapProgressDto>, AppError> {
    Ok(instance.active_ln_swap.lock()?.clone())
}

pub fn clear_lightning_swap_progress(instance: &TakerInstance) -> Result<(), AppError> {
    let mut guard = instance.active_ln_swap.lock()?;
    if guard.as_ref().is_some_and(|p| p.phase.is_running()) {
        return Err(AppError::swap_in_progress());
    }
    *guard = None;
    Ok(())
}

pub async fn list_lightning_swap_reports(
    instance: &Arc<TakerInstance>,
) -> Result<Vec<LightningSwapReportDto>, AppError> {
    let instance = instance.clone();
    tokio::task::spawn_blocking(move || {
        let mut list: Vec<_> = lightning_reports(&instance.data_dir, &instance.journal_key)?
            .into_values()
            .collect();
        list.sort_by_key(|a| std::cmp::Reverse(a.completed_at));
        Ok(list)
    })
    .await
    .map_err(AppError::internal)?
}

/// Lists unresolved Lightning swap records via `Taker::list_lightning_swaps` (redacted —
/// no preimages or keys cross IPC). Fails fast with `SwapInProgress` while a swap holds the taker.
pub async fn list_pending_lightning_swaps(
    instance: &Arc<TakerInstance>,
) -> Result<Vec<PendingLightningSwapDto>, AppError> {
    let instance = instance.clone();
    tokio::task::spawn_blocking(move || {
        let _log = crate::logging::wallet_scope(instance.data_dir.clone());
        let records = {
            let guard = try_lock_taker(&instance.taker)?;
            let Some(taker) = guard.as_ref() else {
                return Err(AppError::not_initialized());
            };
            taker.list_lightning_swaps()?
        };
        let chain = if records.is_empty() {
            None
        } else {
            chain_view(&instance, &records).ok()
        };
        Ok(records
            .into_iter()
            .map(|s| {
                let blocks_until_refund = chain.as_ref().and_then(|(tip, heights)| {
                    let confirmed = heights.get(&s.swap_id).copied().flatten()?;
                    let unlock = confirmed.saturating_add(u64::from(s.locktime));
                    Some(unlock.saturating_sub(tip.saturating_add(1)))
                });
                PendingLightningSwapDto {
                    swap_id: s.swap_id,
                    direction: s.direction,
                    locktime: s.locktime,
                    funding_outpoint: s.funding_outpoint,
                    value_sat: s.value_sat,
                    holds_preimage: s.holds_preimage,
                    claim_authorized: s.claim_authorized,
                    blocks_until_refund,
                }
            })
            .collect())
    })
    .await
    .map_err(AppError::internal)?
}

// The crate runs recovery internally on unlock and after a claim. Only its log
// identifies which spend confirmed, including a fee-bumped replacement.
pub(super) fn watch_recovery() -> (crate::logging::ThreadLogGuard, Rc<RefCell<Vec<String>>>) {
    let lines = Rc::new(RefCell::new(Vec::new()));
    let observed = lines.clone();
    let watch = crate::logging::watch_thread_logs(move |target, line| {
        if target == "openswap::taker::lightning_swap" {
            if let Some(row) = line
                .strip_prefix("Lightning recovery (startup): ")
                .or_else(|| line.strip_prefix("Lightning recovery (after a swap-out claim): "))
            {
                observed.borrow_mut().push(row.to_owned());
            } else if let Some(payload) = line
                .strip_prefix("Lightning recovery (startup) failed: General(")
                .or_else(|| {
                    line.strip_prefix(
                        "Lightning recovery (after a swap-out claim) failed: General(",
                    )
                })
                .and_then(|s| {
                    s.split_once("); its records are kept")
                        .map(|(payload, _)| payload)
                })
            {
                // In a partial pass the crate logs all records in one `{:?}`-escaped string.
                let message = debug_string(payload);
                if let Some(rows) = partial_outcomes(&message) {
                    observed.borrow_mut().extend(rows);
                }
            } else if let Some((record, txid)) = line.split_once(": recovery spend broadcast in ") {
                // A pass that broadcasts and then fails a later check returns no row naming
                // the spend, and it may confirm before the next pass reads it back.
                observed
                    .borrow_mut()
                    .push(format!("{record}: recovery {txid} broadcast, awaiting confirmation"));
            }
        }
    });
    (watch, lines)
}

/// Undoes a `{:?}`-formatted string. Mostly JSON-compatible, but Rust's `\u{..}` escapes are
/// not, so a nested error carrying one falls back to undoing the escapes outcome lines contain.
fn debug_string(payload: &str) -> String {
    serde_json::from_str::<String>(payload).unwrap_or_else(|_| {
        payload
            .trim_matches('"')
            .replace("\\n", "\n")
            .replace("\\\"", "\"")
            .replace("\\\\", "\\")
    })
}

fn confirmed_claim(row: &str) -> Option<(&str, String)> {
    let (id, txid) = row.split_once("-out: recovered via our claim ")?;
    if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some((
        id,
        txid.parse::<openswap::bitcoin::Txid>().ok()?.to_string(),
    ))
}

/// Settles pending reports from one recovery pass. `records` is what the wallet still holds
/// after the pass, or `None` if it could not be read: a report settles as refunded or failed
/// only once neither of its hops has a record left, since until then recovery may still pay.
/// Returns whether a report is still pending afterwards. `as_of` is when `records` was read:
/// a report saved since then may belong to a swap those records predate, so its settlement
/// waits a pass. Its refund and claim txids are taken now: a later pass may not name them.
pub(super) fn reconcile(
    state: &AppState,
    instance: &TakerInstance,
    outcomes: &[String],
    records: Option<&[LnSwapStatus]>,
    as_of: u64,
) -> bool {
    let _one = instance
        .ln_reconcile
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let wallet = &instance.data_dir;
    let key = &instance.journal_key;
    let reports = match lightning_reports(wallet, key) {
        Ok(r) => r,
        // Unknown counts as unsettled: recovery keeps polling rather than ending on a read
        // that may succeed next time.
        Err(e) => {
            log::warn!("Cannot read Lightning reports: {}", e.message);
            return true;
        }
    };
    let mut unsettled = false;
    for mut report in reports
        .into_values()
        .filter(|r| r.status == LightningReportStatusDto::Pending)
    {
        let fresh = report.completed_at >= as_of;
        let id = report.swap_id.clone();
        let hop = |suffix: &str| {
            records.and_then(|rows| rows.iter().find(|r| r.swap_id == format!("{id}{suffix}")))
        };
        let before = (report.sent_sats, report.received_sats);
        // Only a report the swap never filled in: one it did carries the routers' own numbers.
        // Zero fees mark one saved before fees were optional.
        if report.first_fee_sats.unwrap_or(0) == 0 && report.second_fee_sats.unwrap_or(0) == 0 {
            if let Some(value) = hop("-in").and_then(|r| r.value_sat) {
                report.sent_sats = Some(value);
            }
            if let Some(value) = hop("-out").and_then(|r| r.value_sat) {
                report.received_sats = value;
            }
        }
        let mut changed = before != (report.sent_sats, report.received_sats);
        for txid in spends_broadcast(&id, "-in", outcomes) {
            if !report.refund_txids.contains(&txid) {
                report.refund_txids.push(txid);
                changed = true;
            }
        }
        // A fee-bumped claim: the crate drops the record when it confirms, so the report must
        // already name it if a crash then loses that pass's outcome.
        if let Some(txid) = spends_broadcast(&id, "-out", outcomes).pop() {
            if txid != report.claim_txid {
                report.claim_txid = txid;
                changed = true;
            }
        }
        let settled = match settlement(&id, outcomes, records).filter(|_| !fresh) {
            None if fresh => None,
            // A hop 1 record can outlive a confirmed claim: router 1 sweeps it in its own time.
            None if !report.claim_txid.is_empty() => {
                match first_confirmed(instance, std::slice::from_ref(&report.claim_txid)) {
                    Ok(confirmed) => {
                        confirmed.map(|txid| (LightningReportStatusDto::Finished, txid))
                    }
                    Err(e) => {
                        log::warn!("Cannot check the swap claim: {}", e.message);
                        None
                    }
                }
            }
            None => None,
            Some(Settlement::Claimed(txid)) => Some((LightningReportStatusDto::Finished, txid)),
            Some(Settlement::Resolved) => {
                match resolved_status(&report, |txids| first_confirmed(instance, txids)) {
                    Ok(settled) => Some(settled),
                    // Unknown, not failed: the next pass, or the next unlock, asks again.
                    Err(e) => {
                        log::warn!("Cannot check how the swap settled: {}", e.message);
                        None
                    }
                }
            }
        };
        if settled.is_none() {
            unsettled |= report.status == LightningReportStatusDto::Pending;
        }
        if settled.is_none() && !changed {
            continue;
        }
        if let Some((status, txid)) = &settled {
            let started = report.completed_at.saturating_sub(report.duration_seconds);
            report.completed_at = now_secs();
            report.duration_seconds = report.completed_at.saturating_sub(started);
            report.status = *status;
            if *status == LightningReportStatusDto::Finished {
                report.claim_txid = txid.clone();
            }
        }
        if let Err(e) = save_lightning_report(wallet, key, &report) {
            log::warn!("Cannot save recovered Lightning report: {}", e.message);
            // Still pending on disk, so recovery must keep running to save it again.
            unsettled = true;
            continue;
        }
        let Some((status, _)) = settled else {
            continue;
        };
        if let Ok(mut progress) = instance.active_ln_swap.lock() {
            if let Some(p) = progress
                .as_mut()
                .filter(|p| p.swap_id.as_deref() == Some(id.as_str()))
            {
                p.claim_txid = Some(report.claim_txid.clone());
                (p.phase, p.error) = match status {
                    LightningReportStatusDto::Finished => (LightningSwapPhaseDto::Finished, None),
                    LightningReportStatusDto::Refunded => (
                        LightningSwapPhaseDto::Failed,
                        Some("The swap did not complete. Your hop 1 funds were refunded.".into()),
                    ),
                    _ => (
                        LightningSwapPhaseDto::Failed,
                        Some("The swap did not complete. See the swap report.".into()),
                    ),
                };
                p.report = Some(report.clone());
            }
        }
        let event = match status {
            LightningReportStatusDto::Finished => AppEvent::LnSwapFinished(id),
            LightningReportStatusDto::Refunded | LightningReportStatusDto::Failed => {
                AppEvent::LnSwapUpdated(id)
            }
            _ => continue,
        };
        state.events.publish_for(wallet, event);
    }
    unsettled
}

enum Settlement {
    Claimed(String),
    /// Both hop records are gone without our claim: refunded or lost, which only the chain says.
    Resolved,
}

/// Where a pending report stands after a pass, if it moved. Tested apart from `reconcile`,
/// which needs a whole open wallet.
fn settlement(id: &str, outcomes: &[String], records: Option<&[LnSwapStatus]>) -> Option<Settlement> {
    if let Some((_, txid)) = outcomes
        .iter()
        .filter_map(|s| confirmed_claim(s))
        .find(|(claimed, _)| *claimed == id)
    {
        return Some(Settlement::Claimed(txid));
    }
    let open = records?
        .iter()
        .any(|r| r.swap_id == format!("{id}-in") || r.swap_id == format!("{id}-out"));
    (!open).then_some(Settlement::Resolved)
}

/// How a report whose hops are both gone ended, from which of its transactions confirmed.
/// The claim is checked first: a pass that settled it earlier, such as the crate's own one
/// right after the claim, leaves no outcome line for a later pass to match.
fn resolved_status(
    report: &LightningSwapReportDto,
    confirmed: impl Fn(&[String]) -> Result<Option<String>, AppError>,
) -> Result<(LightningReportStatusDto, String), AppError> {
    let claim = (!report.claim_txid.is_empty()).then(|| report.claim_txid.clone());
    if let Some(txid) = confirmed(claim.as_slice())? {
        return Ok((LightningReportStatusDto::Finished, txid));
    }
    Ok(match confirmed(&report.refund_txids)? {
        Some(txid) => (LightningReportStatusDto::Refunded, txid),
        None => (LightningReportStatusDto::Failed, String::new()),
    })
}

/// Txids a pass broadcast for one hop of `id` (`-in`: hop 1 refunds, `-out`: hop 2 claims). A
/// swap-in record resolves as "already resolved" whoever spent it, and a spend usually
/// confirms a pass after it went out.
fn spends_broadcast(id: &str, hop: &str, outcomes: &[String]) -> Vec<String> {
    let prefix = format!("{id}{hop}: ");
    outcomes
        .iter()
        .filter_map(|s| s.strip_prefix(&prefix))
        .filter_map(|rest| {
            rest.strip_prefix("recovered via ")
                .or_else(|| rest.strip_prefix("recovery "))
        })
        .filter_map(|rest| rest.split_whitespace().next()?.parse::<Txid>().ok())
        .map(|txid| txid.to_string())
        .collect()
}

fn partial_outcomes(message: &str) -> Option<Vec<String>> {
    let (header, outcomes) = message.split_once('\n')?;
    if !header.starts_with("Lightning recovery failed for ") || outcomes.is_empty() {
        return None;
    }
    Some(outcomes.lines().map(str::to_owned).collect())
}

/// The first of `txids` the chain has confirmed.
fn first_confirmed(instance: &TakerInstance, txids: &[String]) -> Result<Option<String>, AppError> {
    crate::ops::chain_backend::with_chain(
        &instance.chain_backend,
        &instance.wallet_name,
        Some(instance.socks_port),
        |chain| {
            for txid in txids {
                if let Ok(parsed) = txid.parse::<Txid>() {
                    if chain.tx_block_height(&parsed)?.is_some() {
                        return Ok(Some(txid.clone()));
                    }
                }
            }
            Ok(None)
        },
    )
}

/// Tip height and, per swap-in record, the height its funding confirmed at. Bounded, so a
/// backend that is down fails here instead of inside the crate's pass, whose closing wallet
/// sync retries forever while holding the taker (openswap #1252).
fn chain_view(
    instance: &TakerInstance,
    records: &[LnSwapStatus],
) -> Result<(u64, HashMap<String, Option<u64>>), AppError> {
    crate::ops::chain_backend::with_chain(
        &instance.chain_backend,
        &instance.wallet_name,
        Some(instance.socks_port),
        |chain| {
            let tip = chain.get_block_count()?;
            let mut heights = HashMap::new();
            for record in records {
                let txid = record
                    .funding_outpoint
                    .as_deref()
                    .and_then(|o| o.split_once(':'))
                    .and_then(|(txid, _)| txid.parse::<Txid>().ok());
                if let Some(txid) = txid {
                    heights.insert(record.swap_id.clone(), chain.tx_block_height(&txid)?);
                }
            }
            Ok((tip, heights))
        },
    )
}

/// Swap-in records take a fresh wallet address on every pass (the crate builds the refund
/// before learning it cannot confirm yet), so until their CSV refund is spendable they are
/// checked only this often, to drop one the router has claimed. That keeps a 200-block
/// refund wait to a handful of addresses, well inside the gap limit a restore scans.
const REFUND_WAIT_CHECK_BLOCKS: u64 = 36;

fn pass_due(
    records: &[LnSwapStatus],
    tip: u64,
    heights: &HashMap<String, Option<u64>>,
    last_pass_tip: Option<u64>,
) -> bool {
    if last_pass_tip == Some(tip) {
        return false;
    }
    if last_pass_tip.is_none_or(|last| tip.saturating_sub(last) >= REFUND_WAIT_CHECK_BLOCKS) {
        return true;
    }
    records.iter().any(|r| {
        // Swap-out claims are rebroadcast and fee-bumped every block, and a record with no
        // funding is dropped without touching the wallet.
        if !r.swap_id.ends_with("-in") || r.funding_outpoint.is_none() {
            return true;
        }
        heights
            .get(&r.swap_id)
            .copied()
            .flatten()
            .is_some_and(|confirmed| tip + 1 >= confirmed + u64::from(r.locktime))
    })
}

fn recovery_pass(
    state: &AppState,
    instance: &TakerInstance,
    taker: &Taker,
) -> Result<Vec<String>, AppError> {
    let (watch, logged) = watch_recovery();
    let rows = match taker.recover_lightning_swaps() {
        Ok(rows) => Some(rows),
        Err(TakerError::General(msg)) => partial_outcomes(&msg),
        Err(_) => None,
    };
    drop(watch);
    let mut seen = logged.take();
    seen.extend(rows.iter().flatten().cloned());
    let as_of = now_secs();
    let remaining = taker.list_lightning_swaps().ok();
    reconcile(state, instance, &seen, remaining.as_deref(), as_of);
    let rows = rows.ok_or_else(|| {
        AppError::new(
            ErrorCode::RpcUnreachable,
            "Could not check Lightning swaps. Check the chain connection and keep Portal running.",
        )
    })?;
    Ok(rows
        .iter()
        .filter_map(|row| {
            let (id, result) = row.split_once(": ")?;
            let hash = id
                .strip_suffix("-in")
                .or_else(|| id.strip_suffix("-out"))
                .unwrap_or(id);
            if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
                return None;
            }
            let status = if result.starts_with("recovery failed") {
                "check failed, record kept"
            } else if confirmed_claim(row).is_some() {
                "claim confirmed"
            } else if result.starts_with("the maker's refund confirmed") {
                "router refund confirmed"
            } else if result.starts_with("already resolved") || result.starts_with("recovered via ")
            {
                "resolved on-chain"
            } else {
                "pending"
            };
            Some(format!("{id}: {status}"))
        })
        .collect())
}

const RECOVERY_POLL: Duration = Duration::from_secs(60);

// One worker owns the keepalive until the wallet has no more HTLC records.
// Sleep without holding either the taker mutex or a strong wallet reference.
pub(super) fn schedule_recovery(state: &Arc<AppState>, instance: &Arc<TakerInstance>) {
    if instance.ln_recovery.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = Arc::downgrade(state);
    let wallet = Arc::downgrade(instance);
    std::thread::spawn(move || {
        let mut last_pass_tip = None;
        loop {
            std::thread::sleep(RECOVERY_POLL);
            let (Some(state), Some(instance)) = (app.upgrade(), wallet.upgrade()) else {
                break;
            };
            if !instance.ln_recovery.load(Ordering::Acquire) {
                break;
            }
            if instance.swap_running() {
                continue;
            }
            let _log = crate::logging::wallet_scope(instance.data_dir.clone());
            let as_of = now_secs();
            let records = {
                let Ok(guard) = try_lock_taker(&instance.taker) else {
                    continue;
                };
                let Some(taker) = guard.as_ref() else {
                    break;
                };
                taker.list_lightning_swaps()
            };
            let done = match records {
                // A broadcast claim is read from the chain without a taker pass, so a settling
                // swap clears within a poll of confirming rather than at the next due pass.
                // An unreadable report journal is no work for the wallet: with no records left
                // there is nothing to recover, so the wallet may close and its next unlock retries.
                Ok(records) if records.is_empty() => {
                    !reconcile(&state, &instance, &[], Some(&records), as_of)
                        || lightning_reports(&instance.data_dir, &instance.journal_key).is_err()
                }
                Ok(records) => {
                    reconcile(&state, &instance, &[], Some(&records), as_of);
                    let due = match chain_view(&instance, &records) {
                        Ok((tip, heights)) => {
                            pass_due(&records, tip, &heights, last_pass_tip).then_some(tip)
                        }
                        Err(e) => {
                            log::warn!("Lightning recovery waits for the chain backend: {}", e.message);
                            None
                        }
                    };
                    let Some(tip) = due else {
                        continue;
                    };
                    let Ok(guard) = try_lock_taker(&instance.taker) else {
                        continue;
                    };
                    let Some(taker) = guard.as_ref() else {
                        break;
                    };
                    // Recorded even for a failed pass: retrying within the block would only
                    // take another address for the same answer.
                    last_pass_tip = Some(tip);
                    match recovery_pass(&state, &instance, taker) {
                        Err(e) => log::warn!("{}", e.message),
                        Ok(rows) => {
                            for row in rows {
                                log::info!("Lightning recovery: {row}");
                            }
                        }
                    }
                    // The next poll ends the loop once no report is left pending either.
                    false
                }
                Err(_) => false,
            };
            if done {
                instance.ln_recovery.store(false, Ordering::Release);
                // A swap that settled meanwhile saw the flag still set and left its recovery to
                // this worker. A swap still running schedules its own when it ends.
                let again = !instance.swap_running()
                    // An unreadable journal does not count: see the empty-records case above.
                    && (lightning_reports(&instance.data_dir, &instance.journal_key).is_ok_and(
                        |reports| {
                            reports
                                .values()
                                .any(|r| r.status == LightningReportStatusDto::Pending)
                        },
                    ) || try_lock_taker(&instance.taker).map_or(true, |guard| {
                        guard.as_ref().is_some_and(|taker| {
                            taker.list_lightning_swaps().map_or(true, |rows| !rows.is_empty())
                        })
                    }));
                if again {
                    schedule_recovery(&state, &instance);
                } else {
                    super::taker_wallet::release_if_unused(&state, &instance.data_dir);
                }
                break;
            }
        }
    });
}

pub async fn recover_lightning_swaps(
    state: &Arc<AppState>,
    instance: &Arc<TakerInstance>,
) -> Result<Vec<String>, AppError> {
    if instance.swap_running() {
        return Err(AppError::swap_in_progress());
    }
    let instance = instance.clone();
    let state = state.clone();
    tokio::task::spawn_blocking(move || {
        let _log = crate::logging::wallet_scope(instance.data_dir.clone());
        // Probed first, so a backend that is down fails this call rather than pinning the
        // taker in the crate's endless closing sync.
        chain_view(&instance, &[])?;
        let guard = try_lock_taker(&instance.taker)?;
        let taker = guard.as_ref().ok_or_else(AppError::not_initialized)?;
        recovery_pass(&state, &instance, taker)
    })
    .await
    .map_err(AppError::internal)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn funded_failures_warn_even_without_a_progress_log() {
        let mut progress = sample_progress();
        let error = || TakerError::General("interrupted".into());
        let funded = swap_error(error(), Some(&progress), Some("tx:1".into()), false);
        assert_eq!(funded.code, ErrorCode::ContractsBroadcasted);
        assert_eq!(funded.details.unwrap()["fundingOutpoint"], "tx:1");
        assert_eq!(
            swap_error(error(), Some(&progress), None, false).code,
            ErrorCode::Internal
        );
        progress.phase = LightningSwapPhaseDto::Routing;
        assert_eq!(
            swap_error(error(), Some(&progress), None, false).code,
            ErrorCode::ContractsBroadcasted
        );
    }

    #[test]
    fn routed_request_leaves_routers_to_openswap_and_rejects_locktime() {
        let mut request = serde_json::json!({"amountSats":1000,"minConfirmations":1});
        assert!(serde_json::from_value::<LightningSwapRequest>(request.clone()).is_ok());
        request["firstRouter"] = "a".into();
        assert!(serde_json::from_value::<LightningSwapRequest>(request.clone()).is_ok());
        request["locktime"] = 1.into();
        assert!(serde_json::from_value::<LightningSwapRequest>(request).is_err());
    }

    #[test]
    fn partial_pass_keeps_confirmations_beside_failures() {
        let id = "ab".repeat(32);
        let tx = "01".repeat(32);
        let error = format!("Lightning recovery failed for 1 of 2 record(s); every record was tried, and the failed ones are kept:\n{id}-in: recovery failed: error\n{id}-out: recovered via our claim {tx}");
        let rows = partial_outcomes(&error).unwrap();
        assert_eq!(rows.len(), 2);
        assert!(confirmed_claim(&rows[0]).is_none());
        assert_eq!(confirmed_claim(&rows[1]), Some((id.as_str(), tx)));
        assert!(partial_outcomes("unrelated error").is_none());
    }

    #[test]
    fn only_confirmed_wallet_claims_settle_reports() {
        let id = "ab".repeat(32);
        let tx = "12".repeat(32);
        assert_eq!(
            confirmed_claim(&format!("{id}-out: recovered via our claim {tx}")),
            Some((id.as_str(), tx.clone()))
        );
        for row in [
            format!("{id}-in: recovered via our claim {tx}"),
            format!("{id}-out: recovered via {tx}"),
            format!("{id}-out: recovered via our claim invalid"),
            format!("{id}-out: the maker's refund confirmed"),
        ] {
            assert!(confirmed_claim(&row).is_none());
        }
    }

    fn record(swap_id: &str, funding: Option<&str>, locktime: u16) -> LnSwapStatus {
        LnSwapStatus {
            swap_id: swap_id.into(),
            direction: if swap_id.ends_with("-in") { "swap-in" } else { "swap-out" }.into(),
            locktime,
            funding_outpoint: funding.map(str::to_owned),
            value_sat: Some(10_000),
            holds_preimage: true,
            claim_authorized: true,
        }
    }

    #[test]
    fn refund_waits_spend_few_addresses() {
        let txid = "aa".repeat(32);
        let funded = format!("{txid}:0");
        let waiting = [record("x-in", Some(&funded), 144)];
        let heights = HashMap::from([("x-in".to_string(), Some(100))]);
        assert!(pass_due(&waiting, 110, &heights, None));
        assert!(!pass_due(&waiting, 110, &heights, Some(110)));
        assert!(!pass_due(&waiting, 111, &heights, Some(110)));
        assert!(pass_due(&waiting, 146, &heights, Some(110)));
        // Mature: refund can confirm in the next block.
        assert!(pass_due(&waiting, 243, &heights, Some(242)));
        let unconfirmed = HashMap::from([("x-in".to_string(), None)]);
        assert!(!pass_due(&waiting, 300, &unconfirmed, Some(299)));
        let claiming = [record("x-in", Some(&funded), 144), record("x-out", Some(&funded), 20)];
        assert!(pass_due(&claiming, 111, &heights, Some(110)));
        assert!(pass_due(&[record("x-in", None, 144)], 111, &heights, Some(110)));
    }

    #[test]
    fn reports_settle_only_once_both_hops_are_gone() {
        let id = "ab".repeat(32);
        let tx = "12".repeat(32);
        let in_left = [record(&format!("{id}-in"), None, 144)];
        let claim = vec![format!("{id}-out: recovered via our claim {tx}")];
        assert!(matches!(
            settlement(&id, &claim, Some(&in_left)),
            Some(Settlement::Claimed(t)) if t == tx
        ));
        assert!(settlement(&id, &[], Some(&in_left)).is_none());
        assert!(settlement(&id, &[], None).is_none());
        assert!(matches!(settlement(&id, &[], Some(&[])), Some(Settlement::Resolved)));
    }

    #[test]
    fn a_confirmed_claim_settles_as_finished_before_refunds_are_checked() {
        let claim = "11".repeat(32);
        let refund = "22".repeat(32);
        let report = |claim_txid: &str, refunds: &[&str]| LightningSwapReportDto {
            status: LightningReportStatusDto::Pending,
            swap_id: "ab".repeat(32),
            first_router: "r1.onion:6102".into(),
            second_router: "r2.onion:6102".into(),
            sent_sats: Some(51_000),
            received_sats: 50_000,
            first_fee_sats: Some(500),
            second_fee_sats: Some(500),
            funding_outpoint: "0000:0".into(),
            claim_txid: claim_txid.into(),
            refund_txids: refunds.iter().map(|t| t.to_string()).collect(),
            min_confirmations: 1,
            duration_seconds: 12,
            completed_at: 1_700_000_000,
        };
        let status = |r: &LightningSwapReportDto, confirmed: Vec<String>| {
            resolved_status(r, |txids: &[String]| {
                Ok(txids.iter().find(|t| confirmed.contains(t)).cloned())
            })
            .unwrap()
        };
        assert_eq!(
            status(&report(&claim, &[&refund]), vec![claim.clone()]),
            (LightningReportStatusDto::Finished, claim.clone())
        );
        assert_eq!(
            status(&report(&claim, &[&refund]), vec![refund.clone()]),
            (LightningReportStatusDto::Refunded, refund.clone())
        );
        assert_eq!(
            status(&report("", &[&refund]), vec![claim.clone(), refund.clone()]),
            (LightningReportStatusDto::Refunded, refund.clone())
        );
        assert_eq!(
            status(&report(&claim, &[]), Vec::new()),
            (LightningReportStatusDto::Failed, String::new())
        );
        let down = |_: &[String]| -> Result<Option<String>, AppError> {
            Err(AppError::new(ErrorCode::RpcUnreachable, "down"))
        };
        assert!(resolved_status(&report(&claim, &[]), down).is_err());
    }

    #[test]
    fn refunds_are_remembered_from_every_pass() {
        let id = "ab".repeat(32);
        let first = "12".repeat(32);
        let second = "34".repeat(32);
        let rows = vec![
            format!("{id}-in: recovery {first} broadcast, awaiting confirmation"),
            format!("{id}-in: recovered via {second}"),
            format!("{id}-in: already resolved on-chain"),
            format!("{id}-in: refund not yet mature (locktime 144); retry later"),
            format!("{id}-out: recovered via our claim {first}"),
            format!("{}-in: recovered via {first}", "cd".repeat(32)),
        ];
        assert_eq!(spends_broadcast(&id, "-in", &rows), vec![first.clone(), second]);
        let bumped = "56".repeat(32);
        let claims = vec![
            format!("{id}-out: recovery {bumped} broadcast, awaiting confirmation"),
            format!("{id}-out: recovered via our claim {first}"),
        ];
        assert_eq!(spends_broadcast(&id, "-out", &claims), vec![bumped]);
    }

    #[test]
    fn partial_pass_survives_rust_escapes() {
        let id = "ab".repeat(32);
        let tx = "01".repeat(32);
        let message = format!(
            "Lightning recovery failed for 1 of 2 record(s); kept:\n{id}-in: recovery failed: Io(\"\u{1b}\")\n{id}-out: recovered via our claim {tx}"
        );
        let payload = format!("{message:?}");
        assert!(serde_json::from_str::<String>(&payload).is_err());
        let rows = partial_outcomes(&debug_string(&payload)).unwrap();
        assert_eq!(confirmed_claim(&rows[1]), Some((id.as_str(), tx)));
    }

    fn sample_progress() -> LightningSwapProgressDto {
        LightningSwapProgressDto {
            swap_id: None,
            phase: LightningSwapPhaseDto::Negotiating,
            amount_sats: 50_000,
            first_router: None,
            second_router: None,
            min_confirmations: 1,
            funding_outpoint: None,
            claim_txid: None,
            error: None,
            report: None,
            started_at: 100,
        }
    }

    #[test]
    fn a_report_saved_mid_swap_leaves_unknown_figures_unknown() {
        let mut p = sample_progress();
        let funded = pending_report(&p, "abc".into());
        assert_eq!((funded.sent_sats, funded.received_sats), (None, 0));
        assert_eq!((funded.first_fee_sats, funded.second_fee_sats), (None, None));
        // Once the claim is out, hop 2 pays exactly the amount asked for.
        p.claim_txid = Some("ff".repeat(32));
        let claimed = pending_report(&p, "abc".into());
        assert_eq!((claimed.sent_sats, claimed.received_sats), (None, 50_000));
    }

    #[test]
    fn routed_log_lines_advance_progress_in_order() {
        let mut p = sample_progress();
        observe_log_line(
            &mut p,
            "HTLC funding broadcast: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:0, waiting for 1 conf",
        );
        assert_eq!(p.phase, LightningSwapPhaseDto::Funding);
        assert_eq!(
            p.funding_outpoint.as_deref(),
            Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:0")
        );

        observe_log_line(
            &mut p,
            "routed swap deadbeef: hop 1 funded at aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:0",
        );
        assert_eq!(p.phase, LightningSwapPhaseDto::Routing);
        assert_eq!(p.swap_id.as_deref(), Some("deadbeef"));

        observe_log_line(
            &mut p,
            "routed swap deadbeef: hop 2 claimed in bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        );
        assert_eq!(p.phase, LightningSwapPhaseDto::Claiming);
        assert_eq!(
            p.claim_txid.as_deref(),
            Some("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")
        );

        let bumped = "cc".repeat(32);
        observe_log_line(&mut p, &format!("deadbeef-out: recovery spend broadcast in {bumped}"));
        assert_eq!(p.claim_txid.as_deref(), Some(bumped.as_str()));
        // Another swap's lines, and hop 1 refunds, are not this swap's claim.
        observe_log_line(&mut p, &format!("feedface-out: recovered via our claim {}", "dd".repeat(32)));
        observe_log_line(&mut p, &format!("deadbeef-in: recovery spend broadcast in {}", "ee".repeat(32)));
        assert_eq!(p.claim_txid.as_deref(), Some(bumped.as_str()));
        let confirmed = "ff".repeat(32);
        observe_log_line(&mut p, &format!("deadbeef-out: recovered via our claim {confirmed}"));
        assert_eq!(p.claim_txid.as_deref(), Some(confirmed.as_str()));
    }

    #[test]
    fn sealed_reports_round_trip() {
        let dir = std::env::temp_dir().join(format!("portal-ln-rep-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let key = crate::ops::taker_journal::derive_key(&dir, Some("test-pass".into())).unwrap();
        let report = LightningSwapReportDto {
            status: LightningReportStatusDto::Finished,
            swap_id: "abc123".into(),
            first_router: "r1.onion:6102".into(),
            second_router: "r2.onion:6102".into(),
            sent_sats: Some(51_000),
            received_sats: 50_000,
            first_fee_sats: Some(500),
            second_fee_sats: Some(500),
            funding_outpoint: "0000:0".into(),
            claim_txid: "1111".into(),
            refund_txids: Vec::new(),
            min_confirmations: 1,
            duration_seconds: 12,
            completed_at: 1_700_000_000,
        };
        save_lightning_report(&dir, &key, &report).unwrap();
        // Re-deriving on a fresh unlock (with no swaps.journal present) must recover the salt.
        let reopened =
            crate::ops::taker_journal::derive_key(&dir, Some("test-pass".into())).unwrap();
        let loaded = lightning_reports(&dir, &reopened).unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded["abc123"].received_sats, 50_000);
        let path = dir.join("ln_swaps.journal");
        std::fs::write(&path, b"corrupt").unwrap();
        assert!(save_lightning_report(&dir, &reopened, &report).is_err());
        assert_eq!(std::fs::read(path).unwrap(), b"corrupt");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
