import { Zap } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  createRouterLightningInvoice,
  getRouterLightning,
  payRouterLightningInvoice,
} from "../../api/commands";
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
import { useToastStore } from "../../store/toast";

const LABEL = "font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle";
const sats = (input: string) => Math.floor(Number(input.replace(/\D/g, ""))) || 0;

export function RouterLightningTx({
  routerId,
  onOpenSettings,
}: {
  routerId: string;
  onOpenSettings: () => void;
}) {
  const pushToast = useToastStore((s) => s.push);
  const pushFailure = useToastStore((s) => s.pushFailure);
  const [ln, setLn] = useState<RouterLightning | null>(null);
  const [loading, setLoading] = useState(true);

  const [payInvoice, setPayInvoice] = useState("");
  const [payAmountInput, setPayAmountInput] = useState("");
  const [paying, setPaying] = useState(false);

  const [recvAmountInput, setRecvAmountInput] = useState("");
  const [recvDesc, setRecvDesc] = useState("");
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<RouterLightningInvoice | null>(null);

  const refresh = useCallback(async () => {
    try {
      setLn(await getRouterLightning(routerId));
    } catch {
      setLn(null);
    } finally {
      setLoading(false);
    }
  }, [routerId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function submitPay() {
    const trimmed = payInvoice.trim();
    if (!trimmed || paying) return;
    const amt = sats(payAmountInput);
    setPaying(true);
    try {
      await payRouterLightningInvoice(routerId, trimmed, amt > 0 ? amt : null);
      pushToast("success", "Lightning payment started.");
      setPayInvoice("");
      setPayAmountInput("");
      void refresh();
    } catch (e) {
      pushFailure(e, "Could not pay Lightning invoice.");
    } finally {
      setPaying(false);
    }
  }

  async function submitCreate() {
    if (creating) return;
    const amt = sats(recvAmountInput);
    setCreating(true);
    try {
      const inv = await createRouterLightningInvoice(
        routerId,
        amt > 0 ? amt : null,
        recvDesc.trim(),
      );
      setCreated(inv);
    } catch (e) {
      pushFailure(e, "Could not create Lightning invoice.");
    } finally {
      setCreating(false);
    }
  }

  if (loading) {
    return (
      <Card className="border-line-strong p-6 text-[13px] text-muted">
        Checking router Lightning node…
      </Card>
    );
  }

  if (!ln || !ln.configured || !ln.connected) {
    return (
      <Notice tone="warning">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>
            {ln?.configured
              ? "This router could not reach its Lightning node. Check Settings → Lightning node and restart the router."
              : "Configure a Lightning node in Settings → Lightning node to send and receive Lightning invoices from this router."}
          </span>
          <Button size="sm" variant="secondary" onClick={onOpenSettings}>
            Open Settings
          </Button>
        </div>
      </Notice>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Card className="flex h-full flex-col gap-4 border-line-strong p-6">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-[30px] w-[30px] items-center justify-center rounded-full border border-danger/40 bg-danger/[0.08] text-danger">
              <Zap size={15} strokeWidth={2} />
            </span>
            <div>
              <h2 className="font-header text-[15px] font-bold text-foreground">Send (Pay invoice)</h2>
              <p className="text-[11.5px] text-subtle">
                Pay a BOLT11 invoice directly from this router&apos;s Lightning channels.
              </p>
            </div>
          </div>
          <span className="text-[11px] text-subtle">
            Can send: <SatsAmount sats={ln.canSend} className="text-foreground" />
          </span>
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="router-tx-ln-invoice" className="text-[12.5px] font-medium text-muted">
            BOLT11 invoice
          </label>
          <textarea
            id="router-tx-ln-invoice"
            rows={4}
            value={payInvoice}
            onChange={(e) => setPayInvoice(e.target.value)}
            placeholder="Paste a Lightning invoice"
            spellCheck={false}
            className="w-full resize-none rounded-control border border-line bg-surface-raised px-3 py-2.5 font-mono text-[12px] leading-5 break-all text-foreground outline-none transition-colors placeholder:text-subtle focus:border-primary focus:shadow-ring"
          />
        </div>

        <TextField
          label="Amount (sats, only for zero-amount invoices)"
          inputMode="numeric"
          placeholder="Leave blank if invoice has an amount"
          value={payAmountInput}
          onChange={(e) => setPayAmountInput(e.target.value.replace(/[^\d,_\s]/g, ""))}
        />

        <div className="mt-auto pt-2">
          <Button
            size="md"
            className="w-full"
            disabled={!payInvoice.trim()}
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
              <h2 className="font-header text-[15px] font-bold text-foreground">Receive (Create invoice)</h2>
              <p className="text-[11.5px] text-subtle">
                Generate a BOLT11 invoice directly on this router&apos;s Lightning node.
              </p>
            </div>
          </div>
          <span className="text-[11px] text-subtle">
            Can receive: <SatsAmount sats={ln.canReceive} className="text-foreground" />
          </span>
        </div>

        {!created ? (
          <>
            <TextField
              label="Amount (sats, optional)"
              inputMode="numeric"
              placeholder="Any amount"
              value={recvAmountInput}
              onChange={(e) => setRecvAmountInput(e.target.value.replace(/[^\d,_\s]/g, ""))}
              hint="No minimum or maximum — leave blank for an open-amount invoice"
            />
            <TextField
              label="Description (optional)"
              placeholder="Payment note"
              value={recvDesc}
              onChange={(e) => setRecvDesc(e.target.value)}
            />
            <div className="mt-auto pt-2">
              <Button size="md" className="w-full" loading={creating} onClick={() => void submitCreate()}>
                Create invoice
              </Button>
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col gap-4">
            <div className="flex flex-wrap items-center gap-5">
              <AddressQr address={created.invoice.toUpperCase()} alt="Router Lightning invoice QR code" />
              <div className="flex min-w-[200px] flex-1 flex-col gap-2">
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
  );
}
