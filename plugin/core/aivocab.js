// The words AI tags are picked from. The local models (CLIP for pictures, CLAP for sounds) can
// only choose from a list, so each kind of file has its own; a connected AI gets the same list as
// its preferred words. The user's own words (Settings → AI) are added to every list.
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
    ['Green screen', 'a green screen'], 'Logo', 'Text', 'Map', ['Aerial', 'an aerial drone shot'], ['Slow motion', 'a slow motion shot'],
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

// [{ name, prompt }] for one list plus the user's words (no doubles, case ignored).
function labelsFor(list, extra = []) {
    const seen = new Set();
    const out = [];
    for (const e of [...LISTS[list], ...extra]) {
        const [name, prompt] = Array.isArray(e) ? e : [e, PROMPT[list](e)];
        if (seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        out.push({ name, prompt });
    }
    return out;
}

module.exports = { LISTS, listFor, labelsFor, extraWords, tidy };
