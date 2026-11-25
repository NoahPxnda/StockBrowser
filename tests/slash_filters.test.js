'use strict';
const test = require('node:test');
const assert = require('node:assert');
const SF = require('../plugin/core/slashfilters');
const FP = require('../plugin/core/filterpills');

const video = { site: 'all', kind: 'video', youtube: false, taggable: false };

test('parse: filters apply and leave the query', () => {
    assert.deepStrictEqual(SF.parse('rain /4k /landscape', video), { query: 'rain', filters: { minQuality: '4k', orientation: 'landscape' }, bad: [] });
    assert.deepStrictEqual(SF.parse('/FULLHD rain', video).filters, { minQuality: '1080p' });
    assert.deepStrictEqual(SF.parse('rain /10s /vertical', video).filters, { maxLength: 10, orientation: 'portrait' });
    assert.strictEqual(SF.parse('rain', video).query, 'rain');
});

test('parse: an unknown or inapplicable token applies nothing', () => {
    assert.deepStrictEqual(SF.parse('rain /bogus', video), { query: 'rain', filters: {}, bad: ['/bogus'] });
    assert.deepStrictEqual(SF.parse('rain /bogus /4k', video).filters, {});
    assert.deepStrictEqual(SF.parse('rain /4k', { ...video, kind: 'audio' }).bad, ['/4k']);
    assert.deepStrictEqual(SF.parse('rain /needs-look', video).bad, ['/needs-look']);
    assert.deepStrictEqual(SF.parse('rain /needs-look', { site: 'folders', kind: 'video' }).filters, { needsLook: true });
});

test('parse: /not: and a link', () => {
    assert.strictEqual(SF.parse('rain /not:cartoon,3d', video).filters.exclude, 'cartoon, 3d');
    assert.deepStrictEqual(SF.parse('https://x.com/a/4k', video), { query: 'https://x.com/a/4k', filters: {}, bad: [] });
    assert.strictEqual(SF.parse('a/b rain', video).query, 'a/b rain');
});

test('suggest: the word at the end starting with a slash', () => {
    assert.strictEqual(SF.suggest('rain /la', video)[0].token, '/landscape');
    assert.deepStrictEqual(SF.suggest('rain', video), []);
    const all = SF.suggest('/', video);
    assert.ok(all.length > 5 && all.every(c => c.token.startsWith('/')));
    assert.ok(!all.some(c => c.token === '/needs-look' || c.token === '/stickers'));
    const order = all.map(c => FP.ORDER.indexOf(c.key)).filter(i => i >= 0);
    assert.deepStrictEqual(order, [...order].sort((a, b) => a - b));
});

test('complete replaces the word at the caret and adds a space', () => {
    assert.strictEqual(SF.complete('rain /la', '/landscape'), 'rain /landscape ');
});
