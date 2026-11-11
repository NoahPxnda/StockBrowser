const test = require('node:test');
const assert = require('node:assert/strict');
const { STEPS, DOTS, nextStep, prevStep, replayView, keyHowTo, firstButton, miniTabs } = require('../plugin/js/welcome.js');

test('step order and dots', () => {
    assert.deepEqual(STEPS.map(s => s.id), ['welcome', 'searching', 'sites', 'credits', 'folders', 'grouping', 'organizing', 'organize', 'ai', 'first', 'covers', 'tagging', 'ready']);
    assert.equal(DOTS, 6);
    assert.deepEqual(STEPS.map(s => s.dot), [0, 1, 2, 3, 4, 5, 5, 5, 5, 5, 5, 5, 5]);
});

const id = i => STEPS[i].id, at = n => STEPS.findIndex(s => s.id === n);

test('organize choice branches', () => {
    assert.equal(id(nextStep(at('organize'), 'ai')), 'ai');
    assert.equal(id(nextStep(at('ai'), 'ai')), 'first');
    assert.equal(id(nextStep(at('first'), 'ai')), 'covers');
    assert.equal(id(nextStep(at('covers'), 'ai')), 'tagging');
    assert.equal(id(nextStep(at('tagging'), 'ai')), 'ready');
    assert.equal(id(nextStep(at('organize'), 'folders')), 'first');
    assert.equal(id(nextStep(at('first'), 'folders')), 'covers');
    assert.equal(id(nextStep(at('organize'), 'later')), 'tagging');
    assert.equal(id(prevStep(at('tagging'), 'later')), 'organize');
    assert.equal(id(prevStep(at('tagging'), 'ai')), 'covers');
    assert.equal(id(prevStep(at('covers'), 'ai')), 'first');
    assert.equal(id(prevStep(at('first'), 'ai')), 'ai');
    assert.equal(id(prevStep(at('covers'), 'folders')), 'first');
    assert.equal(id(prevStep(at('first'), 'folders')), 'organize');
    assert.equal(id(prevStep(at('ai'), 'ai')), 'organize');
});

test('nextStep and prevStep stay within bounds', () => {
    assert.equal(nextStep(0), 1);
    assert.equal(nextStep(STEPS.length - 1), STEPS.length - 1);
    assert.equal(prevStep(3), 2);
    assert.equal(prevStep(0), 0);
});

test('tagging step only binds existing settings', () => {
    const fs = require('node:fs'), path = require('node:path');
    const html = fs.readFileSync(path.join(__dirname, '../plugin/index.html'), 'utf8');
    const i = html.indexOf('id="welcomeStep-tagging"');
    assert.ok(i > 0);
    const j = html.indexOf('class="wstep"', i);
    const names = [...html.slice(i, j < 0 ? undefined : j).matchAll(/name="(\w+)"/g)].map(m => m[1]);
    assert.ok(names.length >= 4);
    const defaults = require('../plugin/core/settings.js');
    for (const n of names) assert.ok(n in (defaults.DEFAULTS || defaults.defaults || defaults), n);
});

test('replayView reflects current settings without changing them', () => {
    const settings = { disabledSources: ['nasa'], pexelsKey: 'abc', localFolders: ['D:/Music'] };
    const sources = [{ name: 'nasa', label: 'NASA' }, { name: 'archive', label: 'Internet Archive' },
        { name: 'pexels', label: 'Pexels', needsKey: true, keySetting: 'pexelsKey' }, { name: 'pixabay', label: 'Pixabay', needsKey: true, keySetting: 'pixabayKey' }];
    const before = JSON.stringify(settings);
    const v = replayView({ settings, sources, keyResults: new Map([['pexels', { ok: true, text: '✓ Works' }]]), tools: { ytdlp: { ok: true, version: '2026.11.01' } } });
    assert.deepEqual(v.free.map(s => [s.name, s.on]), [['nasa', false], ['archive', true]]);
    assert.deepEqual(v.keyed.map(s => [s.name, s.hasKey, s.test]), [['pexels', true, 'works'], ['pixabay', false, 'none']]);
    assert.deepEqual(v.folders, ['D:/Music']);
    assert.deepEqual(v.ytdlp, { found: true, version: '2026.11.01' });
    assert.equal(JSON.stringify(settings), before);
});

test('failed key test is reported and unknown ytdlp is not found', () => {
    const sources = [{ name: 'pexels', label: 'Pexels', needsKey: true, keySetting: 'pexelsKey' }];
    const v = replayView({ settings: { pexelsKey: 'x' }, sources, keyResults: new Map([['pexels', { ok: false, text: '✗ no' }]]), tools: {} });
    assert.equal(v.keyed[0].test, 'fails');
    assert.deepEqual(v.ytdlp, { found: false, version: '' });
});

test('every key site has numbered how-to steps and an https key page', () => {
    for (const site of ['pexels', 'pixabay', 'unsplash', 'flickr', 'smithsonian', 'shutterstock', 'giphy', 'klipy', 'jamendo', 'freesound', 'youtube', 'lastfm']) {
        const k = keyHowTo(site);
        assert.ok(k.steps.length >= 3, site);
        assert.match(k.url, /^https:\/\//, site);
    }
    assert.equal(keyHowTo('nope'), null);
});

test('first step button per phase and mode', () => {
    assert.deepEqual(firstButton('idle', 'ai'), { label: 'Start organizing', disabled: false });
    assert.deepEqual(firstButton('idle', 'folders'), { label: 'Continue', disabled: false });
    assert.deepEqual(firstButton('running', 'ai'), { label: 'Organizing…', disabled: true });
    assert.deepEqual(firstButton('review', 'ai', 3), { label: 'Accept (3)', disabled: false });
    assert.deepEqual(firstButton('review', 'ai', 0), { label: 'Accept (0)', disabled: true });
    assert.deepEqual(firstButton('done', 'ai'), { label: 'Continue', disabled: false });
    assert.deepEqual(firstButton('done', 'folders'), { label: 'Continue', disabled: false });
});

test('miniTabs drops empty divisions and keeps order', () => {
    const g = [{ id: 'a' }];
    assert.deepEqual(miniTabs({ divisions: { sfx: g, video: g, music: [] } }).map(t => t.id), ['video', 'sfx']);
    assert.deepEqual(miniTabs({ divisions: { video: [], music: [], sfx: [] } }), []);
    assert.deepEqual(miniTabs({ divisions: { music: g } }), [{ id: 'music', label: 'Music' }]);
});
