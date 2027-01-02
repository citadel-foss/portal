//! App-level error envelope. Crate errors are `Debug`-only, so everything is
//! converted here before crossing a host boundary. Frontend switches on `code`.

use openswap::maker::MakerError;
use openswap::security::SecurityError;
use openswap::taker::error::TakerError;
use openswap::wallet::WalletError;

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
/// Serializable error envelope returned by every host command and carried on failure events.
pub struct AppError {
    /// Stable code for frontend control flow.
    pub code: ErrorCode,
    /// Human-readable failure detail safe to show in the UI.
    pub message: String,
    /// Optional structured context for errors such as insufficient funds.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
/// Stable machine-readable failures sent across IPC; messages remain user-facing detail.
pub enum ErrorCode {
    // setup / preflight
    RpcUnreachable,
    RpcAuthFailed,
    TorUnreachable,
    ZmqUnreachable,
    WalletNotFound,
    WalletWrongPassword,
    WalletLoadFailed,
    /// Another process on the same files holds this wallet.
    WalletOpenElsewhere,
    /// A browser asked to join a running wallet over a backend on a different chain.
    WalletNetworkMismatch,
    /// The wallet file needs a newer openswap than this build carries.
    WalletNeedsUpgrade,
    /// openswap's one-time upgrade of an older wallet refused: it still has swaps the older
    /// build has to finish.
    WalletUpgradeBlocked,
    /// The wallet's recovery phrase has not been confirmed as written down, so it may not be
    /// funded yet.
    RecoveryPhraseNotSaved,
    // runtime
    NotInitialized,
    SwapInProgress,
    InsufficientFunds,
    NotEnoughRouters,
    ContractsBroadcasted,
    InvalidInput,
    // maker
    RouterBusy,
    RouterNotFound,
    RouterNotInitialized,
    RouterAlreadyRunning,
    RouterNotRunning,
    ReportNotFound,
    UserCancelled,
    AuthorizationDenied,
    SensitiveOperationInProgress,
    InsecureDataDirectory,
    InvalidFileSelection,
    BackendRouteChanged,
    /// The in-app update could not be downloaded, verified or put in place.
    UpdateFailed,
    // lightning
    LightningPaymentNotSubmitted,
    LightningNotConfigured,
    LightningNodeError,
    LightningInvalidPeer,
    LightningInsufficientFunds,
    // infrastructure
    StatePoisoned,
    Io,
    Internal,
}

/// How the interface should behave when an error arrives.
///
/// Carried on the wire so the decision is made once, here, next to the codes themselves. A new
/// code will not compile without choosing a class, which is the point: the default before this
/// existed was a toast printing whatever debug string the crate produced.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ErrorClass {
    /// The condition is still true and will end on its own. Say what is happening; offering a
    /// retry would invite the user to fight a lock that is working correctly.
    Transient,
    /// The user has to change something. Route to the field or screen that changes it.
    NeedsInput,
    /// Nothing in this process can recover. Only restarting the app can.
    NeedsRestart,
    /// Retrying could repeat an effect that may already have happened.
    UnsafeToRetry,
    /// Expected and not worth interrupting anyone over.
    Silent,
    /// A defect. Show it plainly and point at the logs; retrying will not help.
    Bug,
}

impl ErrorCode {
    pub fn class(self) -> ErrorClass {
        match self {
            // Portal starts Tor itself, and a replacement comes up on new ports: every wallet
            // and router bound to the old ones has to be restarted with it.
            Self::TorUnreachable => ErrorClass::NeedsRestart,

            Self::SwapInProgress
            | Self::RouterBusy
            | Self::SensitiveOperationInProgress
            | Self::RpcUnreachable
            | Self::LightningNodeError => ErrorClass::Transient,

            Self::WalletWrongPassword
            | Self::RpcAuthFailed
            | Self::ZmqUnreachable
            | Self::WalletNotFound
            | Self::WalletLoadFailed
            | Self::WalletOpenElsewhere
            | Self::WalletNetworkMismatch
            | Self::WalletNeedsUpgrade
            | Self::WalletUpgradeBlocked
            | Self::RecoveryPhraseNotSaved
            | Self::InsufficientFunds
            | Self::NotEnoughRouters
            | Self::InvalidInput
            | Self::InvalidFileSelection
            | Self::InsecureDataDirectory
            | Self::BackendRouteChanged
            | Self::AuthorizationDenied
            | Self::NotInitialized
            | Self::RouterNotFound
            | Self::RouterNotInitialized
            | Self::RouterAlreadyRunning
            | Self::RouterNotRunning
            | Self::ReportNotFound
            | Self::UpdateFailed
            | Self::LightningPaymentNotSubmitted
            | Self::LightningNotConfigured
            | Self::LightningInvalidPeer
            | Self::LightningInsufficientFunds => ErrorClass::NeedsInput,

            // Funds are already committed to contracts; recovery owns them from here.
            Self::ContractsBroadcasted => ErrorClass::UnsafeToRetry,

            Self::UserCancelled => ErrorClass::Silent,

            // `Io` is deliberately here rather than split into retryable reads and unsafe
            // writes: every `std::io::Error` arrives through one `From` impl, so by this point
            // the distinction is gone. Retrying belongs to callers that know which they did.
            Self::Io | Self::Internal | Self::StatePoisoned => ErrorClass::Bug,
        }
    }
}

impl AppError {
    /// Builds an error with no structured details.
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            details: None,
        }
    }

    /// Converts an unexpected debug error into the generic internal category.
    pub fn internal(e: impl std::fmt::Debug) -> Self {
        Self::new(ErrorCode::Internal, format!("{e:?}"))
    }

    /// Reports that a command requires an initialized taker session.
    pub fn not_initialized() -> Self {
        Self::new(ErrorCode::NotInitialized, "wallet is not initialized")
    }

    pub fn swap_in_progress() -> Self {
        Self::new(ErrorCode::SwapInProgress, "a swap is currently running")
    }

    pub fn maker_busy() -> Self {
        Self::new(
            ErrorCode::RouterBusy,
            "a router start/stop operation is already in progress",
        )
    }

    /// A request tied to one run of a router found a different run, or none, when it ran.
    pub fn router_restarted() -> Self {
        Self::new(
            ErrorCode::RouterNotRunning,
            "The router restarted after this was requested. Nothing was done. Try again.",
        )
    }

    pub fn maker_not_initialized() -> Self {
        Self::new(ErrorCode::RouterNotInitialized, "router is not initialized")
    }

    pub fn maker_not_found(router_id: &str) -> Self {
        Self::new(
            ErrorCode::RouterNotFound,
            format!("router '{router_id}' is not registered"),
        )
    }

    /// Reports an explicit user cancellation that callers may dismiss silently.
    pub fn user_cancelled(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::UserCancelled, message)
    }

}

/// Hand-written so every error carries its `class` without each construction site having to
/// pass one. Deserialization ignores the field: it is derived from `code`, never stored.
impl serde::Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut out = serializer.serialize_struct("AppError", 4)?;
        out.serialize_field("code", &self.code)?;
        out.serialize_field("message", &self.message)?;
        out.serialize_field("class", &self.code.class())?;
        if let Some(details) = &self.details {
            out.serialize_field("details", details)?;
        } else {
            out.skip_field("details")?;
        }
        out.end()
    }
}

impl From<TakerError> for AppError {
    fn from(e: TakerError) -> Self {
        // A wallet failure already carries its own classification — a wrong password most of
        // all. Collapsing the whole variant to `WalletLoadFailed` loses that, and the unlock
        // screen then shows a raw crate debug string instead of "Incorrect password".
        if let TakerError::Wallet(wallet) = e {
            return AppError::from(wallet);
        }
        let code = match &e {
            TakerError::ContractsBroadcasted(_) => ErrorCode::ContractsBroadcasted,
            TakerError::NotEnoughMakersInOfferBook => ErrorCode::NotEnoughRouters,
            TakerError::IO(_) => ErrorCode::Io,
            _ => ErrorCode::Internal,
        };
        let details = match &e {
            TakerError::ContractsBroadcasted(txids) => {
                serde_json::to_value(txids.iter().map(|t| t.to_string()).collect::<Vec<_>>()).ok()
            }
            _ => None,
        };
        let message = match e {
            TakerError::General(reason) => reason,
            e => format!("{e:?}"),
        };
        Self {
            code,
            message,
            details,
        }
    }
}

impl From<WalletError> for AppError {
    fn from(e: WalletError) -> Self {
        match &e {
            WalletError::NeedsUpgrade(_)
            | WalletError::Security(SecurityError::NeedsUpgrade(_)) => {
                return AppError::new(
                    ErrorCode::WalletNeedsUpgrade,
                    "This was saved by a newer version of Portal. Update Portal to open it.",
                )
            }
            // The upgrade's refusal is an untyped `General`; its opening words are the signal.
            WalletError::General(reason) if reason.starts_with("Cannot upgrade ") => {
                return Self {
                    code: ErrorCode::WalletUpgradeBlocked,
                    message: "This still has swaps from an older version of Portal. Open it once \
                        in the previous Portal release and let those swaps finish, then come back \
                        to this version."
                        .into(),
                    details: Some(serde_json::json!({ "reason": reason })),
                }
            }
            _ => {}
        }
        let code = match &e {
            WalletError::InsufficientFund { .. } => ErrorCode::InsufficientFunds,
            WalletError::InvalidAddress(_) => ErrorCode::InvalidInput,
            WalletError::IO(_) => ErrorCode::Io,
            // `PasswordRequired` means the file is encrypted and we passed none, which the UI
            // recovers from the same way as a bad one: ask again.
            // `WrongPassword` is the check on reads of an open wallet's sealed seed (backup,
            // phrase); the other two come from decrypting the wallet file.
            WalletError::WrongPassword
            | WalletError::Security(SecurityError::Decryption | SecurityError::PasswordRequired) => {
                ErrorCode::WalletWrongPassword
            }
            WalletError::Zmq(_) => ErrorCode::ZmqUnreachable,
            _ => ErrorCode::WalletLoadFailed,
        };
        let details = match &e {
            WalletError::InsufficientFund {
                available,
                required,
            } => serde_json::json!({ "available": available, "required": required }).into(),
            _ => None,
        };
        Self {
            code,
            message: e.to_string(),
            details,
        }
    }
}

impl From<MakerError> for AppError {
    fn from(e: MakerError) -> Self {
        // Same as a taker's: the wallet failure carries its own classification.
        if let MakerError::Wallet(wallet) = e {
            return AppError::from(wallet);
        }
        let code = match &e {
            MakerError::IO(_) => ErrorCode::Io,
            MakerError::InsufficientLiquidity { .. } => ErrorCode::InsufficientFunds,
            MakerError::TorError(_) => ErrorCode::TorUnreachable,
            _ => ErrorCode::Internal,
        };
        Self {
            code,
            message: format!("{e:?}"),
            details: None,
        }
    }
}

impl From<std::io::Error> for AppError {
    fn from(e: std::io::Error) -> Self {
        Self::new(ErrorCode::Io, format!("{e:?}"))
    }
}

impl<T> From<std::sync::PoisonError<T>> for AppError {
    fn from(e: std::sync::PoisonError<T>) -> Self {
        Self::new(ErrorCode::StatePoisoned, format!("{e}"))
    }
}

/// A panic while loading a wallet means a file the crate could not make sense of, not a bug in
/// Portal, so it reads as a load failure rather than `Internal`.
///
/// Takes Tokio's error, not a host error type: both hosts run wallet work on the same blocking
/// pool, and only the host knows how to unwrap its own wrapper around this.
pub fn from_wallet_join_error(join_err: tokio::task::JoinError) -> AppError {
    if !join_err.is_panic() {
        return AppError::new(ErrorCode::Internal, "wallet task was cancelled".to_string());
    }
    let payload = join_err.into_panic();
    let msg = payload
        .downcast_ref::<&str>()
        .map(|s| s.to_string())
        .or_else(|| payload.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "wallet operation panicked".to_string());

    AppError::new(ErrorCode::WalletLoadFailed, msg)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `Taker::init` reports a wrong password as `TakerError::Wallet(Security(Decryption))`.
    /// The unlock screen switches on `code`, so this has to survive the wrapper — the panic
    /// path in `from_wallet_join_error` is only the other half of the same guarantee.
    #[test]
    fn a_wrong_password_survives_the_taker_error_wrapper() {
        let wrapped = TakerError::Wallet(WalletError::Security(SecurityError::Decryption));
        assert_eq!(AppError::from(wrapped).code, ErrorCode::WalletWrongPassword);

        let missing = TakerError::Wallet(WalletError::Security(SecurityError::PasswordRequired));
        assert_eq!(AppError::from(missing).code, ErrorCode::WalletWrongPassword);
        assert_eq!(AppError::from(WalletError::WrongPassword).code, ErrorCode::WalletWrongPassword);
    }

    /// Every code must choose a behaviour. A new one added without a class will not compile,
    /// which is the whole reason the table exists.
    #[test]
    fn a_class_is_chosen_for_every_code() {
        // Spot-check the ones whose class is a decision rather than a formality.
        assert_eq!(ErrorCode::TorUnreachable.class(), ErrorClass::NeedsRestart);
        assert_eq!(ErrorCode::SwapInProgress.class(), ErrorClass::Transient);
        assert_eq!(ErrorCode::ContractsBroadcasted.class(), ErrorClass::UnsafeToRetry);
        assert_eq!(ErrorCode::UserCancelled.class(), ErrorClass::Silent);
        assert_eq!(ErrorCode::Io.class(), ErrorClass::Bug);
        assert_eq!(ErrorCode::WalletWrongPassword.class(), ErrorClass::NeedsInput);
    }

    /// The frontend switches on `class`, so it has to reach the wire.
    #[test]
    fn the_class_is_serialized_with_every_error() {
        let json = serde_json::to_value(AppError::new(
            ErrorCode::TorUnreachable,
            "Tor has stopped.",
        ))
        .unwrap();
        assert_eq!(json["code"], "TOR_UNREACHABLE");
        assert_eq!(json["class"], "needs-restart");
        assert!(json.get("details").is_none(), "absent details stay absent");
    }

    /// Both refusals of openswap's on-disk upgrade reach the unlock screen as their own codes,
    /// through the taker's and the router's wrappers alike.
    #[test]
    fn wallet_upgrade_refusals_have_their_own_codes() {
        let newer = TakerError::Wallet(WalletError::NeedsUpgrade(vec!["future".into()]));
        assert_eq!(AppError::from(newer).code, ErrorCode::WalletNeedsUpgrade);
        let sealed = WalletError::Security(SecurityError::NeedsUpgrade(vec!["future".into()]));
        assert_eq!(AppError::from(sealed).code, ErrorCode::WalletNeedsUpgrade);

        let blocked = MakerError::Wallet(WalletError::General(
            "Cannot upgrade /w: the wallet has open swaps. Stop every older openswap process".into(),
        ));
        let error = AppError::from(blocked);
        assert_eq!(error.code, ErrorCode::WalletUpgradeBlocked);
        assert!(error.details.unwrap()["reason"].as_str().unwrap().contains("open swaps"));
    }

    /// Non-wallet taker failures keep their own mapping.
    #[test]
    fn other_taker_failures_are_unchanged() {
        assert_eq!(
            AppError::from(TakerError::NotEnoughMakersInOfferBook).code,
            ErrorCode::NotEnoughRouters
        );
    }
}
