const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const app = read('plugin/js/app.js');
const css = read('plugin/css/app.css');
const main = read('plugin/main.js');

// One top-level panel helper, evaluated on its own so its behaviour can be checked.
const helper = (name, deps = {}) => {
    const at = app.indexOf(`    const ${name} = `);
    assert.notEqual(at, -1, `${name} is missing`);
    const source = app.slice(at, app.indexOf('\n    };', at) + 7);
    return new Function(...Object.keys(deps), `${source}\nreturn ${name};`)(...Object.values(deps));
};

test('a card focused by closing the player shows its overlay only on hover', () => {
    assert.match(css, /\.vcard:is\(:hover, :focus-within:not\(\.quiet-focus\)\) \.hovacts/);
    assert.match(css, /\.vcard:is\(:hover, :focus-within:not\(\.quiet-focus\)\) \.badge\.facts-tip/);
    assert.doesNotMatch(css, /\.(vcard|card):focus-within(?!:not\(\.quiet-focus\))|:is\(:hover, :focus-within\)/);
});

test('your own files get no licence dot and no legend entry', () => {
    assert.match(app, /item\.source === 'folders' \? \[\] : \[h\('span', \{ class: 'lic'/);
    assert.match(app, /state\.items\.filter\(i => !i\.playlist && !i\.inlineOf && i\.source !== 'folders'\)/);
});

test('long section rows wrap instead of leaving the window', () => {
    assert.match(css, /\n\.sec \{[^}]*max-width: 100%/);
    assert.match(css, /\n\.sec-row \{[^}]*flex-wrap: wrap/);
});

test('a library media tab without files is greyed', () => {
    const emptyTab = helper('emptyTab');
    const divisions = { video: [{ files: [{}] }], texture: [{ files: [] }], sfx: [{ files: [{}] }], gif: [], image: [] };
    assert.equal(emptyTab(divisions, 'video'), false);
    assert.equal(emptyTab(divisions, 'audio'), false);
    assert.equal(emptyTab(divisions, 'texture'), true);
    assert.equal(emptyTab(divisions, 'gif'), true);
    // Textures shown under Image keep the Image tab lit.
    assert.equal(emptyTab({ image: [], texture: [{ files: [{}] }] }, 'image', ['texture']), false);
    assert.match(css, /\.kinds button\.no-files/);
});

test('texture cards without pixel sizes name the largest download quality', () => {
    const h = (tag, props) => props;
    const imageFacts = helper('imageFacts', { h });
    const tex = { kind: 'image', texture: true, width: 0, height: 0, variants: [{ quality: '2k' }, { quality: '8k' }, { quality: '4k' }] };
    assert.equal(imageFacts(tex)[0].text, '8K');
    assert.equal(imageFacts({ kind: 'image', width: 800, height: 600, format: 'jpg' })[0].text, '800 × 600 · JPG');
    assert.deepEqual(imageFacts({ ...tex, variants: [] }), []);
    assert.match(main, /variants: a\.variants, lazy: false/);
});

test('a result from a site with previews off gets a placeholder, not an empty waveform', () => {
    assert.match(app, /classList\.add\('no-preview'\)/);
    assert.match(app, /classList\.contains\('no-preview'\)/);
    assert.match(css, /\.media\.no-preview canvas\.wave \{ visibility: hidden/);
});

test('GPUOpen MatLib spheres are clipped to the ball', () => {
    assert.match(css, /\.src-matlib[^{]*\{[^}]*clip-path: circle\(/);
});
