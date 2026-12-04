const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// capSize lives inside app.js's closure: pull its source out and run it alone.
const src = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'js', 'app.js'), 'utf8');
const body = src.slice(src.indexOf('const answerBytes'), src.indexOf('// ---------- previews fetched ahead'));
const { capSize, answerBytes } = new Function(`${body}; return { capSize, answerBytes };`)();

test('capSize drops the oldest past the entry count', () => {
    const m = new Map([[1, 'a'], [2, 'b'], [3, 'c']]);
    capSize(m, 2);
    assert.deepEqual([...m.keys()], [2, 3]);
});

test('capSize drops the oldest past the byte budget, weighing arrays and noted promises', () => {
    const m = new Map();
    for (let i = 0; i < 10; i++) m.set(i, new Array(100).fill(1)); // 800 B each
    capSize(m, 2000, 2500);
    assert.deepEqual([...m.keys()], [7, 8, 9]);
    const p = Promise.resolve(null); answerBytes.set(p, 5000);
    const q = new Map([[1, p], [2, 'x']]);
    capSize(q, 2000, 1000);
    assert.deepEqual([...q.keys()], [2]);
});

test('capSize weighs a Set by its keys and always keeps one entry', () => {
    const s = new Set(['aaaa', 'bbbb', 'cccc']); // 8 B each
    capSize(s, 2000, 17);
    assert.deepEqual([...s], ['bbbb', 'cccc']);
    capSize(s, 2000, 1);
    assert.equal(s.size, 1);
});
