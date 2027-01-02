import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  ExternalLink,
  RefreshCw,
  X,
  XCircle,
} from "lucide-react";
import QRCode from "qrcode";
import { openExternal } from "../../platform";
import { motion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import type { HTMLAttributes, ReactNode } from "react";
import { getBtcPrice } from "../../api/commands";
import type { LogLine } from "../../api/types";
import { explorerAddressUrl, explorerTxUrl, formatNumber, LOG_LEVEL_TONE, logLevel, SATS_PER_BTC } from "../../lib/wallet-format";
import { copyText } from "../../lib/clipboard";
import { walletIdentity } from "../../lib/wallet-identity";

// Keep cards on stable painted layers. Per-card backdrop filters caused WebKit to repeatedly
// re-composite borders and highlights while a scroll container was moving.
//
// Elevation and the hover glow come from the `card-lit` utility — see index.css for why they are
// on `box-shadow` rather than an `::after` layer (this node is `overflow-hidden`, which would clip
// an outer glow on a pseudo-element). The glow matches `lift`'s on hover; unlike `lift` it does not
// translate, because a page-sized panel sliding under the cursor reads as instability rather than
// as response.
//
// The interior blooms this used to carry were wide `blur-3xl` circles, whose gentle falloff
// quantised into concentric contour rings across the panel in WebKit. Accent light now comes
// only from `card-lit`'s box-shadow and the `hairline` border, neither of which bands.
export function Card({
  className = "",
  children,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={`relative isolate overflow-hidden rounded-card border bg-[color-mix(in_oklab,var(--color-surface-raised)_74%,transparent)] card-lit ${className}`}
      {...props}
    >
      <div className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-20 bg-gradient-to-b from-white/[0.055] to-transparent" />
      {/* Dithers the sheen above: at 8-bit these near-black gradients quantise into flat
          plateaus tens of pixels tall, and the step between two of them reads as a stray band
          of shadow lying across the panel. Sits above the fill and below the content. */}
      <div className="grain pointer-events-none absolute inset-0 -z-10 opacity-[0.045]" />
      {children}
    </div>
  );
}

/** Shared settings surface established by the router workspace. */
export function SettingsSection({
  title,
  subtitle,
  children,
  headerMeta,
  className = "",
  bodyClassName =
    "grid grid-cols-2 gap-4 p-5 max-[620px]:grid-cols-1",
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
  headerMeta?: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <Card className={`border-line-strong ${className}`}>
      {headerMeta ? (
        <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
          <div>
            <h2 className="font-header text-[14px] font-bold text-foreground">
              {title}
            </h2>
            <p className="mt-1 text-[11px] text-muted">{subtitle}</p>
          </div>
          {headerMeta}
        </div>
      ) : (
        <div className="border-b border-line px-5 py-4">
          <h2 className="font-header text-[14px] font-bold text-foreground">
            {title}
          </h2>
          <p className="mt-1 text-[11px] text-muted">{subtitle}</p>
        </div>
      )}
      <div className={bodyClassName}>{children}</div>
    </Card>
  );
}

/** One verdict from a connectivity probe. */
export interface TestRow {
  label: string;
  /** `pending` is work still in flight — a cross here would report a failure that hasn't happened. */
  state: "pending" | "ok" | "failed";
  message: string;
}

const TEST_ROW_TONE: Record<TestRow["state"], string> = {
  pending: "text-muted",
  ok: "text-success",
  failed: "text-danger",
};

export function TestResultRows({ rows }: { rows: TestRow[] }) {
  return (
    <div className="flex flex-col gap-1.5">
      {rows.map((r) => (
        <div
          key={r.label}
          className="flex items-start justify-between gap-3 rounded-card border border-line bg-surface-raised px-3 py-2 text-[12px]"
        >
          <span
            className={`flex shrink-0 items-center gap-1.5 font-medium ${TEST_ROW_TONE[r.state]}`}
          >
            {r.state === "pending" ? (
              // Same ring `Button` spins, rather than an icon, so a control and a row that are
              // both waiting look like they are waiting on the same thing.
              <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent opacity-70" />
            ) : r.state === "ok" ? (
              <CheckCircle2 size={13} strokeWidth={2} />
            ) : (
              <XCircle size={13} strokeWidth={2} />
            )}
            {r.label}
          </span>
          <span className="min-w-0 whitespace-pre-line wrap-anywhere text-subtle">{r.message}</span>
        </div>
      ))}
    </div>
  );
}

interface ModalProps {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  wide?: boolean;
}

export function Modal({ title, children, footer, onClose, wide = false }: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  // Callers pass inline closures that change on every render (a 15 s refresh re-renders the
  // opener); the focus effect must not re-run for them, or it pulls focus back to the first
  // control each time.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    // Queried on every Tab: content that loads after opening adds buttons, and a disabled
    // button can't take focus. Focus moves here rather than natively because WebKit's Tab skips
    // buttons unless the user turned on full keyboard access, so it would leave the dialog.
    const focusables = () => [
      ...(panelRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ) ?? []),
    ].filter((el) => el.getClientRects().length > 0);
    focusables()[0]?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
      if (e.key !== "Tab") return;
      const focusable = focusables();
      if (!focusable.length) return;
      e.preventDefault();
      const at = focusable.indexOf(document.activeElement as HTMLElement);
      const step = e.shiftKey ? -1 : 1;
      const next = at === -1 ? (e.shiftKey ? focusable.length - 1 : 0) : at + step;
      focusable[(next + focusable.length) % focusable.length].focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      previous?.focus();
    };
  }, []);

  // Portalled to the body because `AppShell` animates each route inside a wrapper that keeps a
  // `transform` and a `filter`, and either one makes that wrapper the containing block for
  // `position: fixed` — which left a modal opened from a page off-centre with its backdrop
  // covering only that subtree.
  return createPortal(
    // Press, not click: a text selection dragged from inside the panel and released over the
    // backdrop would otherwise read as a click outside and close it.
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <motion.div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        initial={{ opacity: 0, y: 8, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
        className={`raised relative max-h-[85vh] w-full ${wide ? "max-w-2xl" : "max-w-md"} overflow-y-auto rounded-card border border-line-strong bg-surface p-6`}
      >
        <h3 className="pr-8 font-header text-[15px] font-bold text-foreground">
          {title}
        </h3>
        <div className="mt-4 flex flex-col gap-3">{children}</div>
        {footer && <div className="mt-6 flex justify-end gap-3">{footer}</div>}
        {/* Last in the DOM, placed top right: the focus trap starts on the first control, which
            should be the dialog's own, not this. */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute right-4 top-4 grid h-8 w-8 place-items-center rounded-control text-muted outline-none transition-colors hover:bg-[var(--color-hover)] hover:text-foreground focus-visible:shadow-ring"
        >
          <X size={16} strokeWidth={2} />
        </button>
      </motion.div>
    </div>,
    document.body,
  );
}

// Left at 1em on the baseline: JetBrains Mono's ₿ body is exactly digit height, and only its
// strokes overshoot. Scaling it to fit the strokes shrinks the B below the digits. Its glyph fills
// the monospace cell, so without the margin it touches the first digit.
const SATS_SIGN = <span className="mr-[0.1em]">₿</span>;

/** ₿ prefixes a sats count here, not BTC. */
export function SatsAmount({
  sats,
  className = "",
  decimals = 0,
}: {
  sats: number;
  className?: string;
  decimals?: number;
}) {
  const magnitude = Math.abs(sats);
  const amount = formatNumber(decimals ? magnitude : Math.round(magnitude), decimals);
  const minus = sats < 0 ? "−" : "";
  return (
    <span
      className={`inline-flex items-baseline whitespace-nowrap font-numeric tabular-nums ${className}`}
    >
      <span className="sr-only">{`${sats < 0 ? "minus " : ""}${amount} satoshis`}</span>
      <span aria-hidden="true">
        {minus}
        {SATS_SIGN}
        {amount}
      </span>
    </span>
  );
}

// Shared so the balance figures mounted together make one price request.
let btcPriceInflight: Promise<number | null> | null = null;

/** ₿ prefixes a sats count here, not BTC. Wraps rather than clips when its cell is too narrow. */
export function BalanceAmount({
  sats,
  className = "",
  size = "default",
}: {
  sats: number;
  className?: string;
  /** `hero` is the page's single large figure, where the dollar line needs to stay in proportion. */
  size?: "default" | "hero";
}) {
  const [btcPriceUsd, setBtcPriceUsd] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    btcPriceInflight ??= getBtcPrice()
      .then((quote) => quote.usd, () => null)
      .finally(() => {
        btcPriceInflight = null;
      });
    void btcPriceInflight.then((price) => {
      if (live) setBtcPriceUsd(price);
    });
    return () => {
      live = false;
    };
  }, []);
  const usd =
    btcPriceUsd === null
      ? null
      : ((sats / SATS_PER_BTC) * btcPriceUsd).toLocaleString("en-US", { style: "currency", currency: "USD" });
  return (
    <span className={`inline-flex max-w-full flex-col items-start leading-none whitespace-normal wrap-anywhere ${className}`}>
      <span className="sr-only">{`${formatNumber(sats)} satoshis${usd ? `, ${usd}` : ""}`}</span>
      <span aria-hidden="true" className="font-numeric tabular-nums">
        {SATS_SIGN}
        {formatNumber(sats)}
      </span>
      <span
        aria-hidden="true"
        className={`mt-1 font-numeric font-normal tabular-nums text-muted ${size === "hero" ? "text-[16px]" : "text-[12px]"}`}
      >
        {usd ?? "—"}
      </span>
    </span>
  );
}

/** Collapsed-by-default section, e.g. raw proof dumps or verbose logs nobody needs by default. */
export function Disclosure({
  label,
  defaultOpen = false,
  onOpenChange,
  children,
}: {
  label: string;
  defaultOpen?: boolean;
  /** Notified on every toggle — lets a parent gate work (e.g. a poll) on visibility. */
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  function toggle() {
    setOpen((o) => {
      onOpenChange?.(!o);
      return !o;
    });
  }
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={toggle}
        className="flex items-center justify-between gap-2 rounded-control border border-line bg-surface-raised px-3.5 py-2.5 text-[12px] font-medium text-muted outline-none transition-colors hover:text-foreground focus-visible:border-primary/60 focus-visible:shadow-ring active:translate-y-px"
      >
        <span>{label}</span>
        <ChevronDown
          size={15}
          strokeWidth={2}
          className={`transition-transform duration-200 ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && children}
    </div>
  );
}

/**
 * Scrollable, color-coded log tail. Snaps to the bottom on mount (so opening it — including via
 * `Disclosure`, which mounts fresh each time it's expanded — always lands on the latest line
 * first) and keeps following new lines as long as the viewer is still near the bottom.
 */
export function LogViewer({
  lines,
  emptyMessage = "No log lines yet.",
  className = "min-h-0 flex-1",
}: {
  lines: LogLine[];
  emptyMessage?: string;
  className?: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);

  // Newest first in every log, so the current line is where the eye lands. Follow the top only
  // while the reader is already there, so scrolling back through history isn't yanked away.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && el.scrollTop < 80) el.scrollTop = 0;
  }, [lines]);

  const ordered = [...lines].reverse();

  return (
    <div ref={scrollRef} className={`overflow-y-auto px-4.5 py-3 ${className}`}>
      {ordered.length === 0 ? (
        <p className="py-6 text-center text-[13px] text-subtle">
          {emptyMessage}
        </p>
      ) : (
        <div className="flex flex-col gap-0.5">
          {ordered.map((l, i) => (
            <div
              key={`${l.line}:${ordered.slice(0, i).filter((row) => row.line === l.line).length}`}
              className={`rounded-sm border-l-2 px-1 py-0.5 whitespace-pre-wrap break-all font-mono text-[11px] transition-colors hover:bg-[var(--color-hover)] ${LOG_LEVEL_TONE[logLevel(l.line)]} ${
                i === 0 ? "border-primary bg-primary/[0.06]" : "border-transparent"
              }`}
            >
              {i === 0 && (
                <span className="mr-2 rounded-pill border border-primary/40 px-1.5 py-px align-middle font-mono text-[8.5px] uppercase tracking-[0.14em] text-primary">
                  Latest
                </span>
              )}
              {l.line}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * A txid, address or swap id, in full. Sixty-odd characters with no space in them: without an
 * explicit break opportunity the browser will not wrap them and they push whatever column they
 * are in out of the grid. Selectable by design, so a value can still be lifted by hand on a
 * page where the clipboard API is unavailable.
 */
export function Identifier({
  value,
  className = "",
}: {
  value: string;
  className?: string;
}) {
  return <span className={`break-all font-mono ${className}`}>{value}</span>;
}

export function AddressQr({
  address,
  alt,
  error,
  raised = false,
}: {
  address: string | null;
  alt: string;
  error?: string | null;
  raised?: boolean;
}) {
  const [qr, setQr] = useState<{ address: string; url: string } | null>(null);
  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    void QRCode.toDataURL(address, { width: 184, margin: 1 }).then((url) => {
      if (!cancelled) setQr({ address, url });
    });
    return () => {
      cancelled = true;
    };
  }, [address]);
  // Shown only for the address it encodes: the previous address's QR while the next one is
  // drawn would offer the wrong address to scan.
  const dataUrl = qr && qr.address === address ? qr.url : null;

  return (
    // The white plate only appears with the QR on it: a white square waiting on a dark page
    // reads as a broken image rather than as something loading.
    <div
      className={`grid h-[212px] w-[212px] place-items-center rounded-card p-3.5 ${
        dataUrl
          ? "bg-white shadow-[0_0_0_1px_rgba(255,255,255,0.16)]"
          : `border border-line ${raised ? "bg-surface-raised" : "bg-surface"}`
      }`}
    >
      {dataUrl ? (
        <img src={dataUrl} alt={alt} width={184} height={184} />
      ) : error ? (
        <span className="px-4 text-center text-[11.5px] leading-5 text-danger">{error}</span>
      ) : (
        <RefreshCw size={24} strokeWidth={1.8} className="animate-spin text-subtle" />
      )}
    </div>
  );
}

/** Opens a transaction on the explorer, or — with `address` — the address page, which is the
 *  useful destination when the row names a coin rather than the transaction that made it. */
export function ExternalLinkButton({ txid, address }: { txid?: string; address?: string }) {
  const url = address ? explorerAddressUrl(address) : txid ? explorerTxUrl(txid) : null;
  if (!url) return null;
  return (
    <Tooltip content={address ? "View address on explorer" : "View on explorer"} align="right">
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        void openExternal(url);
      }}
      aria-label={address ? "View address on explorer" : "View transaction on explorer"}
      className="flex h-[34px] w-[34px] flex-none items-center justify-center rounded-control border border-line text-muted outline-none transition-colors hover:border-primary/60 hover:bg-primary/[0.14] hover:text-primary-hover focus-visible:shadow-ring active:translate-y-px"
    >
      <ExternalLink size={16} strokeWidth={1.8} />
    </button>
    </Tooltip>
  );
}

/** Pairs with `ExternalLinkButton` on txid/address rows — same 34px footprint. */
export function CopyButton({
  text,
  title = "Copy",
}: {
  text: string;
  title?: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(id);
  }, [copied]);

  return (
    <Tooltip content={copied ? "Copied" : title} align="right">
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        void copyText(text).then(setCopied);
      }}
      aria-label={title}
      className={`flex h-[34px] w-[34px] flex-none items-center justify-center rounded-control border outline-none transition-colors focus-visible:shadow-ring active:translate-y-px ${
        copied
          ? "border-success/60 bg-success/[0.14] text-success"
          : "border-line text-muted hover:border-primary/60 hover:bg-primary/[0.14] hover:text-primary-hover"
      }`}
    >
      {copied ? (
        <Check size={16} strokeWidth={2} />
      ) : (
        <Copy size={16} strokeWidth={1.8} />
      )}
    </button>
    </Tooltip>
  );
}

/**
 * Tinted by `walletIdentity`, so a folder of wallets is scannable by colour and monogram before
 * the name is even read. The lift uses `translate3d` deliberately: a plain `translateY` makes
 * WebKit re-rasterize the label and it visibly blurs mid-transition.
 */
export function WalletCard({
  name,
  onClick,
}: {
  name: string;
  onClick: () => void;
}) {
  const id = walletIdentity(name);
  return (
    <button
      type="button"
      onClick={onClick}
      style={{ ["--wallet-glow" as string]: id.glow }}
      className="hairline group relative flex w-60 flex-col items-center gap-3 rounded-card border border-line bg-surface-raised/50 px-6 py-8 text-center outline-none transition-[transform,border-color,background-color] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:transform-[translate3d(0,-3px,0)] hover:border-line-strong hover:bg-surface-raised/75 focus-visible:border-primary/60 focus-visible:shadow-ring active:transform-[translate3d(0,-1px,0)] active:duration-75
        after:pointer-events-none after:absolute after:inset-0 after:rounded-card after:opacity-0 after:shadow-[0_18px_34px_-14px_rgba(0,0,0,0.85),0_0_22px_-6px_var(--wallet-glow)] after:transition-opacity after:duration-200 hover:after:opacity-100"
    >
      <span
        className="grid h-12 w-12 place-items-center rounded-card border font-header text-[15px] font-bold"
        style={{ color: id.ink, background: id.fill, borderColor: id.edge }}
      >
        {id.monogram}
      </span>
      <span className="max-w-full truncate font-header text-[14px] font-bold text-foreground">
        {name}
      </span>
      <span className="font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle transition-colors group-hover:text-muted">
        Unlock
      </span>
    </button>
  );
}

export function MicroLabel({
  children,
  tone = "subtle",
  className = "",
}: {
  children: ReactNode;
  tone?: "subtle" | "muted" | "primary";
  className?: string;
}) {
  const tones = {
    subtle: "text-subtle",
    muted: "text-muted",
    primary: "text-primary",
  };
  return (
    <span
      className={`font-mono text-[10.5px] uppercase tracking-[0.18em] ${tones[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function EntityMonogram({
  name,
  size = "md",
}: {
  name: string;
  size?: "sm" | "md" | "lg";
}) {
  const id = walletIdentity(name);
  const dimensions =
    size === "sm"
      ? "h-9 w-9 text-[12px]"
      : size === "lg"
        ? "h-14 w-14 text-[18px]"
        : "h-12 w-12 text-[15px]";
  return (
    <span
      className={`grid flex-none place-items-center rounded-card border font-header font-bold ${dimensions}`}
      style={{ color: id.ink, background: id.fill, borderColor: id.edge }}
    >
      {id.monogram}
    </span>
  );
}

// Static so Tailwind can see them; a template string would generate nothing.
const STRIP_COLS: Record<number, string> = {
  2: "grid-cols-2",
  3: "grid-cols-3",
  4: "grid-cols-4",
};

/**
 * A page's headline metrics as one panel divided by hairlines, rather than N separate cards.
 * Cheaper visually than separate cards: one border and one translucent fill, so the
 * page's ambient accent reads through it as a single soft glow instead of N competing ones.
 * Emphasis is carried by `tone`, not by making one cell bigger.
 */
export function StatStrip({
  items,
  className = "",
}: {
  items: {
    label: string;
    value: ReactNode;
    detail?: ReactNode;
    tone?: "foreground" | "primary" | "success" | "warning" | "danger";
  }[];
  className?: string;
}) {
  const tones = {
    foreground: "text-foreground",
    primary: "text-primary",
    success: "text-success",
    warning: "text-warning",
    danger: "text-danger",
  };
  return (
    <div
      className={`grid divide-x divide-line rounded-card border border-line-strong bg-surface-raised/45 max-[780px]:grid-cols-2 max-[780px]:divide-x-0 ${STRIP_COLS[items.length] ?? "grid-cols-4"} ${className}`}
    >
      {items.map(({ label, value, detail, tone = "foreground" }) => (
        <div key={label} className="min-w-0 px-5 py-4">
          <span className="font-mono text-[9px] uppercase tracking-[0.18em] text-subtle">
            {label}
          </span>
          {/* 14px keeps a ₿1,000,000,000 balance on one line in a phone's 2-column strip. */}
          <div className={`mt-1 truncate text-[18px] font-bold max-[620px]:text-[14px] ${tones[tone]}`}>
            {value}
          </div>
          {detail && (
            <span className="mt-0.5 block truncate text-[10.5px] text-subtle">
              {detail}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

export function Notice({
  tone = "primary",
  icon,
  children,
  action,
  className = "",
}: {
  tone?: "primary" | "success" | "warning" | "danger";
  icon?: ReactNode;
  children: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  const tones = {
    primary: "border-primary/45 bg-primary/[0.08] text-primary",
    success: "border-success/45 bg-success/[0.08] text-success",
    warning: "border-warning/45 bg-warning/[0.08] text-warning",
    danger: "border-danger/45 bg-danger/[0.08] text-danger",
  };
  return (
    <div
      className={`flex items-center gap-3 rounded-card border px-4 py-3 text-[12px] ${tones[tone]} ${className}`}
    >
      {icon}
      {<div className="min-w-0 flex-1 text-foreground">{children}</div>}
      {action}
    </div>
  );
}

export function StatusChip({
  tone = "primary",
  shape = "pill",
  icon,
  children,
  className = "",
}: {
  tone?: "primary" | "success" | "warning" | "danger" | "subtle";
  shape?: "pill" | "tile" | "banner" | "dot";
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const radius =
    shape === "pill"
      ? "rounded-pill"
      : shape === "tile"
        ? "rounded-control"
        : "rounded-card";
  const tones = {
    primary: "border-primary/45 bg-primary/[0.08] text-primary",
    success: "border-success/45 bg-success/[0.08] text-success",
    warning: "border-warning/45 bg-warning/[0.08] text-warning",
    danger: "border-danger/45 bg-danger/[0.08] text-danger",
    subtle: "border-line bg-white/[0.04] text-subtle",
  };
  const textTones = {
    primary: "text-primary",
    success: "text-success",
    warning: "text-warning",
    danger: "text-danger",
    subtle: "text-subtle",
  };
  const dots = {
    primary: "bg-primary",
    success: "bg-success",
    warning: "bg-warning",
    danger: "bg-danger",
    subtle: "bg-subtle",
  };
  if (shape === "dot")
    return (
      <span
        className={`inline-flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-[0.18em] ${textTones[tone]} ${className}`}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${dots[tone]}`} />
        {children}
      </span>
    );
  return (
    <span
      className={`inline-flex items-center gap-1.5 border px-2 py-1 font-mono text-[9.5px] uppercase tracking-[0.08em] ${tones[tone]} ${radius} ${className}`}
    >
      {icon}
      {children}
    </span>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  size = "md",
}: {
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  size?: "sm" | "md" | "lg";
}) {
  return (
    <div
      className={`grid place-items-center text-center ${size === "sm" ? "p-5" : size === "lg" ? "p-10" : "p-8"}`}
    >
      <div>
        {icon && <div className="mx-auto mb-3 w-fit text-primary">{icon}</div>}
        <strong className="block text-[14px] text-foreground">{title}</strong>
        {description && (
          <p className="mt-1 text-[12px] text-muted">{description}</p>
        )}
        {action && <div className="mt-5">{action}</div>}
      </div>
    </div>
  );
}

export function SkeletonLines({ count = 8 }: { count?: number }) {
  return (
    <div className="space-y-2 p-4" aria-label="Loading">
      <span className="sr-only">Loading</span>
      {Array.from({ length: count }, (_, i) => (
        <div
          key={i}
          className="h-3 animate-pulse rounded-sm bg-white/[0.07]"
          style={{ width: `${72 + (i % 4) * 7}%` }}
        />
      ))}
    </div>
  );
}

/**
 * Placeholder for a list of records still being fetched, shaped like the rows that will
 * replace them so the panel does not jump when they arrive. Widths vary per row so the
 * block reads as content rather than as a progress bar.
 */
export function SkeletonRows({ count = 4 }: { count?: number }) {
  return (
    <div className="divide-y divide-line" aria-label="Loading">
      <span className="sr-only">Loading</span>
      {Array.from({ length: count }, (_, i) => (
        <div
          key={i}
          className="grid min-h-[58px] grid-cols-[38px_minmax(0,1fr)_auto] items-center gap-3 py-2.5"
        >
          <span className="h-[34px] w-[34px] animate-pulse rounded-control bg-white/[0.07]" />
          <span className="flex min-w-0 flex-col gap-1.5">
            <span
              className="h-3 animate-pulse rounded-sm bg-white/[0.07]"
              style={{ width: `${58 + (i % 3) * 9}%` }}
            />
            <span className="h-2.5 w-16 animate-pulse rounded-sm bg-white/[0.05]" />
          </span>
          <span className="flex flex-col items-end gap-1.5">
            <span className="h-3 w-20 animate-pulse rounded-sm bg-white/[0.07]" />
            <span className="h-2.5 w-12 animate-pulse rounded-sm bg-white/[0.05]" />
          </span>
        </div>
      ))}
    </div>
  );
}

export function IndeterminateBar() {
  return (
    <div className="h-1 overflow-hidden rounded-pill bg-primary/10">
      <span className="block h-full w-1/2 animate-[market-progress_1.5s_ease-in-out_infinite] rounded-pill bg-primary" />
    </div>
  );
}

export function AmountTile({
  label,
  children,
  tone = "success",
  className = "",
}: {
  label: string;
  children: ReactNode;
  tone?: "primary" | "success" | "warning";
  className?: string;
}) {
  const tones = {
    primary: "border-primary/35 bg-primary/[0.07] text-primary",
    success: "border-success/35 bg-success/[0.07] text-success",
    warning: "border-warning/35 bg-warning/[0.07] text-warning",
  };
  return (
    <div
      className={`raised rounded-card border px-4 py-3 text-center ${tones[tone]} ${className}`}
    >
      <MicroLabel>{label}</MicroLabel>
      <div className="mt-1 font-numeric text-[19px] font-bold">{children}</div>
    </div>
  );
}

export function BackButton({
  to,
  label = "Back",
}: {
  to: string;
  label?: string;
}) {
  return (
    <Link
      to={to}
      aria-label={label}
      className="grid h-9 w-9 place-items-center rounded-control border border-line bg-surface-raised text-muted outline-none transition-colors hover:border-line-strong hover:text-foreground focus-visible:shadow-ring active:translate-y-px"
    >
      <ArrowLeft size={16} />
    </Link>
  );
}

export function IconButton({
  icon,
  label,
  onClick,
  disabled,
  size = "md",
  className = "",
  tooltipAlign,
}: {
  icon: ReactNode;
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  size?: "sm" | "md";
  className?: string;
  tooltipAlign?: "center" | "right";
}) {
  // Not a native `title`: WKWebView shows those late or not at all, and an icon is all there is.
  return (
    <Tooltip content={label} align={tooltipAlign}>
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className={`inline-grid place-items-center rounded-control border border-line bg-surface-raised text-muted shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] outline-none transition-[box-shadow,background-color,border-color,transform,color] hover:border-line-strong hover:bg-[var(--color-hover)] hover:text-foreground focus-visible:shadow-ring active:translate-y-px disabled:cursor-not-allowed disabled:opacity-40 ${size === "sm" ? "h-8 w-8" : "h-9 w-9"} ${className}`}
    >
      {icon}
    </button>
    </Tooltip>
  );
}

export function Tooltip({
  content,
  align = "center",
  children,
}: {
  content: ReactNode;
  /** `right` anchors the panel's right edge to the trigger so triggers near a
   *  clipping container's right edge don't have half the tooltip cut off. */
  align?: "center" | "right";
  children: ReactNode;
}) {
  return (
    // A named group: plain `group-hover` fires for any hovered ancestor `.group`, which would open
    // every tooltip in a hovered card or row at once.
    <span className="group/tip relative inline-flex">
      {children}
      <span
        role="tooltip"
        className={`pointer-events-none absolute top-[calc(100%+9px)] z-20 w-max max-w-[260px] translate-y-1.5 rounded-card border border-line-strong bg-bg px-2.5 py-2 text-left text-[11.5px] font-medium normal-case leading-snug tracking-normal text-foreground opacity-0 shadow-lg transition-[opacity,transform] group-hover/tip:translate-y-0 group-hover/tip:opacity-100 group-focus-within/tip:translate-y-0 group-focus-within/tip:opacity-100 ${align === "right" ? "right-0" : "left-1/2 -translate-x-1/2"}`}
      >
        {content}
      </span>
    </span>
  );
}
