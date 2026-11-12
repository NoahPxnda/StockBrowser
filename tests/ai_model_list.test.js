const test = require('node:test');
const assert = require('node:assert');
const ai = require('../plugin/core/ai');

const fakeSdk = ids => ({ OpenAI: class { constructor() { this.models = { async *list() { for (const id of ids) yield { id }; } }; } } });
const memSettings = (data = {}) => ({ get: k => data[k], update: p => Object.assign(data, p), data });

test('a successful Test remembers the model list for that provider', async () => {
    const s = memSettings({ aiProvider: 'openai', aiKeys: { openai: 'k' } });
    const r = await ai.testConnection(s, fakeSdk(['gpt-6-mini', 'gpt-6', 'text-embedding-3']), 'openai');
    assert.deepEqual(r.models, ['gpt-6-mini', 'gpt-6']);
    assert.deepEqual(s.data.aiModelLists, { openai: ['gpt-6-mini', 'gpt-6'] });
});
