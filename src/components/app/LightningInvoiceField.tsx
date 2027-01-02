import { useEffect, useState } from "react";
import { decodeLightningInvoice } from "../../api/commands";
import type { LightningInvoice } from "../../api/types";
import { formatDuration } from "../../lib/wallet-format";
import { chainName, useConnectionStore } from "../../store/connection";
import { SatsAmount } from "../ui/display";

export function useLightningInvoice() {
  const network = chainName(useConnectionStore((s) => s.status));
  const [text, setText] = useState("");
  const [result, setResult] = useState<LightningInvoice | string | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    if (!text.trim()) return;
    let active = true;
    void decodeLightningInvoice(text).then(
      (invoice) => {
        if (active) {
          setNow(Math.floor(Date.now() / 1000));
          setResult(invoice);
        }
      },
      (e) => {
        if (active) setResult(e?.message ?? "Could not read this invoice.");
      },
    );
    return () => { active = false; };
  }, [text]);

  const decoded = typeof result === "string" ? null : result;
  useEffect(() => {
    if (!decoded) return;
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, [decoded]);

  const expiresIn = decoded ? decoded.expiresAt - now : 0;
  const error = typeof result === "string" ? result
    : !decoded ? null
    // Unknown network: let the router, which re-checks it, be the judge.
    : network && decoded.network !== (network === "testnet4" ? "testnet" : network) ? `This invoice is for ${decoded.network}, but Portal is on a different network.`
    : expiresIn <= 0 ? "This invoice has expired."
    : decoded.amountMsat === 0 || (decoded.amountMsat !== null && !Number.isSafeInteger(decoded.amountMsat))
      ? "Unsupported invoice amount."
      : null;

  function change(value: string) {
    if (value === text) return;
    setResult(null);
    setText(value);
  }

  return { text, change, decoded, error, expiresIn, valid: error ? null : decoded };
}

export function LightningInvoiceField({ invoice, disabled }: {
  invoice: ReturnType<typeof useLightningInvoice>;
  disabled?: boolean;
}) {
  const { text, change, decoded, error, expiresIn } = invoice;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor="ln-invoice" className="text-[12.5px] font-medium text-muted">Lightning invoice</label>
      <textarea
        id="ln-invoice"
        rows={5}
        value={text}
        disabled={disabled}
        onChange={(e) => change(e.target.value)}
        placeholder="Paste a Lightning invoice"
        spellCheck={false}
        className="w-full resize-y rounded-control border border-line bg-surface-raised px-3 py-2.5 font-mono text-[12px] leading-5 break-all text-foreground outline-none placeholder:text-subtle focus:border-primary focus:shadow-ring"
      />
      {error ? (
        <p className="text-[12px] text-warning">{error}</p>
      ) : decoded && (
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
          {decoded.amountMsat === null ? "Open amount" : (
            <SatsAmount sats={decoded.amountMsat / 1000} decimals={3} className="font-semibold text-foreground" />
          )}
          <span>{decoded.network} · expires in {formatDuration(expiresIn)}</span>
          {decoded.description && <span className="w-full break-words">{decoded.description}</span>}
        </div>
      )}
    </div>
  );
}
