import * as vscode from 'vscode';
import { VersionControlService, EnvHistoryTreeItem } from '../services/versionControl.js';

/**
 * View the version history of the current .env file via QuickPick and restore on select.
 */
export async function viewHistoryCommand(versionControl: VersionControlService): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showErrorMessage('No active editor. Open a .env file first.');
    return;
  }

  const history = versionControl.getHistoryByUri(editor.document.uri);

  if (history.snapshots.length === 0) {
    vscode.window.showInformationMessage('No auto-saved versions for this file yet.');
    return;
  }

  const items: Array<vscode.QuickPickItem & { snapshotId: string }> = history.snapshots.map(s => {
    const date = new Date(s.timestamp);
    const timeStr = date.toLocaleString();
    return {
      label: s.message || `Version from ${timeStr}`,
      description: `${timeStr} · ${s.entryCount} entries`,
      detail: `Snapshot ID: ${s.id}`,
      snapshotId: s.id,
    };
  });

  const selected = await vscode.window.showQuickPick(items, {
    placeHolder: 'Select a version to restore',
    title: 'Env Version History',
  });

  if (!selected) {
    return;
  }

  const confirm = await vscode.window.showWarningMessage(
    `Restore to "${selected.label}"? Current content will be auto-saved first.`,
    'Restore',
    'Cancel'
  );

  if (confirm !== 'Restore') {
    return;
  }

  const result = await versionControl.restoreSnapshot(editor.document.uri, selected.snapshotId);
  if (result) {
    vscode.window.showInformationMessage(
      `✅ Restored to version from ${new Date(result.restored.timestamp).toLocaleString()}`
    );
  }
}

/**
 * Restore a snapshot from the sidebar TreeItem.
 */
export async function restoreSnapshotFromTreeCommand(
  versionControl: VersionControlService,
  item: EnvHistoryTreeItem
): Promise<void> {
  const date = new Date(item.snapshot.timestamp).toLocaleString();
  const label = item.snapshot.message || `version from ${date}`;

  const confirm = await vscode.window.showWarningMessage(
    `Restore to ${label}? Current content will be auto-saved first.`,
    'Restore',
    'Cancel'
  );

  if (confirm !== 'Restore') {
    return;
  }

  const result = await versionControl.restoreSnapshot(item.uri, item.snapshot.id);
  if (result) {
    vscode.window.showInformationMessage(
      `✅ Restored to version from ${new Date(result.restored.timestamp).toLocaleString()}`
    );
  }
}
