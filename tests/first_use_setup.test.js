const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Settings } = require('../plugin/core/settings');

function settingsFile(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-setup-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return path.join(dir, 'settings.json');
}

test('fresh library setup starts pending and saved states survive restart', t => {
    const file = settingsFile(t);
    const settings = new Settings(file);
    assert.equal(settings.get('librarySetup'), 'pending');
    for (const state of ['pending', 'offered', 'skipped', 'completed', 'legacy']) {
        settings.update({ librarySetup: state });
        assert.equal(new Settings(file).get('librarySetup'), state);
    }
});

test('existing settings without valid setup state are grandfathered', t => {
    const file = settingsFile(t);
    for (const saved of [{}, { localFolders: ['/existing'] }, { librarySetup: 'invalid' }, { librarySetup: null }]) {
        fs.writeFileSync(file, JSON.stringify(saved));
        const settings = new Settings(file);
        assert.equal(settings.get('librarySetup'), 'legacy');
        assert.deepEqual(settings.get('localFolders'), saved.localFolders || []);
        settings.update({ hideHelp: true });
        assert.equal(new Settings(file).get('librarySetup'), 'legacy');
    }
});

test('malformed existing settings keep their backup and suppress setup', t => {
    const file = settingsFile(t);
    fs.writeFileSync(file, '{broken');
    assert.equal(new Settings(file).get('librarySetup'), 'legacy');
    assert.equal(fs.readFileSync(path.join(path.dirname(file), fs.readdirSync(path.dirname(file)).find(n => n.startsWith('settings.json.bad-'))), 'utf8'), '{broken');
});
