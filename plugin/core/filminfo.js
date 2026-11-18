// Film details from TMDB (https://www.themoviedb.org), using the user's own free key.
// "This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB."
// TMDB data is never sent to an AI, and nothing from it is kept longer than the terms allow (6 months).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { episodeNumber } = require('./foldergroups');
const { cleanShowName } = require('./tvinfo');

const API = 'https://api.themoviedb.org/3';
const HIT_MS = 30 * 24 * 3600 * 1000;
const MISS_MS = 7 * 24 * 3600 * 1000;
const ATTRIBUTION = { label: 'TMDB', url: 'https://www.themoviedb.org' };
const norm = s => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// { title, year } for a film file, or null. Needs a release year in the file or its folder and no episode marker.
function parseFilm(file) {
    const n = episodeNumber(file);
    if (n.season !== null || n.episode !== null) return null;
    const max = new Date().getFullYear() + 1, ok = y => y >= 1888 && y <= max;
    const years = text => [...String(text).matchAll(/(?<![\d])(\d{4})(?![\d])/g)].filter(m => ok(Number(m[1])));
    // A bare year is only a release year when a release tag follows it; "Drone sunrise 2023" is a stock clip.
    const TAG = /^[\s._-]*(?:\d{3,4}p|4k|uhd|blu-?ray|bdrip|brrip|web-?dl|web-?rip|dvd(?:rip)?|hdtv|hdr|x26[45]|h\.?26[45]|remux)/i;
    const pick = text => { const all = years(text), wrapped = all.filter(m => /[([]/.test(text[m.index - 1] || '')); return (wrapped.length ? wrapped : all.filter(m => TAG.test(text.slice(m.index + 4)))).at(-1); };
    for (const text of [path.basename(String(file)).replace(/\.[^.]+$/, ''), path.basename(path.dirname(String(file)))]) {
        const m = pick(text);
        const title = m && cleanShowName(text.slice(0, m.index).replace(/[([\s._-]+$/, ''));
        if (title) return { title, year: Number(m[1]) };
    }
    return null;
}

class FilmInfo {
    constructor({ cacheDir, fetchFn = fetch, key = () => '' }) { Object.assign(this, { cacheDir, fetchFn, key }); }

    file(name) { return path.join(this.cacheDir(), `film-${crypto.createHash('sha1').update(name).digest('hex').slice(0, 16)}.json`); }
    read(name) {
        try { const e = JSON.parse(fs.readFileSync(this.file(name), 'utf8')); if (Date.now() - e.at < (e.result.outcome === 'found' ? HIT_MS : MISS_MS)) return e.result; } catch { /* not asked yet */ }
        return null;
    }
    write(name, result) { try { fs.writeFileSync(this.file(name), JSON.stringify({ at: Date.now(), result })); } catch { /* asked again next time */ } }

    // { outcome: found | review | no-match | no-key | unauthorized | unavailable, film? }
    async lookup(title, year, { signal } = {}) {
        const key = String(typeof this.key === 'function' ? this.key() : this.key || '').trim();
        if (!key || !title) return { outcome: 'no-key' };
        const name = `${norm(title)}|${year}`, cached = this.read(name);
        if (cached) return cached;
        const token = /^[\w-]+\.[\w-]+\.[\w-]+$/.test(key) && !/^[a-f0-9]{32}$/i.test(key);
        const search = async y => {
            signal?.throwIfAborted();
            const q = new URLSearchParams({ query: title, primary_release_year: String(y), include_adult: 'false', ...(token ? {} : { api_key: key }) });
            const res = await this.fetchFn(`${API}/search/movie?${q}`, { redirect: 'error', signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(15000)]),
                headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${key}` } : {}) } });
            if (res.status === 401 || res.status === 403) throw Object.assign(new Error('rejected'), { auth: true });
            if (!res.ok) throw new Error('TMDB unavailable');
            const data = res.body ? JSON.parse((await require('./enrichmentcovers').readCapped(res, 2 * 1024 * 1024)).toString('utf8')) : await res.json();
            if (!Array.isArray(data?.results) || data.results.length > 100) throw new Error('Invalid TMDB answer');
            signal?.throwIfAborted();
            return data.results.filter(r => Number.isSafeInteger(r?.id) && r.id > 0 && (norm(r.title) === norm(title) || norm(r.original_title) === norm(title)));
        };
        const yearOf = r => Number(String(r.release_date || '').slice(0, 4));
        const result = value => { this.write(name, value); return value; };
        try {
            const exact = new Map((await search(year)).filter(r => yearOf(r) === year).map(r => [r.id, r]));
            if (exact.size > 1) return result({ outcome: 'review' });
            if (!exact.size) {
                // A remake or release-year drift is uncertain, never silently matched.
                const near = [...await search(year - 1), ...await search(year + 1)].some(r => Math.abs(yearOf(r) - year) === 1);
                return result({ outcome: near ? 'review' : 'no-match' });
            }
            const r = [...exact.values()][0], poster = /^\/[\w-]+\.(jpg|png)$/.test(r.poster_path || '') ? `https://image.tmdb.org/t/p/w500${r.poster_path}` : '';
            return result({ outcome: 'found', film: { id: r.id, title: r.title, originalTitle: String(r.original_title || ''), year, summary: String(r.overview || '').slice(0, 20000),
                url: `https://www.themoviedb.org/movie/${r.id}`, poster } });
        } catch (e) { signal?.throwIfAborted(); return { outcome: e.auth ? 'unauthorized' : 'unavailable' }; }
    }
}

module.exports = { FilmInfo, parseFilm, ATTRIBUTION };
