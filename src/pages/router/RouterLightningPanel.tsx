import { ArrowDownLeft, ArrowUpRight, ChevronDown, Cpu, Plus, QrCode, RefreshCw, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  closeRouterChannel,
  fundRouterNode,
  getRouterLightning,
  getRouterNodeAddress,
  openRouterChannel,
  recoverRouterLightningSwaps,
  sweepRouterNode,
} from "../../api/commands";
import type { RouterChannel, RouterLightning } from "../../api/types";
import {
  AddressQr,
  BalanceAmount,
  Card,
  CopyButton,
  Disclosure,
  EmptyState,
  Identifier,
  Modal,
  Notice,
  SatsAmount,
  StatusChip,
} from "../../components/ui/display";
import { Button, FeeRateField, MenuButton, SegmentedToggle, TextField } from "../../components/ui/inputs";
import { chosenFeeRate, type FeeChoice, useFeeEstimate } from "../../lib/fee-rate";
import { KNOWN_PEERS } from "../../lib/lightning-peers";
import { formatNumber, parsePositiveSats } from "../../lib/wallet-format";
import { useToastStore } from "../../store/toast";

const LABEL = "font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle";
const PEER_URI = /^(0[23][0-9a-f]{64})@[^\s@]+:\d{1,5}$/i;
const REFRESH_MS = 15_000;

type ChannelFilter = "all" | "ready" | "pending";

const short = (value: string) => (value.length > 18 ? `${value.slice(0, 8)}…${value.slice(-8)}` : value);

function ChannelState({ channel, stale }: { channel: RouterChannel; stale: boolean }) {
  if (stale) return <StatusChip tone="subtle">Unknown</StatusChip>;
  if (channel.state === "ready" && !channel.usable) return <StatusChip tone="warning">Offline</StatusChip>;
  if (channel.state === "ready") return <StatusChip tone="success">Ready</StatusChip>;
  if (channel.state === "closed") return <StatusChip tone="subtle">Closed</StatusChip>;
  if (channel.state === "open_failed") return <StatusChip tone="danger">Failed</StatusChip>;
  const conf = channel.confirmations !== null ? ` · ${channel.confirmations} ${channel.confirmations === 1 ? "confirmation" : "confirmations"}` : "";
  return <StatusChip tone="warning">Pending{conf}</StatusChip>;
}

function channelDotClass(channel: RouterChannel, stale: boolean): string {
  if (stale) return "bg-subtle";
  if (channel.state === "ready" && channel.usable) {
    return "bg-success shadow-[0_0_10px_color-mix(in_oklab,var(--color-success)_50%,transparent)]";
  }
  if (channel.state === "open_failed") {
    return "bg-danger shadow-[0_0_10px_color-mix(in_oklab,var(--color-danger)_45%,transparent)]";
  }
  if (channel.state === "closed") return "bg-subtle";
  return "bg-warning shadow-[0_0_10px_color-mix(in_oklab,var(--color-warning)_45%,transparent)]";
}

function ChannelCard({
  channel,
  stale,
  onClose,
}: {
  channel: RouterChannel;
  /** The node stopped answering, so the state shown is only the last one it reported. */
  stale: boolean;
  onClose: () => void;
}) {
  const alias = KNOWN_PEERS.find((p) => p.uri.startsWith(`${channel.counterparty}@`))?.alias;
  const locked = Math.max(0, channel.capacity - channel.outbound - channel.inbound);
  const denom = channel.capacity > 0 ? channel.capacity : channel.outbound + channel.inbound;
  const sendPct = denom > 0 ? Math.round((channel.outbound / denom) * 100) : 0;
  const lockedPct = denom > 0 ? Math.min(100 - sendPct, Math.round((locked / denom) * 100)) : 0;
  const pending = channel.state === "pending";
  const closable = channel.state !== "closed" && channel.state !== "open_failed";

  return (
    <article className="lift flex flex-col rounded-card border border-line-strong bg-surface-raised/55 p-5 transition-colors hover:border-primary/35">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${channelDotClass(channel, stale)}`} />
          <div className="min-w-0">
            <span className="block font-mono text-[9.5px] uppercase tracking-[0.16em] text-subtle">
              Peer node
            </span>
            <div className="flex items-center gap-1.5">
              <span
                className="truncate font-mono text-[13.5px] font-semibold text-foreground"
                title={`Lightning peer node ID (not a Bitcoin address): ${channel.counterparty}`}
              >
                {alias ?? short(channel.counterparty)}
              </span>
              <CopyButton text={channel.counterparty} title="Copy peer node ID (not a Bitcoin address)" />
            </div>
            {alias && (
              <span
                className="block truncate font-mono text-[10.5px] text-subtle"
                title={`Lightning peer node ID: ${channel.counterparty}`}
              >
                {short(channel.counterparty)}
              </span>
            )}
          </div>
        </div>
        <div className="shrink-0">
          <ChannelState channel={channel} stale={stale} />
        </div>
      </div>

      <div className="mt-4 grid grid-cols-3 overflow-hidden rounded-control border border-line bg-line max-[460px]:grid-cols-1 [&>*]:bg-surface/80 [&>*]:px-3 [&>*]:py-2.5 [&>*:not(:last-child)]:mr-px max-[460px]:[&>*:not(:last-child)]:mr-0 max-[460px]:[&>*:not(:last-child)]:mb-px">
        <div className="min-w-0">
          <span className="block font-mono text-[9.5px] uppercase tracking-[0.16em] text-subtle">Capacity</span>
          <strong className="mt-1 block truncate text-[13.5px] font-semibold leading-none text-foreground">
            <SatsAmount sats={channel.capacity} />
          </strong>
        </div>
        <div className="min-w-0">
          <span className="block font-mono text-[9.5px] uppercase tracking-[0.16em] text-subtle">Can send</span>
          <strong className="mt-1 block truncate text-[13.5px] font-semibold leading-none text-primary">
            <SatsAmount sats={channel.outbound} />
          </strong>
        </div>
        <div className="min-w-0">
          <span className="block font-mono text-[9.5px] uppercase tracking-[0.16em] text-subtle">Can receive</span>
          <strong className="mt-1 block truncate text-[13.5px] font-semibold leading-none text-foreground">
            <SatsAmount sats={channel.inbound} />
          </strong>
        </div>
      </div>

      <div className="mt-3.5">
        <div className="flex h-2 overflow-hidden rounded-pill bg-line-strong">
          {pending ? (
            <div className="h-full w-full bg-[repeating-linear-gradient(135deg,var(--color-primary)_0_6px,transparent_6px_12px)] opacity-60" />
          ) : (
            <>
              <div
                className="h-full bg-primary transition-[width] duration-300"
                style={{ width: `${sendPct}%` }}
              />
              {lockedPct > 0 && (
                <div
                  className="h-full bg-warning/65 transition-[width] duration-300"
                  style={{ width: `${lockedPct}%` }}
                  title={`${formatNumber(locked)} sats reserved (pending swap or channel reserve)`}
                />
              )}
            </>
          )}
        </div>
        <div className="mt-1.5 flex items-center justify-between gap-2 font-mono text-[10.5px] text-subtle">
          <span>
            {pending ? "Waiting for confirmations" : `${sendPct}% spendable`}
          </span>
          <span>{channel.isOutbound ? "Opened by you" : "Opened by peer"}</span>
        </div>
        {!pending && locked > 0 && (
          <p className="mt-1 font-mono text-[10.5px] text-warning">
            {formatNumber(locked)} sats reserved (pending swap or channel reserve)
          </p>
        )}
      </div>

      <div className="mt-auto pt-4">
        <div className="flex items-center justify-between gap-3 border-t border-line pt-3.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-subtle">Channel ID</span>
            <span
              className="truncate font-mono text-[11px] text-muted"
              title={`Lightning channel ID (not a Bitcoin address): ${channel.channelId}`}
            >
              {short(channel.channelId)}
            </span>
            <CopyButton text={channel.channelId} title="Copy channel ID (not a Bitcoin address)" />
          </div>
          {closable && (
            <MenuButton
              size="sm"
              variant="secondary"
              label="Close"
              up
              items={[
                { label: "Regular close", description: "Close the channel directly.", onSelect: onClose },
                {
                  label: "Swap close",
                  description: "Close the channel, then swap its coins. More privacy, higher cost.",
                  unavailable: "Soon",
                },
              ]}
            />
          )}
        </div>
      </div>
    </article>
  );
}

/** Writes into the peer field rather than replacing it, so a pasted URI is never second-class. */
function PeerPicker({ value, onPick }: { value: string; onPick: (uri: string) => void }) {
  const [open, setOpen] = useState(false);
  const selected = KNOWN_PEERS.find((p) => p.uri === value.trim());
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[12.5px] font-medium text-muted">Peer</span>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex h-10 items-center justify-between gap-3 rounded-control border border-line bg-surface-raised px-3 text-left text-[13px] outline-none focus-visible:shadow-ring"
      >
        <span className={selected ? "text-foreground" : "text-subtle"}>
          {selected?.alias ?? "Choose a known node, or paste an address"}
        </span>
        <ChevronDown
          size={15}
          strokeWidth={2}
          className={`flex-none text-subtle transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <div className="flex max-h-56 flex-col overflow-y-auto rounded-control border border-line-strong bg-surface-raised">
          {KNOWN_PEERS.map((peer) => (
            <button
              key={peer.uri}
              type="button"
              onClick={() => {
                onPick(peer.uri);
                setOpen(false);
              }}
              className={`flex flex-col gap-0.5 px-3.5 py-2 text-left outline-none hover:bg-[var(--color-hover)] focus-visible:bg-[var(--color-hover)] ${
                peer.uri === selected?.uri ? "bg-[var(--color-hover)]" : ""
              }`}
            >
              <span className="font-mono text-[12.5px] text-foreground">{peer.alias}</span>
              <span className="font-mono text-[10.5px] text-subtle">{short(peer.uri.split("@")[0])}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function OpenChannelModal({
  routerId,
  nodeWallet,
  onClose,
  onFund,
  onOpened,
}: {
  routerId: string;
  nodeWallet: number;
  onClose: () => void;
  onFund: (prefill: number) => void;
  onOpened: () => void;
}) {
  const pushToast = useToastStore((s) => s.push);
  const pushFailure = useToastStore((s) => s.pushFailure);
  const [peer, setPeer] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [visibility, setVisibility] = useState<"private" | "public">("public");
  const [pushInput, setPushInput] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const amount = parsePositiveSats(amountInput) ?? 0;
  const push = parsePositiveSats(pushInput) ?? 0;
  const trimmed = peer.trim();
  const peerError = trimmed && !PEER_URI.test(trimmed) ? "Enter the peer as pubkey@host:port, for example 02ab…@192.0.2.1:9735." : undefined;
  const pushError =
    pushInput.trim() && pushInput.trim() !== "0" && !push ? "Enter a whole number of sats." :
    push > 0 && amount > 0 && push >= amount ? "Push amount must be less than the channel amount." : undefined;
  const shortage = amount > nodeWallet ? amount - nodeWallet : 0;
  const valid = PEER_URI.test(trimmed) && amount > 0 && shortage === 0 && !pushError;

  async function submit() {
    if (!valid || submitting) return;
    setSubmitting(true);
    try {
      await openRouterChannel(
        routerId,
        trimmed,
        amount,
        push > 0 ? push : null,
        visibility === "public",
      );
      pushToast("success", "Channel opening. It becomes usable once its funding transaction confirms.");
      onOpened();
      onClose();
    } catch (e) {
      pushFailure(e, "Could not open channel.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal title="Open channel" onClose={submitting ? () => {} : onClose}>
      <div className="flex flex-col gap-4">
        <PeerPicker value={peer} onPick={setPeer} />
        <TextField
          label="Peer address"
          placeholder="02…@host:9735"
          value={peer}
          onChange={(e) => setPeer(e.target.value)}
          error={peerError}
          hint="Paste the peer as pubkey@host:port"
        />
        <TextField
          label="Amount (sats)"
          inputMode="numeric"
          placeholder="0"
          value={amountInput}
          onChange={(e) => setAmountInput(e.target.value)}
          hint={`Lightning node wallet: ${formatNumber(nodeWallet)} sats available`}
        />
        {shortage > 0 && (
          <Notice tone="warning">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>The Lightning node wallet needs {formatNumber(shortage)} more sats.</span>
              <Button size="sm" variant="secondary" onClick={() => onFund(shortage)}>
                Fund from router wallet
              </Button>
            </div>
          </Notice>
        )}
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-3">
            <span className="text-[12.5px] font-medium text-muted">Visibility</span>
            <SegmentedToggle
              groupId="ln-open-visibility"
              value={visibility}
              onChange={setVisibility}
              options={[
                { value: "private", label: "Private" },
                { value: "public", label: "Public" },
              ]}
            />
          </div>
          <p className="text-[11.5px] text-subtle">
            {visibility === "public"
              ? "Public: announced to the Lightning network so others can route through it."
              : "Private: not announced to the network. Still works for swaps."}
          </p>
        </div>
        <Disclosure label="Advanced options">
          <TextField
            label="Push to peer (sats, optional)"
            inputMode="numeric"
            placeholder="0"
            value={pushInput}
            onChange={(e) => setPushInput(e.target.value)}
            error={pushError}
            hint="Sends this many sats to the peer when the channel opens, so you can receive right away. This cannot be undone."
          />
        </Disclosure>
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button disabled={!valid} loading={submitting} onClick={() => void submit()}>
            Open channel
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function NodeAddressModal({
  routerId,
  onClose,
}: {
  routerId: string;
  onClose: () => void;
}) {
  const [address, setAddress] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchAddress = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setAddress(await getRouterNodeAddress(routerId));
    } catch (e) {
      setError((e as { message?: string })?.message ?? "Could not create a Lightning node deposit address.");
    } finally {
      setLoading(false);
    }
  }, [routerId]);

  useEffect(() => {
    void fetchAddress();
  }, [fetchAddress]);

  return (
    <Modal title="Deposit to Lightning node wallet" onClose={onClose}>
      <div className="flex flex-col gap-4">
        <p className="text-[12.5px] leading-5 text-muted">
          Send on-chain bitcoin to this address to add funds to this router&apos;s Lightning node wallet.
        </p>
        {error ? (
          <Notice tone="warning">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{error}</span>
              <Button size="sm" variant="secondary" onClick={() => void fetchAddress()}>
                Retry
              </Button>
            </div>
          </Notice>
        ) : (
          <div className="flex flex-col items-center gap-4 rounded-control border border-line bg-surface-raised p-5">
            <AddressQr address={address} alt="Lightning node deposit address QR code" />
            <div className="flex w-full flex-col gap-1.5 border-t border-line pt-3.5">
              <span className={LABEL}>On-chain address</span>
              {loading && !address ? (
                <span className="font-mono text-[12px] text-subtle">Generating address…</span>
              ) : address ? (
                <div className="flex items-start justify-between gap-2">
                  <Identifier value={address} className="text-[12px] leading-5 text-foreground" />
                  <CopyButton text={address} title="Copy deposit address" />
                </div>
              ) : null}
            </div>
          </div>
        )}
        <div className="flex justify-between gap-2 border-t border-line pt-4">
          <Button variant="secondary" loading={loading} onClick={() => void fetchAddress()}>
            New address
          </Button>
          <Button variant="secondary" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function CloseChannelModal({
  routerId,
  channel,
  onClose,
  onClosed,
}: {
  routerId: string;
  channel: RouterChannel;
  onClose: () => void;
  onClosed: () => void;
}) {
  const pushToast = useToastStore((s) => s.push);
  const pushFailure = useToastStore((s) => s.pushFailure);
  const [kind, setKind] = useState<"coop" | "force">("coop");
  const [submitting, setSubmitting] = useState(false);

  async function submit() {
    if (submitting) return;
    setSubmitting(true);
    try {
      await closeRouterChannel(routerId, channel.userChannelId, channel.counterparty, kind === "force");
      pushToast(
        "success",
        kind === "force"
          ? "Force close broadcast. Funds go to the Lightning node wallet after the channel delay."
          : "Channel closing. Funds go to the Lightning node wallet once the close confirms.",
      );
      onClosed();
      onClose();
    } catch (e) {
      pushFailure(e, "Could not close channel.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal title="Close channel" onClose={submitting ? () => {} : onClose}>
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5 rounded-control border border-line bg-surface-raised px-3.5 py-3 text-[12px]">
          <div className="flex justify-between gap-3">
            <span className="text-subtle">Peer</span>
            <span className="font-mono text-foreground">{short(channel.counterparty)}</span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-subtle">Capacity</span>
            <SatsAmount sats={channel.capacity} className="text-foreground" />
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-subtle">Your balance</span>
            <SatsAmount sats={channel.outbound} className="text-primary" />
          </div>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-[12.5px] font-medium text-muted">Close type</span>
          <SegmentedToggle
            groupId="ln-close-kind"
            value={kind}
            onChange={setKind}
            options={[
              { value: "coop", label: "Cooperative" },
              { value: "force", label: "Force close" },
            ]}
          />
        </div>
        {kind === "force" ? (
          <Notice tone="warning">
            Your balance is locked until the channel&apos;s delay ends (often about two weeks), and fees are higher.
          </Notice>
        ) : (
          <p className="text-[12px] text-subtle">
            After the close confirms, the funds go to the Lightning node wallet. Use &ldquo;Move to router wallet&rdquo; to send them back.
          </p>
        )}
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button
            className={kind === "force" ? "bg-danger text-white hover:bg-danger/90" : undefined}
            loading={submitting}
            onClick={() => void submit()}
          >
            {kind === "force" ? "Force close" : "Close channel"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function NodeFundsModal({
  routerId,
  direction,
  nodeWallet,
  initialAmount,
  onClose,
  onDone,
}: {
  routerId: string;
  direction: "fund" | "sweep";
  nodeWallet: number;
  initialAmount?: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const pushToast = useToastStore((s) => s.push);
  const pushFailure = useToastStore((s) => s.pushFailure);
  const { fees, failed: feesFailed, retry: loadFees } = useFeeEstimate();
  const [feeKey, setFeeKey] = useState<FeeChoice>("fast");
  const [customFeeRate, setCustomFeeRate] = useState("");
  const [amountInput, setAmountInput] = useState(initialAmount ? String(initialAmount) : "");
  const [sweepAll, setSweepAll] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const amount = parsePositiveSats(amountInput) ?? 0;
  const feeRate = chosenFeeRate(fees, feeKey, customFeeRate);
  const valid =
    direction === "fund"
      ? amount > 0 && feeRate > 0
      : (sweepAll ? nodeWallet > 0 : amount > 0 && amount <= nodeWallet) && feeRate > 0;

  async function submit() {
    if (!valid || submitting) return;
    setSubmitting(true);
    try {
      if (direction === "fund") {
        await fundRouterNode(routerId, amount, feeRate);
        pushToast("success", `Sent ${formatNumber(amount)} sats to the Lightning node wallet.`);
      } else {
        await sweepRouterNode(routerId, sweepAll ? null : amount, Math.max(1, Math.round(feeRate)));
        pushToast(
          "success",
          sweepAll
            ? "Moving all spendable funds to the router wallet."
            : `Sent ${formatNumber(amount)} sats to the router wallet.`,
        );
      }
      onDone();
      onClose();
    } catch (e) {
      pushFailure(e, direction === "fund" ? "Could not send funds to the Lightning node wallet." : "Could not move funds to the router wallet.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      title={direction === "fund" ? "Move from router wallet to Lightning node" : "Move to router wallet"}
      onClose={submitting ? () => {} : onClose}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <TextField
            label="Amount (sats)"
            inputMode="numeric"
            placeholder={sweepAll ? "All spendable" : "0"}
            value={sweepAll ? "" : amountInput}
            disabled={sweepAll}
            onChange={(e) => setAmountInput(e.target.value)}
            hint={
              direction === "fund"
                ? "Sends on-chain from this router's wallet to its Lightning node wallet."
                : `Lightning node wallet: ${formatNumber(nodeWallet)} sats spendable`
            }
          />
          {direction === "sweep" && (
            <button
              type="button"
              onClick={() => setSweepAll((v) => !v)}
              className="w-fit font-mono text-[11px] text-primary hover:underline"
            >
              {sweepAll ? "Enter specific amount" : "Use max (all spendable)"}
            </button>
          )}
        </div>
        <FeeRateField
          fees={fees}
          failed={feesFailed}
          onRetry={loadFees}
          choice={feeKey}
          onChoice={setFeeKey}
          custom={customFeeRate}
          onCustom={setCustomFeeRate}
        />
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button disabled={!valid} loading={submitting} onClick={() => void submit()}>
            {direction === "fund" ? "Send to Lightning node" : "Move to router wallet"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export function RouterLightningPanel({
  routerId,
  running,
  warning,
  onOpenSettings,
}: {
  routerId: string;
  running: boolean;
  /** The router's own Lightning warning; it replaces this panel's error so a down node reads once. */
  warning?: string;
  onOpenSettings: () => void;
}) {
  const [data, setData] = useState<RouterLightning | null>(null);
  const [recovering, setRecovering] = useState(false);
  const pushToast = useToastStore((s) => s.push);
  const pushFailure = useToastStore((s) => s.pushFailure);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ChannelFilter>("all");
  const [openModal, setOpenModal] = useState(false);
  const [addressModal, setAddressModal] = useState(false);
  const [closing, setClosing] = useState<RouterChannel | null>(null);
  const [fundsModal, setFundsModal] = useState<{ direction: "fund" | "sweep"; initial?: number } | null>(null);
  const inFlight = useRef(false);
  const queued = useRef(false);

  const load = useCallback(async () => {
    if (!running) {
      setData(null);
      setError(null);
      return;
    }
    if (inFlight.current) {
      queued.current = true;
      return;
    }
    inFlight.current = true;
    setLoading(true);
    try {
      const next = await getRouterLightning(routerId);
      setData(next);
      setError(null);
    } catch (e) {
      setError((e as { message?: string })?.message ?? "Could not reach the Lightning node.");
    } finally {
      inFlight.current = false;
      setLoading(false);
      if (queued.current) {
        queued.current = false;
        void load();
      }
    }
  }, [routerId, running]);

  useEffect(() => {
    void load();
    if (!running) return;
    const id = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(id);
  }, [load, running]);

  async function recover() {
    if (recovering) return;
    setRecovering(true);
    try {
      const examined = await recoverRouterLightningSwaps(routerId);
      pushToast("success", examined === 0
        ? "No stuck Lightning swaps to recover."
        : `Checked ${examined} Lightning ${examined === 1 ? "swap" : "swaps"}. Any still in progress are listed below.`);
    } catch (e) {
      pushFailure(e, "Could not run Lightning recovery.");
    } finally {
      void load();
      setRecovering(false);
    }
  }

  const channels = data?.channels ?? [];
  const channelCounts = useMemo(
    () => ({
      all: channels.length,
      ready: channels.filter((ch) => ch.state === "ready").length,
      pending: channels.filter((ch) => ch.state === "pending").length,
    }),
    [channels],
  );
  const visibleChannels = useMemo(
    () => (filter === "all" ? channels : channels.filter((ch) => ch.state === filter)),
    [channels, filter],
  );

  // The page hides its own copy of `warning` on this tab, so every state here must show it.
  const warningNotice = warning && <Notice tone="warning">{warning}</Notice>;

  if (!running) {
    return (
      <div className="flex flex-col gap-3">
        {warningNotice}
        <Notice tone="primary">Start the router to reach its Lightning node.</Notice>
      </div>
    );
  }

  if (loading && !data) {
    return (
      <div className="flex flex-col gap-3">
        {warningNotice}
        <Card className="border-line-strong p-6 text-[13px] text-muted">Loading Lightning node status…</Card>
      </div>
    );
  }

  if (error && !data) {
    return (
      <Notice tone="warning">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>{warning ?? error}</span>
          <Button size="sm" variant="secondary" onClick={() => void load()}>
            Retry
          </Button>
        </div>
      </Notice>
    );
  }

  if (!data || !data.configured) {
    return (
      <div className="flex flex-col gap-3">
        {warningNotice}
        <Card className="flex flex-col gap-4 border-line-strong p-6">
          <div className="flex items-center gap-2.5">
            <span className="flex h-[32px] w-[32px] items-center justify-center rounded-full border border-primary/40 bg-primary/[0.08] text-primary">
              <Zap size={16} strokeWidth={2} />
            </span>
            <div>
              <h2 className="font-header text-[16px] font-bold text-foreground">Lightning</h2>
              <p className="text-[12.5px] text-muted">
                Serve Lightning swaps directly from this router&apos;s channels.
              </p>
            </div>
          </div>
          <p className="text-[12.5px] leading-5 text-subtle">
            Point this router at your running Lightning node in Settings → Lightning node, then restart the router.
          </p>
          <div>
            <Button size="sm" onClick={onOpenSettings}>
              Configure Lightning node
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  if (!data.connected || !data.node || !data.balances) {
    return (
      <Notice tone="warning">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>
            {warning ??
              "This router cannot reach its Lightning node. Make sure the node is running, check its address and key files in Settings → Lightning node, then restart the router."}
          </span>
          <Button size="sm" variant="secondary" onClick={onOpenSettings}>
            Open settings
          </Button>
        </div>
      </Notice>
    );
  }

  const totalBalance = data.balances.nodeOnchainTotal + data.balances.lightningTotal;
  const pendingOnchain = Math.max(
    0,
    data.balances.nodeOnchainTotal - data.balances.nodeOnchainSpendable - data.balances.anchorReserve,
  );
  const totalLiquidity = data.canSend + data.canReceive;
  const outboundShare = totalLiquidity > 0 ? Math.round((data.canSend / totalLiquidity) * 100) : 0;
  const readyChannels = channelCounts.ready;
  // A warning here means the node stopped answering, whatever the last load returned.
  const stale = Boolean(warning || error);

  return (
    <div className="flex flex-col gap-5">
      {(warning || error) && (
        <Notice tone="warning">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>{warning ? (error ? `${warning} Showing last known state.` : warning) : `Showing last known state — ${error}`}</span>
            <Button size="sm" variant="secondary" onClick={() => void load()}>
              Retry
            </Button>
          </div>
        </Notice>
      )}

      <div className="grid grid-cols-[1.45fr_repeat(2,1fr)] gap-4 max-[1000px]:grid-cols-2 max-[680px]:grid-cols-1">
        <Card className="row-span-2 flex flex-col justify-between border-primary/30 p-6 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_18px_55px_-38px_color-mix(in_oklab,var(--color-primary)_65%,transparent)] max-[1000px]:col-span-2 max-[680px]:col-span-1">
          <div>
            <div className="flex items-center justify-between">
              <span className={LABEL}>Total Lightning balance</span>
              <span className="grid h-8 w-8 place-items-center rounded-control border border-primary/25 bg-primary/10 text-primary">
                <Zap size={15} />
              </span>
            </div>
            <strong className="mt-4 block text-[38px] font-bold leading-none text-primary">
              <BalanceAmount sats={totalBalance} size="hero" />
            </strong>
            <p className="mt-2 text-[12px] text-muted">
              Lightning node wallet + {channels.length} {channels.length === 1 ? "channel" : "channels"}
            </p>
            <div
              className="mt-5 grid grid-cols-2 overflow-hidden rounded-control border border-line bg-line
                [&>*]:bg-surface/75 [&>*]:p-3 [&>*:nth-child(odd)]:mr-px [&>*:nth-child(-n+2)]:mb-px"
            >
              <span className="text-[11px] text-muted">
                Lightning node wallet
                <strong className="mt-1 block text-[16px] font-semibold leading-none text-foreground">
                  <BalanceAmount sats={data.balances.nodeOnchainSpendable} />
                </strong>
                {(pendingOnchain > 0 || data.balances.anchorReserve > 0) && (
                  <span className="mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5 font-mono text-[10px] text-subtle">
                    {pendingOnchain > 0 && <span>+{formatNumber(pendingOnchain)} unconfirmed</span>}
                    {data.balances.anchorReserve > 0 && (
                      <span>{formatNumber(data.balances.anchorReserve)} reserve</span>
                    )}
                  </span>
                )}
              </span>
              <span className="text-[11px] text-muted">
                Lightning balance
                <strong className="mt-1 block text-[16px] font-semibold leading-none text-primary">
                  <BalanceAmount sats={data.balances.lightningTotal} />
                </strong>
              </span>
              <span className="text-[11px] text-muted">
                Can send
                <strong className="mt-1 block text-[16px] font-semibold leading-none text-success">
                  <BalanceAmount sats={data.canSend} />
                </strong>
              </span>
              <span className="text-[11px] text-muted">
                Can receive
                <strong className="mt-1 block text-[16px] font-semibold leading-none text-foreground">
                  <BalanceAmount sats={data.canReceive} />
                </strong>
              </span>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap gap-2 border-t border-line pt-4">
            <Button size="sm" variant="secondary" onClick={() => setAddressModal(true)}>
              <QrCode size={13} />
              Deposit
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setFundsModal({ direction: "fund" })}>
              Fund from router wallet
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={data.balances.nodeOnchainSpendable === 0}
              onClick={() => setFundsModal({ direction: "sweep" })}
            >
              Move to router wallet
            </Button>
          </div>
        </Card>

        <Card className="flex flex-col justify-between border-line-strong p-5 transition-colors duration-200 hover:border-primary/30">
          <div className="absolute inset-x-5 top-0 h-px bg-primary opacity-55" />
          <div className="flex items-center justify-between gap-2">
            <span className={LABEL}>Node ID</span>
            <div className="flex items-center gap-1.5">
              <CopyButton text={data.node.nodeId} title="Copy node ID" />
              <button
                type="button"
                onClick={() => void load()}
                disabled={loading}
                aria-label="Refresh Lightning node"
                className="grid h-7 w-7 place-items-center rounded-control border border-line text-subtle hover:text-foreground disabled:opacity-40"
              >
                <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
              </button>
            </div>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <Cpu size={14} className="flex-none text-primary" />
            <span
              className="truncate font-mono text-[14px] font-semibold text-foreground"
              title={data.node.nodeId}
            >
              {short(data.node.nodeId)}
            </span>
          </div>
          <div className="mt-3 flex items-center justify-between gap-2">
            <StatusChip tone={stale ? "subtle" : "success"}>Block {formatNumber(data.node.blockHeight)}</StatusChip>
            <span className="font-mono text-[11px] text-subtle">{stale ? "Last known" : "Synced"}</span>
          </div>
        </Card>

        <Card className="flex flex-col justify-between border-line-strong p-5 transition-colors duration-200 hover:border-primary/30">
          <div className="absolute inset-x-5 top-0 h-px bg-success opacity-55" />
          <div className="flex items-center justify-between gap-2">
            <span className={LABEL}>Liquidity</span>
            <span className="font-mono text-[11px] text-subtle">
              {totalLiquidity > 0 ? `${outboundShare}% outbound` : "No channels ready"}
            </span>
          </div>
          <div className="mt-3">
            <div className="h-2 overflow-hidden rounded-pill bg-line-strong">
              <div
                className="h-full bg-primary transition-[width] duration-300"
                style={{ width: `${outboundShare}%` }}
              />
            </div>
            <div className="mt-2 flex justify-between gap-2 font-mono text-[11px] text-subtle">
              <span>
                Out <SatsAmount sats={data.canSend} className="text-primary" />
              </span>
              <span>
                In <SatsAmount sats={data.canReceive} className="text-muted" />
              </span>
            </div>
          </div>
          <p className="mt-2.5 text-[11.5px] text-muted">
            {stale
              ? "Channel states unknown until the node answers"
              : `${readyChannels} ready of ${channels.length} ${channels.length === 1 ? "channel" : "channels"}`}
          </p>
        </Card>

        <Card className="flex flex-col justify-between border-line-strong p-5 transition-colors duration-200 hover:border-primary/30">
          <div className="absolute inset-x-5 top-0 h-px bg-primary opacity-55" />
          <div className="flex items-center justify-between gap-2">
            <span className={LABEL}>On-chain → Lightning</span>
            <StatusChip tone={data.canSend > 0 ? "primary" : "subtle"}>
              {data.canSend > 0 ? "Active" : "Idle"}
            </StatusChip>
          </div>
          <strong className="mt-3 flex items-center gap-1.5 text-[22px] font-bold leading-none text-primary">
            <ArrowUpRight size={16} className="flex-none" />
            <BalanceAmount sats={data.canSend} />
          </strong>
          <p className="mt-2.5 text-[11.5px] text-muted">Available for On-chain → Lightning swaps</p>
        </Card>

        <Card className="flex flex-col justify-between border-line-strong p-5 transition-colors duration-200 hover:border-primary/30">
          <div className="absolute inset-x-5 top-0 h-px bg-primary opacity-55" />
          <div className="flex items-center justify-between gap-2">
            <span className={LABEL}>Lightning → On-chain</span>
            <StatusChip tone={data.canReceive > 0 ? "primary" : "subtle"}>
              {data.canReceive > 0 ? "Active" : "Idle"}
            </StatusChip>
          </div>
          <strong
            className={`mt-3 flex items-center gap-1.5 text-[22px] font-bold leading-none ${
              data.canReceive > 0 ? "text-primary" : "text-muted"
            }`}
          >
            <ArrowDownLeft size={16} className="flex-none" />
            <BalanceAmount sats={data.canReceive} />
          </strong>
          <p className="mt-2.5 text-[11.5px] text-muted">Available for Lightning → On-chain swaps</p>
        </Card>
      </div>

      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="font-header text-[16px] font-bold text-foreground">Channels</h3>
            {channels.length > 0 && (
              <SegmentedToggle
                groupId="ln-channel-filter"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: "all", label: "All", suffix: <span>{channelCounts.all}</span> },
                  { value: "ready", label: "Ready", suffix: <span>{channelCounts.ready}</span> },
                  { value: "pending", label: "Pending", suffix: <span>{channelCounts.pending}</span> },
                ]}
              />
            )}
          </div>
          <MenuButton
            size="sm"
            label="Open channel"
            icon={<Plus size={14} strokeWidth={2.2} />}
            items={[
              { label: "Regular open", description: "Open a channel directly.", onSelect: () => setOpenModal(true) },
              {
                label: "Swap open",
                description: "Open a channel after performing a swap. More privacy, higher cost.",
                unavailable: "Soon",
              },
            ]}
          />
        </div>

        {channels.length === 0 ? (
          <Card className="border-line-strong p-6">
            <EmptyState
              title="No channels yet"
              description="Fund the Lightning node wallet and open a channel to start serving Lightning swaps."
            />
          </Card>
        ) : visibleChannels.length === 0 ? (
          <Card className="border-line-strong p-6">
            <EmptyState title="No channels in this view" description="Choose another status filter." />
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {visibleChannels.map((ch) => (
              <ChannelCard key={ch.userChannelId} channel={ch} stale={stale} onClose={() => setClosing(ch)} />
            ))}
          </div>
        )}
      </section>

      {data.swaps.length > 0 && (
        <Card className="border-line-strong">
          <header className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3.5">
            <h3 className="font-header text-[14px] font-bold text-foreground">In-flight Lightning swaps</h3>
            <span className={LABEL}>{data.swaps.length}</span>
            <Button className="ml-auto" size="sm" variant="secondary" loading={recovering} onClick={() => void recover()}>
              Recover now
            </Button>
          </header>
          <div className="divide-y divide-line">
            {data.swaps.map((sw) => (
              <div key={sw.id} className="flex min-w-0 flex-col gap-2 px-5 py-4 text-[12px] text-muted">
                <div className="flex flex-wrap items-center gap-3">
                  <StatusChip tone={sw.direction === "in" ? "primary" : "subtle"}>
                    {sw.direction === "in" ? "On-chain → Lightning" : "Lightning → On-chain"}
                  </StatusChip>
                  <span>{sw.phase}</span>
                  <SatsAmount sats={sw.amount} className="font-semibold text-foreground" />
                  <span>Fee <SatsAmount sats={sw.fee} /></span>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
                  <span>Refund delay {sw.locktime} blocks</span>
                  {sw.fundingHeight !== null && <span>Funding height {sw.fundingHeight}</span>}
                  {sw.authorizedHeight !== null && <span>Claim authorized at block {sw.authorizedHeight}</span>}
                </div>
                <Disclosure label="Technical details">
                  <div className="flex flex-col gap-1.5 text-[11px]">
                    {[["Swap ID", sw.id], ["Funding output", sw.fundingOutpoint], ["Refund transaction", sw.refundTxid]].map(
                      ([label, value]) => value && (
                        <div key={label} className="flex flex-wrap items-center gap-2">
                          <span className="text-subtle">{label}</span>
                          <Identifier value={short(value)} />
                          <CopyButton text={value} title={`Copy ${label}`} />
                        </div>
                      ),
                    )}
                  </div>
                </Disclosure>
              </div>
            ))}
          </div>
        </Card>
      )}

      {openModal && (
        <OpenChannelModal
          routerId={routerId}
          nodeWallet={data.balances.nodeOnchainSpendable}
          onClose={() => setOpenModal(false)}
          onFund={(shortage) => {
            setOpenModal(false);
            setFundsModal({ direction: "fund", initial: shortage });
          }}
          onOpened={() => void load()}
        />
      )}
      {addressModal && (
        <NodeAddressModal routerId={routerId} onClose={() => setAddressModal(false)} />
      )}
      {closing && (
        <CloseChannelModal
          routerId={routerId}
          channel={closing}
          onClose={() => setClosing(null)}
          onClosed={() => void load()}
        />
      )}
      {fundsModal && (
        <NodeFundsModal
          routerId={routerId}
          direction={fundsModal.direction}
          nodeWallet={data.balances.nodeOnchainSpendable}
          initialAmount={fundsModal.initial}
          onClose={() => setFundsModal(null)}
          onDone={() => void load()}
        />
      )}
    </div>
  );
}
