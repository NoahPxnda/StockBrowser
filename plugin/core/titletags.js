// Tags that come straight from the words in a file's title, file name, folder and (for music) its
// genre: if the title says "Greenscreen", the tag is "Greenscreen", whatever the AI thinks.
// The AI only adds to these. Easy to extend: put a tag and the spellings that mean it into ALIASES.
//
// Hard rule (tests/ai_never_reorganizes.test.js): this file, like the other AI code, only ever
// returns tag names. Nothing here touches the file system.

// tag name -> other spellings found in titles (lower case; punctuation is ignored)
const ALIASES = {
    'Greenscreen': ['green screen', 'chroma key', 'chromakey'],
    'Sci-fi': ['scifi', 'sci fi', 'science fiction'],
    'Lo-fi': ['lofi', 'lo fi'],
    'Hip hop': ['hiphop', 'rap'],
    'Time-lapse': ['timelapse', 'time lapse'],
    'Slow motion': ['slowmo', 'slow mo'],
    'Light leak': ['light leaks', 'lightleak'],
    'Black and white': ['b&w', 'monochrome'],
    'EDM': ['dance music'],
    'Aerial': ['drone shot', 'drone footage', 'drone'],
    'Explosion': ['explosions', 'explode', 'blast'],
    'Footsteps': ['footstep'],
    'UI': ['interface'],
    'Soundtrack': ['ost'],
    'Instrumental': ['no vocals'],
    'Ocean': ['sea', 'waves', 'seascape'],
    'Cat': ['kitten', 'kitty'],
    'Dog': ['puppy'],
    'City': ['urban', 'metropolis', 'downtown'],
    'Forest': ['woods', 'woodland'],
    'Rain': ['raining', 'rainfall'],
};

const words = s => String(s || '').toLowerCase().replace(/&/g, ' and ').split(/[^a-z0-9]+/).filter(Boolean);

const same = (a, b) => a === b || a === `${b}s` || b === `${a}s`;

// Does the phrase occur in the tokens? A plural "s" is allowed, and "green screen" matches the
// one-word spelling "greenscreen" (and the other way round).
function occurs(tokens, phrase) {
    const w = words(phrase);
    if (!w.length) return false;
    for (let i = 0; i + w.length <= tokens.length; i++) {
        if (w.every((x, j) => same(tokens[i + j], x))) return true;
    }
    if (w.length > 1) {
        const joined = w.join('');
        if (tokens.some(t => same(t, joined))) return true;
    } else {
        for (let i = 0; i + 1 < tokens.length; i++) if (same(tokens[i] + tokens[i + 1], w[0])) return true;
    }
    return false;
}

// asset: { title, tags, genre, ... }; labels: [{ name }] (the vocabulary for this kind of file,
// including the user's own words). Returns tag names, in the order of the vocabulary.
function titleTags(asset, labels = [], { max = 6, skip = null } = {}) {
    const tokens = words([asset.title, asset.tags, asset.genre, asset.album].filter(Boolean).join(' '));
    if (!tokens.length) return [];
    const out = [];
    for (const { name } of labels) {
        if (out.includes(name) || (skip && skip.has(name.toLowerCase()))) continue;
        if ([name, ...(ALIASES[name] || [])].some(s => occurs(tokens, s))) out.push(name);
        if (out.length >= max) break;
    }
    return out;
}

// A site's own tags (string with commas, or array) as vocabulary names, vocabulary order, at most `max`.
// A phrase only counts when it is a vocabulary word or alias: site names, licences, "4k" never are.
function providerTags(asset, labels = [], { max = 6 } = {}) {
    const raw = Array.isArray(asset.tags) ? asset.tags : String(asset.tags || '').split(/[,;]+/);
    const phrases = raw.map(words).filter(w => w.length);
    const out = [];
    for (const { name } of labels) {
        if (out.length >= max) break;
        if (phrases.some(p => [name, ...(ALIASES[name] || [])].some(s => occurs(p, s)))) out.push(name);
    }
    return out;
}

// Title words first, then what the model found (no doubles, case ignored), at most `max` in all.
function mergeTags(fromTitle, fromModel, max = 7) {
    const seen = new Set();
    return [...fromTitle, ...fromModel].filter(t => t && !seen.has(String(t).toLowerCase()) && seen.add(String(t).toLowerCase())).slice(0, max);
}

module.exports = { ALIASES, providerTags, titleTags, mergeTags };
