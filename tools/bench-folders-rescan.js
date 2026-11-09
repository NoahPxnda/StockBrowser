const fs = require('fs');
const path = require('path');
const { FolderIndex } = require('../plugin/core/sources/folders');
const { tempDir } = require('../tests/helpers');

const MAX_FILES = 400;
const NUM_DIRS = 40;
const generateDirs = (base) => {
    for (let i = 0; i < NUM_DIRS; i++) {
        const dirPath = path.join(base, `Dir${i}`);
        fs.mkdirSync(dirPath, { recursive: true });
        for (let j = 0; j < MAX_FILES; j++) {
            fs.writeFileSync(path.join(dirPath, `File${j}.mp4`), 'video data');
        }
    }
};

const benchmark = async () => {
    const root = tempDir();
    generateDirs(root);
    const index = new FolderIndex({ withTimes: true });

    // Cold scan
    console.time('Cold Scan');
    await index.get([root], null, []);
    console.timeEnd('Cold Scan');

    // Dirty rescan
    console.time('Dirty Rescan');
    await index.get([root], null, []);
    console.timeEnd('Dirty Rescan');

    // Warm scan
    console.time('Warm Scan');
    await index.get([root], null, []);
    console.timeEnd('Warm Scan');
};

benchmark();
