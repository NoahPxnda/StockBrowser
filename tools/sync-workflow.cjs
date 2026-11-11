#!/usr/bin/env node
// Refreshes WORKFLOW.md and tools/roadmap-check.cjs from the shared template so projects do not drift.
// Usage: node tools/sync-workflow.cjs   (run in a project that already has the v2 layout)
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const src = path.join(os.homedir(), '.claude', 'templates', 'project-setup');
const root = path.join(__dirname, '..');
for (const f of ['WORKFLOW.md', 'tools/roadmap-check.cjs', 'tools/sync-workflow.cjs']) {
  fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  fs.copyFileSync(path.join(src, f), path.join(root, f));
  console.log('synced ' + f);
}
