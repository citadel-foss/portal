import { ArrowDownLeft, ArrowDownToLine, ArrowUpRight, Clock, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { openExternal } from "../../platform";
import {
  BalanceAmount,
  Card,
  ExternalLinkButton,
  Identifier,
  SatsAmount,
  SkeletonRows,
  StatStrip,
  StatusChip,
} from "../../components/ui/display";
import { LinkButton, SegmentedToggle, SortToggle } from "../../components/ui/inputs";
import { hydrateWalletCache, refreshWalletCache } from "../../lib/wallet-sync";
import { WalletFooterCard } from "./WalletBackupCard";
import { BlocklistCard } from "../../components/app/BlocklistCard";
import { sendConfirmations, usePendingSendsStore } from "../../store/pending-sends";
import { useWalletCacheStore } from "../../store/wallet-cache";
import { formatTimestamp } from "../../components/ui/report";
import { Link } from "react-router-dom";
import { listLightningSwapReports } from "../../api/commands";
import { subscribe } from "../../api/transport";
import type { LightningSwapReport, TxSummary } from "../../api/types";
import {
  classifySpendType,
  classifyTransactionType,
  explorerTxUrl,
  formatNumber,
  formatRelativeTime,
  getTransactionKind,
  LIGHTNING_REPORT_STATUS,
} from "../../lib/wallet-format";

type UtxoFilter = "all" | "regular" | "contract" | "swap";
type TxFilter = "all" | "received" | "sent" | "swap" | "lightning";
type HistoryRow =
  | { kind: "onchain"; tx: TxSummary }
  | { kind: "lightning"; tx: LightningSwapReport };
type TxSortKey = "newest" | "amount";
type SortDir = "asc" | "desc";

const TYPE_PILL_CLASS: Record<string, string> = {
  Swap: "text-primary border-primary/35 bg-primary/[0.12]",
  Regular: "text-muted border-line bg-white/[0.03]",
  Contract: "text-warning border-warning/35 bg-warning/10",
  Fidelity: "text-warning border-warning/35 bg-warning/10",
};

// A pending swap whose claim never went out is waiting on its refund, so it reads like a failed
// one: by what was sent. Its received figure can still be set from the hop 2 record.
function receives(tx: LightningSwapReport) {
  return tx.status === "finished" || (tx.status === "pending" && tx.claimTxid !== "");
}

function Pill({ label, className }: { label: string; className: string }) {
  return (
    <span className={`w-fit rounded-control border px-2 py-0.5 font-mono text-[9.5px] ${className}`}>{label}</span>
  );
}

export function WalletPage() {
  const [, updateClock] = useState(0);
  const info = useWalletCacheStore((s) => s.info);
  const balances = useWalletCacheStore((s) => s.balances);
  const utxos = useWalletCacheStore((s) => s.utxos);
  const transactions = useWalletCacheStore((s) => s.transactions);
  const [lightningHistory, setLightningHistory] = useState<LightningSwapReport[] | null>(null);
  const [lightningError, setLightningError] = useState(false);
  const syncStatus = useWalletCacheStore((s) => s.syncStatus);
  const syncError = useWalletCacheStore((s) => s.syncError);
  const lastSuccessfulSyncAt = useWalletCacheStore((s) => s.lastSuccessfulSyncAt);
  const historyStatus = useWalletCacheStore((s) => s.historyStatus);
  const allPendingSends = usePendingSendsStore((s) => s.sends);
  const reconcileSends = usePendingSendsStore((s) => s.reconcile);
  const walletPath = info?.walletPath ?? null;
  const pendingSends = useMemo(
    () => allPendingSends.filter((x) => x.walletPath === walletPath),
    [allPendingSends, walletPath],
  );
  const historyError = useWalletCacheStore((s) => s.historyError);

  const refreshing = syncStatus === "syncing";
  // "idle" counts as pending too: the first fetch is queued but has not started, and calling
  // that settled would flash "no transactions" before a single row has been read.
  const historyPending =
    historyStatus === "loading" || historyStatus === "idle" || refreshing;
  // A process-local snapshot can paint immediately. On a fresh process, only
  // wait for the persisted wallet data read, never for Electrum synchronization.
  // Keyed on `info`, not `balances`: the balance publishes ahead of the rest of a read.
  const [initialLoading, setInitialLoading] = useState(() => useWalletCacheStore.getState().info === null);
  const [initialError, setInitialError] = useState<string | null>(null);

  const [utxoFilter, setUtxoFilter] = useState<UtxoFilter>("all");
  const [txFilter, setTxFilter] = useState<TxFilter>("all");
  const [txSort, setTxSort] = useState<TxSortKey>("newest");
  const [sortDir, setSortDir] = useState<Record<TxSortKey, SortDir>>({ newest: "desc", amount: "desc" });

  const loadStored = useCallback(hydrateWalletCache, []);

  const refresh = useCallback(async () => {
    await refreshWalletCache();
  }, []);

  // Hydrate the encrypted wallet file's last saved UTXO snapshot first. Once it
  // is visible, refresh it from Electrum without blocking the wallet screen.
  useEffect(() => {
    if (useWalletCacheStore.getState().info !== null) {
      void refresh();
      return;
    }
    void loadStored().then(
      () => {
        setInitialLoading(false);
        void refresh();
      },
      (error: unknown) => {
        setInitialLoading(false);
        setInitialError((error as { message?: string })?.message ?? "Could not read the saved wallet data.");
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A recorded send stops being pending once the chain agrees: either an output of it is
  // confirmed, or it turned up in the wallet's own history.
  useEffect(() => {
    if (!walletPath) return;
    reconcileSends(
      walletPath,
      utxos,
      transactions.map((tx) => tx.txid),
    );
  }, [walletPath, utxos, transactions, reconcileSends]);

  useEffect(() => {
    const id = setInterval(() => updateClock((value) => value + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  const utxoCounts = useMemo(() => {
    const counts = { all: utxos.length, regular: 0, contract: 0, swap: 0 };
    for (const u of utxos) {
      const bucket = classifySpendType(u.spendType);
      if (bucket === "Regular") counts.regular++;
      else if (bucket === "Contract" || bucket === "Fidelity") counts.contract++;
      else if (bucket === "Swap") counts.swap++;
    }
    return counts;
  }, [utxos]);

  const filteredUtxos = useMemo(() => {
    if (utxoFilter === "all") return utxos;
    return utxos.filter((u) => {
      const bucket = classifySpendType(u.spendType);
      if (utxoFilter === "regular") return bucket === "Regular";
      if (utxoFilter === "contract") return bucket === "Contract" || bucket === "Fidelity";
      return bucket === "Swap";
    });
  }, [utxos, utxoFilter]);

  useEffect(() => {
    if (txFilter !== "lightning") return;
    let active = true;
    // Loads can overlap (mount, then an event); only the latest may land.
    let latest = 0;
    // Polled while a swap is pending or the last read failed: a refresh an event triggered can
    // fail, and recovery does not repeat the event.
    let poll = false;
    async function load() {
      const seq = ++latest;
      try {
        const reports = await listLightningSwapReports();
        if (active && seq === latest) {
          poll = reports.some((r) => r.status === "pending");
          setLightningHistory(reports);
          setLightningError(false);
        }
      } catch {
        if (active && seq === latest) {
          poll = true;
          setLightningError(true);
        }
      }
    }
    setLightningHistory(null);
    setLightningError(false);
    void load();
    // Failed too: a swap that fails after funding saves a pending report and emits only that.
    const listeners = ["ln-swap://finished", "ln-swap://settling", "ln-swap://failed", "ln-swap://updated"].map(
      (event) => subscribe<unknown>(event, load),
    );
    const timer = setInterval(() => {
      if (poll) void load();
    }, 30_000);
    return () => {
      active = false;
      clearInterval(timer);
      for (const listener of listeners) void listener.then((stop) => stop());
    };
  }, [walletPath, txFilter]);

  const filteredTx = useMemo<HistoryRow[]>(() => {
    const rows: HistoryRow[] =
      txFilter === "lightning"
        ? (lightningHistory ?? []).map((tx) => ({ kind: "lightning", tx }))
        : (txFilter === "all"
            ? transactions
            : transactions.filter((tx) => getTransactionKind(tx.category, tx.label, tx.amountSats) === txFilter)
          ).map((tx) => ({ kind: "onchain", tx }));
    const dir = sortDir[txSort] === "asc" ? 1 : -1;
    if (txSort === "amount") {
      // The amount each row shows: a refunded or failed swap shows what was sent.
      const amount = (row: HistoryRow) =>
        row.kind === "onchain"
          ? Math.abs(row.tx.amountSats)
          : receives(row.tx)
            ? row.tx.receivedSats
            : (row.tx.sentSats ?? 0);
      rows.sort((a, b) => (amount(a) - amount(b)) * dir);
    } else {
      // By when Portal first saw it, the time each row shows. Without that, a transaction
      // still in the mempool has no time — the Electrum backend reports 0 until a block
      // carries it — but it is the newest thing there is, so it sorts after any real timestamp
      // rather than before 1970.
      const at = (row: HistoryRow) =>
        row.kind === "lightning" ? row.tx.completedAt : row.tx.firstSeen ?? (row.tx.time || Number.POSITIVE_INFINITY);
      rows.sort((a, b) => (at(a) === at(b) ? 0 : at(a) < at(b) ? -1 : 1) * dir);
    }
    return rows;
  }, [transactions, lightningHistory, txFilter, txSort, sortDir]);

  function toggleSort(key: TxSortKey) {
    if (key === txSort) {
      setSortDir((prev) => ({ ...prev, [key]: prev[key] === "desc" ? "asc" : "desc" }));
    } else {
      setTxSort(key);
    }
  }

  const totalBalance = (balances?.regular ?? 0) + (balances?.swap ?? 0);
  const lastSyncLabel = lastSuccessfulSyncAt
    ? formatRelativeTime(Math.floor(lastSuccessfulSyncAt / 1000))
    : "never";

  if (initialLoading) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4">
        <span className="font-header text-[13px] uppercase tracking-widest text-muted">Loading wallet…</span>
        <span className="relative h-[2px] w-48 overflow-hidden rounded-pill bg-line">
          {/* transform-origin belongs to the keyframes, which flip it mid-cycle. */}
          <span className="absolute inset-y-0 left-0 w-full animate-[status-fill_1.9s_ease-in-out_infinite] bg-success shadow-[0_0_8px_color-mix(in_oklab,var(--color-success)_70%,transparent)]" />
        </span>
      </div>
    );
  }

  // Only while there is nothing to show: another read (start-up's) may have published since
  // this page's own read failed.
  if (balances === null || info === null) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
        <span className="font-header text-[13px] uppercase tracking-widest text-danger">Wallet data unavailable</span>
        <p className="max-w-md text-[13px] text-muted">{initialError ?? "Could not read the saved wallet snapshot."}</p>
        <button
          type="button"
          className="rounded-control border border-line-strong px-4 py-2 text-[12px] text-foreground hover:bg-[var(--color-hover)]"
          onClick={() => {
            setInitialError(null);
            setInitialLoading(true);
            void loadStored().then(
              () => {
                setInitialLoading(false);
                void refresh();
              },
              (error: unknown) => {
                setInitialLoading(false);
                setInitialError((error as { message?: string })?.message ?? "Could not read the saved wallet data.");
              },
            );
          }}
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto px-8 pb-8 pt-2">
      <div className="flex shrink-0 items-center gap-2 text-[13px] text-subtle">
        <span
          className={`h-[7px] w-[7px] rounded-full ${
            refreshing
              ? "animate-pulse bg-warning shadow-[0_0_8px_color-mix(in_oklab,var(--color-warning)_70%,transparent)]"
              : syncStatus === "error"
                ? "bg-danger shadow-[0_0_8px_color-mix(in_oklab,var(--color-danger)_70%,transparent)]"
                : "bg-success shadow-[0_0_8px_color-mix(in_oklab,var(--color-success)_70%,transparent)]"
          }`}
        />
        <span title={syncError ?? undefined}>
          {refreshing
            ? `Last synced ${lastSyncLabel} · Updating…`
            : syncStatus === "error"
              ? `Sync unavailable · Last synced ${lastSyncLabel}`
              : `Last synced ${lastSyncLabel}`}
        </span>
        <span>·</span>
        <span className="font-mono uppercase">{info?.walletName ?? "—"}</span>
      </div>

      {syncStatus === "error" && (
        <div className="mt-3 shrink-0 rounded-control border border-warning/35 bg-warning/[0.08] px-3.5 py-2.5 text-[12px] text-warning">
          {syncError ?? "Wallet synchronization failed."} Saved balances remain visible, but sending and swaps are disabled.
        </div>
      )}

      {/* A freshly initialized wallet has nothing to show and no obvious next step; the empty
          tables below read as a broken dashboard without this. Disappears on the first deposit. */}
      {totalBalance === 0 && transactions.length === 0 && syncStatus !== "error" && (
        <div className="mt-3 flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-control border border-primary/35 bg-primary/[0.06] px-4 py-3">
          <span className="flex items-center gap-2.5">
            <ArrowDownToLine size={16} strokeWidth={1.9} className="flex-none text-primary" />
            <span className="text-[12.5px] text-muted">
              <strong className="font-semibold text-foreground">This wallet is empty.</strong> Receive
              bitcoin into it before starting a swap.
            </span>
          </span>
          <LinkButton to="/send" size="sm">
            Receive bitcoin
          </LinkButton>
        </div>
      )}

      <StatStrip
        className="mt-5 shrink-0"
        items={[
          {
            label: "Total balance",
            value: <BalanceAmount sats={totalBalance} />,
            tone: "primary",
          },
          { label: "Swaps", value: <BalanceAmount sats={balances?.swap ?? 0} />, detail: "received by swap txs" },
          { label: "Regular", value: <BalanceAmount sats={balances?.regular ?? 0} />, detail: "received by regular txs" },
          { label: "Contracts", value: <BalanceAmount sats={balances?.contract ?? 0} />, detail: "held in a swap contract" },
        ]}
      />

      <section className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.46fr)_minmax(410px,1fr)]">
        <Card className="flex min-h-[min(52vh,470px)] max-h-[min(68vh,680px)] flex-col border-line-strong">
          <header className="flex items-baseline gap-3 border-b border-line px-4.5 py-4">
            <h3 className="font-header text-[15px] font-bold text-foreground">UTXOs</h3>
            <span className="font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle">
              {utxoCounts.all} unspent
            </span>
          </header>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-3.5">
            <SegmentedToggle
              groupId="utxo-filter"
              value={utxoFilter}
              onChange={setUtxoFilter}
              options={[
                { value: "all", label: "All", suffix: <span>{utxoCounts.all}</span> },
                { value: "regular", label: "Regular", suffix: <span>{utxoCounts.regular}</span> },
                { value: "contract", label: "Contract", suffix: <span>{utxoCounts.contract}</span> },
                { value: "swap", label: "Swap", suffix: <span>{utxoCounts.swap}</span> },
              ]}
            />
            {/* Every width fixed but the address: each row is its own grid, so an `auto`
                column sized itself to that row's own digits, and a 9,822,645 row then
                resolved different column edges than a 40,828 one — sliding the pills
                out of line down the list. */}
            <div className="grid grid-cols-[minmax(0,1fr)_124px_44px] gap-3 px-3 font-mono sm:grid-cols-[minmax(0,1fr)_92px_92px_124px_44px] text-[10.5px] uppercase tracking-[0.18em] text-subtle">
              <span>Address</span>
              <span className="max-sm:hidden">Type</span>
              <span className="text-right max-sm:hidden">Confirms</span>
              <span className="text-right">Amount</span>
              <span />
            </div>
            <div className="flex flex-1 flex-col divide-y divide-line overflow-y-auto">
              {filteredUtxos.length === 0 && (
                <p className="px-3 py-6 text-center text-[13px] text-subtle">No UTXOs match this filter.</p>
              )}
              {filteredUtxos.map((u) => {
                const bucket = classifySpendType(u.spendType);
                return (
                  <div
                    key={`${u.txid}:${u.vout}`}
                    className="grid min-h-[58px] grid-cols-[minmax(0,1fr)_124px_44px] items-center sm:grid-cols-[minmax(0,1fr)_92px_92px_124px_44px] gap-3 px-3 py-2.5 transition-colors duration-200 hover:bg-[var(--color-hover)]"
                  >
                    <span className="min-w-0">
                      {u.address ? (
                        <Identifier value={u.address} className="block text-[11.5px] leading-[1.45] text-muted" />
                      ) : (
                        <span className="block font-mono text-[11.5px] text-subtle">No address</span>
                      )}
                      {/* Seed coins and fidelity bonds only: swap and contract coins are not on
                          an HD key, so they have no path to show. */}
                      {u.derivationPath && (
                        <span className="mt-0.5 block font-mono text-[10px] text-subtle">
                          {u.derivationPath}
                        </span>
                      )}
                    </span>
                    <Pill label={bucket.toUpperCase()} className={`${TYPE_PILL_CLASS[bucket]} max-sm:hidden`} />
                    <span className="justify-self-end font-numeric text-[11.5px] text-muted max-sm:hidden">
                      {formatNumber(u.confirmations)}
                    </span>
                    <SatsAmount sats={u.amountSats} className="justify-self-end text-[13px] font-semibold text-success" />
                    <ExternalLinkButton txid={u.txid} />
                  </div>
                );
              })}
            </div>
          </div>
        </Card>

        <Card className="flex min-h-[min(52vh,470px)] max-h-[min(68vh,680px)] flex-col border-line-strong">
          <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4.5 py-4">
            <div className="flex items-baseline gap-3">
              <h3 className="font-header text-[15px] font-bold text-foreground">Recent transactions</h3>
              <span className="font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle">
                {transactions.length + pendingSends.length} total
              </span>
            </div>
            <div className="flex w-full flex-wrap items-center justify-between gap-1.5">
              <SegmentedToggle
                groupId="tx-filter"
                value={txFilter}
                onChange={setTxFilter}
                compact
                options={[
                  { value: "all", label: "All" },
                  { value: "received", label: "Received" },
                  { value: "sent", label: "Sent" },
                  { value: "swap", label: "Swaps" },
                  { value: "lightning", label: "Lightning" },
                ]}
              />
              <SortToggle compact groupId="tx-sort" sortKey={txSort} sortDir={sortDir} onChange={toggleSort} options={[{ key: "newest", label: "Newest" }, { key: "amount", label: "Amount" }]} />
            </div>
          </header>
          <div className="flex min-h-0 flex-1 flex-col divide-y divide-line overflow-y-auto px-3.5">
            {/* Above the history, and outside the on-chain filters, because these are the
                transactions the user just made and most wants to see land. */}
            {txFilter !== "lightning" && pendingSends.map((send) => {
              const confirmations = sendConfirmations(send.txid, utxos);
              return (
                <div key={send.txid} className="flex flex-col gap-1.5 px-3 py-3">
                  <span className="flex items-start gap-2.5">
                    <StatusChip tone="warning" shape="tile" className="h-[34px] w-[34px] flex-none justify-center px-0">
                      <Clock size={16} strokeWidth={2} />
                    </StatusChip>
                    <Identifier value={send.txid} className="min-w-0 flex-1 pt-0.5 text-[11.5px] leading-[1.5] text-muted" />
                    <ExternalLinkButton txid={send.txid} />
                  </span>
                  <span className="flex items-center justify-between gap-3 pl-[44px]">
                    <span className="flex items-center gap-2">
                    <StatusChip tone="warning">
                      {confirmations === null
                        ? "Broadcast — waiting for the mempool"
                        : confirmations === 0
                          ? "In the mempool — waiting for a block"
                          : `${confirmations} confirmation${confirmations === 1 ? "" : "s"}`}
                    </StatusChip>
                      {/* Broadcast time: this wallet sent it, so that is when it was first seen. */}
                      <span className="font-mono text-[10.5px] text-subtle">
                        {formatTimestamp(send.createdAt)}
                      </span>
                    </span>
                    <span className="whitespace-nowrap font-numeric text-[12.5px] text-danger">
                      −<SatsAmount sats={send.amountSats} />
                    </span>
                  </span>
                </div>
              );
            })}
            {/* Placeholders only while there is nothing to show yet. A refresh over existing
                rows keeps them: swapping real history for skeletons on every poll would read
                as the list emptying and refilling. */}
            {filteredTx.length === 0 && pendingSends.length === 0 && txFilter !== "lightning" && historyPending && (
              <SkeletonRows count={4} />
            )}
            {filteredTx.length === 0 && (txFilter === "lightning" || (pendingSends.length === 0 && !historyPending)) && (
              <p className="px-3 py-6 text-center text-[13px] text-subtle">
                {txFilter === "lightning"
                  ? lightningError ? "Could not load Lightning reports." : lightningHistory ? "No Lightning swaps yet." : "Loading Lightning reports…"
                  : historyStatus === "error"
                    ? `Transaction history unavailable: ${historyError ?? "Electrum query failed."}`
                    : syncStatus === "error"
                      ? "Transaction history unavailable until wallet sync succeeds."
                      : transactions.length === 0
                        ? "No wallet transactions were returned."
                        : "No transactions match the selected filter."}
              </p>
            )}
            {filteredTx.map((row) => {
              if (row.kind === "lightning") {
                const { tx } = row;
                return (
                  <Link
                    key={tx.swapId}
                    to={`/swap/reports/lightning/${encodeURIComponent(tx.swapId)}`}
                    className="flex flex-wrap items-center justify-between gap-3 px-3 py-3 hover:bg-[var(--color-hover)]"
                  >
                    <span className="flex items-center gap-2.5">
                      <Zap size={17} className="text-primary" />
                      <span className="flex flex-col gap-1">
                        <span className="text-[12px] font-medium text-foreground">
                          Routed Lightning swap
                          {tx.status !== "finished" && ` · ${LIGHTNING_REPORT_STATUS[tx.status].label}`}
                        </span>
                        <span className="text-[10.5px] text-subtle">{formatTimestamp(tx.completedAt)}</span>
                      </span>
                    </span>
                    <span className="flex flex-col items-end gap-1 text-right text-[11px] text-muted">
                      {receives(tx) ? (
                        <>
                          <span>
                            {tx.status === "finished" ? "You receive" : "To receive"} (before claim mining fee){" "}
                            <SatsAmount sats={tx.receivedSats} className="text-foreground" />
                          </span>
                          <span>
                            Router fees{" "}
                            {tx.firstFeeSats === null || tx.secondFeeSats === null ? (
                              "Unknown"
                            ) : (
                              <SatsAmount sats={tx.firstFeeSats + tx.secondFeeSats} />
                            )}
                          </span>
                        </>
                      ) : (
                        // Nothing reached the receiver, and the quoted router fees were never paid.
                        <span>
                          Sent{" "}
                          {tx.sentSats === null ? "Unknown" : <SatsAmount sats={tx.sentSats} className="text-foreground" />}
                        </span>
                      )}
                    </span>
                  </Link>
                );
              }
              const { tx } = row;
              const isReceive = tx.amountSats >= 0;
              const open = () => {
                const url = explorerTxUrl(tx.txid);
                if (url) void openExternal(url);
              };
              return (
                <div
                  key={`${tx.txid}:${tx.category}:${tx.address ?? ""}:${tx.amountSats}`}
                  role="button"
                  tabIndex={0}
                  onClick={open}
                  onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && open()}
                  className="flex cursor-pointer flex-col gap-1.5 px-3 py-3 text-left outline-none transition-colors duration-200 hover:bg-[var(--color-hover)] focus-visible:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-primary)_45%,transparent)]"
                >
                  <span className="flex items-start gap-2.5">
                    <span
                      className={`flex h-[34px] w-[34px] flex-none items-center justify-center rounded-control border ${
                        isReceive
                          ? "border-success/45 bg-success/[0.08] text-success"
                          : "border-danger/45 bg-danger/[0.08] text-danger"
                      }`}
                    >
                      {isReceive ? <ArrowDownLeft size={20} strokeWidth={2} /> : <ArrowUpRight size={20} strokeWidth={2} />}
                    </span>
                    <Identifier value={tx.txid} className="min-w-0 flex-1 pt-0.5 text-[11.5px] leading-[1.5] text-muted" />
                    <ExternalLinkButton txid={tx.txid} />
                  </span>
                  <span className="flex items-center justify-between gap-3 pl-[44px]">
                    <span className="flex min-w-0 flex-wrap items-center gap-2">
                      <span
                        className={`w-fit whitespace-nowrap rounded-control border px-1.5 py-0.5 font-mono text-[9.5px] tracking-wide ${
                          tx.confirmations >= 6
                            ? "border-success/32 bg-success/10 text-success"
                            : "border-warning/35 bg-warning/10 text-warning"
                        }`}
                      >
                        {Math.min(tx.confirmations, 6)}/6 CONF
                      </span>
                      <Pill
                        label={classifyTransactionType(tx.category, tx.label).toUpperCase()}
                        className={TYPE_PILL_CLASS[classifyTransactionType(tx.category, tx.label)]}
                      />
                      {(tx.firstSeen ?? tx.time) > 0 && (
                        <span className="font-mono text-[10.5px] text-subtle">
                          {formatTimestamp(tx.firstSeen ?? tx.time)}
                        </span>
                      )}
                    </span>
                    <SatsAmount
                      sats={Math.abs(tx.amountSats)}
                      className={`text-[13px] font-semibold ${isReceive ? "text-success" : "text-danger"}`}
                    />
                  </span>
                </div>
              );
            })}
          </div>
        </Card>
      </section>

      <section className="mt-4">
        <WalletFooterCard />
      </section>

      <section className="mt-4">
        <BlocklistCard />
      </section>
    </div>
  );
}
