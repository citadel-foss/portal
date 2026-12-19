import { Braces } from "lucide-react";
import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { CopyButton, Modal, SatsAmount } from "../../components/ui/display";
import { Button } from "../../components/ui/inputs";
import {
  HOP_ACCENTS,
  OUTGOING_ACCENT,
  ReportHeader,
  ReportHero,
  Row,
  SectionCard,
  TxArtifact,
  satsToBtc,
} from "../../components/ui/report";
import { PreviewNotice, usePreviewLightningReports } from "../../lib/lightning-preview";
import { formatDuration } from "../../lib/wallet-format";

export function LightningSwapReportPage() {
  const { swapId } = useParams<{ swapId: string }>();
  const navigate = useNavigate();
  const report = usePreviewLightningReports((s) =>
    s.reports.find((r) => r.swapId === swapId),
  );
  const [jsonOpen, setJsonOpen] = useState(false);

  if (!report) {
    return (
      <div className="grid h-full place-items-center gap-3 text-center">
        <p className="text-[13px] text-subtle">No Lightning swap report found for this swap.</p>
        <Button variant="secondary" onClick={() => navigate("/swap/reports?mode=lightning")}>
          Back to Swap Reports
        </Button>
      </div>
    );
  }

  const totalRouterFees = report.routerFees.reduce((sum, r) => sum + r.feeSats, 0);
  const totalFee = totalRouterFees + report.onchainFeeSats;
  const feePct = report.sentSats > 0 ? (totalFee / report.sentSats) * 100 : 0;
  const [fundingTxid, fundingVoutRaw] = report.fundingOutpoint.split(":");
  const fundingVout = Number.parseInt(fundingVoutRaw ?? "0", 10) || 0;
  const startTimestamp = Math.max(0, report.completedAt - report.durationSeconds);
  const rawJson = JSON.stringify(report, null, 2);

  return (
    <div className="flex h-full flex-col overflow-y-auto px-8 pb-8 pt-2">
      <ReportHeader
        backTo="/swap/reports?mode=lightning"
        backLabel="Back to Swap Reports"
        swapId={report.swapId}
        status="success"
        action={
          <Button size="sm" variant="secondary" onClick={() => setJsonOpen(true)}>
            <Braces size={14} strokeWidth={1.8} />
            Report JSON
          </Button>
        }
      />

      <div className="mb-4">
        <PreviewNotice />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.3fr)_1fr]">
        <div className="flex flex-col gap-4">
          <ReportHero
            label="Amount Swapped"
            amountSats={report.sentSats}
            secondary={
              <>
                <SatsAmount sats={report.receivedSats} className="text-success" /> received
              </>
            }
            tags={[
              "Lightning swap",
              `${report.routers.length} ${report.routers.length === 1 ? "router" : "routers"}`,
              `${report.minConfirmations} conf HTLC`,
            ]}
            durationSeconds={report.durationSeconds}
            startTimestamp={startTimestamp}
            endTimestamp={report.completedAt}
          />

          <SectionCard title="On-chain Transactions">
            <TxArtifact
              label="Funding HTLC"
              caption="The on-chain HTLC output you funded to start this swap."
              txid={fundingTxid}
              vout={fundingVout}
              amountSats={report.sentSats}
              accent={OUTGOING_ACCENT}
              arrow="↗"
            />
            <TxArtifact
              label="Claim Transaction"
              caption="The fresh on-chain coins claimed back into your wallet."
              txid={report.claimTxid}
              vout={0}
              amountSats={report.receivedSats}
              accent={HOP_ACCENTS[0]}
              arrow="↙"
            />
          </SectionCard>
        </div>

        <div className="flex flex-col gap-4">
          <SectionCard title="Fee Details">
            <Row label="Received">
              <SatsAmount sats={report.receivedSats} />
            </Row>
            <Row label="Router fees">
              <SatsAmount sats={totalRouterFees} />
            </Row>
            <Row label="On-chain fees">
              <SatsAmount sats={report.onchainFeeSats} />
            </Row>
            <Row label="HTLC confirmations">{report.minConfirmations}</Row>
            <Row label="Duration">{formatDuration(report.durationSeconds)}</Row>
            <div className="mt-1 flex items-baseline justify-between gap-3 border-t border-dashed border-line pt-3.5">
              <span className="font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle">
                Total fee
              </span>
              <div className="text-right">
                <SatsAmount
                  sats={totalFee}
                  className="font-mono text-[26px] leading-none text-foreground"
                />
                <p className="mt-2 font-mono text-[12px] text-muted">
                  {satsToBtc(totalFee)} BTC
                </p>
              </div>
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-dashed border-line pt-3.5">
              <span className="font-mono text-[10.5px] uppercase tracking-[0.18em] text-subtle">
                % Fees
              </span>
              <strong className="font-mono text-[15px] font-bold text-foreground">
                {feePct.toFixed(2)}%
              </strong>
            </div>
          </SectionCard>

          <SectionCard title={`Swap Partners (${report.routers.length})`}>
            {report.routerFees.map((entry, i) => {
              const role =
                report.routerFees.length === 1
                  ? "On-chain ↔ LN"
                  : i === 0
                    ? "Hop 1 · On-chain → LN"
                    : i === report.routerFees.length - 1
                      ? `Hop ${i + 1} · LN → On-chain`
                      : `Hop ${i + 1} · LN relay`;
              return (
                <div
                  key={`${entry.name}-${i}`}
                  className="flex items-center justify-between gap-3 rounded-card border border-line bg-surface-raised px-3.5 py-3"
                >
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate font-mono text-[12px] text-foreground">
                      {entry.name}
                    </span>
                    <span className="font-mono text-[10.5px] text-subtle">{role}</span>
                  </span>
                  <SatsAmount
                    sats={entry.feeSats}
                    className="flex-none text-[12px] font-semibold text-warning"
                  />
                </div>
              );
            })}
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
