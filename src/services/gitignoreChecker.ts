import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);
const SUPPRESS_KEY = 'envManager.suppressGitignoreWarning';

/**
 * Checks whether .env files are properly gitignored and whether they
 * are currently staged in the git index.
 *
 * Traverses parent directories up to the workspace root to check for .gitignore files.
 */
export class GitignoreCheckerService {
  private statusBarItem: vscode.StatusBarItem;
  private checkInterval: ReturnType<typeof setInterval> | undefined;
  private lastIgnoredState: boolean | undefined;
  private lastStagedState: boolean | undefined;
  private onStatusChangeCallbacks: Array<(ignored: boolean, staged: boolean) => void> = [];
  private context: vscode.ExtensionContext | undefined;
  private warnedFiles = new Set<string>();

  constructor() {
    this.statusBarItem = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Right,
      100
    );
    this.statusBarItem.command = 'env-manager.checkGitignore';
  }

  /**
   * Set the extension context (needed for "Don't Show Again" persistence).
   */
  setContext(context: vscode.ExtensionContext): void {
    this.context = context;
  }

  /**
   * Register a callback for when gitignore/staged status changes.
   */
  onStatusChange(callback: (ignored: boolean, staged: boolean) => void): void {
    this.onStatusChangeCallbacks.push(callback);
  }

  /**
   * Start watching active editor.
   */
  startWatching(): vscode.Disposable {
    this.checkActiveEditor(true);

    // Periodic check (quiet, updates status bar & webview only, no popup spam)
    this.checkInterval = setInterval(() => {
      this.checkActiveEditor(false);
    }, 15_000);

    return new vscode.Disposable(() => {
      if (this.checkInterval) {
        clearInterval(this.checkInterval);
        this.checkInterval = undefined;
      }
      this.statusBarItem.dispose();
    });
  }

  /**
   * Check the active editor and update status.
   * @param allowPopup If true and warning is not suppressed, can prompt user.
   */
  async checkActiveEditor(allowPopup = false): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !this.isEnvFile(editor.document.uri)) {
      this.statusBarItem.hide();
      return;
    }
    await this.check(editor.document.uri, allowPopup);
  }

  /**
   * Check if a specific .env file is gitignored and whether it's staged.
   */
  async check(uri: vscode.Uri, allowPopup = false): Promise<{ ignored: boolean; staged: boolean }> {
    // .example files are meant to be committed, treat as ignored/safe
    if (this.isExampleFile(uri)) {
      this.statusBarItem.text = '$(shield) .env.example (public)';
      this.statusBarItem.tooltip = 'Example env files are meant to be committed to version control';
      this.statusBarItem.backgroundColor = undefined;
      this.statusBarItem.show();
      return { ignored: true, staged: false };
    }

    const ignored = await this.isGitignored(uri);
    const staged = await this.isGitStaged(uri);

    this.updateStatusBar(ignored, uri);

    // Fire callbacks if status changed
    if (ignored !== this.lastIgnoredState || staged !== this.lastStagedState) {
      this.lastIgnoredState = ignored;
      this.lastStagedState = staged;
      for (const cb of this.onStatusChangeCallbacks) {
        cb(ignored, staged);
      }
    }

    // Show popup warning if not gitignored, popup allowed, not warned yet this session, and not suppressed
    if (!ignored && allowPopup && !this.isWarningSuppressed()) {
      const fileKey = uri.fsPath;
      if (!this.warnedFiles.has(fileKey)) {
        this.warnedFiles.add(fileKey);
        this.promptGitignoreWarning(uri);
      }
    }

    return { ignored, staged };
  }

  /**
   * Add the given .env file pattern to the closest .gitignore in the workspace.
   */
  async addToGitignore(uri: vscode.Uri): Promise<void> {
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(uri);
    const fileDir = path.dirname(uri.fsPath);
    const fileName = path.basename(uri.fsPath);

    // Target the .gitignore in fileDir if exists, or workspace root .gitignore
    let targetGitignorePath: string;
    const localGitignore = path.join(fileDir, '.gitignore');

    if (fs.existsSync(localGitignore)) {
      targetGitignorePath = localGitignore;
    } else if (workspaceFolder) {
      targetGitignorePath = path.join(workspaceFolder.uri.fsPath, '.gitignore');
    } else {
      targetGitignorePath = localGitignore;
    }

    let content = '';
    try {
      if (fs.existsSync(targetGitignorePath)) {
        content = fs.readFileSync(targetGitignorePath, 'utf-8');
      }
    } catch {
      // file might not exist yet
    }

    // Check if already covered
    const lines = content.split('\n').map(l => l.trim());
    if (lines.includes(fileName) || lines.includes('.env*') || lines.includes('.env') || lines.includes('*.env')) {
      vscode.window.showInformationMessage(`${fileName} is already covered in .gitignore.`);
      await this.check(uri, false);
      return;
    }

    // Append entry
    const newLine = content.length > 0 && !content.endsWith('\n') ? '\n' : '';
    const addition = `${newLine}# Environment variables\n${fileName}\n.env.local\n.env.*.local\n`;
    content += addition;

    try {
      fs.writeFileSync(targetGitignorePath, content, 'utf-8');
      vscode.window.showInformationMessage(`✅ Added "${fileName}" to ${path.basename(path.dirname(targetGitignorePath))}/.gitignore`);
    } catch (err) {
      vscode.window.showErrorMessage(`Failed to write to .gitignore: ${err}`);
    }

    // Re-check immediately
    await this.check(uri, false);
  }

  /**
   * Prompt user with the Gitignore warning dialog (with "Add to .gitignore", "Don't Show Again", and "Dismiss").
   */
  promptGitignoreWarning(uri: vscode.Uri): void {
    const fileName = path.basename(uri.fsPath);
    vscode.window
      .showWarningMessage(
        `⚠️ "${fileName}" is NOT in .gitignore! Your secret keys might be accidentally committed.`,
        'Add to .gitignore',
        "Don't Show Again",
        'Dismiss'
      )
      .then(choice => {
        if (choice === 'Add to .gitignore') {
          this.addToGitignore(uri);
        } else if (choice === "Don't Show Again") {
          this.suppressWarning();
          vscode.window.showInformationMessage(
            'Gitignore warning suppressed for this workspace.'
          );
        }
      });
  }

  /**
   * Get the last known staged state.
   */
  getLastStagedState(): boolean {
    return this.lastStagedState ?? false;
  }

  /**
   * Get the last known ignored state.
   */
  getLastIgnoredState(): boolean {
    return this.lastIgnoredState ?? false;
  }

  dispose(): void {
    if (this.checkInterval) {
      clearInterval(this.checkInterval);
    }
    this.statusBarItem.dispose();
  }

  // ── Private helpers ──

  private isEnvFile(uri: vscode.Uri): boolean {
    const basename = path.basename(uri.fsPath);
    return basename === '.env' || basename.startsWith('.env.') || basename.endsWith('.env');
  }

  private isExampleFile(uri: vscode.Uri): boolean {
    const basename = path.basename(uri.fsPath).toLowerCase();
    return (
      basename === '.env.example' ||
      basename === '.env.sample' ||
      basename === '.env.template' ||
      basename.endsWith('.example') ||
      basename.endsWith('.sample') ||
      basename.startsWith('example.')
    );
  }

  /**
   * Check if the file is gitignored:
   * 1. Try `git check-ignore` (accurate for git workspaces)
   * 2. Walk up directory tree from fileDir to workspaceRoot checking each .gitignore
   */
  private async isGitignored(uri: vscode.Uri): Promise<boolean> {
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(uri);

    // 1. Try git check-ignore command
    if (workspaceFolder) {
      try {
        const relativePath = path.relative(workspaceFolder.uri.fsPath, uri.fsPath);
        await execAsync(`git check-ignore -q "${relativePath}" || git check-ignore -q "${uri.fsPath}"`, {
          cwd: workspaceFolder.uri.fsPath,
        });
        return true;
      } catch {
        // Exit code 1 means git says NOT ignored, or git command failed
      }
    }

    // 2. Manual hierarchical scan from file directory up to workspace root
    return this.manualHierarchicalGitignoreCheck(uri, workspaceFolder?.uri.fsPath);
  }

  /**
   * Walk from file's directory up to workspaceRoot (or parent hierarchy)
   * and test rules in all found .gitignore files.
   */
  private manualHierarchicalGitignoreCheck(uri: vscode.Uri, workspaceRoot?: string): boolean {
    const fileName = path.basename(uri.fsPath);
    const fileDir = path.dirname(uri.fsPath);
    const rootLimit = workspaceRoot ? path.resolve(workspaceRoot) : path.resolve(fileDir);

    let currentDir = path.resolve(fileDir);
    const gitignoreFiles: string[] = [];

    // Collect all .gitignore files starting from current directory up to workspace root
    while (true) {
      const candidate = path.join(currentDir, '.gitignore');
      if (fs.existsSync(candidate)) {
        gitignoreFiles.push(candidate);
      }

      if (currentDir === rootLimit || currentDir === path.dirname(currentDir)) {
        break;
      }
      currentDir = path.dirname(currentDir);
    }

    // If no gitignore files found along path, it is not ignored
    if (gitignoreFiles.length === 0) {
      return false;
    }

    // Test rules from each gitignore
    for (const gitignorePath of gitignoreFiles) {
      try {
        const gitignoreDir = path.dirname(gitignorePath);
        const relativePath = path.relative(gitignoreDir, uri.fsPath).replace(/\\/g, '/');
        const content = fs.readFileSync(gitignorePath, 'utf-8');
        const lines = content.split('\n');

        for (let line of lines) {
          line = line.trim();
          if (!line || line.startsWith('#')) {
            continue;
          }

          // Check pattern matches
          if (this.matchGitignorePattern(line, fileName, relativePath)) {
            return true;
          }
        }
      } catch {
        // Skip unreadable files
      }
    }

    return false;
  }

  /**
   * Test a single gitignore line against fileName and relativePath
   */
  private matchGitignorePattern(pattern: string, fileName: string, relativePath: string): boolean {
    // Strip leading slash
    const cleanPattern = pattern.startsWith('/') ? pattern.slice(1) : pattern;

    // Exact file name match (.env or .env.local)
    if (cleanPattern === fileName || pattern === fileName) {
      return true;
    }

    // Exact relative path match (e.g. backend/.env)
    if (cleanPattern === relativePath || pattern === relativePath) {
      return true;
    }

    // Wildcards
    if (pattern === '.env*' && (fileName === '.env' || fileName.startsWith('.env.'))) {
      return true;
    }

    if (pattern === '*.env' && (fileName === '.env' || fileName.endsWith('.env'))) {
      return true;
    }

    if (pattern === '.env.*' && fileName.startsWith('.env.')) {
      return true;
    }

    if (pattern === '**/.env' && (fileName === '.env' || relativePath.endsWith('/.env') || relativePath === '.env')) {
      return true;
    }

    if (pattern === '**/.env*' && (fileName.startsWith('.env') || relativePath.includes('/.env'))) {
      return true;
    }

    // Directory match (e.g. "config/" or "secrets/" containing the .env)
    if (pattern.endsWith('/')) {
      const dirPattern = pattern.slice(0, -1);
      if (relativePath.startsWith(dirPattern + '/') || relativePath.includes('/' + dirPattern + '/')) {
        return true;
      }
    }

    // Simple glob match converting pattern to regex
    try {
      const regexPattern = cleanPattern
        .replace(/\./g, '\\.')
        .replace(/\*\*/g, '.*')
        .replace(/(?<!\.)\*/g, '[^/]*')
        .replace(/\?/g, '.');
      const regex = new RegExp(`(^|/)${regexPattern}$`);
      if (regex.test(relativePath) || regex.test(fileName)) {
        return true;
      }
    } catch {
      // Invalid regex pattern
    }

    return false;
  }

  private async isGitStaged(uri: vscode.Uri): Promise<boolean> {
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(uri);
    if (!workspaceFolder) {
      return false;
    }

    try {
      const relativePath = path.relative(workspaceFolder.uri.fsPath, uri.fsPath);
      const { stdout } = await execAsync(`git status --porcelain "${relativePath}"`, {
        cwd: workspaceFolder.uri.fsPath,
      });

      const lines = stdout.trim().split('\n').filter(Boolean);
      for (const line of lines) {
        const indexStatus = line[0];
        if (indexStatus === 'A' || indexStatus === 'M' || indexStatus === 'R') {
          return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  private updateStatusBar(ignored: boolean, uri: vscode.Uri): void {
    const fileName = path.basename(uri.fsPath);
    if (ignored) {
      this.statusBarItem.text = '$(shield) .env gitignored';
      this.statusBarItem.tooltip = `${fileName} is properly gitignored (Click to check status)`;
      this.statusBarItem.backgroundColor = undefined;
    } else {
      this.statusBarItem.text = '$(warning) .env NOT gitignored!';
      this.statusBarItem.tooltip = `${fileName} is NOT in .gitignore — click to add to .gitignore`;
      this.statusBarItem.backgroundColor = new vscode.ThemeColor(
        'statusBarItem.warningBackground'
      );
    }
    this.statusBarItem.show();
  }

  private isWarningSuppressed(): boolean {
    const configEnabled = vscode.workspace
      .getConfiguration('envManager')
      .get<boolean>('warnIfNotGitignored', true);
    if (!configEnabled) {
      return true;
    }
    if (!this.context) {
      return false;
    }
    return this.context.workspaceState.get<boolean>(SUPPRESS_KEY, false);
  }

  private suppressWarning(): void {
    if (this.context) {
      this.context.workspaceState.update(SUPPRESS_KEY, true);
    }
    vscode.workspace
      .getConfiguration('envManager')
      .update('warnIfNotGitignored', false, vscode.ConfigurationTarget.Workspace);
  }
}
