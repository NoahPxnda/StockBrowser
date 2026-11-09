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

test('header markup: order, menu, dot, types', () => {
    const order = ['id="scopeTabs"', 'id="scopeSelect"', 'id="q"', 'id="soundBtn"', 'id="moreMenuBtn"', 'id="settingsBtn"', 'id="kindChips"'].map(k => header.indexOf(k));
    assert.ok(order.every(i => i >= 0));
    assert.deepStrictEqual([...order].sort((a, b) => a - b), order);
    assert.ok(header.indexOf('id="scopeTabs"') < header.indexOf('<form'));
    // The site selector sits in the filter row (below the header), not in the header itself.
    assert.ok(html.indexOf('id="siteBtn"') > html.indexOf('</header>'));
    assert.match(html, /id="siteTabs"[^>]*role="menu"|role="menu"[^>]*id="siteTabs"/);
    assert.match(html, /id="siteBtn"[^>]*data-menu="siteTabs"/);
    const s = header.indexOf('id="settingsBtn"');
    const dot = header.indexOf('id="resolveDot"');
    assert.ok(dot > s && dot < header.indexOf('</button>', s));
    const scopes = [...header.matchAll(/data-scope="(\w+)"/g)].map(m => m[1]);
    const opts = [...header.slice(header.indexOf('id="scopeSelect"')).matchAll(/<option value="(\w+)"/g)].map(m => m[1]).slice(0, scopes.length);
    assert.deepStrictEqual(opts, scopes);
    for (const k of ['all', 'video', 'image', 'texture', 'gif', 'audio', 'music']) assert.ok(header.includes(`data-kind="${k}"`), k);
    for (const b of header.match(/<button\b[^>]*>/g)) assert.match(b, /\btype=/, b);
});

test('status bar gone', () => {
    assert.ok(!html.includes('class="statusbar"') && !html.includes('id="resolveStatus"'));
    const slot = html.slice(html.indexOf('id="noticeSlot"'), html.indexOf('id="collBar"'));
    assert.ok(slot.includes('id="resolveNotice"'));
    assert.match(html.slice(html.indexOf('</header>') + 9).trimStart(), /^<div[^>]*id="pillBar"|^<div class="pill-bar" id="pillBar"/);
    assert.ok(html.indexOf('core/menunav.js') > 0 && html.indexOf('core/menunav.js') < html.indexOf('js/app.js'));
});

test('tokens', () => {
    const root1 = css.slice(0, css.indexOf('}'));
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
        const val = m[1].trim().replace(/calc\(var\(--r-[a-z]+\) - \d+px\)/g, 'var(--r-x)');
        if (!val.split(/\s+/).every(v => /^(0|50%|999px|inherit)$/.test(v) || /^var\(--r-[a-z]+\)$/.test(v))) bad.push(`${i + 1}: ${m[1]}`);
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
    const sels = ['.top', '.hdr-row', '.searchbar', '.controls', '.pill-bar', '.results-bar', 'main', '.notice', '.coll-bar', '.list-bar', '.filters-panel', '.settings header, .settings footer', '.settings section'];
    for (const sel of sels) {
        for (const m of rule(sel).matchAll(/(?:^|[\s;{])(?:padding|gap)\s*:\s*([^;}]*)/g)) {
            assert.ok(m[1].trim().split(/\s+/).every(v => v === '0' || /^var\(--s\d\)$/.test(v)), `${sel}: ${m[1]}`);
        }
    }
});

test('zoom boundary stays CSS only', () => {
    assert.strictEqual((css.match(/@media \(max-width: 640px\)/g) || []).length, 1);
    assert.ok(!/matchMedia\([^)]*640/.test(js));
    assert.ok(!/setZoomFactor|--ui-scale/.test(css + js));
});
