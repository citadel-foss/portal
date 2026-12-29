import { FileText, RefreshCw, ShieldAlert, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  clearLightningSwapProgress,
  getBtcPrice,
  getLightningSwapProgress,
  getOffers,
  listLightningSwapReports,
  listPendingLightningSwaps,
  pollRouter,
  recoverLightningSwaps,
  startLightningRoutedSwap,
  syncOfferbook,
} from "../../api/commands";
import { subscribe } from "../../api/transport";
import type {
  LightningSwapPhase,
  LightningSwapProgress,
  LightningSwapReport,
  PendingLightningSwap,
} from "../../api/types";
import { isAppError } from "../../api/types";
import { Checklist, type CheckState } from "../../components/ui/Checklist";
import {
  AmountTile,
  BalanceAmount,
  Card,
  CopyButton,
  Disclosure,
  Identifier,
  Notice,
  SatsAmount,
  StatusChip,
} from "../../components/ui/display";
import { Button, SegmentedToggle, TextField } from "../../components/ui/inputs";
import { advertisedFee, lightningRouters, LiveRouterPicker, type LnRouterOption, routerFits } from "../../lib/lightning-routers";
import { routerName } from "../../lib/market-format";
import { formatNumber, formatUnitAmount, parsePositiveSats, type Unit, useUnitAmount } from "../../lib/wallet-format";
import { chainName, useConnectionStore } from "../../store/connection";
import { useToastStore } from "../../store/toast";
import { useWalletCacheStore } from "../../store/wallet-cache";
import { hydrateWalletCache } from "../../lib/wallet-sync";
import { SwapCircuit } from "./circuit/SwapCircuit";
import type { CircuitView } from "./circuit/useSwapCircuit";

const CONFIRM_OPTIONS = ["1", "2", "3", "6"] as const;
const POLL_MS = 2_000;
const STEPS = [
  "Negotiate both hops",
  "Fund hop 1",
  "Route over Lightning",
  "Claim hop 2 on-chain",
];

const shortId = (value: string) =>
  value.length > 16 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value;

function baseSwapId(swapId: string): string {
  return swapId.replace(/-(in|out)$/, "");
}

function formatRecoveryRow(row: string): string {
  const sep = row.indexOf(": ");
  if (sep < 0) return row;
  const id = row.slice(0, sep);
  const status = row.slice(sep + 2);
  const isIn = id.endsWith("-in");
  const isOut = id.endsWith("-out");
  const base = baseSwapId(id);
  const hop = isIn ? "Hop 1 (your funds)" : isOut ? "Hop 2 (payout)" : "Swap";
  const tag = base.length >= 6 ? `…${base.slice(-6)}` : base;
  const detail =
    status === "pending"
      ? isIn
        ? "Still waiting for the refund delay to end."
        : "Still waiting to settle."
      : status === "claim confirmed"
        ? "Claim confirmed on-chain."
        : status === "router refund confirmed"
          ? "Router refund confirmed on-chain."
          : status === "resolved on-chain"
            ? "Resolved on-chain."
            : status === "check failed, record kept"
              ? "Could not check this swap. It will be checked again next time."
              : status;
  return `${hop} (${tag}): ${detail}`;
}

function pendingRecordSummary(record: PendingLightningSwap): string {
  const blocks = record.blocksUntilRefund;
  if (record.direction === "swap-in") {
    if (blocks === 0) return "Refund delay ended. The refund will be sent on the next recovery check.";
    if (blocks !== null) {
      return `Waiting for the refund delay: ${formatNumber(blocks)} ${blocks === 1 ? "block" : "blocks"} left (of ${formatNumber(record.locktime)}).`;
    }
    return `Waiting for confirmation, then a refund delay of ${formatNumber(record.locktime)} blocks.`;
  }
  if (record.claimAuthorized) {
    return "Claim approved. Waiting for on-chain confirmation.";
  }
  if (blocks === 0) return "The claim was not approved in time. Hop 1 will be refunded after its refund delay.";
  if (blocks !== null) {
    return `The claim was not approved. Hop 2 expires in ${formatNumber(blocks)} ${blocks === 1 ? "block" : "blocks"}, and hop 1 will be refunded after its refund delay.`;
  }
  return "The claim was not approved. Hop 1 will be refunded after its refund delay.";
}

function phaseIndex(phase: LightningSwapPhase): number {
  switch (phase) {
    case "negotiating":
      return 0;
    case "funding":
      return 1;
    case "routing":
      return 2;
    case "claiming":
    case "settling":
      return 3;
    case "finished":
      return 4;
    case "failed":
      return -1;
  }
}

function phaseTitle(phase: LightningSwapPhase): string {
  switch (phase) {
    case "negotiating":
      return "Negotiating";
    case "funding":
      return "Funding";
    case "routing":
      return "Routing";
    case "claiming":
      return "Claiming";
    case "settling":
      return "Settling";
    case "finished":
      return "Complete";
    case "failed":
      return "Failed";
  }
}

function buildCircuitView(
  progress: LightningSwapProgress,
  labelFor: (addr: string | null) => string,
): CircuitView {
  const idx = phaseIndex(progress.phase);
  const complete = progress.phase === "finished";
  const failed = progress.phase === "failed";
  const rep = progress.report;

  const firstAddr = rep?.firstRouter ?? progress.firstRouter;
  const secondAddr = rep?.secondRouter ?? progress.secondRouter;
  // Hop 1's value and both quoted fees only come back with the crate's report; the amount asked
  // for is hop 2's, so it stands in for what is received.
  const sent = rep ? rep.sentSats : null;
  const received = rep?.receivedSats ?? progress.amountSats;
  const routerFees =
    rep && rep.firstFeeSats !== null && rep.secondFeeSats !== null ? rep.firstFeeSats + rep.secondFeeSats : null;
  const fundingTxid = progress.fundingOutpoint?.split(":")[0] ?? "";
  const claimTxid = progress.claimTxid ?? "";

  const hop1Stage = complete
    ? ("settled" as const)
    : idx >= 2
      ? ("routed" as const)
      : idx === 1
        ? ("confirming" as const)
        : ("handshaking" as const);
  const hop2Stage = complete
    ? ("settled" as const)
    : idx >= 2
      ? ("confirming" as const)
      : ("negotiated" as const);

  const act = complete
    ? "settle"
    : idx >= 3
      ? "finalizing"
      : idx >= 2
        ? "route"
        : "fund";

  return {
    routerCount: 2,
    act,
    committed: Boolean(progress.fundingOutpoint),
    complete,
    failed,
    hops: [
      {
        index: 0,
        address: firstAddr ?? "Auto · Hop 1",
        label: labelFor(firstAddr) || "Hop 1 (auto)",
        stage: hop1Stage,
        tone: complete ? "success" : failed ? "danger" : idx >= 2 ? "success" : "active",
      },
      {
        index: 1,
        address: secondAddr ?? "Auto · Hop 2",
        label: labelFor(secondAddr) || "Hop 2 (auto)",
        stage: hop2Stage,
        tone: complete ? "success" : failed ? "danger" : idx >= 2 ? "active" : "idle",
      },
    ],
    edges: [
      {
        index: 0,
        stage: complete || idx >= 2 ? "confirmed" : idx === 1 ? "confirming" : "broadcast",
        tone: complete || idx >= 2 ? "success" : failed ? "danger" : "active",
        amountSats: sent ?? undefined,
        contractCount: 1,
        txids: fundingTxid ? [fundingTxid] : [],
      },
      {
        index: 1,
        stage: complete || idx >= 3 ? "confirmed" : idx === 2 ? "confirming" : "pending",
        tone: complete || idx >= 3 ? "success" : idx === 2 ? "active" : "idle",
        amountSats: rep && rep.secondFeeSats !== null ? rep.receivedSats + rep.secondFeeSats : undefined,
        contractCount: 1,
        txids: [],
      },
      {
        index: 2,
        stage: complete ? "confirmed" : idx === 3 ? "confirming" : "pending",
        tone: complete ? "success" : idx === 3 ? "active" : "idle",
        amountSats: received,
        contractCount: 1,
        txids: claimTxid ? [claimTxid] : [],
      },
    ],
    focusIndex: complete || failed ? null : idx < 2 ? 0 : 1,
    liveEdgeIndex: complete || failed ? null : idx < 2 ? 0 : idx === 2 ? 1 : 2,
    activity: failed
      ? progress.error ?? "Swap failed"
      : complete
        ? "Routed Lightning swap complete"
        : STEPS[Math.max(0, Math.min(idx, STEPS.length - 1))],
    title: phaseTitle(progress.phase),
    etaLabel: complete
      ? "Settled"
      : failed
        ? "Failed"
        : idx === 0
          ? "Negotiating"
          : idx === 1
            ? `Waiting for ${progress.minConfirmations} ${progress.minConfirmations === 1 ? "confirmation" : "confirmations"}`
            : idx === 2
              ? "Routing over Lightning"
              : "Confirming claim",
    hopsConfirmed: complete ? 2 : idx >= 2 ? 1 : 0,
    sendAmountSats: sent,
    receiveAmountSats: received,
    totalFeeSats: routerFees,
    routerFeeSats: routerFees,
    sweepTxid: complete && claimTxid ? claimTxid : undefined,
  };
}

export function LightningRoutedSwap() {
  const navigate = useNavigate();
  const pushToast = useToastStore((s) => s.push);
  const pushFailure = useToastStore((s) => s.pushFailure);
  const spendable = useWalletCacheStore((s) => s.balances?.spendable ?? 0);

  const chain = chainName(useConnectionStore((s) => s.status));
  const supported = chain === "regtest" || chain === "signet";
  const [offers, setOffers] = useState<LnRouterOption[]>([]);
  const [syncingOffers, setSyncingOffers] = useState(false);
  const [reports, setReports] = useState<LightningSwapReport[]>([]);
  const [pending, setPending] = useState<PendingLightningSwap[]>([]);
  const [pendingError, setPendingError] = useState(false);
  const [pendingRetry, setPendingRetry] = useState(false);
  const [reportsError, setReportsError] = useState(false);
  const [recovering, setRecovering] = useState(false);

  const [btcPrice, setBtcPrice] = useState<number | null>(null);
  const [btcPriceCached, setBtcPriceCached] = useState(false);
  const { unit, input: amountInput, setInput: setAmountInput, changeUnit, sats: amountSats } = useUnitAmount(btcPrice);
  const [firstSelected, setFirstSelected] = useState<string | null>(null);
  const [secondSelected, setSecondSelected] = useState<string | null>(null);
  const [minConfirms, setMinConfirms] = useState<(typeof CONFIRM_OPTIONS)[number]>("1");
  const [starting, setStarting] = useState(false);
  const [progress, setProgress] = useState<LightningSwapProgress | null>(null);

  const [offersError, setOffersError] = useState(false);
  const [progressError, setProgressError] = useState(false);
  const [recoveryRows, setRecoveryRows] = useState<string[]>([]);

  const loadOffers = useCallback(async () => {
    try {
      setOffers(await lightningRouters());
      setOffersError(false);
    } catch {
      setOffersError(true);
    }
  }, []);

  const loadSideData = useCallback(async () => {
    const [reps, pend] = await Promise.allSettled([listLightningSwapReports(), listPendingLightningSwaps()]);
    setReportsError(reps.status === "rejected");
    if (reps.status === "fulfilled") setReports(reps.value);
    // A recovery pass holds the wallet for a moment (one runs at every unlock); that is not a
    // failure to report, and the retry below picks the list up once it lets go.
    const busy = pend.status === "rejected" && isAppError(pend.reason) && pend.reason.code === "SWAP_IN_PROGRESS";
    setPendingRetry(pend.status === "rejected");
    setPendingError(pend.status === "rejected" && !busy);
    if (pend.status === "fulfilled") setPending(pend.value);
  }, []);

  const loadProgress = useCallback(async () => {
    try {
      const next = await getLightningSwapProgress();
      setProgress(next);
      setProgressError(false);
    } catch {
      setProgressError(true);
    }
  }, []);

  const loadBalance = useCallback(async () => {
    // Keeps the cached balance when the read fails.
    await hydrateWalletCache().catch(() => {});
  }, []);

  useEffect(() => {
    // Best-effort, as on the other amount fields: without a price the USD unit stays disabled.
    void getBtcPrice()
      .then((p) => {
        setBtcPrice(p.usd);
        setBtcPriceCached(p.cached);
      })
      .catch(() => setBtcPrice(null));
  }, []);

  useEffect(() => {
    void loadOffers();
    void loadSideData();
    void loadProgress();
    void loadBalance();
  }, [loadOffers, loadSideData, loadProgress, loadBalance]);

  useEffect(() => {
    if (!pending.length && !pendingRetry) return;
    const timer = setInterval(() => void loadSideData(), pendingRetry ? 5_000 : 30_000);
    return () => clearInterval(timer);
  }, [pending.length, pendingRetry, loadSideData]);

  const running =
    progress !== null &&
    progress.phase !== "finished" &&
    progress.phase !== "failed";

  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => void loadProgress(), POLL_MS);
    return () => clearInterval(id);
  }, [running, loadProgress]);

  useEffect(() => {
    const refresh = () => {
      void loadProgress();
      void loadSideData();
      void loadBalance();
    };
    const listeners = [
      subscribe("ln-swap://finished", refresh),
      subscribe("ln-swap://settling", refresh),
      subscribe("ln-swap://failed", refresh),
      subscribe("ln-swap://updated", refresh),
    ];
    return () => {
      for (const listener of listeners) void listener.then((stop) => stop());
    };
  }, [loadProgress, loadSideData, loadBalance]);

  async function refreshOffers() {
    setSyncingOffers(true);
    try {
      await syncOfferbook();
      // A sync skips offers under 30 minutes old, and Lightning limits move with every payment.
      // One at a time: the crate answers polls in turn and refuses more than a few queued.
      const book = await getOffers();
      let stale = 0;
      for (const router of book.good) {
        await pollRouter(router.address).catch(() => {
          stale += 1;
        });
      }
      await loadOffers();
      if (stale > 0) {
        pushToast("warning", `${stale} ${stale === 1 ? "router" : "routers"} did not answer; showing their last offer.`);
      }
    } catch (e) {
      pushFailure(e, "Could not refresh offers.");
    } finally {
      setSyncingOffers(false);
    }
  }

  async function runRecovery() {
    if (recovering) return;
    setRecovering(true);
    setRecoveryRows([]);
    try {
      const lines = await recoverLightningSwaps();
      setRecoveryRows(lines);
      if (!lines.length) pushToast("success", "No Lightning swaps need recovery.");
    } catch (e) {
      pushFailure(e, "Lightning recovery failed.");
    } finally {
      await loadSideData();
      void loadBalance();
      setRecovering(false);
    }
  }

  // Sats stay whole: "1.5" in sats is a typo, not 2 sats.
  const invalidAmount =
    !!amountInput.trim() && (amountSats <= 0 || (unit === "sats" && parsePositiveSats(amountInput) === null));
  const amount = invalidAmount ? 0 : amountSats;
  const otherUnits = (["sats", "btc", "usd"] as Unit[]).filter((u) => u !== unit);
  const routers = useMemo(
    () => offers.filter((r) => r.requiredConfirms <= Number(minConfirms)),
    [offers, minConfirms],
  );

  // Resolve the cheapest feasible distinct (Hop 1, Hop 2) pair so Auto never picks a dual-role
  // router for Hop 2 when it is the only router able to serve Hop 1.
  const { resolvedHop1, resolvedHop2, hop1Fee, hop2Fee, middleAmount } = useMemo(() => {
    const hop2Candidates = secondSelected
      ? routers.filter((r) => r.address === secondSelected && routerFits(r, amount, "out"))
      : routers.filter((r) => routerFits(r, amount, "out"));

    let best: {
      hop1: LnRouterOption;
      hop2: LnRouterOption;
      f1: number;
      f2: number;
      mid: number;
    } | null = null;

    for (const hop2 of hop2Candidates) {
      const f2 = amount > 0 ? advertisedFee(hop2.terms, amount) : 0;
      const mid = amount > 0 ? amount + f2 : 0;
      const hop1Candidates = firstSelected
        ? routers.filter(
            (r) =>
              r.address === firstSelected &&
              r.address !== hop2.address &&
              routerFits(r, mid, "in"),
          )
        : routers.filter(
            (r) => r.address !== hop2.address && routerFits(r, mid, "in"),
          );
      for (const hop1 of hop1Candidates) {
        const f1 = mid > 0 ? advertisedFee(hop1.terms, mid) : 0;
        const total = f1 + f2;
        if (!best || total < best.f1 + best.f2) {
          best = { hop1, hop2, f1, f2, mid };
        }
      }
    }

    if (best) {
      return {
        resolvedHop1: best.hop1,
        resolvedHop2: best.hop2,
        hop1Fee: best.f1,
        hop2Fee: best.f2,
        middleAmount: best.mid,
      };
    }

    // No valid pair: surface whichever single hop is still valid so the user sees which side failed.
    const fallbackHop2 =
      [...hop2Candidates].sort((a, b) => advertisedFee(a.terms, amount) - advertisedFee(b.terms, amount))[0] ??
      null;
    const f2 = fallbackHop2 && amount > 0 ? advertisedFee(fallbackHop2.terms, amount) : 0;
    const mid = amount > 0 ? amount + f2 : 0;
    const fallbackHop1 = firstSelected
      ? routers.find(
          (r) =>
            r.address === firstSelected &&
            r.address !== fallbackHop2?.address &&
            routerFits(r, mid, "in"),
        ) ?? null
      : routers
          .filter((r) => r.address !== fallbackHop2?.address && routerFits(r, mid, "in"))
          .sort((a, b) => advertisedFee(a.terms, mid) - advertisedFee(b.terms, mid))[0] ?? null;
    const f1 = fallbackHop1 && mid > 0 ? advertisedFee(fallbackHop1.terms, mid) : 0;

    return {
      resolvedHop1: fallbackHop1,
      resolvedHop2: fallbackHop2,
      hop1Fee: f1,
      hop2Fee: f2,
      middleAmount: mid,
    };
  }, [routers, firstSelected, secondSelected, amount]);

  const totalRouterFees = hop1Fee + hop2Fee;
  const totalCommitted = amount > 0 ? amount + totalRouterFees : 0;

  const swapInCount = routers.filter((r) => r.terms.swapIn).length;
  const swapOutCount = routers.filter((r) => r.terms.swapOut).length;
  const bothReady = supported && Boolean(resolvedHop1 && resolvedHop2) && amount > 0;

  // Every reason the start button can be disabled, so it never sits greyed out unexplained.
  const blocked = !supported
    ? "Routed Lightning swaps are limited to regtest and signet."
    : recovering
      ? "Lightning recovery is running. Wait for it to finish."
      : null;
  const problem = blocked
    ? blocked
    : invalidAmount
    ? unit === "sats" ? "Enter a whole number of sats." : "Enter a valid amount."
    : amount <= 0
      ? "Enter an amount to swap."
      : routers.length < 2
        ? "A routed swap needs two online Lightning routers that accept the selected confirmation count."
        : !resolvedHop2
          ? `No online router can handle ${formatNumber(amount)} ${amount === 1 ? "sat" : "sats"} for Lightning → On-chain.`
          : !resolvedHop1
            ? `No other online router can handle ${formatNumber(middleAmount)} ${middleAmount === 1 ? "sat" : "sats"} for On-chain → Lightning.`
            : totalCommitted > spendable
              ? `Not enough funds: this swap needs ${formatNumber(totalCommitted)} sats plus the on-chain fee, but the wallet can spend ${formatNumber(spendable)} sats.`
              : null;

  async function start() {
    if (!bothReady || !resolvedHop1 || !resolvedHop2 || problem || starting) return;
    setStarting(true);
    setRecoveryRows([]);
    try {
      await startLightningRoutedSwap({
        amountSats: amount,
        firstRouter: resolvedHop1.address,
        secondRouter: resolvedHop2.address,
        minConfirmations: Number(minConfirms),
      });
      await loadProgress();
    } catch (e) {
      pushFailure(e, "Could not start routed Lightning swap.");
    } finally {
      setStarting(false);
    }
  }

  async function resetProgress() {
    try {
      await clearLightningSwapProgress();
      setProgress(null);
      setAmountInput("");
    } catch (e) {
      pushFailure(e, "Could not clear swap status.");
    }
  }

  const labelFor = useCallback(
    (addr: string | null) => {
      if (!addr) return "";
      return routers.find((r) => r.address === addr)?.label ?? routerName(addr);
    },
    [routers],
  );

  const circuitView = useMemo(
    () => (progress ? buildCircuitView(progress, labelFor) : null),
    [progress, labelFor],
  );

  const idx = progress ? phaseIndex(progress.phase) : -1;
  const stepState = (i: number): CheckState => {
    if (!progress) return "idle";
    if (progress.phase === "finished") return "passed";
    if (progress.phase === "failed") {
      const failedAt = progress.claimTxid ? 3 : progress.swapId ? 2 : progress.fundingOutpoint ? 1 : 0;
      return i < failedAt ? "passed" : i === failedAt ? "failed" : "idle";
    }
    if (i < idx) return "passed";
    if (i === idx) return "running";
    return "idle";
  };

  const pendingGroups = useMemo(() => {
    const map = new Map<string, PendingLightningSwap[]>();
    for (const record of pending) {
      const key = baseSwapId(record.swapId);
      const list = map.get(key);
      if (list) list.push(record);
      else map.set(key, [record]);
    }
    return [...map.entries()].map(([id, records]) => ({
      id,
      records: [...records].sort((a, b) => (a.direction === "swap-in" ? -1 : b.direction === "swap-in" ? 1 : 0)),
    }));
  }, [pending]);

  return (
    <div className="flex flex-col gap-4">
      {!supported && (
        <Notice tone="warning">
          Routed Lightning swaps are only available on regtest and signet for now, until claim recovery is fixed.
        </Notice>
      )}
      {progressError && (
        <Notice tone="warning" action={<Button size="sm" onClick={() => void loadProgress()}>Retry</Button>}>
          Could not refresh Lightning swap progress. Check the swap before retrying.
        </Notice>
      )}
      {offersError && !running && (
        <Notice tone="warning" action={<Button size="sm" onClick={() => void loadOffers()}>Retry</Button>}>
          Could not load Lightning offers.
        </Notice>
      )}
      {recoveryRows.length > 0 && (
        <Notice tone="warning" action={<Button size="sm" onClick={() => setRecoveryRows([])}>Dismiss</Button>}>
          <div className="flex flex-col gap-1">
            {recoveryRows.map((row) => <p key={row}>{formatRecoveryRow(row)}</p>)}
          </div>
        </Notice>
      )}
      {pendingError && !running && (
        <Notice tone="warning" action={<Button size="sm" variant="secondary" onClick={() => void loadSideData()}>Retry</Button>}>
          Could not check for unresolved Lightning swaps.
        </Notice>
      )}
      {pendingGroups.length > 0 && !running && !pendingError && (
        <Notice tone="warning" icon={<ShieldAlert size={15} strokeWidth={2} className="flex-none text-warning" />}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <strong className="text-foreground">
                {pendingGroups.length} unresolved Lightning {pendingGroups.length === 1 ? "swap" : "swaps"}
              </strong>
              <span>
                You do not need to do anything. Keep Portal open; it claims or refunds automatically as new blocks arrive.
              </span>
            </div>
            <Button size="sm" variant="secondary" loading={recovering} onClick={() => void runRecovery()}>
              Check recovery now
            </Button>
          </div>
          {pendingGroups.map((group) => (
            <div key={group.id} className="mt-3 flex flex-col gap-2.5 border-t border-line pt-3">
              {group.records.map((record) => (
                <div key={record.swapId} className="flex flex-col gap-0.5">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <strong className="text-foreground">
                      {record.direction === "swap-in" ? "Hop 1 · Your funds" : "Hop 2 · Payout"}
                    </strong>
                    {record.valueSat !== null && <SatsAmount sats={record.valueSat} className="font-semibold text-foreground" />}
                  </div>
                  <p className="text-[12px] text-muted">{pendingRecordSummary(record)}</p>
                </div>
              ))}
              <Disclosure label="Technical details">
                <div className="flex flex-col gap-1.5 text-[11px] text-muted">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-subtle">Swap ID</span>
                    <Identifier value={shortId(group.id)} />
                    <CopyButton text={group.id} title="Copy swap ID" />
                  </div>
                  {group.records.map((record) =>
                    record.fundingOutpoint ? (
                      <div key={record.swapId} className="flex flex-wrap items-center gap-2">
                        <span className="text-subtle">
                          {record.direction === "swap-in" ? "Hop 1 funding" : "Hop 2 funding"}
                        </span>
                        <Identifier value={shortId(record.fundingOutpoint)} />
                        <CopyButton text={record.fundingOutpoint} title="Copy funding outpoint" />
                      </div>
                    ) : null,
                  )}
                </div>
              </Disclosure>
            </div>
          ))}
        </Notice>
      )}

      {progress && circuitView ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
          <Card className="flex min-h-[540px] flex-col items-center justify-center border-line-strong p-6">
            <SwapCircuit view={circuitView} maxSize={640} />
          </Card>

          <Card className="flex flex-col gap-4 border-line-strong p-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-header text-[15px] font-bold text-foreground">
                {progress.phase === "finished"
                  ? "Swap complete"
                  : progress.phase === "failed"
                    ? "Swap failed"
                    : progress.phase === "settling"
                      ? "Waiting for the claim"
                      : "Routed Lightning Swap"}
              </h3>
              <StatusChip
                tone={
                  progress.phase === "finished"
                    ? "success"
                    : progress.phase === "failed"
                      ? "danger"
                      : "primary"
                }
              >
                {progress.phase === "finished"
                  ? "Done"
                  : progress.phase === "failed"
                    ? "Failed"
                    : progress.phase === "settling"
                      ? "Settling"
                      : "In progress"}
              </StatusChip>
            </div>

            <Checklist
              steps={STEPS.map((label, i) => ({
                label,
                state: stepState(i),
                badge:
                  i === 1 && progress.phase === "funding"
                    ? `Waiting for ${progress.minConfirmations} ${progress.minConfirmations === 1 ? "confirmation" : "confirmations"}`
                    : undefined,
              }))}
            />

            {progress.error && <Notice tone="danger">{progress.error}</Notice>}
            {progress.phase === "settling" && (
              <Notice>Claim broadcast. Waiting for 1 confirmation.</Notice>
            )}

            {(progress.fundingOutpoint || progress.claimTxid) && (
              <div className="flex flex-col gap-2.5 rounded-control border border-line bg-surface-raised px-3.5 py-3 text-[11.5px]">
                {progress.fundingOutpoint && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="shrink-0 text-subtle">Hop 1 funding</span>
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Identifier
                        value={`${progress.fundingOutpoint.slice(0, 8)}…${progress.fundingOutpoint.slice(-6)}`}
                        className="whitespace-nowrap text-muted"
                      />
                      <CopyButton text={progress.fundingOutpoint} title="Copy funding outpoint" />
                    </span>
                  </div>
                )}
                {progress.claimTxid && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="shrink-0 text-subtle">Claim tx</span>
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Identifier
                        value={`${progress.claimTxid.slice(0, 8)}…${progress.claimTxid.slice(-6)}`}
                        className="whitespace-nowrap text-success"
                      />
                      <CopyButton text={progress.claimTxid} title="Copy claim txid" />
                    </span>
                  </div>
                )}
              </div>
            )}

            {!running && (
              <div className="mt-auto flex gap-2 pt-2">
                <Button variant="secondary" className="flex-1" onClick={() => void resetProgress()}>
                  Back to Swap
                </Button>
                {progress.phase === "finished" && progress.swapId && (
                  <Button
                    className="flex-1"
                    onClick={() =>
                      navigate(`/swap/reports/lightning/${encodeURIComponent(progress.swapId!)}`)
                    }
                  >
                    View report
                  </Button>
                )}
              </div>
            )}
          </Card>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
          <Card className="flex flex-col gap-5 border-line-strong p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="flex h-[30px] w-[30px] items-center justify-center rounded-full border border-primary/40 bg-primary/[0.08] text-primary">
                  <Zap size={15} strokeWidth={2} />
                </span>
                <div>
                  <h2 className="font-header text-[15px] font-bold text-foreground">
                    Routed Lightning swap
                  </h2>
                  <p className="text-[11.5px] text-subtle">
                    Swap on-chain funds through two routers over Lightning and receive on-chain again. You do not need your own Lightning node.
                  </p>
                </div>
              </div>
              <Button size="sm" variant="secondary" loading={syncingOffers} onClick={() => void refreshOffers()}>
                <RefreshCw size={13} />
                Refresh
              </Button>
            </div>

            <div className="flex flex-col gap-2">
              <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_auto]">
                <TextField
                  label="Swap amount (router fees added on top)"
                  inputMode="decimal"
                  placeholder="0"
                  value={amountInput}
                  onChange={(e) => setAmountInput(e.target.value)}
                />
                <SegmentedToggle
                  groupId="ln-swap-unit"
                  value={unit}
                  onChange={changeUnit}
                  options={[
                    { value: "sats", label: "sats" },
                    { value: "btc", label: "BTC" },
                    {
                      value: "usd",
                      label: "USD",
                      disabled: btcPrice === null,
                      title:
                        btcPrice === null
                          ? "BTC price unavailable"
                          : btcPriceCached
                            ? "Using the last saved BTC price because the live update failed"
                            : undefined,
                    },
                  ]}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-1 text-[11px] text-subtle">
                <div className="flex items-center gap-4">
                  <span>{formatUnitAmount(amount, otherUnits[0], btcPrice) ?? "—"}</span>
                  <span>{formatUnitAmount(amount, otherUnits[1], btcPrice) ?? "—"}</span>
                </div>
                <span>Spendable: {formatNumber(spendable)} sats · router fees are added on top</span>
              </div>
            </div>

            <div className="flex flex-col gap-3 border-t border-dashed border-line pt-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-medium text-muted">Route (2 routers)</span>
                <span className="font-mono text-[10.5px] uppercase tracking-[0.14em] text-subtle">
                  Online: {swapInCount} hop 1 · {swapOutCount} hop 2
                </span>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <LiveRouterPicker
                  label="Hop 1 (On-chain → Lightning)"
                  direction="in"
                  amountSats={middleAmount}
                  options={offers}
                  confirmations={Number(minConfirms)}
                  selectedAddress={firstSelected}
                  resolved={resolvedHop1}
                  excludeAddress={secondSelected}
                  onSelect={setFirstSelected}
                />
                <LiveRouterPicker
                  label="Hop 2 (Lightning → On-chain)"
                  direction="out"
                  amountSats={amount}
                  options={offers}
                  confirmations={Number(minConfirms)}
                  selectedAddress={secondSelected}
                  resolved={resolvedHop2}
                  excludeAddress={firstSelected}
                  onSelect={setSecondSelected}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-dashed border-line pt-4">
              <div>
                <span className="text-[12.5px] font-medium text-muted">Hop 1 confirmations</span>
                <p className="text-[11px] text-subtle">
                  Hop 1 waits for the number of confirmations you choose. Hop 2 always waits for 6, and the final claim needs 1 more.
                </p>
              </div>
              <SegmentedToggle
                groupId="ln-swap-confirms"
                value={minConfirms}
                onChange={setMinConfirms}
                options={CONFIRM_OPTIONS.map((n) => ({ value: n, label: n }))}
              />
            </div>

            {problem && (
              <p className="rounded-control border border-warning/35 bg-warning/[0.08] px-3.5 py-2.5 text-[12px] text-warning">
                {problem}
              </p>
            )}

            <Button size="md" disabled={!bothReady || !!problem || recovering} loading={starting} onClick={() => void start()}>
              Start Lightning swap
            </Button>
          </Card>

          <div className="flex flex-col gap-4">
            <Card className="border-line-strong p-5">
              <span className="font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle">
                Swappable balance
              </span>
              <strong className="mt-2 block text-[26px] font-bold leading-none text-primary">
                <BalanceAmount sats={spendable} />
              </strong>
            </Card>

            <Card className="flex h-fit flex-col gap-3 border-line-strong p-5">
              <h3 className="font-header text-[14px] font-bold text-foreground">Swap summary</h3>
              <div className="flex flex-col gap-1.5 text-[12px]">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-subtle">Hop 1 fee</span>
                  <SatsAmount sats={hop1Fee} className="font-semibold text-foreground" />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-subtle">Hop 2 fee</span>
                  <SatsAmount sats={hop2Fee} className="font-semibold text-foreground" />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-subtle">Total sent</span>
                  <SatsAmount sats={bothReady ? totalCommitted : 0} className="font-semibold text-foreground" />
                </div>
              </div>
              <AmountTile label="You receive (before claim mining fee)">
                <SatsAmount sats={bothReady ? amount : 0} className="text-success" />
              </AmountTile>
            </Card>

            <Card className="flex flex-col gap-3 border-line-strong p-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-header text-[14px] font-bold text-foreground">Swap reports</h3>
                <Link
                  to="/swap/reports?mode=lightning"
                  className="font-mono text-[11px] text-primary hover:underline"
                >
                  See all &gt;
                </Link>
              </div>
              {reportsError ? (
                <p className="text-[12px] text-warning">Could not read Lightning reports.</p>
              ) : reports.length === 0 ? (
                <p className="text-[12px] text-subtle">No Lightning swaps yet.</p>
              ) : (
                <div className="flex flex-col divide-y divide-line">
                  {reports.slice(0, 3).map((rep) => (
                    <Link
                      key={rep.swapId}
                      to={`/swap/reports/lightning/${encodeURIComponent(rep.swapId)}`}
                      className="flex items-center justify-between gap-2 py-2.5 text-left transition-colors hover:text-primary"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <FileText size={13} className="flex-none text-subtle" />
                        <span className="truncate font-mono text-[11.5px] text-foreground">
                          {labelFor(rep.firstRouter)} → {labelFor(rep.secondRouter)}
                        </span>
                      </span>
                      <SatsAmount sats={rep.receivedSats} className="text-[12px] font-semibold text-success" />
                    </Link>
                  ))}
                </div>
              )}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
