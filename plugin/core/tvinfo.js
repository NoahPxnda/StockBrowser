// Show, season and episode information for series folders, from TVmaze (https://www.tvmaze.com):
// free, no key. Data is CC BY-SA 4.0 by TVmaze: the panel shows "from TVmaze" with a link and
// keeps every answer on disk (30 days; "not found" 7 days) so each show is asked for once.
//
// The AI (when one is connected) only helps to NAME a show when the folder name alone finds nothing
// ("[SubsPlease] Shingeki no Kyojin S2" -> "Attack on Titan"). It returns a name; nothing else.
// No file is ever moved or renamed (tests/ai_never_reorganizes.test.js).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TTL_MS = 30 * 24 * 3600 * 1000;
const MISS_MS = 7 * 24 * 3600 * 1000;
const API = 'https://api.tvmaze.com';
const ATTRIBUTION = { label: 'TVmaze', url: 'https://www.tvmaze.com' };

// "[Group] Show Name (2019) S02 1080p BluRay x265" -> "Show Name"
function cleanShowName(raw) {
    let s = String(raw || '');
    s = s.replace(/\[[^\]]*\]|\{[^}]*\}/g, ' ');
    s = s.replace(/\((?:19|20)\d\d\)|\b(?:19|20)\d\d\b/g, ' ');
    s = s.replace(/\b(?:season|staffel|saison|series|s)[\s._-]*\d{1,2}\b/ig, ' ');
    s = s.replace(/\b(?:complete|batch|bluray|blu-ray|bdrip|brrip|web-?dl|webrip|hdtv|dvdrip|x26[45]|h\.?26[45]|hevc|av1|aac|flac|10bit|8bit|1080p|720p|480p|2160p|4k|uhd|dual[\s._-]*audio|multi[\s._-]*subs?|eng(?:lish)?|jpn|sub(?:bed)?|dub(?:bed)?)\b/ig, ' ');
    s = s.replace(/[._]+/g, ' ').replace(/\s+-\s+.*$/, '').replace(/\s+/g, ' ').replace(/\s*[(\[]$/, '').trim();
    return s;
}

const stripHtml = h => String(h || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&rsquo;/g, "'").replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

class TvInfo {
    // cacheDir(): a folder for the answers; fetchFn: fetch (tests pass a fake).
    constructor({ cacheDir, fetchFn = fetch }) {
        this.cacheDir = cacheDir;
        this.fetchFn = fetchFn;
        this.memo = new Map();
    }

    file(name) {
        return path.join(this.cacheDir(), `tv-${crypto.createHash('sha1').update(String(name).toLowerCase()).digest('hex').slice(0, 16)}.json`);
    }

    // The show for a (folder) name, or null: { id, name, url, image, summary, episodes: [{ season, number, name, airdate, summary, url }] }.
    // suggest(rawName): optional async helper (the AI) that proposes a better name when the folder name finds nothing.
    async show(rawName, { suggest = null } = {}) {
        const name = cleanShowName(rawName);
        if (!name) return null;
        const hit = this.read(name);
        if (hit !== undefined) return hit;
        try {
            let show = await this.fetchShow(name);
            if (!show && suggest) {
                const better = cleanShowName(await Promise.resolve(suggest(rawName)).catch(() => ''));
                if (better && better.toLowerCase() !== name.toLowerCase()) show = this.read(better) ?? await this.fetchShow(better);
            }
            this.write(name, show);
            return show;
        } catch {
            return null; // offline or busy: nothing is remembered, the next try asks again
        }
    }

    // Ask TVmaze again for this show next time (the answer, or the "not found", is dropped).
    forget(rawName) {
        const name = cleanShowName(rawName);
        if (!name) return;
        this.memo.delete(name.toLowerCase());
        try { fs.rmSync(this.file(name), { force: true }); } catch { /* nothing saved */ }
    }

    read(name) {
        const key = name.toLowerCase();
        if (this.memo.has(key)) return this.memo.get(key);
        try {
            const e = JSON.parse(fs.readFileSync(this.file(name), 'utf8'));
            if (Date.now() - e.at < (e.show ? TTL_MS : MISS_MS)) { this.memo.set(key, e.show); return e.show; }
        } catch { /* not asked yet */ }
        return undefined;
    }

    write(name, show) {
        this.memo.set(name.toLowerCase(), show);
        try { fs.writeFileSync(this.file(name), JSON.stringify({ at: Date.now(), show })); } catch { /* the answer is just asked again next time */ }
        if (show) try { fs.writeFileSync(this.file(show.name), JSON.stringify({ at: Date.now(), show })); } catch { /* same */ }
    }

    // null: TVmaze has no such show. Offline or busy throws (show() then remembers nothing).
    async fetchShow(name) {
        const r = await this.fetchFn(`${API}/singlesearch/shows?q=${encodeURIComponent(name)}&embed=episodes`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
        if (r.status === 404) return null;
        if (!r.ok) throw new Error('TVmaze is busy');
        const s = await r.json();
        return {
            id: s.id, name: s.name, url: s.url, image: (s.image && (s.image.medium || s.image.original)) || '',
            summary: stripHtml(s.summary), premiered: s.premiered || '',
            episodes: ((s._embedded && s._embedded.episodes) || []).map(e => ({ season: e.season, number: e.number, name: e.name, airdate: e.airdate || '', summary: stripHtml(e.summary), url: e.url })),
        };
    }

    // Automatic setup uses all search hits: singlesearch cannot disambiguate identical titles.
    async lookup(rawName, { signal } = {}) {
        const name = cleanShowName(rawName), key = `verified:${name}`;
        if (!name) return { outcome: 'no-match' };
        const cached = this.read(key);
        if (cached !== undefined) return cached ? { outcome: 'found', show: cached } : { outcome: 'no-match' };
        const get = async endpoint => {
            signal?.throwIfAborted();
            const response = await this.fetchFn(`${API}${endpoint}`, { redirect: 'error', headers: { Accept: 'application/json' },
                signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(15000)]) });
            if (response.status === 404) return null;
            if (!response.ok) throw new Error('TVmaze unavailable');
            const data = response.body ? JSON.parse((await require('./enrichmentcovers').readCapped(response, 8 * 1024 * 1024)).toString('utf8')) : await response.json();
            signal?.throwIfAborted();
            return data;
        };
        try {
            const hits = await get(`/search/shows?q=${encodeURIComponent(name)}`);
            if (hits !== null && (!Array.isArray(hits) || hits.length > 100)) throw new Error('Invalid TVmaze search');
            const identity = x => String(x || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
            const exact = new Map((hits || []).filter(h => Number.isSafeInteger(h?.show?.id) && h.show.id > 0 && identity(h.show.name) === identity(name)).map(h => [h.show.id, h.show]));
            if (exact.size !== 1) {
                if (exact.size > 1) return { outcome: 'ambiguous' };
                this.write(key, null); return { outcome: 'no-match' };
            }
            const id = [...exact.keys()][0];
            const raw = await get(`/shows/${id}`);
            const seasons = await get(`/shows/${id}/seasons`);
            const episodes = await get(`/shows/${id}/episodes?specials=1`);
            const valid = x => x && Number.isSafeInteger(x.id) && x.id > 0 && typeof x.name === 'string';
            if (!valid(raw) || raw.id !== id || !Array.isArray(seasons) || seasons.length > 200 || !Array.isArray(episodes) || episodes.length > 20000
                || seasons.some(x => !x || !Number.isSafeInteger(x.id) || x.id <= 0 || !Number.isInteger(x.number) || x.number < 0)
                || episodes.some(x => !valid(x) || !Number.isInteger(x.season) || x.season < 0 || x.number !== null && (!Number.isInteger(x.number) || x.number < 0))) throw new Error('Invalid TVmaze details');
            const image = x => { const url = String(x?.image?.medium || x?.image?.original || ''); return url.length <= 2048 && /^https:\/\/static\.tvmaze\.com\//.test(url) ? url : ''; };
            const show = { id, name: raw.name, url: `https://www.tvmaze.com/shows/${id}`, summary: stripHtml(raw.summary).slice(0, 20000), image: image(raw),
                seasons: seasons.map(x => ({ id: x.id, number: x.number, name: String(x.name || '').slice(0, 300), image: image(x) })),
                episodes: episodes.map(x => ({ id: x.id, season: x.season, number: x.number, name: x.name.slice(0, 300), summary: stripHtml(x.summary).slice(0, 20000),
                    airdate: String(x.airdate || '').slice(0, 20), url: `https://www.tvmaze.com/episodes/${x.id}`, image: image(x) })) };
            this.write(key, show);
            return { outcome: 'found', show };
        } catch { signal?.throwIfAborted(); return { outcome: 'unavailable' }; }
    }

    // One episode of a show, or null.
    static episode(show, season, number) {
        if (!show || number == null) return null;
        const eps = show.episodes || [];
        if (season == null) return null;
        const matches = eps.filter(e => e.season === season && e.number === number);
        return matches.length === 1 ? matches[0] : null;
    }

    // Episodes of every show asked for so far whose name or summary fits a plain-words description,
    // best first: [{ show, season, number, name, summary, score }].
    search(text, { limit = 8 } = {}) {
        const words = String(text || '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2 && !STOP.has(w));
        if (!words.length) return [];
        const out = [];
        let files = [];
        try { files = fs.readdirSync(this.cacheDir()).filter(f => /^tv-[0-9a-f]{16}\.json$/.test(f)); } catch { return []; }
        const seen = new Set();
        for (const f of files) {
            let show;
            try { show = JSON.parse(fs.readFileSync(path.join(this.cacheDir(), f), 'utf8')).show; } catch { continue; }
            if (!show || seen.has(show.id)) continue;
            seen.add(show.id);
            const showHay = show.name.toLowerCase();
            for (const e of show.episodes || []) {
                const hay = `${e.name} ${e.summary}`.toLowerCase();
                let score = 0;
                for (const w of words) { if (hay.includes(w)) score += 1; if (showHay.includes(w)) score += 0.5; }
                if (score >= Math.max(1, words.length * 0.4)) out.push({ show: show.name, season: e.season, number: e.number, name: e.name, summary: e.summary.slice(0, 400), score });
            }
        }
        return out.sort((a, b) => b.score - a.score).slice(0, limit);
    }
}

const STOP = new Set(['the', 'and', 'that', 'this', 'with', 'where', 'when', 'what', 'which', 'episode', 'show', 'there', 'their', 'they', 'then', 'from', 'about', 'into', 'have', 'has', 'was', 'were', 'for', 'one']);

module.exports = { TvInfo, cleanShowName, stripHtml, ATTRIBUTION };
