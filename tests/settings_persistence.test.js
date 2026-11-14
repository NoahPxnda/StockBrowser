const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Settings } = require('../plugin/core/settings');
const { tempDir } = require('./helpers');

test('a failed atomic save keeps both live and persisted credentials unchanged until retry', t => {
    const file = path.join(tempDir(), 'settings.json');
    const settings = new Settings(file);
    settings.update({ pixabayKey: 'dummy-before', aiKeys: { openai: 'dummy-cloud', future: 'dummy-future' } });
    const before = JSON.stringify(settings.all());
    const rename = t.mock.method(fs, 'renameSync', () => { throw Error('Fixture disk failure'); });
    assert.throws(() => settings.update({ pixabayKey: 'dummy-after' }), /disk failure/);
    assert.equal(JSON.stringify(settings.all()) === before, true, 'failed save must not affect requests in the running process');
    assert.equal(JSON.stringify(new Settings(file).all()) === before, true, 'disk remains unchanged');
    rename.mock.restore();
    settings.update({ pixabayKey: 'dummy-after' });
    assert.equal(settings.get('pixabayKey') === 'dummy-after', true);
    assert.equal(JSON.stringify(settings.get('aiKeys')), JSON.stringify({ openai: 'dummy-cloud', future: 'dummy-future' }));
});
