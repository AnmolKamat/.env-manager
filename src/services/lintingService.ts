import * as vscode from 'vscode';
import { parseEnvContent } from '../parsers/envParser.js';

/**
 * Linting service for .env files.
 * Currently supports duplicate key detection.
 * Reports diagnostics to VS Code's Problems panel.
 */
export class LintingService {
  private diagnosticCollection: vscode.DiagnosticCollection;
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    this.diagnosticCollection = vscode.languages.createDiagnosticCollection('env-manager');
  }

  /**
   * Lint a document (debounced).
   */
  lintDocument(document: vscode.TextDocument): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.performLint(document);
    }, 300);
  }

  /**
   * Lint a document immediately.
   */
  lintDocumentImmediate(document: vscode.TextDocument): void {
    this.performLint(document);
  }

  /**
   * Clear diagnostics for a document.
   */
  clearDiagnostics(uri: vscode.Uri): void {
    this.diagnosticCollection.delete(uri);
  }

  dispose(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.diagnosticCollection.dispose();
  }

  // ── Private ──

  private performLint(document: vscode.TextDocument): void {
    const text = document.getText();
    const envDoc = parseEnvContent(text);
    const diagnostics: vscode.Diagnostic[] = [];

    // ── Duplicate key detection ──
    const keyLocations = new Map<string, Array<{ line: number; key: string }>>();

    for (const entry of envDoc.entries) {
      const existing = keyLocations.get(entry.key);
      if (existing) {
        existing.push({ line: entry.line, key: entry.key });
      } else {
        keyLocations.set(entry.key, [{ line: entry.line, key: entry.key }]);
      }
    }

    for (const [key, locations] of keyLocations) {
      if (locations.length <= 1) {continue;}

      for (let i = 0; i < locations.length; i++) {
        const loc = locations[i];
        const lineIndex = loc.line - 1; // 0-based for VS Code
        const lineText = document.lineAt(lineIndex).text;
        const keyStart = lineText.indexOf(key);
        const keyEnd = keyStart + key.length;

        const range = new vscode.Range(
          new vscode.Position(lineIndex, keyStart >= 0 ? keyStart : 0),
          new vscode.Position(lineIndex, keyEnd >= 0 ? keyEnd : lineText.length)
        );

        const otherLines = locations
          .filter((_, idx) => idx !== i)
          .map(l => l.line)
          .join(', ');

        const diagnostic = new vscode.Diagnostic(
          range,
          `Duplicate key "${key}" — also defined on line(s): ${otherLines}`,
          vscode.DiagnosticSeverity.Warning
        );
        diagnostic.source = 'env-manager';
        diagnostic.code = 'duplicate-key';

        diagnostics.push(diagnostic);
      }
    }

    this.diagnosticCollection.set(document.uri, diagnostics);
  }
}

/**
 * Code action provider for quick-fixes on env-manager diagnostics.
 */
export class EnvCodeActionProvider implements vscode.CodeActionProvider {
  provideCodeActions(
    document: vscode.TextDocument,
    range: vscode.Range,
    context: vscode.CodeActionContext
  ): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];

    for (const diagnostic of context.diagnostics) {
      if (diagnostic.source !== 'env-manager') {continue;}

      if (diagnostic.code === 'duplicate-key') {
        // Quick fix: remove this duplicate line
        const removeAction = new vscode.CodeAction(
          'Remove this duplicate line',
          vscode.CodeActionKind.QuickFix
        );
        const edit = new vscode.WorkspaceEdit();
        const lineIndex = diagnostic.range.start.line;
        const fullLineRange = document.lineAt(lineIndex).rangeIncludingLineBreak;
        edit.delete(document.uri, fullLineRange);
        removeAction.edit = edit;
        removeAction.diagnostics = [diagnostic];
        removeAction.isPreferred = true;
        actions.push(removeAction);
      }
    }

    return actions;
  }
}
