const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const app = read('plugin/js/app.js');
const html = read('plugin/index.html');
const css = read('plugin/css/app.css');

test('Open in Explorer shows only for files that are downloaded', () => {
    assert.match(app, /item\.key && item\.downloaded \? mi\('Open in Explorer'/);
    assert.doesNotMatch(app, /: item\.key \? mi\('Open in Explorer'/);
});

test('Escape closes Filters when opened by a mouse click, from its button', () => {
    assert.match(app, /\$\('#filtersBtn'\)\.addEventListener\('keydown', e => \{\s*if \(e\.key === 'Escape' && !\$\('#filtersPanel'\)\.hidden\)/);
});

test('Credits dialog has a Close button like its sibling dialogs', () => {
    const credits = html.slice(html.indexOf('id="creditsDlg"'), html.indexOf('id="convertDlg"'));
    assert.match(credits, /<button[^>]*value="close"[^>]*>Close<\/button>/);
});

test('every .dlg dialog dims the page with the same backdrop as the action dialogs', () => {
    assert.match(css, /\.action-dlg::backdrop, \.dlg::backdrop \{ background: rgba\(0,0,0,\.5\); \}/);
});
