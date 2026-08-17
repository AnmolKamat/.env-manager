import * as vscode from 'vscode';
import * as path from 'path';
import { parseEnvContent, serializeEnvDocument } from '../parsers/envParser.js';
import { WebviewToExtensionMessage } from '../types/index.js';
import { VersionControlService } from '../services/versionControl.js';
import { GitignoreCheckerService } from '../services/gitignoreChecker.js';
import { exportEnv, startImport, applyImport } from '../commands/exportImport.js';
import { prettify } from '../services/prettifyService.js';

/**
 * Manages the Env Table webview panel.
 * Handles lifecycle, message routing, and live-sync with the source document.
 */
export class EnvTablePanel {
  public static readonly viewType = 'envManager.tableView';

  private static panels = new Map<string, EnvTablePanel>();

  private readonly panel: vscode.WebviewPanel;
  private readonly extensionUri: vscode.Uri;
  private documentUri: vscode.Uri;
  private disposables: vscode.Disposable[] = [];
  private versionControl: VersionControlService;
  private gitignoreChecker: GitignoreCheckerService;
  private incomingImportContent: string | undefined;

  private constructor(
    panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    documentUri: vscode.Uri,
    versionControl: VersionControlService,
    gitignoreChecker: GitignoreCheckerService
  ) {
    this.panel = panel;
    this.extensionUri = extensionUri;
    this.documentUri = documentUri;
    this.versionControl = versionControl;
    this.gitignoreChecker = gitignoreChecker;

    // Set initial HTML
    this.panel.webview.html = this.getHtmlContent();

    // Listen for webview messages
    this.panel.webview.onDidReceiveMessage(
      (message: WebviewToExtensionMessage) => this.handleMessage(message),
      null,
      this.disposables
    );

    // Listen for document changes (live sync)
    const changeDisposable = vscode.workspace.onDidChangeTextDocument(e => {
      if (e.document.uri.toString() === this.documentUri.toString()) {
        this.sendDocumentData();
      }
    });
    this.disposables.push(changeDisposable);

    // Listen for gitignore/staged status changes
    this.gitignoreChecker.onStatusChange((ignored, staged) => {
      this.panel.webview.postMessage({ command: 'updateGitignoreStatus', ignored });
      this.panel.webview.postMessage({ command: 'updateGitStagedStatus', staged });
    });

    // Dispose handler
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

    // Send initial data
    this.sendDocumentData();
    this.sendGitStatus();
  }

  /**
   * Create or show a panel for the given document.
   */
  public static createOrShow(
    extensionUri: vscode.Uri,
    documentUri: vscode.Uri,
    versionControl: VersionControlService,
    gitignoreChecker: GitignoreCheckerService
  ): EnvTablePanel {
    const key = documentUri.toString();
    const existing = EnvTablePanel.panels.get(key);

    if (existing) {
      existing.panel.reveal(vscode.ViewColumn.Beside);
      return existing;
    }

    const fileName = path.basename(documentUri.fsPath);
    const panel = vscode.window.createWebviewPanel(
      EnvTablePanel.viewType,
      `Env Manager: ${fileName}`,
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [extensionUri],
      }
    );

    const envPanel = new EnvTablePanel(
      panel,
      extensionUri,
      documentUri,
      versionControl,
      gitignoreChecker
    );
    EnvTablePanel.panels.set(key, envPanel);
    return envPanel;
  }

  // ── Message Handling ──

  private async handleMessage(message: WebviewToExtensionMessage): Promise<void> {
    switch (message.command) {
      case 'requestData':
        await this.sendDocumentData();
        await this.sendGitStatus();
        break;

      case 'updateEntry':
        await this.updateEntry(message.line, message.key, message.value);
        break;

      case 'deleteEntry':
        await this.deleteEntry(message.line);
        break;

      case 'addEntry':
        await this.addEntry(message.key, message.value, message.group);
        break;

      case 'copyToClipboard':
        await vscode.env.clipboard.writeText(message.text);
        vscode.window.showInformationMessage('Copied to clipboard!');
        break;

      case 'exportEnv':
        await exportEnv();
        break;

      case 'importEnv':
        await this.handleImport();
        break;

      case 'saveSnapshot':
        await this.handleSaveSnapshot(message.message);
        break;

      case 'togglePrivacy':
        // Privacy is handled entirely in the webview
        break;

      case 'prettify':
        await this.handlePrettify();
        break;

      case 'applyImport':
        await this.handleApplyImport(message.strategy, message.selectedKeys);
        break;
    }
  }

  // ── Data Sync ──

  private async sendDocumentData(): Promise<void> {
    try {
      const doc = await vscode.workspace.openTextDocument(this.documentUri);
      const content = doc.getText();
      const envDoc = parseEnvContent(content);
      const serialized = serializeEnvDocument(envDoc);
      await this.panel.webview.postMessage({ command: 'loadData', data: serialized });
    } catch (err) {
      console.error('Failed to send document data:', err);
    }
  }

  private async sendGitStatus(): Promise<void> {
    const { ignored, staged } = await this.gitignoreChecker.check(this.documentUri);
    await this.panel.webview.postMessage({ command: 'updateGitignoreStatus', ignored });
    await this.panel.webview.postMessage({ command: 'updateGitStagedStatus', staged });
  }

  // ── CRUD Operations ──

  private async updateEntry(line: number, key: string, value: string): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(this.documentUri);
    const lineIndex = line - 1;

    if (lineIndex < 0 || lineIndex >= doc.lineCount) {return;}

    const currentLine = doc.lineAt(lineIndex);
    const currentText = currentLine.text;

    // Reconstruct the line
    const isExported = currentText.trimStart().startsWith('export ');
    const prefix = isExported ? 'export ' : '';
    const needsQuotes = value.includes(' ') || value.includes('#') || value.includes('"');
    const formattedValue = needsQuotes ? `"${value.replace(/"/g, '\\"')}"` : value;
    const newLine = `${prefix}${key}=${formattedValue}`;

    const edit = new vscode.WorkspaceEdit();
    edit.replace(this.documentUri, currentLine.range, newLine);
    await vscode.workspace.applyEdit(edit);
  }

  private async deleteEntry(line: number): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(this.documentUri);
    const lineIndex = line - 1;

    if (lineIndex < 0 || lineIndex >= doc.lineCount) {return;}

    const edit = new vscode.WorkspaceEdit();
    const lineRange = doc.lineAt(lineIndex).rangeIncludingLineBreak;
    edit.delete(this.documentUri, lineRange);
    await vscode.workspace.applyEdit(edit);
  }

  private async addEntry(key: string, value: string, group: string): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(this.documentUri);
    const content = doc.getText();
    const envDoc = parseEnvContent(content);

    // Find the correct insertion position
    const groupEntries = envDoc.groups.get(group);
    let insertLine: number;

    if (groupEntries && groupEntries.length > 0) {
      // Insert after the last entry in the group
      insertLine = groupEntries[groupEntries.length - 1].line;
    } else {
      // Insert at end of file
      insertLine = doc.lineCount;
    }

    const needsQuotes = value.includes(' ') || value.includes('#') || value.includes('"');
    const formattedValue = needsQuotes ? `"${value.replace(/"/g, '\\"')}"` : value;
    const newLine = `${key}=${formattedValue}\n`;

    const edit = new vscode.WorkspaceEdit();
    const position = new vscode.Position(insertLine, 0);
    edit.insert(this.documentUri, position, newLine);
    await vscode.workspace.applyEdit(edit);
  }

  // ── Feature Handlers ──

  private async handleSaveSnapshot(message?: string): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(this.documentUri);
    const snapshot = await this.versionControl.saveSnapshot(
      this.documentUri,
      doc.getText(),
      message || undefined
    );
    vscode.window.showInformationMessage(
      `📸 Snapshot saved: ${snapshot.message || snapshot.id}`
    );
  }

  private async handlePrettify(): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(this.documentUri);
    const original = doc.getText();

    await this.versionControl.saveSnapshot(this.documentUri, original, 'Before prettify');

    const prettified = prettify(original);
    if (prettified === original) {
      vscode.window.showInformationMessage('File is already prettified.');
      return;
    }

    const edit = new vscode.WorkspaceEdit();
    const fullRange = new vscode.Range(doc.positionAt(0), doc.positionAt(original.length));
    edit.replace(this.documentUri, fullRange, prettified);
    await vscode.workspace.applyEdit(edit);
    vscode.window.showInformationMessage('✨ .env file prettified!');
  }

  private async handleImport(): Promise<void> {
    const result = await startImport(this.documentUri);
    if (!result) {return;}

    this.incomingImportContent = result.incomingContent;
    await this.panel.webview.postMessage({
      command: 'showImportDiff',
      diff: result.diff,
      fileName: result.fileName,
    });
  }

  private async handleApplyImport(
    strategy: 'replace' | 'append' | 'manual',
    selectedKeys?: string[]
  ): Promise<void> {
    if (!this.incomingImportContent) {
      vscode.window.showErrorMessage('No import in progress.');
      return;
    }

    // Auto-snapshot before import
    const doc = await vscode.workspace.openTextDocument(this.documentUri);
    await this.versionControl.saveSnapshot(
      this.documentUri,
      doc.getText(),
      `Before import (${strategy})`
    );

    await applyImport(this.documentUri, this.incomingImportContent, strategy, selectedKeys);
    this.incomingImportContent = undefined;
    vscode.window.showInformationMessage('✅ Import applied successfully!');
  }

  // ── HTML Content ──

  private getHtmlContent(): string {
    const webview = this.panel.webview;
    const nonce = getNonce();

    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.css')
    );
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js')
    );

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${webview.cspSource};">
  <link rel="stylesheet" href="${styleUri}">
  <title>Env Manager</title>
</head>
<body>
  <div id="app"></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }

  // ── Dispose ──

  private dispose(): void {
    const key = this.documentUri.toString();
    EnvTablePanel.panels.delete(key);

    this.panel.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables = [];
  }
}

function getNonce(): string {
  let text = '';
  const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}
