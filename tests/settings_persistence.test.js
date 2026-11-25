const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Settings, DEFAULTS } = require('../plugin/core/settings');
const { libraryDataDir } = require('../plugin/core/appdirs');
const { tempDir } = require('./helpers');

test('developer reset returns to defaults with only the selected data carried forward', t => {
    const file = path.join(tempDir(), 'settings.json');
    const settings = new Settings(file);
    const credentials = { pixabayKey: 'fixture-stock', freesoundClientId: 'fixture-client',
        freesoundToken: { access_token: 'fixture-login' }, aiKeys: { openai: 'fixture-ai' } };
    const folders = { localFolders: ['fixture-folder'], saveDirs: { music: 'fixture-downloads' } };
    const libraryDir = path.join(path.dirname(file), 'media');
    settings.update({ ...credentials, ...folders, libraryDir, aiProvider: 'openai', devMode: true, hoverKey: 'q', shortcuts: { palette: 'Ctrl+J' } });
    const index = path.join(libraryDataDir(settings), 'library.json');
    const media = path.join(libraryDir, 'original.mp4');
    for (const fixture of [index, media]) {
        fs.mkdirSync(path.dirname(fixture), { recursive: true });
        fs.writeFileSync(fixture, 'fixture');
    }
    new Settings(file).update({ pixabayKey: 'fixture-newer' });

    settings.resetToDefaults({ keepKeys: true, keepLibrary: true });
    const kept = { ...DEFAULTS, ...credentials, ...folders, libraryDir, pixabayKey: 'fixture-newer' };
    assert.deepEqual(new Settings(file).all(), kept);
    assert.ok(fs.existsSync(index));

    const originalRename = fs.renameSync;
    const rename = t.mock.method(fs, 'renameSync', (from, to) => {
        if (to === file) throw Error('Fixture disk failure');
        originalRename(from, to);
    });
    assert.throws(() => settings.resetToDefaults({ keepKeys: false, keepLibrary: false }), /disk failure/);
    assert.ok(fs.existsSync(index), 'a failed settings write restores the library index');
    assert.deepEqual(new Settings(file).all(), kept);
    rename.mock.restore();

    settings.resetToDefaults({ keepKeys: false, keepLibrary: false });
    assert.deepEqual(new Settings(file).all(), DEFAULTS);
    assert.equal(fs.existsSync(index), false);
    assert.ok(fs.readdirSync(path.dirname(index)).some(name => name.startsWith('library.json.reset-')));
    assert.equal(fs.readFileSync(media, 'utf8'), 'fixture');
});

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
