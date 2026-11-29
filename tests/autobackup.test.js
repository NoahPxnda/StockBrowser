const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tempDir } = require('./helpers');

test('automatic backup leaves uncommitted work and the index untouched', () => {
  const root = tempDir('stockbrowser-backup-');
  try {
    fs.mkdirSync(path.join(root, 'tools'));
    fs.mkdirSync(path.join(root, '.git'));
    fs.mkdirSync(path.join(root, 'bin'));
    fs.copyFileSync(path.join(__dirname, '../tools/autobackup.sh'), path.join(root, 'tools/autobackup.sh'));
    fs.writeFileSync(path.join(root, 'bin/git'), `#!/usr/bin/env bash
printf '%s\\n' "$*" >> commands.txt
case "$*" in
  'rev-parse --is-inside-work-tree') exit 0 ;;
  'rev-parse --git-dir') echo .git ;;
  'rev-parse --git-path '*) echo .git/nonexistent ;;
  'remote get-url origin') exit 1 ;;
  'diff --cached --quiet') exit 1 ;;
esac
`, { mode: 0o755 });
    const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
    const result = spawnSync(bash, ['-c', 'PATH="$PWD/bin:$PATH" bash tools/autobackup.sh'], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const commands = fs.readFileSync(path.join(root, 'commands.txt'), 'utf8');
    assert.doesNotMatch(commands, /^(add|commit|reset)\b/m);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('automatic backup commits and pushes the paperwork repo', () => {
  const root = tempDir('stockbrowser-paperwork-');
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
  const git = (cwd, ...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', ...args], { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  try {
    const paper = path.join(root, 'paperwork');
    const remote = path.join(root, 'remote.git');
    for (const dir of ['tools', 'paperwork']) fs.mkdirSync(path.join(root, dir));
    fs.copyFileSync(path.join(__dirname, '../tools/autobackup.sh'), path.join(root, 'tools/autobackup.sh'));
    git(root, 'init', '-q');
    git(root, 'init', '-q', '--bare', remote);
    git(paper, 'init', '-q');
    git(paper, 'remote', 'add', 'origin', remote);
    fs.writeFileSync(path.join(paper, 'ROADMAP.md'), 'plan');
    const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.test' };
    const result = spawnSync(bash, ['tools/autobackup.sh'], { cwd: root, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(git(remote, 'log', '--all', '--name-only', '--format=').trim(), 'ROADMAP.md');
    assert.equal(git(paper, 'status', '--porcelain'), '');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
