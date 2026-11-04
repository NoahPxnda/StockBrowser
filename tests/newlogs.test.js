const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { DevLog } = require('../plugin/core/devlog');

test('newlogs shows only unread lines; seq continues after restart; checks only when on', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'newlogs-'));
    const run = (...a) => execFileSync('node', [path.join(__dirname, '..', 'tools', 'newlogs.js'), '--dir', dir, ...a], { encoding: 'utf8' });
    const log = new DevLog(dir);
    log.check('tags', { n: 2, by: 'local' });            // off: not written
    log.error('ai', 'boom 12');
    log.checks = true;
    log.check('tags', { n: 3, by: 'local' });
    log.check('tokens', { pictures: 10, estIn: 1000, actIn: 1500, estOut: 170, actOut: 100 });
    let out = run('--commit');
    assert.match(out, /1 error/);
    assert.match(out, /ERROR x1: boom #/);
    assert.match(out, /avg 3\.0 tags/);
    assert.match(out, /150% of estimate/);
    assert.match(run(), /No new log lines/);
    const again = new DevLog(dir);                       // restart: numbering continues
    again.error('ai', 'second');
    out = run();
    assert.match(out, /1 error/);
    assert.ok(!/boom/.test(out));
});
