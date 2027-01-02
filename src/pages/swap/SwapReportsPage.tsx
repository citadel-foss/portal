import { RefreshCw, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { getRecoveryStatus, listLightningSwapReports, listSwapReports } from "../../api/commands";
import { subscribe } from "../../api/transport";
import type { LightningSwapReport, SwapReportSummary, SwapStatus } from "../../api/types";
import { BackButton, Card, Identifier, SatsAmount, StatStrip, StatusChip } from "../../components/ui/display";
import { SegmentedToggle, SortToggle } from "../../components/ui/inputs";
import {
  formatBlockWait,
  formatDuration,
  formatRelativeTime,
  LIGHTNING_REPORT_STATUS,
  swapStatusPresentation,
} from "../../lib/wallet-format";
import { useToastStore } from "../../store/toast";
import { swapReportLink } from "../../components/ui/report";

type ReportMode = "onchain" | "lightning";
type StatusFilter = "all" | "success" | "failed";
type SortField = "time" | "amount";

const STATUS_LABEL: Record<SwapStatus, string> = {
  success: "Success",
  recovery_hashlock: "Recovered (hashlock)",
  recovery_timelock: "Recovered (timelock)",
  // No report was written for these — the swap journal is all there is. See `SwapStatus`.
  recovered: "Interrupted · recovered",
  interrupted: "Interrupted · recovering",
  failed: "Failed",
};
const STATUS_TONE: Record<SwapStatus, "success" | "warning" | "danger"> = {
  success: "success",
  recovery_hashlock: "warning",
  recovery_timelock: "warning",
  recovered: "warning",
  interrupted: "warning",
  failed: "danger",
};

export function SwapReportsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const mode: ReportMode = searchParams.get("mode") === "lightning" ? "lightning" : "onchain";
  const setMode = (next: ReportMode) =>
    setSearchParams(next === "lightning" ? { mode: "lightning" } : {}, { replace: true });

  const pushFailure = useToastStore((s) => s.pushFailure);
  const [reports, setReports] = useState<SwapReportSummary[] | null>(null);
  const [lnError, setLnError] = useState(false);
  const [lnReports, setLnReports] = useState<LightningSwapReport[] | null>(null);
  const [blocksLeft, setBlocksLeft] = useState<number | undefined>(undefined);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [sortField, setSortField] = useState<SortField>("time");
  const [sortDir, setSortDir] = useState<Record<SortField, "asc" | "desc">>({ time: "desc", amount: "desc" });

  function toggleSort(field: SortField) {
    if (field === sortField) setSortDir((prev) => ({ ...prev, [field]: prev[field] === "desc" ? "asc" : "desc" }));
    else setSortField(field);
  }

  useEffect(() => {
    void listSwapReports()
      .then(setReports)
      .catch((e) => {
        setReports([]);
        pushFailure(e, "Failed to load swap reports.");
      });
    // The wait is a property of the contract pool rather than of any one swap, so it comes from
    // the recovery read rather than from the rows. Best-effort: a row without it simply shows no
    // countdown, which is how it read before.
    void getRecoveryStatus()
      .then((status) => setBlocksLeft(status.blocksRemaining))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Loads overlap (mount, events, the poll); only the latest may land.
  const lnSeq = useRef(0);
  const loadLnReports = useCallback(async () => {
    const seq = ++lnSeq.current;
    try {
      const next = await listLightningSwapReports();
      if (seq === lnSeq.current) {
        setLnReports(next);
        setLnError(false);
      }
    } catch {
      if (seq === lnSeq.current) setLnError(true);
    }
  }, []);

  useEffect(() => {
    void loadLnReports();
    // Failed too: a swap that fails after funding saves a pending report and emits only that.
    const listeners = ["ln-swap://finished", "ln-swap://settling", "ln-swap://failed", "ln-swap://updated"].map(
      (event) => subscribe<unknown>(event, () => void loadLnReports()),
    );
    return () => {
      lnSeq.current++;
      for (const listener of listeners) void listener.then((stop) => stop());
    };
  }, [loadLnReports]);

  // Also after a failed read: a refresh an event triggered can fail, and recovery does not
  // repeat the event.
  const lnPoll = lnError || (lnReports?.some((r) => r.status === "pending") ?? false);
  useEffect(() => {
    if (!lnPoll) return;
    const timer = setInterval(() => void loadLnReports(), 30_000);
    return () => clearInterval(timer);
  }, [lnPoll, loadLnReports]);

  const filtered = useMemo(() => {
    const rows = (reports ?? []).filter((r) =>
      statusFilter === "all"
        ? true
        : statusFilter === "success"
          ? r.status === "success"
          : r.status !== "success",
    );
    const sorted = [...rows];
    const dir = sortDir[sortField] === "asc" ? 1 : -1;
    if (sortField === "time") sorted.sort((a, b) => (a.startTimestamp - b.startTimestamp) * dir);
    else sorted.sort((a, b) => (a.outgoingAmountSats - b.outgoingAmountSats) * dir);
    return sorted;
  }, [reports, statusFilter, sortField, sortDir]);

  const stats = useMemo(() => {
    const all = reports ?? [];
    // Anything that isn't a success. An interrupted swap has no report of its own, so counting
    // only the crate's `failed` reported zero while money was still in a contract.
    const unsuccessful = all.filter((r) => r.status !== "success").length;
    const totalVolume = all.reduce((sum, r) => sum + r.outgoingAmountSats, 0);
    const totalFees = all.reduce((sum, r) => sum + r.feePaidSats, 0);
    return { total: all.length, unsuccessful, totalVolume, totalFees };
  }, [reports]);

  const lnSorted = useMemo(() => {
    const sorted = [...(lnReports ?? [])];
    const dir = sortDir[sortField] === "asc" ? 1 : -1;
    if (sortField === "time") sorted.sort((a, b) => (a.completedAt - b.completedAt) * dir);
    else sorted.sort((a, b) => ((a.sentSats ?? 0) - (b.sentSats ?? 0)) * dir);
    return sorted;
  }, [lnReports, sortField, sortDir]);

  const lnStats = useMemo(() => {
    const all = (lnReports ?? []).filter((r) => r.status === "finished");
    // A total with an unknown part in it is unknown, not a smaller number.
    const totalVolume = all.some((r) => r.sentSats === null)
      ? null
      : all.reduce((sum, r) => sum + (r.sentSats ?? 0), 0);
    const totalFees = all.some((r) => r.firstFeeSats === null || r.secondFeeSats === null)
      ? null
      : all.reduce((sum, r) => sum + (r.firstFeeSats ?? 0) + (r.secondFeeSats ?? 0), 0);
    return { total: all.length, totalVolume, totalFees };
  }, [lnReports]);

  return (
    <div className="h-full overflow-y-auto px-8 pb-8 pt-2">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-4 pb-4">
        <div className="flex items-center gap-3">
          <BackButton to="/swap" label="Back to Swap" />
          <div>
            <h1 className="font-header text-[26px] font-bold text-foreground">Swap Reports</h1>
            <p className="mt-1 text-[13.5px] text-muted">History of past swaps for this wallet.</p>
          </div>
        </div>
        <SegmentedToggle
          groupId="reports-mode"
          value={mode}
          onChange={setMode}
          options={[
            { value: "onchain", label: "On-chain" },
            { value: "lightning", label: "Lightning" },
          ]}
        />
      </div>

      {mode === "lightning" ? (
        // A failed refresh keeps the rows already shown.
        lnError && lnReports === null ? (
          <p className="py-8 text-center text-[13px] text-warning">Could not read Lightning reports.</p>
        ) : lnReports === null ? (
          <div className="grid flex-1 place-items-center gap-2.5 text-center text-[13px] text-subtle">
            <RefreshCw size={28} strokeWidth={1.6} className="animate-spin text-primary" />
            <span>Loading Lightning swap reports…</span>
          </div>
        ) : (
        <>
          <StatStrip
            className="shrink-0"
            items={[
              { label: "Completed swaps", value: String(lnStats.total) },
              {
                label: "Total volume",
                value: lnStats.totalVolume === null ? "Unknown" : <SatsAmount sats={lnStats.totalVolume} />,
                tone: "primary",
              },
              {
                label: "Router fees",
                value: lnStats.totalFees === null ? "Unknown" : <SatsAmount sats={lnStats.totalFees} />,
              },
            ]}
          />

          <Card className="mt-4 flex shrink-0 flex-wrap items-center justify-end gap-3 border-line-strong px-4 py-3">
            <SortToggle
              groupId="ln-reports-sort"
              sortKey={sortField}
              sortDir={sortDir}
              onChange={toggleSort}
              options={[
                { key: "time", label: "Newest" },
                { key: "amount", label: "Amount" },
              ]}
            />
          </Card>

          <Card className="mt-4 flex min-h-[min(52vh,470px)] max-h-[min(68vh,680px)] flex-col border-line-strong">
            <div className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] sm:grid-cols-[auto_1.3fr_0.9fr_0.7fr_0.9fr_0.6fr_0.9fr] gap-3 border-b border-line px-4.5 py-3 font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle">
              <span />
              <span>Swap ID</span>
              <span className="max-sm:hidden">When</span>
              <span className="max-sm:hidden">Duration</span>
              <span>Amount sent</span>
              <span className="max-sm:hidden">Routers</span>
              <span>Fee</span>
            </div>
            <div className="flex flex-1 flex-col divide-y divide-line overflow-y-auto">
              {lnSorted.length === 0 && (
                <p className="px-4.5 py-8 text-center text-[13px] text-subtle">
                  No Lightning swap reports yet.
                </p>
              )}
              {lnSorted.map((r) => {
                const fee = r.firstFeeSats === null || r.secondFeeSats === null ? null : r.firstFeeSats + r.secondFeeSats;
                const status = LIGHTNING_REPORT_STATUS[r.status];
                return (
                  <Link
                    key={r.swapId}
                    to={`/swap/reports/lightning/${encodeURIComponent(r.swapId)}`}
                    className="grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto_auto] sm:grid-cols-[auto_1.3fr_0.9fr_0.7fr_0.9fr_0.6fr_0.9fr] items-center gap-3 px-4.5 py-3 text-left outline-none transition-colors duration-200 hover:bg-[var(--color-hover)] focus-visible:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-primary)_45%,transparent)]"
                  >
                    <StatusChip tone={status.chip} shape="tile" className="h-[34px] w-[34px] justify-center px-0">
                      <Zap size={16} strokeWidth={2} />
                    </StatusChip>
                    <span className="flex min-w-0 flex-col gap-1">
                      <Identifier value={r.swapId} className="text-[12px] leading-[1.45] text-muted max-sm:truncate" />
                      <StatusChip tone={status.chip} className="self-start">{status.label}</StatusChip>
                    </span>
                    <span className="font-mono text-[11.5px] text-subtle max-sm:hidden">
                      {formatRelativeTime(r.completedAt)}
                    </span>
                    <span className="font-mono text-[11.5px] text-subtle max-sm:hidden">
                      {formatDuration(r.durationSeconds)}
                    </span>
                    {r.sentSats === null ? (
                      <span className="font-mono text-[12px] text-subtle">Unknown</span>
                    ) : (
                      <SatsAmount sats={r.sentSats} className="text-[12.5px] font-semibold text-foreground" />
                    )}
                    <span className="font-mono text-[12px] text-foreground max-sm:hidden">
                      {new Set([r.firstRouter, r.secondRouter].filter(Boolean)).size}
                    </span>
                    {fee === null ? (
                      <span className="font-mono text-[12px] text-subtle">Unknown</span>
                    ) : (
                      <SatsAmount sats={fee} className="text-[12px] text-warning" />
                    )}
                  </Link>
                );
              })}
            </div>
          </Card>
        </>
        )
      ) : reports === null ? (
        <div className="grid flex-1 place-items-center gap-2.5 text-center text-[13px] text-subtle">
          <RefreshCw size={28} strokeWidth={1.6} className="animate-spin text-primary" />
          <span>Loading swap reports…</span>
        </div>
      ) : (
        <>
          <StatStrip
            className="shrink-0"
            items={[
              { label: "Total reports", value: String(stats.total) },
              {
                label: "Didn't complete",
                value: String(stats.unsuccessful),
                tone: stats.unsuccessful > 0 ? "warning" : "foreground",
              },
              { label: "Total volume", value: <SatsAmount sats={stats.totalVolume} />, tone: "primary" },
              { label: "Total fees", value: <SatsAmount sats={stats.totalFees} /> },
            ]}
          />

          <Card className="mt-4 flex shrink-0 flex-wrap items-center justify-between gap-3 border-line-strong px-4 py-3">
            <SegmentedToggle
              groupId="reports-status-filter"
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { value: "all", label: "All" },
                { value: "success", label: "Success" },
                { value: "failed", label: "Didn't complete" },
              ]}
            />
            <SortToggle
              groupId="reports-sort"
              sortKey={sortField}
              sortDir={sortDir}
              onChange={toggleSort}
              options={[
                { key: "time", label: "Newest" },
                { key: "amount", label: "Amount" },
              ]}
            />
          </Card>

          <Card className="mt-4 flex min-h-[min(52vh,470px)] max-h-[min(68vh,680px)] flex-col border-line-strong">
            <div className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] sm:grid-cols-[auto_1.3fr_0.9fr_0.7fr_0.9fr_0.6fr_0.9fr] gap-3 border-b border-line px-4.5 py-3 font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle">
              <span />
              <span>Swap ID</span>
              <span className="max-sm:hidden">When</span>
              <span className="max-sm:hidden">Duration</span>
              <span>Amount</span>
              <span className="max-sm:hidden">Routers</span>
              <span>Fee</span>
            </div>
            <div className="flex flex-1 flex-col divide-y divide-line overflow-y-auto">
              {filtered.length === 0 && (
                <p className="px-4.5 py-8 text-center text-[13px] text-subtle">
                  {reports.length === 0 ? "No swap reports yet." : "No reports match this filter."}
                </p>
              )}
              {filtered.map((r) => {
                const { Icon, label: rawStatusLabel } = swapStatusPresentation(r.status);
                const cells = (
                  <>
                    <StatusChip tone={STATUS_TONE[r.status]} shape="tile" className="h-[34px] w-[34px] justify-center px-0"><Icon size={17} strokeWidth={2} /></StatusChip>
                    <span className="flex min-w-0 flex-col gap-1">
                      <Identifier value={r.swapId} className="text-[12px] leading-[1.45] text-muted max-sm:truncate" />
                      <StatusChip tone={STATUS_TONE[r.status] ?? "warning"} className="self-start">{STATUS_LABEL[r.status] ?? rawStatusLabel}</StatusChip>
                    </span>
                    <span className="font-mono text-[11.5px] text-subtle max-sm:hidden">
                      {r.endTimestamp === undefined
                        ? `started ${formatRelativeTime(r.startTimestamp)}`
                        : formatRelativeTime(r.endTimestamp)}
                    </span>
                    <span className="font-mono text-[11.5px] text-subtle max-sm:hidden">
                      {r.endTimestamp !== undefined ? (
                        formatDuration(r.endTimestamp - r.startTimestamp)
                      ) : r.status === "interrupted" && blocksLeft !== undefined ? (
                        // A swap still in recovery has no duration to report, but it does have a
                        // wait — which is the thing a reader actually wants off this row.
                        <span className="text-warning" title={formatBlockWait(blocksLeft)}>
                          ~{blocksLeft} blocks left
                        </span>
                      ) : (
                        "—"
                      )}
                    </span>
                    <SatsAmount sats={r.outgoingAmountSats} className="text-[12.5px] font-semibold text-foreground" />
                    <span className="font-mono text-[12px] text-foreground max-sm:hidden">{r.routersCount}</span>
                    {r.reported ? (
                      <SatsAmount sats={r.feePaidSats} className="text-[12px] text-warning" />
                    ) : (
                      <span className="font-mono text-[12px] text-subtle">—</span>
                    )}
                  </>
                );
                const grid =
                  "grid grid-cols-[auto_minmax(0,1fr)_auto_auto] sm:grid-cols-[auto_1.3fr_0.9fr_0.7fr_0.9fr_0.6fr_0.9fr] items-center gap-3 px-4.5 py-3 text-left outline-none transition-colors duration-200";
                const interactive =
                  "cursor-pointer hover:bg-[var(--color-hover)] focus-visible:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-primary)_45%,transparent)]";
                const target = swapReportLink(r);
                return target ? (
                  <Link key={r.swapId} to={target} className={`${grid} ${interactive}`}>
                    {cells}
                  </Link>
                ) : (
                  <div
                    key={r.swapId}
                    title="No report was written for this swap — these are the figures Portal kept"
                    className={`${grid} opacity-70`}
                  >
                    {cells}
                  </div>
                );
              })}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
