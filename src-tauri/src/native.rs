//! Native host authorization. Window identity is a Tauri concept, so it cannot live in core:
//! the web host authorizes the equivalent request through its session instead.

use portal_core::error::{AppError, ErrorCode};

/// Restricts sensitive commands to the application's primary webview.
pub fn ensure_main_window(window: &tauri::WebviewWindow) -> Result<(), AppError> {
    if window.label() != "main" {
        return Err(AppError::new(
            ErrorCode::AuthorizationDenied,
            "sensitive operations are available only from the main Portal window",
        ));
    }
    Ok(())
}

/// Whether the window is now kept out of screenshots, recordings and screen shares. Tao has no
/// such control on Linux and ignores the request there, so that answer is always no.
#[tauri::command]
pub fn protect_screen(window: tauri::WebviewWindow, on: bool) -> Result<bool, AppError> {
    if cfg!(target_os = "linux") {
        return Ok(false);
    }
    window.set_content_protected(on).map_err(AppError::internal)?;
    Ok(true)
}
