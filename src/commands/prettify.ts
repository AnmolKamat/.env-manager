import * as vscode from 'vscode';
import { prettify } from '../services/prettifyService.js';
import { VersionControlService } from '../services/versionControl.js';

/**
 * Prettify the active .env file.
 * Auto-saves a version snapshot before prettifying.
 */
export async function prettifyCommand(versionControl: VersionControlService): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showErrorMessage('No active editor. Open a .env file first.');
    return;
  }

  const document = editor.document;
  const originalContent = document.getText();

  // Save a snapshot before prettifying
  await versionControl.saveSnapshot(document.uri, originalContent, 'Before prettify');

  const prettified = prettify(originalContent);

  if (prettified === originalContent) {
    vscode.window.showInformationMessage('File is already prettified.');
    return;
  }

  const edit = new vscode.WorkspaceEdit();
  const fullRange = new vscode.Range(
    document.positionAt(0),
    document.positionAt(originalContent.length)
  );
  edit.replace(document.uri, fullRange, prettified);
  await vscode.workspace.applyEdit(edit);

  vscode.window.showInformationMessage('✨ .env file prettified!');
}
