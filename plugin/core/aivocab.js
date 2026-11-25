// The words AI tags are picked from. The local models (CLIP for pictures, CLAP for sounds) can
// only choose from a list, so each kind of file has its own; a connected AI gets the same list as
// its preferred words. The user's own words (Settings → AI and tagging) are added to every list.
//
// An entry is a tag name, or [name, prompt] when the name alone describes it badly to the model.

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

// The mood words of the music list: never taken from a title (a "Happy" track can be sad).
const MOODS = new Set(MUSIC.slice(0, 22).map(x => x.toLowerCase()));
const { moodOf } = require('./moodmap');

const LISTS = { visual: VISUAL, sound: SOUND, music: MUSIC };

// Which list a file uses: pictures and video frames, music, or sound effects.
function listFor(asset) {
    if (asset.kind !== 'audio') return 'visual';
    return asset.category === 'music' ? 'music' : 'sound';
}

const PROMPT = {
    visual: name => `a picture of ${name.toLowerCase()}`,
    sound: name => `the sound of ${name.toLowerCase()}`,
    music: name => `${name.toLowerCase()} music`,
};

// Own words from Settings: "Anime, VHS look; Retro" -> ['Anime', 'VHS look', 'Retro'].
function extraWords(text) {
    return [...new Set(String(text || '').split(/[,;\n]+/).map(s => tidy(s)).filter(Boolean))];
}

// "  vhs   look " -> "Vhs look": one space, first letter capital, the rest as typed.
function tidy(s) {
    const t = String(s || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}
const tagKey = s => (moodOf(s) || tidy(s)).toLowerCase().replace(/[^a-z0-9]/g, '');

// [{ name, prompt }] for one list plus the user's words (no doubles, case ignored).
function labelsFor(list, extra = []) {
    const seen = new Set();
    const out = [];
    for (const e of [...LISTS[list], ...extra]) {
        const [name, prompt] = Array.isArray(e) ? e : [e, PROMPT[list](e)];
        if (seen.has(tagKey(name))) continue;
        seen.add(tagKey(name));
        out.push({ name, prompt });
    }
    return out;
}

// "Tag detail" (Settings -> AI and tagging): how many tags a file gets at most, and how sure the local model must be.
const DETAIL = { few: { max: 2, minP: 0.2, rel: 0.6 }, normal: { max: 3, minP: 0.12, rel: 0.5 }, lots: { max: 5, minP: 0.06, rel: 0.25 } };
const detailOf = d => DETAIL[d] || DETAIL.normal;

// A specific tag makes its general family tag unnecessary: a forest picture is "Forest", not also "Nature".
const PARENT = {
    Forest: 'Nature', Mountains: 'Nature', Ocean: 'Nature', Beach: 'Nature', River: 'Nature', Lake: 'Nature', Waterfall: 'Nature',
    Desert: 'Nature', Field: 'Nature', Flowers: 'Nature', Trees: 'Nature',
    Sunset: 'Sky', Sunrise: 'Sky', Clouds: 'Sky', Stars: 'Space', Moon: 'Space', 'Earth from space': 'Space',
    Skyline: 'City', Street: 'City', Traffic: 'City', Buildings: 'City', Architecture: 'Buildings',
    Portrait: 'People', Crowd: 'People', Family: 'People', Children: 'People', Couple: 'People', Dancing: 'People', Working: 'People', Business: 'People',
    Dog: 'Animals', Cat: 'Animals', Bird: 'Animals', Horse: 'Animals', Fish: 'Animals', Insect: 'Animals', Wildlife: 'Animals',
    Running: 'Sport', Fitness: 'Sport', Football: 'Sport', Driving: 'Car', Underwater: 'Water',
    Coffee: 'Drink', Cooking: 'Food', Kitchen: 'Home', Computer: 'Technology', Phone: 'Technology', Robot: 'Technology',
    Lightning: 'Storm', Rain: 'Storm', Snow: 'Storm',
    Birds: 'Nature', Insects: 'Nature', Thunder: 'Storm', Orchestral: 'Classical',
};
const parentsOf = n => { const out = []; for (let p = PARENT[n]; p && !out.includes(p); p = PARENT[p]) out.push(p); return out; };

// Only words from the vocabulary (the user's own words included) survive; the general tag goes when a
// more specific one of its family is there; at most `max`. Order is kept (title words come first).
function closeTags(names, labels, max = 3) {
    const canon = new Map(labels.map(l => [tagKey(l.name), l.name]));
    const kept = [];
    for (const n of names) {
        const c = canon.get(tagKey(n));
        if (c && !kept.includes(c)) kept.push(c);
    }
    const covered = new Set(kept.flatMap(parentsOf));
    return kept.filter(n => !covered.has(n)).slice(0, max);
}

module.exports = { MOODS, LISTS, listFor, labelsFor, extraWords, tidy, tagKey, DETAIL, detailOf, closeTags, PARENT };
