// Export / import of the whole configuration as one JSON file (Settings → General → Backup).
const { DEFAULTS } = require('./settings');

const ALWAYS_DROPPED = new Set(['aiSpend', 'klipyCustomer']); // this install's ledger and identity
const EXTRA_SECRETS = new Set(['aiKeys', 'freesoundToken', 'freesoundClientId', 'shutterstockSubscription']);
const isSecret = k => /Key$/.test(k) || EXTRA_SECRETS.has(k);

function buildSetup(all, { keys = false } = {}) {
    const settings = {};
    for (const k of Object.keys(DEFAULTS)) {
        if (!(k in all) || ALWAYS_DROPPED.has(k) || (!keys && isSecret(k))) continue;
        settings[k] = all[k];
    }
    return { app: 'StockBrowser', format: 1, exported: new Date().toISOString(), settings };
}

function readSetup(text) {
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('That file is not a valid setup file.'); }
    if (!data || data.app !== 'StockBrowser' || typeof data.settings !== 'object' || !data.settings) throw new Error('That file is not a Stock Browser setup file.');
    const patch = {};
    for (const [k, v] of Object.entries(data.settings)) if (k in DEFAULTS && !ALWAYS_DROPPED.has(k)) patch[k] = v;
    return patch;
}

module.exports = { buildSetup, readSetup };
