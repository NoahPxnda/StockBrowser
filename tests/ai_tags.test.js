const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { Tags } = require('../plugin/core/tags');
const { Tagger } = require('../plugin/core/tagger');
const { Library } = require('../plugin/core/library');
const { pickTags, topP } = require('../plugin/core/aiscore');
const { labelsFor, extraWords, listFor } = require('../plugin/core/aivocab');
const ai = require('../plugin/core/ai');
const { ModelFiles } = require('../plugin/core/aimodels');
const folders = require('../plugin/core/sources/folders');
const { tempSettings, tempDir } = require('./helpers');

const touch = (...parts) => { const p = path.join(...parts); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'); return p; };
const names = list => list.map(t => `${t.name}${t.ai ? '*' : ''}`);

// A library with these entries: [{ key, kind, category?, title, at }] (files on disk, newest = latest `at`).
function libraryWith(settings, entries) {
    const root = settings.get('libraryDir');
    const items = {};
    for (const e of entries) {
        const file = touch(root, 'files', `${e.key.replace(/:/g, '_')}.bin`);
        const [source, kind, id] = e.key.split(':');
        items[e.key] = {
            asset: { key: e.key, source, kind, id, title: e.title || id, tags: e.tags || '', category: e.category, duration: 3 },
            files: { original: { file: path.relative(root, file), downloadedAt: e.at } },
            lastUsedAt: e.at,
        };
    }
    fs.writeFileSync(require('./helpers').indexFileOf(settings), JSON.stringify({ version: 1, items }));
    return new Library(settings);
}

test('a tag removed by hand stays removed when the file is tagged again', () => {
    const tags = new Tags(tempSettings());
    tags.setAi('pexels:video:1', ['Anime', 'Explosion', 'Smoke'], { by: 'local', sig: 'a' });
    assert.deepEqual(names(tags.shown('pexels:video:1')), ['Anime*', 'Explosion*', 'Smoke*']);
    tags.remove('pexels:video:1', 'explosion');
    tags.add('pexels:video:1', '  naruto  fight ');
    assert.deepEqual(names(tags.shown('pexels:video:1')), ['Naruto fight', 'Anime*', 'Smoke*']);
    tags.forget();
    assert.equal(tags.done('pexels:video:1', 'a'), false, 'Tag everything again: to do again');
    tags.setAi('pexels:video:1', ['Explosion', 'Anime', 'Fire'], { by: 'local', sig: 'a' });
    assert.deepEqual(names(tags.shown('pexels:video:1')), ['Naruto fight', 'Anime*', 'Fire*'], 'Explosion stays off, own tag stays');
    tags.add('pexels:video:1', 'Explosion');
    assert.ok(tags.hasTag('pexels:video:1', 'EXPLOSION'), 'adding it by hand brings it back');
    assert.deepEqual(tags.counts().map(c => c.name).sort(), ['Anime', 'Explosion', 'Fire', 'Naruto fight']);
    assert.equal(tags.done('pexels:video:1', 'b'), false, 'a changed file is tagged again');
});

test('tag aliases normalize for comparison without changing saved own names or removals', () => {
    const tags = new Tags(tempSettings());
    tags.setAi('music:1', ['Happy', 'Dramatic', 'Sci-fi'], { by: 'local' });
    tags.add('music:1', '  JOJO   Theme  ');
    assert.equal(tags.hasTag('music:1', 'feel good'), true);
    assert.equal(tags.hasTag('music:1', 'scifi'), true);
    assert.equal(tags.hasTag('music:1', 'jojo theme'), true);
    tags.remove('music:1', 'theatrical');
    tags.forget();
    tags.setAi('music:1', ['Dramatic', 'Happy'], { by: 'local' });
    assert.deepEqual(names(tags.shown('music:1')), ['JOJO Theme', 'Happy*']);
    assert.equal(tags.entry('music:1').own[0], 'JOJO Theme');
    assert.deepEqual(tags.counts((_, tag) => !tag.ai || tag.name !== 'Happy').map(t => t.name), ['JOJO Theme']);
});

test('tags are picked by score: sure ones, not far behind the best, at most five', () => {
    const labels = ['Anime', 'Cartoon', 'City', 'Rain', 'Dog', 'Cat'];
    assert.deepEqual(pickTags([0.30, 0.29, 0.20, 0.19, 0.18, 0.18], labels), ['Anime', 'Cartoon']);
    assert.deepEqual(pickTags([0.25, 0.25, 0.25, 0.25, 0.25, 0.25], labels), ['Anime'], 'all the same: only the first, nothing stands out');
    const many = Array.from({ length: 100 }, (_, i) => `L${i}`);
    assert.equal(pickTags(many.map((_, i) => (i < 8 ? 0.3 : 0.1)), many).length, 5, 'at most five');
});

test('label lists by kind, plus the user\'s own words', () => {
    assert.equal(listFor({ kind: 'video' }), 'visual');
    assert.equal(listFor({ kind: 'audio', category: 'music' }), 'music');
    assert.equal(listFor({ kind: 'audio' }), 'sound');
    assert.deepEqual(extraWords('vhs, Meme;intro\n vhs'), ['Vhs', 'Meme', 'Intro']);
    const l = labelsFor('visual', ['Anime', 'VHS look']);
    assert.equal(l.filter(x => x.name.toLowerCase() === 'anime').length, 1, 'no doubles');
    assert.equal(l.find(x => x.name === 'Anime').prompt, 'an anime drawing');
    assert.equal(l.find(x => x.name === 'VHS look').prompt, 'a picture of vhs look');
    assert.equal(labelsFor('music').find(x => x.name === 'Upbeat').prompt, 'upbeat music');
});

test('the tagger goes through new downloads first, then folders, and each file only once', async () => {
    const own = tempDir();
    touch(own, 'Sounds', 'rain on roof.wav');
    touch(own, 'Sounds', 'photo.jpg');
    touch(own, 'Textures', 'surface.png');
    const settings = tempSettings({ aiTagging: true, localFolders: [path.join(own, 'Sounds'), path.join(own, 'Textures')], folderTypes: { [path.join(own, 'Textures')]: 'texture' } });
    folders.rescan();
    const library = libraryWith(settings, [
        { key: 'pexels:image:photo', kind: 'image', at: '2025-01-01T00:00:00Z' },
        { key: 'ambientcg:image:surface', kind: 'image', category: 'texture', at: '2025-01-01T00:00:00Z' },
        { key: 'klipy:gif:reaction', kind: 'gif', at: '2025-01-01T00:00:00Z' },
        { key: 'pexels:video:old', kind: 'video', at: '2026-01-01T00:00:00Z' },
        { key: 'pexels:video:new', kind: 'video', at: '2026-11-01T00:00:00Z' },
        { key: 'freesound:audio:boom', kind: 'audio', at: '2026-06-01T00:00:00Z', title: 'big boom' },
    ]);
    const tags = new Tags(settings);
    const seen = [];
    const localMedia = {
        thumb: async () => { const p = touch(own, 't.jpg'); return p; },
        clip: async () => new Float32Array(480000),
    };
    const tagger = new Tagger({ settings, library, tags, localMedia, folderSource: folders, nativeImage: null, makeClient: () => null });
    for (;;) {
        const r = await tagger.step();
        if (r.idle) { assert.deepEqual([r.done, r.total], [9, 9]); break; }
        assert.ok(r.job, JSON.stringify(r));
        seen.push([r.job.key.split(':').slice(1).join(':'), r.job.list, r.job.image ? 'image' : 'pcm']);
        tagger.save(r.job.key, ['Test'], 'local');
    }
    assert.deepEqual(seen.slice(0, 3), [['video:new', 'visual', 'image'], ['audio:boom', 'sound', 'pcm'], ['video:old', 'visual', 'image']]);
    assert.deepEqual(seen.slice(3, 6).map(row => row[1]), ['visual', 'visual', 'visual']);
    assert.equal(seen.slice(6).filter(row => row[1] === 'visual').length, 2, 'folder images and textures get visual jobs');
    assert.ok((await tagger.step()).idle, 'nothing is tagged twice');
    settings.update({ aiTagging: false });
    assert.ok((await tagger.step()).off);
});

test('without ffmpeg, sounds wait and pictures go on', async () => {
    const settings = tempSettings({ aiTagging: true, aiTagFolders: false });
    const library = libraryWith(settings, [
        { key: 'freesound:audio:a', kind: 'audio', at: '2026-11-02T00:00:00Z' },
        { key: 'pexels:video:b', kind: 'video', at: '2026-11-01T00:00:00Z' },
    ]);
    const dir = tempDir();
    const tagger = new Tagger({
        settings, library, tags: new Tags(settings), folderSource: folders, nativeImage: null, makeClient: () => null,
        localMedia: { thumb: async () => touch(dir, 'p.jpg'), clip: async () => null },
    });
    const r = await tagger.step();
    assert.equal(r.job.key, 'pexels:video:b');
    tagger.save(r.job.key, ['Sky'], 'local');
    const r2 = await tagger.step();
    assert.ok(r2.idle && /ffmpeg/.test(r2.error), 'the sound is left for later, with a reason');
    assert.equal(r2.done, 1);
});

test('with an AI connection: pictures in batches, sounds in batches by name', async () => {
    const settings = tempSettings({ aiTagging: true, aiEngine: 'provider', aiTagFolders: false });
    const library = libraryWith(settings, [
        { key: 'pexels:video:p', kind: 'video', at: '2026-11-03T00:00:00Z', title: 'naruto' },
        { key: 'freesound:audio:r', kind: 'audio', at: '2026-11-02T00:00:00Z', title: 'rain loop' },
        { key: 'freesound:audio:t', kind: 'audio', at: '2026-11-01T00:00:00Z', title: 'thunder clap' },
        { key: 'jamendo:audio:m', kind: 'audio', category: 'music', at: '2026-10-01T00:00:00Z', title: 'happy pop song' },
    ]);
    const asked = [];
    const client = {
        conn: { id: 'openai' },
        tagImages: async items => { asked.push(['images', items.map(i => i.title)]); return Object.fromEntries(items.map(i => [i.key, ['Anime']])); },
        tagSounds: async (items, labels, music) => { asked.push([music ? 'music' : 'sounds', items.map(i => i.title)]); return Object.fromEntries(items.map(i => [i.key, [i.title.split(' ')[0]]])); },
    };
    const dir = tempDir();
    const tags = new Tags(settings);
    const tagger = new Tagger({ settings, library, tags, folderSource: folders, nativeImage: null, makeClient: () => client, localMedia: { thumb: async () => touch(dir, 'p.jpg'), tags: async () => null } });
    let r;
    while (!(r = await tagger.step()).idle) assert.ok(r.tagged, JSON.stringify(r));
    assert.deepEqual(asked, [['images', ['naruto']], ['sounds', ['rain loop', 'thunder clap']], ['music', ['happy pop song']]]);
    assert.deepEqual(names(tags.shown('freesound:audio:t')), ['Thunder*']);
    assert.equal(tags.entry('pexels:video:p').by, 'ai:openai');

    // A dead connection stops the run (nothing is marked as done).
    tags.forget();
    tagger.makeClient = () => ({ conn: { id: 'openai' }, tagImages: async () => { throw new Error('401 bad key'); } });
    r = await tagger.step();
    assert.equal(r.error, '401 bad key');
    assert.equal((await tagger.progress()).done, 0);
});

test('chunk 35: a title never gives a music mood, music prompt says so', async () => {
    const settings = tempSettings({ aiTagging: true, aiEngine: 'provider', aiTagFolders: false });
    const library = libraryWith(settings, [
        { key: 'jamendo:audio:m', kind: 'audio', category: 'music', at: '2026-10-01T00:00:00Z', title: 'Happy Rock Song' },
    ]);
    const tags = new Tags(settings);
    const asked = [];
    const client = { conn: { id: 'openai' }, tagSounds: async (items, l, music) => { asked.push(music); return { [items[0].key]: ['Sad'] }; } };
    const tagger = new Tagger({ settings, library, tags, folderSource: folders, nativeImage: null, makeClient: () => client, localMedia: { tags: async () => null } });
    let r;
    while (!(r = await tagger.step()).idle) assert.ok(r.tagged, JSON.stringify(r));
    assert.deepEqual(asked, [true]);
    assert.deepEqual(names(tags.shown('jamendo:audio:m')).sort(), ['Rock*']);   // no mood: not from the title, not from a name-only guess (chunk 36)
    assert.equal((await tagger.progress()).total, 1);

    let prompt = '';
    const fake = Object.create(ai.AiClient.prototype);
    fake.ask = async text => { prompt = text; return '{}'; };
    await fake.tagSounds([{ key: 'k', title: 'x' }], [{ name: 'Sad' }], true, 3);
    assert.match(prompt, /NOT a hint for the mood/);
    assert.match(prompt, /empty array/);
});

test('AI connection: SDK calls and answers read even when wrapped in words', async () => {
    const sent = [];
    const fakeSdk = {
        Anthropic: class { constructor(o) { this.o = o; this.messages = { create: async q => { sent.push(['anthropic', q]); return { content: [{ type: 'text', text: 'Sure! ["Anime", "fire", "anime"]' }] }; } }; this.models = { list: async function* () { yield { id: 'claude-sonnet-5-5' }; yield { id: 'claude-haiku-5-5' }; } }; } },
        OpenAI: class { constructor(o) { this.o = o; sent.push(['openai-init', o.baseURL]); this.chat = { completions: { create: async q => { sent.push(['openai', q]); return { choices: [{ message: { content: '```json\n{"1":["Rain"],"2":["Thunder","Storm"]}\n```' } }] }; } } }; this.models = { list: async function* () { for (const id of ['models/gemini-embedding-001', 'models/gemini-2.5-pro', 'models/gemini-2.5-flash']) yield { id }; } }; } },
    };
    const s = tempSettings({ aiProvider: 'anthropic', aiKeys: { anthropic: 'k' }, aiModels: { anthropic: 'claude-haiku-5-5' } });
    const c = new ai.AiClient(ai.connection(s), fakeSdk);
    assert.deepEqual(await c.models(), ['claude-haiku-5-5', 'claude-sonnet-5-5'], 'haiku first: cheapest that sees pictures');
    assert.deepEqual(await c.tagImage(Buffer.from('jpeg'), labelsFor('visual')), ['Anime', 'Fire']);
    const img = sent.find(x => x[0] === 'anthropic')[1].messages[0].content[0];
    assert.equal(img.type, 'image');
    assert.equal(img.source.data, Buffer.from('jpeg').toString('base64'));

    s.update({ aiProvider: 'gemini', aiKeys: { gemini: 'g' }, aiModels: {} });
    const g = new ai.AiClient(ai.connection(s), fakeSdk);
    assert.ok(sent.some(x => x[0] === 'openai-init' && /generativelanguage/.test(x[1])), 'Gemini through its OpenAI-style address');
    assert.deepEqual(await g.models(), ['gemini-2.5-flash', 'gemini-2.5-pro'], 'no embedding models; flash first');
    await assert.rejects(g.tagSounds([{ key: 'a', title: 'x' }], []), /Pick a model/);
    s.update({ aiModels: { gemini: 'gemini-2.5-flash' } });
    const out = await new ai.AiClient(ai.connection(s), fakeSdk).tagSounds([{ key: 'a', title: 'rain' }, { key: 'b', title: 'thunder' }], labelsFor('sound'));
    assert.deepEqual(out, { a: ['Rain'], b: ['Thunder', 'Storm'] });

    s.update({ aiProvider: 'ollama' });
    assert.doesNotThrow(() => new ai.AiClient(ai.connection(s), fakeSdk), 'a local server needs no key');
    s.update({ aiProvider: 'openai' });
    assert.throws(() => new ai.AiClient(ai.connection(s), fakeSdk), /Paste your OpenAI key/);
    assert.deepEqual(ai.parseTags('no tags here'), []);
});

test('model files: only Hugging Face model files, downloaded once', async () => {
    const dir = tempDir();
    let calls = 0;
    const fetchFn = async url => {
        calls++;
        if (url.endsWith('missing.json')) return { ok: false, status: 404, headers: { get: () => null } };
        const bytes = Buffer.from('onnx-bytes');
        return { ok: true, status: 200, headers: { get: () => String(bytes.length) }, body: (async function* () { yield bytes; })() };
    };
    const m = new ModelFiles(dir, fetchFn);
    const url = 'https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main/onnx/vision_model_quantized.onnx';
    assert.equal(m.pathFor('https://evil.example/Xenova/clip-vit-base-patch32/resolve/main/x'), null);
    assert.equal(m.pathFor('https://huggingface.co/someone/other-model/resolve/main/x.onnx'), null, 'only the two models');
    assert.equal(m.pathFor('https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main/../../x'), null);
    const [a, b] = await Promise.all([m.get(url), m.get(url)]);
    assert.equal(a.bytes.toString(), 'onnx-bytes');
    assert.equal(b.status, 200);
    assert.equal((await m.get(url)).bytes.toString(), 'onnx-bytes');
    assert.equal(calls, 1, 'one download, then from disk');
    assert.equal((await m.get('https://huggingface.co/Xenova/clap-htsat-unfused/resolve/main/missing.json')).status, 404);
});

test('a failed model stream leaves no cached or partial file', async () => {
    const dir = tempDir();
    const url = 'https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main/onnx/vision_model_quantized.onnx';
    const model = new ModelFiles(dir, async () => ({ ok: true, status: 200, headers: { get: () => null }, body: (async function* () { yield Buffer.from('partial'); throw new Error('network failed'); })() }));
    await assert.rejects(model.get(url), /network failed/);
    assert.equal(fs.existsSync(model.pathFor(url)), false);
    assert.equal(fs.existsSync(`${model.pathFor(url)}.part`), false);
});

test('the Tag filter in the Library and your folders returns matching files', async () => {
    const own = tempDir();
    const music = path.join(own, 'Music');
    const t1 = touch(music, 'Artist', 'Album', '01 one.mp3');
    touch(music, 'Artist', 'Album', '02 two.mp3');
    touch(music, 'loose song.mp3');
    const settings = tempSettings({ localFolders: [music], folderTypes: { [music]: 'music' } });
    folders.rescan();
    const tags = new Tags(settings);
    const tagsOf = k => tags.shown(k).map(t => t.name);
    const all = await folders.allFiles(settings);
    assert.equal(all.length, 3);
    const track = all.find(x => x.asset.localFile === t1).asset;
    tags.setAi(track.key, ['Upbeat', 'Pop'], { by: 'local' });
    const find = (q, tag) => folders.search({ query: q, kind: 'audio', page: 1, perPage: 50, groups: true, tag }, { settings, tagsOf });
    const byTag = await find('', 'upbeat');
    assert.deepEqual(byTag.items.map(i => i.title), ['01 one'], 'tag filtering returns each matching file directly');
    assert.equal((await find('', 'Rock')).items.length, 0);
    assert.ok((await find('pop', '')).items.some(i => i.key === track.key), 'tags are searched like names');
    const album = (await find('', '')).items.find(i => i.playlist);
    assert.deepEqual(folders.memberKeys(album.key).length, 2);

    const lib = libraryWith(settings, [{ key: 'pexels:video:a', kind: 'video', at: '2026-11-01T00:00:00Z' }, { key: 'pexels:video:b', kind: 'video', at: '2026-11-02T00:00:00Z' }]);
    tags.setAi('pexels:video:a', ['Anime'], { by: 'local' });
    assert.deepEqual(lib.list({ kind: 'video', tag: 'anime', tagsOf }).map(a => a.key), ['pexels:video:a']);
    assert.deepEqual(lib.list({ kind: 'video', query: 'anime', tagsOf }).map(a => a.key), ['pexels:video:a']);
    tags.setAi('pexels:video:b', ['Happy'], { by: 'local' });
    assert.deepEqual(lib.list({ kind: 'video', query: 'feel good', tagsOf }).map(a => a.key), ['pexels:video:b']);
    assert.deepEqual(lib.list({ kind: 'video', tag: 'happiness', tagsOf }).map(a => a.key), ['pexels:video:b']);
    lib.organization = { asset: a => ({ ...a, organizationPath: a.key.endsWith(':a') ? 'JoJo / Stone OST' : '' }), context: key => key.endsWith(':a') ? 'JoJo / Stone OST / Stardust' : '' };
    assert.deepEqual(lib.list({ kind: 'video', query: 'Stardust', tagsOf }).map(a => a.key), ['pexels:video:a']);
    assert.equal(lib.list({ kind: 'video', query: 'Stardust', tagsOf })[0].organizationPath, 'JoJo / Stone OST');
    assert.equal(lib.list({ kind: 'video', tagsOf }).length, 2);
});

test('chunk 30: closed vocabulary, one tag per family, small cap, tidy', async () => {
    const { closeTags, detailOf } = require('../plugin/core/aivocab');
    const labels = labelsFor('visual', extraWords('VHS'));
    assert.deepEqual(closeTags(['  sci   FI ', 'Forest'], labels), ['Sci-fi', 'Forest']);
    assert.deepEqual(closeTags(['feel good', 'theatrical'], labelsFor('music')), ['Happy', 'Dramatic']);
    assert.deepEqual(closeTags(['Nature', 'Forest', 'Golden hour', 'trees', 'vhs', 'Misty'], labels, 3), ['Forest', 'Trees', 'VHS'], 'invented words dropped, Nature covered by Forest');
    assert.deepEqual(closeTags(['Forest', 'Sky', 'Sunset', 'Fog', 'Rain'], labels, 2), ['Forest', 'Sunset'], 'cap respected');
    assert.equal(detailOf('lots').max, 5);
    assert.equal(detailOf('nonsense').max, 3);

    const settings = tempSettings({ aiTagging: true });
    const library = libraryWith(settings, [{ key: 'pexels:video:f', kind: 'video', at: '2026-01-01T00:00:00Z' }]);
    const tags = new Tags(settings);
    const tagger = new Tagger({ settings, library, tags, folderSource: folders, nativeImage: null, makeClient: () => null, localMedia: {} });
    await tagger.candidates();
    tagger.save('pexels:video:f', ['Nature', 'Forest', 'Retro vibes', 'Mountains', 'Sky'], 'ai:openai');
    assert.deepEqual(names(tags.shown('pexels:video:f')), ['Forest*', 'Mountains*', 'Sky*'], 'an invented word makes no tag; at most 3');

    const keep = new Set(tagger.vocabNames().map(n => n.toLowerCase()));
    tags.setAi('a', ['Forest', 'Scifi', 'Rare thing'], { by: 'x' });
    tags.setAi('b', ['Forest', 'Sci-fi', 'Sci-fi'], { by: 'x' });
    tags.setAi('c', ['Scifi'], { by: 'x' });
    tags.add('a', 'Mine once');
    const dry = tags.tidy(keep, { apply: false });
    assert.equal(dry.removed, 1);
    assert.equal(dry.merged, 1);
    assert.ok(tags.shown('a').some(t => t.name === 'Rare thing'), 'a dry run changes nothing');
    tags.tidy(keep);
    assert.deepEqual(names(tags.shown('a')), ['Mine once', 'Forest*', 'Sci-fi*'], 'singleton removed, spelling merged, own tag kept');
});

test('chunk 104: tidy drops AI tags used by fewer files than the minimum', () => {
    const tags = new Tags(tempSettings({}));
    tags.setAi('a', ['Forest', 'Pair', 'Vocab'], { by: 'x' });
    tags.setAi('b', ['Forest', 'Pair'], { by: 'x' });
    tags.setAi('c', ['Forest'], { by: 'x' });
    tags.add('a', 'Mine once');
    const keep = new Set(['vocab']);
    assert.equal(tags.tidy(keep, { apply: false, min: 3 }).removed, 1, 'Pair is used by 2 files');
    assert.equal(tags.tidy(keep, { apply: false, min: 2 }).removed, 0, 'kept with min 2; vocabulary exempt');
    tags.tidy(keep, { min: 3 });
    assert.deepEqual(names(tags.shown('a')), ['Mine once', 'Forest*', 'Vocab*'], 'own and vocabulary tags stay');
});

test('100 pictures cost about 10 requests, the word list goes once per request, and a repeat run asks nothing', async () => {
    const settings = tempSettings({ aiTagging: true, aiEngine: 'provider', aiTagFolders: false, aiProvider: 'anthropic', aiModels: { anthropic: 'claude-haiku-5-5' } });
    const library = libraryWith(settings, Array.from({ length: 100 }, (_, i) => ({ key: `pexels:video:p${i}`, kind: 'video', at: `2026-11-03T00:${String(i % 60).padStart(2, '0')}:00Z`, title: `pic ${i}` })));
    const calls = [];
    const client = { conn: { id: 'anthropic' }, tagImages: async items => { calls.push(items.length); client.onUsage({ input: 1000, output: 100 }); return Object.fromEntries(items.map(i => [i.key, ['Anime']])); } };
    const dir = tempDir();
    const tags = new Tags(settings);
    const tagger = new Tagger({ settings, library, tags, folderSource: folders, nativeImage: null, makeClient: () => client, localMedia: { thumb: async () => touch(dir, 'p.jpg'), tags: async () => null } });

    // A big run waits for Start and shows the cost line.
    let r = await tagger.step();
    assert.ok(r.confirm && /100 pictures, about [\d,]+ tokens, ~\$[\d.]+ on claude-haiku-5-5/.test(r.confirm.line), JSON.stringify(r));
    assert.equal(calls.length, 0);
    tagger.approve();
    while (!(r = await tagger.step()).idle) assert.ok(r.tagged, JSON.stringify(r));
    assert.equal(calls.length, 10);
    assert.ok(calls.every(n => n === 10));
    assert.deepEqual(tagger.spend.ledger(), { month: tagger.spend.ledger().month, input: 10000, output: 1000, calls: 10 });

    tagger.refresh();
    assert.ok((await tagger.step()).idle, 'a repeat run asks the AI about nothing new');
    assert.equal(calls.length, 10);
});

test('the monthly budget pauses AI tagging', async () => {
    const settings = tempSettings({ aiTagging: true, aiEngine: 'provider', aiTagFolders: false, aiBudgetK: 1 });
    const library = libraryWith(settings, [{ key: 'pexels:video:a', kind: 'video', at: '2026-11-03T00:00:00Z' }]);
    const tagger = new Tagger({ settings, library, tags: new Tags(settings), folderSource: folders, nativeImage: null, makeClient: () => { throw new Error('must not be asked'); }, localMedia: {} });
    tagger.spend.record({ input: 900, output: 200 });
    const r = await tagger.step();
    assert.ok(r.budget && /budget/.test(r.error), JSON.stringify(r));
});

test('tagImages sends the word list once in a cached system prompt and all pictures in one message', async () => {
    const sent = [];
    const sdk = { Anthropic: class { constructor() { this.messages = { create: async q => { sent.push(q); return { content: [{ type: 'text', text: '{"1":["Anime"],"2":["Rain","Fire"]}' }], usage: { input_tokens: 500, output_tokens: 20 } }; } }; } }, OpenAI: class {} };
    const s = tempSettings({ aiProvider: 'anthropic', aiKeys: { anthropic: 'k' }, aiModels: { anthropic: 'claude-haiku-5-5' } });
    const c = new ai.AiClient(ai.connection(s), sdk);
    const used = [];
    c.onUsage = u => used.push(u);
    const out = await c.tagImages([{ key: 'a', jpeg: Buffer.from('1'), title: 'x' }, { key: 'b', jpeg: Buffer.from('2') }], labelsFor('visual'), 3);
    assert.deepEqual(out, { a: ['Anime'], b: ['Rain', 'Fire'] });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].system[0].cache_control.type, 'ephemeral');
    assert.ok(/Anime/.test(sent[0].system[0].text));
    assert.equal(sent[0].messages[0].content.filter(p => p.type === 'image').length, 2);
    assert.deepEqual(used, [{ input: 500, output: 20 }]);
});

test('local first: only the unsure pictures reach the cloud client, in one batch', async () => {
    const settings = tempSettings({ aiTagging: true, aiEngine: 'hybrid', aiTagFolders: false });
    const library = libraryWith(settings, Array.from({ length: 12 }, (_, i) => ({ key: `pexels:video:p${i}`, kind: 'video', at: `2026-11-03T00:${String(i).padStart(2, '0')}:00Z`, title: `pic ${i}` })));
    const sent = [];
    const client = { conn: { id: 'anthropic' }, tagImages: async items => { sent.push(items.map(i => i.key)); return Object.fromEntries(items.map(i => [i.key, ['Anime']])); } };
    const dir = tempDir();
    const tags = new Tags(settings);
    const tagger = new Tagger({ settings, library, tags, folderSource: folders, nativeImage: null, makeClient: () => client, localMedia: { thumb: async () => touch(dir, 'p.jpg'), tags: async () => null } });
    assert.ok(topP([0.3, 0.1, 0.1]) > 0.9 && topP([0.2, 0.2, 0.2]) < 0.4);
    let r;
    while (!(r = await tagger.step()).idle) {
        if (r.job) await tagger.saveLocal(r.job.key, ['Sky'], ['p0', 'p4', 'p8'].some(k => r.job.key.endsWith(':' + k)) ? 0.1 : 0.9);
    }
    // p0, p4, p8 are unsure (keys p0..p9 end in the digit; p10, p11 are sure)
    const all = sent.flat().sort();
    assert.deepEqual(all, ['pexels:video:p0', 'pexels:video:p4', 'pexels:video:p8']);
    assert.equal(sent.length, 1, 'one request for all of them');
    assert.deepEqual(tags.shown('pexels:video:p0').map(t => t.name), ['Anime']);
    assert.deepEqual(tags.shown('pexels:video:p1').map(t => t.name), ['Sky']);
});


test('unreadable image jobs finish once without changing manual tags', async () => {
    const settings = tempSettings({ aiTagging: true, aiTagFolders: false });
    const library = libraryWith(settings, [{ key: 'sample:image:bad', kind: 'image', at: '2026-11-01' }]);
    const tags = new Tags(settings);
    tags.add('sample:image:bad', 'My surface');
    tags.setAi('sample:image:bad', ['Fire'], { by: 'local', sig: 'old' });
    tags.remove('sample:image:bad', 'Fire');
    const tagger = new Tagger({ settings, library, tags, localMedia: { thumb: async () => null } });
    assert.deepEqual(await tagger.step(), { skipped: 'sample:image:bad' });
    assert.equal((await tagger.progress()).done, 1);
    assert.ok((await tagger.step()).idle);
    assert.deepEqual(names(tags.shown('sample:image:bad')), ['My surface']);
    tagger.refresh();
    assert.ok((await tagger.step()).idle, 'unchanged signature stays complete after refresh');
});
