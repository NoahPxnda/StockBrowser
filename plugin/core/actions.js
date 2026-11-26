// The action palette's pure logic (Ctrl+K): the action registry, the matcher, random sampling,
// the nouns for each type and the seed words for "random with no search text".
// A UMD module like core/selection.js: the panel loads it as window.StockActions, tests require() it,
// and the main process uses sample() for the random picks.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockActions = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const MAX_RESULTS = 8;
    const MAX_COUNT = 200;

    // kind -> [singular, plural]; Collections with no type filter ('') say "item".
    const NOUNS = {
        video: ['clip', 'clips'], image: ['image', 'images'], texture: ['texture', 'textures'],
        gif: ['GIF', 'GIFs'], audio: ['sound', 'sounds'], music: ['song', 'songs'],
    };
    const noun = (kind, n = 1) => (NOUNS[kind] || ['item', 'items'])[n === 1 ? 0 : 1];

    const SEED_WORDS = {
        video: ['ocean', 'city', 'forest', 'clouds', 'fire', 'rain', 'traffic', 'sunset', 'mountains', 'river', 'snow', 'crowd', 'desert', 'waves', 'night', 'flowers', 'smoke', 'street', 'sky', 'birds'],
        image: ['mountain', 'beach', 'coffee', 'office', 'garden', 'architecture', 'food', 'portrait', 'sky', 'flowers', 'street', 'forest', 'winter', 'bridge', 'animals', 'abstract', 'workspace', 'travel', 'lake', 'sunrise'],
        texture: ['wood', 'concrete', 'marble', 'metal', 'fabric', 'paper', 'stone', 'brick', 'grunge', 'leather', 'sand', 'rust', 'plaster', 'bark', 'gravel', 'tiles', 'foam', 'ice', 'moss', 'canvas'],
        gif: ['happy', 'funny', 'wow', 'cat', 'dance', 'thumbs up', 'laugh', 'clap', 'confused', 'celebrate', 'cool', 'sleepy', 'facepalm', 'dog', 'shrug', 'party', 'thinking', 'surprised', 'high five', 'nope'],
        audio: ['whoosh', 'impact', 'click', 'rain', 'footsteps', 'door', 'explosion', 'wind', 'crowd', 'glass', 'engine', 'water', 'beep', 'swish', 'thunder', 'bell', 'fire', 'laser', 'bird', 'rumble'],
        music: ['ambient', 'cinematic', 'piano', 'upbeat', 'acoustic', 'electronic', 'calm', 'epic', 'jazz', 'lofi', 'corporate', 'happy', 'guitar', 'dark', 'rock', 'chill', 'orchestral', 'dramatic', 'folk', 'funk'],
    };

    // Partial Fisher-Yates: n distinct items in random order; the input is left alone.
    function sample(list, n, rand = Math.random) {
        const a = list.slice();
        const k = Math.max(0, Math.min(a.length, Math.floor(n)));
        for (let i = 0; i < k; i++) {
            const j = i + Math.floor(rand() * (a.length - i));
            [a[i], a[j]] = [a[j], a[i]];
        }
        return a.slice(0, k);
    }

    function seedWord(kind, rand = Math.random) {
        const words = SEED_WORDS[kind] || SEED_WORDS.video;
        return words[Math.floor(rand() * words.length) % words.length];
    }

    function clampCount(n, def = 20) {
        const v = Math.floor(Number(n));
        if (!Number.isFinite(v) || v < 1) return def;
        return Math.min(MAX_COUNT, v);
    }

    const words = s => String(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const isSubsequence = (needle, hay) => {
        let i = 0;
        for (const c of hay) if (c === needle[i]) i++;
        return i === needle.length;
    };

    // action: { id, title(ctx), keywords: string, when(ctx), run(ctx, arg) }
    function createRegistry() {
        const list = [];
        const titleOf = (a, ctx) => (typeof a.title === 'function' ? a.title(ctx) : a.title);
        const available = ctx => list.filter(a => !a.when || a.when(ctx));

        function match(text, ctx, recent = []) {
            let q = String(text || '').trim().toLowerCase();
            const arg = {};
            const m = q.match(/(?:^|\s)(\d+)$/);
            if (m) { arg.count = clampCount(m[1]); q = q.slice(0, m.index).trim(); }
            const rank = id => { const i = recent.indexOf(id); return i < 0 ? Infinity : i; };
            const order = new Map(list.map((a, i) => [a, i]));
            const qWords = words(q);
            const scored = [];
            for (const a of available(ctx)) {
                const title = titleOf(a, ctx);
                const lower = title.toLowerCase();
                let tier = 0;
                if (!qWords.length) tier = 3;
                else {
                    const hay = words(`${title} ${a.keywords || ''}`);
                    const prefixes = qWords.every(w => hay.some(h => h.startsWith(w)));
                    if (lower.startsWith(q)) tier = 3;
                    else if (prefixes) tier = 2;
                    else if (isSubsequence(q.replace(/\s+/g, ''), lower.replace(/\s+/g, ''))) tier = 1;
                }
                if (tier) scored.push({ a, tier, title });
            }
            scored.sort((x, y) => y.tier - x.tier || rank(x.a.id) - rank(y.a.id) || order.get(x.a) - order.get(y.a));
            return scored.slice(0, MAX_RESULTS).map(s => ({ action: s.a, title: s.title, arg }));
        }

        return { add: a => { list.push(a); return a; }, available, match };
    }

    // Scope actions (chunk 216). Online, Folders and Library have buttons; Collections has none, so "Show collections"
    // is always offered; Project is reached from Library with the Project filter.
    const SCOPES = [['online', 'Online'], ['disk', 'Folders'], ['folders', 'Library'], ['library', 'Project']];
    function addScopeActions(registry, goScope) {
        for (const [scope, label] of SCOPES) {
            registry.add({ id: `go-${scope}`, title: `Go to ${label}`, keywords: 'open tab section', hint: 'go', when: ctx => ctx.scope !== scope, run: () => goScope(scope) });
        }
        registry.add({ id: 'show-collections', title: 'Show collections', keywords: 'starred saved collection', hint: 'go', run: () => goScope('collections') });
    }

    return { createRegistry, addScopeActions, sample, noun, seedWord, clampCount, SEED_WORDS, NOUNS, MAX_RESULTS };
});
