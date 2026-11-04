const test = require('node:test');
const assert = require('node:assert');
const { rank } = require('../plugin/core/aipick');
const { groupFiles } = require('../plugin/core/foldergroups');

test('the small, newest models are recommended and listed first', () => {
    const a = rank('anthropic', ['claude-opus-5-5', 'claude-haiku-4-5-20251001', 'claude-haiku-5-5', 'claude-sonnet-5-5']);
    assert.deepEqual(a.filter(m => m.recommended).map(m => m.id), ['claude-haiku-5-5']);
    assert.equal(a[0].id, 'claude-haiku-5-5');
    const o = rank('openai', ['gpt-6.1', 'gpt-6.1-mini', 'gpt-5-mini', 'text-embedding-3', 'gpt-6.1-nano', 'gpt-4o-mini-tts']);
    assert.deepEqual(o.filter(m => m.recommended).map(m => m.id), ['gpt-6.1-mini', 'gpt-6.1-nano', 'gpt-5-mini']);
    assert.equal(rank('gemini', ['gemini-3-pro', 'gemini-3-flash'])[0].id, 'gemini-3-flash');
    assert.equal(rank('deepseek', ['deepseek-reasoner', 'deepseek-chat'])[0].id, 'deepseek-chat');
    assert.equal(rank('anthropic', []).length, 0);
});

test('loose episodes named like "Show - S02E05" become a show with seasons', () => {
    const top = 'C:/Videos';
    const mk = n => ({ path: `${top}/${n}`, top, kind: 'video', name: n });
    const files = [
        mk('JoJo\'s Bizarre Adventure - S01E01 - A.mkv'), mk('JoJo\'s Bizarre Adventure - S01E02 - B.mkv'),
        mk('JoJo\'s Bizarre Adventure - S02E01 - C.mkv'), mk('JoJo\'s Bizarre Adventure - S02E02 - D.mkv'), mk('Some Movie 2019.mkv'),
        mk('[Grp] Other Show - 01 [1080p].mkv'), mk('[Grp] Other Show - 02 [1080p].mkv'), mk('[Grp] Other Show - 03 [1080p].mkv'), mk('Single - S01E01.mkv'),
    ];
    const { groups, member } = groupFiles(files, () => 'auto');
    const shows = groups.filter(g => g.type === 'series').map(g => g.title).sort();
    assert.deepEqual(shows, ["JoJo's Bizarre Adventure", 'Other Show']);
    const jojo = groups.find(g => g.title.startsWith('JoJo'));
    assert.deepEqual(jojo.seasons.map(s => [s.title, s.files.length]), [['Season 1', 2], ['Season 2', 2]]);
    assert.ok(!member.has(files[4].path) && !member.has(files[8].path));
});
