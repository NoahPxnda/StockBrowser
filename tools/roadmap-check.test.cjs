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

function syncFixture(t, status) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-sync-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const source = path.join(home, '.claude/templates/project-setup');
  const project = path.join(home, 'project');
  fs.mkdirSync(path.join(source, 'tools'), { recursive: true });
  fs.mkdirSync(path.join(project, 'tools'), { recursive: true });
  fs.mkdirSync(path.join(project, 'chunks'));
  for (const file of ['roadmap-check.cjs', 'roadmap-check.test.cjs', 'sync-workflow.cjs']) {
    fs.copyFileSync(path.join(__dirname, file), path.join(source, 'tools', file));
  }
  fs.writeFileSync(path.join(source, 'WORKFLOW.md'), 'workflow v3');
  fs.copyFileSync(path.join(__dirname, 'sync-workflow.cjs'), path.join(project, 'tools/sync-workflow.cjs'));
  const roadmap = `Status: legacy\n| 1 | [Task](chunks/1.md) | ${status} | none | Deep | Standard | Keep summary. |\n`;
  const chunk = `# Chunk 1: Task\n- **Status:** ${status}\n\n## Plan\nKeep this exact plan.\n\n## Question\nKeep this question.\n`;
  fs.writeFileSync(path.join(project, 'ROADMAP.md'), roadmap);
  fs.writeFileSync(path.join(project, 'chunks/1.md'), chunk);
  const run = () => spawnSync(process.execPath, [path.join(project, 'tools/sync-workflow.cjs')], {
    encoding: 'utf8', env: { ...process.env, USERPROFILE: home, HOME: home },
  });
  return { project, roadmap, chunk, run };
}

test('sync migrates statuses, preserves content and backups, and is repeatable', t => {
  for (const [before, after] of [['stub', 'unplanned'], ['planned', 'ready'], ['blocked', 'unplanned']]) {
    const fixture = syncFixture(t, before);
    const result = fixture.run();
    assert.equal(result.status, 0, result.stderr);
    const file = path.join(fixture.project, 'chunks/1.md');
    assert.equal(fs.readFileSync(file, 'utf8'), fixture.chunk.replace(`**Status:** ${before}`, `**Status:** ${after}`));
    assert.equal(fs.readFileSync(file + '.workflow-v2.bak', 'utf8'), fixture.chunk);
    assert.equal(fs.readFileSync(path.join(fixture.project, 'ROADMAP.md.workflow-v2.bak'), 'utf8'), fixture.roadmap);
    assert.equal(fixture.run().status, 0);
  }
});

test('sync refuses active legacy work before modifying any file', t => {
  const fixture = syncFixture(t, 'building');
  const result = fixture.run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /finish active legacy building work/);
  assert.equal(fs.readFileSync(path.join(fixture.project, 'ROADMAP.md'), 'utf8'), fixture.roadmap);
  assert.equal(fs.existsSync(path.join(fixture.project, 'WORKFLOW.md')), false);
});
