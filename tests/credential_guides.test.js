const test = require('node:test');
const assert = require('node:assert/strict');
const Welcome = require('../plugin/js/welcome');
const { sourceInfo } = require('../plugin/core/search');

const h = (tag, attrs, ...children) => ({ tag, attrs, children: children.flat().filter(Boolean) });
const walk = node => [node, ...node.children.filter(x => typeof x === 'object').flatMap(walk)];

test('all runtime credentials have reviewed setup guides', () => {
    const keyed = sourceInfo().filter(s => s.needsKey);
    assert.equal(keyed.length, 15);
    for (const id of keyed.map(s => s.name)) {
        const guide = Welcome.keyHowTo(id);
        assert.ok(guide, id);
        assert.ok(guide.purpose, id);
        assert.ok(guide.credential, id);
        assert.ok(guide.steps.length >= 3, id);
        assert.match(guide.url, /^https:\/\//, id);
        assert.equal(guide.reviewed, '2026-12-18', id);
        const nodes = walk(Welcome.credentialGuide(h, id));
        assert.equal(nodes[0].attrs.class, 'tutorial');
        assert.ok(nodes.some(n => n.tag === 'ol'), id);
        assert.ok(nodes.some(n => n.tag === 'time' && n.attrs.datetime === guide.reviewed), id);
        if (id === 'brave') assert.ok(nodes.some(n => n.tag === 'time' && n.attrs.text === 'Reviewed 18 Dec 2026'));
        assert.ok(!nodes.some(n => ['input', 'details', 'button'].includes(n.tag)), id);
        for (const link of nodes.filter(n => n.tag === 'a')) {
            assert.equal(link.attrs.href, link.attrs['data-href']);
            assert.equal(link.attrs.rel, 'noopener noreferrer');
            assert.ok(link.children.join('').length, id);
        }
    }
});

test('guides state issuance, account and OAuth limits without claiming account access', () => {
    const freesound = Welcome.keyHowTo('freesound');
    assert.match(freesound.steps.join(' '), /Client secret\/Api key/);
    assert.match(freesound.steps.join(' '), /Client ID.*Log in to Freesound/);
    assert.match(freesound.note, /PKCE/);
    const shutterstock = Welcome.keyHowTo('shutterstock').steps.join(' ');
    assert.match(shutterstock, /licenses.create/);
    assert.match(shutterstock, /purchases.view/);
    assert.match(shutterstock, /subscription.*sandbox/i);
});

test('unknown keyed sources keep an accessible official catalog link and unreviewed fallback', () => {
    assert.equal(Welcome.keyHowTo('new-source'), null);
    const source = { name: 'new-source', label: 'New source', keyUrl: 'https://example.org/developers' };
    const nodes = walk(Welcome.credentialGuide(h, source.name, source));
    assert.ok(nodes.some(n => n.tag === 'a' && n.attrs.href === source.keyUrl));
    assert.ok(nodes.some(n => n.attrs.text === 'Setup not reviewed'));
    assert.ok(!nodes.some(n => n.tag === 'time'));
    assert.equal(Welcome.credentialGuide(h, 'missing'), null);
});

test('Settings and the welcome page share one key guide built from core/keysteps.js', () => {
    const { KEY_STEPS } = require('../plugin/core/keysteps');
    const opened = [];
    const text = node => typeof node === 'string' ? node : [node.attrs.text || '', ...node.children.map(text)].join('');
    for (const [name, k] of Object.entries(KEY_STEPS)) {
        const nodes = walk(Welcome.keyGuide(h, { name, label: name }, url => opened.push(url)));
        const lists = nodes.filter(n => n.tag === 'ol');
        assert.equal(lists[0].children.length, k.steps.length, name);
        assert.equal(text(lists[0].children[0]), k.steps[0].replaceAll('**', ''), name);
        assert.equal(lists.length, k.more ? 2 : 1, name);
        nodes.filter(n => n.tag === 'button').forEach(b => b.attrs.onclick());
    }
    assert.ok(opened.includes('https://freesound.org/home/app_permissions/'));
    // Other sites use their reviewed steps.
    assert.equal(walk(Welcome.keyGuide(h, { name: 'jamendo', label: 'Jamendo' }, () => {}))[0].children[0].children[0].attrs.text, 'Set up your Client ID');
});

test('site guides use readable steps, standalone notes and short actions', () => {
    for (const src of sourceInfo().filter(s => s.needsKey)) {
        const guide = Welcome.keyGuide(h, src, () => {});
        const nodes = walk(guide);
        assert.ok(guide.children.some(n => n.attrs.class === 'knote'), src.name);
        assert.ok(nodes.some(n => n.attrs.class === 'howto'), src.name);
        for (const n of nodes.filter(n => n.tag === 'button')) assert.doesNotMatch(n.attrs.text, /[./]/);
        assert.doesNotMatch(JSON.stringify(guide), /`|not verified|open the button|How to get a API/i);
    }
});

test('displayed guides include current account requirements and link to catalog destinations', () => {
    const required = {
        flickr: /Pro subscription/i, shutterstock: /Generate token/, magnific: /administrator/i,
        brave: /Plans/, coverr: /Profile.*API/, europeana: /personal key/i,
        klipy: /API Keys.*platform/, freesound: /November 2026/, unsplash: /Secret Key/,
        jamendo: /Read only/i,
    };
    for (const src of sourceInfo().filter(s => s.needsKey)) {
        const nodes = walk(Welcome.keyGuide(h, src, () => {}));
        const copy = JSON.stringify(nodes);
        if (required[src.name]) assert.match(copy, required[src.name], src.name);
        assert.ok(nodes.some(n => (n.attrs.href || n.attrs.title) === src.keyUrl), src.name);
    }
});

test('retired Pexels cannot search even with saved settings', () => {
    const { Searcher, sourceInfo } = require('../plugin/core/search');
    const { DEFAULTS } = require('../plugin/core/settings');
    const searcher = new Searcher({ get: k => k === 'pexelsKey' ? 'old-key' : DEFAULTS[k] });
    assert.deepEqual(searcher.sourcesFor('pexels', 'video'), []);
    assert.ok(!sourceInfo().some(s => s.name === 'pexels'));
    assert.ok(!Object.hasOwn(DEFAULTS, 'pexelsKey'));
    assert.equal(Welcome.keyHowTo('pexels'), null);
});

test('all key rows show setup time, named portal, distinct docs and review date', () => {
    for (const src of sourceInfo().filter(s => s.needsKey)) {
        const opened = [];
        const nodes = walk(Welcome.keyGuide(h, src, url => opened.push(url)));
        const how = Welcome.keyHowTo(src.name);
        assert.match(nodes.find(n => n.attrs.class === 'setup-time')?.attrs.text || '', /^~[1-9]\d* min$/, src.name);
        const links = nodes.filter(n => n.tag === 'a');
        assert.equal(links[0].children[0], 'Open ' + src.label + ' ↗');
        assert.deepEqual(links.map(n => n.attrs.href), [...new Set([src.keyUrl, how.url])]);
        for (const a of links) a.attrs.onclick({ preventDefault() {}, stopPropagation() {} });
        assert.deepEqual(opened, links.map(n => n.attrs.href));
        assert.ok(nodes.some(n => n.tag === 'time' && n.attrs.datetime === how.reviewed));
        assert.ok(nodes.some(n => n.tag === 'b' && n.attrs.text === 'Test'), src.name);
    }
});
