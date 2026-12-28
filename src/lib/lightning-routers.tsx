import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { getOffers } from "../api/commands";
import type { LightningTerms, Router } from "../api/types";
import { routerName } from "./market-format";
import { formatNumber } from "./wallet-format";

export async function lightningRouters(): Promise<LnRouterOption[]> {
  const book = await getOffers();
  return book.good
    .filter((r: Router): r is Router & { offer: { lightning: LightningTerms } } => Boolean(r.offer?.lightning))
    .map((r) => ({
      address: r.address,
      label: r.offer.name || routerName(r.address),
      terms: r.offer.lightning,
      requiredConfirms: r.offer.requiredConfirms,
    }));
}

export interface LnRouterOption {
  address: string;
  label: string;
  terms: LightningTerms;
  requiredConfirms: number;
}

export function advertisedFee(terms: LightningTerms, sats: number): number {
  const pct = Number.isFinite(terms.amountRelativeFeePct)
    ? Math.max(0, terms.amountRelativeFeePct)
    : 0;
  return Math.ceil(terms.baseFee + (sats * pct) / 100);
}

export function routerFits(r: LnRouterOption, sats: number, direction: "in" | "out"): boolean {
  const serves = direction === "in" ? r.terms.swapIn : r.terms.swapOut;
  const max = direction === "in" ? r.terms.maxSwapIn : r.terms.maxSwapOut;
  return serves && (sats <= 0 || (sats >= r.terms.minSize && sats <= max));
}

export function LiveRouterPicker({
  label,
  direction,
  amountSats,
  options,
  selectedAddress,
  resolved,
  excludeAddress,
  confirmations,
  onSelect,
}: {
  label: string;
  direction: "in" | "out";
  amountSats: number;
  options: LnRouterOption[];
  selectedAddress: string | null;
  resolved: LnRouterOption | null;
  excludeAddress: string | null;
  confirmations?: number;
  onSelect: (address: string | null) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12.5px] font-medium text-muted">{label}</span>
        <span className="font-mono text-[10.5px] text-subtle">
          {selectedAddress ? "Manual" : "Auto"}
        </span>
      </div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center justify-between gap-3 rounded-control border border-line bg-surface-raised px-3.5 py-2.5 text-left text-[12px] outline-none transition-colors hover:border-line-strong focus-visible:shadow-ring"
      >
        {/* The fee wraps under the name rather than truncating it to a few characters. */}
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          {!selectedAddress && resolved && (
            <span className="rounded-pill border border-success/45 bg-success/[0.08] px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.12em] text-success">
              Auto
            </span>
          )}
          {resolved ? (
            <span className="truncate font-mono text-foreground">{resolved.label}</span>
          ) : (
            <span className="truncate text-subtle">
              {selectedAddress ? routerName(selectedAddress) : "Auto: pick the cheapest online router"}
            </span>
          )}
          {resolved && (
            <span className="ml-auto font-mono text-[11px] text-subtle">
              {formatNumber(resolved.terms.amountRelativeFeePct, 4)}% + {resolved.terms.baseFee} sats
            </span>
          )}
        </span>
        <ChevronDown
          size={14}
          strokeWidth={2}
          className={`flex-none text-subtle transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div className="flex max-h-56 flex-col divide-y divide-line overflow-y-auto rounded-control border border-line-strong bg-surface-raised">
          <button
            type="button"
            onClick={() => {
              onSelect(null);
              setOpen(false);
            }}
            className={`flex items-center justify-between gap-3 px-3.5 py-2.5 text-left text-[12px] outline-none hover:bg-[var(--color-hover)] ${
              selectedAddress === null ? "bg-[var(--color-hover)]" : ""
            }`}
          >
            <span className="font-medium text-foreground">Auto (cheapest online router)</span>
            <span className="font-mono text-[10.5px] text-subtle">Recommended</span>
          </button>
          {options.length === 0 ? (
            <p className="px-3.5 py-3 text-[11.5px] text-subtle">
              No Lightning routers found yet.
            </p>
          ) : (
            options.map((r) => {
              const excluded = r.address === excludeAddress;
              const serves = direction === "in" ? r.terms.swapIn : r.terms.swapOut;
              const max = direction === "in" ? r.terms.maxSwapIn : r.terms.maxSwapOut;
              const inRange = amountSats <= 0 || (amountSats >= r.terms.minSize && amountSats <= max);
              const needsMore = confirmations !== undefined && confirmations < r.requiredConfirms;
              const disabled = excluded || !serves || needsMore;
              const reason = excluded
                ? "Used by the other hop"
                : !serves
                  ? direction === "in"
                    ? "Does not support On-chain → Lightning"
                    : "Does not support Lightning → On-chain"
                  : needsMore
                    ? `Needs ${r.requiredConfirms} confirmations`
                    : !inRange
                      ? `Limit ${formatNumber(r.terms.minSize)}–${formatNumber(max)} sats`
                      : null;
              return (
                <button
                  key={r.address}
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    onSelect(r.address);
                    setOpen(false);
                  }}
                  className={`flex flex-col gap-1 px-3.5 py-2.5 text-left outline-none hover:bg-[var(--color-hover)] disabled:cursor-not-allowed disabled:opacity-45 ${
                    selectedAddress === r.address ? "bg-[var(--color-hover)]" : ""
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                    <span className="truncate font-mono text-[12px] text-foreground">{r.label}</span>
                    <span className="ml-auto shrink-0 font-mono text-[11px] text-muted">
                      {formatNumber(r.terms.amountRelativeFeePct, 4)}% + {r.terms.baseFee} sats
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 font-mono text-[10.5px] text-subtle">
                    <span>
                      {serves
                        ? `${formatNumber(r.terms.minSize)}–${formatNumber(max)} sats`
                        : "Unavailable for this direction"}
                    </span>
                    {reason && <span className="text-warning">{reason}</span>}
                  </div>
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
