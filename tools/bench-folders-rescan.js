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

const benchmark = async () => {
    const root = tempDir();
    generateDirs(root);
    const cacheFile = path.join(root, 'folder-index.json');
    console.log(`${NUM_DIRS} dirs, ${NUM_DIRS * FILES_PER_DIR} files`);

    // A fresh session with no cache: the old behavior.
    const cold = await time('Cold scan (no cache)', () => new FolderIndex().get([root], null, []));

    // A first scan that writes the cache (the session that started cold).
    await time('Seed scan (writes cache)', () => new FolderIndex({ cacheFile }).get([root], null, []));

    // A fresh session with the persisted facts: load + revalidate.
    const around = new FolderIndex({ cacheFile });
    const cached = await time('Cold with cache (fresh session)', () => around.get([root], null, []));
    await time('Warm (same instance)', () => around.get([root], null, []));

    console.log(`cold-with-cache / cold: ${(cached / cold).toFixed(3)}x`);
};

benchmark();
