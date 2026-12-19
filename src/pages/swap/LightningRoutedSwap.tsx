import { FileText, Zap } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Checklist, type CheckState } from "../../components/ui/Checklist";
import {
  AmountTile,
  BalanceAmount,
  Card,
  CopyButton,
  Identifier,
  SatsAmount,
  StatusChip,
} from "../../components/ui/display";
import { Button, PresetTile, SegmentedToggle, TextField } from "../../components/ui/inputs";
import {
  bestRouter,
  type LightningRouterTerms,
  LightningRouterPicker,
  type PreviewLightningSwapReport,
  PreviewNotice,
  routerFee,
  routerFits,
  SAMPLE_NETWORK_FEE,
  SAMPLE_ROUTERS,
  sampleTxid,
  usePreviewLightningHistory,
  usePreviewLightningReports,
} from "../../lib/lightning-preview";
import { formatNumber } from "../../lib/wallet-format";
import { useWalletCacheStore } from "../../store/wallet-cache";
import { SwapCircuit } from "./circuit/SwapCircuit";
import type { CircuitView } from "./circuit/useSwapCircuit";

const STEP_MS = 3000;
const HOP_PRESETS = [1, 2, 3] as const;
const CONFIRM_OPTIONS = ["1", "2", "3", "6"] as const;
const STEPS = [
  "Fund on-chain HTLC",
  "Funding confirms",
  "Routed over Lightning",
  "Claimed on-chain",
];
const CIRCUIT_TITLES = ["Funding", "Confirming", "Routing", "Complete"] as const;

function buildCircuitView({
  step,
  routers,
  amount,
  routerFees,
  onchainFees,
  receive,
  fundingTxid,
  claimTxid,
}: {
  step: number;
  routers: LightningRouterTerms[];
  amount: number;
  routerFees: number[];
  onchainFees: number;
  receive: number;
  fundingTxid: string;
  claimTxid: string;
}): CircuitView {
  const complete = step >= STEPS.length - 1;
  const act = step === 0 ? "fund" : step === 1 ? "route" : step === 2 ? "finalizing" : "settle";
  const count = routers.length;

  const hops = routers.map((r, i) => {
    const stage = complete
      ? ("settled" as const)
      : step === 0
        ? (i === 0 ? "handshaking" : "negotiated")
        : step === 1
          ? (i === 0 ? "confirming" : "negotiated")
          : (i < count - 1 ? "routed" : "confirming");
    const tone: CircuitView["hops"][number]["tone"] = complete
      ? "success"
      : step === 2
        ? (i === count - 1 ? "active" : "success")
        : i === 0
          ? "active"
          : "idle";
    return {
      index: i,
      address: r.name,
      label: r.name,
      stage: stage as CircuitView["hops"][number]["stage"],
      tone,
    };
  });

  let remaining = amount;
  const edges = Array.from({ length: count + 1 }, (_, i) => {
    if (i > 0) remaining = Math.max(0, remaining - (routerFees[i - 1] ?? 0));
    const isFirst = i === 0;
    const isLast = i === count;
    const stage = complete
      ? ("confirmed" as const)
      : isFirst
        ? (step === 0 ? "broadcast" : step === 1 ? "confirming" : "confirmed")
        : !isLast
          ? (step < 2 ? "pending" : "confirming")
          : "pending";
    const tone: CircuitView["edges"][number]["tone"] = complete
      ? "success"
      : stage === "confirmed"
        ? "success"
        : stage === "pending"
          ? "idle"
          : "active";
    return {
      index: i,
      stage: stage as CircuitView["edges"][number]["stage"],
      tone,
      amountSats: isLast ? receive : remaining,
      contractCount: 1,
      txids: isFirst && fundingTxid ? [fundingTxid] : isLast && complete && claimTxid ? [claimTxid] : [],
    };
  });

  const totalRouterFees = routerFees.reduce((a, b) => a + b, 0);
  return {
    routerCount: count,
    act,
    committed: true,
    complete,
    failed: false,
    hops,
    edges,
    focusIndex: complete ? null : step < 2 ? 0 : count - 1,
    liveEdgeIndex: complete ? null : step < 2 ? 0 : Math.min(1, count),
    activity: STEPS[Math.min(step, STEPS.length - 1)],
    title: CIRCUIT_TITLES[Math.min(step, CIRCUIT_TITLES.length - 1)],
    etaLabel: complete ? "Settled" : step === 0 ? "Broadcasting" : step === 1 ? "Confirming" : "Routing",
    hopsConfirmed: complete ? count : step >= 2 ? 1 : 0,
    sendAmountSats: amount,
    receiveAmountSats: receive,
    totalFeeSats: totalRouterFees + onchainFees,
    routerFeeSats: totalRouterFees,
    miningFeeSats: onchainFees,
    sweepTxid: complete ? claimTxid : undefined,
  };
}

export function LightningRoutedSwap() {
  const navigate = useNavigate();
  const spendable = useWalletCacheStore((s) => s.balances?.spendable ?? 0);
  const recordHistory = usePreviewLightningHistory((s) => s.record);
  const reports = usePreviewLightningReports((s) => s.reports);
  const recordReport = usePreviewLightningReports((s) => s.record);

  const [amountInput, setAmountInput] = useState("");
  const [hopCount, setHopCount] = useState<(typeof HOP_PRESETS)[number]>(2);
  const [selectedHops, setSelectedHops] = useState<(string | null)[]>([null, null, null]);
  const [minConfirms, setMinConfirms] = useState<(typeof CONFIRM_OPTIONS)[number]>("1");
  const [step, setStep] = useState<number | null>(null);
  const [swapId, setSwapId] = useState("");
  const [fundingTxid, setFundingTxid] = useState("");
  const [claimTxid, setClaimTxid] = useState("");

  const amount = Math.floor(Number(amountInput.replace(/[,_\s]/g, ""))) || 0;

  const hopDirections = useMemo<("pay" | "receive")[]>(
    () => Array.from({ length: hopCount }, (_, i) => (i === hopCount - 1 && hopCount > 1 ? "receive" : "pay")),
    [hopCount],
  );

  const resolvedHops = useMemo(() => {
    const used = new Set<string>();
    return Array.from({ length: hopCount }, (_, i) => {
      const dir = hopDirections[i];
      const chosenName = selectedHops[i];
      const picked = chosenName ? SAMPLE_ROUTERS.find((r) => r.name === chosenName) ?? null : null;
      let resolved: LightningRouterTerms | null = null;
      if (picked) {
        if (!used.has(picked.name) && (amount <= 0 || routerFits(picked, amount, dir))) {
          resolved = picked;
        }
      } else {
        const candidates = SAMPLE_ROUTERS.filter(
          (r) => !used.has(r.name) && routerFits(r, amount, dir),
        ).sort((a, b) => routerFee(a, amount) - routerFee(b, amount));
        resolved = candidates[0] ?? null;
      }
      if (resolved) used.add(resolved.name);
      return { picked, resolved, dir };
    });
  }, [hopCount, hopDirections, selectedHops, amount]);

  const routers = useMemo(
    () => resolvedHops.map((h) => h.resolved).filter((r): r is LightningRouterTerms => r !== null),
    [resolvedHops],
  );
  const allHopsValid = routers.length === hopCount && amount > 0;
  const hopFees = useMemo(
    () => (allHopsValid ? routers.map((r) => routerFee(r, amount)) : []),
    [allHopsValid, routers, amount],
  );
  const totalRouterFees = hopFees.reduce((a, b) => a + b, 0);
  const onchainFees = allHopsValid ? SAMPLE_NETWORK_FEE * 2 : 0;
  const totalFees = totalRouterFees + onchainFees;
  const receive = allHopsValid ? Math.max(0, amount - totalFees) : 0;

  const missingHopIndex = resolvedHops.findIndex((h) => !h.resolved);
  const problem =
    amount <= 0
      ? null
      : missingHopIndex >= 0
        ? `No available Lightning router fits Hop ${missingHopIndex + 1} for ${formatNumber(amount)} sats.`
        : amount > spendable
          ? `Not enough funds: swap needs ${formatNumber(amount)} sats and the wallet can spend ${formatNumber(spendable)}.`
          : null;

  useEffect(() => {
    if (step === null || step >= STEPS.length - 1) return;
    const id = setTimeout(() => {
      const next = step + 1;
      setStep(next);
      if (next === STEPS.length - 1 && routers.length === hopCount) {
        const now = Math.floor(Date.now() / 1000);
        const report: PreviewLightningSwapReport = {
          swapId,
          routers: routers.map((r) => r.name),
          routerFees: routers.map((r, i) => ({ name: r.name, feeSats: hopFees[i] ?? 0 })),
          sentSats: amount,
          receivedSats: receive,
          onchainFeeSats: onchainFees,
          fundingOutpoint: `${fundingTxid}:0`,
          claimTxid,
          minConfirmations: Number(minConfirms),
          durationSeconds: Math.round((STEPS.length - 1) * (STEP_MS / 1000)),
          completedAt: now,
        };
        recordReport(report);
        recordHistory({
          id: claimTxid,
          direction: "receive",
          amountSats: receive,
          feeSats: totalFees,
          description: "Routed Lightning swap",
          router: routers.map((r) => r.name).join(" → "),
          timestamp: now,
        });
      }
    }, STEP_MS);
    return () => clearTimeout(id);
  }, [
    step,
    routers,
    hopCount,
    hopFees,
    swapId,
    amount,
    receive,
    onchainFees,
    fundingTxid,
    claimTxid,
    minConfirms,
    totalFees,
    recordReport,
    recordHistory,
  ]);

  function start() {
    setSwapId(sampleTxid());
    setFundingTxid(sampleTxid());
    setClaimTxid(sampleTxid());
    setStep(0);
  }

  const stepState = (i: number): CheckState =>
    step === null || i > step ? "idle" : i < step || i === STEPS.length - 1 ? "passed" : "running";

  const circuitView = useMemo(() => {
    if (step === null || routers.length !== hopCount) return null;
    return buildCircuitView({
      step,
      routers,
      amount,
      routerFees: hopFees,
      onchainFees,
      receive,
      fundingTxid,
      claimTxid,
    });
  }, [step, routers, hopCount, amount, hopFees, onchainFees, receive, fundingTxid, claimTxid]);

  return (
    <div className="flex flex-col gap-4">
      <PreviewNotice />

      {step !== null && circuitView ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
          <Card className="flex min-h-[540px] flex-col items-center justify-center border-line-strong p-6">
            <SwapCircuit view={circuitView} maxSize={640} />
          </Card>

          <Card className="flex flex-col gap-4 border-line-strong p-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-header text-[15px] font-bold text-foreground">
                {step >= STEPS.length - 1 ? "Swap complete" : "Routed Lightning Swap"}
              </h3>
              <StatusChip tone={step >= STEPS.length - 1 ? "success" : "primary"}>
                {step >= STEPS.length - 1 ? "Done" : "In progress"}
              </StatusChip>
            </div>

            <Checklist
              steps={STEPS.map((label, i) => ({
                label,
                state: stepState(i),
                badge: i === 1 && step === 1 ? `Waiting for ${minConfirms} conf` : undefined,
              }))}
            />

            <div className="flex flex-col gap-2.5 rounded-control border border-line bg-surface-raised px-3.5 py-3 text-[11.5px]">
              <div className="flex items-center justify-between gap-2">
                <span className="shrink-0 text-subtle">Funding tx</span>
                <span className="flex min-w-0 items-center gap-1.5">
                  <Identifier
                    value={`${fundingTxid.slice(0, 8)}…${fundingTxid.slice(-6)}`}
                    className="whitespace-nowrap text-muted"
                  />
                  <CopyButton text={fundingTxid} title="Copy funding txid" />
                </span>
              </div>
              {step >= STEPS.length - 1 && (
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0 text-subtle">Claim tx</span>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Identifier
                      value={`${claimTxid.slice(0, 8)}…${claimTxid.slice(-6)}`}
                      className="whitespace-nowrap text-success"
                    />
                    <CopyButton text={claimTxid} title="Copy claim txid" />
                  </span>
                </div>
              )}
            </div>

            {step >= STEPS.length - 1 && (
              <div className="mt-auto flex gap-2 pt-2">
                <Button
                  variant="secondary"
                  className="flex-1"
                  onClick={() => {
                    setAmountInput("");
                    setStep(null);
                  }}
                >
                  Back to Swap
                </Button>
                <Button
                  className="flex-1"
                  onClick={() => navigate(`/swap/reports/lightning/${encodeURIComponent(swapId)}`)}
                >
                  View Report
                </Button>
              </div>
            )}
          </Card>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
          <Card className="flex flex-col gap-5 border-line-strong p-6">
            <div className="flex items-center gap-2.5">
              <span className="flex h-[30px] w-[30px] items-center justify-center rounded-full border border-primary/40 bg-primary/[0.08] text-primary">
                <Zap size={15} strokeWidth={2} />
              </span>
              <h2 className="font-header text-[15px] font-bold text-foreground">
                Amount To Swap
              </h2>
            </div>

            <TextField
              label="Amount (sats)"
              inputMode="numeric"
              placeholder="0"
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value.replace(/[^\d,_\s]/g, ""))}
              hint={`Spendable: ${formatNumber(spendable)} sats`}
            />

            <div className="flex flex-col gap-2.5 border-t border-dashed border-line pt-4">
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-medium text-muted">Routers</span>
                <span className="font-mono text-[10.5px] uppercase tracking-[0.14em] text-subtle">
                  {SAMPLE_ROUTERS.length} online
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                {HOP_PRESETS.map((n) => (
                  <PresetTile
                    key={n}
                    label="Routers"
                    value={String(n)}
                    selected={hopCount === n}
                    onClick={() => setHopCount(n)}
                  />
                ))}
              </div>
              <p className="text-[11px] text-subtle">
                More routers mean stronger privacy and higher fees.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {resolvedHops.map((h, i) => (
                <LightningRouterPicker
                  key={i}
                  label={
                    hopCount === 1
                      ? "Router"
                      : i === 0
                        ? "Hop 1 router (on-chain → LN)"
                        : i === hopCount - 1
                          ? `Hop ${i + 1} router (LN → on-chain)`
                          : `Hop ${i + 1} router (LN relay)`
                  }
                  direction={h.dir}
                  amountSats={amount}
                  selectedName={selectedHops[i]}
                  resolved={h.resolved ?? h.picked ?? bestRouter(0, h.dir)}
                  excludeName={resolvedHops.find((_, idx) => idx !== i && selectedHops[idx])?.picked?.name ?? null}
                  onSelect={(next) =>
                    setSelectedHops((prev) => prev.map((v, idx) => (idx === i ? next : v)))
                  }
                />
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-dashed border-line pt-4">
              <div>
                <span className="text-[12.5px] font-medium text-muted">HTLC confirmations</span>
                <p className="text-[11px] text-subtle">
                  Confirmations required on each on-chain HTLC funding output.
                </p>
              </div>
              <SegmentedToggle
                groupId="ln-swap-confirms"
                value={minConfirms}
                onChange={setMinConfirms}
                options={CONFIRM_OPTIONS.map((n) => ({ value: n, label: `${n} conf` }))}
              />
            </div>

            {problem && (
              <p className="rounded-control border border-warning/35 bg-warning/[0.08] px-3.5 py-2.5 text-[12px] text-warning">
                {problem}
              </p>
            )}

            <Button size="md" disabled={!allHopsValid || !!problem} onClick={start}>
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
              <h3 className="font-header text-[14px] font-bold text-foreground">Swap Summary</h3>
              <div className="flex flex-col gap-1.5 text-[12px]">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-subtle">Swap amount</span>
                  <SatsAmount sats={amount} className="font-semibold text-foreground" />
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-subtle">Routers</span>
                  <span className="font-mono text-foreground">{hopCount}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-subtle">Router fees</span>
                  <SatsAmount sats={totalRouterFees} className="font-semibold text-foreground" />
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-subtle">On-chain fees</span>
                  <span className="inline-flex items-baseline gap-1">
                    <span className="font-mono text-subtle">≈</span>
                    <SatsAmount sats={onchainFees} className="font-semibold text-foreground" />
                  </span>
                </div>
              </div>
              <AmountTile label="You receive at least">
                <SatsAmount sats={allHopsValid ? receive : 0} className="text-success" />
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
              {reports.length === 0 ? (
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
                          {rep.routers.join(" → ")}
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
