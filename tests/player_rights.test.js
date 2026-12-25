const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function playerFacts(item) {
    const nodes = new Map();
    const $ = selector => {
        if (selector === '#pFacts .about') return null;
        if (!nodes.has(selector)) nodes.set(selector, {
            children: [], firstChild: { style: {} }, addEventListener() {},
            replaceChildren(...children) { this.children = children; },
            append(...children) { this.children.push(...children); },
        });
        return nodes.get(selector);
    };
    const h = (tag, attrs, ...children) => ({ tag, ...attrs, children });
    const context = { window: {}, document: { addEventListener() {} } };
    vm.runInNewContext(fs.readFileSync(require.resolve('../plugin/js/player.js'), 'utf8'), context);
    const player = context.window.StockPlayer({
        $, h, state: { items: [item], playerIndex: 0, resolve: { connected: false }, busy: new Map() },
        SITE_LABEL: { folders: 'Folders', pexels: 'Pexels', freesound: 'Freesound' },
        playerTotal: () => 1, cardTitle: value => value.title, hasSound: () => false, canConvert: () => false,
    });
    player.paintPlayer();
    const children = $('#pFacts').children;
    return Object.fromEntries(children.flatMap((node, index) => index % 2 ? [] : [[node.text, children[index + 1]]]));
}

test('local PNG and WAV previews without license metadata show unknown rights and credit', () => {
    for (const [kind, ext] of [['image', 'png'], ['audio', 'wav']]) {
        for (const terms of [{}, { license: 'Your file', nc: false, credit: false }]) {
            const facts = playerFacts({ key: 'folders:file', source: 'folders', kind, localFile: `fixture.${ext}`, ...terms });
            assert.equal(facts.License.children[1], 'Check the rights yourself', ext);
            assert.equal(facts.License.children[0].style, 'background: var(--warn)', ext);
            assert.equal(facts.Credit.text, 'Unknown', ext);
        }
    }
});

test('stock previews and local files with explicit terms retain their license and credit', () => {
    for (const source of ['pexels', 'folders']) {
        const facts = playerFacts({ key: 'stock:file', source, kind: 'image', localFile: 'fixture.png', license: 'Pexels License', credit: false });
        assert.equal(facts.License.children[1], 'Commercial OK');
        assert.equal(facts.License.children[0].style, 'background: var(--ok)');
        assert.equal(facts.Credit.text, 'Not required');
    }
    const restricted = playerFacts({ source: 'freesound', kind: 'audio', license: 'CC BY-NC', nc: true, credit: true });
    assert.equal(restricted.License.children[1], 'Not for commercial use');
    assert.equal(restricted.Credit.text, 'Required');
    const unknown = playerFacts({ source: 'link', kind: 'video', rightsUnknown: true });
    assert.equal(unknown.License.children[1], 'Check the rights yourself');
    assert.equal(unknown.Credit.text, 'Unknown');
});
