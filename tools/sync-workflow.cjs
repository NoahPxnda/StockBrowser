#!/usr/bin/env node
// Refresh shared workflow files and migrate legacy open chunks, preserving project content.
// Usage: node tools/sync-workflow.cjs
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const src = path.join(os.homedir(), '.claude', 'templates', 'project-setup');
const root = path.join(__dirname, '..');
const changes = new Map();
const roadmapPath = path.join(root, 'ROADMAP.md');
let roadmap = fs.readFileSync(roadmapPath, 'utf8');
const statuses = { stub: 'unplanned', planned: 'ready', blocked: 'unplanned' };

roadmap = roadmap.replace(/^\|\s*\d+\s*\|.*$/gm, line => {
  const cells = line.split('|').slice(1, -1).map(cell => cell.trim());
  const [num, chunk, status] = cells;
  if (cells.length !== 7) throw new Error(`chunk ${num}: expected 7 columns; no files changed`);
  if (status === 'building') throw new Error(`chunk ${num}: finish active legacy building work before syncing; no files changed`);
  if (!statuses[status] && !['ready', 'unplanned'].includes(status)) throw new Error(`chunk ${num}: unknown status ${status}; no files changed`);
  const link = /\]\(([^)]+)\)/.exec(chunk);
  if (!link) throw new Error(`chunk ${num}: missing file link; no files changed`);
  const file = path.resolve(root, link[1]);
  const relative = path.relative(path.join(root, 'chunks'), file);
  if (relative.startsWith('..') || path.isAbsolute(relative) || !relative.endsWith('.md')) throw new Error(`chunk ${num}: expected a file in chunks/; no files changed`);
  const text = fs.readFileSync(file, 'utf8');
  const field = /\*\*Status:\*\*\s*(\w+)/;
  if (field.exec(text)?.[1] !== status) throw new Error(`chunk ${num}: row/file status mismatch; no files changed`);
  if (!statuses[status]) return line;
  cells[2] = statuses[status];
  changes.set(file, text.replace(field, `**Status:** ${cells[2]}`));
  return '| ' + cells.join(' | ') + ' |';
});
roadmap = roadmap.replace(/^Status:.*$/m, 'Status: `unplanned` needs decisions or answers · `ready` specified, with a complete plan or no plan required. Needs still controls build order.');
roadmap = roadmap.replace(/^Plan with \/ Build with:.*$/m, 'Plan with: `-` when no plan is required; otherwise choose a planning tier. Build with: choose the implementation tier from the table. Effort after the dot, e.g. `Standard · low`.');
changes.set(roadmapPath, roadmap);

for (const file of ['WORKFLOW.md', 'tools/roadmap-check.cjs', 'tools/roadmap-check.test.cjs', 'tools/sync-workflow.cjs']) {
  changes.set(path.join(root, file), fs.readFileSync(path.join(src, file), 'utf8'));
}

// Preflight all backups before writing anything; repeat runs leave migrated files untouched.
for (const [file, content] of changes) {
  if (!fs.existsSync(file)) continue;
  const old = fs.readFileSync(file, 'utf8');
  if (old === content) { changes.delete(file); continue; }
  const backup = file + '.workflow-v2.bak';
  if (fs.existsSync(backup) && fs.readFileSync(backup, 'utf8') !== old) throw new Error(`Keep or remove previous backup ${backup} before syncing again; no files changed`);
}
for (const [file, content] of changes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) fs.copyFileSync(file, file + '.workflow-v2.bak');
  fs.writeFileSync(file, content);
  console.log('synced ' + path.relative(root, file));
}
console.log('workflow v3 synced; run node tools/roadmap-check.cjs');
