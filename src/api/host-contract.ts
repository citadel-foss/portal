/** What every host must provide. Kept apart from `transport.ts` so both hosts can import the
 *  shape without importing each other. */
/** What the host knows about the current viewer: whether it has signed in with the owner
 *  password. Both hosts ask their backend. */
export interface SessionInfo {
  authenticated: boolean;
  /** False on a fresh self-hosted install: the first visitor chooses the owner password
   *  before there is one to log in with. */
  hasOwner: boolean;
}

export interface HostSession {
  /** Called once at startup, before any command runs. */
  restore(): Promise<SessionInfo>;
  login(password: string): Promise<void>;
  /** Set the owner password on an unowned installation, then log in. */
  claim(password: string): Promise<void>;
}

export interface HostCapabilities {
  /** Whether a Router Dashboard install can be read off this machine's disk. Desktop only:
   *  the command is not registered on the web host, so asking there is a guaranteed 404. */
  localDashboardImport: boolean;
  /** A native picker exists; the web host uploads instead and hides location controls. */
  nativeFilePicker: boolean;
  /** Quitting the process is offered. Never on the web: the supervisor owns the daemon. */
  canQuit: boolean;
  /** The app can check for and install updates. */
  selfUpdate: boolean;
}

/** A durable operation whose outcome the server could not confirm. */
export interface UnresolvedOperation {
  operationId: string;
  kind: string;
  createdAt: number;
  /** The request with secrets removed — carries `address` and `amountSats` for a send. */
  request?: { address?: string; amountSats?: number };
  /** Present only if a transaction id was recorded before the outcome was lost. Without
   *  one there is nothing to look for on-chain, and only the owner can settle it. */
  result?: { txid?: string };
}

export interface HostOperations {
  /** Unresolved work that is holding up new spending from the open wallet, or from
   *  `routerId` when given. Empty on desktop, which has no journal, so every caller degrades
   *  to "nothing is blocked". */
  blocking(routerId?: string): Promise<UnresolvedOperation[]>;
  /** Re-read chain evidence. Settles the operation if its transaction appears. */
  reconcile(id: string): Promise<void>;
  /** Record that the owner accepts an outcome that cannot be proven. */
  acknowledge(id: string): Promise<void>;
}

export interface Host {
  invoke<T>(name: string, args?: Record<string, unknown>): Promise<T>;
  subscribe<T>(event: string, handler: (payload: T) => void): Promise<() => void>;
  capabilities: HostCapabilities;
  session: HostSession;
  operations: HostOperations;
  openExternal(url: string): Promise<void>;
  pickDirectory(defaultPath?: string): Promise<string | null>;
  pickFile(defaultPath?: string): Promise<string | null>;
  /** Chooses a wallet backup and registers it with the server, returning the opaque ID a
   *  restore consumes. Desktop opens a native picker; web uploads the bytes. Either way the
   *  browser never learns a server path. */
  selectBackup(): Promise<RestoreSelection>;
  /** Writes an encrypted backup of the open wallet, or of `routerId`'s wallet, and returns the
   *  file's name. `walletPassword` unseals the wallet's seed. Desktop saves it
   *  where a native dialog says; web has the server produce it and downloads it. */
  createBackup(walletPassword: string, password: string, routerId?: string): Promise<string>;
  /** Called once an update is installed. Resolves only if the host is back and the page has
   *  been told to reload; rejects if it never came back. */
  awaitRestart(): Promise<void>;
  /** Keeps the window out of screenshots, recordings and screen shares while `on`. Resolves
   *  whether it is: never in a browser, which offers no such control, nor on Linux. */
  protectScreen(on: boolean): Promise<boolean>;
}

/** Mirrors `RestoreSelectionView` in core. */
export interface RestoreSelection {
  selectionId: string;
  displayName: string;
}
