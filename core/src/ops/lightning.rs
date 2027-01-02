use lightning_invoice::{Bolt11Invoice, Bolt11InvoiceDescription, Currency};

use crate::error::{AppError, ErrorCode};
use crate::types::LightningInvoiceDto;

pub(super) fn invoice_text(raw: &str) -> &str {
    let text = raw.trim();
    match text.split_once(':') {
        Some((scheme, invoice)) if scheme.eq_ignore_ascii_case("lightning") => invoice,
        _ => text,
    }
}

pub fn decode_lightning_invoice(raw: &str) -> Result<LightningInvoiceDto, AppError> {
    let invoice: Bolt11Invoice = invoice_text(raw).parse().map_err(|_| {
        AppError::new(
            ErrorCode::InvalidInput,
            "Invalid BOLT11 invoice or signature.",
        )
    })?;
    if invoice.currency() == Currency::Simnet {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "Invoices for simnet are not supported.",
        ));
    }
    let expires_at = invoice
        .expires_at()
        .ok_or_else(|| AppError::new(ErrorCode::InvalidInput, "Invalid invoice expiry."))?;
    Ok(LightningInvoiceDto {
        payment_hash: invoice.payment_hash().to_string(),
        network: invoice.network().to_string(),
        amount_msat: invoice.amount_milli_satoshis(),
        description: match invoice.description() {
            Bolt11InvoiceDescription::Direct(text) => Some(text.to_string()),
            Bolt11InvoiceDescription::Hash(_) => None,
        },
        expires_at: expires_at.as_secs(),
    })
}

// The node only accepts an amount override for an amountless invoice.
pub(super) fn payment_amount(
    invoice_msat: Option<u64>,
    amount_sats: Option<u64>,
) -> Result<Option<u64>, AppError> {
    match (invoice_msat, amount_sats) {
        (Some(0), _) => Err(AppError::new(
            ErrorCode::InvalidInput,
            "This invoice has an amount of 0 and cannot be paid. Ask for a new invoice.",
        )),
        (Some(_), None) => Ok(None),
        (Some(_), Some(_)) => Err(AppError::new(
            ErrorCode::InvalidInput,
            "The invoice already specifies its amount.",
        )),
        (None, amount) => amount
            .and_then(|sats| sats.checked_mul(1000))
            .filter(|msat| *msat > 0)
            .map(Some)
            .ok_or_else(|| AppError::new(ErrorCode::InvalidInput, "Enter a valid payment amount.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lightning_invoice::{InvoiceBuilder, PaymentSecret};
    use openswap::bitcoin::hashes::{sha256, Hash};
    use openswap::bitcoin::secp256k1::{Secp256k1, SecretKey};

    #[test]
    fn signed_invoice_preserves_exact_amount_and_hash() {
        let key = SecretKey::from_slice(&[1; 32]).unwrap();
        let hash = sha256::Hash::hash(b"invoice test");
        let invoice = InvoiceBuilder::new(Currency::Signet)
            .description("test".to_owned())
            .payment_hash(hash)
            .payment_secret(PaymentSecret([42; 32]))
            .amount_milli_satoshis(12345)
            .current_timestamp()
            .min_final_cltv_expiry_delta(18)
            .build_signed(|msg| Secp256k1::new().sign_ecdsa_recoverable(msg, &key))
            .unwrap();
        let raw = format!(" LIGHTNING:{invoice} ");
        let decoded = decode_lightning_invoice(&raw).unwrap();
        assert_eq!(decoded.network, "signet");
        assert_eq!(decoded.payment_hash, hash.to_string());
        assert_eq!(decoded.amount_msat, Some(12345));
        assert_eq!(decoded.description.as_deref(), Some("test"));
        assert_eq!(decoded.expires_at, invoice.expires_at().unwrap().as_secs());
        assert!(decode_lightning_invoice(&raw.replace("lntbs", "lnbc")).is_err());
    }

    #[test]
    fn only_amountless_invoices_accept_user_amounts() {
        assert_eq!(payment_amount(Some(12345), None).unwrap(), None);
        assert_eq!(payment_amount(None, Some(12)).unwrap(), Some(12000));
        assert!(payment_amount(Some(12345), Some(12)).is_err());
        assert!(payment_amount(None, None).is_err());
        assert!(payment_amount(None, Some(0)).is_err());
        assert!(payment_amount(None, Some(u64::MAX)).is_err());
    }
}
