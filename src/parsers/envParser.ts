import { EnvEntry, EnvComment, EnvDocument, SerializedEnvDocument } from '../types/index.js';

const UNGROUPED = 'Ungrouped';

/**
 * Parse a raw .env file string into a structured EnvDocument.
 *
 * Group detection: A comment line (or consecutive block of comment lines)
 * immediately preceding one or more key=value lines becomes the group name
 * for those entries. The `#` prefix and leading whitespace are stripped.
 */
export function parseEnvContent(raw: string): EnvDocument {
  const lines = raw.split('\n');
  const entries: EnvEntry[] = [];
  const comments: EnvComment[] = [];
  const keyOccurrences = new Map<string, number[]>(); // key → array of indices in entries[]

  let currentGroup = UNGROUPED;
  let pendingCommentLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const line = lines[i];
    const trimmed = line.trim();

    // ── Blank line → reset pending comment accumulator ──
    if (trimmed === '') {
      // If there were pending comments that didn't precede a key=value,
      // they are standalone comments, keep them but don't form a group.
      pendingCommentLines = [];
      continue;
    }

    // ── Comment line ──
    if (trimmed.startsWith('#')) {
      comments.push({ text: trimmed, line: lineNum });
      pendingCommentLines.push(trimmed.replace(/^#\s*/, ''));
      continue;
    }

    // ── Key=Value line ──
    const parsed = parseKeyValueLine(trimmed, lineNum);
    if (!parsed) {
      // Not a recognized line, skip
      pendingCommentLines = [];
      continue;
    }

    // If we had pending comment lines, they become the group header
    if (pendingCommentLines.length > 0) {
      currentGroup = pendingCommentLines.join(' ').trim() || UNGROUPED;
      pendingCommentLines = [];
    }

    parsed.group = currentGroup;

    // Track occurrences for duplicate detection
    const idx = entries.length;
    const existing = keyOccurrences.get(parsed.key);
    if (existing) {
      existing.push(idx);
    } else {
      keyOccurrences.set(parsed.key, [idx]);
    }

    entries.push(parsed);
  }

  // ── Mark duplicates ──
  for (const indices of keyOccurrences.values()) {
    if (indices.length > 1) {
      for (const idx of indices) {
        entries[idx].isDuplicate = true;
      }
    }
  }

  // ── Build groups map (preserving file order) ──
  const groups = new Map<string, EnvEntry[]>();
  const groupOrder: string[] = [];
  for (const entry of entries) {
    if (!groups.has(entry.group)) {
      groups.set(entry.group, []);
      groupOrder.push(entry.group);
    }
    groups.get(entry.group)!.push(entry);
  }

  return { entries, groups, groupOrder, comments, raw };
}

/**
 * Parse a single KEY=VALUE line, handling `export` prefix, quoted values,
 * inline comments, and escape sequences.
 */
function parseKeyValueLine(line: string, lineNum: number): EnvEntry | null {
  let remaining = line;
  let isExported = false;

  // Check for `export` prefix
  if (remaining.startsWith('export ') || remaining.startsWith('export\t')) {
    isExported = true;
    remaining = remaining.slice(7).trimStart();
  }

  // Match KEY=VALUE (key must start with letter or underscore)
  const eqIndex = remaining.indexOf('=');
  if (eqIndex === -1) {
    return null;
  }

  const key = remaining.slice(0, eqIndex).trim();
  if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(key)) {
    return null;
  }

  const rawAfterEq = remaining.slice(eqIndex + 1);
  const { value, rawValue, comment } = parseValue(rawAfterEq);

  return {
    key,
    value,
    rawValue,
    line: lineNum,
    comment: comment || undefined,
    group: UNGROUPED,
    isExported,
    isDuplicate: false,
  };
}

/**
 * Parse the value portion of a KEY=VALUE line.
 * Handles double-quoted, single-quoted, backtick-quoted, and unquoted values.
 */
function parseValue(raw: string): { value: string; rawValue: string; comment?: string } {
  const trimmed = raw.trimStart();

  if (trimmed.length === 0) {
    return { value: '', rawValue: '' };
  }

  const firstChar = trimmed[0];

  // ── Double-quoted value ──
  if (firstChar === '"') {
    return parseQuotedValue(trimmed, '"', true);
  }

  // ── Single-quoted value (no escape processing) ──
  if (firstChar === "'") {
    return parseQuotedValue(trimmed, "'", false);
  }

  // ── Backtick-quoted value ──
  if (firstChar === '`') {
    return parseQuotedValue(trimmed, '`', false);
  }

  // ── Unquoted value ──
  // Inline comment detection: ` # ` pattern (space-hash-space)
  const commentMatch = trimmed.match(/\s+#\s/);
  if (commentMatch && commentMatch.index !== undefined) {
    const value = trimmed.slice(0, commentMatch.index).trimEnd();
    const comment = trimmed.slice(commentMatch.index).trim();
    return { value, rawValue: trimmed, comment };
  }

  return { value: trimmed.trimEnd(), rawValue: trimmed.trimEnd() };
}

/**
 * Parse a quoted value, finding the matching close quote.
 */
function parseQuotedValue(
  str: string,
  quote: string,
  processEscapes: boolean
): { value: string; rawValue: string; comment?: string } {
  let i = 1; // skip opening quote
  let value = '';

  while (i < str.length) {
    const ch = str[i];

    if (ch === '\\' && processEscapes && i + 1 < str.length) {
      const next = str[i + 1];
      switch (next) {
        case 'n': value += '\n'; break;
        case 'r': value += '\r'; break;
        case 't': value += '\t'; break;
        case 'f': value += '\f'; break;
        case 'b': value += '\b'; break;
        case '\\': value += '\\'; break;
        case '"': value += '"'; break;
        case '$': value += '$'; break;
        default: value += '\\' + next; break;
      }
      i += 2;
      continue;
    }

    if (ch === quote) {
      // Found closing quote
      const rawValue = str.slice(0, i + 1);
      const after = str.slice(i + 1).trim();
      const comment = after.startsWith('#') ? after : undefined;
      return { value, rawValue, comment };
    }

    value += ch;
    i++;
  }

  // Unclosed quote — treat the whole thing as the value
  return { value, rawValue: str };
}

/**
 * Serialize an EnvDocument for postMessage (convert Maps to plain objects).
 */
export function serializeEnvDocument(doc: EnvDocument): SerializedEnvDocument {
  const groups: Record<string, EnvEntry[]> = {};
  for (const [key, val] of doc.groups) {
    groups[key] = val;
  }
  return {
    entries: doc.entries,
    groups,
    groupOrder: doc.groupOrder,
    comments: doc.comments,
    raw: doc.raw,
  };
}

/**
 * Reconstruct a raw .env string from entries (used by prettify, export, etc.).
 */
export function entriesToEnvString(entries: EnvEntry[], groupOrder: string[]): string {
  const lines: string[] = [];
  let lastGroup = '';

  for (const group of groupOrder) {
    const groupEntries = entries.filter(e => e.group === group);
    if (groupEntries.length === 0) {continue;}

    // Add blank line between groups
    if (lines.length > 0) {
      lines.push('');
    }

    // Add group comment header (skip for Ungrouped)
    if (group !== UNGROUPED) {
      lines.push(`# ${group}`);
    }

    for (const entry of groupEntries) {
      let line = '';
      if (entry.isExported) {
        line += 'export ';
      }
      line += `${entry.key}=${entry.rawValue}`;
      if (entry.comment) {
        line += ` ${entry.comment}`;
      }
      lines.push(line);
    }

    lastGroup = group;
  }

  return lines.join('\n') + '\n';
}
