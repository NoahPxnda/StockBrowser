const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DevLog } = require('../plugin/core/devlog');
const { AiClient, PROVIDERS } = require('../plugin/core/ai');
const { Tagger } = require('../plugin/core/tagger');
function fixture(send) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-diagnostics-'));
    const log = new DevLog(dir);
    const sdk = { OpenAI: class { constructor() { this.chat = { completions: { create: send } }; } },
        Anthropic: class { constructor() { this.messages = { create: send }; } } };
    const conn = id => ({ id, ...PROVIDERS[id], apiKey: 'PRIVATE KEY', model: id === 'anthropic' ? 'claude-test' : 'gpt-test' });
    return { dir, log, sdk, conn, rows: () => { log.flush(true); return fs.readFileSync(log.file, 'utf8').trim().split('\n').map(JSON.parse); } };
}

test('ask reports normalized final response facts while retaining string and usage contracts', async () => {
    for (const [provider, response, finish, answer] of [
        ['anthropic', { stop_reason: 'max_tokens', content: [{ type: 'text', text: 'é' }], usage: { input_tokens: 12, output_tokens: 3 } }, 'length', 'é'],
        ['anthropic', { stop_reason: 'end_turn', content: [] }, 'complete', ''],
        ['anthropic', { stop_reason: 'refusal', content: [] }, 'refusal', ''],
        ['openai', { choices: [{ finish_reason: 'length', message: { content: 'é' } }], usage: { prompt_tokens: 12, completion_tokens: 3 } }, 'length', 'é'],
        ['openai', { choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] }, 'complete', 'ok'],
        ['openai', { choices: [{ finish_reason: 'stop', message: { refusal: 'PRIVATE REFUSAL' } }] }, 'refusal', ''],
        ['openai', { choices: [{ finish_reason: 'PRIVATE UNKNOWN', message: {} }] }, 'unknown', ''],
    ]) {
        const f = fixture(async () => response), facts = [], usage = [];
        const client = new AiClient(f.conn(provider), f.sdk, f.log);
        client.onUsage = u => usage.push(u);
        assert.equal(await client.ask('PRIVATE PROMPT', null, 300, { onResponse: value => facts.push(value) }), answer);
        assert.equal(facts.length, 1);
        assert.equal(facts[0].finish, finish);
        assert.equal(facts[0].textBytes, Buffer.byteLength(answer));
        assert.deepEqual(facts[0].usage, response.usage ? { input: 12, output: 3 } : {});
        assert.equal(usage.length, response.usage ? 1 : 0);
        assert.doesNotMatch(JSON.stringify(facts), /PRIVATE/);
        f.log.close();
    }
});
test('AI request success retains packaged usage and linked timing without request/response content', async () => {
    const f = fixture(async () => ({ choices: [{ message: { content: 'PRIVATE RESPONSE' } }], usage: { prompt_tokens: 123, completion_tokens: 9 } }));
    const client = new AiClient(f.conn('openai'), f.sdk, f.log), usage = [];
    client.onUsage = value => usage.push(value);
    assert.equal(f.log.checks, false);
    const answer = await f.log.time('ipc', 'stock:aiAsk', () => client.ask('PRIVATE PROMPT', Buffer.from('PRIVATE MEDIA')));
    assert.equal(answer, 'PRIVATE RESPONSE');
    assert.deepEqual(usage, [{ input: 123, output: 9 }]);
    const rows = f.rows(), event = rows.find(r => r.event === 'ai.request');
    assert.ok(event);
    assert.equal(event.inputTokens, 123);
    assert.equal(event.outputTokens, 9);
    assert.equal(event.provider, 'openai');
    assert.equal(event.model, 'gpt-test');
    assert.equal(event.batchCount, 1);
    assert.equal(event.operationId, rows.find(r => r.event === 'stock:aiAsk').operationId);
    assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
    f.log.close();
});
test('tagger retains batch timing and numeric estimates with developer checks disabled', async () => {
    const f = fixture(async () => ({}));
    const tagger = Object.assign(Object.create(Tagger.prototype), {
        log: f.log, makeClient: () => ({ conn: { id: 'openai', model: 'gpt-test' }, tagSounds: async () => ({ PRIVATEKEY: ['PRIVATE TAG'] }) }),
        pending: async () => [], inFlight: new Set(), labels: () => [], detail: () => ({ max: 3 }), vocabNames: () => [],
        save() {}, tags: { shown: () => [], entry: () => null }, spend: { record() {}, over: () => false }, settings: { get: () => null }, leases: new Map(),
    });
    const result = await tagger.stepProvider({ key: 'PRIVATEKEY', asset: { kind: 'audio', title: 'PRIVATE TITLE' } });
    assert.equal(result.error, undefined);
    assert.equal(result.tagged.length, 1);
    tagger.checkTokens(2, { input: 100, output: 5 });
    tagger.checkTokens(2, { input: 100, output: 5 });
    const events = f.rows(), batch = events.find(r => r.event === 'tagger.batch');
    assert.equal(batch.batchCount, 1);
    assert.equal(batch.outcome, 'success');
    assert.equal(events.find(r => r.event === 'ai.estimate').actIn, 200);
    assert.equal(events.find(r => r.event === 'ai.estimate').pictures, 4);
    assert.equal(events.filter(r => r.area === 'check').length, 0);
    assert.doesNotMatch(JSON.stringify(events), /PRIVATE/);
    f.log.close();
});
test('AI model discovery failures use the same sanitized request boundary', async () => {
    const f = fixture(async () => ({})), error = Object.assign(new Error('PRIVATE KEY'), { status: 401 });
    const client = new AiClient(f.conn('openai'), f.sdk, f.log);
    client.client.models = { list: async function* () { throw error; } };
    await assert.rejects(client.models(), value => value === error);
    const event = f.rows().find(r => r.phase === 'models');
    assert.equal(event.reason, 'authentication');
    assert.equal(event.status, 401);
    f.log.close();
});
test('AI sound batches and chat record counts and usage without private titles or tool history', async () => {
    const f = fixture(async () => ({ choices: [{ message: { content: '{}' } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }));
    const client = new AiClient(f.conn('openai'), f.sdk, f.log);
    await client.tagSounds([{ key: 'PRIVATE1', title: 'PRIVATE1' }, { key: 'PRIVATE2', title: 'PRIVATE2' }], []);
    await client.chat('PRIVATE SYSTEM', [{ role: 'user', text: 'PRIVATE HISTORY' }], []);
    const data = f.rows(), sounds = data.find(r => r.event === 'ai.request' && r.phase !== 'chat');
    assert.equal(sounds.batchCount, 2);
    assert.equal(data.find(r => r.phase === 'chat').inputTokens, 10);
    assert.doesNotMatch(JSON.stringify(data), /PRIVATE/);
    f.log.close();
});
test('AI rate-limit failures preserve thrown identity and safe status/classification', async () => {
    const error = Object.assign(new Error('PRIVATE RESPONSE token=secret'), { status: 429 });
    const f = fixture(async () => { throw error; });
    const client = new AiClient(f.conn('anthropic'), f.sdk, f.log);
    await assert.rejects(client.ask('PRIVATE PROMPT'), value => value === error);
    const event = f.rows().find(r => r.event === 'ai.request');
    assert.equal(event.outcome, 'failure');
    assert.equal(event.status, 429);
    assert.equal(event.reason, 'rate-limit');
    assert.doesNotMatch(JSON.stringify(f.rows()), /PRIVATE|secret/);
    f.log.close();
});
