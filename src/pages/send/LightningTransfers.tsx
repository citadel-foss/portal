import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { LightningInvoiceField, useLightningInvoice } from "../../components/app/LightningInvoiceField";
import { Card, Notice, SatsAmount } from "../../components/ui/display";
import { TextField } from "../../components/ui/inputs";
import { advertisedFee, lightningRouters, LiveRouterPicker, type LnRouterOption, routerFits } from "../../lib/lightning-routers";

function RouterEstimate({ routers, amount, direction }: {
  routers: LnRouterOption[];
  amount: number;
  direction: "in" | "out";
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const eligible = routers.filter((r) => routerFits(r, amount, direction));
  const router = selected
    ? eligible.find((r) => r.address === selected)
    : eligible.sort((a, b) => advertisedFee(a.terms, amount) - advertisedFee(b.terms, amount))[0];
  return (
    <>
      <LiveRouterPicker
        label="Router"
        direction={direction}
        amountSats={amount}
        options={routers}
        selectedAddress={selected}
        resolved={router ?? null}
        excludeAddress={null}
        onSelect={setSelected}
      />
      {!router ? (
        <p className="text-[12px] text-subtle">
          {selected ? "This router cannot handle this amount or direction." : "No routers match this amount and direction."}
        </p>
      ) : amount > 0 && (
        <div className="flex flex-wrap justify-between gap-2 border-t border-line pt-3 text-[12px] text-muted">
          Advertised router fee
          <SatsAmount sats={advertisedFee(router.terms, amount)} className="font-semibold text-foreground" />
        </div>
      )}
    </>
  );
}

export function LightningTransfers() {
  const invoice = useLightningInvoice();
  const [input, setInput] = useState("");
  const [routers, setRouters] = useState<LnRouterOption[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void lightningRouters().then(setRouters, () => setFailed(true));
  }, []);
  const msat = invoice.valid?.amountMsat;
  const digits = input.replace(/[,_\s]/g, "");
  const amount = Number(digits);
  const unavailable = <p className="text-[12px] text-subtle">{failed ? "Could not load Lightning routers." : "Loading routers…"}</p>;

  return (
    <div className="flex flex-col gap-4">
      <Notice>
        Check a Lightning invoice and compare router fees here. This wallet cannot pay or create Lightning
        invoices yet; a router can do both from its own channels.{" "}
        <Link className="text-primary underline" to="/swap?mode=lightning">Start a routed Lightning swap</Link>
      </Notice>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="flex min-w-0 flex-col gap-4 border-line-strong p-6">
          <h2 className="font-header text-[15px] font-bold text-foreground">On-chain → Lightning</h2>
          <LightningInvoiceField invoice={invoice} />
          {invoice.valid && (!msat || msat % 1000 !== 0) ? (
            <p className="text-[12px] text-warning">Fee estimates need an invoice with a fixed amount in whole sats.</p>
          ) : routers ? (
            <RouterEstimate routers={routers} direction="in" amount={msat ? msat / 1000 : 0} />
          ) : unavailable}
        </Card>
        <Card className="flex min-w-0 flex-col gap-4 border-line-strong p-6">
          <h2 className="font-header text-[15px] font-bold text-foreground">Lightning → On-chain</h2>
          <TextField
            label="On-chain swap amount (sats)"
            inputMode="numeric"
            value={input}
            placeholder="Enter amount"
            onChange={(e) => setInput(e.target.value)}
            hint="Estimates exclude mining fees."
          />
          {!/^\d*$/.test(digits) || !Number.isSafeInteger(amount) ? (
            <p className="text-[12px] text-warning">Enter a whole number of sats.</p>
          ) : routers ? (
            <RouterEstimate routers={routers} direction="out" amount={amount} />
          ) : unavailable}
        </Card>
      </div>
    </div>
  );
}
