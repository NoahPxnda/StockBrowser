const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir } = require('./helpers');
const { OrganizationJobs, digest } = require('../plugin/core/organizationjobs');

test('unfinished organizer work can be discarded to unblock Library Setup without undoing saved changes', () => {
    const dir = tempDir(), file = path.join(dir, 'organization-jobs.json');
    const jobs = new OrganizationJobs(file);
    Object.assign(jobs.doc, { runId: 'prior', state: 'paused', reason: 'paused', undoRevision: 5, undoKeys: ['local:saved'] });
    jobs.doc.work.push({ key: 'local:unfinished', fingerprint: digest('unfinished'), outcome: 'pending', reason: null });
    jobs.save();
    const { createOrganizeRun } = require('../plugin/core/organizerun');
    const run = createOrganizeRun({ settings: { get: () => null }, organization: { store: { file: path.join(dir, 'organization.json') } } });
    assert.equal(run.status().canDiscardPending, true);
    assert.throws(() => run.setupClaim('new-setup'), /unfinished organizer run/);
    run.discardPending();
    assert.equal(run.status().canDiscardPending, false);
    assert.doesNotThrow(() => run.setupClaim('new-setup'));
    const saved = new OrganizationJobs(file).doc;
    assert.deepEqual(saved.work, []);
    assert.equal(saved.undoRevision, 5);
    assert.deepEqual(saved.undoKeys, ['local:saved']);
});

test('jobs missing file initializes, persists and validates work without paths', () => {
    const file = path.join(tempDir(), 'organization-jobs.json');
    const jobs = new OrganizationJobs(file);
    jobs.doc.work.push({ key: 'local:one', fingerprint: digest('one'), outcome: 'pending', reason: null });
    jobs.save();
    assert.equal(new OrganizationJobs(file).snapshot().pending, 1);
    assert.equal(fs.readFileSync(file, 'utf8').includes('path'), false);
});

test('corrupt, future and malformed jobs block without overwriting evidence', () => {
    for (const raw of ['bad', '{"version":2}', JSON.stringify({ ...new OrganizationJobs(path.join(tempDir(), 'absent')).doc, work: [{ key: 'x', fingerprint: 'bad', outcome: 'pending' }] })]) {
        const file = path.join(tempDir(), 'organization-jobs.json'); fs.writeFileSync(file, raw);
        const jobs = new OrganizationJobs(file);
        assert.equal(jobs.snapshot().state, 'blocked');
        assert.throws(() => jobs.save());
        assert.equal(fs.readFileSync(file, 'utf8'), raw);
    }
});

test('failed atomic journal replacement preserves previous persisted work', () => {
    const file = path.join(tempDir(), 'organization-jobs.json');
    const jobs = new OrganizationJobs(file); jobs.save();
    const raw = fs.readFileSync(file, 'utf8');
    jobs.file = path.dirname(file);
    assert.throws(() => jobs.save());
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
});

const reqId = n => digest(`req${n}`);

test('request records survive a reload from the append-only log', () => {
    const file = path.join(tempDir(), 'organization-jobs.json');
    const log = `${file.replace(/\.json$/, '')}.requests.jsonl`;
    const jobs = new OrganizationJobs(file);
    jobs.doc.runId = 'run1'; jobs.save();
    const r = { id: reqId(1), state: 'sent', settled: false };
    jobs.doc.requests.push(r); jobs.saveRequest(r);
    Object.assign(r, { state: 'answered', answer: 'ok', usage: { input: 1, output: 2 }, facts: { finish: 'complete' } }); jobs.saveRequest(r);
    r.settled = true; jobs.saveRequest(r);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).requests, []);
    assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 3);
    assert.deepEqual(new OrganizationJobs(file).doc.requests, [r]);
});

test('request log ignores a torn last line, other runs, and blocks on a corrupt middle line', () => {
    const file = path.join(tempDir(), 'organization-jobs.json');
    const log = `${file.replace(/\.json$/, '')}.requests.jsonl`;
    const jobs = new OrganizationJobs(file);
    jobs.doc.runId = 'run1'; jobs.save();
    const r = { id: reqId(1), state: 'sent', settled: false };
    jobs.doc.requests.push(r); jobs.saveRequest(r);
    fs.appendFileSync(log, `${JSON.stringify({ runId: 'other', ...r, id: reqId(2) })}\n{"runId":"run1","id":"`);
    assert.deepEqual(new OrganizationJobs(file).doc.requests, [r]);
    const raw = fs.readFileSync(log, 'utf8');
    fs.appendFileSync(log, `\n${JSON.stringify({ runId: 'run1', ...r, id: reqId(3) })}\n`);
    const bad = fs.readFileSync(log, 'utf8'), main = fs.readFileSync(file, 'utf8');
    const blocked = new OrganizationJobs(file);
    assert.equal(blocked.doc.reason, 'store');
    assert.throws(() => blocked.saveRequest(r));
    assert.equal(fs.readFileSync(log, 'utf8'), bad); assert.equal(fs.readFileSync(file, 'utf8'), main); assert.ok(raw);
});

test('resetting requests rewrites the log; old in-journal requests migrate', () => {
    const file = path.join(tempDir(), 'organization-jobs.json');
    const log = `${file.replace(/\.json$/, '')}.requests.jsonl`;
    const r = { id: reqId(1), state: 'sent', settled: false };
    fs.writeFileSync(file, JSON.stringify({ ...new OrganizationJobs(path.join(tempDir(), 'none')).doc, runId: 'run1', requests: [r] }));
    const jobs = new OrganizationJobs(file);
    assert.deepEqual(jobs.doc.requests, [r]);
    jobs.save();
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).requests, []);
    assert.deepEqual(new OrganizationJobs(file).doc.requests, [r]);
    jobs.doc.requests = []; jobs.save();
    assert.equal(fs.readFileSync(log, 'utf8'), '');
    assert.deepEqual(new OrganizationJobs(file).doc.requests, []);
});
