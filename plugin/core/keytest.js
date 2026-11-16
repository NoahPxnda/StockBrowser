// "Test" buttons in Settings: one tiny request per key, answered in plain words.
const CHECKS = {
    // One image request counts against the user's Brave Search credits.
    brave: key => ({ url: 'https://api.search.brave.com/res/v1/images/search?q=nature&count=1&safesearch=strict', headers: { 'X-Subscription-Token': key } }),
    pexels: key => ({ url: 'https://api.pexels.com/v1/curated?per_page=1', headers: { Authorization: key } }),
    pixabay: key => ({ url: `https://pixabay.com/api/?key=${encodeURIComponent(key)}&per_page=3` }),
    freesound: key => ({ url: `https://freesound.org/apiv2/search/text/?query=test&page_size=1&token=${encodeURIComponent(key)}` }),
    unsplash: key => ({ url: 'https://api.unsplash.com/photos?per_page=1', headers: { Authorization: `Client-ID ${key}` } }),
    // videos.list costs 1 unit (a search would cost 100).
    youtube: key => ({ url: `https://www.googleapis.com/youtube/v3/videos?part=id&id=dQw4w9WgXcQ&key=${encodeURIComponent(key)}` }),
    // Jamendo answers a wrong client ID with HTTP 200 and an error in the body (see below).
    jamendo: key => ({ url: `https://api.jamendo.com/v3.0/tracks/?client_id=${encodeURIComponent(key)}&format=json&limit=1` }),
    giphy: key => ({ url: `https://api.giphy.com/v1/gifs/trending?limit=1&api_key=${encodeURIComponent(key)}` }),
    // Flickr answers a wrong key with HTTP 200 and an error in the body; api.data.gov with a 403.
    flickr: key => ({ url: `https://www.flickr.com/services/rest/?method=flickr.test.echo&format=json&nojsoncallback=1&api_key=${encodeURIComponent(key)}` }),
    smithsonian: key => ({ url: `https://api.si.edu/openaccess/api/v1.0/stats?api_key=${encodeURIComponent(key)}` }),
    // Shutterstock: the subscriptions list needs only a valid token (and is free to call).
    shutterstock: key => ({ url: 'https://api.shutterstock.com/v2/user/subscriptions', headers: { Authorization: `Bearer ${key}` } }),
    // Coverr: one small list call (counts against the 50/hour demo limit).
    magnific: key => ({ url: 'https://api.magnific.com/v1/music?limit=1', headers: { 'x-magnific-api-key': key } }),
    coverr: key => ({ url: 'https://api.coverr.co/videos?page_size=1', headers: { 'x-api-key': key } }),
    // 3DTexel: /me needs only a valid key (no credits spent).
    texel3d: key => ({ url: 'https://3dtexel.com/wp-json/3dtexel-api/v1/me', headers: { Authorization: `Bearer ${key}` } }),
    europeana: key => ({ url: `https://api.europeana.eu/record/v2/search.json?query=film&rows=1&wskey=${encodeURIComponent(key)}` }),
    // KLIPY: the key is part of the address; a wrong one is "not found".
    klipy: key => ({ url: `https://api.klipy.com/api/v1/${encodeURIComponent(key)}/gifs/trending?per_page=8` }),
    // Last.fm answers a wrong key with an error in the body (code 10 = invalid key).
    lastfm: key => ({ url: `https://ws.audioscrobbler.com/2.0/?method=tag.getinfo&tag=rock&format=json&api_key=${encodeURIComponent(key)}` }),
    // TMDB: a v3 key goes in the address, a read-access token in a header.
    tmdb: key => /^[a-f0-9]{32}$/i.test(key) ? { url: `https://api.themoviedb.org/3/authentication?api_key=${key}` } : { url: 'https://api.themoviedb.org/3/authentication', headers: { Authorization: `Bearer ${key}` } },
};

async function testKey(site, key, fetchFn = fetch) {
    if (!CHECKS[site]) return { ok: false, message: 'Nothing to test for this site.' };
    if (!key || !key.trim()) return { ok: false, message: 'Paste a key first.' };
    const { url, headers } = CHECKS[site](key.trim());
    let res;
    try {
        res = await fetchFn(url, { headers: headers || {}, signal: AbortSignal.timeout(15000) });
    } catch (e) {
        return { ok: false, message: e.name === 'TimeoutError' ? 'No answer from the site. Check your internet connection.' : 'Can\'t reach the site. Check your internet connection.' };
    }
    if (res.ok && site === 'jamendo') {
        const head = ((await res.json().catch(() => ({}))) || {}).headers || {};
        return head.status === 'success' ? { ok: true, message: 'Works' } : { ok: false, message: 'Client ID not accepted. Check that you copied all of it (no spaces).' };
    }
    if (site === 'lastfm') {
        const body = (await res.json().catch(() => ({}))) || {};
        if (!body.error && res.ok) return { ok: true, message: 'Works' };
        if (body.error === 29) return { ok: false, message: 'The key works, but today\'s limit is used up. Try again later.' };
        if (body.error === 10 || body.error === 26) return { ok: false, message: 'Key not accepted. Check that you copied the API key (not the shared secret), with no spaces.' };
        return { ok: false, message: `Last.fm answered with an error (${body.message || 'HTTP ' + res.status}). Try again later.` };
    }
    if (res.ok && site === 'flickr') {
        const body = (await res.json().catch(() => ({}))) || {};
        return body.stat === 'ok' ? { ok: true, message: 'Works' } : { ok: false, message: 'Key not accepted. Check that you copied all of it (no spaces).' };
    }
    if (res.ok) return { ok: true, message: 'Works' };
    const body = await res.text().catch(() => '');
    if (res.status === 429 || /quota|rateLimit/i.test(body)) return { ok: false, message: 'The key works, but today\'s limit is used up. Try again later.' };
    if (site === 'youtube' && /accessNotConfigured|has not been used|disabled/i.test(body)) {
        return { ok: false, message: 'Key found, but the "YouTube Data API v3" isn\'t switched on for it in Google Cloud.' };
    }
    if (res.status === 400 || res.status === 401 || res.status === 403 || (site === 'klipy' && res.status === 404)) return { ok: false, message: 'Key not accepted. Check that you copied all of it (no spaces).' };
    return { ok: false, message: `The site answered with an error (HTTP ${res.status}). Try again later.` };
}

module.exports = { testKey, TESTABLE: Object.keys(CHECKS) };
