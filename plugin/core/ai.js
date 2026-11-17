// The AI connection (Settings → Sites and Keys → AI): the user's own key for Claude, OpenAI or Gemini, or a local
// Ollama / LM Studio server. Everything goes through the official SDKs (bundled into
// vendor/ai/sdks.js by tools/vendor.js): Anthropic's for Claude, OpenAI's for the rest, since
// Gemini, Ollama and LM Studio all speak OpenAI's protocol.
//
// Used for tagging: pictures (and a frame of each video) are sent as small JPEGs; sounds are tagged
// from their names, folders and site tags (these AIs can't listen).

const PROVIDERS = {
    anthropic: { label: 'Claude (Anthropic)', key: true, keyUrl: 'https://console.anthropic.com/settings/keys', prefer: [/haiku/i, /sonnet/i] },
    openai: { label: 'OpenAI', key: true, keyUrl: 'https://platform.openai.com/api-keys', base: 'https://api.openai.com/v1', prefer: [/^gpt-[\d.]+-mini$/i, /mini/i, /^gpt-/i] },
    gemini: { label: 'Google Gemini', key: true, keyUrl: 'https://aistudio.google.com/apikey', base: 'https://generativelanguage.googleapis.com/v1beta/openai/', prefer: [/flash(?!.*(image|tts|audio|live))/i, /gemini/i] },
    // DeepSeek speaks OpenAI's protocol, so the OpenAI client is reused with its address. Its chat models don't see
    // pictures (vision: false): for those, tags come from the title and what is known about the file.
    deepseek: { label: 'DeepSeek', key: true, vision: false, keyUrl: 'https://platform.deepseek.com/api_keys', base: 'https://api.deepseek.com/v1', prefer: [/^deepseek-chat$/i, /chat/i] },
    ollama: { label: 'Ollama (on this computer)', key: false, keyUrl: 'https://ollama.com/download', server: 'http://localhost:11434/v1', prefer: [/vl|llava|vision|gemma3|minicpm-v|moondream/i] },
    lmstudio: { label: 'LM Studio (on this computer)', key: false, keyUrl: 'https://lmstudio.ai/', server: 'http://localhost:1234/v1', prefer: [/vl|llava|vision|gemma-3|pixtral|moondream/i] },
};

let sdks = null;
function loadSdks() {
    if (!sdks) sdks = require('../vendor/ai/sdks.js');
    return sdks;
}

// The connection as saved in Settings, or null when none is chosen.
function connection(settings, only = '') {
    const id = only || settings.get('aiProvider');
    const p = PROVIDERS[id];
    if (!p) return null;
    return {
        id, ...p,
        apiKey: (settings.get('aiKeys') || {})[id] || '',
        server: (settings.get('aiServers') || {})[id] || p.server || '',
        model: (settings.get('aiModels') || {})[id] || '',
    };
}

class AiClient {
    // conn: from connection(); sdk: { Anthropic, OpenAI } (tests pass fakes).
    constructor(conn, sdk = null, log = null) {
        if (!conn) throw new Error('Choose an AI under Settings → Sites and Keys → AI first.');
        if (conn.key && !conn.apiKey) throw new Error(`Paste your ${conn.label} key under Settings → Sites & keys first.`);
        this.conn = conn;
        this.log = log;
        const { Anthropic, OpenAI } = sdk || loadSdks();
        const common = { timeout: 60000, maxRetries: 2 };
        this.client = conn.id === 'anthropic'
            ? new Anthropic({ apiKey: conn.apiKey, ...common })
            : new OpenAI({ apiKey: conn.apiKey || 'local', baseURL: conn.key ? conn.base : conn.server, ...common });
    }

    // Model names the key / server offers, best guess for tagging first.
    async models() {
        return this.request(async () => {
            const ids = [];
            for await (const m of this.client.models.list()) ids.push(String(m.id).replace(/^models\//, ''));
            return rankModels(ids, this.conn.prefer);
        }, { phase: 'models' });
    }

    // OpenAI's newer models refuse max_tokens (they want max_completion_tokens, which also pays for their thinking, so more room);
    // the other servers still use max_tokens.
    limit(n) {
        return this.conn.id === 'openai' ? { max_completion_tokens: n * 4 } : { max_tokens: n };
    }

    // Less thinking for questions that only classify (opts.effort 'low'): much faster on reasoning models.
    // OpenAI gpt-5* / o-series: reasoning_effort 'minimal' (o-series has no 'minimal': 'low'). Gemini 2.5+/3 (OpenAI-compatible path): 'low'.
    // opts.effort 'none' (organiser pass 1): DeepSeek thinks by default and its reasoning eats max_tokens, so turn it off.
    // Anything else gets nothing. A server that rejects the parameter is asked again without it (remembered per model).
    effortParams(effort) {
        if (!['low', 'none'].includes(effort) || AiClient.noEffort.has(this.modelKey())) return null;
        if (this.conn.id === 'deepseek') return { thinking: { type: 'disabled' } };
        if (effort !== 'low') return null;
        const m = String(this.conn.model || '').toLowerCase();
        if (this.conn.id === 'openai' && /^gpt-5/.test(m)) return { reasoning_effort: 'minimal' };
        if (this.conn.id === 'openai' && /^o\d/.test(m)) return { reasoning_effort: 'low' };
        if (this.conn.id === 'gemini' && /^gemini-(?:2\.5|[3-9])/.test(m)) return { reasoning_effort: 'low' };
        return null;
    }
    modelKey() { return `${this.conn.id}|${this.conn.model}`; }

    model() {
        if (!this.conn.model) throw new Error(`Pick a model for ${this.conn.label} under Settings → Sites and Keys → AI (Test fills the list).`);
        return this.conn.model;
    }

    async request(send, detail = {}) {
        const finish = this.log?.begin?.('ai', 'ai.request', { provider: this.conn.id, model: this.conn.model, ...detail });
        try {
            const result = await send();
            const usage = result.usage || {};
            finish?.(null, { inputTokens: usage.input_tokens ?? usage.prompt_tokens, outputTokens: usage.output_tokens ?? usage.completion_tokens,
                resultCount: Array.isArray(result) ? result.length : undefined });
            return result;
        } catch (error) {
            const reason = error.status === 429 ? 'rate-limit' : [401, 403].includes(error.status) ? 'authentication'
                : /Connection|Timeout/.test(error.name || '') || /^E(?:CONN|TIMEDOUT|NET|HOST|AI_)/.test(error.code || '') ? 'network'
                    : error.name === 'SyntaxError' ? 'decode' : 'request-failure';
            finish?.(error, { reason }); throw error;
        }
    }

    // One question, the answer as text. image: JPEG bytes, or a list of them (optional).
    // opts.system: fixed instructions sent as the system prompt (Claude caches it; OpenAI and Gemini cache a repeated prefix themselves),
    // so a long word list isn't paid for in full on every call. Token counts are reported to this.onUsage({ input, output }).
    async ask(text, image = null, maxTokens = 300, opts = {}) {
        const images = (Array.isArray(image) ? image : image ? [image] : []).filter(Boolean);
        const labels = opts.labels || [];
        const requestOptions = opts.timeout || opts.signal ? { ...(opts.timeout ? { timeout: opts.timeout } : {}), ...(opts.signal ? { signal: opts.signal } : {}) } : undefined;
        if (this.conn.id === 'anthropic') {
            const content = [];
            images.forEach((img, i) => {
                if (labels[i]) content.push({ type: 'text', text: labels[i] });
                content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: Buffer.from(img).toString('base64') } });
            });
            content.push({ type: 'text', text });
            const q = { model: this.model(), max_tokens: maxTokens, messages: [{ role: 'user', content }] };
            if (opts.system) q.system = [{ type: 'text', text: opts.system, cache_control: { type: 'ephemeral' } }];
            const r = await this.request(() => this.client.messages.create(q, requestOptions), { batchCount: opts.batchCount || Math.max(1, images.length) });
            this.used(r.usage && r.usage.input_tokens, r.usage && r.usage.output_tokens);
            const answer = (r.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
            this.responseFacts(opts, answer, { end_turn: 'complete', stop_sequence: 'complete', max_tokens: 'length', refusal: 'refusal' }[r.stop_reason], r.usage?.input_tokens, r.usage?.output_tokens);
            return answer;
        }
        const content = [];
        if (this.conn.vision !== false) {
            images.forEach((img, i) => {
                if (labels[i]) content.push({ type: 'text', text: labels[i] });
                content.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${Buffer.from(img).toString('base64')}` } });
            });
        } else if (labels.length) {
            content.push({ type: 'text', text: labels.join('\n') }); // no pictures for this AI: the names still go
        }
        content.push({ type: 'text', text });
        const messages = opts.system ? [{ role: 'system', content: opts.system }] : [];
        messages.push({ role: 'user', content });
        const body = { model: this.model(), ...this.limit(maxTokens), messages };
        const extra = this.effortParams(opts.effort);
        const send = (b, retries) => this.request(() => this.client.chat.completions.create(b, requestOptions), { batchCount: opts.batchCount || Math.max(1, images.length), retries });
        let r;
        try { r = await send(extra ? { ...body, ...extra } : body); } catch (e) {
            // The server refuses the parameter (a 400 that names it): ask again without it, and remember that for this model.
            const named = extra && Object.keys(extra).some(k => String(e && e.message).includes(k));
            if (!named || (e.status && e.status !== 400)) throw e;
            AiClient.noEffort.add(this.modelKey());
            r = await send(body, 1);
        }
        this.used(r.usage && r.usage.prompt_tokens, r.usage && r.usage.completion_tokens);
        const choice = r.choices?.[0];
        const answer = choice?.message?.content || '';
        this.responseFacts(opts, answer, choice?.message?.refusal ? 'refusal' : { stop: 'complete', length: 'length', content_filter: 'refusal' }[choice?.finish_reason], r.usage?.prompt_tokens, r.usage?.completion_tokens);
        return answer;
    }

    responseFacts(opts, answer, finish, input, output) {
        const usage = {};
        if (Number.isFinite(input)) usage.input = input;
        if (Number.isFinite(output)) usage.output = output;
        opts.onResponse?.({ finish: finish || 'unknown', textBytes: Buffer.byteLength(answer, 'utf8'), usage });
    }

    used(input, output) {
        const u = { input: Number(input) || 0, output: Number(output) || 0 };
        if (this.onUsage && (u.input || u.output)) this.onUsage(u);
    }

    // One step of a conversation that may call tools. Neutral history entries:
    //   { role: 'user', text } | { role: 'assistant', text, calls: [{ id, name, args }] } | { role: 'tool', id, name, result }
    // tools: [{ name, description, schema }] (schema = JSON Schema of the arguments).
    // Returns { text, calls: [{ id, name, args }] }.
    async chat(system, history, tools) {
        if (this.conn.id === 'anthropic') {
            const messages = [];
            for (const m of history) {
                if (m.role === 'user') messages.push({ role: 'user', content: m.text });
                else if (m.role === 'assistant') {
                    const content = [];
                    if (m.text) content.push({ type: 'text', text: m.text });
                    for (const c of m.calls || []) content.push({ type: 'tool_use', id: c.id, name: c.name, input: c.args });
                    messages.push({ role: 'assistant', content });
                } else {
                    const block = { type: 'tool_result', tool_use_id: m.id, content: JSON.stringify(m.result) };
                    const last = messages[messages.length - 1];
                    if (last && last.role === 'user' && Array.isArray(last.content)) last.content.push(block);
                    else messages.push({ role: 'user', content: [block] });
                }
            }
            const r = await this.request(() => this.client.messages.create({
                model: this.model(), max_tokens: 1500, system, messages,
                tools: tools.map(t => ({ name: t.name, description: t.description, input_schema: t.schema })),
            }), { batchCount: 1, phase: 'chat' });
            const parts = r.content || [];
            return {
                text: parts.filter(c => c.type === 'text').map(c => c.text).join(''),
                calls: parts.filter(c => c.type === 'tool_use').map(c => ({ id: c.id, name: c.name, args: c.input || {} })),
            };
        }
        const messages = [{ role: 'system', content: system }];
        for (const m of history) {
            if (m.role === 'user') messages.push({ role: 'user', content: m.text });
            else if (m.role === 'assistant') {
                const msg = { role: 'assistant', content: m.text || null };
                if (m.calls && m.calls.length) msg.tool_calls = m.calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } }));
                messages.push(msg);
            } else messages.push({ role: 'tool', tool_call_id: m.id, content: JSON.stringify(m.result) });
        }
        const r = await this.request(() => this.client.chat.completions.create({
            model: this.model(), ...this.limit(1500), messages,
            tools: tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })),
        }), { batchCount: 1, phase: 'chat' });
        const msg = (r.choices && r.choices[0] && r.choices[0].message) || {};
        return {
            text: msg.content || '',
            calls: (msg.tool_calls || []).map(c => {
                let args = {};
                try { args = JSON.parse(c.function.arguments || '{}'); } catch { /* bad JSON from a small model: no arguments */ }
                return { id: c.id, name: c.function.name, args };
            }),
        };
    }

    // Tags for one picture (or video frame). labels: [{ name }] the preferred words.
    async tagImage(jpeg, labels, { title = '', video = false, max = 3 } = {}) {
        const text = `${video ? 'This is a frame from a stock video' : 'This is a stock image'}${title ? ` named "${title}"` : ''}. ` +
            `Give 1 to ${max} tags that describe it for a video editor's library, the most specific ones only. Use only these words: ${labels.map(l => l.name).join(', ')}. ` +
            'Answer with a JSON array of strings only, like ["Nature","Sunset"].';
        return parseTags(await this.ask(text, jpeg));
    }

    // Tags for SEVERAL pictures in one request: the word list goes once in the system prompt, not once per picture.
    // items: [{ key, jpeg, title, video }] -> { key: [tags] }
    async tagImages(items, labels, max = 3) {
        const system = `You tag pictures and video frames from a video editor's stock library. For each numbered picture give 1 to ${max} tags, the most specific ones only. ` +
            `Use only these words: ${labels.map(l => l.name).join(', ')}. ` +
            'Answer with a JSON object only, mapping each number to an array of strings, like {"1":["Nature","Sunset"],"2":["Anime"]}.';
        const names = items.map((s, i) => `Picture ${i + 1}${s.video ? ' (video frame)' : ''}${s.title ? `, named "${String(s.title).slice(0, 80)}"` : ''}:`);
        const map = parseObject(await this.ask('Tag every picture above.', items.map(s => s.jpeg), 120 + items.length * 40, { system, labels: names }));
        const out = {};
        items.forEach((s, i) => { out[s.key] = cleanTags(map[String(i + 1)] || []); });
        return out;
    }

    // Tags for several sounds at once, from what's known about them: { key: [tags] }.
    // items: [{ key, title, folder, tags, duration, artist, album, year, genre }]
    async tagSounds(items, labels, music = false, max = 3) {
        const known = s => [s.artist && `artist: ${s.artist}`, s.album && `album: ${s.album}`, s.year && `year: ${s.year}`, s.genre && `genre: ${s.genre}`].filter(Boolean).join(', ');
        const list = items.map((s, i) => `${i + 1}. "${s.title}"${known(s) ? ` (${known(s)})` : ''}${s.folder ? ` (folder: ${s.folder})` : ''}${s.tags ? ` (tags: ${String(s.tags).slice(0, 120)})` : ''}${s.duration ? ` (${Math.round(s.duration)} s)` : ''}`).join('\n');
        const words = `Use only these words: ${labels.map(l => l.name).join(', ')}. `;
        const text = music
            ? `These are music tracks in a video editor's library:\n${list}\n\n` +
              `For each one give up to ${max} tags for genre, instruments and mood. Base them on what you really know about that track, its artist, album, game, anime or film. ` +
              'The title is NOT a hint for the mood: a track called "Happy Days" can be sad, and a title is often only a name. Never guess a mood from the title. ' +
              'Keep the genre given when there is one. If you do not know a track, give an empty array [] for it instead of guessing. ' + words +
              'Answer with a JSON object only, mapping each number to an array of strings, like {"1":["Rock","Energetic"],"2":[]}.'
            : `These are sound effects in a video editor's library:\n${list}\n\n` +
              `For each one give 1 to ${max} tags for what it sounds like, judged by its name, folder and tags. ` + words +
              'Answer with a JSON object only, mapping each number to an array of strings, like {"1":["Rain","Ambience"]}.';
        const map = parseObject(await this.ask(text, null, 900, { batchCount: items.length }));
        const out = {};
        items.forEach((s, i) => { out[s.key] = cleanTags(map[String(i + 1)] || []); });
        return out;
    }
}

function rankModels(ids, prefer = []) {
    const score = id => { const i = prefer.findIndex(re => re.test(id)); return i < 0 ? prefer.length : i; };
    return [...new Set(ids)].filter(id => !/embed|whisper|tts|dall-e|image|moderation|audio|realtime|transcribe|search/i.test(id))
        .sort((a, b) => score(a) - score(b) || a.localeCompare(b));
}

// The first JSON array in an answer (models like to wrap it in words or ``` fences).
function parseTags(text) {
    const m = String(text || '').match(/\[[\s\S]*?\]/);
    if (!m) return [];
    try { return cleanTags(JSON.parse(m[0])); } catch { return []; }
}

function parseObject(text) {
    const m = String(text || '').match(/\{[\s\S]*\}/);
    if (!m) return {};
    try { const o = JSON.parse(m[0]); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}

function cleanTags(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    return list.map(t => String(t || '').replace(/[#"]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30))
        .filter(t => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()))
        .map(t => t.charAt(0).toUpperCase() + t.slice(1))
        .slice(0, 5);
}

// Settings → Sites and Keys → AI → Test: does the key / server answer, and which models are there.
async function testConnection(settings, sdk = null, id = '', log = null) {
    const c = new AiClient(connection(settings, id), sdk, log);
    const models = await c.models();
    // Kept so the model pop-up lists them again next time, without another Test.
    if (models.length) settings.update({ aiModelLists: { ...(settings.get('aiModelLists') || {}), [c.conn.id]: models } });
    return { ok: true, models };
}

AiClient.noEffort = new Set(); // models that rejected reasoning_effort this session
module.exports = { PROVIDERS, connection, AiClient, testConnection, parseTags, parseObject, cleanTags, rankModels };
