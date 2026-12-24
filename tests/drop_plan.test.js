// null$2null$2The matrix of chunk 251: sample drops and targets against a literal Library snapshot, pure.
const test = require('node:test');
const assert = require('node:assert/strict');
const { planDrop, outcomeText, readDrop, norm, kindOf } = require('../plugin/core/dropplan');

const MB = 1024 * 1024;
const file = (parent, name, extra = {}) => ({ name, path: `${parent}/${name}`, kind: kindOf(name), size: MB, duration: null, key: `${parent}/${name}`, topType: 'auto', listed: null, ...extra });
const dir = (name, make, parent = 'D:/in') => { const path = `${parent}/${name}`; return { name, path, dir: true, children: make(path) }; };
const many = (n, name, durations, extra) => parent => Array.from({ length: n }, (_, i) => file(parent, name(String(i + 1).padStart(2, '0'), i),
    { duration: Array.isArray(durations) ? durations[i % durations.length] : durations, ...extra }));
const one = (name, extra) => parent => [file(parent, name, extra)];
const all = (...makes) => parent => makes.flatMap(m => m(parent));
const sub = (name, make) => parent => [dir(name, make, parent)];

const loose = () => 'D:/in';
const samples = {
    sfx: () => many(8, i => `hit ${i}.wav`, [0.2, 3.2])(loose()),
    album: () => [dir('Neon Hours', all(many(12, i => `${i} track.mp3`, [74, 259]), one('cover.jpg')))],
    mixed: () => all(one('drone_coast.mp4', { duration: 22 }), one('city_night_4k.mov', { duration: 31 }), one('logo_sting.wav', { duration: 3 }),
        one('Lo-fi loop 01.mp3', { duration: 140 }), one('Field ambience park.wav', { duration: 48 }), one('texture_paper.jpg'), one('grain_overlay.png'),
        one('popular sunset.mp4', { duplicate: true }))(loose()),
    gw: () => [dir('JoJo Golden Wind', all(many(39, i => `${i}.mkv`, 1420), one('poster.jpg'),
        sub('Openings & Endings', many(4, i => `${i}.mp4`, 90)),
        sub('OST', all(many(12, i => `${i}.flac`, [150, 300]), one('cover.jpg')))))],
    bebop: () => [dir('Cowboy Bebop', all(
        sub('Season 1', many(26, i => `Session ${i}.mkv`, null, { duplicate: true })),
        sub('The Movie', one('The Movie.mkv', { duration: 6900 })),
        sub('Soundtracks', all(sub('Cowboy Bebop OST 1', all(many(17, i => `a${i}.flac`, [60, 420]), one('folder.jpg'))),
            sub('Blue', all(many(15, i => `b${i}.flac`, [90, 380]), one('cover.jpg'))))),
        sub('Artwork', many(24, i => `art${i}.png`))))],
    albums: () => [dir('Night Drive Vol. 1', all(many(10, i => `${i}.mp3`, [180, 240]), one('cover.jpg'))),
        dir('Persona 5 OST', many(20, i => `${i}.mp3`, [90, 200])),
        dir('Field Recordings 2024', many(14, i => `${i}.wav`, [61, 70, 75, 81, 65, 62, 29, 58, 30, 40, 50, 45, 33, 55]))],
    yours: () => many(6, i => `own ${i}.wav`, 2, { listed: { groupId: null, personal: false, division: 'sfx' } })(loose()),
    big: () => [dir('Archive 2019', all(sub('Client A', many(420, i => `a${i}.mov`, [12, 51])), sub('Client B', many(380, i => `b${i}.mp4`, [5, 40])),
        sub('Stills', many(310, i => `s${i}.jpg`)), sub('Audio', many(130, i => `w${i}.wav`, [4, 23]))))],
    none: () => Object.assign([], { counts: { notMedia: 3 } }),
    trigun: () => [dir('Trigun', all(sub('Season 1', many(26, i => `${i}.mkv`, 1440)), sub('OST', many(10, i => `${i}.flac`, 180))))],
    holiday: () => [dir('Holiday 2023', all(many(5, i => `v${i}.mp4`, 40), many(3, i => `p${i}.jpg`), many(2, i => `m${i}.mp3`, 200)))],
};

const set = (id, division, label, extra = {}) => ({ id, division, label, parent: null, section: null, personal: false, ...extra });
const snapshot = () => ({
    franchises: [
        { label: 'JoJo\'s Bizarre Adventure', umbrellas: { video: 'u-jojo' }, dividers: { video: ['Episodes', 'OVA & Movies'] }, color: 3 },
        { label: 'Cowboy Bebop', umbrellas: { video: 'u-bebop-v', music: 'u-bebop-m' }, dividers: {}, color: 2 },
        { label: 'Persona', umbrellas: { music: 'u-persona' }, dividers: {}, color: 4 },
    ],
    sets: [
        set('phantom', 'video', 'Phantom Blood', { parent: 'u-jojo', section: 'd-eps' }),
        set('sessions', 'video', 'Sessions', { parent: 'u-bebop-v' }),
        set('tank', 'music', 'Tank! The Best', { parent: 'u-bebop-m' }),
        set('p3', 'music', 'Persona 3 OST', { parent: 'u-persona' }),
        set('impacts', 'sfx', 'Impacts'),
        set('discovery', 'image', 'Discovery'),
    ],
    sections: [{ id: 'd-eps', groupId: 'u-jojo', label: 'Episodes' }, { id: 'd-ova', groupId: 'u-jojo', label: 'OVA & Movies' }],
});

const grid = { type: 'grid' };
const tab = division => ({ type: 'tab', division });
const card = id => ({ type: 'group', id });
const jojo = { type: 'franchise', label: 'JoJo\'s Bizarre Adventure' };
const bebop = { type: 'franchise', label: 'Cowboy Bebop' };
const fresh = { type: 'newFranchise' };
const J = jojo.label, B = bebop.label, OVA = 'OVA & Movies', OP = 'Openings & endings';

// Each made group as [name, division, franchise, divider, member count]; "+card" rows are files added to an existing set.
function made({ edit }, snap) {
    const umbrella = id => id && (edit.umbrellas.find(u => u.ref === id)?.label || snap.franchises.find(f => Object.values(f.umbrellas).includes(id)).label);
    const divider = id => id && (edit.sections.find(s => s.ref === id) || snap.sections.find(s => s.id === id)).label;
    return edit.sets.map(s => s.into
        ? [`+${snap.sets.find(x => x.id === s.into).label}`, s.keys.length]
        : [s.label, s.division, umbrella(s.parent) || null, divider(s.section) || null, s.keys.length]);
}

const golden = [['Golden Wind', 'video', J, null, 39], ['Openings & Endings', 'video', J, OP, 4], ['Golden Wind OST', 'music', J, null, 12]];
const matrix = [
    [1, 'sfx', grid, [], 'Added 8 files: Sound 8.'],
    [2, 'sfx', tab('music'), [], 'Added 8 files: Music 8.'],
    [3, 'sfx', jojo, [], 'Added 8 files: Sound 8. 8 files went to Ungrouped (a franchise holds seasons and albums).'],
    [4, 'sfx', card('impacts'), [['+Impacts', 8]], 'Added 8 files to Impacts.'],
    [5, 'sfx', card('phantom'), [], 'Nothing here fits Phantom Blood.'],
    [6, 'album', grid, [['Neon Hours', 'music', null, null, 12]], 'Made the album “Neon Hours”: 12 tracks.'],
    [8, 'album', fresh, [['Neon Hours', 'music', 'Neon Hours', null, 12]], 'Made the album “Neon Hours” in Neon Hours: 12 tracks.'],
    [9, 'album', card('impacts'), [['+Impacts', 12]], 'Added 12 files to Impacts.'],
    [10, 'album', card('phantom'), [['Neon Hours', 'music', null, null, 12]], 'Nothing fit Phantom Blood, so it became 1 group: Neon Hours.'],
    [11, 'mixed', grid, [], 'Added 7 files: Video 2 · Music 1 · Sound 2 · Image 2. 1 already in the Library, skipped. Guessed “Field ambience park” as sound.'],
    [12, 'mixed', tab('sfx'), [], 'Added 7 files: Video 2 · Sound 3 · Image 2. 1 already in the Library, skipped.'],
    [13, 'mixed', card('phantom'), [['+Phantom Blood', 2]], 'Added 2 files to Phantom Blood. 5 files went to Ungrouped: they are not video. 1 already in the Library, skipped. Guessed “Field ambience park” as sound.'],
    [14, 'gw', grid, golden, `Added Video 43 · Music 12 as 3 groups in ${J}.`],
    [15, 'gw', bebop, [['JoJo Golden Wind', 'video', B, null, 39], ['Openings & Endings', 'video', B, OP, 4], ['JoJo Golden Wind OST', 'music', B, null, 12]], 'Added Video 43 · Music 12 as 3 groups in Cowboy Bebop.'],
    [16, 'gw', card('phantom'), [['+Phantom Blood', 43], golden[2]], 'Added 43 files to Phantom Blood. The rest did not fit it and became 1 group: Golden Wind OST.'],
    [17, 'gw', fresh, [['JoJo Golden Wind', 'video', 'JoJo Golden Wind', null, 39], ['Openings & Endings', 'video', 'JoJo Golden Wind', OP, 4], ['JoJo Golden Wind OST', 'music', 'JoJo Golden Wind', null, 12]], 'Added Video 43 · Music 12 as 3 groups in JoJo Golden Wind.'],
    [18, 'gw', { type: 'section', label: J, section: OVA, division: 'video' }, [['Golden Wind', 'video', J, OVA, 39], golden[1], golden[2]], `Added Video 43 · Music 12 as 3 groups in ${J}.`],
    [19, 'bebop', grid, [['The Movie', 'video', B, null, 1], ['Cowboy Bebop OST 1', 'music', B, null, 17], ['Blue', 'music', B, null, 15], ['Artwork', 'image', null, null, 24]], 'Added Video 1 · Music 32 · Image 24 as 4 groups, 3 in Cowboy Bebop. 26 already in the Library, skipped.'],
    [20, 'bebop', card('tank'), [['+Tank! The Best', 32], ['The Movie', 'video', B, null, 1], ['Artwork', 'image', null, null, 24]], 'Added 32 files to Tank! The Best. The rest did not fit it and became 2 groups: The Movie, Artwork. 26 already in the Library, skipped.'],
    [21, 'albums', grid, [['Night Drive Vol. 1', 'music', null, null, 10], ['Persona 5 OST', 'music', 'Persona', null, 20], ['Field Recordings 2024', 'sfx', null, null, 14]], 'Added Music 30 · Sound 14 as 3 groups, 1 in Persona.'],
    [22, 'albums', fresh, [['Night Drive Vol. 1', 'music', 'New franchise', null, 10], ['Persona 5 OST', 'music', 'New franchise', null, 20], ['Field Recordings 2024', 'sfx', null, null, 14]], 'Added Music 30 · Sound 14 as 3 groups, 2 in New franchise. Sound collections and image sets stay outside franchises: Field Recordings 2024.'],
    [23, 'yours', grid, [], 'All 6 files are already in the Library. Nothing added.'],
    [24, 'yours', card('impacts'), [['+Impacts', 6]], 'Added 6 files to Impacts. 6 you already had moved in.'],
    [25, 'big', grid, [['Client A', 'video', null, null, 420], ['Client B', 'video', null, null, 380], ['Stills', 'image', null, null, 310], ['Audio', 'sfx', null, null, 130]], 'Added Video 800 · Sound 130 · Image 310 as 4 groups.'],
    [26, 'none', grid, [], 'No video, audio or image files in this drop. Nothing added.'],
    [27, 'trigun', grid, [['Season 1', 'video', 'Trigun', null, 26], ['Trigun OST', 'music', 'Trigun', null, 10]], 'Added Video 26 · Music 10 as 2 groups in Trigun (new franchise).'],
    [28, 'holiday', grid, [['Holiday 2023', 'video', null, null, 5], ['Holiday 2023', 'music', null, null, 2], ['Holiday 2023', 'image', null, null, 3]], 'Added Video 5 · Music 2 · Image 3 as 3 groups.'],
    [29, 'sfx', fresh, [], 'Added 8 files: Sound 8. No folder to make a franchise from, so none was made.'],
];

for (const [row, sample, target, groups, sentence] of matrix) {
    test(`row ${row}: ${sample} → ${target.type}`, () => {
        const snap = snapshot();
        const plan = planDrop(samples[sample](), target, snap);
        // Folder rows come out video, audio, image.
        assert.deepEqual(made(plan, snap), groups);
        assert.equal(outcomeText(plan.outcome), sentence);
    });
}

test('row 7: an album dropped again lands in itself and changes nothing', () => {
    const snap = snapshot();
    snap.sets.push(set('neon', 'music', 'Neon Hours'));
    const tree = samples.album();
    for (const f of tree[0].children) f.listed = { groupId: 'neon', personal: false, division: 'music' };
    const plan = planDrop(tree, grid, snap);
    assert.deepEqual(plan.edit, { assets: [], umbrellas: [], sections: [], sets: [], titles: [] });
    assert.equal(outcomeText(plan.outcome), '“Neon Hours” is already an album in the Library. Nothing changed.');
});

test('details: dividers, new umbrellas, retyped audio', () => {
    const snap = snapshot();
    const gw = planDrop(samples.gw(), grid, snap).edit;
    assert.deepEqual(gw.umbrellas.map(u => [u.division, u.label, u.color]), [['music', J, 3]]);
    assert.deepEqual(gw.sections.map(s => [s.owner, s.label]), [['u-jojo', OP]]);
    const album = planDrop(samples.album(), card('impacts'), snap).edit;
    assert.deepEqual([...new Set(album.assets.map(a => a.division))], ['sfx']);
    assert.equal(album.assets.length, 12);
});

test('norm keeps accented and CJK letters, possessives and ampersands', () => {
    assert.equal(norm('Pokémon'), norm('pokemon'));
    assert.equal(norm('進撃の巨人'), '進撃の巨人');
    assert.equal(norm('JoJo\'s'), 'jojo');
    assert.equal(norm('R&B'), norm('r and b'));
});

test('a stop word is not a franchise match, and a tie matches nothing', () => {
    const tree = () => [dir('The Movie', many(2, i => `${i}.mp4`, 40))];
    const office = { franchises: [{ label: 'The Office', umbrellas: {}, dividers: {} }] };
    assert.equal(planDrop(tree(), grid, office).edit.sets[0].parent, null);
    const two = { franchises: ['Movie Night', 'Movie Club'].map(label => ({ label, umbrellas: {}, dividers: {} })) };
    const tied = planDrop(tree(), grid, two);
    assert.equal(tied.edit.sets[0].parent, null);
    assert.deepEqual(tied.outcome.unsure, ['The Movie']);
});

test('a personal album file is kept where it is', () => {
    const tree = [dir('Mix', all(one('a.mp3', { duration: 100, listed: { groupId: 'mine', personal: true, division: 'music' } }), one('b.mp3', { duration: 100 })))];
    const { edit, outcome } = planDrop(tree, grid, snapshot());
    assert.equal(edit.sets[0].keys.length, 1);
    assert.equal(outcome.kept, 1);
});

test('audio votes: the Music tab wins; unprobed wav does not vote, a big mp3 votes music', () => {
    const short = [dir('Blips', many(3, i => `${i}.wav`, 0.5))];
    assert.equal(readDrop(short, { tab: 'music' })[0].role, 'album');
    const unprobed = (...files) => readDrop([dir('X', all(...files))])[0].division;
    assert.equal(unprobed(one('a.wav', { size: 5 * MB }), one('b.mp3', { size: MB })), 'sfx');
    assert.equal(unprobed(one('a.mp3', { size: 5 * MB })), 'music');
});

test('detect off: every file of a folder row is handled', () => {
    const drop = (name, files) => Object.assign([dir(name, files)], { detect: false });
    const images = planDrop(drop('Pics', many(4, i => `p${i}.png`)), grid, snapshot());
    assert.equal(outcomeText(images.outcome), 'Added 4 files: Image 4.');
    const sounds = planDrop(drop('Mix', many(3, i => `${i}.wav`, [2, 200, 2])), tab('music'), snapshot());
    assert.equal(outcomeText(sounds.outcome), 'Added 3 files: Music 3.');
    assert.deepEqual(sounds.edit.assets.map(a => a.division), ['music', 'music', 'music']);
    const dup = planDrop(drop('Old', all(one('a.png'), one('b.png', { duplicate: true }))), grid, snapshot());
    assert.equal(outcomeText(dup.outcome), 'Added 1 file: Image 1. 1 already in the Library, skipped.');
    const two = drop('Pics', many(2, i => `p${i}.png`));
    two.push(dir('Hits', many(1, i => `${i}.wav`, 2)));
    const misfit = planDrop(two, card('impacts'), snapshot());
    assert.deepEqual(misfit.outcome.misfit, ['p01', 'p02']);
});

test('a folder dropped on its own texture, illustration or GIF tab stays loose with that type', () => {
    for (const [topType, name, part] of [['texture', 'a.png', 'image'], ['illustration', 'a.png', 'image'], ['gif', 'a.mp4', 'video']]) {
        const plan = planDrop([dir('Stuff', one(name, { topType }))], tab(topType), snapshot());
        assert.equal(plan.outcome.refused, undefined);
        assert.deepEqual(plan.edit.sets, []);
        assert.deepEqual(plan.rows.map(r => [r.role, r.division]), [['loose', topType]]);
        assert.equal(plan.outcome.looseParts[part], 1);
    }
});
