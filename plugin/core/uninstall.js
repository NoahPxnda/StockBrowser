// Settings → Uninstall: reuses the installer's own uninstaller (Inno Setup's unins000.exe in the panel folder).
// It removes only the panel folder; settings, keys, history and the library live elsewhere and stay.
const fs = require('fs');
const path = require('path');

// The newest unins###.exe next to the panel, or null (dev checkout or a copied/portable panel).
function findUninstaller(dir) {
    let names;
    try { names = fs.readdirSync(dir); } catch { return null; }
    const exe = names.filter(n => /^unins\d{3}\.exe$/i.test(n)).sort().pop();
    return exe ? path.join(dir, exe) : null;
}

function uninstallMessage({ libraryDir, dataDir }) {
    return 'DaVinci Stock Browser closes and Windows removes the panel (it may ask for permission).\n\n'
        + `Kept: your settings, API keys, library index, tags and history (${dataDir}) and your downloads and converted files (${libraryDir}).\n\n`
        + 'Installing DaVinci Stock Browser again brings everything back.';
}

module.exports = { findUninstaller, uninstallMessage };
