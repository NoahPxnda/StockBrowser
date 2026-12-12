const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const A = require('../plugin/core/appearance');
const { apply } = require('../plugin/core/editlocal');

// Run the real edit-card builder, cardFor and shared count formatter with a minimal DOM.
function cards(settings, items) {
    const vm = require('node:vm');
    class Element {
        constructor(tag, attrs = {}, children = []) {
            this.tagName = tag; this.attrs = attrs; this.children = children.flat().filter(Boolean); this.dataset = {};
            this.style = { setProperty() {} }; this.hidden = !!attrs.hidden;
            this.classList = { add() {}, toggle() {}, remove() {} };
        }
        append(...children) { this.children.push(...children); }
        replaceChildren(...children) { this.children = children; }
        prepend(...children) { this.children.unshift(...children); }
        addEventListener() {}
        setAttribute(key, value) { this.attrs[key] = value; }
        querySelector(selector) {
            const matches = el => selector.startsWith('.') ? String(el.attrs?.class || '').split(' ').includes(selector.slice(1))
                : selector === 'img.thumb' ? el.tagName === 'img' && String(el.attrs.class).includes('thumb')
                : selector === 'img' ? el.tagName === 'img' : false;
            for (const child of this.children) if (child instanceof Element) { if (matches(child)) return child; const nested = child.querySelector(selector); if (nested) return nested; }
            return null;
        }
    }
    const noop = () => {};
    const context = { editMode: true, window: { StockAppearance: A }, state: { settings, items, site: 'library' }, inlineCache: new Map(), groupSel: new Set(), basket: { items: new Map() }, listView: null,
        h: (tag, attrs, ...children) => new Element(tag, attrs, children), aheadImg: attrs => new Element('img', attrs, []), fileUrl: src => 'file://' + src, icon: name => new Element('svg', { name }),
        groupName: item => item.group.type, groupWord: item => item.group.type,
        cardTitle: item => item.title, isFolderGroup: () => true,
        galleriesOn: () => false, albumPanel: {}, api: {}, plural: (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`, canMark: () => false, editEligible: () => false, canConvert: () => false, tagRow: noop, paintFlags: noop,
        thumbObserver: { observe: noop }, SITE_LABEL: {}, LV: require('../plugin/core/libraryview.js'), inlineOpen: new Set(), marks: new Map(), fmtDuration: String,
    };
    const source = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
    const between = (from, to) => {
        const a = source.indexOf(from), b = source.indexOf(to, a);
        if (a < 0 || b < 0) throw new Error(`app.js marker not found: ${a < 0 ? from : to}`);
        return source.slice(a, b);
    };
    // The card builder calls isMusicAlbum (defined later in app.js): load the real one.
    const musicAlbum = between('    const isMusicAlbum = ', '    function openRandomAlbumSongs(');
    vm.runInNewContext(between('    const listUnit = ', '    function groupPresentationFor(') + between('    function groupPresentationFor(', '    function paintFlags(') + musicAlbum + between('    const coverAsks = ', '    const fmtTrackTime = ') + '\nthis.build = albNode;', context);
    return (item, options) => context.build(item, options);
}

const group = (id, kind, unit, count) => ({ key: id, title: id, kind, source: 'folders',
    thumb: 'data:image/png;base64,', playlist: { folder: kind === 'video' ? 'series' : 'album', unit, count },
    group: { id, role: 'set', type: kind === 'audio' && unit === 'track' ? 'album' : 'pack' } });
const label = card => card.querySelector('.s').attrs.text;

test('edit gallery counts survive create, rename, undo, redo and rebuilding cards', () => {
    const existing = group('Existing', 'image', 'image', 2);
    const view = { items: [existing], inline: {}, tray: [{ key: 'photo', title: 'Photo', name: 'photo' }] };
    const created = apply(view, { edit: { action: 'create', keys: ['photo'], label: 'New gallery' } },
        // Local creation supplies a temporary track unit until the draft reloads.
        { make: (name, count) => group(name, 'image', 'track', count) });
    assert.ok(created);
    const renamed = apply(created.view, { edit: { action: 'rename', keys: ['Existing'], label: 'Renamed' } });
    assert.ok(renamed);
    for (const snapshot of [created.view, renamed.view, renamed.undo, renamed.view, JSON.parse(JSON.stringify(renamed.view))]) {
        const build = cards({}, snapshot.items);
        for (const item of snapshot.items) {
            const card = build(item);
            assert.equal(label(card), item.playlist.count === 1 ? '1 image' : '2 images');
            assert.equal(card.querySelector('.t').attrs.text, item.title);
            assert.equal(card.attrs['data-key'], item.key);
            assert.equal(card.querySelector('.cover') !== null, true);
        }
    }
});

test('edit cards retain music, sound and video units and blank zero counts', () => {
    const build = cards({}, []);
    for (const [kind, unit] of [['audio', 'track'], ['audio', 'sound'], ['video', 'video'], ['image', 'image']]) {
        for (const count of [0, 1, 3]) {
            assert.equal(label(build(group(unit, kind, unit, count))), count ? count + ' ' + unit + (count === 1 ? '' : 's') : '');
        }
    }
});
