const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('automatic backup leaves uncommitted work and the index untouched', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stockbrowser-backup-'));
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
