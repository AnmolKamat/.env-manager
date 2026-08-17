// ─── Core Data Model ───────────────────────────────────────────────

export interface EnvEntry {
  /** The environment variable key (e.g. DATABASE_URL) */
  key: string;
  /** The resolved value (quotes stripped, escapes processed) */
  value: string;
  /** The raw value as it appears in the file (includes quotes) */
  rawValue: string;
  /** 1-based line number in the source file */
  line: number;
  /** Inline comment on the same line, if any */
  comment?: string;
  /** Group name derived from the nearest preceding block comment */
  group: string;
  /** Whether the line starts with `export` */
  isExported: boolean;
  /** Whether this key appears more than once in the file */
  isDuplicate: boolean;
}

export interface EnvComment {
  /** The full comment text including the `#` */
  text: string;
  /** 1-based line number */
  line: number;
}

export interface EnvDocument {
  /** All key-value entries in file order */
  entries: EnvEntry[];
  /** Entries grouped by their group name */
  groups: Map<string, EnvEntry[]>;
  /** Ordered list of group names (preserves file order) */
  groupOrder: string[];
  /** All standalone comment lines */
  comments: EnvComment[];
  /** The raw file content */
  raw: string;
}

// ─── Version Control ───────────────────────────────────────────────

export interface Snapshot {
  /** Unique snapshot identifier */
  id: string;
  /** ISO-8601 timestamp */
  timestamp: string;
  /** Optional user-provided message */
  message?: string;
  /** The full file content at the time of snapshot */
  content: string;
  /** Number of entries at the time of snapshot */
  entryCount: number;
}

export interface SnapshotHistory {
  /** The workspace-relative file path this history belongs to */
  filePath: string;
  /** Snapshots in reverse chronological order (newest first) */
  snapshots: Snapshot[];
}

// ─── Import / Export ───────────────────────────────────────────────

export interface FormatAdapter {
  /** Unique adapter ID (e.g. 'env', 'json', 'csv') */
  id: string;
  /** Human-readable label (e.g. 'Dotenv (.env)') */
  label: string;
  /** File extensions this adapter handles (e.g. ['.env']) */
  extensions: string[];
  /** Serialize an EnvDocument to a string */
  serialize(doc: EnvDocument): string;
  /** Deserialize a raw string into entries */
  deserialize(content: string): EnvEntry[];
}

export type MergeStrategy = 'replace' | 'append' | 'manual';

export interface DiffEntry {
  key: string;
  currentValue?: string;
  incomingValue?: string;
  /** 'new' = only in incoming, 'modified' = both but different, 'unchanged' = identical, 'missing' = only in current */
  status: 'new' | 'modified' | 'unchanged' | 'missing';
  /** Whether the user has selected this entry for import (used in manual mode) */
  selected: boolean;
}

// ─── Message Protocol (Extension ↔ Webview) ───────────────────────

export type ExtensionToWebviewMessage =
  | { command: 'loadData'; data: SerializedEnvDocument }
  | { command: 'updateGitignoreStatus'; ignored: boolean }
  | { command: 'updateGitStagedStatus'; staged: boolean }
  | { command: 'showImportDiff'; diff: DiffEntry[]; fileName: string };

export type WebviewToExtensionMessage =
  | { command: 'updateEntry'; line: number; key: string; value: string }
  | { command: 'deleteEntry'; line: number }
  | { command: 'addEntry'; key: string; value: string; group: string }
  | { command: 'copyToClipboard'; text: string }
  | { command: 'exportEnv'; format: string }
  | { command: 'importEnv' }
  | { command: 'saveSnapshot'; message?: string }
  | { command: 'togglePrivacy' }
  | { command: 'prettify' }
  | { command: 'applyImport'; strategy: MergeStrategy; selectedKeys?: string[] }
  | { command: 'requestData' };

// ─── Serialized types (for postMessage — no Maps) ──────────────────

export interface SerializedEnvDocument {
  entries: EnvEntry[];
  groups: Record<string, EnvEntry[]>;
  groupOrder: string[];
  comments: EnvComment[];
  raw: string;
}
