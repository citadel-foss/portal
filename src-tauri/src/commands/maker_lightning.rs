//! Router Lightning commands.
//!
//! Bodies live in `portal_core::ops::maker_lightning`; these wrappers register the operations
//! with Tauri and hand over the managed state.

use std::sync::Arc;

use portal_core::error::AppError;
use portal_core::ops::maker_lightning;
use portal_core::state::AppState;
use portal_core::types::{LightningPaymentStatus, RouterLightningDto, RouterLightningInvoiceDto};

#[tauri::command]
pub async fn get_maker_lightning(
    state: tauri::State<'_, Arc<AppState>>,
    router_id: String,
) -> Result<RouterLightningDto, AppError> {
    maker_lightning::get_maker_lightning(&state, router_id).await
}

#[tauri::command]
pub async fn recover_maker_lightning_swaps(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    router_id: String,
) -> Result<usize, AppError> {
    crate::native::ensure_main_window(&window)?;
    maker_lightning::recover_maker_lightning_swaps(&state, router_id, None).await
}

#[tauri::command]
pub async fn get_maker_lightning_payment(
    state: tauri::State<'_, Arc<AppState>>,
    router_id: String,
    payment_hash: String,
) -> Result<LightningPaymentStatus, AppError> {
    maker_lightning::get_maker_lightning_payment(&state, router_id, payment_hash).await
}

#[tauri::command]
pub async fn get_maker_node_address(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    router_id: String,
) -> Result<String, AppError> {
    crate::native::ensure_main_window(&window)?;
    maker_lightning::get_maker_node_address(&state, router_id, None).await
}

#[tauri::command]
pub async fn fund_maker_node(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    router_id: String,
    amount_sats: u64,
    fee_rate: Option<f64>,
) -> Result<String, AppError> {
    crate::native::ensure_main_window(&window)?;
    maker_lightning::fund_maker_node(&state, router_id, None, amount_sats, fee_rate).await
}

#[tauri::command]
pub async fn sweep_maker_node(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    router_id: String,
    amount_sats: Option<u64>,
    fee_rate: Option<u64>,
) -> Result<String, AppError> {
    crate::native::ensure_main_window(&window)?;
    maker_lightning::sweep_maker_node(&state, router_id, None, amount_sats, fee_rate).await
}

#[tauri::command]
pub async fn open_maker_channel(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    router_id: String,
    peer: String,
    amount_sats: u64,
    push_sats: Option<u64>,
    announce_channel: Option<bool>,
) -> Result<String, AppError> {
    crate::native::ensure_main_window(&window)?;
    maker_lightning::open_maker_channel(
        &state,
        router_id,
        None,
        peer,
        amount_sats,
        push_sats,
        announce_channel,
    )
    .await
}

#[tauri::command]
pub async fn close_maker_channel(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    router_id: String,
    user_channel_id: String,
    counterparty: String,
    force: bool,
) -> Result<(), AppError> {
    crate::native::ensure_main_window(&window)?;
    maker_lightning::close_maker_channel(
        &state,
        router_id,
        None,
        user_channel_id,
        counterparty,
        force,
    )
    .await
}

#[tauri::command]
pub async fn create_maker_lightning_invoice(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    router_id: String,
    amount_sats: Option<u64>,
    description: String,
    expiry_secs: Option<u32>,
) -> Result<RouterLightningInvoiceDto, AppError> {
    crate::native::ensure_main_window(&window)?;
    maker_lightning::create_maker_lightning_invoice(
        &state,
        router_id,
        None,
        amount_sats,
        description,
        expiry_secs,
    )
    .await
}

#[tauri::command]
pub async fn pay_maker_lightning_invoice(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    router_id: String,
    invoice: String,
    amount_sats: Option<u64>,
) -> Result<String, AppError> {
    crate::native::ensure_main_window(&window)?;
    maker_lightning::pay_maker_lightning_invoice(&state, router_id, None, invoice, amount_sats)
        .await
}
