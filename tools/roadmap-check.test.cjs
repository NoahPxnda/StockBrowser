const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function check(t, chunks) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-check-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'tools'));
  fs.mkdirSync(path.join(root, 'chunks'));
  fs.copyFileSync(path.join(__dirname, 'roadmap-check.cjs'), path.join(root, 'tools/roadmap-check.cjs'));
  const rows = chunks.map(({ status = 'ready', tier = '-', needs = 'none', plan = 'Not required.', goal = 'Change label.', done = 'New label appears.', question = '' }, i) => {
    const n = i + 1;
    fs.writeFileSync(path.join(root, `chunks/${n}.md`), `# Chunk ${n}: Label\n\n- **Status:** ${status}\n- **Goal:** ${goal}\n- **Items:** Change label.\n- **Done when:** ${done}\n\n## Summary\nChange a label.\n\n## Plan\n${plan}\n${question ? `\n## Question\n${question}\n` : ''}`);
    return `| ${n} | [Label](chunks/${n}.md) | ${status} | ${needs} | ${tier} | Light | Change a label. |`;
  });
  fs.writeFileSync(path.join(root, 'ROADMAP.md'), rows.join('\n'));
  return spawnSync(process.execPath, [path.join(root, 'tools/roadmap-check.cjs')], { encoding: 'utf8' });
}

test('ready chunk can explicitly skip planning', t => {
  const result = check(t, [{}]);
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /next: 1/);
});

test('ready chunk with a complete plan is buildable', t => {
  const result = check(t, [{ tier: 'Standard', plan: 'Files: `app.js`\nTests: label test\nSteps: change label\nChecks: run label test\nStop condition: label appears' }]);
  assert.equal(result.status, 0, result.stdout);
});

test('unplanned and dependency-waiting chunks are not selected', t => {
  const result = check(t, [{ status: 'unplanned', tier: 'Standard', plan: 'Pending.' }, { needs: '1' }, {}]);
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /next: 3/);
});

test('ready rejects missing scope, incomplete plans, and unresolved questions', t => {
  for (const chunk of [{ goal: '' }, { done: '' }, { plan: 'x' }, { tier: 'Deep', plan: 'Not required.' }, { tier: 'Standard', plan: 'Files: `app.js`' }, { question: 'Which label?' }]) {
    const result = check(t, [chunk]);
    assert.equal(result.status, 1, JSON.stringify(chunk));
  }
});

test('legacy statuses require migration', t => {
  for (const status of ['stub', 'planned', 'building', 'blocked']) {
    const result = check(t, [{ status }]);
    assert.equal(result.status, 1, status);
    assert.match(result.stdout, /bad status/);
  }
});
