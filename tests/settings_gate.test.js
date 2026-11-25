const test = require('node:test');
const assert = require('node:assert/strict');
const { affectsOrganization } = require('../plugin/core/settingsgate');

test('remembering the last tab does not trigger setup or discovery refreshes', () => {
    assert.equal(affectsOrganization({ lastSite: 'pexels' }), false);
    assert.equal(affectsOrganization({ volume: 0.5, uiScale: 1 }), false);
});

test('folder, AI and library settings do', () => {
    for (const k of ['localFolders', 'aiTagging', 'libraryDir', 'scanExclude', 'folderTypes', 'organizationMode']) assert.equal(affectsOrganization({ lastSite: 'x', [k]: 1 }), true, k);
});

test('conversions: the parsed file is reused until written, missing() is cached per project', () => {
    const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
    const { Conversions } = require('../plugin/core/conversions');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conv-'));
    const c = new Conversions(() => dir);
    const gone = path.join(dir, 'gone.mov');
    c.record(gone, { source: 'x', profile: 'p' }, { id: 'P1', name: 'one' });
    assert.equal(c.missingCached('P1').length, 1);
    fs.writeFileSync(gone, 'x');
    assert.equal(c.missingCached('P1').length, 1, 'cached until the project or record changes');
    assert.equal(c.missing('P1').length, 0, 'a plain call checks the files');
    fs.rmSync(dir, { recursive: true, force: true });
});

test('clipprep: clips.json is parsed once per file change and dead entries are dropped', () => {
    const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
    const { ClipPrep: Cls } = require('../plugin/core/clipprep');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-'));
    const p = new Cls(() => dir, async () => 'ffmpeg', async () => {});
    fs.writeFileSync(path.join(dir, 'clips.json'), JSON.stringify({ version: 1, files: { a: path.join(dir, 'missing.mp4') } }));
    assert.deepEqual(p.clips().files, {});
    assert.equal(p.clips(), p.clips());
    fs.rmSync(dir, { recursive: true, force: true });
});
