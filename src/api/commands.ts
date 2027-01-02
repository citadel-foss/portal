import { invoke } from "./transport";
import type {
  SwapPreparation,
  SendFeeEstimate,
  WalletListing,
  AddressType,
  AddressValidation,
  Balances,
  BackendStatus,
  ChainBackendConfig,
  ElectrumPreset,
  FeeEstimate,
  FidelityBond,
  InitConfig,
  InitResult,
  LogLine,
  Router,
  RouterInitConfig,
  RouterLightning,
  RouterLightningInvoice,
  LightningInvoice,
  LightningPaymentStatus,
  RouterSwapReportDetail,
  RouterSwapReportSummary,
  RouterPortCheck,
  RouterSettings,
  RouterStatus,
  NewAddress,
  OfferBookView,
  Outpoint,
  Paths,
  PriceEstimate,
  ProtocolVersion,
  RecoveryPhrase,
  WalletRef,
  UpdateInfo,
  Changes,
  QuitBlockers,
  RecoveryStatus,
  RecoverySummary,
  SendResult,
  SwapFundingEstimate,
  SwapProgress,
  SwapReportDetail,
  SwapReportSummary,
  SwapUtxo,
  SwapRequest,
  SwapSummary,
  SwapTrackerProgress,
  SuggestedRouterPorts,
  TorStatus,
  TxSummary,
  UtxoEntry,
  WalletAddress,
  RouterDefaults,
  SessionState,
  WalletInfo,
  BlocklistEntry,
  BlocklistImport,
  LightningSwapProgress,
  LightningSwapReport,
  LightningSwapRequest,
  PendingLightningSwap,
} from "./types";

/** What a new router starts with, straight from the protocol crate's defaults. */
export function getRouterDefaults(): Promise<RouterDefaults> {
  return invoke("get_router_defaults");
}

export function getElectrumPresets(): Promise<ElectrumPreset[]> {
  return invoke("get_electrum_presets");
}

export function getChainBackend(): Promise<ChainBackendConfig> {
  return invoke("get_chain_backend");
}

export function setChainBackend(config: ChainBackendConfig): Promise<void> {
  return invoke("set_chain_backend", { config });
}

/**
 * Probes a chain backend with a real chain query. Pass `config` to test unsaved edits;
 * omit it to probe whichever backend this session is using.
 */
export function checkBackend(config?: ChainBackendConfig): Promise<BackendStatus> {
  return invoke("check_backend", { config: config ?? null });
}

/** Starts Portal's own Tor if it isn't up yet; the result carries the ports it landed on. */
export function checkTor(): Promise<TorStatus> {
  return invoke("check_tor");
}

/**
 * Makes the running Tor discard its current attempt and bootstrap again. Tor itself is not
 * restarted — it cannot be, within one process — so this is the only real retry there is.
 */
export function restartTorBootstrap(): Promise<void> {
  return invoke("restart_tor_bootstrap");
}

/** Confirms a quit the user was warned about; the process exits once teardown finishes. */
export function quitApp(): Promise<void> {
  return invoke("quit_app");
}

export function checkUpdate(): Promise<UpdateInfo> {
  return invoke("check_update");
}

/** Resolves once the new build is in place; the app then quits and relaunches by itself. */
export function installUpdate(): Promise<void> {
  return invoke("install_update");
}

export function updateChanges(): Promise<Changes> {
  return invoke("update_changes");
}

export function updateBlockers(): Promise<QuitBlockers> {
  return invoke("update_blockers");
}

export function listWallets(dataDir?: string): Promise<WalletListing[]> {
  return invoke("list_wallets", { dataDir });
}

export function initWallet(config: InitConfig): Promise<InitResult> {
  return invoke("init_taker", { config });
}

/** Takes this session off its wallet so a different one can be unlocked, without stopping
 *  Portal. Returns at once; the wallet closes in the background once nobody is on it and no
 *  swap is running. Routers keep running either way. */
export function lockWallet(): Promise<void> {
  return invoke("shutdown_taker");
}

/** Where this host keeps wallet data. Never derived in the frontend: only the backend knows
 *  the crate's default and whether the session already points somewhere else. */
export function getPaths(): Promise<Paths> {
  return invoke("get_paths");
}

export function getSessionState(): Promise<SessionState> {
  return invoke("get_session_state");
}

export function getWalletInfo(): Promise<WalletInfo> {
  return invoke("get_wallet_info");
}

export function restoreWallet(
  walletName: string,
  socksPort: number | undefined,
  selectionId: string,
  password: string,
  dataDir?: string,
): Promise<void> {
  return invoke("restore_wallet", {
    dataDir,
    walletName,
    socksPort,
    selectionId,
    password,
  });
}

export function restoreWalletFromMnemonic(
  walletName: string,
  mnemonic: string,
  password: string,
  dataDir?: string,
): Promise<void> {
  return invoke("restore_wallet_from_mnemonic", {
    dataDir,
    walletName,
    socksPort: undefined,
    mnemonic,
    password,
  });
}

/** Whether the open wallet's recovery phrase is confirmed as written down. */
export function recoveryPhraseSaved(): Promise<boolean> {
  return invoke("recovery_phrase_saved");
}

/** Decrypts the open wallet's phrase for this one call; nothing keeps it afterwards. */
export function revealRecoveryPhrase(wallet: WalletRef, walletPassword: string): Promise<RecoveryPhrase> {
  return invoke("reveal_recovery_phrase", { wallet, walletPassword });
}

export function confirmRecoveryPhraseSaved(wallet: WalletRef, walletPassword: string): Promise<void> {
  return invoke("confirm_recovery_phrase_saved", { wallet, walletPassword });
}

// ---------------------------------------------------------------------------
// Wallet operations
// ---------------------------------------------------------------------------

export function getBalances(): Promise<Balances> {
  return invoke("get_balances");
}

export async function estimateSwapFunding(
  amountSats: number,
  protocol: ProtocolVersion,
  outpoints: Outpoint[] | undefined,
  txCount: number,
  feeRate: number,
): Promise<SwapFundingEstimate> {
  return invoke("estimate_swap_funding", { amountSats, protocol, outpoints, txCount, feeRate });
}

export function getNewAddress(addressType: AddressType): Promise<NewAddress> {
  return invoke("get_new_address", { addressType });
}

export function validateAddress(address: string): Promise<AddressValidation> {
  return invoke("validate_address", { address });
}

export function getTransactions(
  count?: number,
  skip?: number,
): Promise<TxSummary[]> {
  return invoke("get_transactions", { count, skip });
}

export function listAddresses(): Promise<WalletAddress[]> {
  return invoke("list_addresses");
}

export function listUtxos(): Promise<UtxoEntry[]> {
  return invoke("list_utxos");
}

export function estimateSendFee(
  address: string,
  amountSats: number,
  feeRate?: number,
  outpoints?: Outpoint[],
): Promise<SendFeeEstimate> {
  return invoke("estimate_send_fee", { address, amountSats, feeRate, outpoints });
}

export function sendToAddress(
  address: string,
  amountSats: number,
  feeRate?: number,
  outpoints?: Outpoint[],
): Promise<SendResult> {
  return invoke("send_to_address", { address, amountSats, feeRate, outpoints });
}

export function syncWallet(): Promise<void> {
  return invoke("sync_wallet");
}

/** The mempool's fee quote for `network` (as `chainName` names it); rejects for one it has none for. */
export function estimateFees(): Promise<FeeEstimate> {
  return invoke("estimate_fees");
}

export function getBtcPrice(): Promise<PriceEstimate> {
  return invoke("get_btc_price");
}

// ---------------------------------------------------------------------------
// Market / offerbook
// ---------------------------------------------------------------------------

export function getOffers(): Promise<OfferBookView> {
  return invoke("get_offers");
}

export function syncOfferbook(): Promise<void> {
  return invoke("sync_offerbook");
}

export function pollRouter(address: string): Promise<Router> {
  return invoke("poll_maker", { address });
}

export function removeRouter(address: string): Promise<boolean> {
  return invoke("remove_maker", { address });
}

// ---------------------------------------------------------------------------
// Router operations
// ---------------------------------------------------------------------------

export function listRouters(): Promise<RouterSettings[]> {
  return invoke("list_makers");
}

export function listDashboardImports(): Promise<RouterSettings[]> {
  return invoke("list_dashboard_imports");
}

export function importDashboardRouters(routerIds: string[]): Promise<RouterSettings[]> {
  return invoke("import_dashboard_makers", { routerIds });
}

export function getRouterStatus(routerId: string): Promise<RouterStatus> {
  return invoke("get_maker_status", { routerId });
}

export function initRouter(config: RouterInitConfig): Promise<RouterStatus> {
  return invoke("init_maker", { config });
}

/** False once a create or start has found this router's phrase not yet written down. */
export function routerRecoveryPhraseSaved(routerId: string): Promise<boolean> {
  return invoke("router_recovery_phrase_saved", { routerId });
}

export function revealRouterRecoveryPhrase(routerId: string, walletPassword: string): Promise<RecoveryPhrase> {
  return invoke("reveal_router_recovery_phrase", { routerId, walletPassword });
}

export function confirmRouterRecoveryPhraseSaved(routerId: string, walletPassword: string): Promise<void> {
  return invoke("confirm_router_recovery_phrase_saved", { routerId, walletPassword });
}

export function updateRouterSettings(routerId: string, settings: RouterSettings): Promise<RouterSettings> {
  return invoke("update_maker_settings", { routerId, settings });
}

export function startRouter(routerId: string, walletPassword?: string): Promise<void> {
  return invoke("start_maker", { routerId, walletPassword });
}

export function stopRouter(routerId: string): Promise<void> {
  return invoke("stop_maker", { routerId });
}

export function getRouterInfo(routerId: string): Promise<WalletInfo> {
  return invoke("get_maker_info", { routerId });
}

export function getSavedRouterSettings(routerId: string): Promise<RouterSettings | null> {
  return invoke("get_saved_maker_settings", { routerId });
}

/** The crate's own verdict on router settings before they are saved: null when accepted,
 *  otherwise its message (a bond under its minimum, say). */
export function checkRouterConfig(settings: RouterSettings): Promise<string | null> {
  return invoke("check_router_config", { settings });
}

export function clearRouterSettings(routerId: string): Promise<void> {
  return invoke("clear_maker_settings", { routerId });
}

export function getSuggestedRouterPorts(): Promise<SuggestedRouterPorts> {
  return invoke("get_suggested_maker_ports");
}

/** Verifies a router's listener ports are bindable and unclaimed. Empty result means both are fine. */
export function checkRouterPorts(networkPort: number, rpcPort: number): Promise<RouterPortCheck> {
  return invoke("check_maker_ports", { networkPort, rpcPort });
}

export function getRouterBalances(routerId: string): Promise<Balances> {
  return invoke("get_maker_balances", { routerId });
}

export function listRouterAddresses(routerId: string): Promise<WalletAddress[]> {
  return invoke("list_maker_addresses", { routerId });
}

export function listRouterUtxos(routerId: string): Promise<UtxoEntry[]> {
  return invoke("list_maker_utxos", { routerId });
}

export function getRouterTransactions(routerId: string, count?: number, skip?: number): Promise<TxSummary[]> {
  return invoke("get_maker_transactions", { routerId, count, skip });
}

/** Spend from a router's own wallet. Durable, like the taker spend it mirrors. */
export function sendRouterToAddress(
  routerId: string,
  address: string,
  amountSats: number,
  feeRate?: number,
  outpoints?: Outpoint[],
): Promise<SendResult> {
  return invoke("send_maker_to_address", { routerId, address, amountSats, feeRate, outpoints });
}

export function getRouterNewAddress(routerId: string, addressType: AddressType): Promise<NewAddress> {
  return invoke("get_maker_new_address", { routerId, addressType });
}

export function syncRouterWallet(routerId: string): Promise<void> {
  return invoke("sync_maker_wallet", { routerId });
}

export function listRouterFidelityBonds(routerId: string): Promise<FidelityBond[]> {
  return invoke("list_maker_fidelity_bonds", { routerId });
}

export function getRouterLightning(routerId: string): Promise<RouterLightning> {
  return invoke("get_maker_lightning", { routerId });
}

export function decodeLightningInvoice(invoice: string): Promise<LightningInvoice> {
  return invoke("decode_lightning_invoice", { invoice });
}

export function getRouterLightningPayment(routerId: string, paymentHash: string): Promise<LightningPaymentStatus> {
  return invoke("get_maker_lightning_payment", { routerId, paymentHash });
}

export function recoverRouterLightningSwaps(routerId: string): Promise<number> {
  return invoke("recover_maker_lightning_swaps", { routerId });
}

export function getRouterNodeAddress(routerId: string): Promise<string> {
  return invoke("get_maker_node_address", { routerId });
}

export function fundRouterNode(
  routerId: string,
  amountSats: number,
  feeRate?: number,
): Promise<string> {
  return invoke("fund_maker_node", { routerId, amountSats, feeRate });
}

export function sweepRouterNode(
  routerId: string,
  amountSats: number | null,
  feeRate: number | null,
): Promise<string> {
  return invoke("sweep_maker_node", { routerId, amountSats, feeRate });
}

export function openRouterChannel(
  routerId: string,
  peer: string,
  amountSats: number,
  pushSats?: number | null,
  announceChannel?: boolean,
): Promise<string> {
  return invoke("open_maker_channel", { routerId, peer, amountSats, pushSats, announceChannel });
}

export function closeRouterChannel(
  routerId: string,
  userChannelId: string,
  counterparty: string,
  force: boolean,
): Promise<void> {
  return invoke("close_maker_channel", { routerId, userChannelId, counterparty, force });
}

export function createRouterLightningInvoice(
  routerId: string,
  amountSats: number | null,
  description: string,
  expirySecs?: number,
): Promise<RouterLightningInvoice> {
  return invoke("create_maker_lightning_invoice", { routerId, amountSats, description, expirySecs });
}

export function payRouterLightningInvoice(
  routerId: string,
  invoice: string,
  amountSats: number | null,
): Promise<string> {
  return invoke("pay_maker_lightning_invoice", { routerId, invoice, amountSats });
}

export function listRouterSwapReports(routerId: string): Promise<RouterSwapReportSummary[]> {
  return invoke("list_maker_swap_reports", { routerId });
}

export function getRouterSwapReport(routerId: string, swapId: string): Promise<RouterSwapReportDetail> {
  return invoke("get_maker_swap_report", { routerId, swapId });
}

export function verifyRouterDeniability(routerId: string, swapId: string): Promise<boolean> {
  return invoke("verify_maker_deniability", { routerId, swapId });
}

/** A wallet's log while it is being restored, before it can be opened. */
export function getRestoreLogs(walletName: string, dataDir?: string, lines?: number): Promise<LogLine[]> {
  return invoke("get_restore_logs", { dataDir, walletName, lines });
}

export function getRouterLogs(routerId: string, lines?: number): Promise<LogLine[]> {
  return invoke("get_maker_logs", { routerId, lines });
}

// ---------------------------------------------------------------------------
// Swap
// ---------------------------------------------------------------------------

export function prepareSwap(request: SwapRequest): Promise<SwapSummary> {
  return invoke("prepare_swap", { request });
}

// Result arrives via the "swap://finished" / "swap://failed" events (see
// src-tauri/src/commands/swap.rs); poll getSwapProgress for a snapshot.
export function startSwap(swapId: string): Promise<void> {
  return invoke("start_swap", { swapId });
}

export function cancelSwap(swapId: string): Promise<void> {
  return invoke("cancel_swap", { swapId });
}

export function getSwapProgress(): Promise<SwapProgress | null> {
  return invoke("get_swap_progress");
}

/** Progress for a `prepareSwap` still in flight. Safe to poll while it blocks — it never takes
 *  the taker. */
export function getSwapPreparation(): Promise<SwapPreparation | null> {
  return invoke("get_swap_preparation");
}

/** Omit `swapId` for the running swap; pass one to read a swap the app has already released. */
export function getSwapTracker(swapId?: string): Promise<SwapTrackerProgress | null> {
  return invoke("get_swap_tracker", { swapId: swapId ?? null });
}

export function recoverSwap(): Promise<void> {
  return invoke("recover_swap");
}

/** Omit `swapId` for the newest unfinished swap, which is what the summary poll wants. */
export function getRecoveryStatus(swapId?: string): Promise<RecoveryStatus> {
  return invoke("get_recovery_status", { swapId });
}

/** Every swap the one recovery loop is still working through, newest first. */
export function listRecoveries(): Promise<RecoverySummary[]> {
  return invoke("list_recoveries");
}

// ---------------------------------------------------------------------------
// Routed Lightning swaps (wallet)
// ---------------------------------------------------------------------------

export function startLightningRoutedSwap(request: LightningSwapRequest): Promise<void> {
  return invoke("start_lightning_routed_swap", { request });
}

export function getLightningSwapProgress(): Promise<LightningSwapProgress | null> {
  return invoke("get_lightning_swap_progress");
}

export function clearLightningSwapProgress(): Promise<void> {
  return invoke("clear_lightning_swap_progress");
}

export function listLightningSwapReports(): Promise<LightningSwapReport[]> {
  return invoke("list_lightning_swap_reports");
}

export function listPendingLightningSwaps(): Promise<PendingLightningSwap[]> {
  return invoke("list_pending_lightning_swaps");
}

export function recoverLightningSwaps(): Promise<string[]> {
  return invoke("recover_lightning_swaps");
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

export function listSwapReports(): Promise<SwapReportSummary[]> {
  return invoke("list_swap_reports");
}

export function getSwapReport(swapId: string): Promise<SwapReportDetail> {
  return invoke("get_swap_report", { swapId });
}

/** Walks the chain to find the coin this swap paid out; null when the sweep isn't found. */
export function getIncomingSwapUtxo(swapId: string): Promise<SwapUtxo | null> {
  return invoke("get_incoming_swap_utxo", { swapId });
}

export function verifyDeniability(swapId: string): Promise<boolean> {
  return invoke("verify_deniability", { swapId });
}

// ---------------------------------------------------------------------------
// Logs
// ---------------------------------------------------------------------------

export function getLogs(lines?: number): Promise<LogLine[]> {
  return invoke("get_logs", { lines });
}

// ---------------------------------------------------------------------------
// Address blocklist — one list shared by every wallet, another by every router.
// ---------------------------------------------------------------------------

export function listWalletBlocklist(): Promise<BlocklistEntry[]> {
  return invoke("list_taker_blocklist");
}

export function importWalletBlocklist(csv: string): Promise<BlocklistImport> {
  return invoke("import_taker_blocklist", { csv });
}

export function removeWalletBlocklist(addresses: string[]): Promise<number> {
  return invoke("remove_taker_blocklist", { addresses });
}

export function listRouterBlocklist(routerId: string): Promise<BlocklistEntry[]> {
  return invoke("list_maker_blocklist", { routerId });
}

export function importRouterBlocklist(routerId: string, csv: string): Promise<BlocklistImport> {
  return invoke("import_maker_blocklist", { routerId, csv });
}

export function removeRouterBlocklist(routerId: string, addresses: string[]): Promise<number> {
  return invoke("remove_maker_blocklist", { routerId, addresses });
}
