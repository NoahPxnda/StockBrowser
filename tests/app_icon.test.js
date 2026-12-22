const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file));

test('app branding ships a multi-size Windows icon and wires window and installer', () => {
    const main = read('plugin/main.js').toString();
    assert.match(main, /icon: (?:nativeImage\.createFromPath\()?path\.join\(__dirname, 'img', 'app\.ico'\)/);
    const installer = read('installer/StockBrowser.iss').toString();
    assert.match(installer, /SetupIconFile=\{#SourceDir\}\\img\\app\.ico/);
    assert.match(installer, /UninstallDisplayIcon=\{app\}\\img\\app\.ico/);
    assert.match(installer, /Source: "\{#SourceDir\}\\\*";.*recursesubdirs/);
    const png = read('plugin/img/app.png');
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.equal(png.readUInt32BE(16), 256);
    assert.equal(png.readUInt32BE(20), 256);
    assert.equal(png[25], 6, 'PNG has an alpha channel');
    const ico = read('plugin/img/app.ico');
    assert.equal(ico.readUInt16LE(0), 0);
    assert.equal(ico.readUInt16LE(2), 1);
    const sizes = [];
    for (let i = 0; i < ico.readUInt16LE(4); i++) {
        const entry = 6 + i * 16;
        const size = ico[entry] || 256;
        sizes.push(size);
        assert.equal(ico[entry + 1] || 256, size);
        const length = ico.readUInt32LE(entry + 8), offset = ico.readUInt32LE(entry + 12);
        assert.ok(length > 0 && offset + length <= ico.length, 'icon image is within the file');
        assert.equal(ico.subarray(offset + 1, offset + 4).toString(), 'PNG');
        assert.equal(ico.readUInt32BE(offset + 16), size);
        assert.equal(ico.readUInt32BE(offset + 20), size);
    }
    assert.deepEqual(sizes, [16, 20, 24, 32, 48, 64, 128, 256]);
    assert.match(main, /'img', 'drag\.png'/, 'media drag fallback stays separate');
});

test('the title bar logo has a symbol for every Scope button', () => {
    const html = read('plugin/index.html').toString();
    const tabs = html.slice(html.indexOf('id="scopeTabs"'));
    const scopes = [...tabs.slice(0, tabs.indexOf('</div>')).matchAll(/data-scope="([^"]+)"/g)].map(m => m[1]);
    assert.equal(scopes.length, 4);
    const logo = html.match(/<svg class="logo"[\s\S]*?<\/svg>/)?.[0] || '';
    assert.deepEqual([...logo.matchAll(/data-logo="([^"]+)"/g)].map(m => m[1]), scopes);
    const css = read('plugin/css/app.css').toString();
    for (const s of scopes) assert.ok(css.includes(`html.page-colors[data-page-scope="${s}"] .logo [data-logo="${s}"]`), s);
});
