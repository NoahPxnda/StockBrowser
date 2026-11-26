const test = require('node:test');
const assert = require('node:assert');
const A = require('../plugin/core/actions');

const make = () => {
    const r = A.createRegistry();
    r.add({ id: 'list', title: ctx => `List random ${A.noun(ctx.kind, 2)}`, keywords: 'shuffle' });
    r.add({ id: 'random', title: ctx => `Random ${A.noun(ctx.kind, 1)}`, keywords: 'shuffle' });
    r.add({ id: 'shuffle', title: 'Shuffle again', when: ctx => ctx.randomOpen });
    r.add({ id: 'lib', title: 'Go to Library', keywords: 'site' });
    r.add({ id: 'settings', title: 'Open settings' });
    return r;
};
const ctx = { kind: 'music', randomOpen: false };

test('ranking: title prefix first, word prefixes next', () => {
    const r = make();
    assert.deepEqual(r.match('rand', ctx).map(m => m.action.id), ['random', 'list']);
    assert.equal(r.match('go lib', ctx)[0].title, 'Go to Library');
});

test('a trailing number is the count, capped at 200', () => {
    const r = make();
    const m = r.match('list random 50', ctx)[0];
    assert.equal(m.action.id, 'list');
    assert.equal(m.arg.count, 50);
    assert.equal(A.clampCount(9999), 200);
    assert.equal(A.clampCount('x'), 20);
});

test('when() hides actions; empty text puts recent ones first', () => {
    const r = make();
    assert.ok(!r.match('', ctx).some(m => m.action.id === 'shuffle'));
    assert.ok(r.match('', { ...ctx, randomOpen: true }).some(m => m.action.id === 'shuffle'));
    assert.equal(r.match('', ctx, ['settings', 'lib'])[0].action.id, 'settings');
});

test('sample: distinct, right length, input untouched', () => {
    let s = 7;
    const rand = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const input = Array.from({ length: 30 }, (_, i) => i);
    const copy = input.slice();
    const out = A.sample(input, 10, rand);
    assert.equal(out.length, 10);
    assert.equal(new Set(out).size, 10);
    assert.deepEqual(input, copy);
    assert.equal(A.sample(input, 99, rand).length, 30);
});

test('noun per kind, singular and plural', () => {
    assert.equal(A.noun('video', 1), 'clip');
    assert.equal(A.noun('music', 2), 'songs');
    assert.equal(A.noun('audio', 1), 'sound');
    assert.equal(A.noun('gif', 2), 'GIFs');
    assert.equal(A.noun('', 1), 'item');
    assert.equal(A.noun('', 3), 'items');
});

test('every kind has at least 10 seed words', () => {
    for (const k of ['video', 'image', 'texture', 'gif', 'audio', 'music']) assert.ok(A.SEED_WORDS[k].length >= 10, k);
    assert.ok(A.SEED_WORDS.music.includes(A.seedWord('music', () => 0)));
});

test('Chunk 216: "Show collections" is offered in every scope', () => {
    const r = A.createRegistry();
    const went = [];
    A.addScopeActions(r, scope => went.push(scope));
    for (const scope of ['online', 'disk', 'folders', 'library', 'collections']) {
        const hit = r.match('show collections', { kind: 'video', scope }).find(m => m.action.id === 'show-collections');
        assert.ok(hit, scope);
    }
    r.match('show collections', { scope: 'online' })[0].action.run();
    assert.deepEqual(went, ['collections']);
    assert.ok(!r.match('go to online', { scope: 'online' }).some(m => m.action.id === 'go-online'));
    assert.ok(r.match('go to folders', { scope: 'online' }).some(m => m.action.id === 'go-disk'));
});
