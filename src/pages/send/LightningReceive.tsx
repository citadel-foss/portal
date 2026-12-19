import { Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { Checklist, type CheckState } from "../../components/ui/Checklist";
import { AddressQr, AmountTile, Card, CopyButton, Identifier, SatsAmount } from "../../components/ui/display";
import { Button, TextField } from "../../components/ui/inputs";
import {
  bestRouter,
  LightningRouterPicker,
  routerFee,
  routerFits,
  routerLimits,
  SAMPLE_NETWORK_FEE,
  SAMPLE_ROUTERS,
  sampleInvoice,
  sampleTxid,
  useChain,
  usePreviewLightningHistory,
} from "../../lib/lightning-preview";
import { formatDuration, formatNumber } from "../../lib/wallet-format";

const STEP_MS = 3500;
const INVOICE_EXPIRY_S = 3600;
const STEPS = ["Invoice created", "Invoice paid", "Router sends the coins on-chain", "Received in your wallet"];

export function LightningReceive() {
  const chain = useChain();
  const recordHistory = usePreviewLightningHistory((s) => s.record);
  const [amountInput, setAmountInput] = useState("");
  const [selectedRouter, setSelectedRouter] = useState<string | null>(null);
  const [invoice, setInvoice] = useState<{ text: string; expiresAt: number } | null>(null);
  // 0 while the invoice waits to be paid; the rest advance on their own.
  const [step, setStep] = useState(0);
  const [now, setNow] = useState(() => Date.now() / 1000);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(id);
  }, []);

  const amount = Math.floor(Number(amountInput.replace(/[,_\s]/g, ""))) || 0;
  const picked = selectedRouter ? SAMPLE_ROUTERS.find((r) => r.name === selectedRouter) ?? null : null;
  const limits = routerLimits("receive", picked);
  const router = picked
    ? (amount > 0 && routerFits(picked, amount, "receive") ? picked : null)
    : amount > 0
      ? bestRouter(amount, "receive")
      : null;
  const displayRouter = router ?? picked ?? bestRouter(0, "receive");
  const fee = router ? routerFee(router, amount) : 0;
  const receive = Math.max(0, amount - fee - SAMPLE_NETWORK_FEE);
  const expiresIn = invoice ? Math.floor(invoice.expiresAt - now) : 0;

  useEffect(() => {
    if (step === 0 || step >= STEPS.length - 1) return;
    const id = setTimeout(() => {
      const next = step + 1;
      setStep(next);
      if (next === STEPS.length - 1 && router) {
        recordHistory({
          id: sampleTxid(),
          direction: "receive",
          amountSats: receive,
          feeSats: fee + SAMPLE_NETWORK_FEE,
          description: "Lightning invoice",
          router: router.name,
          timestamp: Math.floor(Date.now() / 1000),
        });
      }
    }, STEP_MS);
    return () => clearTimeout(id);
  }, [step, receive, fee, router, recordHistory]);
  const problem =
    amount > 0 && !router
      ? picked
        ? `${picked.name} accepts between ${formatNumber(limits.min)} and ${formatNumber(limits.max)} sats.`
        : `Between ${formatNumber(limits.min)} and ${formatNumber(limits.max)} sats.`
      : null;

  const stepState = (i: number): CheckState =>
    i < step || i === STEPS.length - 1 && step === i ? "passed" : i === step ? "running" : "idle";

  return (
    <Card className="flex h-full flex-col gap-5 border-line-strong p-6">
      <div className="flex items-center gap-2.5">
        <span className="flex h-[30px] w-[30px] items-center justify-center rounded-full border border-success/40 bg-success/[0.08] text-success">
          <Zap size={15} strokeWidth={2} />
        </span>
        <div>
          <h2 className="font-header text-[15px] font-bold text-foreground">Receive</h2>
          <p className="text-[11.5px] text-subtle">
            Someone pays your invoice, and a router sends the coins to your wallet on-chain.
          </p>
        </div>
      </div>

          {!invoice ? (
            <>
              <LightningRouterPicker
                label="Invoice router"
                direction="receive"
                amountSats={amount}
                selectedName={selectedRouter}
                resolved={displayRouter}
                onSelect={setSelectedRouter}
              />
              <TextField
                label="Amount (sats)"
                inputMode="numeric"
                placeholder="0"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value.replace(/[^\d,_\s]/g, ""))}
                error={problem ?? undefined}
                hint={
                  picked
                    ? `${picked.name} limit: ${formatNumber(limits.min)}–${formatNumber(limits.max)} sats`
                    : `Online routers accept ${formatNumber(limits.min)}–${formatNumber(limits.max)} sats`
                }
              />
              <div className="mt-auto flex flex-col gap-3 border-t border-dashed border-line pt-4">
                <div className="flex flex-col gap-1.5 text-[12px]">
                  <div className="flex items-center justify-between">
                    <span className="text-subtle">Router</span>
                    <span className="font-mono text-foreground">{router?.name ?? "—"}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-subtle">Router fee</span>
                    <SatsAmount sats={fee} className="font-semibold text-foreground" />
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-subtle">Network fee</span>
                    <span className="inline-flex items-baseline gap-1">
                      <span className="font-mono text-subtle">≈</span>
                      <SatsAmount sats={router ? SAMPLE_NETWORK_FEE : 0} className="font-semibold text-foreground" />
                    </span>
                  </div>
                </div>
                <AmountTile label="You receive on-chain">
                  <SatsAmount sats={router ? receive : 0} className="text-success" />
                </AmountTile>
                <Button
                  size="md"
                  disabled={!router}
                  onClick={() => {
                    setInvoice({ text: sampleInvoice(amount, chain), expiresAt: Date.now() / 1000 + INVOICE_EXPIRY_S });
                    setStep(0);
                  }}
                >
                  Create invoice
                </Button>
              </div>
            </>
          ) : (
            <div className="flex flex-col gap-5">
              {step === 0 ? (
                <div className="flex flex-wrap items-center gap-5">
                  <AddressQr address={invoice.text.toUpperCase()} alt="Lightning invoice QR code" />
                  <div className="flex min-w-[220px] flex-1 flex-col gap-3">
                    <span className="font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle">Invoice</span>
                    <span className="flex items-start gap-2">
                      <Identifier value={invoice.text} className="line-clamp-3 text-[11.5px] leading-5 text-muted" />
                      <CopyButton text={invoice.text} title="Copy invoice" />
                    </span>
                    <span className="flex flex-wrap items-center gap-2 text-[11.5px] text-subtle">
                      <span className="rounded-pill border border-warning/40 bg-warning/[0.1] px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.14em] text-warning">
                        Waiting for payment
                      </span>
                      {expiresIn > 0 ? `Expires in ${formatDuration(expiresIn)}` : "Expired"}
                    </span>
                    <span className="flex flex-wrap gap-2">
                      <Button size="sm" variant="secondary" onClick={() => setStep(1)}>
                        Simulate payment
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setInvoice(null)}>
                        Cancel
                      </Button>
                    </span>
                  </div>
                </div>
              ) : (
                <Checklist steps={STEPS.map((label, i) => ({ label, state: stepState(i) }))} />
              )}
              {step >= STEPS.length - 1 && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setInvoice(null);
                    setAmountInput("");
                    setStep(0);
                  }}
                >
                  Receive again
                </Button>
              )}
            </div>
          )}
    </Card>
  );
}
