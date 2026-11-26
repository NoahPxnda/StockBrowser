// Tag spelling and the words a site's own tags are matched against. Pure functions, no network.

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

const norm = s => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

// our mood for a site word, or '' (also "happy hardcore" -> nothing: whole phrases only, plus "x music" / "x songs")
function moodOf(word) {
    const w = norm(word);
    if (SYNONYMS[w]) return SYNONYMS[w];
    const stripped = w.replace(/ (music|songs?|vibes?)$/, '');
    return stripped !== w && SYNONYMS[stripped] ? SYNONYMS[stripped] : '';
}

const VISUAL = [
    ['Anime', 'an anime drawing'], ['Cartoon', 'a cartoon'], ['3D render', 'a 3d render'], ['Illustration', 'a drawn illustration'],
    'Nature', 'Forest', 'Mountains', 'Ocean', 'Beach', 'River', 'Lake', 'Waterfall', 'Desert', 'Field', 'Flowers', 'Trees',
    'Sky', 'Clouds', 'Sunset', 'Sunrise', ['Night', 'a scene at night'], 'Stars', 'Space', 'Earth from space', 'Moon',
    'Rain', 'Snow', 'Storm', 'Lightning', 'Fog', 'Fire', 'Explosion', 'Smoke', 'Water', 'Underwater', 'Ice',
    'City', 'Skyline', 'Street', 'Traffic', 'Buildings', 'Architecture', 'Interior', 'Office', 'Home', 'Kitchen',
    'People', 'Portrait', 'Crowd', 'Family', 'Children', 'Couple', 'Business', 'Working', 'Dancing', 'Party', 'Concert',
    'Sport', 'Fitness', 'Running', 'Football', 'Action', 'Fight', 'Car', 'Driving', 'Motorcycle', 'Train', 'Airplane', 'Boat',
    'Animals', 'Dog', 'Cat', 'Bird', 'Horse', 'Fish', 'Insect', 'Wildlife',
    'Food', 'Drink', 'Coffee', 'Cooking', 'Technology', 'Computer', 'Phone', 'Robot', 'Science', 'Medical', 'Money',
    'Abstract', 'Pattern', 'Texture', 'Background', ['Light leak', 'a light leak overlay'], 'Particles', 'Bokeh', 'Neon',
    ['Greenscreen', 'a green screen'], 'Logo', 'Text', 'Map', ['Aerial', 'an aerial drone shot'], ['Slow motion', 'a slow motion shot'],
    ['Time-lapse', 'a time-lapse'], ['Black and white', 'a black and white picture'], 'Vintage', 'Dark', 'Colorful', 'Minimal',
    'Horror', 'Fantasy', 'Sci-fi', 'Christmas', 'Halloween', 'Wedding', 'Meme', ['Gaming', 'a video game screenshot'],
];

const SOUND = [
    'Explosion', 'Whoosh', 'Impact', 'Hit', 'Punch', 'Swoosh', 'Gunshot', 'Laser', 'Riser', 'Transition', 'Glitch', 'Boom',
    'Footsteps', 'Door', 'Knock', 'Glass', 'Metal', 'Wood', 'Paper', 'Cloth', 'Click', 'Typing', 'Button', 'Switch',
    ['UI', 'a user interface sound'], 'Notification', 'Beep', 'Alarm', 'Bell', 'Ding', 'Pop', 'Bubble', 'Splash', 'Water',
    'Rain', 'Thunder', 'Wind', 'Storm', 'Fire', 'Ocean', 'River', 'Birds', 'Insects', 'Nature', 'Forest', 'Night',
    'City', 'Traffic', 'Crowd', 'Applause', 'Cheering', 'Laugh', 'Scream', 'Voice', 'Whisper', 'Breathing', 'Heartbeat',
    'Dog', 'Cat', 'Animal', 'Horse', 'Car', 'Engine', 'Motorcycle', 'Train', 'Airplane', 'Helicopter', 'Siren', 'Horn',
    'Phone', 'Camera', 'Machine', 'Robot', 'Magic', 'Sci-fi', 'Horror', 'Cartoon', 'Game', 'Coin', 'Success', 'Fail',
    'Ambience', 'Room tone', 'Drone', 'Static', 'Noise', 'Music sting', 'Drum', 'Piano', 'Guitar', 'Kitchen', 'Office',
];

const MUSIC = [
    'Upbeat', 'Happy', 'Sad', 'Dark', 'Epic', 'Cinematic', 'Calm', 'Relaxing', 'Romantic', 'Tense', 'Suspense', 'Energetic',
    'Chill', 'Dramatic', 'Inspiring', 'Funny', 'Mysterious', 'Scary', 'Dreamy', 'Aggressive', 'Peaceful', 'Nostalgic',
    'Rock', 'Pop', 'Electronic', 'EDM', 'Hip hop', 'Trap', 'Jazz', 'Blues', 'Classical', 'Orchestral', 'Ambient', 'Lo-fi',
    'Piano', 'Acoustic', 'Guitar', 'Metal', 'Funk', 'Country', 'Folk', 'Reggae', 'Latin', 'World', 'Synthwave', 'House',
    'Techno', 'Dubstep', 'Soundtrack', 'Corporate', 'Children', 'Christmas', 'Vocals', 'Instrumental', 'Drums', 'Strings',
];

const LISTS = { visual: VISUAL, sound: SOUND, music: MUSIC };

// Which list a file uses: pictures and video frames, music, or sound effects.
function listFor(asset) {
    if (asset.kind !== 'audio') return 'visual';
    return asset.category === 'music' ? 'music' : 'sound';
}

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

// "  vhs   look " -> "Vhs look": one space, first letter capital, the rest as typed.
function tidy(s) {
    const t = String(s || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}
const tagKey = s => (moodOf(s) || tidy(s)).toLowerCase().replace(/[^a-z0-9]/g, '');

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

// The site's tags worth keeping for this file, in vocabulary order (an entry is a name, or [name, model prompt]).
function siteTags(asset) {
    const list = asset.kind !== 'audio' ? 'visual' : asset.category === 'music' ? 'music' : 'sound';
    return providerTags(asset, LISTS[list].map(e => ({ name: Array.isArray(e) ? e[0] : e })));
}

module.exports = { tidy, tagKey, siteTags };
