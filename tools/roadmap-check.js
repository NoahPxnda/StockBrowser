#!/usr/bin/env node
// Checks ROADMAP.md against chunks/: every row has a file, every file has a row,
// numbers/status match, statuses are valid, and no chunk is listed twice.
// Usage: node tools/roadmap-check.js   (prints one line; exit code 1 on problems)
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const STATUSES = new Set(['stub', 'chunk', 'planned', 'building']);
const problems = [];

const rows = fs.readFileSync(path.join(root, 'ROADMAP.md'), 'utf8').split(/\r?\n/)
  .filter((l) => /^\|\s*\d+\s*\|/.test(l))
  .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));

const linked = new Set();
const seen = new Set();
// Columns: # | Chunk | Status | Plan by | Build by | File | Needs  (the file is found by its link, so column order may change)
const MODELS = new Set(['Haiku', 'Sonnet', 'Opus']);
for (const cells of rows) {
  const [num, , status, planBy, buildBy] = cells;
  const file = cells.find((c) => /\]\(chunks\//.test(c));
  if (!MODELS.has(planBy) || !['Sonnet', 'Opus'].includes(planBy)) problems.push(`chunk ${num}: Plan by must be Sonnet or Opus, got "${planBy}"`);
  if (!MODELS.has(buildBy)) problems.push(`chunk ${num}: Build by must be Haiku, Sonnet or Opus, got "${buildBy}"`);
  const m = /\]\(([^)]+)\)/.exec(file || '');
  const rel = m ? m[1] : '';
  if (seen.has(num)) problems.push(`chunk ${num} listed twice`);
  seen.add(num);
  if (!STATUSES.has(status)) problems.push(`chunk ${num}: bad status "${status}"`);
  if (!rel) { problems.push(`chunk ${num}: no file link`); continue; }
  linked.add(path.normalize(rel));
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) { problems.push(`chunk ${num}: missing ${rel}`); continue; }
  const text = fs.readFileSync(full, 'utf8');
  const head = /^# Chunk (\d+):/m.exec(text);
  if (!head || head[1] !== num) problems.push(`chunk ${num}: ${rel} heading has a different number`);
  const st = /\*\*Status:\*\*\s*(\w+)/.exec(text);
  if (!st || st[1] !== status) problems.push(`chunk ${num}: status in file (${st ? st[1] : 'none'}) differs from table (${status})`);
  if (status === 'planned') {
    const plan = text.split(/^## Plan\s*$/m)[1];
    if (plan === undefined) problems.push(`chunk ${num}: planned but no "## Plan"`);
    else {
      const lines = plan.split(/\r?\n/).filter((l) => l.trim()).length;
      if (lines < 20) problems.push(`chunk ${num}: planned but the plan is thin (${lines} lines, need 20+): make it a "chunk" or write a real plan`);
      if (!/stop condition/i.test(plan)) problems.push(`chunk ${num}: planned but the plan has no stop condition`);
      if (!/\btests?\b/i.test(plan)) problems.push(`chunk ${num}: planned but the plan names no tests`);
      if (!/manual check|checks/i.test(plan)) problems.push(`chunk ${num}: planned but the plan has no manual checks`);
    }
  }
}

const dir = path.join(root, 'chunks');
for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
  if (f.endsWith('.md') && !linked.has(path.normalize(path.join('chunks', f)))) problems.push(`chunks/${f} has no ROADMAP row (finished? delete it)`);
}

if (problems.length) {
  console.log(problems.map((p) => 'PROBLEM: ' + p).join('\n'));
  process.exit(1);
}
console.log(`roadmap OK (${rows.length} open chunks)`);
