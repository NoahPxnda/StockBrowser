// Freesound OAuth2, only needed to download original sound files.
// Flow: open the authorize page, the user clicks "Authorize", Freesound redirects
// to its own "permission granted" page with ?code=..., we swap the code for a token.
// https://freesound.org/docs/api/authentication.html

const TOKEN_URL = 'https://freesound.org/apiv2/oauth2/access_token/';

const isFs = h => h === 'freesound.org' || h.endsWith('.freesound.org');

function authorizeUrl(clientId, state) {
    const p = new URLSearchParams({ client_id: clientId, response_type: 'code', state });
    return `https://freesound.org/apiv2/oauth2/authorize/?${p}`;
}

// `state` (when given) must come back unchanged, or the code is not ours.
function codeFromUrl(url, state) {
    try {
        const u = new URL(url);
        // Freesound's own "permission granted" page, or the app's own callback URL if one is set on Freesound.
        if (state && u.searchParams.has('state') && u.searchParams.get('state') !== state) return null;
        if (u.searchParams.get('code') && (isFs(u.hostname) || u.searchParams.get('state'))) return u.searchParams.get('code');
    } catch { /* not a URL */ }
    return null;
}

// Freesound sends people back with ?error=... when they refuse (or the request is wrong).
function errorFromUrl(url) {
    try {
        const u = new URL(url);
        const e = isFs(u.hostname) && u.searchParams.get('error');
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
        signal: AbortSignal.timeout(20000),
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
// Parallel downloads share one refresh: a second request with the same refresh token would fail.
let refreshing = null;
async function validToken(fetchFn, settings) {
    const tok = settings.get('freesoundToken');
    if (!tok) return null;
    if (tok.expires_at > Date.now()) return tok.access_token;
    if (!refreshing) {
        refreshing = tokenRequest(fetchFn, {
            client_id: settings.get('freesoundClientId'), client_secret: settings.get('freesoundKey'),
            grant_type: 'refresh_token', refresh_token: tok.refresh_token,
        }).then(fresh => { settings.update({ freesoundToken: fresh }); return fresh.access_token; })
            .finally(() => { refreshing = null; });
    }
    return refreshing;
}

// The login window. Electron's BrowserWindow is passed in so this file loads (and tests run) without Electron.
function login({ BrowserWindow, parent, settings, fetchFn }) {
    const clientId = settings.get('freesoundClientId');
    const secret = settings.get('freesoundKey');
    const state = require('crypto').randomUUID();
    if (!clientId || !secret) throw new Error('Enter your Freesound client ID and API key first.');
    return new Promise((resolve, reject) => {
        // A fresh, throwaway session every time: a failed attempt can't leave Freesound stuck on its error page.
        const win = new BrowserWindow({
            width: 720, height: 780, parent, modal: true, title: 'Log in to Freesound', autoHideMenuBar: true,
            webPreferences: { partition: `freesound-login-${Date.now()}` },
        });
        let finished = false;
        const fail = message => {
            if (finished) return;
            finished = true;
            reject(new Error(message));
            win.close();
        };
        const check = async url => {
            const err = errorFromUrl(url);
            if (err) return fail(err);
            const code = codeFromUrl(url, state);
            if (!code || finished) return;
            finished = true;
            try {
                const tok = await exchangeCode(fetchFn, { clientId, clientSecret: secret, code });
                settings.update({ freesoundToken: tok });
                resolve(settings.all());
            } catch (e) {
                reject(e);
            } finally {
                win.close();
            }
        };
        win.webContents.on('will-redirect', (e, url) => check(url));
        win.webContents.on('did-navigate', (e, url) => check(url));
        // Freesound's "Oops! there were some errors..." page (an unknown client ID, mostly) never redirects:
        // read it and say what to fix instead of leaving the user on it.
        win.webContents.on('did-finish-load', async () => {
            const text = await win.webContents.executeJavaScript('document.body ? document.body.innerText : ""').catch(() => '');
            const why = errorFromPage(win.webContents.getURL(), text);
            if (why) fail(why);
        });
        win.on('closed', () => { if (!finished) { finished = true; reject(new Error('Login window was closed.')); } });
        win.loadURL(authorizeUrl(clientId, state));
    });
}

module.exports = { login, authorizeUrl, codeFromUrl, errorFromUrl, errorFromPage, exchangeCode, validToken };
