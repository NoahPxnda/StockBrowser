// One dated text file per download saying what the site's terms were that day, in Documents\Stock Browser\Licenses.
// The library queues the entries in its index; writeRecords turns them into files and never changes an existing one.

const fs = require('fs');
const path = require('path');
const { usageText, SITE } = require('./usage');

const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

// Link parts that can carry a key, a login or an account name.
const SECRET = /key|token|sig|auth|secret|pass|credential|session|user|e-?mail|account|policy|expires|^x-(amz|goog)|^(st|se|sv|sp)$/i;

function safeLink(link) {
    let u;
    try { u = new URL(link); } catch { return clean(link); }
    const bad = [...u.searchParams.keys()].filter(k => SECRET.test(k));
    if (!bad.length && !u.username && !u.password && !u.hash.includes('=')) return link;
    for (const k of bad) u.searchParams.delete(k);
    u.username = u.password = '';
    if (u.hash.includes('=')) u.hash = '';
    return u.href;
}

// What a record needs from an asset.
function recordAsset(a) {
    const { key, source, kind, category, title, author, site, pageUrl, license, licenseUrl, credit, nc, rightsUnknown, usage } = a;
    return { key, source, kind, category, title, author, site, pageUrl, license, licenseUrl, credit, nc, rightsUnknown, usage };
}

// Did the site's terms change between two looks at the same item?
const termsDiffer = (a, b) => ['license', 'licenseUrl'].some(k => clean(a[k]) !== clean(b[k]))
    || ['credit', 'nc', 'rightsUnknown'].some(k => !!a[k] !== !!b[k]);

function siteName(a) {
    let host = '';
    try { host = new URL(a.pageUrl).hostname.replace(/^www\./, ''); } catch { /* no page link */ }
    return (SITE[a.source] || clean(a.site) || host || clean(a.source)).replace(/^the /, '');
}

const pad = n => String(n).padStart(2, '0');
const day = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function stamp(d) {
    const off = -d.getTimezoneOffset();
    return `${day(d)} ${pad(d.getHours())}:${pad(d.getMinutes())} (UTC${off < 0 ? '-' : '+'}${pad(Math.trunc(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)})`;
}

// entry: { asset, file, at, later (made from the index), reused (terms seen again, no new download) }
function recordText({ asset: a, file, at, later, reused }) {
    const unclear = a.rightsUnknown || !clean(a.license);
    const credit = usageText(a).replace(/https?:\/\/[^\s)"]+/g, safeLink);
    return [
        'License record', '',
        `Title: ${clean(a.title) || 'Untitled'}`,
        `Author: ${clean(a.author) || 'not given'}`,
        `Site: ${siteName(a)}`,
        `Page: ${a.pageUrl ? safeLink(a.pageUrl) : 'not given'}`,
        `Item ID: ${clean(a.key)}`,
        `License: ${clean(a.license) || 'not given'}`,
        `License link: ${a.licenseUrl ? safeLink(a.licenseUrl) : 'not given'}`,
        `Credit needed: ${a.credit ? 'yes' : 'no'}`,
        `Credit text: ${clean(credit) || 'none given'}`,
        `Commercial use: ${unclear ? 'unclear' : a.nc ? 'no' : 'yes'}`,
        unclear ? 'The rights are unclear: check them yourself before using this file.' : null,
        `${reused ? 'Checked' : 'Downloaded'}: ${stamp(new Date(at))}`,
        `Media file: ${path.basename(file)}`,
        later ? 'Made afterwards: written from what Stock Browser had stored. The site may have shown different terms on the download day.' : null,
    ].filter(l => l !== null).join('\r\n') + '\r\n';
}

// The lines that must match for a record to say the same thing as an earlier one.
const terms = text => text.split(/\r?\n/).filter(l => l && !/^(Downloaded|Checked|Media file|Made afterwards):/.test(l)).join('\n');

function baseName(a) {
    const safe = s => clean(String(s).replace(/[<>:"/\\|?*\x00-\x1f]/g, ' '));
    const name = `${safe(a.title).slice(0, 80).trim() || 'Untitled'} - ${safe(siteName(a)).slice(0, 40)}`.replace(/^\.+|[. ]+$/g, '');
    return /^(con|prn|aux|nul|com\d|lpt\d)\./i.test(name) ? `_${name}` : name;
}

async function writeOne(dir, entry) {
    const text = recordText(entry);
    const base = baseName(entry.asset);
    const date = day(new Date(entry.at));
    for (let n = 0; n < 1000; n++) {
        const file = path.join(dir, `${base}${n ? ` (${date}${n > 1 ? ` ${n}` : ''})` : ''}.txt`);
        try {
            await fs.promises.writeFile(file, text, { encoding: 'utf8', flag: 'wx' });
            return;
        } catch (e) {
            if (e.code !== 'EEXIST') throw e;
        }
        if (terms(await fs.promises.readFile(file, 'utf8')) === terms(text)) return;
    }
    throw new Error('Too many records with this name.');
}

// Returns the ids of the entries that are now on disk; the others stay queued for later.
async function writeRecords(dir, entries, onError = () => {}) {
    await fs.promises.mkdir(dir, { recursive: true });
    const done = [];
    for (const entry of entries) {
        try { await writeOne(dir, entry); done.push(entry.id); }
        catch (e) { onError(e); }
    }
    return done;
}

module.exports = { recordAsset, recordText, termsDiffer, writeRecords, safeLink };
