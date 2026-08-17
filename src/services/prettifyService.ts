import { parseEnvContent, entriesToEnvString } from '../parsers/envParser.js';
import { EnvEntry } from '../types/index.js';

/**
 * Prettify an .env file:
 * - Align `=` signs within each group
 * - Sort keys alphabetically within each group (group order preserved)
 * - Normalize whitespace (trim trailing, single blank line between groups)
 * - Preserve comments attached to keys
 */
export function prettify(content: string): string {
  const doc = parseEnvContent(content);
  const lines: string[] = [];

  for (let gi = 0; gi < doc.groupOrder.length; gi++) {
    const groupName = doc.groupOrder[gi];
    const entries = doc.groups.get(groupName);
    if (!entries || entries.length === 0) {continue;}

    // Blank line between groups
    if (lines.length > 0) {
      lines.push('');
    }

    // Group comment header
    if (groupName !== 'Ungrouped') {
      lines.push(`# ${groupName}`);
    }

    // Sort entries alphabetically by key within the group
    const sorted = [...entries].sort((a, b) => a.key.localeCompare(b.key));

    // Find max key length for alignment
    const maxKeyLen = Math.max(...sorted.map(e => {
      let prefix = e.isExported ? 'export '.length : 0;
      return prefix + e.key.length;
    }));

    for (const entry of sorted) {
      let line = '';

      if (entry.isExported) {
        line += 'export ';
      }

      // Pad key for alignment
      const keyPart = entry.isExported ? `export ${entry.key}` : entry.key;
      const padding = ' '.repeat(maxKeyLen - keyPart.length);

      line = `${keyPart}${padding}=${entry.rawValue}`;

      if (entry.comment) {
        line += ` ${entry.comment}`;
      }

      lines.push(line);
    }
  }

  return lines.join('\n') + '\n';
}
