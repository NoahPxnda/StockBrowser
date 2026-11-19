const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DevLog, scrub } = require('../plugin/core/devlog');
const { AiClient } = require('../plugin/core/ai');
const { Tags } = require('../plugin/core/tags');
const AiPick = require('../plugin/core/aipick');

test('developer log hides keys and writes lines', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devlog-'));
    const log = new DevLog(dir);
    log.error('ai', 'bad key sk-abcdefghijklmnop at https://x.test/?key=SECRET123&a=1');
    const line = JSON.parse(fs.readFileSync(path.join(dir, 'dev.log'), 'utf8').trim());
    assert.strictEqual(line.lvl, 'error');
    assert.ok(!/sk-abc|SECRET123/.test(line.msg), line.msg);
    assert.ok(scrub('Bearer abcdefghijklmnopq').includes('[hidden]'));
});

test('OpenAI uses max_completion_tokens, others max_tokens', () => {
    const mk = id => Object.create(AiClient.prototype, { conn: { value: { id } } });
    assert.ok('max_completion_tokens' in mk('openai').limit(300));
    assert.ok('max_tokens' in mk('gemini').limit(300));
});

test('three models are recommended, forget(clear) deletes old AI tags but keeps own', () => {
    const rec = AiPick.rank('openai', ['gpt-5.4-mini', 'gpt-5.4-nano', 'gpt-4.1-mini', 'gpt-5-mini', 'gpt-4o']).filter(m => m.recommended);
    assert.strictEqual(rec.length, 3);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tags-'));
    const t = new Tags({ file: path.join(dir, 'settings.json'), get: () => dir });
    t.setAi('k', ['Rain', 'Neon'], { by: 'x' });
    t.add('k', 'Mine');
    t.forget(null, { clear: true });
    assert.deepStrictEqual(t.shown('k').map(x => x.name), ['Mine']);
    assert.strictEqual(t.done('k'), false);
});
