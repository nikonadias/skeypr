#!/usr/bin/env node
/**
 * docs/PRIVACY-POLICY.md is the source. docs/privacy-page-framer.txt is the
 * same text with the markdown taken out, ready to publish. Generated so the two
 * can never drift again: the page sat two months behind the policy once.
 *
 *   node scripts/gen-privacy-page.mjs          write the page
 *   node scripts/gen-privacy-page.mjs --check  exit 1 if the page is stale
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = path.join(root, 'docs/PRIVACY-POLICY.md');
const TARGET = path.join(root, 'docs/privacy-page-framer.txt');

const inline = (s) =>
  s
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^_(.+)_$/, '$1');

function tableRows(lines) {
  const [, , ...rows] = lines;
  return rows.map((row) => {
    const [what, where, howLong] = row.split('|').slice(1, -1).map((c) => c.trim());
    return `${what}. Where: ${where}. How long: ${howLong}.`;
  });
}

export function toPage(markdown) {
  const out = [];
  for (const raw of markdown.trim().split(/\n\s*\n/)) {
    const lines = raw.split('\n');
    if (raw.trim() === '---') continue;
    if (lines[0].startsWith('|')) {
      out.push(tableRows(lines).join('\n'));
    } else if (lines[0].startsWith('#')) {
      out.push(lines[0].replace(/^#+\s*/, ''));
    } else if (lines[0].startsWith('- ')) {
      const items = [];
      for (const line of lines) {
        if (line.startsWith('- ')) items.push(line);
        else items[items.length - 1] += ` ${line.trim()}`;
      }
      out.push(items.map(inline).join('\n'));
    } else {
      out.push(inline(lines.map((l) => l.trim()).join(' ')));
    }
  }
  return `${out.join('\n\n')}\n`;
}

const page = toPage(fs.readFileSync(SOURCE, 'utf8'));
if (process.argv.includes('--check')) {
  if (fs.readFileSync(TARGET, 'utf8') !== page) {
    console.error('docs/privacy-page-framer.txt is stale. Run node scripts/gen-privacy-page.mjs');
    process.exit(1);
  }
} else {
  fs.writeFileSync(TARGET, page);
}
