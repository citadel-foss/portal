import { formatNumber, parsePositiveSats } from "../../lib/wallet-format";
import { Zap } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  createRouterLightningInvoice,
  getRouterLightning,
  getRouterLightningPayment,
  payRouterLightningInvoice,
} from "../../api/commands";
import { LightningInvoiceField, useLightningInvoice } from "../../components/app/LightningInvoiceField";
import { isAppError } from "../../api/types";
import type { RouterLightning, RouterLightningInvoice } from "../../api/types";
import {
  AddressQr,
  Card,
  CopyButton,
  Identifier,
  Notice,
  SatsAmount,
} from "../../components/ui/display";
import { Button, TextField } from "../../components/ui/inputs";
import { type RouterLnPayment, useRouterLnPaymentsStore } from "../../store/router-ln-payments";
import { useToastStore } from "../../store/toast";

const LABEL = "font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle";

export function RouterLightningTx({
  routerId,
  warning,
  onOpenSettings,
}: {
  routerId: string;
  /** The router's own Lightning warning; the page hides its copy while this is shown. */
  warning?: string;
  onOpenSettings: () => void;
}) {
  const pushFailure = useToastStore((s) => s.pushFailure);
  const [ln, setLn] = useState<RouterLightning | null>(null);
  const [stale, setStale] = useState(false);
  const [loading, setLoading] = useState(true);

  const invoice = useLightningInvoice();
  const payment = useRouterLnPaymentsStore((s) => s.payments[routerId] ?? null);
  const storePayment = useRouterLnPaymentsStore((s) => s.set);
  const setPayment = (next: RouterLnPayment | null) => storePayment(routerId, next);
  const [payAmountInput, setPayAmountInput] = useState("");
  // From the store, not local state: a tab switch mid-submit remounts this, and must not
  // reopen the Pay button while the first request is still in flight.
  const paying = payment?.status === "submitting";

  const [recvAmountInput, setRecvAmountInput] = useState("");
  const [recvDesc, setRecvDesc] = useState("");
  const [creating, setCreating] = useState(false);
  // Kept with what it was requested for: the QR is the only record on screen of what was asked.
  const [created, setCreated] = useState<
    (RouterLightningInvoice & { amountSats: number | null; description: string }) | null
  >(null);

  // No toast on failure: a down node already has the router's warning above, and a stopped
  // router the page's own status poll; the figures just read as unavailable.
  const refresh = useCallback(async () => {
    try {
      setLn(await getRouterLightning(routerId));
      setStale(false);
    } catch {
      setStale(true);
    } finally {
      setLoading(false);
    }
  }, [routerId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const pendingHash = payment?.status === "pending" || payment?.status === "unknown" ? payment.hash : null;
  useEffect(() => {
    if (!pendingHash) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function check(hash: string) {
      const status = await getRouterLightningPayment(routerId, hash).catch(() => "unknown" as const);
      if (!active) return;
      storePayment(routerId, { hash, status });
      if (status === "pending" || status === "unknown") {
        timer = setTimeout(() => void check(hash), 5000);
      } else {
        void refresh();
      }
    }
    void check(pendingHash);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [pendingHash, routerId, refresh, storePayment]);

  const openAmount = invoice.valid?.amountMsat === null;
  const payAmount = openAmount ? parsePositiveSats(payAmountInput) : null;
  const samePayment = invoice.valid?.paymentHash === payment?.hash && payment?.status !== "failed";
  const canPay = invoice.valid && (!openAmount || payAmount !== null) && !pendingHash && !samePayment;

  async function submitPay() {
    if (!canPay || !invoice.valid || paying) return;
    const hash = invoice.valid.paymentHash;
    const submission: RouterLnPayment = { hash, status: "submitting" };
    setPayment(submission);
    // Only the submission still in the slot may settle it; anything else has replaced it.
    const current = () => useRouterLnPaymentsStore.getState().payments[routerId] === submission;
    try {
      await payRouterLightningInvoice(routerId, invoice.text.trim(), payAmount);
      if (!current()) return;
      setPayment({ hash, status: "pending" });
      invoice.change("");
      setPayAmountInput("");
    } catch (e) {
      if (!current()) return;
      const rejected = isAppError(e) && [
        "INVALID_INPUT", "LIGHTNING_PAYMENT_NOT_SUBMITTED", "LIGHTNING_INSUFFICIENT_FUNDS",
        "LIGHTNING_NOT_CONFIGURED", "LIGHTNING_INVALID_PEER", "ROUTER_NOT_RUNNING",
        "ROUTER_NOT_FOUND", "ROUTER_NOT_INITIALIZED",
      ].includes(e.code);
      setPayment(rejected ? null : { hash, status: "unknown" });
      void refresh();
      pushFailure(e, rejected ? "Payment was not submitted." : "Payment status unknown. Check the node's payments before retrying, to avoid paying twice.");
    }
  }

  async function submitCreate() {
    if (creating) return;
    const amt = parsePositiveSats(recvAmountInput);
    if (recvAmountInput.trim() && amt === null) return;
    setCreating(true);
    try {
      const description = recvDesc.trim();
      const inv = await createRouterLightningInvoice(routerId, amt, description);
      setCreated({ ...inv, amountSats: amt, description });
    } catch (e) {
      void refresh();
      pushFailure(e, "Could not create Lightning invoice.");
    } finally {
      setCreating(false);
    }
  }

  const warningNotice = warning && <Notice tone="warning">{warning}</Notice>;

  if (loading) {
    return (
      <div className="flex flex-col gap-3">
        {warningNotice}
        <Card className="border-line-strong p-6 text-[13px] text-muted">
          Checking router Lightning node…
        </Card>
      </div>
    );
  }

  if (!ln || !ln.configured || !ln.connected) {
    return (
      <Notice tone="warning">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {!ln && <Button onClick={() => void refresh()}>Retry</Button>}
          <span>
            {warning ?? (!ln ? "Could not reach the Lightning node. Check the connection and retry." : ln.configured
              ? "This router could not reach its Lightning node. Check Settings → Lightning node and restart the router."
              : "Configure a Lightning node in Settings → Lightning node to send and receive Lightning invoices from this router.")}
          </span>
          <Button size="sm" variant="secondary" onClick={onOpenSettings}>
            Open Settings
          </Button>
        </div>
      </Notice>
    );
  }

  return (
    <>
    {warningNotice}
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Card className="flex h-full flex-col gap-4 border-line-strong p-6">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-[30px] w-[30px] items-center justify-center rounded-full border border-danger/40 bg-danger/[0.08] text-danger">
              <Zap size={15} strokeWidth={2} />
            </span>
            <div>
              <h2 className="font-header text-[15px] font-bold text-foreground">Pay invoice</h2>
              <p className="text-[11.5px] text-subtle">
                Pay a Lightning invoice from this router&apos;s channels.
              </p>
            </div>
          </div>
          <span className="text-[11px] text-subtle">
            Can send: {stale ? "Unavailable" : <SatsAmount sats={ln.canSend} className="text-foreground" />}
          </span>
        </div>

        <LightningInvoiceField invoice={invoice} disabled={paying || !!pendingHash} />
        {openAmount && (
          <TextField
            label="Amount to pay (sats)"
            inputMode="numeric"
            value={payAmountInput}
            disabled={paying}
            onChange={(e) => setPayAmountInput(e.target.value)}
          />
        )}
        {payment && (
          <Notice tone={payment.status === "settled" ? "success" : payment.status === "pending" || paying ? "primary" : "warning"}>
            <span role="status">
              {payment.status === "settled" ? "Payment settled."
                : paying ? "Submitting payment…"
                : payment.status === "failed" ? "Payment failed."
                : payment.status === "pending" ? "Payment pending. Waiting for the node to confirm."
                : "Payment status unknown. Check the node before trying again."}
            </span>
            <div className="mt-1 flex items-center gap-2">
              <span className="break-all font-mono text-[11px]">{payment.hash}</span>
              <CopyButton text={payment.hash} title="Copy payment hash" />
            </div>
            {payment.status === "unknown" && (
              <Button size="sm" variant="secondary" onClick={() => {
                invoice.change("");
                setPayAmountInput("");
                setPayment(null);
              }}>
                Stop checking
              </Button>
            )}
          </Notice>
        )}

        <div className="mt-auto pt-2">
          <Button
            size="md"
            className="w-full"
            disabled={!canPay}
            loading={paying}
            onClick={() => void submitPay()}
          >
            Pay invoice
          </Button>
        </div>
      </Card>

      <Card className="flex h-full flex-col gap-4 border-line-strong p-6">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-[30px] w-[30px] items-center justify-center rounded-full border border-success/40 bg-success/[0.08] text-success">
              <Zap size={15} strokeWidth={2} />
            </span>
            <div>
              <h2 className="font-header text-[15px] font-bold text-foreground">Create invoice</h2>
              <p className="text-[11.5px] text-subtle">
                Create a Lightning invoice on this router&apos;s node.
              </p>
            </div>
          </div>
          <span className="text-[11px] text-subtle">
            Can receive: {stale ? "Unavailable" : <SatsAmount sats={ln.canReceive} className="text-foreground" />}
          </span>
        </div>

        {!created ? (
          <>
            <TextField
              label="Amount (sats, optional)"
              inputMode="numeric"
              placeholder="Any amount"
              value={recvAmountInput}
              onChange={(e) => setRecvAmountInput(e.target.value)}
              disabled={creating}
              hint="Enter whole sats or leave blank for an open amount."
            />
            <TextField
              label="Description (optional)"
              placeholder="Payment note"
              value={recvDesc}
              onChange={(e) => setRecvDesc(e.target.value)}
              disabled={creating}
            />
            <div className="mt-auto pt-2">
              <Button
                size="md"
                className="w-full"
                loading={creating}
                disabled={!!recvAmountInput.trim() && parsePositiveSats(recvAmountInput) === null}
                onClick={() => void submitCreate()}
              >
                Create invoice
              </Button>
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col gap-4">
            <div className="flex flex-wrap items-center gap-5">
              <AddressQr address={created.invoice.toUpperCase()} alt="Router Lightning invoice QR code" />
              <div className="flex min-w-[200px] flex-1 flex-col gap-2">
                <span className={LABEL}>Amount</span>
                <span className="font-mono text-[13px] text-foreground">
                  {created.amountSats === null ? "Open amount" : `${formatNumber(created.amountSats)} sats`}
                </span>
                {created.description && (
                  <>
                    <span className={LABEL}>Description</span>
                    <span className="break-words text-[12.5px] text-muted">{created.description}</span>
                  </>
                )}
                <span className={LABEL}>Invoice</span>
                <span className="flex items-start gap-2">
                  <Identifier value={created.invoice} className="line-clamp-4 text-[11.5px] leading-5 text-muted" />
                  <CopyButton text={created.invoice} title="Copy invoice" />
                </span>
              </div>
            </div>
            <div className="mt-auto pt-2">
              <Button
                size="md"
                variant="secondary"
                className="w-full"
                onClick={() => {
                  setCreated(null);
                  setRecvAmountInput("");
                  setRecvDesc("");
                }}
              >
                Create another invoice
              </Button>
            </div>
          </div>
        )}
      </Card>
    </div>
    </>
  );
}
