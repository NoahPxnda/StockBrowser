// Which of an AI's models to suggest (Settings -> AI and tagging). The panel only needs a cheap, quick model
// (tags from names and pictures, short answers), so the newest small one of each family is marked
// Recommended and listed first. Pure: the panel loads it as a plain script (window.StockAiPick)
// and the tests require() it.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockAiPick = factory();
}(typeof self !== 'undefined' ? self : this, function () {
    const NOT_CHAT = /embed|tts|audio|realtime|transcribe|whisper|image|imagen|video|moderation|search|codex|live|computer|robotics|guard|rerank/i;
    const GOOD = {
        anthropic: /haiku/i,
        openai: /(?:^|-)(?:mini|nano)(?:-|$)/i,
        gemini: /flash/i,
        deepseek: /^deepseek-chat$/i,
        ollama: /vision|llava|gemma3|qwen[\d.]*-?vl|minicpm-v|moondream/i,
        lmstudio: /vision|llava|gemma-?3|qwen[\d.]*-?vl|minicpm-v|moondream/i,
    };
    // Newest first: bigger numbers in the name win, a dated snapshot or preview loses to the plain name.
    const nums = id => (String(id).match(/\d+(?:\.\d+)?/g) || []).map(Number);
    function newer(a, b) {
        const x = nums(a), y = nums(b);
        for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? -1) !== (y[i] ?? -1)) return (y[i] ?? -1) - (x[i] ?? -1);
        return a.length - b.length;
    }
    const isSnapshot = id => /\d{4}-?\d{2}-?\d{2}|\d{8}|preview|exp|latest$/i.test(id);

    // The models sorted for the list: { id, recommended }. At most three are recommended.
    function rank(provider, models) {
        const good = GOOD[provider];
        const ok = (models || []).filter(id => good && good.test(id) && !NOT_CHAT.test(id));
        const clean = ok.filter(id => !isSnapshot(id));
        const rec = new Set((clean.length ? clean : ok).sort(newer).slice(0, 3));
        const rest = (models || []).filter(id => !rec.has(id));
        return [...[...rec].map(id => ({ id, recommended: true })), ...rest.map(id => ({ id, recommended: false }))];
    }
    return { rank };
}));
