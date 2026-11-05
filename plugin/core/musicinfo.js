// What other sites say about a song: its tags and mood. Last.fm (free key from the user, ~5 requests a second),
// else MusicBrainz tags (no key, 1 request a second), plus TheAudioDB's mood field (public test key).
// Each track is asked once; the answer (raw tags, not moods) is kept in a JSON file.
//
// lookup({ artist, title, album }) -> { tags: [{ name, weight 0..100, level }], source } or null when
// there is nothing to ask (no artist: a title alone is not a basis).
const fs = require('fs');
const path = require('path');

const WEEK = 7 * 24 * 3600 * 1000;
const UA ='StockBrowser/1.1 (DaVinci Resolve panel; https://musicbrainz.org/doc/MusicBrainz_API)';

class Throttle {
    constructor(gapMs) { this.gap = gapMs; this.last = 0; }
    async wait() {
        const at = Math.max(Date.now(), this.last + this.gap);
        this.last = at;
        const w = at - Date.now();
        if (w > 0) await new Promise(r => setTimeout(r, w));
    }
}

const rel = list => {      // [{ name, count }] -> weights relative to the most voted tag
    const top = Math.max(1, ...list.map(t => Number(t.count) || 0));
    return list.map(t => ({ name: t.name, weight: Math.round(((Number(t.count) || 0) / top) * 100) }));
};

class MusicInfo {
    // opts: { cacheFile, getKey: () => lastfm key or '', fetchFn }
    constructor(opts = {}) {
        this.file = opts.cacheFile || '';
        this.getKey = opts.getKey || (() => '');
        this.fetch = opts.fetchFn || fetch;
        this.lastfm = new Throttle(220);
        this.mb = new Throttle(1100);
        this.adb = new Throttle(500);
        this.cache = null;
    }

    load() {
        if (this.cache) return this.cache;
        try { this.cache = this.file ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {}; } catch { this.cache = {}; }
        return this.cache;
    }

    save() {
        if (!this.file) return;
        try {
            fs.mkdirSync(path.dirname(this.file), { recursive: true });
            fs.writeFileSync(this.file, JSON.stringify(this.cache));
        } catch { /* a cache that can't be written is only a slower next time */ }
    }

    async get(throttle, url) {
        await throttle.wait();
        try {
            const r = await this.fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
            return r.ok ? await r.json() : null;
        } catch { return null; }
    }

    async lookup({ artist, title, album } = {}) {
        artist = String(artist || '').trim();
        title = String(title || '').trim();
        album = String(album || '').trim();
        if (!artist || !(title || album)) return null;
        const key = this.getKey();
        const id = [artist, title, album].join('\u0001').toLowerCase();
        const cache = this.load();
        const hit = cache[id];
        // Answers found without a key are asked again once a key is added.
        // An empty answer (unknown, or offline at the time) is asked again after a week.
        const fresh = hit && (hit.tags.length || Date.now() - (hit.at || 0) < WEEK);
        if (hit && fresh && (hit.source === 'lastfm' || !key)) return hit;
        const tags = [];
        let source = 'none';
        if (key) {
            const q = (method, extra) => `https://ws.audioscrobbler.com/2.0/?method=${method}&api_key=${encodeURIComponent(key)}&format=json&autocorrect=1&artist=${encodeURIComponent(artist)}${extra}`;
            const calls = [];
            if (title) calls.push(['track', q('track.gettoptags', `&track=${encodeURIComponent(title)}`)]);
            if (album) calls.push(['album', q('album.gettoptags', `&album=${encodeURIComponent(album)}`)]);
            calls.push(['artist', q('artist.gettoptags', '')]);
            for (const [level, url] of calls) {
                const j = await this.get(this.lastfm, url);
                const list = j && j.toptags && j.toptags.tag;
                if (Array.isArray(list)) tags.push(...rel(list.map(t => ({ name: t.name, count: t.count }))).map(t => ({ ...t, level })));
            }
            if (tags.length) source = 'lastfm';
        }
        if (!tags.length) {
            const rec = title && await this.get(this.mb, `https://musicbrainz.org/ws/2/recording/?fmt=json&limit=1&query=${encodeURIComponent(`recording:"${title}" AND artist:"${artist}"`)}`);
            const r0 = rec && rec.recordings && rec.recordings[0];
            if (r0 && Array.isArray(r0.tags)) tags.push(...rel(r0.tags).map(t => ({ ...t, level: 'track' })));
            if (!tags.length) {
                const art = await this.get(this.mb, `https://musicbrainz.org/ws/2/artist/?fmt=json&limit=1&query=${encodeURIComponent(`artist:"${artist}"`)}`);
                const a0 = art && art.artists && art.artists[0];
                if (a0 && Array.isArray(a0.tags)) tags.push(...rel(a0.tags).map(t => ({ ...t, level: 'artist' })));
            }
            if (tags.length) source = 'musicbrainz';
        }
        // TheAudioDB names a mood for some tracks.
        if (title) {
            const j = await this.get(this.adb, `https://www.theaudiodb.com/api/v1/json/2/searchtrack.php?s=${encodeURIComponent(artist)}&t=${encodeURIComponent(title)}`);
            const t0 = j && Array.isArray(j.track) ? j.track[0] : null;
            if (t0 && t0.strMood) {
                tags.push({ name: t0.strMood, weight: 80, level: 'track' });
                if (source === 'none') source = 'audiodb';
            }
        }
        const out = { tags, source, at: Date.now() };
        cache[id] = out;
        this.save();
        return out;
    }

    // ---- Albums: one lookup per album, kept in the same file ----
    albumId(artist, album) { return `album\u0001${String(artist || '').trim()}\u0001${String(album || '').trim()}`.toLowerCase(); }

    // What is already known about an album, without asking anything: { genres, year, tracks, cover } or null.
    albumCached(artist, album) {
        const hit = this.load()[this.albumId(artist, album)];
        return hit && hit.found ? hit : null;
    }

    // Asks once (Last.fm album.getInfo with a key: tags, track list, cover; MusicBrainz: first release year).
    // Not found / offline is asked again after a week.
    async albumLookup({ artist, album } = {}) {
        artist = String(artist || '').trim();
        album = String(album || '').trim();
        if (!artist || !album) return null;
        const cache = this.load();
        const id = this.albumId(artist, album);
        const hit = cache[id];
        if (hit && (hit.found || Date.now() - (hit.at || 0) < WEEK)) return hit.found ? hit : null;
        const out = { found: false, genres: [], year: 0, tracks: [], cover: '', at: Date.now() };
        const key = this.getKey();
        if (key) {
            const j = await this.get(this.lastfm, `https://ws.audioscrobbler.com/2.0/?method=album.getinfo&api_key=${encodeURIComponent(key)}&format=json&autocorrect=1&artist=${encodeURIComponent(artist)}&album=${encodeURIComponent(album)}`);
            const a = j && j.album;
            if (a) {
                out.genres = genresOf(Array.isArray(a.tags && a.tags.tag) ? a.tags.tag : []);
                const tr = a.tracks && a.tracks.track;
                out.tracks = (Array.isArray(tr) ? tr : tr ? [tr] : []).map(t => t.name).filter(Boolean);
                const img = Array.isArray(a.image) ? [...a.image].reverse().find(i => i && i['#text']) : null;
                out.cover = img ? String(img['#text']).replace(/^http:\/\//i, 'https://') : '';
                out.found = true;
            }
        }
        const rg = await this.get(this.mb, `https://musicbrainz.org/ws/2/release-group/?fmt=json&limit=1&query=${encodeURIComponent(`releasegroup:"${album}" AND artist:"${artist}"`)}`);
        const g0 = rg && rg['release-groups'] && rg['release-groups'][0];
        if (g0) {
            const y = parseInt(String(g0['first-release-date'] || '').slice(0, 4), 10);
            if (y > 1900 && y < 2100) { out.year = y; out.found = true; }
            if (!out.genres.length && Array.isArray(g0.tags)) out.genres = genresOf(g0.tags);
            if (g0.tags && g0.tags.length) out.found = true;
        }
        cache[id] = out;
        this.save();
        return out.found ? out : null;
    }

    // Starts the lookup in the background (once per album at a time); done(info) runs when it found something.
    albumQueue(artist, album, done) {
        const id = this.albumId(artist, album);
        this.pending = this.pending || new Set();
        if (!artist || !album || this.pending.has(id) || this.load()[id]) return;
        this.pending.add(id);
        this.albumLookup({ artist, album }).then(i => { if (i && done) done(i); }).catch(() => {}).finally(() => this.pending.delete(id));
    }
}

const NOT_GENRES = /^(seen live|favou?rites?|albums? i own|00s|\d0s|\d{4}|male vocalists?|female vocalists?|under 2000 listeners|owned|my music)$/i;
function genresOf(list) {   // top 3 usable genre words
    const seen = new Set();
    const out = [];
    for (const t of list) {
        const n = String(t.name || '').trim().toLowerCase();
        if (!n || n.length > 24 || NOT_GENRES.test(n) || seen.has(n)) continue;
        seen.add(n);
        out.push(n);
        if (out.length === 3) break;
    }
    return out;
}

module.exports = { MusicInfo };
