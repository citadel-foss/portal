//! Wallet routed Lightning swap commands.

use std::sync::Arc;

use portal_core::error::AppError;
use portal_core::ops::taker_lightning;
use portal_core::state::AppState;
use portal_core::types::{
    LightningSwapProgressDto, LightningSwapReportDto, LightningSwapRequest, PendingLightningSwapDto,
};

use super::desktop_taker;

#[tauri::command]
pub async fn start_lightning_routed_swap(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
    request: LightningSwapRequest,
) -> Result<(), AppError> {
    crate::native::ensure_main_window(&window)?;
    let taker = desktop_taker(&state)?;
    taker_lightning::start_lightning_routed_swap(&state, &taker, request).await
}

#[tauri::command]
pub fn get_lightning_swap_progress(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<Option<LightningSwapProgressDto>, AppError> {
    let taker = desktop_taker(&state)?;
    taker_lightning::get_lightning_swap_progress(&taker)
}

#[tauri::command]
pub fn clear_lightning_swap_progress(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<(), AppError> {
    crate::native::ensure_main_window(&window)?;
    let taker = desktop_taker(&state)?;
    taker_lightning::clear_lightning_swap_progress(&taker)
}

#[tauri::command]
pub async fn list_lightning_swap_reports(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<Vec<LightningSwapReportDto>, AppError> {
    let taker = desktop_taker(&state)?;
    taker_lightning::list_lightning_swap_reports(&taker).await
}

#[tauri::command]
pub async fn list_pending_lightning_swaps(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<Vec<PendingLightningSwapDto>, AppError> {
    let taker = desktop_taker(&state)?;
    taker_lightning::list_pending_lightning_swaps(&taker).await
}

#[tauri::command]
pub async fn recover_lightning_swaps(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<Vec<String>, AppError> {
    crate::native::ensure_main_window(&window)?;
    let taker = desktop_taker(&state)?;
    taker_lightning::recover_lightning_swaps(&state, &taker).await
}
