const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const fsound = require('../plugin/core/sources/freesound');
const { tempSettings, tempDir } = require('./helpers');

test('freesoundFromName reads ID and uploader, nothing looser', () => {
    assert.deepStrictEqual(fsound.freesoundFromName('316920__rudmer-rotteveel__whistle.wav'), { id: '316920', user: 'rudmer-rotteveel' });
    assert.deepStrictEqual(fsound.freesoundFromName('12__a_b__x y.flac'), { id: '12', user: 'a_b' });
    for (const n of ['Explosion05.wav', '123.wav', '123_user_name.wav', 'abc__user__x.wav']) assert.strictEqual(fsound.freesoundFromName(n), null, n);
});

function fixture() {
    const dir = tempDir();
    const a = path.join(dir, '316920__rudmer-rotteveel__whistle.wav');
    const b = path.join(dir, '316920__someone-else__whistle.wav');
    fs.writeFileSync(a, 'x'); fs.writeFileSync(b, 'x');
    return { settings: tempSettings({ localFolders: [dir] }), a, b };
}

test('existingFilesNow maps the ID to every file with its uploader', async () => {
    const { settings, a, b } = fixture();
    const map = await fsound.existingFilesNow(settings);
    assert.deepStrictEqual(map.get('316920').map(f => [f.path, f.user]).sort(), [[a, 'rudmer-rotteveel'], [b, 'someone-else']].sort());
});

test('earlierFile owns only when the uploader matches', async () => {
    const { settings, a } = fixture();
    const map = await fsound.existingFilesNow(settings);
    assert.strictEqual(fsound.earlierFile(map, '316920', 'Rudmer Rotteveel'), a);
    assert.strictEqual(fsound.earlierFile(map, '316920', 'rudmer-rotteveel'), a);
    assert.strictEqual(fsound.earlierFile(map, '316920', 'nobody'), null);
    assert.strictEqual(fsound.earlierFile(map, '1', 'nobody'), null);
    assert.strictEqual(fsound.unmatchedCount(map, new Map([['316920', 'nobody']])), 2);
});

test('Chunk 128: lookalike hosts are not Freesound', () => {
    const { errorFromUrl } = require('../plugin/core/freesoundAuth');
    assert.strictEqual(errorFromUrl('https://freesound.org.evil.example/?error=x'), null);
    assert.ok(errorFromUrl('https://freesound.org/?error=x'));
});
