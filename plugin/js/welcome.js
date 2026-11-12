// Welcome flow model: step order, replay snapshot and key how-tos. No DOM and no settings writes in here.
(function (root) {
    const STEPS = [
        { id: 'welcome', title: 'Welcome', dot: 0 },
        { id: 'searching', title: 'How searching works', dot: 1 },
        { id: 'sites', title: 'Choose your sites', dot: 2 },
        { id: 'credits', title: 'Credits are kept for you', dot: 3 },
        { id: 'folders', title: 'Add your own files', dot: 4 },
        { id: 'grouping', title: 'How your library is grouped', dot: 5 },
        { id: 'organizing', title: 'How organizing works', dot: 5 },
        { id: 'organize', title: 'Organize your library', dot: 5 },
        { id: 'ai', title: 'Connect an AI', dot: 5 },
        { id: 'first', title: 'Your first organization', dot: 5 },
        { id: 'covers', title: 'Covers and music info', dot: 5 },
        { id: 'tagging', title: 'Tagging', dot: 5 },
        { id: 'ready', title: "You're all set", dot: 5 },
    ];
    const DOTS = 6;
    const idx = id => STEPS.findIndex(s => s.id === id);
    // choice (from the Organize step): 'ai' | 'folders' | 'later'. Only the Organize step branches; the rest is linear.
    function nextStep(i, choice) {
        const id = STEPS[i].id;
        if (id === 'organize') return idx(choice === 'ai' ? 'ai' : choice === 'later' ? 'tagging' : 'first');
        return Math.min(STEPS.length - 1, i + 1);
    }
    function prevStep(i, choice) {
        const id = STEPS[i].id;
        if (id === 'first' && choice !== 'ai') return idx('organize');
        if (id === 'tagging') return idx(choice === 'later' ? 'organize' : 'covers');
        return Math.max(0, i - 1);
    }

    // The footer button of the first-organization step. phase: idle | running | review | done; n = checked proposals.
    function firstButton(phase, mode, n = 0) {
        if (phase === 'idle') return { label: mode === 'ai' ? 'Start organizing' : 'Continue', disabled: false };
        if (phase === 'running') return { label: 'Organizing…', disabled: true };
        if (phase === 'review') return { label: 'Accept (' + n + ')', disabled: n < 1 };
        return { label: 'Continue', disabled: false };
    }
    const TAB_LABELS = { video: 'Video', music: 'Music', sfx: 'Sound' };
    const miniTabs = o => Object.keys(TAB_LABELS).filter(d => o.divisions?.[d]?.length).map(d => ({ id: d, label: TAB_LABELS[d] }));

    // Draft how-tos; the key pages are the ones the app already links to in Settings → Sites.
    const KEY_HOWTO = {
        pexels: ['https://www.pexels.com/api/new/', ['Open the page below and sign in, or make a free account.', 'Say what you will use it for, for example “personal video editing”.', 'Accept the terms and submit.', 'Copy the key shown and paste it here.']],
        pixabay: ['https://pixabay.com/api/docs/', ['Sign in or sign up at pixabay.com.', 'Open the API documentation page (the link below).', 'Your key is printed in the parameters section while you are signed in.', 'Copy it and paste it here.']],
        unsplash: ['https://unsplash.com/oauth/applications', ['Sign in at unsplash.com and open Your apps.', 'Click New Application and accept the terms.', 'Give it a name such as “Stock Browser” and a short description.', 'Copy the Access Key (not the Secret key) and paste it here.']],
        flickr: ['https://www.flickr.com/services/apps/create/apply/', ['Sign in to Flickr (it uses a Yahoo account).', 'Open the apply page and choose a non-commercial key.', 'Fill in the app name and what it is for, then submit.', 'Copy the Key (not the Secret) and paste it here.']],
        smithsonian: ['https://api.data.gov/signup/', ['Open the sign-up page below.', 'Enter your name and email address.', 'Check your inbox: the key arrives by email.', 'Copy it and paste it here.']],
        shutterstock: ['https://www.shutterstock.com/developers/apps', ['Sign in to a Shutterstock account (a paid plan is needed).', 'Open the developer Apps page and click Create new app.', 'Name it and accept the terms.', 'Copy the access token and paste it here.']],
        magnific: ['https://www.magnific.com/api', ['Sign in or sign up at magnific.com.', 'Open the API page (the link below) and create an API key.', 'Copy the key and paste it here. Free tracks need the credit "Music by Freepik".']],
        coverr: ['https://coverr.co/developers', ['Sign in or sign up at coverr.co.', 'Open the developers page (the link below) and create an API app.', 'Copy the API key and paste it here. New keys allow about 50 searches an hour.']],
        europeana: ['https://pro.europeana.eu/pages/get-api', ['Sign in or sign up for a free Europeana account.', 'Open the API keys page (the link below) and accept the terms.', 'Copy the key and paste it here.']],
        texel3d: ['https://3dtexel.com/', ['Sign up for a free account at 3dtexel.com.', 'Open your account page and create an API key (free CC0 downloads cost no credits).', 'Copy the key and paste it here.']],
        giphy: ['https://developers.giphy.com/dashboard/', ['Sign in at developers.giphy.com.', 'Click Create an App and choose API.', 'Name it and accept the terms.', 'Copy the API key and paste it here.']],
        klipy: ['https://partner.klipy.com/', ['Open partner.klipy.com and sign up.', 'Create a new app or API key in the dashboard.', 'Copy the key and paste it here.']],
        jamendo: ['https://devportal.jamendo.com/', ['Sign in at devportal.jamendo.com.', 'Create a new application and fill in its name and description.', 'Open the application and find its Client ID.', 'Copy the Client ID and paste it here.']],
        freesound: ['https://freesound.org/apiv2/apply', ['Sign in or sign up at freesound.org.', 'Open the API apply page (the link below).', 'Fill in the short form and submit.', 'Copy the API key (Client secret) and paste it here.']],
        youtube: ['https://console.cloud.google.com/apis/library/youtube.googleapis.com', ['Open Google Cloud Console and create a project.', 'Open the YouTube Data API v3 page (the link below) and click Enable.', 'Go to Credentials, then Create credentials, then API key.', 'Copy the key and paste it here.']],
        lastfm: ['https://www.last.fm/api/account/create', ['Sign in or sign up at last.fm.', 'Open the API account page (the link below).', 'Type an application name such as “Stock Browser” and a short description. Leave the callback URL empty.', 'Submit, then copy the API key (not the shared secret) and paste it here.']],
    };
    const keyHowTo = site => KEY_HOWTO[site] ? { url: KEY_HOWTO[site][0], steps: KEY_HOWTO[site][1] } : null;

    // What the user has now, for every step in replay mode.
    function replayView({ settings = {}, sources = [], keyResults = new Map(), tools = {} }) {
        const off = settings.disabledSources || [];
        const has = s => !!(settings[s.keySetting] || '').trim();
        const test = s => { const r = keyResults.get(s.name); return r ? (r.ok ? 'works' : 'fails') : 'none'; };
        return {
            free: sources.filter(s => !s.needsKey && s.name !== 'folders').map(s => ({ name: s.name, label: s.label, on: !off.includes(s.name) })),
            keyed: sources.filter(s => s.needsKey).map(s => ({ name: s.name, label: s.label, hasKey: has(s), test: test(s) })),
            folders: settings.localFolders || [],
            ytdlp: { found: !!(tools.ytdlp && tools.ytdlp.ok), version: (tools.ytdlp && (tools.ytdlp.version || (/version (\S+?)\)?$/.exec(tools.ytdlp.message || '') || [])[1])) || '' },
        };
    }

    // "How searching works": hover, big player and drag demos play in turn on the fake Browse panel; a chip click plays that one.
    function createDemo(scene, step) {
        const cur = scene.querySelector('.cur'), ghost = scene.querySelector('.ghost'), player = scene.querySelector('.player'), slot = scene.querySelector('.slot');
        const tiles = () => scene.querySelectorAll('.tiles i'), chips = () => step.querySelectorAll('[data-demo]');
        const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
        const at = (el, dx = .5, dy = .5) => { const a = scene.getBoundingClientRect(), b = el.getBoundingClientRect(); return [b.left - a.left + b.width * dx, b.top - a.top + b.height * dy]; };
        const mv = (el, [x, y], ox = 0, oy = 0) => { el.style.transform = 'translate(' + (x - ox) + 'px,' + (y - oy) + 'px)'; };
        let timers = [], next = 0;
        const later = (f, ms) => timers.push(setTimeout(f, ms));
        function stop() { timers.forEach(clearTimeout); timers = []; clearTimeout(next); }
        function run(k) {
            stop();
            tiles().forEach(t => t.classList.remove('hov', 'press')); player.classList.remove('on'); ghost.classList.remove('on'); slot.classList.remove('on');
            chips().forEach(c => c.classList.toggle('act', +c.dataset.demo === k));
            cur.style.transition = 'none'; mv(cur, at(scene, .5, .9)); cur.classList.add('on'); void cur.offsetWidth; cur.style.transition = '';
            const tile = n => tiles()[n];
            if (k === 0) { later(() => mv(cur, at(tile(1), .55, .5)), 60); later(() => tile(1).classList.add('hov'), 1000); }
            if (k === 1) { later(() => mv(cur, at(tile(2), .55, .5)), 60); later(() => tile(2).classList.add('press'), 1000); later(() => tile(2).classList.remove('press'), 1150); later(() => tile(2).classList.add('press'), 1300); later(() => { tile(2).classList.remove('press'); player.classList.add('on'); }, 1450); }
            if (k === 2) {
                later(() => mv(cur, at(tile(0), .5, .5)), 60);
                later(() => { mv(ghost, at(tile(0)), 42, 26); ghost.style.transition = 'none'; ghost.classList.add('on'); void ghost.offsetWidth; ghost.style.transition = ''; }, 1000);
                later(() => { mv(ghost, at(slot), 42, 26); mv(cur, at(slot)); }, 1150);
                later(() => { slot.classList.add('on'); ghost.classList.remove('on'); }, 2400);
            }
            if (!calm) next = setTimeout(() => run((k + 1) % 3), 4600);
        }
        step.querySelectorAll('[data-demo]').forEach(c => c.addEventListener('click', () => run(+c.dataset.demo)));
        return { run, stop };
    }

    // "Tagging": a dashed AI tag appears, then an own tag, then one AI tag is removed and stays removed.
    function tagDemo(scene) {
        const tag = n => scene.querySelector('.tg' + n);
        const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
        let timers = [];
        const later = (f, ms) => timers.push(setTimeout(f, ms));
        function stop() { timers.forEach(clearTimeout); timers = []; }
        function run() {
            stop();
            [1, 2, 3].forEach(n => tag(n).classList.remove('show', 'gone'));
            const steps = [() => tag(1).classList.add('show'), () => tag(2).classList.add('show'), () => tag(3).classList.add('show'), () => tag(3).classList.add('gone')];
            if (calm) { steps.forEach(f => f()); return; }
            steps.forEach((f, k) => later(f, 500 + k * 1100));
            later(run, 6200);
        }
        return { run, stop };
    }

    const api = { STEPS, DOTS, nextStep, prevStep, firstButton, miniTabs, keyHowTo, replayView, createDemo, tagDemo };
    if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Welcome = api;
})(typeof window !== 'undefined' ? window : globalThis);
