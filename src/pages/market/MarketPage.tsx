import { openExternal } from "../../platform";
import { LockKeyhole, ArrowDown, ArrowUp, ArrowUpDown, ExternalLink, Inbox, RefreshCw, Search, Zap } from "lucide-react";
import { motion } from "framer-motion";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getOffers, pollRouter, removeRouter, syncOfferbook } from "../../api/commands";
import { isAppError } from "../../api/types";
import type { OfferBookView, Router } from "../../api/types";
import { Card, IndeterminateBar, Modal, SatsAmount, StatStrip, Tooltip } from "../../components/ui/display";
import { Button } from "../../components/ui/inputs";
import { estimateRouterFee, routerName } from "../../lib/market-format";
import { explorerTxUrl, formatNumber } from "../../lib/wallet-format";
import { useToastStore } from "../../store/toast";

type RouterStatus = "good" | "bad" | "unresponsive";
// Suppressed records are not routers: they carry no offer or usable state, so they get their own
// tab rather than joining the router buckets.
type MarketTab = RouterStatus | "suppressed";
type RemoveTarget = { address: string; suppressed: boolean };
type SortKey = "baseFee" | "liquidityFee" | "timeRate" | "maxSwap" | "bond";
type SortDir = "asc" | "desc";

// The crate re-syncs the offerbook on its own every 10 minutes, so without re-reading it the
// page would show whatever was there at mount for as long as it stays open. Polled well under
// that interval rather than matching it: the two timers are unaligned, so an equal period would
// leave results sitting unseen for most of a cycle. get_offers is an in-memory snapshot with no
// network I/O, which is what makes the tighter cadence free.
const OFFERBOOK_REREAD_MS = 60 * 1000;

// Muted (desaturated) variants of the success/warning/danger tokens, one per router status.
const STATUS_TAB_CLASS: Record<MarketTab, { text: string; glow: string }> = {
  good: { text: "text-success", glow: "bg-success/15 shadow-[0_0_12px_color-mix(in_oklab,var(--color-success)_35%,transparent)]" },
  bad: { text: "text-danger", glow: "bg-danger/15 shadow-[0_0_12px_color-mix(in_oklab,var(--color-danger)_35%,transparent)]" },
  unresponsive: { text: "text-warning", glow: "bg-warning/15 shadow-[0_0_12px_color-mix(in_oklab,var(--color-warning)_35%,transparent)]" },
  suppressed: { text: "text-primary", glow: "bg-primary/15 shadow-[0_0_12px_color-mix(in_oklab,var(--color-primary)_35%,transparent)]" },
};

// Each clamp() has a vw term so text scales smoothly with the window instead of at breakpoints.
// The name runs 2px over the rest of the row, so it reads as the row's heading.
const ROUTER_TABLE_GRID =
  "grid-cols-[minmax(230px,1.5fr)_repeat(4,minmax(80px,0.8fr))_minmax(122px,0.9fr)_minmax(250px,max-content)]";
const ROUTER_HEADER_TEXT = "text-[clamp(10.5px,calc(0.5vw+2px),12.5px)]";
const ROUTER_ROW_TEXT = "text-[clamp(12px,calc(0.85vw+2px),14.5px)]";
const ROUTER_NAME_TEXT = "text-[clamp(14px,calc(0.85vw+4px),16.5px)]";
const ROUTER_ROW_HEIGHT = "min-h-[clamp(46px,4vw,58px)]";

function SortHeader({
  label,
  sortKey,
  active,
  dir,
  onSort,
  className = "",
}: {
  label: React.ReactNode;
  sortKey: SortKey;
  active: SortKey | null;
  dir: SortDir;
  onSort: (key: SortKey) => void;
  className?: string;
}) {
  const isActive = active === sortKey;
  return (
    <button
      type="button"
      onClick={() => onSort(sortKey)}
      className={`group relative flex items-center justify-end gap-1 transition-colors ${isActive ? "text-primary" : "hover:text-foreground"} ${className}`}
    >
      {label}
      {isActive ? (
        dir === "asc" ? <ArrowUp size={11} strokeWidth={2.5} /> : <ArrowDown size={11} strokeWidth={2.5} />
      ) : (
        <ArrowUpDown size={11} strokeWidth={2} className="opacity-40" />
      )}
    </button>
  );
}

function TooltipButton({
  onClick,
  disabled,
  danger,
  tooltip,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  tooltip: string;
  children: React.ReactNode;
}) {
  return (
    <Tooltip content={tooltip} align="right">
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        className={`min-h-8 whitespace-nowrap rounded-full border px-3 text-[13.5px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-55 ${
          danger
            ? "border-line text-muted hover:border-danger/52 hover:bg-danger/10 hover:text-danger"
            : "border-line text-muted hover:border-line-strong hover:bg-[var(--color-hover)] hover:text-foreground"
        }`}
      >
        {children}
      </button>
    </Tooltip>
  );
}

function FidelityBondModal({ router, onClose }: { router: Router; onClose: () => void }) {
  const bond = router.offer!;
  return (
    <Modal title="Fidelity Bond Details" onClose={onClose} footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3">
        <div className="min-w-0 rounded-xl border border-line p-3.5">
          <span className="mb-2 block text-[11px] text-subtle">Tor address</span>
          <strong className="block truncate font-mono text-[13px] text-foreground" title={router.address}>
            {routerName(router.address)}
          </strong>
        </div>
        <div className="rounded-xl border border-line p-3.5">
          <span className="mb-2 block text-[11px] text-subtle">Bond Amount</span>
          <strong className="font-mono text-[13px] text-foreground">
            <SatsAmount sats={bond.bondAmountSats} />
          </strong>
        </div>
        <div className="rounded-xl border border-line p-3.5">
          <span className="mb-2 block text-[11px] text-subtle">Bond Status</span>
          <strong className={`font-mono text-[13px] ${bond.bondIsSpent ? "text-danger" : "text-success"}`}>
            {bond.bondIsSpent ? "Spent" : "Active"}
          </strong>
        </div>
        <div className="rounded-xl border border-line p-3.5">
          <span className="mb-2 block text-[11px] text-subtle">Unlocks At</span>
          <strong className="font-mono text-[13px] text-foreground">Block {formatNumber(bond.bondLocktimeHeight)}</strong>
        </div>
        <div className="col-span-2 rounded-xl border border-line p-3.5">
          <span className="mb-2 block text-[11px] text-subtle">Bond Txid</span>
          <button
            type="button"
            onClick={() => {
              const url = explorerTxUrl(bond.bondTxid);
              if (url) void openExternal(url);
            }}
            className="break-all text-left font-mono text-[13px] text-primary hover:text-primary-hover"
          >
            {bond.bondTxid}:{bond.bondVout}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function LightningTermsModal({ router, onClose }: { router: Router; onClose: () => void }) {
  const terms = router.offer!.lightning!;
  const direction = (offered: boolean, max: number) =>
    offered ? (
      <>
        Up to <SatsAmount sats={max} />
      </>
    ) : (
      <span className="text-subtle">Not offered</span>
    );
  return (
    <Modal title="Lightning terms" onClose={onClose} footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3">
        <div className="col-span-2 min-w-0 rounded-xl border border-line p-3.5">
          <span className="mb-2 block text-[11px] text-subtle">Tor address</span>
          <strong className="block truncate font-mono text-[13px] text-foreground" title={router.address}>
            {routerName(router.address)}
          </strong>
        </div>
        <div className="rounded-xl border border-line p-3.5">
          <span className="mb-2 block text-[11px] text-subtle">On-chain → Lightning</span>
          <strong className="font-mono text-[13px] text-foreground">{direction(terms.swapIn, terms.maxSwapIn)}</strong>
        </div>
        <div className="rounded-xl border border-line p-3.5">
          <span className="mb-2 block text-[11px] text-subtle">Lightning → On-chain</span>
          <strong className="font-mono text-[13px] text-foreground">{direction(terms.swapOut, terms.maxSwapOut)}</strong>
        </div>
        <div className="rounded-xl border border-line p-3.5">
          <span className="mb-2 block text-[11px] text-subtle">Lightning swap fee</span>
          <strong className="font-mono text-[13px] text-foreground">
            <SatsAmount sats={terms.baseFee} /> + {formatNumber(terms.amountRelativeFeePct, 6)}%
          </strong>
        </div>
        <div className="rounded-xl border border-line p-3.5">
          <span className="mb-2 block text-[11px] text-subtle">Minimum</span>
          <strong className="font-mono text-[13px] text-foreground">
            <SatsAmount sats={terms.minSize} />
          </strong>
        </div>
      </div>
      <p className="mt-3 text-[12px] leading-[1.5] text-subtle">
        Limits depend on the router&apos;s channels and may change. Use Poll to get the latest.
      </p>
    </Modal>
  );
}

function FeeCalculatorModal({ router, onClose }: { router: Router; onClose: () => void }) {
  const offer = router.offer!;
  // Held as typed: a number state turns a cleared box into a "0" that the next keystroke
  // appends to.
  const [amountText, setAmountText] = useState(
    String(offer.minSize > 0 ? offer.minSize : Math.min(10_000_000, offer.maxSize || 10_000_000)),
  );
  const [positionText, setPositionText] = useState("1");
  const [totalRoutersText, setTotalRoutersText] = useState("2");
  const amount = Math.max(0, Math.round(Number(amountText) || 0));
  const position = Number(positionText || NaN);
  const totalRouters = Number(totalRoutersText || NaN);

  const invalid = !Number.isInteger(position) || !Number.isInteger(totalRouters) || position < 1 || totalRouters < 1 || position > totalRouters;
  const estimate = invalid
    ? null
    : estimateRouterFee({
        baseFee: offer.baseFee,
        amountRelativeFeePct: offer.amountRelativeFeePct,
        timeRelativeFeePct: offer.timeRelativeFeePct,
        amountSats: amount,
        routerPosition: position,
        totalRouters,
      });
  // The crate rounds each router's whole fee up to a sat, never its parts.
  const chargedFee = estimate ? Math.ceil(estimate.totalFee) : 0;
  const totalPercent = estimate && amount > 0 ? (chargedFee / amount) * 100 : 0;

  return (
    <Modal
      title="Estimate swap cost"
      onClose={onClose}
      footer={<Button variant="secondary" onClick={onClose}>Close</Button>}
    >
      <p className="font-mono text-[11px] leading-[1.45] text-muted">
        {routerName(router.address)}
      </p>

      <label className="flex flex-col gap-2">
        <span className="font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle">Swap Amount</span>
        <input
          type="number"
          min={0}
          value={amountText}
          onChange={(e) => setAmountText(e.target.value)}
          className="h-[46px] rounded-card border border-line-strong bg-surface-raised px-3 font-mono text-[13.5px] font-medium text-foreground outline-none focus:border-primary/65 focus:shadow-ring"
        />
      </label>
      <div className="mt-1.5 flex items-center justify-between font-mono text-[11px] text-subtle">
        <span>Router range</span>
        <strong className="font-extrabold text-muted">
          <SatsAmount sats={offer.minSize} /> – <SatsAmount sats={offer.maxSize} />
        </strong>
      </div>

      <label className="mt-4 flex flex-col gap-2">
        <span className="font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle">Router Position in Circuit (n)</span>
        <input
          type="number"
          min={1}
          value={positionText}
          onChange={(e) => setPositionText(e.target.value)}
          className="h-[46px] rounded-card border border-line-strong bg-surface-raised px-3 font-mono text-[13.5px] font-medium text-foreground outline-none focus:border-primary/65 focus:shadow-ring"
        />
      </label>
      <label className="mt-4 flex flex-col gap-2">
        <span className="font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle">Total Routers in Swap (m)</span>
        <input
          type="number"
          min={1}
          value={totalRoutersText}
          onChange={(e) => setTotalRoutersText(e.target.value)}
          className="h-[46px] rounded-card border border-line-strong bg-surface-raised px-3 font-mono text-[13.5px] font-medium text-foreground outline-none focus:border-primary/65 focus:shadow-ring"
        />
      </label>
      <div className="mt-1.5 flex items-center justify-between font-mono text-[11px] text-subtle">
        <span>Refund locktime = 20 x (m - n + 1)</span>
        <strong className="font-extrabold text-muted">{estimate ? `${estimate.refundLocktime} blocks` : "Enter position"}</strong>
      </div>
      {invalid && (
        <p className="mt-1.5 text-[11px] text-danger">Enter positive router counts where n is not greater than m.</p>
      )}

      <div className="mt-4 rounded-card border border-primary/28 bg-primary/[0.08] p-3.5 font-mono text-[12px] font-bold leading-relaxed text-foreground">
        <span className="mb-1 block text-primary">Formula</span>
        <strong>Total Fee</strong> = Base Fee + (Swap Amount x Liquidity Fee) + (Refund Locktime x Swap Amount x Time Rate)
      </div>

      <div className="mt-4 rounded-xl border border-line-strong bg-surface-raised p-3.5">
        <div className="grid grid-cols-[1fr_auto] gap-x-3.5 gap-y-1 border-b border-dashed border-white/10 py-2">
          <span className="font-mono text-[10px] text-subtle">Base Fee</span>
          <strong className="font-mono text-[14px] font-extrabold text-foreground">
            <SatsAmount sats={estimate?.baseFee ?? 0} />
          </strong>
        </div>
        <div className="grid grid-cols-[1fr_auto] gap-x-3.5 gap-y-1 border-b border-dashed border-white/10 py-2">
          <span className="font-mono text-[10px] text-subtle">Liquidity Fee</span>
          <strong className="font-mono text-[14px] font-extrabold text-foreground">
            <SatsAmount sats={estimate?.liquidityFee ?? 0} decimals={2} />
          </strong>
        </div>
        <div className="grid grid-cols-[1fr_auto] gap-x-3.5 gap-y-1 border-b border-dashed border-white/10 py-2">
          <span className="font-mono text-[10px] text-subtle">Time Fee</span>
          <strong className="font-mono text-[14px] font-extrabold text-foreground">
            <SatsAmount sats={estimate?.timeFee ?? 0} decimals={2} />
          </strong>
        </div>
        <div className="grid grid-cols-[1fr_auto] gap-x-3.5 gap-y-1 pt-3">
          <span className="font-mono text-[10px] text-subtle">Total Fee</span>
          <strong className="font-mono text-[19px] font-extrabold text-primary">
            <SatsAmount sats={chargedFee} />
          </strong>
          <small className="col-span-2 font-mono text-[10px] text-subtle">
            {estimate ? `${totalPercent.toFixed(4)} % of swap amount` : "Enter position to calculate total fee"}
          </small>
        </div>
      </div>

      <p className="mt-3.5 font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle">
        Estimates exclude on-chain miner fees.
      </p>
    </Modal>
  );
}

function ConfirmRemoveModal({
  address,
  suppressed,
  onConfirm,
  onCancel,
  removing,
}: {
  address: string;
  suppressed: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  removing: boolean;
}) {
  if (suppressed) {
    return (
      <Modal
        title="Clear suppression record?"
        onClose={onCancel}
        footer={
          <>
            <Button variant="secondary" onClick={onCancel} disabled={removing}>Cancel</Button>
            <Button onClick={onConfirm} loading={removing}>Remove</Button>
          </>
        }
      >
        <p className="text-[13px] text-muted">
          Remove the suppression record for <span className="font-mono text-foreground">{routerName(address)}</span>.
          This clears the local record only. The router must still be rediscovered and return a valid offer
          before it becomes available for swaps.
        </p>
      </Modal>
    );
  }
  return (
    <Modal
      title="Remove router?"
      onClose={onCancel}
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} disabled={removing}>Cancel</Button>
          <Button onClick={onConfirm} loading={removing}>Remove</Button>
        </>
      }
    >
      <p className="text-[13px] text-muted">
        Remove <span className="font-mono text-foreground">{routerName(address)}</span> from the offerbook? It will
        no longer appear in market results until rediscovered.
      </p>
    </Modal>
  );
}

export function MarketPage() {
  const [good, setGood] = useState<Router[]>([]);
  const [bad, setBad] = useState<Router[]>([]);
  const [unresponsive, setUnresponsive] = useState<Router[]>([]);
  const [suppressed, setSuppressed] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [tab, setTab] = useState<MarketTab>("good");
  const [pollingAddresses, setPollingAddresses] = useState<ReadonlySet<string>>(new Set());
  const [removeTarget, setRemoveTarget] = useState<RemoveTarget | null>(null);
  const [removing, setRemoving] = useState(false);
  const [feeCalcRouter, setFeeCalcRouter] = useState<Router | null>(null);
  const [bondRouter, setBondRouter] = useState<Router | null>(null);
  const [lightningRouter, setLightningRouter] = useState<Router | null>(null);
  const [footerTick, setFooterTick] = useState(0);
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const pollIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pushToast = useToastStore((s) => s.push);
  const pushFailure = useToastStore((s) => s.pushFailure);

  const applyOfferBook = useCallback((view: OfferBookView) => {
    setGood(view.good);
    setBad(view.bad);
    setUnresponsive(view.unresponsive);
    setSuppressed(view.suppressedMakers);
  }, []);

  const load = useCallback(async () => {
    const view = await getOffers();
    applyOfferBook(view);
    return view;
  }, [applyOfferBook]);

  useEffect(() => {
    void (async () => {
      try {
        const view = await load();
        // A sync can already be running here — e.g. the one kicked off at app startup right
        // after init_taker — with no button click of ours to hang a loading state off of.
        // Reflect it anyway by polling until it clears, same cadence as our own refresh().
        if (view.syncing) {
          setRefreshing(true);
          pollIntervalRef.current = setInterval(() => {
            void load()
              .then((v) => {
                if (!v.syncing && pollIntervalRef.current) {
                  clearInterval(pollIntervalRef.current);
                  pollIntervalRef.current = null;
                  setRefreshing(false);
                  setFooterTick((t) => t + 1);
                }
              })
              .catch(() => {});
          }, 2000);
        }
      } catch (e) {
        // `get_offers` needs the taker, and a running swap holds it for hours. Arriving here
        // mid-swap is expected and there is nothing to act on, so it stays quiet — the same
        // rule the Swap page follows. A user-initiated Refresh below still reports it.
        if (!isAppError(e) || e.code !== "SWAP_IN_PROGRESS") {
          pushFailure(e, "Failed to load routers.");
        }
      } finally {
        setLoading(false);
      }
    })();
  }, [load, pushFailure]);

  // Separate from pollIntervalRef, which tracks a sync to completion and then stops. This one
  // runs for as long as the page is open. Failures are swallowed: get_offers takes the wallet
  // lock without blocking, so it simply fails for the duration of a running swap.
  useEffect(() => {
    const id = setInterval(() => void load().catch(() => {}), OFFERBOOK_REREAD_MS);
    return () => clearInterval(id);
  }, [load]);

  const refresh = useCallback(async () => {
    if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
    setRefreshing(true);
    pollIntervalRef.current = setInterval(() => {
      void load().catch(() => {});
    }, 2000);
    try {
      // Sync only. Polling every router after it queued them all on the crate's one sync thread,
      // which takes polls one at a time, so a Poll clicked next waited behind the whole list.
      await syncOfferbook();
      await load();
      setFooterTick((t) => t + 1);
    } catch (e) {
      pushFailure(e, "Sync failed.");
    } finally {
      if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
      setRefreshing(false);
    }
  }, [load, pushFailure]);

  useEffect(() => () => {
    if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
  }, []);

  const stats = useMemo(() => {
    const totalLiquidity = good.reduce((sum, m) => sum + (m.offer?.maxSize ?? 0), 0);
    const totalFidelity = good.reduce((sum, m) => sum + (m.offer?.bondAmountSats ?? 0), 0);
    return { totalLiquidity, totalFidelity };
  }, [good]);

  const buckets: Record<RouterStatus, Router[]> = { good, bad, unresponsive };
  const displayed = tab === "suppressed" ? [] : buckets[tab];
  const countLabel =
    tab === "suppressed" ? `${suppressed.length} suppressed routers` : `${displayed.length} ${tab} offers`;

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
  }

  const rows = useMemo(() => {
    if (!sortKey) return displayed;

    const valueOf = ({ offer }: Router): number => {
      switch (sortKey) {
        case "baseFee":
          return offer?.baseFee ?? 0;
        case "liquidityFee":
          return offer?.amountRelativeFeePct ?? 0;
        case "timeRate":
          return offer?.timeRelativeFeePct ?? 0;
        case "maxSwap":
          return offer?.maxSize ?? 0;
        case "bond":
          return offer?.bondAmountSats ?? 0;
      }
    };

    const sorted = [...displayed].sort((a, b) => valueOf(a) - valueOf(b));
    if (sortDir === "desc") sorted.reverse();
    return sorted;
  }, [displayed, sortKey, sortDir]);

  async function poll(address: string) {
    if (pollingAddresses.has(address)) return;
    setPollingAddresses((current) => new Set(current).add(address));
    try {
      const fresh = await pollRouter(address);
      setGood((g) => g.filter((m) => m.address !== address));
      setBad((b) => b.filter((m) => m.address !== address));
      setUnresponsive((u) => u.filter((m) => m.address !== address));
      if (fresh.state === "good") setGood((g) => [...g, fresh]);
      else if (fresh.state === "bad") setBad((b) => [...b, fresh]);
      else setUnresponsive((u) => [...u, fresh]);

      if (fresh.state === "good") {
        pushToast("success", "Router responded with a fresh offer. Offerbook updated.");
      } else {
        pushToast("error", "Router did not respond with a usable fresh offer.");
      }
    } catch (e) {
      pushFailure(e, "Poll failed.");
    } finally {
      setPollingAddresses((current) => {
        const next = new Set(current);
        next.delete(address);
        return next;
      });
    }
  }

  async function confirmRemove() {
    if (!removeTarget) return;
    setRemoving(true);
    try {
      // Both kinds go through the same removal; the backend clears a visible entry and a
      // suppression record alike, and the reload below reflects whichever it was.
      await removeRouter(removeTarget.address);
      await load();
      setRemoveTarget(null);
    } catch (e) {
      pushFailure(e, "Remove failed.");
    } finally {
      setRemoving(false);
    }
  }

  return (
    <div className="h-full overflow-y-auto p-8">
      <header className="flex shrink-0 items-start justify-between gap-4">
        <div>
          <h1 className="font-header text-[26px] font-bold leading-none text-foreground">Market</h1>
          <p className="mt-1.5 max-w-lg text-[13px] text-muted">
            Router offers as last fetched. Refresh re-asks routers whose offer is over 30 minutes old; Poll asks one now.
          </p>
        </div>
        <Button
          onClick={() => void refresh()}
          disabled={refreshing}
        >
          <RefreshCw size={15} strokeWidth={2} className={refreshing ? "animate-spin" : ""} />
          {refreshing ? "Refreshing..." : "Refresh"}
        </Button>
      </header>

      {(loading || refreshing) && (
        <div className="mt-5 shrink-0 rounded-card border border-primary/35 bg-primary/10 px-4.5 py-3.5">
          <div className="mb-3 flex items-center justify-between font-mono text-[11px] uppercase tracking-widest text-primary-hover">
            <span className="flex items-center gap-2">
              <RefreshCw size={16} strokeWidth={2} className="animate-spin" />
              Syncing market data...
            </span>
            <span className="text-subtle">Please wait</span>
          </div>
          <div className="mb-3"><IndeterminateBar /></div>
          <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-widest text-primary-hover">
            <Search size={14} strokeWidth={2} />
            Discovering routers over Tor network...
          </div>
        </div>
      )}

      <StatStrip
        className="mt-5 shrink-0"
        items={[
          {
            label: "Fidelity locked",
            value: <SatsAmount sats={stats.totalFidelity} />,
            detail: `across ${good.length} active routers`,
          },
          {
            label: "Total liquidity",
            value: <SatsAmount sats={stats.totalLiquidity} />,
            detail: "spendable router depth",
            tone: "primary",
          },
          {
            label: "Active routers",
            value: String(good.length),
            detail: `${bad.length} bad · ${unresponsive.length} unresponsive`,
            tone: good.length > 0 ? "success" : "foreground",
          },
        ]}
      />

      <Card className="mt-3 flex min-h-[min(52vh,470px)] max-h-[min(68vh,680px)] flex-col border-line-strong">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3.5 border-b border-line px-4.5 py-4">
          <div className="inline-flex flex-wrap items-center gap-1 rounded-full p-1">
            {(
              [
                ["good", "Good Routers", good.length],
                ["bad", "Bad Routers", bad.length],
                ["unresponsive", "Unresponsive", unresponsive.length],
                ["suppressed", "Suppressed", suppressed.length],
              ] as [MarketTab, string, number][]
            ).map(([value, label, count]) => (
              <button
                key={value}
                type="button"
                onClick={() => setTab(value)}
                className={`relative min-h-[30px] whitespace-nowrap rounded-full px-2.5 text-[11.5px] font-medium sm:px-3.5 transition-colors ${
                  tab === value ? STATUS_TAB_CLASS[value].text : "text-muted hover:text-foreground"
                }`}
              >
                {tab === value && (
                  <motion.span
                    layoutId="tabglow-market-status"
                    transition={{ type: "spring", stiffness: 420, damping: 34, mass: 0.6 }}
                    className={`absolute inset-0 -z-10 rounded-full ${STATUS_TAB_CLASS[value].glow}`}
                  />
                )}
                {label}{" "}
                <span className={`ml-1 font-mono text-[10px] ${tab === value ? STATUS_TAB_CLASS[value].text : "text-subtle"}`}>
                  {count}
                </span>
              </button>
            ))}
          </div>
          <div className="flex items-center gap-3">
            <span className="font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle">{countLabel}</span>
          </div>
        </div>

        {/* Scrolls sideways once the columns' minimums outgrow a narrow window, rather than
            clipping the Actions column; the inner box keeps header and rows one width. */}
        <div className="min-h-0 flex-1 overflow-auto">
          <div className="min-w-fit">
            {tab !== "suppressed" && (
              <div
                className={`sticky top-0 z-1 grid ${ROUTER_TABLE_GRID} gap-3 bg-surface-raised px-7.5 pb-2.5 pt-3.5 font-mono ${ROUTER_HEADER_TEXT} uppercase tracking-widest text-subtle`}
              >
                <div>Router</div>
                <SortHeader label="Base Fee" sortKey="baseFee" active={sortKey} dir={sortDir} onSort={toggleSort} />
                <SortHeader label="Fee %" sortKey="liquidityFee" active={sortKey} dir={sortDir} onSort={toggleSort} />
                <SortHeader label="Time Rate" sortKey="timeRate" active={sortKey} dir={sortDir} onSort={toggleSort} />
                <SortHeader label="Max Swap" sortKey="maxSwap" active={sortKey} dir={sortDir} onSort={toggleSort} />
                <SortHeader label="Fidelity Bond" sortKey="bond" active={sortKey} dir={sortDir} onSort={toggleSort} />
                <div className="text-right">Actions</div>
              </div>
            )}

            <div className="flex flex-col divide-y divide-line px-4.5 pb-3 font-numeric tabular-nums">
              {loading ? (
                <div className="grid min-h-[220px] place-items-center gap-2.5 text-center text-[13px] text-subtle">
                  <RefreshCw size={42} strokeWidth={1.6} className="animate-spin text-primary" />
                  <strong className="text-[15px] text-foreground">Syncing market data...</strong>
                  <span>Fetching routers over Tor network</span>
                </div>
              ) : tab === "suppressed" ? (
                suppressed.length === 0 ? (
                  <div className="grid min-h-[220px] place-items-center gap-2.5 text-center text-[13px] text-subtle">
                    <Inbox size={42} strokeWidth={1.6} className="text-primary" />
                    <strong className="text-[15px] text-foreground">No suppressed routers</strong>
                    <span className="max-w-md">Routers retired as stale are held here, so an unchanged announcement cannot recreate them.</span>
                  </div>
                ) : (
                  <>
                    <p className="pt-3 pb-1 text-[12.5px] text-subtle">
                      These records hold stale routers back from the market. Clearing one does not make that router
                      available: it must be rediscovered and return a valid offer before it can be used for swaps.
                    </p>
                    {suppressed.map((address) => (
                      <div
                        key={address}
                        className={`flex ${ROUTER_ROW_HEIGHT} items-center justify-between gap-3 px-3 py-2.5 font-mono ${ROUTER_ROW_TEXT} transition-colors hover:bg-[var(--color-hover)]`}
                      >
                        <div className="flex min-w-0 flex-col leading-[1.35]">
                          <span className="truncate font-semibold text-foreground">{routerName(address)}</span>
                          <span className="truncate text-[0.82em] text-subtle" title={address}>{address}</span>
                        </div>
                        <TooltipButton
                          tooltip="Clear this suppression record. The router still has to be rediscovered and return a valid offer before it can be used for swaps."
                          onClick={() => setRemoveTarget({ address, suppressed: true })}
                          disabled={removing}
                          danger
                        >
                          Remove
                        </TooltipButton>
                      </div>
                    ))}
                  </>
                )
              ) : good.length + bad.length + unresponsive.length === 0 ? (
                <div className="grid min-h-[220px] place-items-center gap-2.5 text-center text-[13px] text-subtle">
                  <Inbox size={42} strokeWidth={1.6} className="text-primary" />
                  <strong className="text-[15px] text-foreground">No routers found</strong>
                  <Button size="sm" onClick={() => void refresh()}>
                    <RefreshCw size={14} strokeWidth={2} /> Refresh
                  </Button>
                </div>
              ) : displayed.length === 0 ? (
                <div className="grid min-h-[220px] place-items-center gap-2.5 text-center text-[13px] text-subtle">
                  <Inbox size={42} strokeWidth={1.6} className="text-primary" />
                  <strong className="text-[15px] text-foreground">No {tab} routers found</strong>
                </div>
              ) : (
                rows.map((router) => {
                  const offer = router.offer;
                  const isPolling = pollingAddresses.has(router.address);
                  return (
                    <div
                      key={router.address}
                      className={`grid ${ROUTER_ROW_HEIGHT} ${ROUTER_TABLE_GRID} items-center gap-3 px-3 py-2.5 font-mono ${ROUTER_ROW_TEXT} transition-colors hover:bg-[var(--color-hover)]`}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        {offer?.name ? (
                          <div className="flex min-w-0 flex-col leading-[1.35]">
                            <span className={`truncate font-semibold text-foreground ${ROUTER_NAME_TEXT}`}>{offer.name}</span>
                            <span className="truncate text-[0.82em] text-subtle">{routerName(router.address)}</span>
                          </div>
                        ) : (
                          <div className="min-w-0 truncate leading-[1.45] text-muted">
                            {routerName(router.address)}
                          </div>
                        )}
                        {router.features.includes("bip324-v1") && (
                          <span
                            className="shrink-0 text-success"
                            title="This router advertises BIP324 encryption. Actual transport is negotiated per connection."
                            aria-label="Advertises BIP324 encryption"
                          >
                            <LockKeyhole size={14} />
                          </span>
                        )}
                        {offer?.lightning && (
                          <button
                            type="button"
                            title="View Lightning terms"
                            onClick={() => setLightningRouter(router)}
                            className="flex shrink-0 items-center gap-1 rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-[10.5px] font-semibold uppercase tracking-widest text-warning hover:bg-warning/20"
                          >
                            <Zap size={11} strokeWidth={2.2} /> LN
                          </button>
                        )}
                      </div>
                      <div className="text-right font-semibold text-primary">
                        {formatNumber(offer?.baseFee ?? 0)}
                      </div>
                      <div className="text-right font-semibold text-foreground">
                        {formatNumber(offer?.amountRelativeFeePct ?? 0, 6)}
                      </div>
                      <div className="text-right font-semibold text-foreground">
                        {formatNumber(offer?.timeRelativeFeePct ?? 0, 6)}
                      </div>
                      <div className="text-right font-semibold text-subtle">
                        {formatNumber(offer?.maxSize ?? 0)}
                      </div>
                      <div className="flex items-center justify-end gap-2 font-semibold text-foreground">
                        <span>{offer && offer.bondAmountSats > 0 ? formatNumber(offer.bondAmountSats) : "N/A"}</span>
                        {offer && offer.bondAmountSats > 0 && (
                          <button
                            type="button"
                            title="View fidelity bond"
                            onClick={() => setBondRouter(router)}
                            className="grid h-[18px] w-[18px] place-items-center rounded text-subtle hover:bg-primary/10 hover:text-primary"
                          >
                            <ExternalLink size={12} strokeWidth={2} />
                          </button>
                        )}
                      </div>
                      <div className="flex justify-end gap-2">
                        <TooltipButton
                          tooltip="Calculate the estimated router fee for this router using your amount and hop position."
                          onClick={() => setFeeCalcRouter(router)}
                          disabled={!offer}
                        >
                          Calculate
                        </TooltipButton>
                        <TooltipButton
                          tooltip={
                            refreshing
                              ? "The market is syncing. Poll once it finishes."
                              : "Ask this router for a fresh offer now and update its availability, fees and Lightning limits."
                          }
                          onClick={() => void poll(router.address)}
                          disabled={isPolling || refreshing}
                        >
                          {isPolling ? "Polling..." : "Poll"}
                        </TooltipButton>
                        <TooltipButton
                          tooltip="Remove this router from your local offerbook so it no longer appears in market results."
                          onClick={() => setRemoveTarget({ address: router.address, suppressed: false })}
                          danger
                        >
                          Remove
                        </TooltipButton>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        <div className="flex min-h-[54px] shrink-0 items-center justify-end border-t border-line px-4.5 py-3 font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle">
          Showing {countLabel} · {new Date().toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
          <span className="hidden">{footerTick}</span>
        </div>
      </Card>

      {feeCalcRouter && <FeeCalculatorModal router={feeCalcRouter} onClose={() => setFeeCalcRouter(null)} />}
      {bondRouter && <FidelityBondModal router={bondRouter} onClose={() => setBondRouter(null)} />}
      {lightningRouter && <LightningTermsModal router={lightningRouter} onClose={() => setLightningRouter(null)} />}
      {removeTarget && (
        <ConfirmRemoveModal
          address={removeTarget.address}
          suppressed={removeTarget.suppressed}
          removing={removing}
          onConfirm={() => void confirmRemove()}
          onCancel={() => setRemoveTarget(null)}
        />
      )}

    </div>
  );
}
