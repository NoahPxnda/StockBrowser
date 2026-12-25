// The text a site asks you to use with a file ("Video by X from Pixabay", Freesound's attribution
// line, a Creative Commons credit). Kept with the download in the library and written as a small
// .txt beside the file, so the credit is never lost. Pure: tests and main.js require() it.

const fs = require('fs');
const path = require('path');

const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

const SITE = {
    pexels: 'Pexels', pixabay: 'Pixabay', brave: 'Brave', unsplash: 'Unsplash', freesound: 'Freesound', jamendo: 'Jamendo',
    archive: 'the Internet Archive', wikimedia: 'Wikimedia Commons', openverse: 'Openverse', youtube: 'YouTube',
    flickr: 'Flickr', smithsonian: 'the Smithsonian', cleveland: 'the Cleveland Museum of Art', shutterstock: 'Shutterstock', coverr: 'Coverr', europeana: 'Europeana', loc: 'the Library of Congress', ccmixter: 'ccMixter', sfxmint: 'SFXMint', magnific: 'Magnific Music', texel3d: '3DTexel', matlib: 'GPUOpen MatLib',
    met: 'the Met Museum', nasa: 'NASA', giphy: 'GIPHY', klipy: 'KLIPY', polyhaven: 'Poly Haven', ambientcg: 'ambientCG',
};

// What kind of thing the site's own wording calls it.
function noun(a) {
    if (a.kind === 'video') return 'Video';
    if (a.kind === 'audio') return a.category === 'music' ? 'Music' : 'Sound Effect';
    return 'Photo';
}

// A Creative Commons style credit: "Title" by Author, licensed under CC BY 4.0 (licence link), via Site – page.
function ccLine(a) {
    const author = clean(a.author);
    const site = SITE[a.source] || clean(a.origin || a.site);
    return `"${clean(a.title)}"${author ? ` by ${author}` : ''}, licensed under ${clean(a.license)}`
        + (a.licenseUrl ? ` (${a.licenseUrl})` : '') + (site ? `, via ${site}` : '') + (a.pageUrl ? ` – ${a.pageUrl}` : '');
}

// The usage text for an asset, or '' when the site gives none and none is needed
// (CC0, public domain, your own files, links whose rights are unknown).
function usageText(a) {
    if (!a) return '';
    if (clean(a.usage)) return clean(a.usage);
    const author = clean(a.author);
    switch (a.source) {
        // The wording these sites suggest on their download pages (a credit is welcome, not required).
        case 'pixabay': return author ? `${a.kind === 'image' ? 'Image' : noun(a)} by ${author} from Pixabay` : '';
        case 'pexels': return author ? `${noun(a)} by ${author} from Pexels` : '';
        case 'unsplash': return author ? `Photo by ${author} on Unsplash` : '';
        // Freesound's own attribution format (as in its attribution lists).
        case 'freesound': return a.credit ? `${clean(a.title)} by ${author || 'unknown'} -- ${a.pageUrl} -- License: ${clean(a.license)}` : '';
    }
    if (a.rightsUnknown || !a.credit) return '';
    return /^CC\b|Sampling\+/i.test(clean(a.license)) ? ccLine(a) : '';
}

// file.mp4 -> file.txt, next to it.
const sidecarPath = file => file.replace(/\.[^.\\/]+$/, '') + '.txt';

function sidecarText(a, text) {
    return [
        text, '',
        `Title: ${clean(a.title)}`,
        a.author ? `By: ${clean(a.author)}` : null,
        `Source: ${SITE[a.source] || clean(a.site) || a.source}${a.pageUrl ? ` – ${a.pageUrl}` : ''}`,
        `License: ${clean(a.license)}${a.licenseUrl ? ` – ${a.licenseUrl}` : ''}`,
        a.credit ? 'Credit needed: yes' : 'Credit needed: no (the text above is optional)',
    ].filter(l => l !== null).join('\r\n') + '\r\n';
}

// Writes the .txt beside `file` when there's a usage text and no .txt yet. Never throws (a credit
// file must not fail a download). Returns the .txt path or null.
function writeSidecar(file, a) {
    const text = usageText(a);
    if (!text || !file) return null;
    const txt = sidecarPath(file);
    try {
        if (!fs.existsSync(txt)) fs.writeFileSync(txt, sidecarText(a, text), 'utf8');
        return txt;
    } catch {
        return null;
    }
}

module.exports = { SITE, usageText, sidecarPath, sidecarText, writeSidecar };
