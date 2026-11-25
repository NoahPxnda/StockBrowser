const fs = require('fs');

// shell.openPath on a file launches it, so only a real folder may be handed to the OS opener.
async function folderToOpen(p) {
    const stat = await fs.promises.stat(p).catch(() => null);
    if (!stat || !stat.isDirectory()) throw new Error('That is not a folder.');
    return p;
}

module.exports = { folderToOpen };
