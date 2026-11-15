const test = require('node:test');
const assert = require('node:assert/strict');
const Welcome = require('../plugin/js/welcome');
const { sourceInfo } = require('../plugin/core/search');

const ai = ['anthropic', 'openai', 'gemini', 'deepseek', 'ollama', 'lmstudio'];
const h = (tag, attrs, ...children) => ({ tag, attrs, children: children.flat().filter(Boolean) });
const walk = node => [node, ...node.children.filter(x => typeof x === 'object').flatMap(walk)];

test('all runtime credentials and six AI connections have reviewed setup guides', () => {
    const keyed = sourceInfo().filter(s => s.needsKey);
    assert.equal(keyed.length, 16);
    for (const id of [...keyed.map(s => s.name), 'lastfm', ...ai]) {
        const guide = Welcome.keyHowTo(id);
        assert.ok(guide, id);
        assert.ok(guide.purpose, id);
        assert.ok(guide.credential, id);
        assert.ok(guide.steps.length >= 3, id);
        assert.match(guide.url, /^https:\/\//, id);
        assert.equal(guide.reviewed, id === 'brave' ? '2026-11-15' : '2026-11-14', id);
        const nodes = walk(Welcome.credentialGuide(h, id));
        assert.equal(nodes[0].attrs.class, 'tutorial');
        assert.ok(nodes.some(n => n.tag === 'ol'), id);
        assert.ok(nodes.some(n => n.tag === 'time' && n.attrs.datetime === guide.reviewed), id);
        if (id === 'brave') assert.ok(nodes.some(n => n.tag === 'time' && n.attrs.text === 'Reviewed 15 Nov 2026'));
        assert.ok(!nodes.some(n => ['input', 'details', 'button'].includes(n.tag)), id);
        for (const link of nodes.filter(n => n.tag === 'a')) {
            assert.equal(link.attrs.href, link.attrs['data-href']);
            assert.equal(link.attrs.rel, 'noopener noreferrer');
            assert.ok(link.children.join('').length, id);
        }
    }
});

test('guides state issuance, account and OAuth limits without claiming account access', () => {
    assert.match(Welcome.keyHowTo('pexels').note, /issuance.*paused/i);
    assert.match(Welcome.keyHowTo('lastfm').note, /form.*not.*verified/i);
    const freesound = Welcome.keyHowTo('freesound');
    assert.match(freesound.steps.join(' '), /Client secret\/Api key/);
    assert.match(freesound.steps.join(' '), /Client ID.*Log in to Freesound/);
    assert.match(freesound.note, /PKCE/);
    const shutterstock = Welcome.keyHowTo('shutterstock').steps.join(' ');
    assert.match(shutterstock, /licenses.create/);
    assert.match(shutterstock, /purchases.view/);
    assert.match(shutterstock, /subscription.*sandbox/i);
    for (const id of ['ollama', 'lmstudio']) {
        assert.match(Welcome.keyHowTo(id).steps.join(' '), /server address.*Test connection/);
    }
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
