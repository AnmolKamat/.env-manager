import * as vscode from 'vscode';
import * as path from 'path';
import { EnvTablePanel } from './webview/EnvTablePanel.js';
import { VersionControlService, EnvHistoryTreeProvider, EnvHistoryTreeItem } from './services/versionControl.js';
import { GitignoreCheckerService } from './services/gitignoreChecker.js';
import { LintingService, EnvCodeActionProvider } from './services/lintingService.js';
import { generateExampleEnv } from './commands/generateExample.js';
import { exportEnv } from './commands/exportImport.js';
import { prettifyCommand } from './commands/prettify.js';
import { viewHistoryCommand, restoreSnapshotFromTreeCommand } from './commands/versionCommands.js';

const ENV_FILE_SELECTOR: vscode.DocumentSelector = [
  { language: 'dotenv' },
  { pattern: '**/.env' },
  { pattern: '**/.env.*' },
];

export function activate(context: vscode.ExtensionContext) {
  console.log('Env Manager extension activated');

  // ── Initialize services ──
  const versionControl = new VersionControlService(context);
  const gitignoreChecker = new GitignoreCheckerService();
  gitignoreChecker.setContext(context);
  const lintingService = new LintingService();

  // ── Register Tree View Provider for Version History ──
  const historyTreeProvider = new EnvHistoryTreeProvider(versionControl);
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('env-manager.history', historyTreeProvider)
  );

  // ── Register commands ──

  context.subscriptions.push(
    vscode.commands.registerCommand('env-manager.openTableView', () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !isEnvFile(editor.document.uri)) {
        vscode.window.showErrorMessage('Open a .env file first.');
        return;
      }
      EnvTablePanel.createOrShow(
        context.extensionUri,
        editor.document.uri,
        versionControl,
        gitignoreChecker
      );
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('env-manager.generateExample', () => {
      generateExampleEnv();
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('env-manager.prettify', () => {
      prettifyCommand(versionControl);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('env-manager.viewHistory', () => {
      viewHistoryCommand(versionControl);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('env-manager.restoreSnapshotFromTree', (item: EnvHistoryTreeItem) => {
      restoreSnapshotFromTreeCommand(versionControl, item);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('env-manager.exportEnv', () => {
      exportEnv();
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('env-manager.importEnv', () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !isEnvFile(editor.document.uri)) {
        vscode.window.showErrorMessage('Open a .env file first.');
        return;
      }
      // Import is handled through the table view
      EnvTablePanel.createOrShow(
        context.extensionUri,
        editor.document.uri,
        versionControl,
        gitignoreChecker
      );
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('env-manager.checkGitignore', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !isEnvFile(editor.document.uri)) {
        vscode.window.showErrorMessage('Open a .env file first.');
        return;
      }
      const { ignored } = await gitignoreChecker.check(editor.document.uri, false);
      if (!ignored) {
        gitignoreChecker.promptGitignoreWarning(editor.document.uri);
      } else {
        vscode.window.showInformationMessage('✅ This .env file is properly gitignored.');
      }
    })
  );

  // ── Register linting ──

  // Lint on document open
  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument(doc => {
      if (isEnvFile(doc.uri)) {
        lintingService.lintDocumentImmediate(doc);
      }
    })
  );

  // Lint on document change
  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument(e => {
      if (isEnvFile(e.document.uri)) {
        lintingService.lintDocument(e.document);
      }
    })
  );

  // Clean up diagnostics on close
  context.subscriptions.push(
    vscode.workspace.onDidCloseTextDocument(doc => {
      if (isEnvFile(doc.uri)) {
        lintingService.clearDiagnostics(doc.uri);
      }
    })
  );

  // Lint already-open .env files
  for (const doc of vscode.workspace.textDocuments) {
    if (isEnvFile(doc.uri)) {
      lintingService.lintDocumentImmediate(doc);
    }
  }

  // ── Register code action provider ──
  context.subscriptions.push(
    vscode.languages.registerCodeActionsProvider(
      ENV_FILE_SELECTOR,
      new EnvCodeActionProvider(),
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
    )
  );

  // ── Auto-snapshot on save ──
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument(async doc => {
      if (!isEnvFile(doc.uri)) {return;}

      const autoSnapshot = vscode.workspace
        .getConfiguration('envManager')
        .get<boolean>('autoSnapshot', true);

      if (autoSnapshot) {
        await versionControl.saveSnapshot(doc.uri, doc.getText(), 'Auto-save on file save');
      }

      // Re-check gitignore on save
      await gitignoreChecker.checkActiveEditor();
    })
  );

  // ── Start gitignore watching ──
  context.subscriptions.push(gitignoreChecker.startWatching());

  // ── Check gitignore on active editor change ──
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(() => {
      gitignoreChecker.checkActiveEditor();
    })
  );

  // ── Register disposables ──
  context.subscriptions.push(lintingService);
  context.subscriptions.push(new vscode.Disposable(() => gitignoreChecker.dispose()));
}

export function deactivate() {}

// ── Helpers ──

function isEnvFile(uri: vscode.Uri): boolean {
  const basename = path.basename(uri.fsPath);
  return basename === '.env' || basename.startsWith('.env.');
}
