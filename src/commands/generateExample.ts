import * as vscode from 'vscode';
import * as path from 'path';
import { parseEnvContent } from '../parsers/envParser.js';

/**
 * Generate a .env.example file from the current .env file.
 * Strips all values (replaces with empty or placeholder), preserves comments and structure.
 */
export async function generateExampleEnv(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showErrorMessage('No active editor. Open a .env file first.');
    return;
  }

  const document = editor.document;
  const content = document.getText();
  const envDoc = parseEnvContent(content);

  // Build the .env.example content
  const lines: string[] = [];
  const rawLines = content.split('\n');
  let lastGroup = '';

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const trimmed = line.trim();

    // Preserve blank lines
    if (trimmed === '') {
      lines.push('');
      continue;
    }

    // Preserve comments as-is
    if (trimmed.startsWith('#')) {
      lines.push(line);
      continue;
    }

    // For key=value lines, keep the key but strip the value
    const entry = envDoc.entries.find(e => e.line === i + 1);
    if (entry) {
      let exampleLine = '';
      if (entry.isExported) {
        exampleLine += 'export ';
      }
      exampleLine += `${entry.key}=`;

      // Add comment if present
      if (entry.comment) {
        exampleLine += ` ${entry.comment}`;
      }

      lines.push(exampleLine);
    } else {
      // Unknown line, keep as-is
      lines.push(line);
    }
  }

  const exampleContent = lines.join('\n');

  // Determine output path
  const currentDir = path.dirname(document.uri.fsPath);
  const currentBase = path.basename(document.uri.fsPath);
  const exampleName = currentBase === '.env' ? '.env.example' : `${currentBase}.example`;
  const exampleUri = vscode.Uri.file(path.join(currentDir, exampleName));

  // Check if file exists
  let shouldWrite = true;
  try {
    await vscode.workspace.fs.stat(exampleUri);
    const choice = await vscode.window.showWarningMessage(
      `"${exampleName}" already exists. Overwrite?`,
      'Overwrite',
      'Cancel'
    );
    shouldWrite = choice === 'Overwrite';
  } catch {
    // File doesn't exist, proceed
  }

  if (!shouldWrite) {return;}

  await vscode.workspace.fs.writeFile(exampleUri, Buffer.from(exampleContent, 'utf-8'));

  const openChoice = await vscode.window.showInformationMessage(
    `Generated "${exampleName}" successfully.`,
    'Open File'
  );
  if (openChoice === 'Open File') {
    const doc = await vscode.workspace.openTextDocument(exampleUri);
    await vscode.window.showTextDocument(doc);
  }
}
