// Freesound: sound effects. https://freesound.org/docs/api/
// Searching and the HQ MP3 previews only need the API key. The original file
// (WAV/FLAC/...) needs a one-time OAuth login, see freesoundAuth.js.
const fs = require('fs');
const { assetKey, SourceError, getJson, licenseInfo } = require('./common');
const { FolderIndex } = require('./folders');
const { scanFolders } = require('./youtube');

const NAME = 'freesound';
const KINDS = ['audio'];
const FIELDS = 'id,name,username,duration,license,previews,images,tags,url,type,filesize,samplerate,channels';

function soundAsset(s) {
    const pv = s.previews || {};
    const lic = licenseInfo(s.license);
    const type = (s.type || 'wav').toLowerCase();
    const variants = [
        { quality: 'hq-mp3', url: pv['preview-hq-mp3'], ext: 'mp3', bytes: null },
        { quality: 'original', url: `https://freesound.org/apiv2/sounds/${s.id}/download/`, ext: type, bytes: s.filesize || null, auth: 'freesound-oauth' },
    ].filter(v => v.url);
    return {
        key: assetKey(NAME, 'audio', s.id), source: NAME, id: String(s.id), kind: 'audio',
        title: (s.name || `Freesound ${s.id}`).replace(/\.(wav|mp3|flac|aiff?|ogg|m4a)$/i, ''),
        tags: (s.tags || []).join(', '),
        author: s.username || '', authorUrl: s.username ? `https://freesound.org/people/${encodeURIComponent(s.username)}/` : '',
        pageUrl: s.url || `https://freesound.org/s/${s.id}/`,
        thumb: s.images?.waveform_m || s.images?.waveform_l || '', thumbLarge: s.images?.waveform_l || s.images?.waveform_m || '',
        preview: pv['preview-hq-mp3'] || pv['preview-lq-mp3'] || '', previewLarge: pv['preview-hq-mp3'] || '',
        duration: s.duration || 0, width: 0, height: 0,
        license: lic.license, licenseUrl: s.license || '', credit: lic.credit, nc: lic.nc, rightsUnknown: !!lic.rightsUnknown,
        variants,
    };
}

async function search({ query, page, perPage, maxDuration, cc0Only, commercialOnly, sort }, { key, fetchFn }) {
    if (!key) throw new SourceError(NAME, 'Add a free Freesound API key in Settings to search sound effects.', { needsKey: true });
    const p = new URLSearchParams({
        query: query || '', page: String(page), page_size: String(Math.min(150, perPage)),
        fields: FIELDS, token: key,
    });
    const filters = [];
    if (maxDuration) filters.push(`duration:[0 TO ${maxDuration}]`);
    if (cc0Only) filters.push('license:"Creative Commons 0"');
    else if (commercialOnly) filters.push('-license:"Attribution Noncommercial"');
    if (filters.length) p.set('filter', filters.join(' '));
    if (sort === 'latest') p.set('sort', 'created_desc');
    else if (!query) p.set('sort', 'downloads_desc');
    const data = await getJson(fetchFn, NAME, `https://freesound.org/apiv2/search/text/?${p}`);
    if (data.detail && !data.results) throw new SourceError(NAME, `Freesound: ${data.detail}`, { needsKey: true });
    const items = (data.results || []).map(soundAsset).filter(a => a.variants.length);
    return { items, total: data.count || 0, hasMore: !!data.next };
}

// Earlier downloads from freesound.org are named "<id>__<username>__<original name>.<ext>".
function freesoundFromName(name) {
    const m = /^(\d{1,9})__([^_].*?)__.+$/.exec(name);
    return m ? { id: m[1], user: m[2] } : null;
}

// Same background-scan pattern as YouTube's earlier downloads (see youtube.js existingFiles).
const index = new FolderIndex({ withTimes: false, keep: name => !!freesoundFromName(name) });
let byId = new Map(); // id -> [{ path, user }]
let byIdSig = '';
let scanning = null;

async function rebuild(settings) {
    const folders = scanFolders(settings);
    const map = new Map();
    for (const f of folders.length ? await index.get(folders, null) : []) {
        if (f.kind !== 'audio') continue;
        const n = freesoundFromName(f.name);
        if (!n) continue;
        if (!map.has(n.id)) map.set(n.id, []);
        map.get(n.id).push({ path: f.path, user: n.user });
    }
    return map;
}

function existingFiles(settings, onFresh) {
    if (!scanning) {
        scanning = rebuild(settings)
            .then(map => {
                const sig = [...map].map(([id, l]) => id + l.map(f => f.path).join('|')).sort().join(';');
                const changed = sig !== byIdSig;
                byId = map; byIdSig = sig;
                if (onFresh && changed) onFresh();
            })
            .catch(() => {})
            .finally(() => { scanning = null; });
    }
    return byId;
}

async function existingFilesNow(settings) {
    existingFiles(settings);
    if (scanning) await scanning;
    return byId;
}

function rescanExisting() { index.dirty = true; }

// Freesound slugs usernames (spaces become dashes); compare that way, case-insensitive.
const slug = u => String(u || '').toLowerCase().replace(/[ _]+/g, '-');

// A file for this sound whose name's uploader is the search result's uploader, else null.
function earlierFile(map, id, username) {
    if (!username) return null;
    const f = (map.get(String(id)) || []).find(x => slug(x.user) === slug(username) && fs.existsSync(x.path));
    return f ? f.path : null;
}

// Files that look like Freesound downloads of a result in `seen` (id -> username) but whose uploader differs.
function unmatchedCount(map, seen) {
    let n = 0;
    for (const [id, user] of seen) for (const f of map.get(id) || []) if (slug(f.user) !== slug(user)) n++;
    return n;
}

module.exports = { NAME, KINDS, search, soundAsset, licenseInfo, freesoundFromName, existingFiles, existingFilesNow, rescanExisting, earlierFile, unmatchedCount, label: 'Freesound', keyUrl: 'https://freesound.org/apiv2/apply/' };
