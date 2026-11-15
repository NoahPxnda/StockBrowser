// Welcome flow model: step order, replay snapshot and key how-tos. No DOM and no settings writes in here.
(function (root) {
    const STEPS = [
        { id: 'welcome', title: 'Welcome', dot: 0 },
        { id: 'searching', title: 'How searching works', dot: 1 },
        { id: 'sites', title: 'Choose your sites', dot: 2 },
        { id: 'credits', title: 'Credits are kept for you', dot: 3 },
        { id: 'first', title: 'Organize library', dot: 4 },
        { id: 'ready', title: "You're all set", dot: 5 },
    ];
    const DOTS = 6;
    const idx = id => STEPS.findIndex(s => s.id === id);
    const nextStep = i => Math.min(STEPS.length - 1, i + 1);
    const prevStep = i => Math.max(0, i - 1);
    function firstButton(phase) {
        if (phase === 'loading' || phase === 'running') return { label: phase === 'loading' ? 'Loading…' : 'Organizing…', disabled: true };
        return { label: phase === 'idle' ? 'Organize library' : 'Continue browsing', disabled: false };
    }
    const TAB_LABELS = { video: 'Video', music: 'Music', sfx: 'Sound', image: 'Images', texture: 'Textures', gif: 'GIFs' };
    const miniTabs = o => Object.keys(TAB_LABELS).filter(d => o.divisions?.[d]?.length).map(d => ({ id: d, label: TAB_LABELS[d] }));
    function organizationView(status = {}) {
        const state = status.state || 'idle', pending = status.pending || 0;
        const labels = { idle: 'Ready to organize', running: 'Organizing library', paused: 'Organization paused', blocked: 'Organization needs attention', partial: 'Library available · work remains', completed: 'Library organized' };
        const complete = state === 'completed' && !pending && !status.failed;
        return { title: state === 'completed' && !complete ? labels.partial : labels[state] || labels.blocked, complete, running: state === 'running', resumable: ['paused', 'blocked', 'partial'].includes(state) || state === 'completed' && !complete,
            counts: `${status.processed || 0} of ${status.total || 0} processed · ${status.changed || 0} changed · ${status.unchanged || 0} unchanged · ${status.unresolved || 0} unresolved · ${status.failed || 0} failed · ${pending} unprocessed`, retryNotice: status.retryNotice || '' };
    }

    // Official-source review: reports/credential-guide-audit.md. Never include saved credentials in guide content.
    /** @typedef {{url: string, portal: string, purpose: string, credential: string, steps: string[], note: string, reviewed: string}} CredentialGuide */
    /** @returns {CredentialGuide} */
    const guide = (url, portal, purpose, credential, steps, note = '') => ({ url, portal, purpose, credential, steps, note, reviewed: '2026-11-14' });
    const KEY_HOWTO = {
        brave: { ...guide('https://api-dashboard.search.brave.com/documentation/pricing', 'https://api-dashboard.search.brave.com/', 'Web image search', 'API key', ['Create a Brave Search API account and review the current Search plan and credits.', 'Create a Search API key in the dashboard and paste it here.', 'Test the key, then select Brave under Images. Brave stays outside All by default.'], 'Searches and key tests use your API credits. Results come from websites, not a stock-image licence: check reuse rights. Review Brave storage terms and your plan before keeping results or downloads. Image search returns up to 200 results without further pages.'), reviewed: '2026-11-15' },
        pexels: guide('https://help.pexels.com/hc/en-us/articles/900004904026-How-do-I-get-an-API-key', 'https://www.pexels.com/api/', 'Video and photo search', 'API key', ['Sign in to your Pexels account.', 'Open the API account page and review current access.', 'If you already have a key, copy it into the key field and test the connection.'], 'New API key issuance is currently paused according to Pexels. Existing key entry remains available.'),
        pixabay: guide('https://pixabay.com/api/docs/', 'https://pixabay.com/api/docs/', 'Video and image search', 'API key', ['Sign in or create a Pixabay account.', 'Open the API documentation and find the key parameter.', 'Copy your personal API key into the key field and test the connection.'], 'Free API access has rate and usage limits.'),
        unsplash: guide('https://unsplash.com/documentation', 'https://unsplash.com/oauth/applications', 'Photo search', 'Access Key', ['Sign in to Unsplash and register as a developer.', 'Open Your apps, choose New Application and complete the required details.', 'Copy the Access Key, not the Secret Key, into the key field and test the connection.'], 'New apps start in demo mode. Higher production limits require approval and compliance with API guidelines.'),
        flickr: guide('https://www.flickr.com/services/api/misc.api_keys.html', 'https://www.flickr.com/services/apps/create/apply/', 'Photo search', 'Application Key', ['Sign in to Flickr and open the application page.', 'Describe your intended use and apply for the appropriate commercial or non-commercial key.', 'Copy the Key, not the Secret, into the key field and test the connection.'], 'Commercial API use requires prior permission. Individual photo licences still apply.'),
        smithsonian: guide('https://api.data.gov/signup/', 'https://api.data.gov/signup/', 'Smithsonian Open Access search', 'api.data.gov API key', ['Open the official api.data.gov signup page in your browser.', 'Complete the signup form and follow its instructions to receive an API key.', 'Paste that API key into the key field and test the connection.'], 'The signup form requires JavaScript; its current fields were not verified in this review.'),
        shutterstock: guide('https://api-reference.shutterstock.com/', 'https://www.shutterstock.com/account/developers/apps', 'Paid stock search and licensing', 'OAuth access token', ['Sign in to Shutterstock and create an application in Account → Developers.', 'Use the official OAuth flow to obtain an access token with licenses.create, licenses.view and purchases.view scopes. A consumer key alone is not a download token.', 'Paste the access token and test the connection. Choose the API subscription ID if required by your plan; leave sandbox enabled for testing.', 'Only disable sandbox when ready to license paid media using your own API subscription.'], 'A website subscription alone does not provide API licensing. Live downloads can spend your subscription allowance or money.'),
        magnific: guide('https://docs.magnific.com/api-reference/music/overview', 'https://www.magnific.com/api', 'Music search', 'Magnific API key', ['Sign in to Magnific and follow Get your API key.', 'Create or copy an API key from your developer account.', 'Paste the key and test the connection.'], 'Account entitlements and API charges depend on your plan. Stock Browser requests free tracks and retains the “Music by Freepik” credit.'),
        coverr: guide('https://coverr.co/developers', 'https://coverr.co/developers', 'Video search', 'API key', ['Sign in or create a Coverr account.', 'Choose Get API Key on the official developers page and follow the account instructions.', 'Copy the API key into the key field and test the connection.'], 'Coverr advertises 50 free calls per hour without a credit card. Logged-in issuance fields were not verified.'),
        europeana: guide('https://pro.europeana.eu/page/get-api', 'https://apis.europeana.eu/', 'Cultural heritage search', 'Personal API key (wskey)', ['Create a Europeana account or sign in.', 'Follow the official APIs page to request or manage a personal key in your account.', 'Copy the API key into the key field and test the connection.'], 'Personal API keys are free. Project keys provide higher request rates; item rights vary.'),
        texel3d: guide('https://3dtexel.com/wp-json/3dtexel-api/v1/openapi.json', 'https://3dtexel.com/api-keys/', 'Handmade CC0 texture downloads', 'User API key (Bearer token)', ['Sign in to your 3DTexel account and open API keys.', 'Create a user API key with read and download permissions.', 'Paste the key into the key field and test the connection.'], 'The official API lists free CC0 downloads at zero credits. AI and premium assets have different terms; Stock Browser filters for handmade free assets.'),
        giphy: guide('https://developers.giphy.com/docs/api/', 'https://developers.giphy.com/dashboard/', 'GIF search', 'API key', ['Sign in to the GIPHY Developer Dashboard.', 'Choose Create an API Key and complete your application details for API access.', 'Copy the API key into the key field and test the connection.'], 'Keys start with beta limits. Production upgrades require review and may involve pricing.'),
        klipy: guide('https://docs.klipy.com/', 'https://partner.klipy.com/', 'GIF search', 'API key', ['Open the official KLIPY partner portal and sign in or register.', 'Follow Create API Key in the official documentation and portal.', 'Copy the API key into the key field and test the connection.'], 'Public documentation confirms the key route; account requirements, current form fields and entitlements were not verified.'),
        jamendo: guide('https://developer.jamendo.com/v3.0', 'https://devportal.jamendo.com/', 'Music search', 'Client ID', ['Sign in or create a Jamendo developer account.', 'Create an application in the developer portal and choose the appropriate API plan.', 'Copy its Client ID, not a client secret, into the key field and test the connection.'], 'API access and music licensing are separate. Commercial uses may need additional permission or licensing.'),
        freesound: guide('https://freesound.org/docs/api/authentication.html', 'https://freesound.org/apiv2/apply', 'Sound search and previews', 'Client secret/Api key', ['Sign in to Freesound and request API credentials from the application page.', 'Copy the Client secret/Api key into the API key field and test the connection.', 'For original WAV, FLAC and other source files, also enter the Client ID from that same application, then choose Log in to Freesound and authorize access.'], 'MP3 previews use the API key; originals require OAuth. New applications require PKCE under current Freesound docs; this app’s legacy login may fail until upgraded. Sound licences and API commercial-use terms still apply.'),
        youtube: guide('https://developers.google.com/youtube/data/getting-started', 'https://console.cloud.google.com/apis/library/youtube.googleapis.com', 'YouTube search', 'Google Cloud API key', ['Sign in to Google Cloud Console and select or create a project.', 'Enable YouTube Data API v3, then open APIs & services → Credentials and create an API key.', 'Paste the key into the key field and test the connection.'], 'Requests consume your project quota. This key enables search; downloading also needs the separate download tool and permission to use the media.'),
        lastfm: guide('https://www.last.fm/api/authentication', 'https://www.last.fm/api/account/create', 'Optional music mood enrichment', 'API key', ['Sign in to Last.fm and open the API account application page.', 'Complete the application details requested by Last.fm.', 'Copy the API key, not the shared secret, into the key field and test the connection.'], 'The account form could not be fetched; its current fields were not verified. This optional key enriches music moods; it does not enable a search source.'),
        anthropic: guide('https://platform.claude.com/docs/en/get-api-key', 'https://platform.claude.com/settings/keys', 'Cloud AI assistance and tagging', 'Claude API key', ['Sign in to the Claude Console and open API keys.', 'Create a key for your intended account and workspace, then copy it while shown.', 'Paste the API key here, choose Test connection to list models, then choose a model.'], 'Use an API key with model access. API usage is billed under your API account; a browser login is not a key.'),
        openai: guide('https://developers.openai.com/api/docs/quickstart', 'https://platform.openai.com/api-keys', 'Cloud AI assistance and tagging', 'Secret API key', ['Sign in to the OpenAI API dashboard and choose your project.', 'Open API keys and create a secret key with the model access this app needs.', 'Paste the key here, choose Test connection to list models, then choose a model.'], 'API requests use your API account billing and limits. Check your current API credits and billing separately from your ChatGPT plan.'),
        gemini: guide('https://ai.google.dev/gemini-api/docs/api-key', 'https://aistudio.google.com/apikey', 'Cloud AI assistance and tagging', 'Gemini API key', ['Sign in to Google AI Studio and open API keys.', 'Create or select a Gemini API key for the intended Google Cloud project.', 'Paste the key here, choose Test connection to list models, then choose a model.'], 'Available models, free quota and paid billing depend on your project, region and tier.'),
        deepseek: guide('https://api-docs.deepseek.com/', 'https://platform.deepseek.com/api_keys', 'Cloud AI assistance and tagging', 'DeepSeek API key', ['Sign in to the DeepSeek API platform.', 'Open API keys from the official first-call guide and create a key.', 'Paste the key here, choose Test connection to list models, then choose a model.'], 'API requests require usable account credit and are billed under your API account.'),
        ollama: guide('https://docs.ollama.com/api/introduction', 'https://ollama.com/download', 'AI through your local Ollama server', 'Server address and model', ['Install Ollama and download or run a local model.', 'Start the local server and enter its OpenAI-compatible server address, normally http://localhost:11434/v1.', 'Choose Test connection to list models, then choose the installed model.'], 'Local models need no cloud API key. Ollama cloud models have separate account, key and billing requirements.'),
        lmstudio: guide('https://lmstudio.ai/docs/developer/core/server', 'https://lmstudio.ai/', 'AI through your local LM Studio server', 'Server address and model', ['Install LM Studio and download a model your computer can run.', 'Load the model, start the server in Developer, then enter its OpenAI-compatible server address, normally http://localhost:1234/v1.', 'Choose Test connection to list models, then choose the loaded model.'], 'This app’s local connection expects a server without required API-token authentication. Use its local address; token-protected servers need separate integration support.'),
    };
    const keyHowTo = site => Object.hasOwn(KEY_HOWTO, site) ? KEY_HOWTO[site] : null;
    // Shared markup for Settings and welcome: guide content stays above the caller's credential input.
    function credentialGuide(h, site, source = {}) {
        const how = keyHowTo(site);
        if (!how && !source.keyUrl) return null;
        const link = (url, text) => h('a', { href: url, 'data-href': url, target: '_blank', rel: 'noopener noreferrer' }, text);
        return h('div', { class: 'tutorial' },
            h('h4', { text: how ? `How to ${site === 'ollama' || site === 'lmstudio' ? 'connect' : 'get a ' + how.credential}` : `Set up ${source.label || site}` }),
            how ? h('p', { class: 'muted', text: how.purpose }) : null,
            how?.note ? h('p', { class: 'warning', text: how.note }) : null,
            h('ol', {}, ...(how?.steps || ['Open the official account page below.', 'Follow the service’s instructions to obtain API credentials.', 'Paste your credential below and test the connection.']).map(text => h('li', { text }))),
            h('div', { class: 'guide-links' },
                how ? link(how.url, 'Setup guide') : null,
                link(how?.portal || source.keyUrl, site === 'ollama' || site === 'lmstudio' ? 'Download server' : 'Open credential page'),
                how ? h('time', { class: 'review-date', datetime: how.reviewed, text: `Reviewed ${new Date(how.reviewed + 'T00:00:00Z').toLocaleDateString('en-GB', { dateStyle: 'medium', timeZone: 'UTC' })}` }) : h('span', { class: 'review-date', text: 'Setup not reviewed' })));
    }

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

    const api = { STEPS, DOTS, nextStep, prevStep, firstButton, miniTabs, organizationView, keyHowTo, credentialGuide, replayView, createDemo };
    if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Welcome = api;
})(typeof window !== 'undefined' ? window : globalThis);
