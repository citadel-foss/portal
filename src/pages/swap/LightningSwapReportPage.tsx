import { Braces, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { listLightningSwapReports } from "../../api/commands";
import { subscribe } from "../../api/transport";
import type { LightningSwapReport } from "../../api/types";
import { CopyButton, Modal, SatsAmount } from "../../components/ui/display";
import { Button } from "../../components/ui/inputs";
import {
  HOP_ACCENTS,
  OUTGOING_ACCENT,
  ReportFailureBanner,
  ReportHeader,
  ReportHero,
  Row,
  SectionCard,
  TxArtifact,
  satsToBtc,
} from "../../components/ui/report";
import { lightningRouters, type LnRouterOption } from "../../lib/lightning-routers";
import { routerName } from "../../lib/market-format";
import { formatDuration, LIGHTNING_REPORT_STATUS } from "../../lib/wallet-format";

export function LightningSwapReportPage() {
  const { swapId } = useParams<{ swapId: string }>();
  const navigate = useNavigate();
  const [report, setReport] = useState<LightningSwapReport | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [jsonOpen, setJsonOpen] = useState(false);
  const [routers, setRouters] = useState<LnRouterOption[]>([]);

  useEffect(() => {
    // Best-effort, for the names the swap page shows: without the offerbook, addresses stay.
    void lightningRouters().then(setRouters).catch(() => {});
  }, []);

  // Loads overlap (mount, events, the poll); only the latest may land, and none after unmount.
  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const all = await listLightningSwapReports();
      if (mine === seq.current) {
        setReport(all.find((r) => r.swapId === swapId) ?? null);
        setFailed(false);
      }
    } catch {
      // A failed refresh keeps the report already shown.
      if (mine === seq.current) setFailed(true);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [swapId]);

  useEffect(() => {
    setLoading(true);
    setFailed(false);
    setReport(null);
    void load();
    const listeners = ["ln-swap://finished", "ln-swap://updated"].map((event) =>
      subscribe<string>(event, (id) => {
        if (id === swapId) void load();
      }),
    );
    return () => {
      seq.current++;
      for (const listener of listeners) void listener.then((stop) => stop());
    };
  }, [swapId, load]);

  const pending = report?.status === "pending";
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => void load(), 30_000);
    return () => clearInterval(timer);
  }, [pending, load]);

  if (loading) {
    return (
      <div className="grid h-full place-items-center gap-2.5 text-center text-[13px] text-subtle">
        <RefreshCw size={28} strokeWidth={1.6} className="animate-spin text-primary" />
        <span>Loading Lightning swap report…</span>
      </div>
    );
  }

  if (!report) {
    return (
      <div className="grid h-full place-items-center gap-3 text-center">
        <p className="text-[13px] text-subtle">
          {failed ? "Could not read Lightning reports." : "No Lightning swap report found for this swap."}
        </p>
        <Button variant="secondary" onClick={() => navigate("/swap/reports?mode=lightning")}>
          Back to swap reports
        </Button>
      </div>
    );
  }

  const totalFee =
    report.firstFeeSats === null || report.secondFeeSats === null ? null : report.firstFeeSats + report.secondFeeSats;
  const feePct = totalFee !== null && report.sentSats ? (totalFee / report.sentSats) * 100 : null;
  const unknown = <span className="font-mono text-subtle">Unknown</span>;
  const [fundingTxid, fundingVoutRaw] = report.fundingOutpoint.split(":");
  const fundingVout = Number.parseInt(fundingVoutRaw ?? "0", 10) || 0;
  const startTimestamp = Math.max(0, report.completedAt - report.durationSeconds);
  const rawJson = JSON.stringify(report, null, 2);

  const partners = [
    { address: report.firstRouter, role: "Hop 1 · On-chain → Lightning", feeSats: report.firstFeeSats },
    { address: report.secondRouter, role: "Hop 2 · Lightning → On-chain", feeSats: report.secondFeeSats },
  ];

  return (
    <div className="flex h-full flex-col overflow-y-auto px-8 pb-8 pt-2">
      <ReportHeader
        backTo="/swap/reports?mode=lightning"
        backLabel="Back to swap reports"
        swapId={report.swapId}
        status={LIGHTNING_REPORT_STATUS[report.status].swapStatus}
        action={
          <Button size="sm" variant="secondary" onClick={() => setJsonOpen(true)}>
            <Braces size={14} strokeWidth={1.8} />
            Report JSON
          </Button>
        }
      />

      {report.status !== "finished" && !(report.status === "pending" && report.claimTxid) && (
        <ReportFailureBanner
          errorMessage={
            report.status === "pending"
              ? "Not settled yet. Keep Portal open so it can confirm the claim, or refund hop 1 after the refund delay."
              : report.status === "refunded"
                ? "The swap did not complete. Your hop 1 funds were refunded to this wallet."
                : "The swap did not complete, and no hop 1 refund has been seen yet. Check the funding transaction on a block explorer."
          }
        />
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.3fr)_1fr]">
        <div className="flex flex-col gap-4">
          <ReportHero
            label={report.sentSats === null ? "Amount received" : "Amount sent"}
            amountSats={report.sentSats ?? report.receivedSats}
            secondary={
              <>
                {report.sentSats !== null && (
                  <>
                    <SatsAmount sats={report.receivedSats} className="text-success" />{" "}
                  </>
                )}
                before claim mining fee
              </>
            }
            tags={[
              "Routed Lightning swap",
              "2 routers",
              `${report.minConfirmations} ${report.minConfirmations === 1 ? "confirmation" : "confirmations"} requested`,
            ]}
            durationSeconds={report.durationSeconds}
            startTimestamp={startTimestamp}
            endTimestamp={report.completedAt}
          />

          <SectionCard title="On-chain transactions">
            <TxArtifact
              label="Hop 1 funding"
              caption="The on-chain payment you made to fund hop 1."
              txid={fundingTxid}
              vout={fundingVout}
              amountSats={report.sentSats ?? undefined}
              accent={OUTGOING_ACCENT}
              arrow="↗"
            />
            {report.claimTxid && <TxArtifact
              label="Claim transaction"
              caption="Hop 2 amount before the claim transaction’s mining fee."
              txid={report.claimTxid}
              amountSats={report.receivedSats}
              accent={HOP_ACCENTS[0]}
              arrow="↙"
            />}
          </SectionCard>
        </div>

        <div className="flex flex-col gap-4">
          <SectionCard title="Fee details">
            <Row label="You receive (before claim mining fee)">
              <SatsAmount sats={report.receivedSats} />
            </Row>
            <Row label="Hop 1 router fee">
              {report.firstFeeSats === null ? unknown : <SatsAmount sats={report.firstFeeSats} />}
            </Row>
            <Row label="Hop 2 router fee">
              {report.secondFeeSats === null ? unknown : <SatsAmount sats={report.secondFeeSats} />}
            </Row>
            <Row label="Requested confirmations">{report.minConfirmations}</Row>
            <Row label="Duration">{formatDuration(report.durationSeconds)}</Row>
            <div className="mt-1 flex items-baseline justify-between gap-3 border-t border-dashed border-line pt-3.5">
              <span className="font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle">
                Total router fees
              </span>
              {totalFee === null ? (
                unknown
              ) : (
                <div className="text-right">
                  <SatsAmount
                    sats={totalFee}
                    className="font-mono text-[26px] leading-none text-foreground"
                  />
                  <p className="mt-2 font-mono text-[12px] text-muted">
                    {satsToBtc(totalFee)} BTC
                  </p>
                </div>
              )}
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-dashed border-line pt-3.5">
              <span className="font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle">
                % Fees
              </span>
              <strong className="font-mono text-[15px] font-bold text-foreground">
                {feePct === null ? "Unknown" : `${feePct.toFixed(2)}%`}
              </strong>
            </div>
          </SectionCard>

          <SectionCard title="Swap partners (2)">
            {partners.map((entry) => (
              <div
                key={entry.role}
                className="flex items-center justify-between gap-3 rounded-card border border-line bg-surface-raised px-3.5 py-3"
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span
                    className="truncate font-mono text-[12px] text-foreground"
                    title={entry.address}
                  >
                    {routers.find((r) => r.address === entry.address)?.label ?? routerName(entry.address)}
                  </span>
                  <span className="font-mono text-[10.5px] text-subtle">{entry.role}</span>
                </span>
                {entry.feeSats === null ? (
                  unknown
                ) : (
                  <SatsAmount
                    sats={entry.feeSats}
                    className="flex-none text-[12px] font-semibold text-warning"
                  />
                )}
              </div>
            ))}
          </SectionCard>
        </div>
      </div>

      {jsonOpen && (
        <Modal title="Swap report JSON" wide onClose={() => setJsonOpen(false)}>
          <div className="relative">
            <pre className="max-h-[60vh] overflow-auto rounded-control border border-line bg-surface-raised p-3.5 pr-14 font-mono text-[11px] leading-[1.6] text-muted">
              {rawJson}
            </pre>
            <div className="absolute right-2.5 top-2.5">
              <CopyButton text={rawJson} title="Copy JSON" />
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
