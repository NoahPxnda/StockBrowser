const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Chunk 243: placeEditPanel in a Franchise band whose sections wrap onto several rows.
class El {
    constructor(cls, top = 0) { this.cls = cls.split(' '); this.offsetTop = top; this.kids = []; this.parentElement = null; this.style = { setProperty() {} }; this.classList = { contains: c => this.cls.includes(c) }; }
    add(...c) { for (const k of c) { k.parentElement = this; this.kids.push(k); } return this; }
    get nextElementSibling() { const i = this.parentElement.kids.indexOf(this); return this.parentElement.kids[i + 1] || null; }
    remove() { if (this.parentElement) this.parentElement.kids.splice(this.parentElement.kids.indexOf(this), 1); this.parentElement = null; }
    after(n) { n.remove(); n.parentElement = this.parentElement; this.parentElement.kids.splice(this.parentElement.kids.indexOf(this) + 1, 0, n); }
    append(n) { n.remove(); this.add(n); }
    closest(sel) { for (let e = this; e; e = e.parentElement) if (sel.split(',').some(s => s.trim().split('.').filter(Boolean).every(c => e.cls.includes(c)))) return e; return null; }
    getBoundingClientRect() { return { left: 0, width: 0 }; }
}

test('243: panel goes after the last section on the clicked card\'s row, before the next row', () => {
    const band = new El('fr band'), card = new El('card');
    const [a, b, c, d] = [new El('edit-sec', 0), new El('edit-sec', 0), new El('edit-sec', 300), new El('edit-sec', 300)];
    band.add(a.add(card), b, c, d);
    const source = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
    const ctx = vm.createContext({ editView: () => 'grid', Math });
    vm.runInContext(source.slice(source.indexOf('    function placeEditPanel'), source.indexOf('    let editPlaceTimer')) + '\nthis.place = placeEditPanel;', ctx);
    const panel = new El('edit-panel');
    ctx.place(panel, card);
    assert.deepEqual(band.kids, [a, b, panel, c, d]);
    ctx.place(panel, card); // placing again (resize) must not drift
    assert.deepEqual(band.kids, [a, b, panel, c, d]);
});
