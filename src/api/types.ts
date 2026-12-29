// Mirrors src-tauri/src/types.rs (camelCase, sats as numbers).

export type ChainBackendKind = "electrum" | "coreRpc";

export interface ElectrumBackend {
  url: string;
  /** An `.onion` URL is proxied regardless of this flag — the crate rejects one without a proxy. */
  useTor: boolean;
}

export interface NodeBackend {
  host: string;
  port: number;
  username: string;
  password: string;
  zmqPort: number;
}

/** One server the connection gate offers. Fixed in Rust; the choice is never persisted. */
export interface ElectrumPreset {
  label: string;
  url: string;
  /** "bitcoin" or "signet" — the picker colours by this, since one spends real money. */
  network: string;
}

export interface ChainBackendConfig {
  kind: ChainBackendKind;
  electrum: ElectrumBackend;
  /** Prefilled with the standard local-node values so the connection gate can show them. */
  node: NodeBackend | null;
}

/** Mirrors `RouterDefaultsDto`. Deliberately not duplicated as constants here: these are the
 *  protocol crate's own `MakerServerConfig::default()`, and a second copy in the UI is exactly
 *  how the app ended up running ten times core's figures without anyone noticing. */
export interface RouterDefaults {
  fidelityAmount: number;
  /** The crate's minimum bond amount, read from its own config check. */
  minFidelityAmount?: number;
  fidelityTimelock: number;
  /** sats/vB for the bond transaction; the crate's relay minimum is also the floor. */
  fidelityFeerate: number;
  requiredConfirms: number;
  baseFee: number;
  amountRelativeFeePct: number;
  timeRelativeFeePct: number;
}

export interface BackendStatus {
  reachable: boolean;
  error?: string;
  chain?: string;
  blocks?: number;
  synced: boolean;
  /** Hex of the signet challenge script, on signet only. Absent over Electrum even on a
   *  signet — it has no way to report one. */
  signetChallenge?: string;
}

// bootstrapProgress is informational only — openswap's own init doesn't gate on it.
export interface TorStatus {
  reachable: boolean;
  authenticated: boolean;
  bootstrapProgress?: number;
  /** Tor's own name for the phase it is in, e.g. "Loading relay descriptors". */
  bootstrapSummary?: string;
  error?: string;
  /** Loopback ports Portal's own Tor was started on; freshly chosen each run. */
  socksPort?: number;
  controlPort?: number;
}

/** Work a quit or an update would interrupt rather than finish. Payload of `app://quit-blocked`. */
export interface QuitBlockers {
  swapRunning: boolean;
  recoveryRunning: boolean;
  runningRouters: string[];
  /** The running routers with Lightning swaps in flight: stopping one leaves them unwatched. */
  lightningRouters: string[];
}

/** The latest published build against this one. `inPlace` is false when Portal can't replace its
 *  own install (a package-manager install, a read-only folder) and should link the release. */
export interface UpdateInfo {
  current: string;
  latest: string;
  available: boolean;
  inPlace: boolean;
  releaseUrl: string;
}

/** A pull request merged between the running build and the release's. */
export interface Change {
  number: number;
  title: string;
  url: string;
}

/** What an update brings in, newest first, per repository. */
export interface Changes {
  portal: Change[];
  openswap: Change[];
  /** False when the release's history starts after this build, so only newer changes are listed. */
  complete: boolean;
}

/** Payload of `update://progress`. */
export interface UpdateProgress {
  downloaded: number;
  total: number | null;
}

export type ConnectionType = "tor" | "clearnet";

export interface InitConfig {
  walletName: string;
  walletPassword?: string;
  connectionType: ConnectionType;
  dataDir?: string;
}

export interface InitResult {
  walletName: string;
  dataDir: string;
  /** The wallet was already open in another browser and this one joined it. */
  joined: boolean;
  /** Something worth telling the user about how they joined. */
  note?: string;
}

/** Whether a wallet is open. Never an error — "nothing open" is the ordinary answer. */
export interface SessionState {
  initialized: boolean;
  /** The connection gate was cleared this session, with or without a wallet open. */
  connected: boolean;
  walletName: string | null;
  dataDir: string | null;
}

export interface WalletInfo {
  walletName: string;
  walletPath: string;
  dataDir: string;
}

/** Desktop only. The web host reports a storage label through its session view instead —
 *  a browser is never given a server path. */
export interface Paths {
  dataDir: string;
  walletsDir: string;
}

export interface RestoreSelection {
  selectionId: string;
  displayName: string;
}

// Mirrors src-tauri/src/error.rs — every failed invoke() rejects with this.
export interface AppError {
  code: ErrorCode;
  message: string;
  /** How the UI should behave, decided once in Rust beside the codes themselves. Optional so
   *  an error from an older backend still parses. */
  class?: ErrorClass;
  details?: unknown;
}

/** Mirrors `ErrorClass` in `core/src/error.rs`. */
export type ErrorClass =
  | "transient"
  | "needs-input"
  | "needs-restart"
  | "unsafe-to-retry"
  | "silent"
  | "bug";

export function isAppError(e: unknown): e is AppError {
  return typeof e === "object" && e !== null && "code" in e;
}

export type ErrorCode =
  | "RPC_UNREACHABLE"
  | "RPC_AUTH_FAILED"
  | "TOR_UNREACHABLE"
  | "ZMQ_UNREACHABLE"
  | "WALLET_NOT_FOUND"
  | "WALLET_WRONG_PASSWORD"
  | "WALLET_LOAD_FAILED"
  | "WALLET_OPEN_ELSEWHERE"
  | "WALLET_NETWORK_MISMATCH"
  | "WALLET_NEEDS_UPGRADE"
  | "WALLET_UPGRADE_BLOCKED"
  | "RECOVERY_PHRASE_NOT_SAVED"
  | "NOT_INITIALIZED"
  | "SWAP_IN_PROGRESS"
  | "INSUFFICIENT_FUNDS"
  | "NOT_ENOUGH_ROUTERS"
  | "ROUTER_NOT_FOUND"
  | "ROUTER_NOT_INITIALIZED"
  | "ROUTER_ALREADY_RUNNING"
  | "ROUTER_NOT_RUNNING"
  | "ROUTER_BUSY"
  | "REPORT_NOT_FOUND"
  | "USER_CANCELLED"
  | "AUTHORIZATION_DENIED"
  | "SENSITIVE_OPERATION_IN_PROGRESS"
  | "INSECURE_DATA_DIRECTORY"
  | "INVALID_FILE_SELECTION"
  | "BACKEND_ROUTE_CHANGED"
  | "CONTRACTS_BROADCASTED"
  | "UPDATE_FAILED"
  | "LIGHTNING_PAYMENT_NOT_SUBMITTED"
  | "LIGHTNING_NOT_CONFIGURED"
  | "LIGHTNING_NODE_ERROR"
  | "LIGHTNING_INVALID_PEER"
  | "LIGHTNING_INSUFFICIENT_FUNDS"
  | "INVALID_INPUT"
  | "STATE_POISONED"
  | "IO"
  | "INTERNAL";

// ---------------------------------------------------------------------------
// Wallet operations
// ---------------------------------------------------------------------------

export interface Balances {
  regular: number;
  swap: number;
  contract: number;
  fidelity: number;
  spendable: number;
}

export interface SwapLiquidity {
  spendable: number;
  regular: number;
  swap: number;
  maxSwappable: number;
}

export type AddressType = "p2wpkh" | "p2tr";

export interface NewAddress {
  address: string;
  addressType: string;
  /** Full path from the master key, e.g. `m/86'/1'/0'/0/7`. */
  derivationPath?: string;
}

export interface AddressValidation {
  valid: boolean;
  error?: string;
}

export interface TxSummary {
  txid: string;
  category: string;
  amountSats: number;
  confirmations: number;
  address?: string;
  time: number;
  feeSats?: number;
  label?: string;
  /** Unix seconds Portal first saw this transaction. */
  firstSeen?: number;
  /** Full HD path of `address` when Portal knows it. Taker listings only, for now. */
  derivationPath?: string;
}

/** One of the wallet's own HD addresses: handed out for receiving, or holding a coin now. */
export interface WalletAddress {
  address: string;
  addressType: AddressType;
  change: boolean;
  derivationPath: string;
  balanceSats: number;
  /** Some of the balance has no confirmation yet. */
  unconfirmed: boolean;
}

export interface UtxoEntry {
  txid: string;
  vout: number;
  amountSats: number;
  confirmations: number;
  address?: string;
  /** Seed coins only; swap and contract coins are not on an HD key. */
  derivationPath?: string;
  spendable: boolean;
  solvable: boolean;
  spendType: string;
}

export interface Outpoint {
  txid: string;
  vout: number;
}

/** One coin named in a swap report — where the money sat, not which transaction moved it. */
export interface ReportUtxo {
  address: string;
  valueSats: number;
}

export interface SendResult {
  txid: string;
}

/** Sats/vB per tier; null where the chain server has no estimate for it. */
export interface FeeEstimate {
  fast: number | null;
  medium: number | null;
  slow: number | null;
}

export interface PriceEstimate {
  usd: number;
  /** The live request failed and Portal returned its last successfully saved quote. */
  cached: boolean;
}

// ---------------------------------------------------------------------------
// Market / offerbook
// ---------------------------------------------------------------------------

export interface Offer {
  /** Empty for offers saved before routers sent names. */
  name: string;
  baseFee: number;
  amountRelativeFeePct: number;
  timeRelativeFeePct: number;
  requiredConfirms: number;
  maxSize: number;
  minSize: number;
  bondAmountSats: number;
  bondLocktimeHeight: number;
  bondTxid: string;
  bondVout: number;
  bondIsSpent: boolean;
  /** Present only when the router serves Lightning swaps. Mirrors `LightningTermsDto` in core. */
  lightning?: LightningTerms;
}

/** Limits are computed from the router's live channels at offer time. */
export interface LightningTerms {
  /** On-chain to Lightning. */
  swapIn: boolean;
  /** Lightning to on-chain. */
  swapOut: boolean;
  baseFee: number;
  amountRelativeFeePct: number;
  minSize: number;
  maxSwapIn: number;
  maxSwapOut: number;
}

export interface Router {
  address: string;
  /** What the router said it supports: "legacy", "taproot", "ln-swap-in", "ln-swap-out". Empty
   *  until an offer is fetched. */
  features: string[];
  offer?: Offer;
  state: "good" | "bad" | "unresponsive";
}

export interface OfferBookView {
  good: Router[];
  bad: Router[];
  unresponsive: Router[];
  /** Addresses held in OpenSwap's suppression records. Carry no offer or state. */
  suppressedMakers: string[];
  syncing: boolean;
}

// ---------------------------------------------------------------------------
// Router operations
// ---------------------------------------------------------------------------

/** The mining fee a send would pay, sized from the coins it would spend. An upper bound: it
 *  assumes a change output. */
export interface SendFeeEstimate {
  feeSats: number;
  inputs: number;
}

/** A wallet in the picker. `network` is absent until Portal can tell, and `"test"` when all it
 *  knows is that the wallet is on some test network. */
export interface WalletListing {
  name: string;
  network?: string;
}

export interface RouterSettings {
  routerId: string;
  walletName: string;
  /** Published in the router's offer, where wallets show it. */
  name: string;
  networkPort: number;
  rpcPort: number;
  socksPort: number;
  controlPort: number;
  fidelityAmount: number;
  fidelityTimelock: number;
  /** sats/vB for the bond transaction; the crate's relay minimum is also the floor. */
  fidelityFeerate: number;
  requiredConfirms: number;
  baseFee: number;
  amountRelativeFeePct: number;
  timeRelativeFeePct: number;
  dataDir?: string;
  requireBip324?: boolean | null;
  ldkServerUrl?: string | null;
  ldkApiKeyPath?: string | null;
  ldkTlsCertPath?: string | null;
  /** The chain this router's wallet is on, once Portal has seen it start. */
  network?: string;
}

export interface RouterChannel {
  channelId: string;
  userChannelId: string;
  counterparty: string;
  capacity: number;
  outbound: number;
  inbound: number;
  isOutbound: boolean;
  confirmations: number | null;
  state: "pending" | "ready" | "closed" | "open_failed" | "unknown";
  usable: boolean;
}

export interface RouterLightningSwap {
  id: string;
  direction: "in" | "out";
  phase: string;
  amount: number;
  fee: number;
  locktime: number;
  fundingOutpoint: string | null;
  fundingHeight: number | null;
  authorizedHeight: number | null;
  refundTxid: string | null;
}

export interface LightningInvoice {
  paymentHash: string;
  network: string;
  amountMsat: number | null;
  description: string | null;
  expiresAt: number;
}

export type LightningPaymentStatus = "pending" | "settled" | "failed" | "unknown";

export interface RouterLightningInvoice {
  invoice: string;
  paymentHash: string;
}

export interface RouterLightning {
  configured: boolean;
  connected: boolean;
  node: { nodeId: string; blockHeight: number } | null;
  balances: {
    nodeOnchainTotal: number;
    nodeOnchainSpendable: number;
    anchorReserve: number;
    lightningTotal: number;
  } | null;
  canSend: number;
  canReceive: number;
  channels: RouterChannel[];
  swaps: RouterLightningSwap[];
}

/** A wallet's or router's recovery phrase, decrypted for one response. */
export interface RecoveryPhrase {
  words: string;
}

/** The wallet a page is showing, as `InitResult` named it. Mirrors `WalletRef` in core. */
export interface WalletRef {
  walletName: string;
  dataDir: string;
}

export interface RouterInitConfig extends RouterSettings {
  walletPassword: string;
  /** Restore the router's wallet from this registered backup file, with `walletPassword` being
   *  the backup's password. */
  restoreSelection?: string;
  /** Restore the router's wallet from this recovery phrase instead of creating a new one. */
  mnemonic?: string;
}

export interface SuggestedRouterPorts {
  networkPort: number;
  rpcPort: number;
}

/** Per-port conflict message, absent when the port is usable. */
export interface RouterPortCheck {
  networkPort?: string;
  rpcPort?: string;
}

export type RouterPhase =
  | { phase: "notConfigured" }
  | { phase: "restoring" }
  | { phase: "initializing" }
  | { phase: "starting" }
  | { phase: "running" }
  | { phase: "stopping" }
  | { phase: "stopped" }
  | { phase: "failed"; message: string };

export interface RouterStatus {
  routerId: string;
  phase: RouterPhase;
  running: boolean;
  torAddress?: string;
  networkPort: number;
  /** Undefined when the wallet file could not be inspected. */
  walletEncrypted?: boolean;
  /** Whether the running router already holds an unspent bond. Undefined while stopped or busy. */
  hasBond?: boolean;
  lightningWarning?: string;
}

export interface FidelityBond {
  outpoint: Outpoint;
  amountSats: number;
  isSpent: boolean;
  isLocked: boolean;
}

export interface RouterSwapReportSummary {
  swapId: string;
  /** Same `SwapStatus` enum the wallet's own reports carry — one `status_label` serves both. */
  status: SwapStatus;
  startTimestamp: number;
  endTimestamp: number;
  incomingAmountSats: number;
  outgoingAmountSats: number;
  feeEarnedSats: number;
}

export interface RouterSwapReportDetail extends RouterSwapReportSummary {
  network: string;
  swapDurationSeconds: number;
  incomingUtxos: ReportUtxo[];
  outgoingUtxos: ReportUtxo[];
  timelock: number;
  deniabilityProof: Record<string, unknown> | null;
}

// ---------------------------------------------------------------------------
// Swap
// ---------------------------------------------------------------------------

export type ProtocolVersion = "legacy" | "taproot";

export interface SwapRequest {
  protocol: ProtocolVersion;
  amountSats: number;
  /** Omitted requests get the backend's two-router route default. */
  routerCount?: number;
  outpoints?: Outpoint[];
  preferredRouters?: string[];
  /** Funding transactions per hop, 1..=10. Omitted keeps the backend default. */
  txCount?: number;
  /** Sats/vB for every transaction in the swap; whole numbers only. */
  feeRate: number;
  /** Pay a third party instead of the wallet: `amountSats` is then what the receiver gets. */
  paymentAddress?: string;
}

export interface SwapFundingEstimate {
  /** The next two are totals across the wallet's funding split, which may be several txs. */
  vbytes: number;
  feeSats: number;
  /** Wallet UTXOs the funding transactions consume. */
  outgoingUtxoCount: number;
  /** Most the last hop can pay back — one UTXO per contract. A ceiling: a router short of
   *  liquidity commits to fewer splits, and the rest of the route inherits that. */
  incomingUtxoCount: number;
  /** Ceiling: a router's funding splits at the full input budget plus one claim per contract. */
  routeMiningFeePerRouterSats: number;
  /** Claiming the incoming contracts at the end of the swap; depends on the protocol. */
  sweepFeeSats: number;
  /** Dust limit of each swept incoming coin. */
  receiveDustSats: number;
}

export interface RouterFeeInfo {
  address: string;
  protocol: string;
  baseFee: number;
  amountRelativeFeePct: number;
  timeRelativeFeePct: number;
  locktime: number;
  estimatedFeeSats: number;
}

export interface SwapSummary {
  swapId: string;
  protocol: string;
  sendAmountSats: number;
  routers: RouterFeeInfo[];
  /** Ceiling: router fees, every hop's funding and sweep reimbursement at its negotiated
   * maximum, and the wallet's own funding tx. The settled cost can only come in under it. */
  totalEstimatedFeeSats: number;
  /** What the wallet gets back if every cost hits its ceiling, so a floor, not a forecast.
   *  Zero when paying a third party: the receiver is paid and nothing comes back. */
  estimatedReceiveAmountSats: number;
  /** `totalEstimatedFeeSats`, split the same way the summary panel and the report split it. */
  routerFeeSats: number;
  miningFeeSats: number;
  /** Present only when this swap pays a third-party receiver. */
  payment?: PaymentQuote;
}

export interface PaymentQuote {
  address: string;
  /** Exact amount the receiver gets. */
  amountSats: number;
}

// Coarse in-memory lifecycle — for live per-router detail, see SwapTrackerProgress/getSwapTracker.

export interface SwapProgress {
  swapId: string;
  startedAt?: number;
  /** Replayed so a remount can restore what only `prepareSwap` ever returned. */
  summary: SwapSummary;
}

/** Where one router is in the protocol, in order. */
export type RouterStage =
  | "waiting"
  | "negotiated"
  | "handshaking"
  | "confirming"
  | "routed"
  | "key_received"
  | "settled";

export interface RouterProgress {
  address: string;
  stage: RouterStage;
}

export type TrackerPhase =
  | "routers_discovered"
  | "negotiated"
  | "funding_created"
  | "funds_broadcast"
  | "contracts_exchanged"
  | "finalizing"
  | "privkeys_forwarded"
  | "completed"
  | "failed";

// From Portal's own swap journal, folded from the crate's log lines as the swap runs.
export interface SwapTrackerProgress {
  phase: TrackerPhase;
  sendAmountSats: number;
  routerCount: number;
  failureReason?: string;
  routers: RouterProgress[];
  /** Our own Taproot contract transactions, one per split, as they are broadcast. */
  outgoingContractTxids: string[];
  /** Our own funding has confirmed. */
  outgoingConfirmed: boolean;
  protocol: ProtocolVersion;
  /** Each leg's real on-chain txids, in route order, from the swap's own confirmation waits.
   *  Filled while this process runs the swap; empty after a restart. */
  fundingWaitTxids: string[][];
  /** Echoed so a remounted page knows a PaySwap without the prepared quote. */
  paymentAddress?: string;
  paymentAmountSats?: number;
}

/** How far a blocking `prepareSwap` has got, from the crate's log lines. Absent until the
 *  routers are picked. */
export interface SwapPreparation {
  routerCount: number;
  /** Routers that have agreed terms so far. */
  negotiatedCount: number;
}

/** "not_started" while funds are still out, "cleaned_up" once recovery has nothing left. */
export type RecoveryPhase = "not_started" | "cleaned_up";

/** A contract still holding funds, from the wallet's live UTXO set. */
export interface RecoveryContract {
  outpoint: Outpoint;
  amountSats: number;
  /** `hashlock` is spendable once confirmed; `timelock` waits out the refund delay. */
  claimPath: "hashlock" | "timelock";
  confirmations: number;
  /** The first router's payment for a swap this wallet already received — the router's to
   *  claim, not this wallet's to reclaim. */
  routerOwed: boolean;
  /** Blocks still to wait. Timelock only. */
  blocksRemaining?: number;
  /** The refund delay in full, so progress through it can be shown. Timelock only. */
  lockBlocks?: number;
}

/** A claim the recovery loop broadcast, from the crate's recovery reports. */
export interface RecoveredContract {
  txid: string;
  /** "incoming": the route's payment claimed by hashlock. "outgoing": our funding refunded. */
  leg: "incoming" | "outgoing";
}

/**
 * One swap inside the recovery. The crate runs a single recovery loop over every unfinished
 * swap rather than one per swap, so a list of these is a list of what that one recovery is
 * still working through — not a list of concurrent recoveries.
 */
export interface RecoverySummary {
  swapId: string;
  phase: RecoveryPhase;
  failureReason?: string;
  routerCount: number;
  sendAmountSats: number;
  /** How many recovery transactions have claimed this swap's funds back. */
  resolvedCount: number;
  active: boolean;
  updatedAt: number;
  /** How the funds came back, once recovery reported it: "hashlock", "timelock". */
  recoveryTypes: string[];
}

export interface RecoveryStatus {
  active: boolean;
  /** True when OpenSwap's recovery worker is alive; false when an unfinished recovery has no
   * worker; absent when the taker is busy and cannot be inspected without blocking. */
  recoveryRunning?: boolean;
  swapId?: string;
  phase: RecoveryPhase;
  failureReason?: string;
  routerCount: number;
  sendAmountSats: number;
  /** Every key went round the route before it stopped: it went through, and only the router's
   *  payment is left to settle. */
  swapReceived: boolean;
  /** Contracts still holding funds. */
  pending: RecoveryContract[];
  /** Claims already broadcast. */
  resolved: RecoveredContract[];
  /** The longest wait left across every pending timelock contract. */
  blocksRemaining?: number;
  /** This wallet's own funds still in contracts. */
  lockedSats: number;
  /** Router payments still in contracts — not this wallet's. */
  routerOwedSats: number;
  updatedAt?: number;
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

/**
 * The first four come from the crate's report. The last two come from Portal's swap journal for
 * a swap the crate wrote no report for — its process died mid-swap, or it failed past a point
 * the crate reports — and that went to recovery.
 */
export type SwapStatus =
  | "success"
  | "recovery_hashlock"
  | "recovery_timelock"
  | "failed"
  | "interrupted"
  | "recovered";

export interface SwapReportSummary {
  swapId: string;
  status: SwapStatus;
  /** False when the row came from the swap journal, so only its coarse figures are known. */
  reported: boolean;
  startTimestamp: number;
  /** Absent on a journal row: the swap has no recorded end, only a start. */
  endTimestamp?: number;
  outgoingAmountSats: number;
  receivedAmountSats: number;
  feePaidSats: number;
  routersCount: number;
}

export interface ReportRouterFee {
  routerIndex: number;
  baseFeeSats: number;
  amountRelativeFeeSats: number;
  timeRelativeFeeSats: number;
  totalFeeSats: number;
}

/** The coin a completed swap paid the user, recovered from chain rather than the report. */
export interface SwapUtxo {
  txid: string;
  vout: number;
  amountSats: number;
  address: string | null;
}

export interface SwapReportDetail {
  swapId: string;
  status: SwapStatus;
  network: string;
  swapDurationSeconds: number;
  startTimestamp: number;
  endTimestamp: number;
  errorMessage?: string;
  outgoingAmountSats: number;
  receivedAmountSats: number;
  feePaidSats: number;
  miningFeeSats: number;
  feePercentage: number;
  totalRouterFeesSats: number;
  outgoingUtxos: ReportUtxo[];
  incomingUtxos: ReportUtxo[];
  fundingTxids: string[][];
  routersCount: number;
  routerAddresses: string[];
  routerFeeInfo: ReportRouterFee[];
  /** Paid a third-party receiver rather than back to this wallet. */
  paySwap: boolean;
  /** Raw pass-through of the crate's DeniabilityProof (Taproot or Legacy variant) — rendered generically. */
  deniabilityProof: Record<string, unknown> | null;
  /** The crate's report, as JSON. */
  raw: string;
}

// ---------------------------------------------------------------------------
// Logs
// ---------------------------------------------------------------------------

export interface LogLine {
  line: string;
}

// ---------------------------------------------------------------------------
// Address blocklist
// ---------------------------------------------------------------------------

export interface BlocklistEntry {
  address: string;
  label: string | null;
}

export interface BlocklistImport {
  added: number;
  updated: number;
  /** Rows not imported, by their 1-based line in the uploaded file. */
  rejected: { line: number; address: string; reason: string }[];
}

// ---------------------------------------------------------------------------
// Wallet routed Lightning swaps
// ---------------------------------------------------------------------------

export interface LightningSwapRequest {
  /** On-chain amount the wallet receives back from the second router. */
  amountSats: number;
  /** Left out, openswap picks one from the offerbook. */
  firstRouter?: string;
  secondRouter?: string;
  minConfirmations: number;
}

/** `pending` until recovery settles both hops on-chain. Sent and received amounts of a report
 * that never got the router's own numbers are what the HTLCs held; its fees read 0. */
export type LightningReportStatus = "finished" | "pending" | "refunded" | "failed";

export interface LightningSwapReport {
  status: LightningReportStatus;
  swapId: string;
  firstRouter: string;
  secondRouter: string;
  /** Null until known: a report saved mid-swap has only what the wallet's records held. */
  sentSats: number | null;
  receivedSats: number;
  firstFeeSats: number | null;
  secondFeeSats: number | null;
  fundingOutpoint: string;
  claimTxid: string;
  /** Hop 1 refunds recovery broadcast; at most one confirmed. */
  refundTxids?: string[];
  minConfirmations: number;
  durationSeconds: number;
  completedAt: number;
}

export type LightningSwapPhase =
  | "negotiating"
  | "funding"
  | "routing"
  | "claiming"
  | "settling"
  | "finished"
  | "failed";

export interface LightningSwapProgress {
  swapId: string | null;
  phase: LightningSwapPhase;
  amountSats: number;
  firstRouter: string | null;
  secondRouter: string | null;
  minConfirmations: number;
  fundingOutpoint: string | null;
  claimTxid: string | null;
  error: string | null;
  report: LightningSwapReport | null;
  startedAt: number;
}

export interface PendingLightningSwap {
  swapId: string;
  direction: string;
  locktime: number;
  fundingOutpoint: string | null;
  valueSat: number | null;
  holdsPreimage: boolean;
  claimAuthorized: boolean;
  blocksUntilRefund: number | null;
}
