const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DevLog } = require('../plugin/core/devlog');
const { proposalInput } = require('../plugin/core/organizationproposals');
const { proposeOrganization } = require('../plugin/core/organize');

function musicInput(n) {
    const assets = [], placements = [], inventory = new Map();
    for (let i = 0; i < n; i++) {
        const key = `a${i}`;
        assets.push({ key, source: 'local', kind: 'audio', path: `C:/Music/a${i}.mp3`, division: 'music' });
        placements.push({ assetKey: key, groupId: { value: null, origin: 'source' } });
        inventory.set(key, { title: `t${i}`, album: 'Album', artist: 'Artist' });
    }
    return proposalInput({ revision: 0, state: { groups: [], sections: [], assets, placements, exclusions: [], pending: [] } }, inventory, 'music');
}

// Batch 1 is unreadable text, later batches answer with a simple album group.
function client() {
    let calls = 0;
    return {
        conn: { id: 'anthropic' },
        ask: async text => {
            if (!text.startsWith('Suggest organization changes')) return '{"relations":[]}';
            if (calls++ === 0) return 'sorry, no json here';
            const files = JSON.parse(text.slice(text.indexOf('{"files":'))).files;
            return JSON.stringify({ proposals: [{ name: 'Album', why: 'x', evidence: files.map(f => f.id),
                create: [{ token: 'new0', kind: 'group', division: 'music', role: 'set', label: 'Album' }],
                changes: files.map(f => ({ kind: 'placement', id: f.id, field: 'groupId', before: f.groupId, after: 'new0' })) }] });
        },
    };
}

function run(checks) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orglog-'));
    const log = new DevLog(dir);
    log.checks = checks;
    const trace = (event, f) => { if (log.checks) log.info('organize', event, { event, ...f }); };
    return proposeOrganization(client(), musicInput(161), { trace }).then(() => { log.flush(); return log; });
}

test('with dev mode on, an Organize run leaves organize.* rows with batch, ms and reason codes', async () => {
    const log = await run(true);
    const rows = log.readRecent({ area: 'organize' });
    const events = rows.map(r => r.event);
    assert.ok(events.includes('organize.batch') && events.includes('organize.reply') && events.includes('organize.pass2'), events.join());
    const batch = rows.find(r => r.event === 'organize.batch');
    assert.ok(batch.batch >= 1 && Number.isFinite(batch.ms) && batch.estIn > 0);
    assert.ok(rows.some(r => r.event === 'organize.reply' && r.why === 'unreadable'));
    assert.ok(rows.some(r => r.event === 'organize.reply' && r.why === 'parsed'));
});

test('with dev mode off nothing is written; readRecent skips bad lines and caps rows', async () => {
    const log = await run(false);
    assert.deepEqual(log.readRecent({ area: 'organize' }), []);
    fs.appendFileSync(log.file, 'not json\n' + JSON.stringify({ area: 'organize', event: 'organize.x' }) + '\n');
    assert.equal(log.readRecent({ area: 'organize', limit: 1 }).length, 1);
});

test('response diagnostics allow only counts and normalized finish categories', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'org-private-'));
    const log = new DevLog(dir);
    log.info('organize', 'PRIVATE PROMPT', { event: 'organize.reply', finish: 'length', textBytes: 500, failedBatches: 2,
        completedBatches: 1, remainingFiles: 80, reason: 'output-limit', prompt: 'PRIVATE PROMPT', response: 'PRIVATE RESPONSE',
        filename: 'PRIVATE.mp3', path: 'C:/PRIVATE', apiKey: 'sk-PRIVATE', rawReason: 'PRIVATE' });
    log.info('organize', 'PRIVATE', { event: 'organize.reply', finish: 'PRIVATE' });
    const rows = log.readRecent({ area: 'organize' });
    assert.equal(rows[0].finish, 'length');
    assert.equal(rows[0].textBytes, 500);
    assert.equal(rows[0].failedBatches, 2);
    assert.equal(rows[1].finish, undefined);
    assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
    log.close();
});
