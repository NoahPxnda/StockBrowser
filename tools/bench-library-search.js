// Timing check for chunk 82 (library search slowdown): builds a synthetic library of N
// entries with real files on disk, then times the stages of the `stock:library` path:
//   readIndex  - JSON parse of the whole index (library.readIndex)
//   list       - library.list() with and without a query
//   status     - library.status(keys) for the listed keys (what main.js decorate() uses)
// The verdict at the end is the pass/fail signal: list() must stay under the budget.
// Usage: node tools/bench-library-search.js [entries=2000] [runs=5]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Settings } = require('../plugin/core/settings');
const { Library } = require('../plugin/core/library');

const N = Number(process.argv[2]) || 2000;
const RUNS = Number(process.argv[3]) || 5;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockbrowser-bench-'));
const settings = new Settings(path.join(dir, 'settings.json'));
settings.update({ libraryDir: path.join(dir, 'lib') });
const lib = new Library(settings, async () => { throw new Error('no network in bench'); });
const root = settings.get('libraryDir');
const ref = p => lib.ref(p);

// one small real file + thumb per entry, so every statSync hits the disk like in the app
fs.mkdirSync(path.join(root, 'Videos', 'sky'), { recursive: true });
fs.mkdirSync(path.join(root, '.thumbs'), { recursive: true });
const entries = [];
for (let i = 0; i < N; i++) {
    const file = path.join(root, 'Videos', 'sky', `sky-${i}.mp4`);
    fs.writeFileSync(file, 'x'.repeat(2048));
    const thumb = path.join(root, '.thumbs', `t${i}.jpg`);
    if (i % 2 === 0) fs.writeFileSync(thumb, 'jpg');
    entries.push({
        key: `pexels:video:${i}`, source: 'pexels', kind: 'video', id: `${i}`,
        title: `Blue sky day ${i}`, tags: 'sky nature background', author: 'studio',
        license: 'Pexels', pageUrl: `https://pexels.com/${i}`, duration: 10,
        variants: [{ quality: '1080p', url: `https://pexels.com/v/${i}` }],
        files: { '1080p': { file: ref(file), size: 2048, downloadedAt: '2026-11-09T00:00:00Z' } },
        thumb: ref(thumb), lastUsedAt: new Date(1700000000000 + i * 1000).toISOString(),
    });
}
lib.mutate(idx => {
    for (const e of entries) {
        const { files, ...asset } = e;
        idx.items[e.key] = { asset, files, thumb: e.thumb, lastUsedAt: e.lastUsedAt };
    }
});

let stats = 0, origStat;
const real = fs.statSync;
fs.statSync = (...a) => { stats++; return real(...a); };

const time = async fn => {
    const runs = [];
    for (let i = 0; i < RUNS; i++) {
        stats = 0;
        const t0 = process.hrtime.bigint();
        await fn();
        runs.push({ ms: Number(process.hrtime.bigint() - t0) / 1e6, statSyncs: stats });
    }
    return runs;
};
const show = (label, runs) => {
    for (const { ms, statSyncs } of runs) console.log(`${label.padEnd(14)} ${ms.toFixed(1).padStart(9)} ms  ${String(statSyncs).padStart(5)} statSync`);
};

(async () => {

const index = lib.indexFile;
console.log(`entries: ${N}  index size: ${(fs.statSync(index).size / 1024).toFixed(0)} KB\n`);

show('readIndex', await time(() => lib.readIndex()));
// chunk 132: one small write (touch) plus the read that follows it
show('touch', await time(() => { lib.touch('pexels:video:1'); }));
show('flushTouches', await time(() => { lib.touch('pexels:video:1'); lib.flushTouches(); })); // the pending touch's write, apart from reads
show('readIndex 2', await time(() => lib.readIndex()));
show('list (no q)', await time(() => lib.list({ kind: 'video', tagsOf: () => [] })));
show('list query', await time(() => lib.list({ kind: 'video', query: 'sky 500', tagsOf: () => [] })));
const keys = lib.list({ kind: 'video', tagsOf: () => [] }).map(i => i.key);
show('status', await time(() => lib.status(keys, { normalize: 'off' })));

// chunk 131: the IPC returns one page, not the whole list
const { pageOf } = require('../plugin/core/librarypage');
const full = lib.list({ kind: 'video', tagsOf: () => [] });
const page = pageOf(full, 1);
console.log(`
JSON full list: ${(JSON.stringify(full).length / 1024).toFixed(0)} KB, page 1 (${page.items.length}): ${(JSON.stringify(page.items).length / 1024).toFixed(0)} KB`);

// verdict: the interactive budget for one Enter press is ~250 ms for list + status
const worst = (await time(() => lib.list({ kind: 'video', tagsOf: () => [] }))).at(-1);

// the folders inventory (groupList) runs before every library request too
const { groupList } = require('../plugin/core/sources/folders');
const folderRoot = path.join(dir, 'folders');
const folderNames = [];
for (let g = 0; g < 50; g++) {
    fs.mkdirSync(path.join(folderRoot, `Album ${g}`), { recursive: true });
    for (let i = 0; i < 80; i++) {
        const f = path.join(folderRoot, `Album ${g}`, `track-${i}.mp3`);
        fs.writeFileSync(f, 'x'.repeat(2048));
        folderNames.push(f);
    }
}
const folderSettings = new Settings(path.join(dir, 'settings2.json'));
folderSettings.update({ localFolders: [folderRoot], libraryDir: root });
console.log(`\nfolder files: ${folderNames.length}`);
show('groupList', await time(() => groupList(folderSettings)));

fs.rmSync(dir, { recursive: true, force: true });
if (worst.ms > 250) {
    console.log(`\nFAIL: list() took ${worst.ms.toFixed(0)} ms with statSyncs=${worst.statSyncs} (budget 250 ms)`);
    process.exitCode = 1;
} else {
    console.log(`\nPASS: list() ${worst.ms.toFixed(0)} ms (budget 250 ms)`);
}
})();

