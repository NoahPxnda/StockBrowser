const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// Files the other tests never load (main.js needs Electron, app.js a browser) still have to parse:
// one stray quote and the panel doesn't start at all.
test('every panel script parses', () => {
    const root = path.join(__dirname, '..', 'plugin');
    const files = [];
    const walk = dir => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            if (e.name === 'node_modules' || e.name === 'bin' || e.name === 'vendor') continue; // vendor: bundled by tools/vendor.js
            const p = path.join(dir, e.name);
            if (e.isDirectory()) walk(p); else if (e.name.endsWith('.js')) files.push(p);
        }
    };
    walk(root);
    const bad = [];
    for (const f of files) {
        try { new vm.Script(`(function (require, module, exports, __dirname, __filename) {\n${fs.readFileSync(f, 'utf8')}\n})`, { filename: f }); } catch (e) { bad.push(`${path.relative(root, f)}: ${e.message}`); }
    }
    assert.deepEqual(bad, []);
    assert.ok(files.length > 20);
});

test("panel scripts hold no raw NUL byte", () => {
    const bad = [];
    const walk = dir => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            if (e.name === "node_modules" || e.name === "vendor") continue;
            const p = path.join(dir, e.name);
            if (e.isDirectory()) walk(p); else if (e.name.endsWith(".js") && fs.readFileSync(p).includes(0)) bad.push(p);
        }
    };
    walk(path.join(__dirname, "..", "plugin"));
    assert.deepEqual(bad, []);
});
