const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Nav = require('../plugin/core/menunav');

const root = path.join(__dirname, '..', 'plugin');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'css', 'app.css'), 'utf8');
const js = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
const header = html.slice(html.indexOf('<header class="top">'), html.indexOf('</header>'));

test('menunav step', () => {
    assert.strictEqual(Nav.step(5, 4, 'ArrowDown'), 0);
    assert.strictEqual(Nav.step(5, 0, 'ArrowUp'), 4);
    assert.strictEqual(Nav.step(5, -1, 'ArrowDown'), 0);
    assert.strictEqual(Nav.step(5, 3, 'Home'), 0);
    assert.strictEqual(Nav.step(5, 1, 'End'), 4);
    assert.strictEqual(Nav.step(5, 2, 'ArrowRight', 'h'), 3);
    assert.strictEqual(Nav.step(5, 2, 'ArrowRight'), -1);
    assert.strictEqual(Nav.step(0, 0, 'ArrowDown'), -1);
    assert.strictEqual(Nav.step(5, 2, 'a'), -1);
});

test('header markup: order, volume menu, dot, types', () => {
    // Graphite header (chunk 216): scopes, type tabs, search, then volume, pin, Resolve dot, settings.
    const order = ['id="scopeTabs"', 'id="kindChips"', 'id="q"', 'id="muteBtn"', 'id="soundMenu"', 'id="pinBtn"', 'id="resolveDot"', 'id="settingsBtn"'].map(k => header.indexOf(k));
    assert.ok(order.every(i => i >= 0));
    assert.deepStrictEqual([...order].sort((a, b) => a - b), order);
    assert.ok(!header.includes('id="soundBtn"') && !header.includes('id="moreMenuBtn"'));
    // The second row (sites, Filters, Sort, Size) sits under the header, before the results.
    const bar = html.slice(html.indexOf('id="resultsBar"'), html.indexOf('<main'));
    for (const id of ['siteTabs', 'filtersBtn', 'sortBtn', 'sizeBtn']) assert.ok(bar.includes('id="' + id + '"'), id);
    const scopes = [...header.matchAll(/data-scope="(\w+)"/g)].map(m => m[1]);
    assert.deepStrictEqual(scopes, ['online', 'folders', 'disk', 'collections']);
    for (const k of ['all', 'video', 'image', 'texture', 'gif', 'audio', 'music']) assert.ok(header.includes(`data-kind="${k}"`), k);
    for (const b of header.match(/<button\b[^>]*>/g)) assert.match(b, /\btype=/, b);
});

test('status bar gone', () => {
    assert.ok(!html.includes('class="statusbar"') && !html.includes('id="resolveStatus"'));
    const slot = html.slice(html.indexOf('id="noticeSlot"'), html.indexOf('id="collBar"'));
    assert.ok(slot.includes('id="resolveNotice"'));
    const bar = html.slice(html.indexOf('id="resultsBar"'), html.indexOf('<main'));
    assert.ok(bar.includes('id="sortBtn"') && bar.includes('id="sizeBtn"') && html.includes('id="filtersPanel"'));
    assert.ok(html.indexOf('core/menunav.js') > 0 && html.indexOf('core/menunav.js') < html.indexOf('js/app.js'));
});

test('tokens', () => {
    const root1 = css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {')));
    ['--s1: 4px', '--s2: 8px', '--s3: 12px', '--s4: 16px', '--s5: 20px', '--s6: 24px', '--r-sm:', '--r-ctl:', '--r-card:', '--r-dlg:', '--r-pill: 13px', '--pill-h: 26px'].forEach(t => assert.ok(root1.includes(t), t));
    assert.ok(!/--radius\b/.test(css));
    assert.ok(!/\.statusbar|\.resolve-status|\.chips\b/.test(css));
});

test('radius guard', () => {
    const bad = [];
    let ok = 0;
    css.split('\n').forEach((l, i) => {
        const m = l.match(/border-radius:\s*([^;}]*)/);
        if (!m) return;
        if (l.includes('/* r-ok */')) { ok++; return; }
        const val = m[1].trim().replace(/calc\(var\(--r(-[a-z]+)?\) [-+] \d+px\)/g, 'var(--r-x)');
        if (!val.split(/\s+/).every(v => /^(0|50%|999px|inherit|[1-5]px)$/.test(v) || /^var\(--r(-[a-z]+)?\)$/.test(v))) bad.push(`${i + 1}: ${m[1]}`);
    });
    assert.deepStrictEqual(bad, []);
    assert.ok(ok <= 3);
});

test('spacing guard on layout shells', () => {
    const rule = sel => {
        const i = css.indexOf('\n' + sel + ' {');
        assert.ok(i >= 0, sel);
        return css.slice(i, css.indexOf('}', i));
    };
    const sels = ['main', '.notice', '.coll-bar', '.list-bar', '.settings header, .settings footer', '.settings section'];
    for (const sel of sels) {
        for (const m of rule(sel).matchAll(/(?:^|[\s;{])(?:padding|gap)\s*:\s*([^;}]*)/g)) {
            assert.ok(m[1].trim().split(/\s+/).every(v => v === '0' || /^var\(--s\d\)$/.test(v)), `${sel}: ${m[1]}`);
        }
    }
});

test('zoom boundary stays CSS only', () => {
    assert.ok((css.match(/@media \(max-width: 640px\)/g) || []).length <= 1);
    assert.ok(!/matchMedia\([^)]*640/.test(js));
    assert.ok(!/setZoomFactor|--ui-scale/.test(css + js));
});
