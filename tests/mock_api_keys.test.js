// The browser mock (plugin/js/mock-api.js) must offer every key the real preload bridge exposes,
// so the UI can be worked on in a normal browser without "not a function" errors.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// Top-level property names of the object literal that starts after `marker` (4 spaces deeper than the marker line).
function keysAfter(file, marker) {
    const text = fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
    const start = text.indexOf(marker);
    assert.ok(start >= 0, `${marker} not found in ${file}`);
    const indent = /^ */.exec(text.slice(text.lastIndexOf('\n', start) + 1))[0].length + 4;
    const body = text.slice(start + marker.length);
    const end = body.search(new RegExp(`\n {${indent - 4}}\}`));
    const keys = new Set();
    for (const line of body.slice(0, end).split('\n')) {
        if (/^ */.exec(line)[0].length !== indent) continue;
        // A key starts the line (`name:` or `name(`), or follows a comma on it (`, name:`).
        for (const m of line.matchAll(/^\s*(\w+)\s*[:(]|,\s*(\w+)\s*:/g)) keys.add(m[1] || m[2]);
    }
    return keys;
}

test('the browser mock offers every key the preload bridge exposes', () => {
    const real = keysAfter('plugin/preload.js', "exposeInMainWorld('stockAPI', {");
    const mock = keysAfter('plugin/js/mock-api.js', 'window.stockAPI = {');
    assert.ok(real.size > 100, `read ${real.size} preload keys`);
    assert.deepEqual([...real].filter(k => !mock.has(k)), []);
});
