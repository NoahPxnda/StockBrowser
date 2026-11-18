const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture } = require('./library_setup_guide_fixture');
const Routes = require('../plugin/js/orgroutes');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const item = (key, division, extra = {}) => ({ key, division, ...extra });

// Every launch point resolves to one guide entry with an exact caller, pool, target and mode.
const matrix = [
    ['Settings setup', () => Routes.setup('settings'), { caller: 'settings' }],
    ['Library toolbar', () => Routes.setup('library'), { caller: 'library' }],
    ['group menu', () => Routes.group(item('g', 'music', { group: { id: 'g1', stable: true } })), { caller: 'library', target: { division: 'music', groupId: 'g1' } }],
    ['selected files', () => Routes.files([item('a', 'sfx'), item('b', 'sfx')]), { caller: 'library', target: { division: 'sfx', assetKeys: ['a', 'b'] } }],
    ['album details', () => Routes.albums('settings'), { caller: 'settings', target: { division: 'music' } }],
    ['palette album details', () => Routes.albums('library'), { caller: 'library', target: { division: 'music' } }],
    ['reset one media', () => Routes.reset('texture'), { caller: 'library', pool: 'texture', reset: true }],
    ['reset whole library', () => Routes.reset(''), { caller: 'library' }],
];
for (const developer of [false, true]) for (const [name, route, expected] of matrix) {
    test(`${name} opens the shared guide with exact scope (developer ${developer ? 'on' : 'off'})`, () => assert.deepEqual(route(developer), expected));
}

test('mixed or unstable selections never widen the review', () => {
    assert.throws(() => Routes.files([item('a', 'video'), item('b', 'music')]), /one media/i);
    assert.throws(() => Routes.files([]), /one media/i);
    assert.deepEqual(Routes.group(item('g', 'music', { group: { id: 'x', stable: false } })).target, { division: 'music', assetKeys: ['g'] });
});

test('reset route shows the exact-scope confirmation and dispatches nothing', async () => {
    const f = fixture();
    await f.controller.enter({ pool: 'music', reset: true });
    assert.match(f.text(), /Reset organisation|Existing organisation/);
    assert.ok(f.descendants().some(n => n.attrs['data-control'] === 'reset-confirm'));
    assert.equal(f.calls.some(c => c[0] === 'apply' || c[0] === 'start'), false);
    assert.ok(f.calls.some(c => c[0] === 'preview' && c[1].mode === 'remove' && c[1].scope === 'music'));
});

test('legacy organisation frontend is absent from markup, styles and scripts', () => {
    const html = read('plugin/index.html'), css = read('plugin/css/app.css'), app = read('plugin/js/app.js'), settings = read('plugin/js/settings.js'), setup = read('plugin/js/librarysetup.js');
    for (const id of ['orgDlg', 'reorganizeDlg', 'setupDock', 'aiAskBox', 'welcomeAdvancedReview', 'welcomeAdvancedSettings', 'setupJobs', 'welcomeMedia', 'welcomeAi'])
        assert.equal(html.includes(`id="${id}"`), false, 'markup ' + id);
    assert.ok(html.includes('id="organizationGuideDlg"'));
    for (const text of ['#orgDlg', '#reorganizeDlg', '.setup-dock', '#aiAskBox', '#welcomeStep-first [', '.ask-prop'])
        assert.equal(css.includes(text), false, 'style ' + text);
    for (const text of ['organizeFolders', 'renderOrgPlan', 'renderOrganizationReset', 'orgStep', '#orgDlg', '#reorganizeDlg', '#setupDock', 'welcomeAdvancedReview', 'orgExperiment'])
        assert.equal(app.includes(text), false, 'app ' + text);
    for (const text of ['aiAskBox', 'sendAsk', 'proposalCard', 'aiAskSend', 'paintWelcomeAi'])
        assert.equal(settings.includes(text), false, 'settings ' + text);
    assert.equal(setup.includes('setupDock'), false);
});


test('every plain setup route opens the simple Choose screen with no guided review markup', async () => {
    for (const caller of ['settings', 'library']) {
        const f = fixture();
        await f.controller.enter(Routes.setup(caller));
        assert.ok(f.find('simple-media-video'), caller + ' opens simple Choose');
        assert.equal(f.descendants().some(n => /(rail|rail-entry|flow-toggle)/.test(n.attrs.class || '')), false, caller + ' has no guided rail or mode toggle');
    }
});
