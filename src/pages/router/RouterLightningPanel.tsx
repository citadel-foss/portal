import { ChevronDown, Plus } from "lucide-react";
import { useState } from "react";
import {
  BalanceAmount,
  Card,
  CopyButton,
  EmptyState,
  Modal,
  Notice,
  SatsAmount,
  StatStrip,
  StatusChip,
} from "../../components/ui/display";
import { Button, SegmentedToggle, TextField } from "../../components/ui/inputs";
import {
  KNOWN_PEERS,
  type PreviewChannel,
  PreviewNotice,
  SAMPLE_NETWORK_FEE,
  usePreviewNode,
  usePreviewNodes,
} from "../../lib/lightning-preview";
import { formatNumber } from "../../lib/wallet-format";
import { useToastStore } from "../../store/toast";

const LABEL = "font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle";
const PEER_URI = /^(0[23][0-9a-f]{64})@[^\s@]+:\d{1,5}$/i;

const short = (value: string) => (value.length > 18 ? `${value.slice(0, 8)}…${value.slice(-8)}` : value);
const sats = (input: string) => Math.floor(Number(input.replace(/\D/g, ""))) || 0;

function ChannelState({ channel }: { channel: PreviewChannel }) {
  if (channel.state === "ready") return <StatusChip tone="success">Ready</StatusChip>;
  if (channel.state === "closing") return <StatusChip tone="subtle">Closing</StatusChip>;
  return <StatusChip tone="warning">Pending · {channel.confirmations} conf</StatusChip>;
}

function LiquidityBar({
  outbound,
  inbound,
  pending = false,
}: {
  outbound: number;
  inbound: number;
  pending?: boolean;
}) {
  const total = outbound + inbound;
  const sendShare = total > 0 ? (outbound / total) * 100 : 0;
  return (
    <div className="min-w-45">
      <div className="h-1.5 overflow-hidden rounded-pill bg-line-strong">
        {pending ? (
          <div className="h-full w-full bg-[repeating-linear-gradient(135deg,var(--color-primary)_0_6px,transparent_6px_12px)] opacity-60" />
        ) : (
          <div className="h-full bg-primary" style={{ width: `${sendShare}%` }} />
        )}
      </div>
      <div className="mt-1.5 flex justify-between gap-3 font-mono text-[10px] text-subtle">
        <span>
          {pending ? "Pending" : "Can send"} <SatsAmount sats={outbound} className="text-primary" />
        </span>
        <span>
          Can receive <SatsAmount sats={inbound} className="text-muted" />
        </span>
      </div>
    </div>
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
          {selected?.alias ?? "Pick a well-known node, or paste one below"}
        </span>
        <ChevronDown
          size={15}
          strokeWidth={2}
          className={`flex-none text-subtle transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {/* In the flow rather than floating: the modal clips anything that overflows it. */}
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
}: {
  routerId: string;
  nodeWallet: number;
  onClose: () => void;
  onFund: () => void;
}) {
  const pushToast = useToastStore((s) => s.push);
  const openChannel = usePreviewNodes((s) => s.openChannel);
  const [peer, setPeer] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const amount = sats(amountInput);
  const total = amount > 0 ? amount + SAMPLE_NETWORK_FEE : 0;
  const peerValid = PEER_URI.test(peer.trim());
  const overFunds = total > nodeWallet;
  const max = Math.max(0, nodeWallet - SAMPLE_NETWORK_FEE);

  return (
    <Modal
      title="Open channel"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!peerValid || amount <= 0 || overFunds}
            onClick={() => {
              openChannel(routerId, peer.trim(), amount, SAMPLE_NETWORK_FEE);
              pushToast("success", "Channel opening. It is usable after it confirms.");
              onClose();
            }}
          >
            Open channel
          </Button>
        </>
      }
    >
      <PreviewNotice />
      <PeerPicker value={peer} onPick={setPeer} />
      <TextField
        label="Node URI"
        placeholder="pubkey@host:port"
        value={peer}
        onChange={(e) => setPeer(e.target.value)}
        error={peer.trim() && !peerValid ? "Expected pubkey@host:port" : undefined}
        autoComplete="off"
        spellCheck={false}
      />
      <div className="grid grid-cols-[1fr_auto] items-start gap-3">
        <TextField
          label="Amount (sats)"
          inputMode="numeric"
          placeholder="0"
          value={amountInput}
          onChange={(e) => setAmountInput(e.target.value.replace(/\D/g, ""))}
          hint={`Node wallet: ${formatNumber(nodeWallet)} sats`}
        />
        <Button variant="secondary" className="mt-[25px]" disabled={max <= 0} onClick={() => setAmountInput(String(max))}>
          Max
        </Button>
      </div>
      {overFunds && amount > 0 && (
        <Notice
          tone="warning"
          action={
            <Button size="sm" variant="secondary" onClick={onFund}>
              Fund node
            </Button>
          }
        >
          More than the node wallet holds.
        </Notice>
      )}
      <div className="flex flex-col gap-1.5 rounded-control border border-line bg-surface-raised px-3.5 py-3 text-[12px]">
        <span className="flex items-center justify-between gap-3">
          <span className="text-subtle">Channel size</span>
          <SatsAmount sats={amount} className="text-foreground" />
        </span>
        <span className="flex items-center justify-between gap-3">
          <span className="text-subtle">Network fee</span>
          <span className="inline-flex items-baseline gap-1">
            <span className="font-mono text-subtle">≈</span>
            <SatsAmount sats={amount > 0 ? SAMPLE_NETWORK_FEE : 0} className="text-foreground" />
          </span>
        </span>
        <span className="flex items-center justify-between gap-3 border-t border-line pt-1.5 font-semibold">
          <span className="text-foreground">Total from node wallet</span>
          <SatsAmount sats={total} className="text-primary" />
        </span>
      </div>
    </Modal>
  );
}

function CloseChannelModal({
  routerId,
  channel,
  onClose,
}: {
  routerId: string;
  channel: PreviewChannel;
  onClose: () => void;
}) {
  const pushToast = useToastStore((s) => s.push);
  const closeChannel = usePreviewNodes((s) => s.closeChannel);
  const [mode, setMode] = useState<"cooperative" | "force">("cooperative");
  const force = mode === "force";

  return (
    <Modal
      title="Close channel"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={force ? "secondary" : "primary"}
            className={force ? "border-danger/60 text-danger hover:bg-danger/10" : ""}
            onClick={() => {
              closeChannel(routerId, channel.id, SAMPLE_NETWORK_FEE);
              pushToast("success", "Channel closing. Funds land in the node wallet.");
              onClose();
            }}
          >
            {force ? "Force close" : "Close channel"}
          </Button>
        </>
      }
    >
      <PreviewNotice />
      <div className="flex flex-col gap-2.5 rounded-control border border-line bg-surface-raised px-3.5 py-3 text-[12px]">
        <span className="flex items-baseline justify-between gap-3">
          <span className="text-muted">Peer</span>
          <span className="font-mono text-foreground">{channel.alias ?? short(channel.peer)}</span>
        </span>
        <span className="flex items-baseline justify-between gap-3">
          <span className="text-muted">Capacity</span>
          <SatsAmount sats={channel.capacity} className="text-foreground" />
        </span>
        <span className="flex items-baseline justify-between gap-3">
          <span className="text-muted">Your balance</span>
          <SatsAmount sats={channel.outbound} className="text-foreground" />
        </span>
      </div>
      <SegmentedToggle
        groupId="router-channel-close"
        value={mode}
        onChange={setMode}
        options={[
          { value: "cooperative", label: "Cooperative" },
          { value: "force", label: "Force close" },
        ]}
      />
      {force && (
        <Notice tone="warning">
          Use only when the peer is unreachable. Funds stay locked for the channel&apos;s delay, often
          about two weeks, and fees are higher.
        </Notice>
      )}
      <p className="text-[11.5px] leading-5 text-subtle">
        Funds land in the node wallet. Use Move to router wallet to bring them back.
      </p>
    </Modal>
  );
}

function MoveModal({
  routerId,
  mode,
  nodeWallet,
  onClose,
}: {
  routerId: string;
  mode: "fund" | "sweep";
  nodeWallet: number;
  onClose: () => void;
}) {
  const pushToast = useToastStore((s) => s.push);
  const moveFunds = usePreviewNodes((s) => s.moveFunds);
  const [amountInput, setAmountInput] = useState("");
  const amount = sats(amountInput);
  const fund = mode === "fund";
  const blocked = amount <= 0 || (!fund && amount > nodeWallet);

  return (
    <Modal
      title={fund ? "Fund from router wallet" : "Move to router wallet"}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={blocked}
            onClick={() => {
              moveFunds(routerId, fund ? amount : -amount);
              pushToast("success", fund ? "Sent to the node wallet." : "Moved to the router wallet.");
              onClose();
            }}
          >
            {fund ? "Fund node" : "Move"}
          </Button>
        </>
      }
    >
      <PreviewNotice />
      <div className="grid grid-cols-[1fr_auto] items-start gap-3">
        <TextField
          label="Amount (sats)"
          inputMode="numeric"
          placeholder="0"
          value={amountInput}
          onChange={(e) => setAmountInput(e.target.value.replace(/\D/g, ""))}
          hint={fund ? "Sent on-chain from the router wallet" : `Node wallet: ${formatNumber(nodeWallet)} sats`}
        />
        {!fund && (
          <Button variant="secondary" className="mt-[25px]" onClick={() => setAmountInput(String(nodeWallet))}>
            Max
          </Button>
        )}
      </div>
    </Modal>
  );
}

export function RouterLightningPanel({ routerId }: { routerId: string }) {
  const node = usePreviewNode(routerId);
  const [opening, setOpening] = useState(false);
  const [closing, setClosing] = useState<PreviewChannel | null>(null);
  const [moving, setMoving] = useState<"fund" | "sweep" | null>(null);

  const ready = node.channels.filter((c) => c.state === "ready");
  const canSend = ready.reduce((n, c) => n + c.outbound, 0);
  const canReceive = ready.reduce((n, c) => n + c.inbound, 0);
  const total = canSend + canReceive;

  return (
    <div className="flex flex-col gap-4 pb-16">
      <PreviewNotice />

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-line-strong bg-surface-raised/45 px-5 py-3">
        <span className="flex min-w-0 items-center gap-3">
          <span className={LABEL}>Node ID</span>
          <span className="truncate font-mono text-[12px]" title={node.nodeId}>
            {short(node.nodeId)}
          </span>
          <CopyButton text={node.nodeId} title="Copy node ID" />
        </span>
        <span className="flex flex-wrap items-center gap-2">
          <StatusChip tone="success">Synced · block {formatNumber(node.blockHeight)}</StatusChip>
          <StatusChip tone="primary">Serves pay and receive</StatusChip>
        </span>
      </div>

      <StatStrip
        items={[
          { label: "Node wallet", value: <BalanceAmount sats={node.nodeWallet} />, detail: "On-chain" },
          {
            label: "Lightning balance",
            value: <SatsAmount sats={canSend} />,
            detail: `Across ${ready.length} ready ${ready.length === 1 ? "channel" : "channels"}`,
            tone: "primary",
          },
          { label: "Can send", value: <SatsAmount sats={canSend} />, detail: "Outbound liquidity" },
          { label: "Can receive", value: <SatsAmount sats={canReceive} />, detail: "Inbound liquidity" },
        ]}
      />

      <Card className="border-line-strong px-5 py-4">
        <div className="mb-2.5 flex items-center justify-between gap-3">
          <span className={LABEL}>Liquidity</span>
          <span className="font-mono text-[10.5px] text-subtle">
            {total > 0 ? `${Math.round((canSend / total) * 100)}% outbound` : "No ready channels"}
          </span>
        </div>
        <LiquidityBar outbound={canSend} inbound={canReceive} />
      </Card>

      <Card className="border-line-strong">
        <div className="flex items-center justify-between gap-4 border-b border-line px-5 py-4">
          <h2 className="font-header text-[14px] font-bold">
            Channels <span className="ml-2 text-[11px] font-normal text-subtle">{node.channels.length}</span>
          </h2>
          <Button size="sm" onClick={() => setOpening(true)}>
            <Plus size={14} />
            Open channel
          </Button>
        </div>
        {node.channels.length === 0 ? (
          <EmptyState size="sm" title="No channels" description="Open a channel to serve Lightning swaps." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12px]">
              <thead className={LABEL}>
                <tr className="border-b border-line">
                  <th className="px-5 py-3 font-normal">Peer</th>
                  <th className="px-3 py-3 text-right font-normal">Capacity</th>
                  <th className="px-3 py-3 font-normal">Liquidity</th>
                  <th className="px-3 py-3 font-normal">State</th>
                  <th className="px-5 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {node.channels.map((channel) => (
                  <tr key={channel.id}>
                    <td className="px-5 py-3" title={channel.peer}>
                      <span className="block text-foreground">{channel.alias ?? short(channel.peer)}</span>
                      {channel.alias && (
                        <span className="block font-mono text-[10.5px] text-subtle">{short(channel.peer)}</span>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right">
                      <SatsAmount sats={channel.capacity} />
                    </td>
                    <td className="px-3 py-3">
                      <LiquidityBar
                        outbound={channel.outbound}
                        inbound={channel.inbound}
                        pending={channel.state === "pending"}
                      />
                    </td>
                    <td className="px-3 py-3">
                      <ChannelState channel={channel} />
                    </td>
                    <td className="px-5 py-3 text-right">
                      {channel.state !== "closing" && (
                        <Button size="sm" variant="secondary" onClick={() => setClosing(channel)}>
                          Close
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-4">
          <span className="flex items-baseline gap-3 text-[11.5px] text-subtle">
            <span className={LABEL}>Node wallet</span>
            <SatsAmount sats={node.nodeWallet} className="text-foreground" />
            <span>Funds channel opens; closes land here</span>
          </span>
          <span className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => setMoving("fund")}>
              Fund from router wallet
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={node.nodeWallet <= 0}
              onClick={() => setMoving("sweep")}
            >
              Move to router wallet
            </Button>
          </span>
        </div>
      </Card>

      <Card className="border-line-strong">
        <div className="border-b border-line px-5 py-4">
          <h2 className="font-header text-[14px] font-bold">Lightning swaps</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[12px]">
            <thead className={LABEL}>
              <tr className="border-b border-line">
                <th className="px-5 py-3 font-normal">Swap</th>
                <th className="px-3 py-3 font-normal">Direction</th>
                <th className="px-3 py-3 font-normal">Phase</th>
                <th className="px-3 py-3 text-right font-normal">Fee earned</th>
                <th className="px-5 py-3 text-right font-normal">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {node.swaps.map((swap) => (
                <tr key={swap.id}>
                  <td className="px-5 py-3 font-mono" title={swap.id}>
                    {swap.id.slice(0, 8)}
                  </td>
                  <td className="px-3 py-3">{swap.direction === "in" ? "Wallet paid an invoice" : "Wallet received"}</td>
                  <td className="px-3 py-3">{swap.phase}</td>
                  <td className="px-3 py-3 text-right">
                    <SatsAmount sats={swap.fee} className="text-success" />
                  </td>
                  <td className="px-5 py-3 text-right">
                    <SatsAmount sats={swap.amount} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {opening && (
        <OpenChannelModal
          routerId={routerId}
          nodeWallet={node.nodeWallet}
          onClose={() => setOpening(false)}
          onFund={() => {
            setOpening(false);
            setMoving("fund");
          }}
        />
      )}
      {closing && <CloseChannelModal routerId={routerId} channel={closing} onClose={() => setClosing(null)} />}
      {moving && (
        <MoveModal routerId={routerId} mode={moving} nodeWallet={node.nodeWallet} onClose={() => setMoving(null)} />
      )}
    </div>
  );
}
