const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir, tempSettings } = require('./helpers');
const { ModelFiles } = require('../plugin/core/aimodels');
const { MODELS } = require('../plugin/core/aiengine');
const { Tagger } = require('../plugin/core/tagger');
const { Tags } = require('../plugin/core/tags');
const auth = require('../plugin/core/freesoundAuth');

test('a model download that stops sending bytes is abandoned and can be retried', async () => {
    const files = new ModelFiles(tempDir(), (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))), 20);
    const url = `https://huggingface.co/${Object.values(MODELS)[0]}/resolve/main/model.onnx`;
    await assert.rejects(files.get(url), /stalled/);
    assert.equal(files.running.size, 0);
});

test('parallel Freesound downloads with an expired token refresh once', async () => {
    let requests = 0;
    const store = { freesoundToken: { access_token: 'old', refresh_token: 'r', expires_at: 0 }, freesoundClientId: 'c', freesoundKey: 'k' };
    const settings = { get: k => store[k], update: patch => Object.assign(store, patch) };
    const fetchFn = async () => { requests++; await new Promise(r => setTimeout(r, 10)); return { ok: true, json: async () => ({ access_token: 'new', refresh_token: 'r2', expires_in: 3600 }) }; };
    const got = await Promise.all([auth.validToken(fetchFn, settings), auth.validToken(fetchFn, settings)]);
    assert.deepEqual(got, ['new', 'new']);
    assert.equal(requests, 1);
});

test('a provider batch that leaves because setup changed is released at once', async () => {
    const dir = tempDir(), picture = path.join(dir, 'p.jpg'); fs.writeFileSync(picture, 'jpeg');
    const settings = tempSettings({ aiTagging: false }), tags = new Tags(settings);
    const entry = { key: 'one', asset: { key: 'one', kind: 'image', title: 'City' }, file: picture, sig: '1' };
    const tagger = new Tagger({ settings, tags, library: { readIndex: () => ({ items: {} }) }, folderSource: { allFiles: async () => [] }, localMedia: { thumb: async () => picture } });
    tagger.candidates = async () => [entry];
    tagger.permitted = () => true;
    tagger.makeClient = () => ({ conn: { id: 'fake' }, tagImages: async () => ({}) });
    tagger.picture = async () => { tagger.setupScope = { changed() {} }; return 'jpeg'; }; // setup changes while the picture is read
    const r = await tagger.stepProvider(entry);
    assert.equal(r.waiting, 'setup');
    assert.equal(tagger.inFlight.size, 0);
    assert.equal(tagger.leases.size, 0);
});
