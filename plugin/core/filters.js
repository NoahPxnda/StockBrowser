// Filters applied to results after they come back, for things the sites' APIs can't filter.
//
// None of the three APIs mark AI-generated media, so "hide AI" looks at the tags,
// title and description. Uploaders on these sites usually tag it ("ai generated",
// "ai", "midjourney"...), but untagged AI content can still get through.

const AI_TAG = /^(ai|a\.i\.|ai[\s-]?(generated|art|image|video|created|made)|generative[\s-]?(ai|art)|midjourney|stable[\s-]?diffusion|dall[\s-]?e(\s?\d)?|leonardo[\s-]?ai|aiart|aigenerated|neural[\s-]?art)$/i;
const AI_TEXT = /\b(ai[\s-]generated|generated (by|with) ai|ai[\s-]art|midjourney|stable[\s-]diffusion|dall[\s-]?e|generative ai|made with ai|created with ai)\b/i;

function tagsOf(a) {
    return String(a.tags || '').split(/[,;]/).map(t => t.trim()).filter(Boolean);
}

function looksAiGenerated(a) {
    if (a.ai) return true; // from an AI-only site (see sfxmint.js)
    if (tagsOf(a).some(t => AI_TAG.test(t))) return true;
    return AI_TEXT.test(`${a.title || ''} ${a.tags || ''}`);
}

const MIN_SHORT_SIDE = { '720p': 720, '1080p': 1080, '4k': 2160 };

function shortSide(a) {
    if (a.sizeIsShape) return 0; // YouTube: the shape is known, the resolution isn't
    const sides = [Math.min(a.width || 0, a.height || 0)];
    for (const v of a.variants || []) if (v.width && v.height) sides.push(Math.min(v.width, v.height));
    return Math.max(...sides);
}

// 'landscape' | 'portrait' | 'square' from the known size (or the first variant's); '' when unknown.
// Within about 6% of 1:1 counts as square, like the shape badges on the cards.
function orientationOf(a) {
    const sized = a.width && a.height ? a : (a.variants || []).find(v => v.width && v.height);
    if (!sized) return '';
    const r = Math.log(sized.width / sized.height);
    return Math.abs(r) < 0.06 ? 'square' : r > 0 ? 'landscape' : 'portrait';
}

function words(s) {
    return String(s || '').toLowerCase().split(/[,\s]+/).map(w => w.trim()).filter(Boolean);
}

// filters: { hideAi, commercialOnly, hideShortForm, minQuality, minLength, maxLength (s), exclude: "words, to, drop",
//            orientation: landscape | portrait | square (also for sites whose search can't do it),
//            fps: "24,60" (ticked frame rates; 60 = 59 and above) }
// (Sound vs music is the panel's Sound / Music type, see search.js.)
// Sizes and lengths that aren't known yet (NASA/Archive before their files are looked up) don't filter.
function applyFilters(items, filters = {}) {
    const drop = words(filters.exclude);
    const minShort = MIN_SHORT_SIDE[filters.minQuality] || 0;
    const rates = filters.fps ? filters.fps.split(',') : null;
    return items.filter(a => {
        // 23.976 counts as 24, 29.97 as 30, 59.94 and up as 60+. A video of unknown rate goes.
        if (rates && a.kind === 'video' && !rates.includes(String(Math.min(60, Math.round(a.fps || 0) >= 59 ? 60 : Math.round(a.fps || 0))))) return false;
        if (looksAiGenerated(a)) { if (filters.hideAi) return false; a.aiGenerated = true; } // marked for the AI tag in the details
        // Library, videos: franchise / series cards only, or only single videos.
        if (filters.libShow === 'shows' && !(a.playlist && a.playlist.folder === 'series')) return false;
        if (filters.libShow === 'franchise' && !(a.group && a.group.franchise)) return false;
        if (filters.libShow === 'group' && !(a.playlist && a.playlist.folder === 'series' && !(a.group && a.group.franchise))) return false;
        if (filters.libShow === 'single' && a.playlist) return false;
        // No credit needed: the sites without a no-credit search filter are covered here.
        if (filters.cc0Only && a.credit) return false;
        // Unknown rights (GIPHY, pasted links) aren't "allowed" either.
        if (filters.commercialOnly && (a.nc || a.rightsUnknown)) return false;
        // Short-form: vertical clips from any site (when their shape is known) and YouTube Shorts.
        if (filters.hideShortForm && !a.gif && (a.short || (a.kind === 'video' && a.height > a.width * 1.05))) return false;
        const side = shortSide(a); // 0 = not known (yet), e.g. NASA before lookup, ambientCG, your files
        if (minShort && side && a.kind !== 'audio' && side < minShort) return false;
        if (filters.orientation && a.kind !== 'audio') {
            const o = orientationOf(a);
            if (o && o !== filters.orientation) return false;
        }
        if (filters.maxLength && a.kind !== 'image' && a.duration > filters.maxLength) return false;
        if (filters.minLength && a.kind !== 'image' && a.duration && a.duration < filters.minLength) return false;
        if (drop.length) {
            const hay = `${a.title} ${a.tags} ${a.author}`.toLowerCase();
            if (drop.some(w => hay.includes(w))) return false;
        }
        return true;
    });
}

module.exports = { applyFilters, looksAiGenerated, orientationOf };
