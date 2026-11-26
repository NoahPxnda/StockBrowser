const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir, tempSettings } = require('./helpers');
const auth = require('../plugin/core/freesoundAuth');

test('parallel Freesound downloads with an expired token refresh once', async () => {
    let requests = 0;
    const store = { freesoundToken: { access_token: 'old', refresh_token: 'r', expires_at: 0 }, freesoundClientId: 'c', freesoundKey: 'k' };
    const settings = { get: k => store[k], update: patch => Object.assign(store, patch) };
    const fetchFn = async () => { requests++; await new Promise(r => setTimeout(r, 10)); return { ok: true, json: async () => ({ access_token: 'new', refresh_token: 'r2', expires_in: 3600 }) }; };
    const got = await Promise.all([auth.validToken(fetchFn, settings), auth.validToken(fetchFn, settings)]);
    assert.deepEqual(got, ['new', 'new']);
    assert.equal(requests, 1);
});
