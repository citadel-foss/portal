use portal_core::{error::AppError, ops::lightning, types::LightningInvoiceDto};

#[tauri::command]
pub fn decode_lightning_invoice(invoice: String) -> Result<LightningInvoiceDto, AppError> {
    lightning::decode_lightning_invoice(&invoice)
}
