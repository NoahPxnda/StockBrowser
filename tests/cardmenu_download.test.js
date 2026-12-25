const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function menuFor(item, inPanel = false) {
    const source = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8').replace(/\r\n/g, '\n');
    const start = source.indexOf('    function openCardMenu(');
    let shown;
    const calls = [];
    const context = { state: { site: 'all', settings: {}, resolve: { connected: false } }, mi: (label, run, opts = {}) => ({ label, run, ...opts }),
        h: () => ({ sep: true }), showMenu: (e, ...items) => { shown = items.filter(Boolean); }, doAction: (...args) => calls.push(args),
        collectionMenuItems: () => [] };
    vm.createContext(context);
    vm.runInContext(source.slice(start, source.indexOf('    // Right-click on a YouTube playlist card', start)), context);
    context.openCardMenu({ target: { closest: () => (inPanel ? {} : null) } }, item);
    return { labels: shown.map(x => x.label), download: shown.find(x => x.label === 'Download only'), calls };
}

test('card menu: Download only sits below Media Pool only and works without Resolve', () => {
    for (const [item, inPanel] of [[{ key: 'a', kind: 'video' }, false], [{ key: 'a', kind: 'audio' }, true]]) {
        const m = menuFor(item, inPanel);
        assert.equal(m.labels[m.labels.indexOf('Media Pool only') + 1], 'Download only');
        assert.ok(!m.download.disabled);
        m.download.run();
        assert.deepEqual(m.calls, [['download', 'a']]);
    }
});

test('card menu: Download only is off once downloaded and absent for own files', () => {
    assert.equal(menuFor({ key: 'a', kind: 'video', downloaded: '1080p' }).download.disabled, true);
    assert.equal(menuFor({ key: 'a', kind: 'video', source: 'folders' }).download, undefined);
});
