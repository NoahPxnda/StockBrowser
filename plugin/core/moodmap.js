// Turns the tags other sites give a song ("feel good", "melancholy", 312 votes) into our mood words.
// Pure functions, no network. A mood only ever comes from data like this (or from the panel's audio
// model), never from the title alone: see judgeTitleMoods().
//
// Hard rule (tests/ai_never_reorganizes.test.js): only tag names are returned.

// Site word (lower case, punctuation removed) -> our mood word (the first 22 words of the music list).
const SYNONYMS = {
    happy: 'Happy', happiness: 'Happy', cheerful: 'Happy', joyful: 'Happy', joy: 'Happy', 'feel good': 'Happy', feelgood: 'Happy',
    'feel good music': 'Happy', fun: 'Happy', sunny: 'Happy', playful: 'Happy', uplifting: 'Happy', 'good mood': 'Happy', bright: 'Happy',
    upbeat: 'Upbeat', 'up beat': 'Upbeat', danceable: 'Upbeat', groovy: 'Upbeat', 'party': 'Upbeat', catchy: 'Upbeat', lively: 'Upbeat',
    sad: 'Sad', sadness: 'Sad', melancholy: 'Sad', melancholic: 'Sad', depressing: 'Sad', depressive: 'Sad', heartbreak: 'Sad',
    heartbroken: 'Sad', heartbreaking: 'Sad', sorrow: 'Sad', tearjerker: 'Sad', mournful: 'Sad', gloomy: 'Sad', lonely: 'Sad', 'sad songs': 'Sad',
    dark: 'Dark', darkness: 'Dark', gloom: 'Dark', sinister: 'Dark', brooding: 'Dark', ominous: 'Dark', 'dark ambient': 'Dark',
    epic: 'Epic', 'epic music': 'Epic', grand: 'Epic', triumphant: 'Epic', heroic: 'Epic', bombastic: 'Epic', 'epic metal': 'Epic',
    cinematic: 'Cinematic', filmic: 'Cinematic', 'film score': 'Cinematic', 'movie music': 'Cinematic', trailer: 'Cinematic', 'trailer music': 'Cinematic',
    calm: 'Calm', calming: 'Calm', serene: 'Calm', soothing: 'Calm', gentle: 'Calm', mellow: 'Calm', soft: 'Calm', tranquil: 'Calm',
    relaxing: 'Relaxing', relax: 'Relaxing', relaxation: 'Relaxing', relaxed: 'Relaxing', 'easy listening': 'Relaxing', sleep: 'Relaxing', 'sleep music': 'Relaxing',
    romantic: 'Romantic', romance: 'Romantic', love: 'Romantic', 'love songs': 'Romantic', sensual: 'Romantic', sexy: 'Romantic', 'love song': 'Romantic',
    tense: 'Tense', tension: 'Tense', anxious: 'Tense', nervous: 'Tense', uneasy: 'Tense',
    suspense: 'Suspense', suspenseful: 'Suspense', thriller: 'Suspense', 'edge of seat': 'Suspense',
    energetic: 'Energetic', energy: 'Energetic', 'high energy': 'Energetic', driving: 'Energetic', powerful: 'Energetic', workout: 'Energetic',
    'pump up': 'Energetic', 'gym': 'Energetic', hype: 'Energetic', intense: 'Energetic',
    chill: 'Chill', chillout: 'Chill', 'chill out': 'Chill', chillax: 'Chill', 'laid back': 'Chill', laidback: 'Chill', downtempo: 'Chill', 'chill vibes': 'Chill',
    dramatic: 'Dramatic', drama: 'Dramatic', theatrical: 'Dramatic', emotional: 'Dramatic', emotive: 'Dramatic',
    inspiring: 'Inspiring', inspirational: 'Inspiring', motivational: 'Inspiring', motivating: 'Inspiring', hopeful: 'Inspiring', optimistic: 'Inspiring',
    funny: 'Funny', humorous: 'Funny', humor: 'Funny', comedy: 'Funny', quirky: 'Funny', silly: 'Funny', 'novelty': 'Funny',
    mysterious: 'Mysterious', mystery: 'Mysterious', mystic: 'Mysterious', enigmatic: 'Mysterious', eerie: 'Mysterious',
    scary: 'Scary', creepy: 'Scary', horror: 'Scary', spooky: 'Scary', frightening: 'Scary', haunting: 'Scary',
    dreamy: 'Dreamy', dreamlike: 'Dreamy', ethereal: 'Dreamy', dream: 'Dreamy', 'dream pop': 'Dreamy', hypnotic: 'Dreamy', floating: 'Dreamy',
    aggressive: 'Aggressive', angry: 'Aggressive', anger: 'Aggressive', rage: 'Aggressive', furious: 'Aggressive', brutal: 'Aggressive', heavy: 'Aggressive',
    peaceful: 'Peaceful', peace: 'Peaceful', zen: 'Peaceful', meditation: 'Peaceful', meditative: 'Peaceful', 'new age': 'Peaceful',
    nostalgic: 'Nostalgic', nostalgia: 'Nostalgic', retro: 'Nostalgic', sentimental: 'Nostalgic', wistful: 'Nostalgic', bittersweet: 'Nostalgic',
};

// Moods that cannot both be true of one song.
const OPPOSITES = [
    ['Happy', 'Sad'], ['Upbeat', 'Sad'], ['Calm', 'Aggressive'], ['Peaceful', 'Aggressive'], ['Relaxing', 'Tense'],
    ['Chill', 'Aggressive'], ['Calm', 'Energetic'], ['Happy', 'Scary'], ['Happy', 'Dark'], ['Relaxing', 'Energetic'], ['Peaceful', 'Scary'],
];

// How much a tag counts, by where it came from: the song's own tags beat its album's, and those beat its artist's.
const LEVEL = { track: 1, album: 0.6, artist: 0.35 };
const MIN_SCORE = 20;      // a mood needs this much (0..100 per tag, summed) to be given
const BEAT = 1.5;          // of two opposite moods the stronger wins only if it has this many times the other's score

const norm = s => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

// our mood for a site word, or '' (also "happy hardcore" -> nothing: whole phrases only, plus "x music" / "x songs")
function moodOf(word) {
    const w = norm(word);
    if (SYNONYMS[w]) return SYNONYMS[w];
    const stripped = w.replace(/ (music|songs?|vibes?)$/, '');
    return stripped !== w && SYNONYMS[stripped] ? SYNONYMS[stripped] : '';
}

// tags: [{ name, weight (0..100), level: 'track' | 'album' | 'artist' }].
// Returns { moods: [names, strongest first], scores: { Mood: n } }. `vocab`: the allowed names (the user's list); others are dropped.
function moodsFromTags(tags, { max = 3, vocab = null } = {}) {
    const scores = {};
    for (const t of tags || []) {
        const m = moodOf(t.name);
        if (!m || (vocab && !vocab.has(m.toLowerCase()))) continue;
        const w = Math.max(0, Math.min(100, Number(t.weight) || 0));
        scores[m] = (scores[m] || 0) + w * (LEVEL[t.level] ?? LEVEL.artist);
    }
    const dropped = new Set();
    for (const [a, b] of OPPOSITES) {
        const sa = scores[a] || 0;
        const sb = scores[b] || 0;
        if (sa < MIN_SCORE || sb < MIN_SCORE) continue;
        if (sa >= sb * BEAT) dropped.add(b);
        else if (sb >= sa * BEAT) dropped.add(a);
        else { dropped.add(a); dropped.add(b); }   // too close: say nothing
    }
    const moods = Object.keys(scores).filter(m => scores[m] >= MIN_SCORE && !dropped.has(m)).sort((x, y) => scores[y] - scores[x]).slice(0, max);
    return { moods, scores };
}

// The title is a weak hint. A mood word in it counts only when the data agrees: `supported` is the set of moods
// (lower case) found by the sites or by hearing the song. "Bad day" with Happy data is Happy; "Happy days" with no
// data, or with Sad data, gets no mood from its title.
function judgeTitleMoods(titleMoods, supported) {
    return (titleMoods || []).filter(m => supported.has(String(m).toLowerCase()));
}

// Does `mood` clash with one in `others` (a Set of lower-case names)?
function contradicts(mood, others) {
    const m = String(mood).toLowerCase();
    return OPPOSITES.some(([a, b]) => (a.toLowerCase() === m && others.has(b.toLowerCase())) || (b.toLowerCase() === m && others.has(a.toLowerCase())));
}

module.exports = { SYNONYMS, OPPOSITES, moodOf, moodsFromTags, judgeTitleMoods, contradicts, MIN_SCORE };
