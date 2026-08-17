import * as vscode from 'vscode';
import * as path from 'path';
import { Snapshot, SnapshotHistory } from '../types/index.js';

const STORAGE_PREFIX = 'envManager.versions.';
const DEFAULT_MAX_SNAPSHOTS = 50;

/**
 * Local version control for .env files, backed by VS Code workspaceState.
 * Each file gets its own history keyed by workspace-relative path.
 */
export class VersionControlService {
  private _onDidChange = new vscode.EventEmitter<vscode.Uri | undefined>();
  readonly onDidChange = this._onDidChange.event;

  constructor(private readonly context: vscode.ExtensionContext) {}

  /**
   * Save a snapshot of the current file content.
   */
  async saveSnapshot(uri: vscode.Uri, content: string, message?: string): Promise<Snapshot> {
    const filePath = this.getRelativePath(uri);
    const history = this.getHistory(filePath);

    const snapshot: Snapshot = {
      id: this.generateId(),
      timestamp: new Date().toISOString(),
      message,
      content,
      entryCount: this.countEntries(content),
    };

    history.snapshots.unshift(snapshot); // newest first

    // Enforce max snapshots
    const max = this.getMaxSnapshots();
    if (history.snapshots.length > max) {
      history.snapshots = history.snapshots.slice(0, max);
    }

    await this.saveHistory(filePath, history);

    // Notify listeners (like TreeDataProvider)
    this._onDidChange.fire(uri);

    return snapshot;
  }

  /**
   * Get the version history for a file.
   */
  getHistory(filePath: string): SnapshotHistory {
    const key = STORAGE_PREFIX + filePath;
    const stored = this.context.workspaceState.get<SnapshotHistory>(key);
    return stored || { filePath, snapshots: [] };
  }

  /**
   * Get the history for a file by URI.
   */
  getHistoryByUri(uri: vscode.Uri): SnapshotHistory {
    return this.getHistory(this.getRelativePath(uri));
  }

  /**
   * Restore a snapshot: replaces the file content with the snapshot content.
   * Auto-saves the current content as a pre-restore snapshot first.
   */
  async restoreSnapshot(
    uri: vscode.Uri,
    snapshotId: string
  ): Promise<{ restored: Snapshot; preRestoreSnapshot: Snapshot } | undefined> {
    const filePath = this.getRelativePath(uri);
    const history = this.getHistory(filePath);
    const snapshot = history.snapshots.find(s => s.id === snapshotId);

    if (!snapshot) {
      vscode.window.showErrorMessage(`Snapshot ${snapshotId} not found.`);
      return undefined;
    }

    // Read current content and save a pre-restore snapshot
    const currentContent = (await vscode.workspace.fs.readFile(uri)).toString();
    const preRestoreSnapshot = await this.saveSnapshot(
      uri,
      currentContent,
      `Auto-save before restore (${new Date(snapshot.timestamp).toLocaleTimeString()})`
    );

    // Write the snapshot content to the file
    const edit = new vscode.WorkspaceEdit();
    const doc = await vscode.workspace.openTextDocument(uri);
    const fullRange = new vscode.Range(
      doc.positionAt(0),
      doc.positionAt(doc.getText().length)
    );
    edit.replace(uri, fullRange, snapshot.content);
    await vscode.workspace.applyEdit(edit);

    return { restored: snapshot, preRestoreSnapshot };
  }

  /**
   * Get workspace-relative path for a URI.
   */
  getRelativePath(uri: vscode.Uri): string {
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(uri);
    if (workspaceFolder) {
      return vscode.workspace.asRelativePath(uri, false);
    }
    return uri.fsPath;
  }

  // ── Private helpers ──

  private async saveHistory(filePath: string, history: SnapshotHistory): Promise<void> {
    const key = STORAGE_PREFIX + filePath;
    await this.context.workspaceState.update(key, history);
  }

  private getMaxSnapshots(): number {
    return vscode.workspace
      .getConfiguration('envManager')
      .get<number>('maxVersions', DEFAULT_MAX_SNAPSHOTS);
  }

  private generateId(): string {
    return `snap_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  private countEntries(content: string): number {
    return content.split('\n').filter(line => {
      const trimmed = line.trim();
      return trimmed && !trimmed.startsWith('#') && trimmed.includes('=');
    }).length;
  }
}

// ─── Tree View Provider for Explorer Sidebar ─────────────────────────

export class EnvHistoryTreeItem extends vscode.TreeItem {
  constructor(
    public readonly snapshot: Snapshot,
    public readonly uri: vscode.Uri
  ) {
    const date = new Date(snapshot.timestamp);
    const label = snapshot.message || `Version from ${date.toLocaleTimeString()}`;
    super(label, vscode.TreeItemCollapsibleState.None);

    this.description = `${date.toLocaleDateString()} · ${snapshot.entryCount} vars`;
    this.tooltip = `Snapshot: ${snapshot.id}\nSaved: ${date.toLocaleString()}\nVariables: ${snapshot.entryCount}\n${snapshot.message ? `Message: ${snapshot.message}\n` : ''}Click to restore`;
    this.iconPath = new vscode.ThemeIcon('history');
    this.contextValue = 'envSnapshot';
    this.command = {
      title: 'Restore Snapshot',
      command: 'env-manager.restoreSnapshotFromTree',
      arguments: [this],
    };
  }
}

export class EnvHistoryTreeProvider implements vscode.TreeDataProvider<EnvHistoryTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<EnvHistoryTreeItem | undefined | null | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private currentUri: vscode.Uri | undefined;

  constructor(private readonly versionControl: VersionControlService) {
    this.versionControl.onDidChange(() => {
      this.refresh();
    });

    vscode.window.onDidChangeActiveTextEditor(editor => {
      if (editor && this.isEnvFile(editor.document.uri)) {
        this.currentUri = editor.document.uri;
        this.refresh();
      }
    });

    if (vscode.window.activeTextEditor && this.isEnvFile(vscode.window.activeTextEditor.document.uri)) {
      this.currentUri = vscode.window.activeTextEditor.document.uri;
    }
  }

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: EnvHistoryTreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(_element?: EnvHistoryTreeItem): Promise<EnvHistoryTreeItem[]> {
    if (!this.currentUri) {
      const editor = vscode.window.activeTextEditor;
      if (editor && this.isEnvFile(editor.document.uri)) {
        this.currentUri = editor.document.uri;
      }
    }

    if (!this.currentUri) {
      return [];
    }

    const history = this.versionControl.getHistoryByUri(this.currentUri);
    return history.snapshots.map(s => new EnvHistoryTreeItem(s, this.currentUri!));
  }

  private isEnvFile(uri: vscode.Uri): boolean {
    const basename = path.basename(uri.fsPath);
    return basename === '.env' || basename.startsWith('.env.');
  }
}
