#!/usr/bin/env node
// .cjs so it runs in projects with "type": "module" too.
// Checks ROADMAP.md against chunks/ (workflow v2): every row has a file and every file a row, number and
// status match, tiers are valid, planned chunks have a real plan, blocked chunks have a question.
// Prints "roadmap OK (...) next: N" or the problems; exit code 1 on problems.
// Usage: node tools/roadmap-check.cjs
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const STATUSES = new Set(['stub', 'planned', 'building', 'blocked']);
const PLAN = /^(Deep|Standard)$|^-$/;
const BUILD = /^(Light|Standard|Deep)( · (low|medium|high|xhigh|max))?$/;
const problems = [];

// Rows are found by a leading number, so milestone headings and several tables are fine.
const rows = fs.readFileSync(path.join(root, 'ROADMAP.md'), 'utf8').split(/\r?\n/)
  .filter((l) => /^\|\s*\d+\s*\|/.test(l))
  .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));

const linked = new Set();
const open = new Set(rows.map((c) => c[0]));
const seen = new Set();
let next = null;
// Columns: # | Chunk (link) | Status | Needs | Plan with | Build with | Summary
for (const cells of rows) {
  const [num, chunk, status, needs, planWith, buildWith, summary] = cells;
  if (cells.length !== 7) { problems.push(`chunk ${num}: expected 7 columns, got ${cells.length}`); continue; }
  if (!summary) problems.push(`chunk ${num}: the row needs a one-line Summary`);
  if (seen.has(num)) problems.push(`chunk ${num} listed twice`);
  seen.add(num);
  if (!STATUSES.has(status)) problems.push(`chunk ${num}: bad status "${status}"`);
  if (!PLAN.test(planWith)) problems.push(`chunk ${num}: Plan with must be Deep, Standard or -, got "${planWith}"`);
  if (planWith === '-' && status === 'stub') problems.push(`chunk ${num}: a stub needs Plan with Deep or Standard`);
  if (!BUILD.test(buildWith)) problems.push(`chunk ${num}: Build with must be Light/Standard/Deep (+ " · effort"), got "${buildWith}"`);
  const m = /\]\(([^)]+)\)/.exec(chunk);
  const rel = m ? m[1] : '';
  if (!rel) { problems.push(`chunk ${num}: the name has no file link`); continue; }
  linked.add(path.normalize(rel));
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) { problems.push(`chunk ${num}: missing ${rel}`); continue; }
  const text = fs.readFileSync(full, 'utf8');
  const head = /^# Chunk (\d+):/m.exec(text);
  if (!head || head[1] !== num) problems.push(`chunk ${num}: ${rel} heading has a different number`);
  const st = /\*\*Status:\*\*\s*(\w+)/.exec(text);
  if (!st || st[1] !== status) problems.push(`chunk ${num}: status in file (${st ? st[1] : 'none'}) differs from table (${status})`);
  if (!/^## Summary\s*\n\s*\S/m.test(text)) problems.push(`chunk ${num}: no "## Summary" (2-3 sentences on what the chunk is)`);
  if (status === 'planned' || status === 'building') {
    const plan = text.split(/^## Plan\s*$/m)[1];
    if (plan === undefined) problems.push(`chunk ${num}: ${status} but no "## Plan"`);
    else {
      const body = plan.split(/^## /m)[0];
      if (!/`[^`\s]*[/.][^`\s]*`/.test(body)) problems.push(`chunk ${num}: plan names no files (backticked paths)`);
      if (!/\btests?\b/i.test(body)) problems.push(`chunk ${num}: plan names no test`);
      if (!/stop condition/i.test(body)) problems.push(`chunk ${num}: plan has no stop condition`);
    }
  }
  if (status === 'blocked' && !/^## Question\s*\n\s*\S/m.test(text)) problems.push(`chunk ${num}: blocked but "## Question" is empty`);
  const ready = status === 'planned' || (status === 'stub' && planWith === 'Standard');
  const needsOpen = (/^\d/.test(needs) ? needs.match(/\d+/g) : []).filter((n) => open.has(n));
  if (next === null && ready && needsOpen.length === 0) next = num;
}

const dir = path.join(root, 'chunks');
for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
  if (f.endsWith('.md') && !linked.has(path.normalize(path.join('chunks', f)))) problems.push(`chunks/${f} has no ROADMAP row (finished? move it to chunks/done/)`);
}

if (problems.length) {
  console.log(problems.map((p) => 'PROBLEM: ' + p).join('\n'));
  process.exit(1);
}
console.log(`roadmap OK (${rows.length} open chunks) next: ${next || 'none ready'}`);
