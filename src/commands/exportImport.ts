import * as vscode from 'vscode';
import { parseEnvContent } from '../parsers/envParser.js';
import { EnvEntry, DiffEntry, FormatAdapter } from '../types/index.js';

// ─── .env Format Adapter ───────────────────────────────────────────

const envFormatAdapter: FormatAdapter = {
  id: 'env',
  label: 'Dotenv (.env)',
  extensions: ['.env'],
  serialize(doc) {
    return doc.raw;
  },
  deserialize(content: string): EnvEntry[] {
    return parseEnvContent(content).entries;
  },
};

// Registry of format adapters (extensible — add JSON, CSV, etc. later)
const adapters: FormatAdapter[] = [envFormatAdapter];

function getAdapter(_id: string): FormatAdapter {
  return adapters.find(a => a.id === _id) || envFormatAdapter;
}

// ─── Export Command ────────────────────────────────────────────────

export async function exportEnv(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showErrorMessage('No active editor. Open a .env file first.');
    return;
  }

  const content = editor.document.getText();

  const saveUri = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(editor.document.uri.fsPath + '.export'),
    filters: { 'Dotenv': ['env'] },
    title: 'Export .env File',
  });

  if (!saveUri) {return;}

  await vscode.workspace.fs.writeFile(saveUri, Buffer.from(content, 'utf-8'));
  vscode.window.showInformationMessage(`Exported to ${saveUri.fsPath}`);
}

// ─── Import Command ────────────────────────────────────────────────

/**
 * Import an .env file: opens the file, computes a diff against the current
 * .env, and returns the diff entries for the webview to display.
 *
 * Returns undefined if the user cancels.
 */
export async function startImport(
  currentUri: vscode.Uri
): Promise<{ diff: DiffEntry[]; fileName: string; incomingContent: string } | undefined> {
  const openUris = await vscode.window.showOpenDialog({
    canSelectMany: false,
    filters: { 'Dotenv': ['env', 'env.*'] },
    title: 'Import .env File',
    openLabel: 'Import',
  });

  if (!openUris || openUris.length === 0) {return undefined;}

  const incomingUri = openUris[0];
  const incomingBytes = await vscode.workspace.fs.readFile(incomingUri);
  const incomingContent = incomingBytes.toString();

  const currentBytes = await vscode.workspace.fs.readFile(currentUri);
  const currentContent = currentBytes.toString();

  const diff = computeDiff(currentContent, incomingContent);
  const fileName = incomingUri.fsPath.split('/').pop() || 'imported';

  return { diff, fileName, incomingContent };
}

/**
 * Apply the import based on the selected strategy and entries.
 */
export async function applyImport(
  currentUri: vscode.Uri,
  incomingContent: string,
  strategy: 'replace' | 'append' | 'manual',
  selectedKeys?: string[]
): Promise<void> {
  const currentBytes = await vscode.workspace.fs.readFile(currentUri);
  const currentContent = currentBytes.toString();
  const currentDoc = parseEnvContent(currentContent);
  const incomingDoc = parseEnvContent(incomingContent);

  let newContent: string;

  switch (strategy) {
    case 'replace':
      newContent = incomingContent;
      break;

    case 'append': {
      // Only add keys that don't exist in current
      const currentKeys = new Set(currentDoc.entries.map(e => e.key));
      const newEntries = incomingDoc.entries.filter(e => !currentKeys.has(e.key));

      if (newEntries.length === 0) {
        vscode.window.showInformationMessage('No new entries to append.');
        return;
      }

      const appendLines = newEntries.map(e => {
        const prefix = e.isExported ? 'export ' : '';
        return `${prefix}${e.key}=${e.rawValue}`;
      });

      newContent = currentContent.trimEnd() + '\n\n# Imported\n' + appendLines.join('\n') + '\n';
      break;
    }

    case 'manual': {
      if (!selectedKeys || selectedKeys.length === 0) {
        vscode.window.showInformationMessage('No entries selected for import.');
        return;
      }

      const selected = new Set(selectedKeys);
      const currentKeysMap = new Map(currentDoc.entries.map(e => [e.key, e]));
      const lines = currentContent.split('\n');
      const result = [...lines];

      // Track which keys we've updated
      const updatedKeys = new Set<string>();

      // Update existing keys with new values
      for (const entry of incomingDoc.entries) {
        if (!selected.has(entry.key)) {continue;}

        const existing = currentKeysMap.get(entry.key);
        if (existing) {
          // Replace the line
          const lineIdx = existing.line - 1;
          const prefix = entry.isExported ? 'export ' : '';
          result[lineIdx] = `${prefix}${entry.key}=${entry.rawValue}`;
          updatedKeys.add(entry.key);
        }
      }

      // Append new keys that were selected
      const newKeys = incomingDoc.entries.filter(
        e => selected.has(e.key) && !updatedKeys.has(e.key) && !currentKeysMap.has(e.key)
      );

      if (newKeys.length > 0) {
        result.push('');
        result.push('# Imported');
        for (const entry of newKeys) {
          const prefix = entry.isExported ? 'export ' : '';
          result.push(`${prefix}${entry.key}=${entry.rawValue}`);
        }
      }

      newContent = result.join('\n');
      if (!newContent.endsWith('\n')) {
        newContent += '\n';
      }
      break;
    }

    default:
      return;
  }

  // Apply the edit
  const doc = await vscode.workspace.openTextDocument(currentUri);
  const edit = new vscode.WorkspaceEdit();
  const fullRange = new vscode.Range(
    doc.positionAt(0),
    doc.positionAt(doc.getText().length)
  );
  edit.replace(currentUri, fullRange, newContent);
  await vscode.workspace.applyEdit(edit);
}

// ─── Diff Computation ──────────────────────────────────────────────

export function computeDiff(currentContent: string, incomingContent: string): DiffEntry[] {
  const currentDoc = parseEnvContent(currentContent);
  const incomingDoc = parseEnvContent(incomingContent);

  const currentMap = new Map<string, string>();
  for (const entry of currentDoc.entries) {
    currentMap.set(entry.key, entry.value);
  }

  const incomingMap = new Map<string, string>();
  for (const entry of incomingDoc.entries) {
    incomingMap.set(entry.key, entry.value);
  }

  const diffEntries: DiffEntry[] = [];
  const allKeys = new Set([...currentMap.keys(), ...incomingMap.keys()]);

  for (const key of allKeys) {
    const currentValue = currentMap.get(key);
    const incomingValue = incomingMap.get(key);

    if (currentValue === undefined && incomingValue !== undefined) {
      diffEntries.push({ key, incomingValue, status: 'new', selected: true });
    } else if (currentValue !== undefined && incomingValue === undefined) {
      diffEntries.push({ key, currentValue, status: 'missing', selected: false });
    } else if (currentValue !== incomingValue) {
      diffEntries.push({ key, currentValue, incomingValue, status: 'modified', selected: true });
    } else {
      diffEntries.push({ key, currentValue, incomingValue, status: 'unchanged', selected: false });
    }
  }

  // Sort: new first, then modified, then unchanged, then missing
  const order = { new: 0, modified: 1, unchanged: 2, missing: 3 };
  diffEntries.sort((a, b) => order[a.status] - order[b.status]);

  return diffEntries;
}
