const test = require('node:test');
const assert = require('node:assert');
const { buildSetup, readSetup, LOCAL_ONLY } = require('../plugin/core/setupfile');
const { DEFAULTS } = require('../plugin/core/settings');

const all = () => ({ ...DEFAULTS, pexelsKey: 'P', aiKeys: { openai: 'sk' }, freesoundToken: { access_token: 'x' }, freesoundClientId: 'c',
    shutterstockSubscription: 's', aiSpend: { month: '2026-11' }, klipyCustomer: 'anon', localFolders: ['D:/A'], scanExclude: ['Samples'] });
const SECRETS = ['pexelsKey', 'aiKeys', 'freesoundToken', 'freesoundClientId', 'shutterstockSubscription'];

test('Chunk 84: export without keys drops secrets, ledger and identity', () => {
    const s = buildSetup(all(), { keys: false });
    assert.strictEqual(s.app, 'StockBrowser');
    for (const k of [...SECRETS, 'aiSpend', 'klipyCustomer']) assert.ok(!(k in s.settings), k);
    assert.deepStrictEqual(s.settings.localFolders, ['D:/A']);
    assert.ok(!Object.keys(s.settings).some(k => /Key$/.test(k)));
});

test('Chunk 84: export with keys includes secrets but never ledger or identity', () => {
    const s = buildSetup(all(), { keys: true });
    for (const k of SECRETS) assert.ok(k in s.settings, k);
    assert.ok(!('aiSpend' in s.settings) && !('klipyCustomer' in s.settings));
});

test('Chunk 84: round trip returns the same values; unknown keys dropped', () => {
    const s = buildSetup(all(), { keys: false });
    const want = { ...s.settings }; for (const k of LOCAL_ONLY) delete want[k];
    assert.deepStrictEqual(readSetup(JSON.stringify(s)), want);
    s.settings.bogus = 1;
    assert.ok(!('bogus' in readSetup(JSON.stringify(s))));
});

test('Chunk 84: readSetup rejects bad JSON and foreign files', () => {
    assert.throws(() => readSetup('{nope'), /not a valid/i);
    assert.throws(() => readSetup('{"a":1}'), /Stock Browser/);
});

test('Chunk 128: import never takes programs, feeds, servers or library folder', () => {
    const text = JSON.stringify({ app: 'StockBrowser', settings: { ffmpegPath: 'C:/x.exe', ytdlpPath: 'C:/y.exe', updateFeed: 'http://evil', aiServers: [{}], libraryDir: 'D:/L', soundQuality: 'high' } });
    assert.deepStrictEqual(readSetup(text), { soundQuality: 'high' });
});

test('setup round trip keeps only future preferences, never authorization, paths or active work', () => {
    const preferences = { jobs: ['tags'], divisions: ['image'], future: true };
    const exported = buildSetup({ ...all(), librarySetupChoices: { ...preferences, authorization: 'secret', inventory: [{ key: 'private-path' }] },
        librarySetupJournal: { state: 'running' } });
    assert.deepStrictEqual(exported.settings.librarySetupChoices, preferences);
    assert.deepStrictEqual(readSetup(JSON.stringify(exported)).librarySetupChoices, preferences);
    assert.ok(!JSON.stringify(exported).includes('private-path'));
    assert.ok(!('librarySetupJournal' in exported.settings));
    assert.throws(() => readSetup(JSON.stringify({ app: 'StockBrowser', settings: { librarySetupChoices: { ...preferences, future: 'yes' } } })), /Invalid Library setup/);
});
