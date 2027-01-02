import { checkBackend, getBalances, getTransactions, getWalletInfo, listUtxos, syncWallet } from "../api/commands";
import { useTxNoticeStore } from "../store/tx-notifications";
import { useWalletCacheStore } from "../store/wallet-cache";

let hydrateSeq = 0;
let publishedSeq = 0;
let publishedBalanceSeq = 0;
let refreshInFlight: Promise<void> | null = null;

/** Read the encrypted wallet file's persisted UTXO snapshot; no network I/O. */
export function hydrateWalletCache(): Promise<void> {
  // Every call reads afresh, and a read publishes unless a newer one already has: a read started
  // before a sync or a swap must not land after, and overwrite, one taken since. A newer read
  // that fails does not hold back an older good one.
  const seq = ++hydrateSeq;
  // Published on its own: the UTXO list can wait on the chain backend to label addresses, and the
  // balance must not wait with it.
  const balances = getBalances().then((next) => {
    if (seq <= publishedBalanceSeq) return;
    publishedBalanceSeq = seq;
    useWalletCacheStore.getState().setBalances(next);
  });
  return Promise.all([getWalletInfo(), listUtxos(), balances]).then(([info, utxos]) => {
    if (seq <= publishedSeq) return;
    publishedSeq = seq;
    useWalletCacheStore.getState().setStoredData({ info, utxos });
  });
}

/** Run one coalesced Electrum sync, then refresh the visible wallet snapshot. */
export function refreshWalletCache(): Promise<void> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    const cache = useWalletCacheStore.getState();
    cache.setSyncing();
    let slowTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      // A sync against an unreachable server is openswap's retry-forever loop, which only the
      // server answering or a cancel flag ends. Cheap to rule out: Rust answers this off the
      // connection it holds, or off a verdict taken moments ago.
      const reachability = await checkBackend();
      if (!reachability.reachable) {
        throw new Error(reachability.error ?? "The chain backend is unreachable.");
      }

      slowTimer = setTimeout(() => {
        if (useWalletCacheStore.getState().syncStatus === "syncing") {
          useWalletCacheStore
            .getState()
            .setSyncError("Wallet sync is taking longer than expected. Spending remains disabled.");
        }
      }, 15_000);

      await syncWallet();
      clearTimeout(slowTimer);
      cache.setSyncSuccess();

      await hydrateWalletCache();
      cache.setHistoryLoading();
      try {
        // Electrum reconstructs this from watched-script history and fetches
        // transaction inputs, so keep the initial window intentionally small.
        const history = await getTransactions(10, 0);
        cache.setHistoryData(history);
        // After the cache, so the wallet page a notification links to already has the row.
        useTxNoticeStore.getState().observe(history);
      } catch (error) {
        cache.setHistoryError(
          (error as { message?: string })?.message ?? "Transaction history could not be loaded.",
        );
      }
    } catch (error) {
      if (slowTimer) clearTimeout(slowTimer);
      cache.setSyncError((error as { message?: string })?.message ?? "Wallet synchronization failed.");
    }
  })().finally(() => {
    refreshInFlight = null;
  });

  return refreshInFlight;
}

/** Always hydrate before starting network work so persisted data can paint first. */
export async function startWalletSynchronization(): Promise<void> {
  await hydrateWalletCache().catch(() => {});
  await refreshWalletCache();
}
