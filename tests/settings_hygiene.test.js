const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { Settings, DEFAULTS } = require('../plugin/core/settings');
const { tempDir } = require('./helpers');

// Feature audit 2026-11-09: settings.json grew to 1.2 MB, mostly keys this version no longer
// reads (aiOrganizeAsked was 1,888 dead paths). Old keys must be dropped on load, not carried
// forward into every later write.
test('stale keys from older versions are dropped instead of being rewritten', () => {
    const dir = tempDir();
    const file = path.join(dir, 'settings.json');
    fs.writeFileSync(file, JSON.stringify({
        libraryDir: path.join(dir, 'lib'),
        videoQuality: '4k',
        aiOrganizeAsked: ['c:/media/one.mp4', 'c:/media/two.mp4'],
        somethingRemovedLongAgo: [1, 2, 3],
    }));
    const settings = new Settings(file);
    assert.deepStrictEqual(settings.get('aiOrganizeAsked'), undefined);
    assert.deepStrictEqual(settings.get('somethingRemovedLongAgo'), undefined);
    assert.strictEqual(settings.get('videoQuality'), '4k', 'known saved values still load');

    settings.update({ imageQuality: 'original' });
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(!('aiOrganizeAsked' in saved), 'a stale key is not written back');
    assert.ok(!('somethingRemovedLongAgo' in saved));
    assert.strictEqual(saved.imageQuality, 'original');
    assert.strictEqual(saved.videoQuality, '4k');
    assert.ok('libraryDir' in saved);
});

test('every default key is still present after a load/save round trip', () => {
    const dir = tempDir();
    const file = path.join(dir, 'settings.json');
    fs.writeFileSync(file, JSON.stringify({ groupOverrides: { clips: { 'c:/a.mp4': 'show' } } }));
    const settings = new Settings(file);
    settings.update({});
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepStrictEqual(Object.keys(saved).sort(), Object.keys(DEFAULTS).sort());
    assert.deepStrictEqual(saved.groupOverrides, { clips: { 'c:/a.mp4': 'show' } }, 'legacy overrides are kept');
});

test('saved and recent searches from a damaged file are cleaned', () => {
    const file = path.join(tempDir(), 'settings.json');
    fs.writeFileSync(file, JSON.stringify({ savedSearches: 'nope', recentSearches: ['rain', 5, 'Rain'] }));
    const settings = new Settings(file);
    assert.deepStrictEqual([settings.get('savedSearches'), settings.get('recentSearches')], [[], ['rain']]);
    settings.update({ savedSearches: [{ id: 'a', q: 'x', site: 'all', kind: 'video' }, null] });
    assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).savedSearches.length, 1);
});
