// Freesound OAuth2, only needed to download original sound files.
// Flow: open the authorize page, the user clicks "Authorize", Freesound redirects
// to its own "permission granted" page with ?code=..., we swap the code for a token.
// https://freesound.org/docs/api/authentication.html

const TOKEN_URL = 'https://freesound.org/apiv2/oauth2/access_token/';

function authorizeUrl(clientId) {
    const p = new URLSearchParams({ client_id: clientId, response_type: 'code', state: String(Date.now()) });
    return `https://freesound.org/apiv2/oauth2/authorize/?${p}`;
}

function codeFromUrl(url) {
    try {
        const u = new URL(url);
        // Freesound's own "permission granted" page, or the app's own callback URL if one is set on Freesound.
        if (u.searchParams.get('code') && (u.hostname.endsWith('freesound.org') || u.searchParams.get('state'))) return u.searchParams.get('code');
    } catch { /* not a URL */ }
    return null;
}

// Freesound sends people back with ?error=... when they refuse (or the request is wrong).
function errorFromUrl(url) {
    try {
        const u = new URL(url);
        const e = u.hostname.endsWith('freesound.org') && u.searchParams.get('error');
        if (!e) return null;
        return e === 'access_denied' ? 'Login cancelled: Freesound wasn\'t given access.' : `Freesound refused the login (${e}). Check the client ID in Settings.`;
    } catch { return null; }
}

// The authorize page itself showing an error (no redirect happens then).
function errorFromPage(url, text) {
    if (!/freesound\.org\/apiv2\/oauth2\/authorize/.test(url || '')) return null;
    if (!/there were some errors|invalid client|client.?id/i.test(text || '')) return null;
    return 'Freesound showed an error. Usually the client ID is wrong: in Settings, paste the "Client ID" shown next to your Freesound API key (not the key itself). If your app on Freesound has a "Callback URL", clear it. Then log in again.';
}

async function tokenRequest(fetchFn, body) {
    const res = await fetchFn(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(body).toString(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) throw new Error(data.error_description || data.error || `Freesound login failed (HTTP ${res.status})`);
    return {
        access_token: data.access_token,
        refresh_token: data.refresh_token,
        expires_at: Date.now() + (Number(data.expires_in) || 86400) * 1000 - 60000,
    };
}

function exchangeCode(fetchFn, { clientId, clientSecret, code }) {
    return tokenRequest(fetchFn, { client_id: clientId, client_secret: clientSecret, grant_type: 'authorization_code', code });
}

// Returns a valid token, refreshing it when it has expired. Saves the new one via `save`.
async function validToken(fetchFn, settings) {
    const tok = settings.get('freesoundToken');
    if (!tok) return null;
    if (tok.expires_at > Date.now()) return tok.access_token;
    const fresh = await tokenRequest(fetchFn, {
        client_id: settings.get('freesoundClientId'), client_secret: settings.get('freesoundKey'),
        grant_type: 'refresh_token', refresh_token: tok.refresh_token,
    });
    settings.update({ freesoundToken: fresh });
    return fresh.access_token;
}

module.exports = { authorizeUrl, codeFromUrl, errorFromUrl, errorFromPage, exchangeCode, validToken };
