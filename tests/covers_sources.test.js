const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { tempDir, fakeFetch } = require('./helpers');
const { onlineCover, groupCover, savedGroupCover, gameTitle, bestMatch, packIcon } = require('../plugin/core/covers');

const mb = (album, artist = '') => 'https://musicbrainz.org/ws/2/release/?fmt=json&limit=5&query=' +
    encodeURIComponent(`release:"${album}"${artist ? ` AND artist:"${artist}"` : ''}`);
const itunes = t => `https://itunes.apple.com/search?media=music&entity=album&limit=8&term=${encodeURIComponent(t)}`;
const deezer = t => `https://api.deezer.com/search/album?limit=8&q=${encodeURIComponent(t)}`;

test('gameTitle strips soundtrack words; bestMatch prefers the closer title', () => {
    assert.equal(gameTitle('Persona 5 Original Soundtrack (Disc 1)'), 'Persona 5');
    const pick = bestMatch([{ title: 'Persona 5 Royal', artist: 'X' }, { title: 'Persona 5', artist: 'Lyn' }], { album: 'Persona 5 OST', artist: 'Lyn' });
    assert.equal(pick.title, 'Persona 5');
    assert.equal(bestMatch([{ title: 'Totally Different' }], { album: 'Persona 5' }), null);
});

test('game soundtrack: MusicBrainz knows nothing, a later source with the game title alone gives the cover', async () => {
    const cacheDir = tempDir();
    const fetchFn = fakeFetch({
        [mb('Persona 5 Original Soundtrack')]: { releases: [] },
        [mb('Persona 5')]: { releases: [] },
        [itunes('Persona 5 Original Soundtrack')]: { results: [{ collectionName: 'Unrelated Jazz', artistName: 'Z', artworkUrl100: 'https://x/bad100x100bb.jpg' }] },
        [deezer('Persona 5 Original Soundtrack')]: { data: [] },
        [itunes('Persona 5')]: { results: [{ collectionName: 'Persona 5 (Original Soundtrack)', artistName: 'Shoji Meguro', artworkUrl100: 'https://x/good/100x100bb.jpg' }] },
        [deezer('Persona 5')]: { data: [] },
        'https://x/good/600x600bb.jpg': Buffer.from('cover'),
        'https://x/bad600x600bb.jpg': Buffer.from('WRONG'),
    });
    const p = await onlineCover({ album: 'Persona 5 Original Soundtrack', artist: '' }, { fetchFn, cacheDir });
    assert.equal(fs.readFileSync(p, 'utf8'), 'cover');
    assert.ok(!fetchFn.calls.some(c => c.url.includes('bad')), 'the unrelated hit is never downloaded');
});

test('sound pack: a category icon from its words, no download', async () => {
    const cacheDir = tempDir();
    const p = await groupCover({ type: 'pack', title: 'Footsteps Gravel', files: [] }, { cacheDir });
    assert.match(fs.readFileSync(p, 'utf8'), /<svg/);
    assert.match(p, /footsteps/);
    assert.match(packIcon({ title: 'Misc stuff' }, cacheDir), /sound/);
});

test('game covers: Steam and TheAudioDB results carry their source in the label', async () => {
    const { gameCovers } = require('../plugin/core/covers');
    const fetchFn = fakeFetch({
        'https://store.steampowered.com/api/storesearch/?cc=us&l=en&term=Persona%205': { items: [{ id: 1687950, name: 'Persona 5 Royal' }] },
        'https://www.theaudiodb.com/api/v1/json/2/searchalbum.php?s=Lyn&a=Persona%205%20Original%20Soundtrack': { album: [{ strAlbum: 'Persona 5 OST', strArtist: 'Lyn', strAlbumThumb: 'https://r2.theaudiodb.com/x.jpg' }] },
    });
    const r = await gameCovers({ album: 'Persona 5 Original Soundtrack', artist: 'Lyn' }, fetchFn);
    assert.equal(r.length, 2);
    assert.match(r[0].label, /Steam$/);
    assert.match(r[0].url, /1687950\/library_600x900\.jpg$/);
    assert.match(r[1].label, /TheAudioDB$/);
});

test('a saved cover is found without making one; an unread file leaves the choice to groupCover', async () => {
    const cacheDir = tempDir(), media = { a: null, b: cacheDir }; // a: known to have no picture, b: has one, others: not read yet
    const localMedia = { saved: f => media[f], cachedTags: () => ({ album: 'X' }) };
    const album = first => ({ type: 'album', virtual: true, first });
    const find = g => savedGroupCover(g, { localMedia, cacheDir, online: true, fetchFn: () => assert.fail('no lookup') });
    assert.equal(await find(album('b')), cacheDir);
    assert.equal(await find(album('a')), null);
    assert.equal(await find({ type: 'franchise', virtual: true, first: 'a', albums: [album('a'), album('b')] }), cacheDir);
    assert.equal(await find({ type: 'franchise', virtual: true, first: 'a', albums: [album('unread'), album('b')] }), null);
    assert.equal(await find({ type: 'series', virtual: true, first: 'b' }), cacheDir);
});

test('a cover lookup that got no answer is not saved as "no cover"', async () => {
    const cacheDir = tempDir();
    const routes = { [mb('Nowhere')]: { releases: [] }, [itunes('Nowhere')]: () => { throw new Error('offline'); }, [deezer('Nowhere')]: { data: [] } };
    assert.equal(await onlineCover({ album: 'Nowhere' }, { fetchFn: fakeFetch(routes), cacheDir }), null);
    assert.deepEqual(fs.readdirSync(cacheDir), []);
    routes[itunes('Nowhere')] = { results: [] };
    await onlineCover({ album: 'Nowhere' }, { fetchFn: fakeFetch(routes), cacheDir });
    assert.equal(fs.readdirSync(cacheDir).filter(n => n.endsWith('.none')).length, 1);
});
