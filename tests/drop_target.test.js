// What the pointer label says over each drop target (chunk 252). Only the dragged items' MIME types are
// known during a drag; a folder has none.
const test = require('node:test');
const assert = require('node:assert/strict');
const { judge, dockDivisions } = require('../plugin/core/droptarget');

const ok = text => ({ ok: true, text });
const no = text => ({ ok: false, text });

test('valid targets state the outcome', () => {
    assert.deepEqual(judge({ type: 'grid' }, ['video/mp4']), ok('Add 1 item'));
    assert.deepEqual(judge({ type: 'tab', division: 'sfx' }, ['', 'audio/wav']), ok('Add 2 items, audio as Sound'));
    assert.deepEqual(judge({ type: 'tab', division: 'texture' }, ['image/png']), ok('Add 1 item to Texture'));
    assert.deepEqual(judge({ type: 'franchise', label: 'JoJo' }, ['']), ok('Add to JoJo'));
    assert.deepEqual(judge({ type: 'franchise', label: 'JoJo' }, [''], { shut: true }), ok('Add to JoJo · hold to open'));
    assert.deepEqual(judge({ type: 'section', label: 'JoJo', section: 'Clips', division: 'video' }, ['video/mp4']), ok('Add to JoJo · Clips'));
    assert.deepEqual(judge({ type: 'group', label: 'Discovery', division: 'music' }, ['audio/mpeg', 'image/png']), ok('Add to Discovery'));
    assert.deepEqual(judge({ type: 'newFranchise' }, ['']), ok('Add as a new franchise'));
});

test('targets that cannot take any dragged item refuse', () => {
    assert.deepEqual(judge({ type: 'grid' }, ['application/pdf']), no('No video, audio or image files here'));
    assert.deepEqual(judge({ type: 'section', label: 'JoJo', section: 'Clips', division: 'video' }, ['audio/wav']), no('Clips takes video'));
    assert.deepEqual(judge({ type: 'section', label: 'JoJo', section: 'Games', division: 'music' }, ['video/mp4']), no('Games takes music'));
    assert.deepEqual(judge({ type: 'group', label: 'Discovery', division: 'music' }, ['video/mp4']), no('Nothing here fits Discovery'));
    assert.deepEqual(judge({ type: 'tab', division: 'texture' }, ['audio/wav']), no('Texture takes images'));
});

test('a folder may hold anything, so it is accepted', () => {
    assert.equal(judge({ type: 'group', label: 'Discovery', division: 'music' }, ['', 'video/mp4']).ok, true);
});

test('the dock offers only franchises the dragged files can join', () => {
    assert.deepEqual(dockDivisions(['audio/flac', 'audio/mpeg'], 'video'), ['music']);
    assert.deepEqual(dockDivisions(['video/mp4'], 'music'), ['video']);
    assert.deepEqual(dockDivisions(['image/png'], 'all'), []);
    assert.deepEqual(dockDivisions(['audio/flac', 'video/mp4'], 'music'), ['video', 'music']);
    // A folder has no type, so the open tab decides.
    assert.deepEqual(dockDivisions([''], 'music'), ['music']);
    assert.deepEqual(dockDivisions([''], 'video'), ['video']);
    assert.deepEqual(dockDivisions([''], 'all'), ['video', 'music']);
});
