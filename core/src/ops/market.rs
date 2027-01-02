//! Market / offerbook commands. Sync goes through the cached OfferSyncClient
//! so it never contends with a running swap.

use std::collections::HashSet;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use openswap::taker::offers::{MakerAddress, MakerOfferCandidate, MakerState, OfferBook};

use crate::error::{AppError, ErrorCode};
use crate::state::{try_lock_taker, TakerInstance};
use crate::types::{LightningTermsDto, MakerDto, OfferBookView, OfferDto};

/// A router's self-chosen name with the invisible formatting characters taken out. The crate
/// only refuses control characters, which leaves direction overrides and zero-width characters
/// free to make one router's name render as another's. Emptied by that, it reads as unnamed and
/// the UI shows the address instead.
fn visible_name(raw: &str) -> String {
    raw.chars()
        .filter(|c| {
            !matches!(
                c,
                '\u{00AD}'
                    | '\u{061C}'
                    | '\u{180E}'
                    | '\u{200B}'..='\u{200F}'
                    | '\u{202A}'..='\u{202E}'
                    | '\u{2060}'..='\u{206F}'
                    | '\u{FEFF}'
                    | '\u{FFF9}'..='\u{FFFB}'
            )
        })
        .collect::<String>()
        .trim()
        .to_string()
}

fn to_maker_dto(m: MakerOfferCandidate) -> MakerDto {
    let state = match m.state {
        MakerState::Good => "good",
        MakerState::Banned(_) => "bad",
        MakerState::Unavailable(_) => "unresponsive",
    };
    let features = m.features().to_vec();
    let offer = m.offer.map(|o| {
        let bond = &o.fidelity.bond;
        let outpoint = bond.outpoint();
        OfferDto {
            name: visible_name(&o.name),
            base_fee: o.base_fee,
            amount_relative_fee_pct: o.amount_relative_fee_pct,
            time_relative_fee_pct: o.time_relative_fee_pct,
            required_confirms: o.required_confirms,
            max_size: o.max_size,
            min_size: o.min_size,
            bond_amount_sats: bond.amount.to_sat(),
            bond_locktime_height: bond.lock_time.to_consensus_u32(),
            bond_txid: outpoint.txid.to_string(),
            bond_vout: outpoint.vout,
            bond_is_spent: bond.is_spent(),
            lightning: o.lightning.map(|ln| LightningTermsDto {
                swap_in: ln.swap_in,
                swap_out: ln.swap_out,
                base_fee: ln.base_fee,
                amount_relative_fee_pct: ln.amount_relative_fee_pct,
                min_size: ln.min_size,
                max_swap_in: ln.max_swap_in,
                max_swap_out: ln.max_swap_out,
            }),
        }
    });
    MakerDto {
        address: m.address.to_string(),
        features,
        offer,
        state: state.to_string(),
    }
}

/// Cached snapshot — no network I/O.
///
/// Falls back to the offerbook file when a running swap holds the taker: the sync service
/// writes it after every poll, so the market stays readable for the hours a swap owns the
/// mutex instead of going blank for the whole of it.
pub fn get_offers(state: &TakerInstance) -> Result<OfferBookView, AppError> {
    let book = match try_lock_taker(&state.taker) {
        Ok(guard) => guard
            .as_ref()
            .ok_or_else(AppError::not_initialized)?
            .fetch_offers()?,
        Err(busy) if busy.code == ErrorCode::SwapInProgress => {
            read_offerbook_file(&state.data_dir.join("offerbook.json"))?
        }
        Err(other) => return Err(other),
    };
    offer_book_view(&book, state.is_offerbook_syncing.load(Ordering::Relaxed))
}

/// Parsed directly rather than through `OfferBookHandle::load_or_create`, which logs a line
/// and rewrites the file on every call — once per poll for the length of a swap, racing
/// the sync service that owns the file. A missing file is an empty book.
fn read_offerbook_file(path: &std::path::Path) -> Result<OfferBook, AppError> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice::<OfferBook>(&bytes).map_err(AppError::internal),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(OfferBook::default()),
        Err(e) => Err(AppError::internal(e)),
    }
}

/// Builds the market view from one offerbook snapshot. Both read paths of `get_offers` come
/// through here, so they cannot disagree about what is visible or suppressed.
fn offer_book_view(book: &OfferBook, syncing: bool) -> Result<OfferBookView, AppError> {
    let suppressed_makers = suppressed_addresses(book)?;

    let mut good = Vec::new();
    let mut bad = Vec::new();
    let mut unresponsive = Vec::new();
    for maker in book.all_makers() {
        match maker.state {
            MakerState::Good => good.push(to_maker_dto(maker)),
            MakerState::Banned(_) => bad.push(to_maker_dto(maker)),
            MakerState::Unavailable(_) => unresponsive.push(to_maker_dto(maker)),
        }
    }

    Ok(OfferBookView {
        good,
        bad,
        unresponsive,
        suppressed_makers,
        syncing,
    })
}

/// Addresses held in OpenSwap's suppression records, sorted.
///
/// The crate keeps that map private and offers no accessor, so this reads the same
/// serialized form the crate writes to `offerbook.json`: a `suppressed_makers` object keyed by
/// address, omitted entirely when empty. Only the keys leave this function. Retry times,
/// fidelity metadata and retained state stay inside the crate. A key that is not a valid
/// address is skipped, as the crate itself does when it loads the file.
fn suppressed_addresses(book: &OfferBook) -> Result<Vec<String>, AppError> {
    let value = serde_json::to_value(book).map_err(AppError::internal)?;
    let mut addresses: Vec<String> = value
        .get("suppressed_makers")
        .and_then(|v| v.as_object())
        .into_iter()
        .flat_map(|map| map.keys())
        .filter(|key| MakerAddress::try_from((*key).clone()).is_ok())
        .cloned()
        .collect();
    addresses.sort();
    Ok(addresses)
}

/// Maker discovery over Nostr + Tor; can take 30-60s+. `syncing` in get_offers is our own
/// bookkeeping (the crate doesn't expose it on the public client) and only reflects syncs
/// triggered here.
pub async fn sync_offerbook(state: &TakerInstance) -> Result<(), AppError> {
    let client = state.offer_sync.clone();

    state.is_offerbook_syncing.store(true, Ordering::Relaxed);
    let result = tokio::task::spawn_blocking(move || client.sync_and_wait())
        .await
        .map_err(AppError::internal)
        .and_then(|r| r.map_err(AppError::from));
    state.is_offerbook_syncing.store(false, Ordering::Relaxed);
    result
}

/// The crate's sync thread takes polls one at a time and none during a sync, which can run for
/// minutes, and the client waits on it with no deadline. Past this the caller is told to retry;
/// the poll itself still runs when the thread gets to it and records its result.
const POLL_DEADLINE: Duration = Duration::from_secs(120);

/// The crate polls one router at a time, so polls past this many only wait behind each other.
const MAX_QUEUED_POLLS: usize = 4;

pub async fn poll_maker(
    state: &TakerInstance,
    address: String,
) -> Result<MakerDto, AppError> {
    // Through the offer-sync client, as `Taker::poll_maker` itself does, but without the taker
    // mutex: a running swap holds that for hours.
    let address = openswap::taker::offers::MakerAddress::try_from(address)
        .map_err(|e| AppError::new(ErrorCode::InvalidInput, format!("Invalid router address: {e}")))?;
    let key = address.to_string();
    {
        let mut polls = state.polls_in_flight.lock()?;
        if polls.contains(&key) {
            return Err(AppError::new(
                ErrorCode::RouterBusy,
                "This router's last poll is still waiting for the market sync. Try again in a moment.",
            ));
        }
        if polls.len() >= MAX_QUEUED_POLLS {
            return Err(AppError::new(
                ErrorCode::RouterBusy,
                "Several polls are already waiting for the market sync. Try again in a moment.",
            ));
        }
        polls.insert(key.clone());
    }
    let client = state.offer_sync.clone();
    let in_flight = state.polls_in_flight.clone();
    let poll = tokio::task::spawn_blocking(move || -> Result<MakerDto, AppError> {
        // Released when the crate answers, not when the caller stops waiting, and on a panic too,
        // or the router would refuse polls for the rest of the session.
        struct Release(Arc<Mutex<HashSet<String>>>, String);
        impl Drop for Release {
            fn drop(&mut self) {
                if let Ok(mut polls) = self.0.lock() {
                    polls.remove(&self.1);
                }
            }
        }
        let _release = Release(in_flight, key);
        Ok(to_maker_dto(client.poll_maker(address)?))
    });
    match tokio::time::timeout(POLL_DEADLINE, poll).await {
        Ok(joined) => joined.map_err(AppError::internal)?,
        Err(_) => Err(AppError::new(
            ErrorCode::RouterBusy,
            "The market is still syncing, so this router could not be polled yet. Try again in a moment.",
        )),
    }
}

pub async fn remove_maker(
    state: &TakerInstance,
    address: String,
) -> Result<bool, AppError> {
    let taker = state.taker.clone();
    tokio::task::spawn_blocking(move || -> Result<bool, AppError> {
        let guard = try_lock_taker(&taker)?;
        let taker = guard.as_ref().ok_or_else(AppError::not_initialized)?;
        Ok(taker.remove_maker(address)?)
    })
    .await
    .map_err(AppError::internal)?
}

#[cfg(test)]
mod tests {
    use super::{offer_book_view, read_offerbook_file, suppressed_addresses, visible_name};
    use openswap::taker::offers::OfferBook;

    // Valid v3 onion addresses, generated with the checksum OpenSwap validates on load.
    const ADDR_A: &str = "e4mhr6fje62fm2wjkh6icwyy36wy2ayc2yordwamxyk3pi5ak2xympad.onion";
    const ADDR_B: &str = "qyfejqk3mopt2sauxm4wcgymsguhcu6xdg4duk2xlzfpecl33l2on4id.onion";
    const ADDR_C: &str = "ips54jnbcaxl6iza4xyhzpb6j6ft7m5rzq74jn7uutalmnl4wp3n6qad.onion";

    fn suppression_record() -> serde_json::Value {
        serde_json::json!({
            "fidelity_outpoint": null,
            "fidelity_expiry_height": null,
            "retry_after_ts": 0
        })
    }

    fn book_with_suppressed(addresses: &[&str]) -> OfferBook {
        let records: serde_json::Map<String, serde_json::Value> = addresses
            .iter()
            .map(|a| ((*a).to_string(), suppression_record()))
            .collect();
        let value = serde_json::json!({ "makers": [], "suppressed_makers": records });
        serde_json::from_value(value).expect("fixture offerbook parses")
    }

    #[test]
    fn invisible_characters_cannot_disguise_a_name() {
        assert_eq!(visible_name("Galaxy\u{202E}yortseD"), "GalaxyyortseD");
        assert_eq!(visible_name("Asteroid\u{200B} Destroyer"), "Asteroid Destroyer");
        assert_eq!(visible_name("\u{2066}\u{FEFF}"), "");
        assert_eq!(visible_name("satoshi's lounge"), "satoshi's lounge");
    }

    #[test]
    fn suppressed_addresses_are_all_listed_in_sorted_order() {
        let book = book_with_suppressed(&[ADDR_C, ADDR_A]);
        assert_eq!(
            suppressed_addresses(&book).unwrap(),
            vec![ADDR_A.to_string(), ADDR_C.to_string()]
        );
    }

    #[test]
    fn empty_suppression_map_lists_nothing() {
        let book = book_with_suppressed(&[]);
        assert!(suppressed_addresses(&book).unwrap().is_empty());
    }

    #[test]
    fn offerbook_without_suppressed_field_lists_nothing() {
        // Older offerbook files predate the field; the crate omits it when empty.
        let book: OfferBook = serde_json::from_str(r#"{"makers":[]}"#).unwrap();
        assert!(suppressed_addresses(&book).unwrap().is_empty());
    }

    #[test]
    fn invalid_suppression_keys_are_skipped() {
        let book = book_with_suppressed(&["not-an-onion.onion", ADDR_B]);
        assert_eq!(
            suppressed_addresses(&book).unwrap(),
            vec![ADDR_B.to_string()]
        );
    }

    #[test]
    fn view_exposes_suppressed_addresses_without_visible_makers() {
        let book = book_with_suppressed(&[ADDR_B]);
        let view = offer_book_view(&book, false).unwrap();
        assert!(view.good.is_empty() && view.bad.is_empty() && view.unresponsive.is_empty());
        assert_eq!(view.suppressed_makers, vec![ADDR_B.to_string()]);

        let json = serde_json::to_value(&view).unwrap();
        assert_eq!(json["suppressedMakers"], serde_json::json!([ADDR_B]));
        assert!(json.get("suppressed_makers").is_none());
    }

    #[test]
    fn persisted_file_yields_the_same_suppressed_list_as_the_live_book() {
        // The swap-in-progress path reads the file the sync service wrote. It must list the
        // same addresses the in-memory book reports for the normal path.
        let book = book_with_suppressed(&[ADDR_A, ADDR_C]);
        let live = suppressed_addresses(&book).unwrap();

        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("portal-offerbook-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("offerbook.json");
        std::fs::write(&path, serde_json::to_vec(&book).unwrap()).unwrap();

        let from_file = read_offerbook_file(&path).unwrap();
        let _ = std::fs::remove_dir_all(&dir);

        assert_eq!(suppressed_addresses(&from_file).unwrap(), live);
        assert_eq!(live, vec![ADDR_A.to_string(), ADDR_C.to_string()]);
    }

    #[test]
    fn missing_offerbook_file_is_an_empty_book() {
        let path = std::env::temp_dir().join("portal-offerbook-does-not-exist/offerbook.json");
        let book = read_offerbook_file(&path).unwrap();
        assert!(suppressed_addresses(&book).unwrap().is_empty());
    }
}
