// Shutterstock: paid stock images through the user's own developer app, token and API plan.
// https://www.shutterstock.com/developers/documentation  (a free plan = search + watermarked previews;
// licensing needs a paid API subscription on their account). Search results only carry watermarked
// previews; the file is licensed (and paid for) when the user confirms a download, see `license`.
const { assetKey, SourceError, getJson } = require('./common');

const NAME = 'shutterstock';
const KINDS = ['image'];
const DEFAULT_OFF = true;
const PAID = true;
const API = 'https://api.shutterstock.com';
const SANDBOX = 'https://api-sandbox.shutterstock.com';
const ORIENTATION = { landscape: 'horizontal', portrait: 'vertical' };

const base = settings => (settings && settings.get('shutterstockSandbox') ? SANDBOX : API);
const auth = token => ({ Authorization: `Bearer ${token}` });

function asset(p) {
    const a = p.assets || {};
    const prev = a.preview || a.preview_1000 || a.large_thumb || {};
    const w = (a.preview || {}).width || 0;
    const h = (a.preview || {}).height || 0;
    const id = String(p.id);
    return {
        key: assetKey(NAME, 'image', id), source: NAME, id, kind: 'image', paid: true,
        title: p.description || `Shutterstock ${p.image_type || 'image'} ${id}`,
        tags: Array.isArray(p.keywords) ? p.keywords.join(', ') : '',
        author: p.contributor && p.contributor.id ? `Contributor ${p.contributor.id}` : '', authorUrl: '',
        pageUrl: `https://www.shutterstock.com/image-${p.image_type === 'photo' ? 'photo' : p.image_type || 'photo'}/${id}`,
        thumb: (a.small_thumb || a.large_thumb || prev).url || '', preview: prev.url || '', previewLarge: (a.preview_1000 || prev).url || '',
        duration: 0, width: w, height: h,
        license: 'Shutterstock licence (paid)', licenseUrl: 'https://www.shutterstock.com/license', credit: false, nc: false,
        // No url: the licence call returns a download link that is only valid for 8 hours.
        variants: [{ quality: 'licensed', ext: 'jpg', paid: true }],
    };
}

async function search({ query, orientation, sort, page, perPage }, { key, fetchFn, settings }) {
    if (!key) throw new SourceError(NAME, 'Add your Shutterstock API token in Settings to search Shutterstock.', { needsKey: true });
    const p = new URLSearchParams({
        query: query || 'nature', page: String(page), per_page: String(Math.min(50, perPage)),
        sort: sort === 'latest' ? 'newest' : 'popular', safe: 'true', view: 'minimal',
    });
    if (ORIENTATION[orientation]) p.set('orientation', ORIENTATION[orientation]);
    const data = await getJson(fetchFn, 'Shutterstock', `${base(settings)}/v2/images/search?${p}`, auth(key));
    const items = (data.data || []).map(asset);
    const total = Number(data.total_count) || 0;
    return { items, total, hasMore: page * Math.min(50, perPage) < total };
}

// Buys the licence for one image on the user's own plan and returns { url, ext } of the file.
// Called only after the user confirmed, and never for an image already in the library.
async function license(a, { key, fetchFn, settings }) {
    if (!key) throw new SourceError(NAME, 'Add your Shutterstock API token in Settings first.', { needsKey: true });
    const sub = settings && settings.get('shutterstockSubscription');
    const body = {
        images: [{ image_id: a.id, size: 'huge', metadata: { customer_id: (settings && settings.get('klipyCustomer')) || 'stock-browser' } }],
    };
    if (sub) body.subscription_id = sub;
    let res;
    try {
        res = await fetchFn(`${base(settings)}/v2/images/licenses`, {
            method: 'POST', headers: { ...auth(key), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
            signal: AbortSignal.timeout(30000),
        });
    } catch (e) {
        if (e.name === 'TimeoutError' || e.name === 'AbortError') {
            throw new SourceError(NAME, 'Shutterstock did not answer in time. The licence may have been bought: check your Shutterstock account before trying again.');
        }
        // Nothing was sent only when the connection never opened.
        const unsent = ['ENOTFOUND', 'ECONNREFUSED'].includes(e.cause?.code);
        throw new SourceError(NAME, `Can't reach Shutterstock (${e.message}).${unsent ? ' Nothing was charged.' : ' Check your Shutterstock account before trying again: the licence may have been bought.'}`);
    }
    const out = await res.json().catch(() => null);
    const UNSURE = 'Check your Shutterstock account before trying again: the licence may have been bought.';
    if (res.status === 401 || res.status === 403) {
        throw new SourceError(NAME, 'Shutterstock refused the licence: the token needs the licenses.create scope and a paid API plan. Nothing was charged.', { needsKey: true });
    }
    // Only a clear refusal means no purchase; a server error or a cut-off answer can come after it went through.
    const refused = res.status >= 400 && res.status < 500 && res.status !== 408;
    if (!res.ok) throw new SourceError(NAME, `Shutterstock could not license this image (${out?.message || `HTTP ${res.status}`}). ${refused ? 'Nothing was charged.' : UNSURE}`);
    const row = (out?.data || [])[0] || {};
    if (row.error) throw new SourceError(NAME, `Shutterstock could not license this image (${row.error}). Nothing was charged.`);
    if (!row.download || !row.download.url) throw new SourceError(NAME, `Shutterstock sent no download link. ${UNSURE}`);
    return { url: row.download.url, ext: 'jpg' };
}

module.exports = { NAME, KINDS, DEFAULT_OFF, PAID, search, asset, license, label: 'Shutterstock', keyUrl: 'https://www.shutterstock.com/account/developers/apps' };
