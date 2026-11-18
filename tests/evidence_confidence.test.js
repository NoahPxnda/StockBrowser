const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { groupFiles } = require('../plugin/core/foldergroups');

const roots = [path.resolve('/lib/A'), path.resolve('/lib/B')];
const file = (top, rel, kind) => ({ path: path.join(top, rel), top, kind, name: path.basename(rel), rel });
const vid = (rel, top = roots[0]) => file(top, rel, 'video');
const aud = (rel, top = roots[0]) => file(top, rel, 'audio');
const typeOf = f => (f.kind === 'audio' ? 'music' : 'video');
const find = (groups, type, title) => groups.find(g => g.type === type && g.title === title);

test('season folders with SxxEyy episodes are high, with reasons', () => {
    const files = [1, 2, 3].map(n => vid(`JoJo/Season 1/JoJo - S01E0${n}.mkv`));
    const { groups } = groupFiles(files, typeOf);
    const series = find(groups, 'series', 'JoJo');
    assert.equal(series.evidence.level, 'high');
    assert.deepEqual(series.evidence.reasons, ['show-folder']);
    assert.equal(series.seasons[0].evidence.level, 'high');
    assert.ok(series.seasons[0].evidence.reasons.includes('season-folder'));
});

test('looser season forms and merged shows are medium', () => {
    const files = [...[1, 2].map(n => vid(`Show Part 2/ep ${n}.mkv`)), ...[1, 2].map(n => vid(`Show Part 3/ep ${n}.mkv`))];
    const { groups } = groupFiles(files, typeOf);
    const series = groups.find(g => g.type === 'series');
    assert.equal(series.seasons[0].evidence.level, 'medium');
    assert.ok(series.seasons[0].evidence.reasons.includes('season-loose'));
    const merged = groupFiles([...[1, 2].map(n => vid(`JoJo/Season 1/JoJo - S01E0${n}.mkv`)), vid('JoJo/Season 1/JoJo - S01E03.mkv'),
        ...[1, 2, 3].map(n => vid(`JoJo Part 2/Season 2/x - S02E0${n}.mkv`, roots[1]))], typeOf).groups.filter(g => g.type === 'series');
    assert.equal(merged.length, 1);
    assert.equal(merged[0].evidence.level, 'medium');
    assert.deepEqual(merged[0].evidence.reasons, ['merged-by-name']);
});

test('albums: tags or track numbers high, folder name only medium, one file low', () => {
    const tags = { [aud('Tagged/x.mp3').path]: { album: 'T' }, [aud('Tagged/y.mp3').path]: { album: 'T' } };
    const files = [aud('Tagged/x.mp3'), aud('Tagged/y.mp3'), aud('Numbered/01 a.mp3'), aud('Numbered/02 b.mp3'),
        aud('FNAF Fan/a.mp3'), aud('FNAF Fan/b.mp3'), aud('Lone/a.mp3')];
    const { groups } = groupFiles(files, typeOf, p => tags[p]);
    const level = t => find(groups, 'album', t).evidence;
    assert.deepEqual(level('Tagged'), { level: 'high', reasons: ['album-tag'] });
    assert.deepEqual(level('Numbered'), { level: 'high', reasons: ['track-numbers'] });
    assert.deepEqual(level('FNAF Fan'), { level: 'medium', reasons: ['folder-name'] });
    assert.deepEqual(level('Lone'), { level: 'low', reasons: ['single-file'] });
    assert.equal(groups.some(g => g.type === 'franchise'), false);
});

test('Disc folders joined to one album are high', () => {
    const files = [aud('OST/CD 1/a.mp3'), aud('OST/CD 1/b.mp3'), aud('OST/CD 2/a.mp3')];
    const { groups } = groupFiles(files, typeOf);
    const e = find(groups, 'album', 'OST').evidence;
    assert.equal(e.level, 'high');
    assert.ok(e.reasons.includes('disc-folders'));
});

test('franchise from title prefixes is medium; its tagged albums are high', () => {
    const files = []; const tags = {};
    for (const [i, top] of [roots[0], roots[0], roots[0], roots[1], roots[1]].entries()) {
        const f = [aud(`Spike/Danganronpa Original ${i + 1}/a.mp3`, top), aud(`Spike/Danganronpa Original ${i + 1}/b.mp3`, top)];
        files.push(...f);
        for (const x of f) tags[x.path] = { album: `Danganronpa Original ${i + 1}` };
    }
    const { groups } = groupFiles(files.filter(f => f.top === roots[0]), typeOf, p => tags[p]);
    const fr = groups.find(g => g.type === 'franchise');
    assert.equal(fr.evidence.level, 'medium');
    assert.deepEqual(fr.evidence.reasons, ['title-prefix']);
    assert.ok(fr.albums.every(a => a.evidence.level === 'high'));
});

test('franchise whose albums sit in a folder of the same name is high', () => {
    const files = ['One', 'Two'].flatMap(n => [aud(`Zelda Music/Zelda ${n}/01 a.mp3`), aud(`Zelda Music/Zelda ${n}/02 b.mp3`)]);
    const { groups } = groupFiles(files, typeOf, null, { franchise: Object.fromEntries(files.map(f => [f.path.toLowerCase(), 'Zelda Music'])) });
    const fr = groups.find(g => g.type === 'franchise');
    assert.equal(fr.evidence.level, 'high');
    assert.deepEqual(fr.evidence.reasons, ['parent-folder']);
});

test('loose clips stay ungrouped', () => {
    const { groups } = groupFiles([vid('clips/one.mp4'), vid('clips/two.mp4')], typeOf);
    assert.equal(groups.length, 0);
});

test('scoring does not change membership', () => {
    const files = [aud('A/01 a.mp3'), aud('A/02 b.mp3'), aud('B/a.mp3')];
    const { groups, member } = groupFiles(files, typeOf);
    assert.equal(groups.length, 2);
    assert.equal(member.size, 3);
});
