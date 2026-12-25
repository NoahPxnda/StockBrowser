// Runs one search on one site, or on every site at once for the "All" tab.
const pixabay = require('./sources/pixabay');
const brave = require('./sources/brave');
const freesound = require('./sources/freesound');
const nasa = require('./sources/nasa');
const archive = require('./sources/archive');
const openverse = require('./sources/openverse');
const polyhaven = require('./sources/polyhaven');
const ambientcg = require('./sources/ambientcg');
const folders = require('./sources/folders');
const unsplash = require('./sources/unsplash');
const wikimedia = require('./sources/wikimedia');
const youtube = require('./sources/youtube');
const jamendo = require('./sources/jamendo');
const giphy = require('./sources/giphy');
const klipy = require('./sources/klipy');
const flickr = require('./sources/flickr');
const smithsonian = require('./sources/smithsonian');
const shutterstock = require('./sources/shutterstock');
const coverr = require('./sources/coverr');
const europeana = require('./sources/europeana');
const loc = require('./sources/loc');
const ccmixter = require('./sources/ccmixter');
const sfxmint = require('./sources/sfxmint');
const magnific = require('./sources/magnific');
const texel3d = require('./sources/texel3d');
const matlib = require('./sources/matlib');
const { met, cleveland } = require('./sources/museums');
const { applyFilters } = require('./filters');
const { isMusic } = require('./sources/common');
const searchDefaults = require('./searchdefaults');

// Order matters: when the same clip comes back from two sites, the one listed first wins
// (a site's own result beats the copy an aggregator like Openverse found).
const SOURCES = { folders, pixabay, brave, unsplash, giphy, klipy, freesound, jamendo, youtube, polyhaven, ambientcg, texel3d, matlib, nasa, archive, wikimedia, met, cleveland, flickr, smithsonian, shutterstock, coverr, europeana, loc, ccmixter, sfxmint, magnific, openverse };
const KEY_SETTING = { pixabay: 'pixabayKey', brave: 'braveKey', freesound: 'freesoundKey', unsplash: 'unsplashKey', youtube: 'youtubeKey', jamendo: 'jamendoKey', giphy: 'giphyKey', klipy: 'klipyKey', flickr: 'flickrKey', smithsonian: 'smithsonianKey', shutterstock: 'shutterstockKey', coverr: 'coverrKey', europeana: 'europeanaKey', texel3d: 'texel3dKey', magnific: 'magnificKey' };

// The panel's types and what the sites are asked for. Sound and Music are both sounds (one
// library entry, one key); a site that knows the difference is asked for the right one, and
// results are then sorted by category: Music shows music, Sound shows everything else.
const ASK = {
    audio: { kind: 'audio', audioCategory: 'sound_effect' },
    music: { kind: 'audio', audioCategory: 'music' },
    illustration: { kind: 'image', illustration: true },
};
// shortSeconds > 0: unlabelled audio of a known length under it is Sound only (never turned into Music).
function fitsType(a, kind, shortSeconds = 0, duration = a.duration) {
    const short = shortSeconds > 0 && !a.category && duration > 0 && duration < shortSeconds;
    if (kind === 'music') return isMusic(a) || (!a.category && !short); // sites that can't tell show under both
    if (kind === 'audio') return !isMusic(a);
    return true;
}
const CACHE_MS = 30 * 60 * 1000; // Pixabay asks for results to be cached; it also saves rate limit.
const PER_PAGE = 30;

const CANCELLED = { items: [], hasMore: false, cancelled: true };

class Searcher {
    constructor(settings, fetchFn = fetch, log = null) {
        this.settings = settings;
        this.fetchFn = fetchFn;
        this.log = log;
        this.cache = new Map();
    }

    // Switched off: chosen in Settings, or a start-off site the user hasn't seen yet.
    offSources() {
        const known = this.settings.get('knownSources') || [];
        const fresh = Object.keys(SOURCES).filter(n => SOURCES[n].DEFAULT_OFF && !known.includes(n));
        return [...(this.settings.get('disabledSources') || []), ...fresh];
    }

    sourcesFor(site, kind, forAll = false) {
        const disabled = this.offSources();
        const off = [...disabled, ...(this.settings.get('notInAll') || [])];
        const names = site === 'all' ? Object.keys(SOURCES).filter(n => !off.includes(n)) : [site];
        // A site's NOT_IN_ALL_KINDS (NASA sound: mostly hours of live coverage) are only searched on the site's own tab.
        const inAll = site === 'all' || forAll;
        return names.filter(n => SOURCES[n] && !disabled.includes(n) && SOURCES[n].KINDS.includes(kind)
            && !(inAll && SOURCES[n].NOT_IN_ALL_KINDS?.includes(kind)));
    }

    // Sites we search directly with a key; Openverse skips their content so it isn't shown twice.
    // Without a Freesound key, Openverse's copy of Freesound is the only way to get those sounds, so it stays.
    // A switched-off Freesound (or one left out of "All" while searching All) counts as not
    // searched, so its sounds come through Openverse instead.
    nativeSources(forAll = false) {
        const off = [...this.offSources(), ...(forAll ? this.settings.get('notInAll') || [] : [])];
        return this.settings.get('freesoundKey') && !off.includes('freesound') ? ['freesound'] : [];
    }

    // The site fetch with the search's cancel signal added to whatever signal (timeout) the caller sets.
    abortable(signal) {
        return (url, opts = {}) => this.fetchFn(url, { ...opts, signal: opts.signal ? AbortSignal.any([signal, opts.signal]) : signal });
    }

    async searchOne(name, params, { signal } = {}) {
        const finish = this.log?.begin?.('search', 'provider', {
            provider: Object.hasOwn(SOURCES, name) ? name : 'unknown',
            kind: ['video', 'image', 'illustration', 'texture', 'audio', 'music', 'gif'].includes(params.kind) ? params.kind : 'unknown',
        });
        let cacheHit = false;
        try {
            const keyState = KEY_SETTING[name] ? (this.settings.get(KEY_SETTING[name]) ? 1 : 0) : 'free';
            const cacheKey = JSON.stringify([name, params, keyState]);
            const hit = name !== 'folders' && this.cache.get(cacheKey); // folders have their own index
            if (hit && Date.now() - hit.at < CACHE_MS) {
                cacheHit = true;
                finish?.(null, { cacheHit, resultCount: hit.result.items.length, ...(Number.isFinite(hit.result.retries) ? { retries: hit.result.retries } : {}) });
                return hit.result;
            }
            const result = await SOURCES[name].search({ ...params, page: params.page || 1, perPage: params.perPage || PER_PAGE }, {
                key: KEY_SETTING[name] ? this.settings.get(KEY_SETTING[name]) : null, fetchFn: signal ? this.abortable(signal) : this.fetchFn, settings: this.settings,
                tagsOf: this.tagsOf || null, readTags: this.readTags || null,
            });
            if (signal?.aborted) { finish?.(null, { cacheHit, resultCount: 0 }); return CANCELLED; }
            if (name !== 'folders') this.cache.set(cacheKey, { at: Date.now(), result });
            if (this.cache.size > 300) this.cache.delete(this.cache.keys().next().value);
            finish?.(null, { cacheHit, resultCount: result.items.length, ...(Number.isFinite(result.retries) ? { retries: result.retries } : {}) });
            return result;
        } catch (error) {
            if (signal?.aborted) { finish?.(null, { cacheHit, resultCount: 0 }); return CANCELLED; }
            finish?.(error, { cacheHit, ...(Number.isFinite(error?.retries) ? { retries: error.retries } : {}) });
            throw error;
        }
    }

    // params: { query, site, kind, orientation, minQuality, sort, page, maxDuration, cc0Only, commercialOnly, gifType }
    // kind is the panel's type: video | image | texture | audio (Sound) | music | gif.
    // `filters` are applied to the results afterwards (see filters.js).
    // `skip` lists sources already exhausted on earlier pages.
    // `this.categoryOverrides()` (set by main.js): the user's music / sound effect corrections by key.
    // `this.tagsOf(key)` (set by main.js): a file's tag names, for "Your folders" (search and the Tag filter).
    // `alsoKinds` (an Image search that also covers Textures / Illustrations): one search per kind, results interleaved.
    async search({ alsoKinds, ...args }) {
        const extra = (alsoKinds || []).filter(k => k && k !== (args.kind || 'video'));
        if (!extra.length) return this.searchKind(args);
        const runs = await Promise.all([args.kind, ...extra].map(kind => this.searchKind({ ...args, kind })));
        if (args.signal?.aborted) return runs[0];
        const ok = runs.filter(r => !r.unsupported);
        if (!ok.length) return runs[0];
        const seen = new Set();
        const lists = ok.map(r => r.items.filter(a => !seen.has(a.key) && seen.add(a.key)));
        // A site may support only one of the merged kinds. Only sites still paging have
        // a total in a run without also appearing in that run's exhausted list.
        const totals = new Map();
        const paging = new Set();
        for (const run of ok) {
            for (const [name, total] of Object.entries(run.totals || {})) {
                totals.set(name, (totals.get(name) || 0) + total);
                if (!run.exhausted.includes(name)) paging.add(name);
            }
        }
        const items = interleave(lists);
        return { ...ok[0],
            items,
            hiddenItems: hiddenOnly(ok.map(r => r.hiddenItems || []), items),
            hidden: ok.reduce((n, r) => n + (r.hidden || 0), 0),
            duplicates: ok.reduce((n, r) => n + (r.duplicates || 0), 0) + lists.reduce((n, l, i) => n + ok[i].items.length - l.length, 0),
            missingKeys: [...new Set(ok.flatMap(r => r.missingKeys || []))],
            errors: ok.flatMap(r => r.errors || []),
            hasMore: ok.some(r => r.hasMore),
            exhausted: [...new Set(ok.flatMap(r => r.exhausted))].filter(n => !paging.has(n)),
            totals: Object.fromEntries(totals),
            ...(ok.every(r => r.counts) ? { counts: Object.fromEntries(['n', 'groups', 'ungrouped'].map(k => [k, ok.reduce((t, r) => t + r.counts[k], 0)])) } : {}) };
    }

    async searchKind({ site = 'all', kind = 'video', skip = [], filters = {}, forAll = false, signal, defaultsContext, ...params }) {
        const names = this.sourcesFor(site, kind, forAll);
        if (!names.length) {
            const which = site === 'all' ? 'None of the sites' : SOURCES[site]?.label || site;
            return { items: [], errors: [], hasMore: false, exhausted: [], unsupported: `${which} offers ${kindLabel(kind)}.` };
        }
        const query = (params.query || '').trim();
        const extra = { hasNative: this.nativeSources(forAll || site === 'all') };
        // On "All", sites without a key are left out quietly (one hint instead of an error per site).
        const missingKeys = site === 'all' ? names.filter(n => KEY_SETTING[n] && !this.settings.get(KEY_SETTING[n])) : [];
        const run = names.filter(n => !skip.includes(n) && !missingKeys.includes(n));
        const ask = ASK[kind] || { kind };
        const shortSeconds = this.settings.get('shortAudioSoundSeconds');
        // Folders totals its whole list, not only the page, with the same rules the page goes through below.
        // Frame rates of your own files are looked up only while that filter is on (never read here).
        const withFps = a => (filters.fps && this.knownFps ? { ...a, fps: this.knownFps(a) } : a);
        const keep = a => fitsType(a, kind, shortSeconds) && applyFilters([{ ...withFps(a) }], { ...filters, orientation: params.orientation }).length > 0;
        // Playlists only on YouTube's own tab (they cost a second search there).
        const lists = site === 'youtube' && !forAll && this.settings.get('youtubePlaylists') !== false;
        const context = defaultsContext ? JSON.parse(JSON.stringify(defaultsContext)) : null;
        const effective = Object.fromEntries(run.map(n => [n, context && n !== 'folders'
            ? searchDefaults.request(searchDefaults.resolve(context.defaults, kind, n, context.explicit), kind) : null]));
        const settled = await Promise.all(run.map(async n => {
            try {
                const own = { ...(n === 'openverse' ? extra : {}), ...(n === 'youtube' ? { playlists: lists } : {}), ...(n === 'folders' ? { groups: site === 'folders' && !forAll, division: kind, keep, ...(filters.fps && this.knownFps ? { rateFits: a => applyFilters([withFps(a)], { fps: filters.fps }).length > 0 } : {}) } : {}) };
                const request = effective[n];
                const { filters: postFilters, ...native } = request || {};
                return { name: n, ...(await this.searchOne(n, { ...params, ...native, filters: postFilters || filters, ...own, query, ...ask }, { signal })) };
            } catch (e) {
                // A TypeError is a parser tripping on an odd answer; its text means nothing to the user.
                const message = e instanceof TypeError ? `${SOURCES[n]?.label || n} sent results that could not be read.` : e.message;
                return { name: n, items: [], hasMore: false, error: { source: n, message, needsKey: !!e.needsKey } };
            }
        }));
        if (signal?.aborted) return { ...CANCELLED, items: [], errors: [] };
        const fixes = this.categoryOverrides ? this.categoryOverrides() : {};
        const fixed = r => r.items.map(a => (fixes[a.key] ? { ...a, category: fixes[a.key] } : a));
        // Music under Sound (and the other way round) is sorted out, not "hidden by filters".
        const typed = settled.map(r => fixed(r).filter(a => fitsType(a, kind, shortSeconds, this.knownDuration ? this.knownDuration(a) : a.duration)).map(withFps));
        // The shape is filtered here too: many sites' searches ignore it (NASA, Wikimedia, The Met, GIFs, folders...).
        const kept = typed.map((list, i) => {
            const request = effective[settled[i].name];
            return tooLongForSound(applyFilters(list, request ? request.filters : { ...filters, orientation: params.orientation }), kind, this.settings.get('youtubeMaxMinutes'));
        });
        const { items, dupes } = dedupe(settled.map(r => r.name), kept);
        const shown = kept.map(list => new Set(list));
        return {
            items,
            hiddenItems: hiddenOnly(typed.map((list, i) => list.filter(a => !shown[i].has(a))), items),
            hidden: typed.reduce((n, list, i) => n + list.length - kept[i].length, 0),
            duplicates: dupes,
            missingKeys: missingKeys.map(n => SOURCES[n].label),
            errors: settled.filter(r => r.error).map(r => r.error),
            hasMore: settled.some(r => r.hasMore),
            exhausted: [...skip, ...missingKeys, ...settled.filter(r => !r.hasMore).map(r => r.name)],
            totals: Object.fromEntries(settled.map(r => [r.name, r.total || 0])),
            ...(site === 'folders' && settled[0]?.counts ? { counts: settled[0].counts } : {}),
        };
    }
}

// Sound and Music leave out long YouTube results (full albums, hour-long mixes); maxMinutes 0 = no limit.
// A result whose length isn't known stays.
function tooLongForSound(list, kind, maxMinutes = 30) {
    const limit = Number(maxMinutes ?? 30) * 60;
    if (!limit || (kind !== 'audio' && kind !== 'music')) return list;
    return list.filter(a => !(a.source === 'youtube' && a.duration > limit));
}

// One result per key. Lists arrive in SOURCES order, so earlier sites win; the survivors
// are then interleaved (a1 b1 c1 a2 ...) so "All" doesn't show one site's whole page first.
function dedupe(names, lists) {
    const seen = new Set();
    let dupes = 0;
    const unique = lists.map(list => list.filter(a => {
        if (seen.has(a.key)) { dupes++; return false; }
        seen.add(a.key);
        return true;
    }));
    return { items: interleave(unique), dupes };
}

// What the filters dropped, mixed like the results: each key once, and none that another site or kind shows.
function hiddenOnly(lists, shown) {
    const seen = new Set(shown.map(a => a.key));
    return interleave(lists).filter(a => !seen.has(a.key) && seen.add(a.key));
}

function kindLabel(kind) {
    return { video: 'no videos', image: 'no images', illustration: 'no illustrations', audio: 'no sound effects', music: 'no music', texture: 'no textures', gif: 'no GIFs' }[kind] || 'nothing';
}

function interleave(lists) {
    const out = [];
    const max = Math.max(0, ...lists.map(l => l.length));
    for (let i = 0; i < max; i++) for (const l of lists) if (l[i]) out.push(l[i]);
    return out;
}

// Results from NASA and the Internet Archive don't include their files; look them up once needed.
async function resolveAsset(asset, fetchFn = fetch) {
    if (!asset.lazy) return asset;
    const src = SOURCES[asset.source];
    if (!src || !src.resolve) return asset;
    const full = await src.resolve(asset, fetchFn);
    if (!full.variants.length) throw new Error('This item has no file the app can use.');
    return full;
}

function sourceInfo() {
    return Object.values(SOURCES).map(s => ({
        notInAllKinds: s.NOT_IN_ALL_KINDS || [],
        name: s.NAME, label: s.label, kinds: s.KINDS, keyUrl: s.keyUrl, needsKey: !!KEY_SETTING[s.NAME], paid: !!s.PAID, aiOnly: !!s.AI_ONLY, keySetting: KEY_SETTING[s.NAME] || null,
    }));
}

// Sites added in an update that start switched off are switched off once, the first time
// they're seen; after that the user's choice in Settings → Sites stands.
function applyNewSourceDefaults(settings) {
    const known = settings.get('knownSources') || [];
    const fresh = Object.keys(SOURCES).filter(n => !known.includes(n));
    if (!fresh.length) return false;
    const off = new Set(settings.get('disabledSources') || []);
    const notInAll = new Set(settings.get('notInAll') || []);
    for (const n of fresh) if (SOURCES[n].DEFAULT_OFF) off.add(n);
    for (const n of fresh) if (SOURCES[n].DEFAULT_NOT_IN_ALL) notInAll.add(n);
    settings.update({ disabledSources: [...off], notInAll: [...notInAll], knownSources: Object.keys(SOURCES) });
    return true;
}

module.exports = { tooLongForSound, Searcher, interleave, dedupe, resolveAsset, sourceInfo, applyNewSourceDefaults, fitsType, kindLabel, SOURCES, KEY_SETTING };
