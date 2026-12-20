const fs = require('fs');
const path = require('path');
const { FolderIndex } = require('../plugin/core/sources/folders');
const { tempDir } = require('../tests/helpers');

// Chunk 86: a fresh session should revalidate the persisted directory facts instead of a full
// walk + stat of every file. Run: node tools/bench-folders-rescan.js
const NUM_DIRS = 40;
const FILES_PER_DIR = 400;

const generateDirs = base => {
    for (let i = 0; i < NUM_DIRS; i++) {
        const dirPath = path.join(base, `Dir${i}`);
        fs.mkdirSync(dirPath, { recursive: true });
        for (let j = 0; j < FILES_PER_DIR; j++) fs.writeFileSync(path.join(dirPath, `File${j}.mp4`), 'video data');
    }
};

const time = async (label, fn) => {
    const start = process.hrtime.bigint();
    const files = await fn();
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    console.log(`${label}: ${ms.toFixed(1)} ms (${files.length} files)`);
    return ms;
};

const closeWatchers = idx => { for (const w of idx.watchers) w.close(); idx.watchers = []; };

const benchmark = async () => {
    const root = tempDir();
    generateDirs(root);
    const cacheFile = path.join(root, 'folder-index.json');
    console.log(`${NUM_DIRS} dirs, ${NUM_DIRS * FILES_PER_DIR} files`);

    // A fresh session with no cache: the old behavior.
    const coldIdx = new FolderIndex();
    const cold = await time('Cold scan (no cache)', () => coldIdx.get([root], null, []));
    closeWatchers(coldIdx);

    // A first scan that writes the cache (the session that started cold). The write is debounced:
    // flush() it, time that apart from the scan, and check the file exists before the next session.
    const seed = new FolderIndex({ cacheFile });
    await time('Seed scan (no flush yet)', () => seed.get([root], null, []));
    const f0 = process.hrtime.bigint(); seed.flush();
    console.log(`flush: ${(Number(process.hrtime.bigint() - f0) / 1e6).toFixed(1)} ms, cache ${fs.existsSync(cacheFile) ? (fs.statSync(cacheFile).size / 1e6).toFixed(2) + ' MB' : 'MISSING'}`);
    closeWatchers(seed);
    if (!fs.existsSync(cacheFile)) throw new Error('cache file not written: the next numbers would be a cold scan');

    // A fresh session with the persisted facts: load + revalidate.
    const around = new FolderIndex({ cacheFile });
    const cached = await time('Cold with cache (fresh session)', () => around.get([root], null, []));
    await time('Warm (same instance)', () => around.get([root], null, []));
    closeWatchers(around);

    console.log(`cold-with-cache / cold: ${(cached / cold).toFixed(3)}x`);
};

benchmark().catch(err => { console.error(err); process.exitCode = 1; });
