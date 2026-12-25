const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const app = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
const between = (from, to) => app.slice(app.indexOf(from), app.indexOf(to, app.indexOf(from)));

function renderer({ searched = false, view = 'list', count = 1 } = {}) {
    const observed = [], elements = new Map();
    const files = Array.from({ length: count }, (_, i) => ({ key: `file:${i}`, title: `Frame ${i}`, kind: 'image', source: 'folders' }));
    const listing = { path: '/media', crumb: [{ name: 'Media', path: '/media' }], tree: [{}], subs: [], files, total: count, matches: count, searched };
    const ui = { view, open: [] };
    const state = { site: 'disk', reqId: 1, page: 1, query: 'Frame', items: [] };
    const $ = selector => {
        if (!elements.has(selector)) elements.set(selector, { hidden: false, innerHTML: '', children: [],
            replaceChildren(...children) { this.children = children; },
            append(...children) { this.children.push(...children); },
            querySelectorAll() { return this.innerHTML.includes('pending') ? [{ dataset: { key: 'file:0' } }] : []; } });
        return elements.get(selector);
    };
    const context = { $, state, disk: { view: listing }, diskUi: () => ui, forgetGoneFolders() {}, esc: String,
        basket: { items: new Map([['file:picked', {}]]) }, fileUrl: p => `file://${p}`, fmtDuration: () => '', fmtDiskSize: () => '', fmtDay: () => '',
        sortedFiles: f => f, sortedSubs: s => s, isPinned: () => false, PIN_SVG: () => '',
        plural: (n, noun) => `${n} ${noun}s`, thumbObserver: { observe: row => observed.push(row), unobserve() {} },
        StockLoadMore: require('../plugin/core/loadmore'), readyGen: 1,
        diskCalls: () => [{ args: {}, run: async () => listing }], rowOf: () => null,
        keepPage() {}, answerOf() {}, structuredClone, cardFor: f => ({ card: f.key }),
        paintDiskChrome: () => context.paintDiskTop(), paintLegend() {}, paintLibView() {}, watchMore() {}, paintStar() {},
    };
    vm.runInNewContext(between('    function fileRowHtml(', '    // Rows the tree shows:') +
        between('    async function paintDisk(', '    const repaintDisk =') +
        '\nthis.fileRowHtml = fileRowHtml; this.paintDiskTop = paintDiskTop; this.paintDisk = paintDisk;', context);
    return { context, $, observed, state, files, ui };
}

test('Folders rows use cached local thumbnails and queue missing image thumbnails', () => {
    const { context, $, observed, files } = renderer();
    assert.match(context.fileRowHtml({ ...files[0], localThumb: '/cache/frame.png' }), /src="file:\/\/\/cache\/frame.png"/);
    assert.match(context.fileRowHtml(files[0]), /<img[^>]*class="pending"/);
    assert.doesNotMatch(context.fileRowHtml({ ...files[0], kind: 'audio' }), /<img/);
    assert.match(context.fileRowHtml({ ...files[0], key: 'file:picked' }), /class="fr file picked"/);
    context.paintDiskTop();
    assert.match($('#diskTop').innerHTML, /class="fr file"/);
    assert.equal(observed.length, 1);
});

test('Folders search honors List through paging, Tiles, and clearing the search', async () => {
    const { context, $, state, ui } = renderer({ searched: true, count: 121 });
    await context.paintDisk(1);
    assert.equal($('#grid').children.length, 0);
    assert.equal(($('#diskTop').innerHTML.match(/class="fr file"/g) || []).length, 120);
    state.page = 2;
    await context.paintDisk(1, true);
    assert.equal(($('#diskTop').innerHTML.match(/class="fr file"/g) || []).length, 121);
    assert.equal(state.hasMore, false);
    ui.view = 'grid';
    await context.paintDisk(1);
    assert.equal($('#grid').children.length, 121);
    assert.doesNotMatch($('#diskTop').innerHTML, /class="fr file"/);
    ui.view = 'list'; context.disk.view.searched = false;
    await context.paintDisk(1);
    assert.equal($('#grid').children.length, 0);
    assert.equal(($('#diskTop').innerHTML.match(/class="fr file"/g) || []).length, 121);
});
