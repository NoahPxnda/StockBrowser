const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
const src = app.slice(app.indexOf('    function suggestionFor()'), app.indexOf('    function switchTo('));

function suggestion(site) {
    const context = { state: { site, kind: 'gif' }, KIND_LABEL: { gif: 'GIFs' }, isSound: () => false,
        h: (tag, props) => ({ tag, ...props }), switchTo() {} };
    vm.createContext(context);
    vm.runInContext(`${src}\nglobalThis.out = suggestionFor();`, context);
    return context.out;
}

test('empty state offers all sites only when not already on all sites', () => {
    assert.equal(suggestion('folders').text, 'Search GIFs on all sites');
    assert.equal(suggestion('all'), null);
});
