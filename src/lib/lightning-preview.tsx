// Sample data for the Lightning screens until openswap's Lightning API lands. Every screen that
// reads from here shows <PreviewNotice />; wiring the real API replaces this module.
import { ChevronDown, FlaskConical } from "lucide-react";
import { useMemo, useState } from "react";
import { create } from "zustand";
import { Notice } from "../components/ui/display";
import { formatNumber } from "./wallet-format";
import { chainName, useConnectionStore } from "../store/connection";

export function PreviewNotice() {
  return (
    <Notice tone="warning" icon={<FlaskConical size={15} strokeWidth={2} className="flex-none text-warning" />}>
      <span className="font-semibold text-warning">Preview.</span> Sample data: nothing here is sent,
      paid or opened. Lightning goes live once openswap&apos;s Lightning API is released.
    </Notice>
  );
}

const randomHex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");

/** Same id for the same router on every render, so the sample node does not change under the user. */
function stableHex(seed: string, length: number) {
  let h = 2166136261;
  let out = "";
  while (out.length < length) {
    for (const c of seed + out.length) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    out += (h >>> 0).toString(16).padStart(8, "0");
  }
  return out.slice(0, length);
}

export const sampleTxid = () => randomHex(32);

// ---- Wallet side -------------------------------------------------------------------------------

export interface LightningRouterTerms {
  name: string;
  baseFee: number;
  feePct: number;
  minSize: number;
  maxPay: number;
  maxReceive: number;
  /** Mirrors `Offer.lightning`: routers without an LN node or with only one direction enabled. */
  servesPay: boolean;
  servesReceive: boolean;
}

export const SAMPLE_ROUTERS: LightningRouterTerms[] = [
  { name: "router-7f3a91", baseFee: 120, feePct: 0.4, minSize: 10_000, maxPay: 2_100_000, maxReceive: 1_500_000, servesPay: true, servesReceive: true },
  { name: "router-c02d18", baseFee: 80, feePct: 0.5, minSize: 20_000, maxPay: 900_000, maxReceive: 2_000_000, servesPay: true, servesReceive: true },
  { name: "router-41be7c", baseFee: 200, feePct: 0.3, minSize: 50_000, maxPay: 5_000_000, maxReceive: 600_000, servesPay: true, servesReceive: true },
  { name: "router-9e14a0", baseFee: 100, feePct: 0.35, minSize: 10_000, maxPay: 1_800_000, maxReceive: 0, servesPay: true, servesReceive: false },
];

export const routerFee = (terms: LightningRouterTerms, sats: number) =>
  Math.ceil(terms.baseFee + (sats * terms.feePct) / 100);

export function routerFits(r: LightningRouterTerms, sats: number, direction: "pay" | "receive") {
  const serves = direction === "pay" ? r.servesPay : r.servesReceive;
  const max = direction === "pay" ? r.maxPay : r.maxReceive;
  return serves && (sats <= 0 || (sats >= r.minSize && sats <= max));
}

/** Cheapest router whose limits fit the amount, or null when none does. */
export function bestRouter(sats: number, direction: "pay" | "receive", exclude?: string | null) {
  const fits = SAMPLE_ROUTERS.filter(
    (r) => r.name !== exclude && routerFits(r, sats, direction),
  );
  return fits.sort((a, b) => routerFee(a, sats) - routerFee(b, sats))[0] ?? null;
}

export function routerLimits(direction: "pay" | "receive", router?: LightningRouterTerms | null) {
  if (router) {
    return {
      min: router.minSize,
      max: direction === "pay" ? router.maxPay : router.maxReceive,
    };
  }
  const eligible = SAMPLE_ROUTERS.filter((r) => (direction === "pay" ? r.servesPay : r.servesReceive));
  return {
    min: Math.min(...eligible.map((r) => r.minSize)),
    max: Math.max(...eligible.map((r) => (direction === "pay" ? r.maxPay : r.maxReceive))),
  };
}

export function LightningRouterPicker({
  label = "Router",
  direction,
  amountSats,
  selectedName,
  resolved,
  excludeName,
  onSelect,
}: {
  label?: string;
  direction: "pay" | "receive";
  amountSats: number;
  selectedName: string | null;
  resolved: LightningRouterTerms | null;
  excludeName?: string | null;
  onSelect: (name: string | null) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12.5px] font-medium text-muted">{label}</span>
        <span className="font-mono text-[10.5px] text-subtle">
          {selectedName ? "Manual" : "Auto"}
        </span>
      </div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center justify-between gap-3 rounded-control border border-line bg-surface-raised px-3.5 py-2.5 text-left text-[12px] outline-none transition-colors hover:border-line-strong focus-visible:shadow-ring"
      >
        <span className="flex min-w-0 items-center gap-2">
          {!selectedName && resolved && (
            <span className="rounded-pill border border-success/45 bg-success/[0.08] px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.12em] text-success">
              Auto
            </span>
          )}
          {resolved ? (
            <span className="truncate font-mono text-foreground">{resolved.name}</span>
          ) : (
            <span className="truncate text-subtle">
              {selectedName ?? "Auto — choose a router"}
            </span>
          )}
        </span>
        <span className="flex flex-none items-center gap-2">
          {resolved && (
            <span className="font-mono text-[11px] text-subtle">
              {resolved.feePct}% + {resolved.baseFee} sats
            </span>
          )}
          <ChevronDown
            size={14}
            strokeWidth={2}
            className={`text-subtle transition-transform ${open ? "rotate-180" : ""}`}
          />
        </span>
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
              selectedName === null ? "bg-[var(--color-hover)]" : ""
            }`}
          >
            <span className="font-medium text-foreground">Auto (cheapest online router)</span>
            <span className="font-mono text-[10.5px] text-subtle">Recommended</span>
          </button>
          {SAMPLE_ROUTERS.map((r) => {
            const excluded = r.name === excludeName;
            const serves = direction === "pay" ? r.servesPay : r.servesReceive;
            const max = direction === "pay" ? r.maxPay : r.maxReceive;
            const inRange = amountSats <= 0 || (amountSats >= r.minSize && amountSats <= max);
            const disabled = excluded || !serves;
            const reason = excluded
              ? "Used by another hop"
              : !serves
                ? `Does not serve ${direction === "pay" ? "Pay" : "Receive"}`
                : !inRange
                  ? `Limit ${formatNumber(r.minSize)}–${formatNumber(max)} sats`
                  : null;
            return (
              <button
                key={r.name}
                type="button"
                disabled={disabled}
                onClick={() => {
                  onSelect(r.name);
                  setOpen(false);
                }}
                className={`flex flex-col gap-1 px-3.5 py-2.5 text-left outline-none hover:bg-[var(--color-hover)] disabled:cursor-not-allowed disabled:opacity-45 ${
                  selectedName === r.name ? "bg-[var(--color-hover)]" : ""
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[12px] text-foreground">{r.name}</span>
                  <span className="font-mono text-[11px] text-muted">
                    {r.feePct}% + {r.baseFee} sats
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] text-subtle">
                  <span>
                    {serves
                      ? `${formatNumber(r.minSize)}–${formatNumber(max)} sats`
                      : "Unavailable for this direction"}
                  </span>
                  {reason && <span className="text-warning">{reason}</span>}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** The on-chain leg's mining fee, at a sample 2 sat/vB. */
export const SAMPLE_NETWORK_FEE = 420;

export interface PreviewLightningTx {
  id: string;
  direction: "pay" | "receive";
  amountSats: number;
  feeSats: number;
  description: string | null;
  router: string;
  /** Unix timestamp in seconds, matching `TxSummary.time`. */
  timestamp: number;
}

interface PreviewLightningHistoryState {
  items: PreviewLightningTx[];
  record: (entry: PreviewLightningTx) => void;
}

export const usePreviewLightningHistory = create<PreviewLightningHistoryState>((set) => ({
  items: [],
  record: (entry) =>
    set((s) => (s.items.some((x) => x.id === entry.id) ? s : { items: [entry, ...s.items] })),
}));

/** Mirrors `openswap::taker::LnRoutedSwapReport` for preview routed swaps. */
export interface PreviewLightningSwapReport {
  swapId: string;
  routers: string[];
  routerFees: { name: string; feeSats: number }[];
  sentSats: number;
  receivedSats: number;
  onchainFeeSats: number;
  fundingOutpoint: string;
  claimTxid: string;
  minConfirmations: number;
  durationSeconds: number;
  completedAt: number;
}

interface PreviewLightningReportsState {
  reports: PreviewLightningSwapReport[];
  record: (report: PreviewLightningSwapReport) => void;
}

export const usePreviewLightningReports = create<PreviewLightningReportsState>((set) => ({
  reports: [],
  record: (report) =>
    set((s) =>
      s.reports.some((r) => r.swapId === report.swapId)
        ? s
        : { reports: [report, ...s.reports] },
    ),
}));

const INVOICE_PREFIX: Record<string, string> = {
  bitcoin: "lnbc",
  testnet: "lntb",
  signet: "lntbs",
  regtest: "lnbcrt",
};
const PREFIX_NETWORK: Record<string, string> = { bc: "bitcoin", tb: "testnet", tbs: "signet", bcrt: "regtest" };

export function useChain() {
  return chainName(useConnectionStore((s) => s.status)) ?? "signet";
}

/** A random string shaped like an invoice for this chain. It has no valid checksum or signature. */
export function sampleInvoice(sats: number, chain: string) {
  const charset = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
  const body = Array.from(crypto.getRandomValues(new Uint8Array(180)), (b) => charset[b % 32]).join("");
  return `${INVOICE_PREFIX[chain] ?? "lntbs"}${sats * 10}n1${body}`;
}

export interface DecodedInvoice {
  amountSats: number | null;
  description: string | null;
  /** Unix seconds. */
  expiresAt: number;
}

const BECH32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const AMOUNT_MSAT = { m: 100_000_000, u: 100_000, n: 100, p: 0.1 } as const;

/**
 * Reads a BOLT11 invoice's amount, description and expiry. The checksum and signature are not
 * verified: the real API decodes and checks invoices on the backend.
 */
export function decodeInvoice(raw: string, chain: string): DecodedInvoice | string {
  const text = raw.trim().toLowerCase().replace(/^lightning:/, "");
  const sep = text.lastIndexOf("1");
  const hrp = /^ln(bcrt|bc|tbs|tb)(\d+)?([munp])?$/.exec(text.slice(0, sep));
  const words = [...text.slice(sep + 1, -6)].map((c) => BECH32.indexOf(c));
  // 7 words of timestamp, then tagged fields, then a 104-word signature.
  if (!hrp || words.length < 7 + 104 || words.includes(-1)) return "This is not a Lightning invoice.";
  const network = PREFIX_NETWORK[hrp[1]];
  if (network !== chain) return `This invoice is for ${network === "bitcoin" ? "mainnet" : network}.`;

  const msat = hrp[2]
    ? Number(hrp[2]) * (hrp[3] ? AMOUNT_MSAT[hrp[3] as keyof typeof AMOUNT_MSAT] : 100_000_000_000)
    : null;
  // The on-chain leg settles whole sats, so a fractional amount could not be paid exactly.
  if (msat !== null && !Number.isInteger(msat / 1000)) return "This invoice asks for a fraction of a sat.";
  const amountSats = msat === null ? null : msat / 1000;
  const uint = (ws: number[]) => ws.reduce((n, w) => n * 32 + w, 0);
  const timestamp = uint(words.slice(0, 7));
  let expiry = 3600;
  let description: string | null = null;
  const end = words.length - 104;
  for (let i = 7; i < end; ) {
    const tag = words[i];
    const len = words[i + 1] * 32 + words[i + 2];
    if (i + 3 + len > end) return "This is not a Lightning invoice.";
    const data = words.slice(i + 3, i + 3 + len);
    if (tag === 6) expiry = uint(data);
    if (tag === 13) {
      const bytes: number[] = [];
      let acc = 0;
      let bits = 0;
      for (const w of data) {
        acc = (acc << 5) | w;
        bits += 5;
        if (bits >= 8) {
          bits -= 8;
          bytes.push((acc >> bits) & 0xff);
        }
      }
      description = new TextDecoder().decode(new Uint8Array(bytes)) || null;
    }
    i += 3 + len;
  }
  return { amountSats, description, expiresAt: timestamp + expiry };
}

// ---- Router side -------------------------------------------------------------------------------

export interface KnownPeer {
  alias: string;
  /** `pubkey@host:port` */
  uri: string;
}

// Public mainnet nodes, so the menu shows real names; a signet node will not reach them.
export const KNOWN_PEERS: KnownPeer[] = [
  { alias: "ACINQ", uri: "03864ef025fde8fb587d989186ce6a4a186895ee44a926bfc370e2c366597a3f8f@3.33.236.230:9735" },
  { alias: "Kraken", uri: "02437c00ef5de2686a6bd60f8acb5c83d17010916010a15f479d5ef84c04f04485@67.208.234.136:9735" },
  { alias: "bfx-lnd0", uri: "033d8656219478701227199cbd6f670335c8d408a92ae88b962c49d4dc0e83e025@34.65.85.39:9735" },
  { alias: "LNBiG [Hub-1]", uri: "034ea80f8b148c750463546bd999bf7321a0e6dfc60aaf84bd0400a2e8d376c0d5@213.174.156.79:9735" },
  { alias: "Strike", uri: "03c8e5f583585cac1de2b7503a6ccd3c12ba477cfd139cd4905be504c2f48e86bd@34.73.189.183:9735" },
  { alias: "LOOP", uri: "021c97a90a411ff2b10dc2a8e32de2f29d2fa49d41bfbb52bd416e460db0747d0d@44.228.158.82:9735" },
  { alias: "block-iad-1", uri: "027100442c3b79f606f80f322d98d499eefcb060599efc5d4ecb00209c2cb54190@3.230.33.224:9735" },
];

export interface PreviewChannel {
  id: string;
  alias: string | null;
  peer: string;
  capacity: number;
  outbound: number;
  inbound: number;
  state: "pending" | "ready" | "closing";
  confirmations: number;
}

export interface PreviewSwap {
  id: string;
  direction: "in" | "out";
  phase: string;
  amount: number;
  fee: number;
}

export interface PreviewNode {
  nodeId: string;
  blockHeight: number;
  nodeWallet: number;
  channels: PreviewChannel[];
  swaps: PreviewSwap[];
}

const CHANNEL_CONFIRMATIONS = 3;
const STEP_MS = 4000;

const peerKey = (i: number, seed: string) => KNOWN_PEERS[i]?.uri.split("@")[0] ?? `02${stableHex(seed + i, 64)}`;

function sampleNode(routerId: string): PreviewNode {
  const channel = (i: number, capacity: number, outbound: number, state: PreviewChannel["state"] = "ready") => ({
    id: stableHex(`${routerId}-ch${i}`, 16),
    alias: KNOWN_PEERS[i]?.alias ?? null,
    peer: peerKey(i, routerId),
    capacity,
    outbound,
    inbound: state === "pending" ? 0 : capacity - outbound,
    state,
    confirmations: state === "pending" ? 1 : CHANNEL_CONFIRMATIONS,
  });
  return {
    nodeId: `03${stableHex(routerId, 64)}`,
    blockHeight: 287_431,
    nodeWallet: 1_250_000,
    channels: [
      channel(0, 2_000_000, 1_240_000),
      channel(1, 1_000_000, 310_000),
      channel(2, 500_000, 500_000, "pending"),
      channel(3, 3_000_000, 2_150_000),
    ],
    swaps: [
      { id: stableHex(`${routerId}-s0`, 64), direction: "in", phase: "Settled", amount: 250_000, fee: 1_120 },
      { id: stableHex(`${routerId}-s1`, 64), direction: "out", phase: "Waiting for funding", amount: 80_000, fee: 520 },
      { id: stableHex(`${routerId}-s2`, 64), direction: "in", phase: "Settled", amount: 1_000_000, fee: 4_120 },
    ],
  };
}

interface PreviewNodesState {
  nodes: Record<string, PreviewNode>;
  openChannel: (routerId: string, uri: string, amount: number, fee: number) => void;
  closeChannel: (routerId: string, channelId: string, fee: number) => void;
  moveFunds: (routerId: string, delta: number) => void;
}

export const usePreviewNodes = create<PreviewNodesState>((set, get) => {
  const update = (routerId: string, change: (node: PreviewNode) => PreviewNode) =>
    set((s) => ({ nodes: { ...s.nodes, [routerId]: change(s.nodes[routerId] ?? sampleNode(routerId)) } }));
  const updateChannel = (routerId: string, id: string, change: (c: PreviewChannel) => PreviewChannel | null) =>
    update(routerId, (node) => ({
      ...node,
      channels: node.channels.flatMap((c) => (c.id === id ? (change(c) ?? []) : [c])),
    }));

  const confirm = (routerId: string, id: string) =>
    setTimeout(() => {
      let done = true;
      updateChannel(routerId, id, (c) => {
        // A close started while pending ends the count; it must not reopen the channel.
        if (c.state !== "pending") return c;
        const confirmations = c.confirmations + 1;
        done = confirmations >= CHANNEL_CONFIRMATIONS;
        return done ? { ...c, confirmations, state: "ready", inbound: c.capacity - c.outbound } : { ...c, confirmations };
      });
      if (!done) confirm(routerId, id);
    }, STEP_MS);

  return {
    nodes: {},
    openChannel: (routerId, uri, amount, fee) => {
      const id = randomHex(8);
      const pubkey = uri.split("@")[0];
      update(routerId, (node) => ({
        ...node,
        nodeWallet: node.nodeWallet - amount - fee,
        channels: [
          ...node.channels,
          {
            id,
            alias: KNOWN_PEERS.find((p) => p.uri.startsWith(pubkey))?.alias ?? null,
            peer: pubkey,
            capacity: amount,
            outbound: amount,
            inbound: 0,
            state: "pending",
            confirmations: 0,
          },
        ],
      }));
      confirm(routerId, id);
    },
    closeChannel: (routerId, channelId, fee) => {
      updateChannel(routerId, channelId, (c) => ({ ...c, state: "closing" }));
      setTimeout(() => {
        const closed = (get().nodes[routerId] ?? sampleNode(routerId)).channels.find((c) => c.id === channelId);
        if (!closed) return;
        updateChannel(routerId, channelId, () => null);
        update(routerId, (node) => ({ ...node, nodeWallet: node.nodeWallet + Math.max(0, closed.outbound - fee) }));
      }, STEP_MS * 2);
    },
    moveFunds: (routerId, delta) => update(routerId, (node) => ({ ...node, nodeWallet: node.nodeWallet + delta })),
  };
});

export function usePreviewNode(routerId: string) {
  const stored = usePreviewNodes((s) => s.nodes[routerId]);
  return useMemo(() => stored ?? sampleNode(routerId), [stored, routerId]);
}
