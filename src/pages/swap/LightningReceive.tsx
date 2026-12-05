import { Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { Checklist, type CheckState } from "../../components/ui/Checklist";
import { AddressQr, AmountTile, Card, CopyButton, Identifier, SatsAmount } from "../../components/ui/display";
import { Button, TextField } from "../../components/ui/inputs";
import {
  bestRouter,
  PreviewNotice,
  routerFee,
  routerLimits,
  SAMPLE_NETWORK_FEE,
  sampleInvoice,
  useChain,
} from "../../lib/lightning-preview";
import { formatDuration, formatNumber } from "../../lib/wallet-format";

const STEP_MS = 3500;
const INVOICE_EXPIRY_S = 3600;
const STEPS = ["Invoice created", "Invoice paid", "Router sends the coins on-chain", "Received in your wallet"];

export function LightningReceive() {
  const chain = useChain();
  const [amountInput, setAmountInput] = useState("");
  const [invoice, setInvoice] = useState<{ text: string; expiresAt: number } | null>(null);
  // 0 while the invoice waits to be paid; the rest advance on their own.
  const [step, setStep] = useState(0);
  const [now, setNow] = useState(() => Date.now() / 1000);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (step === 0 || step >= STEPS.length - 1) return;
    const id = setTimeout(() => setStep(step + 1), STEP_MS);
    return () => clearTimeout(id);
  }, [step]);

  const amount = Math.floor(Number(amountInput.replace(/[,_\s]/g, ""))) || 0;
  const limits = routerLimits("receive");
  const router = amount > 0 ? bestRouter(amount, "receive") : null;
  const fee = router ? routerFee(router, amount) : 0;
  const receive = Math.max(0, amount - fee - SAMPLE_NETWORK_FEE);
  const expiresIn = invoice ? Math.floor(invoice.expiresAt - now) : 0;
  const problem =
    amount > 0 && !router ? `Between ${formatNumber(limits.min)} and ${formatNumber(limits.max)} sats.` : null;

  const stepState = (i: number): CheckState =>
    i < step || i === STEPS.length - 1 && step === i ? "passed" : i === step ? "running" : "idle";

  return (
    <div className="flex flex-col gap-4">
      <PreviewNotice />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Card className="flex flex-col gap-5 border-line-strong p-6">
          <div className="flex items-center gap-2.5">
            <span className="flex h-[30px] w-[30px] items-center justify-center rounded-full border border-primary/40 bg-primary/[0.08] text-primary">
              <Zap size={15} strokeWidth={2} />
            </span>
            <div>
              <h2 className="font-header text-[15px] font-bold text-foreground">Receive from Lightning</h2>
              <p className="text-[11.5px] text-subtle">
                Someone pays your invoice, and a router sends the coins to your wallet on-chain.
              </p>
            </div>
          </div>

          {!invoice ? (
            <>
              <TextField
                label="Amount (sats)"
                inputMode="numeric"
                placeholder="0"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value.replace(/[^\d,_\s]/g, ""))}
                error={problem ?? undefined}
                hint={`Between ${formatNumber(limits.min)} and ${formatNumber(limits.max)} sats with the routers online`}
              />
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

        <Card className="flex h-fit flex-col gap-3 border-line-strong p-5">
          <h3 className="font-header text-[14px] font-bold text-foreground">Receive Summary</h3>
          <div className="flex flex-col gap-1.5 text-[12px]">
            <div className="flex items-center justify-between">
              <span className="text-subtle">Invoice amount</span>
              <SatsAmount sats={amount} className="font-semibold text-foreground" />
            </div>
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
        </Card>
      </div>
    </div>
  );
}
