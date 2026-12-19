import { Zap } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Checklist, type CheckState } from "../../components/ui/Checklist";
import { AmountTile, Card, CopyButton, Identifier, SatsAmount } from "../../components/ui/display";
import { Button } from "../../components/ui/inputs";
import {
  bestRouter,
  decodeInvoice,
  LightningRouterPicker,
  routerFee,
  routerFits,
  routerLimits,
  SAMPLE_NETWORK_FEE,
  SAMPLE_ROUTERS,
  sampleTxid,
  useChain,
  usePreviewLightningHistory,
} from "../../lib/lightning-preview";
import { formatDuration, formatNumber } from "../../lib/wallet-format";
import { useWalletCacheStore } from "../../store/wallet-cache";

const STEP_MS = 3500;
const STEPS = ["Fund the swap on-chain", "Funding confirms", "Router pays the invoice", "Paid"];

function SummaryLine({ label, children, strong = false }: { label: string; children: ReactNode; strong?: boolean }) {
  return (
    <div className={`flex items-center justify-between gap-3 ${strong ? "border-t border-line pt-1.5" : ""}`}>
      <span className="text-subtle">{label}</span>
      {children}
    </div>
  );
}

export function LightningPay() {
  const chain = useChain();
  const spendable = useWalletCacheStore((s) => s.balances?.spendable ?? 0);
  const recordHistory = usePreviewLightningHistory((s) => s.record);
  const [invoice, setInvoice] = useState("");
  const [selectedRouter, setSelectedRouter] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now() / 1000);
  // The step reached once Pay is pressed; null while the form is still open.
  const [step, setStep] = useState<number | null>(null);
  const [txid, setTxid] = useState("");

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(id);
  }, []);

  const decoded = invoice.trim() ? decodeInvoice(invoice, chain) : null;
  const parsed = decoded && typeof decoded !== "string" ? decoded : null;
  const amount = parsed?.amountSats ?? 0;
  const picked = selectedRouter ? SAMPLE_ROUTERS.find((r) => r.name === selectedRouter) ?? null : null;
  const limits = routerLimits("pay", picked);
  const router = picked
    ? (amount <= 0 || routerFits(picked, amount, "pay") ? picked : null)
    : amount > 0
      ? bestRouter(amount, "pay")
      : bestRouter(0, "pay");
  const fee = router && amount > 0 ? routerFee(router, amount) : 0;
  const total = amount + fee + SAMPLE_NETWORK_FEE;
  const expiresIn = parsed ? Math.floor(parsed.expiresAt - now) : 0;

  useEffect(() => {
    if (step === null || step >= STEPS.length - 1) return;
    const id = setTimeout(() => {
      const next = step + 1;
      setStep(next);
      if (next === STEPS.length - 1 && router) {
        recordHistory({
          id: txid,
          direction: "pay",
          amountSats: amount,
          feeSats: fee + SAMPLE_NETWORK_FEE,
          description: parsed?.description ?? null,
          router: router.name,
          timestamp: Math.floor(Date.now() / 1000),
        });
      }
    }, STEP_MS);
    return () => clearTimeout(id);
  }, [step, txid, amount, fee, parsed?.description, router, recordHistory]);

  const problem =
    typeof decoded === "string"
      ? decoded
      : !parsed
        ? null
        : parsed.amountSats === null
          ? "This invoice has no amount. Ask for one with an amount."
          : expiresIn <= 0
            ? "This invoice has expired."
            : !router
              ? picked
                ? `${picked.name} pays between ${formatNumber(limits.min)} and ${formatNumber(limits.max)} sats.`
                : `Routers online pay between ${formatNumber(limits.min)} and ${formatNumber(limits.max)} sats.`
              : total > spendable
                ? `Not enough funds: this needs ${formatNumber(total)} sats and the wallet can spend ${formatNumber(spendable)}.`
                : null;

  function pay() {
    setTxid(sampleTxid());
    setStep(0);
  }

  const stepState = (i: number): CheckState =>
    step === null || i > step ? "idle" : i < step || i === STEPS.length - 1 ? "passed" : "running";

  return (
    <Card className="flex h-full flex-col gap-5 border-line-strong p-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-[30px] w-[30px] items-center justify-center rounded-full border border-danger/40 bg-danger/[0.08] text-danger">
            <Zap size={15} strokeWidth={2} />
          </span>
          <div>
            <h2 className="font-header text-[15px] font-bold text-foreground">Send (Pay invoice)</h2>
            <p className="text-[11.5px] text-subtle">
              A router pays the invoice and takes the coins from your wallet on-chain.
            </p>
          </div>
        </div>
      </div>

          {step === null ? (
            <>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="ln-invoice" className="text-[12.5px] font-medium text-muted">
                  Lightning invoice
                </label>
                <textarea
                  id="ln-invoice"
                  rows={3}
                  value={invoice}
                  onChange={(e) => setInvoice(e.target.value)}
                  placeholder="Paste an invoice"
                  spellCheck={false}
                  className={`w-full resize-none rounded-control border bg-surface-raised px-3 py-2.5 font-mono text-[12px] leading-5 break-all text-foreground outline-none transition-colors placeholder:text-subtle ${
                    typeof decoded === "string" ? "border-danger bg-danger/5" : "border-line focus:border-primary focus:shadow-ring"
                  }`}
                />
                {parsed && (
                  <span className="flex flex-wrap items-center gap-x-2 text-[11.5px] text-subtle">
                    {parsed.amountSats !== null && (
                      <SatsAmount sats={parsed.amountSats} className="font-semibold text-success" />
                    )}
                    {parsed.description && <span className="text-muted">· {parsed.description}</span>}
                    <span>· {expiresIn > 0 ? `expires in ${formatDuration(expiresIn)}` : "expired"}</span>
                  </span>
                )}
              </div>

              <LightningRouterPicker
                label="Router"
                direction="pay"
                amountSats={amount}
                selectedName={selectedRouter}
                resolved={router ?? picked}
                onSelect={setSelectedRouter}
              />

              {problem && (
                <p className="rounded-control border border-warning/35 bg-warning/[0.08] px-3.5 py-2.5 text-[12px] text-warning">
                  {problem}
                </p>
              )}

              <div className="mt-auto flex flex-col gap-3 border-t border-dashed border-line pt-4">
                <div className="flex flex-col gap-1.5 text-[12px]">
                  <SummaryLine label="Invoice amount">
                    <SatsAmount sats={amount} className="font-semibold text-foreground" />
                  </SummaryLine>
                  <SummaryLine label="Router fee">
                    <SatsAmount sats={fee} className="font-semibold text-foreground" />
                  </SummaryLine>
                  <SummaryLine label="Network fee">
                    <span className="inline-flex items-baseline gap-1">
                      <span className="font-mono text-subtle">≈</span>
                      <SatsAmount sats={amount ? SAMPLE_NETWORK_FEE : 0} className="font-semibold text-foreground" />
                    </span>
                  </SummaryLine>
                </div>
                <AmountTile label="Total from wallet">
                  <SatsAmount sats={amount ? total : 0} className="text-primary" />
                </AmountTile>
                <Button size="md" disabled={!parsed || !!problem} onClick={pay}>
                  Pay invoice
                </Button>
              </div>
            </>
          ) : (
            <div className="flex flex-col gap-5">
              <Checklist
                steps={STEPS.map((label, i) => ({
                  label,
                  state: stepState(i),
                  badge: i === 1 && step === 1 ? "Waiting for 1 confirmation" : undefined,
                }))}
              />
              <div className="flex flex-col gap-2 rounded-control border border-line bg-surface-raised px-3.5 py-3 text-[11.5px]">
                <span className="flex items-center justify-between gap-3">
                  <span className="text-subtle">Funding transaction</span>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Identifier value={`${txid.slice(0, 12)}…${txid.slice(-8)}`} className="text-muted" />
                    <CopyButton text={txid} title="Copy transaction ID" />
                  </span>
                </span>
                {step >= STEPS.length - 1 && (
                  <span className="flex items-center justify-between gap-3">
                    <span className="text-subtle">Proof of payment</span>
                    <Identifier value={`${txid.slice(8, 20)}…`} className="text-success" />
                  </span>
                )}
              </div>
              <p className="text-[11.5px] leading-5 text-subtle">
                If the router does not pay, the coins come back to your wallet once the swap times out.
              </p>
              {step >= STEPS.length - 1 && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setInvoice("");
                    setStep(null);
                  }}
                >
                  Pay another invoice
                </Button>
              )}
            </div>
          )}
    </Card>
  );
}
