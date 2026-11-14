const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir } = require('./helpers');
const { OrganizationJobs, digest } = require('../plugin/core/organizationjobs');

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
