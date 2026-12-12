// Credential how-to guides for each key site (used by Settings → Sites). The welcome flow is vaulted in vault/welcome/.
(function (root) {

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
        magnific: guide('https://docs.magnific.com/api-reference/music/overview', 'https://www.magnific.com/api', 'Music search', 'Magnific API key', ['Sign in to Magnific and follow Get your API key.', 'Create or copy an API key from your developer account.', 'Paste the key and test the connection.'], 'Account entitlements and API charges depend on your plan. DaVinci Stock Browser requests free tracks and retains the “Music by Freepik” credit.'),
        coverr: guide('https://coverr.co/developers', 'https://coverr.co/developers', 'Video search', 'API key', ['Sign in or create a Coverr account.', 'Choose Get API Key on the official developers page and follow the account instructions.', 'Copy the API key into the key field and test the connection.'], 'Coverr advertises 50 free calls per hour without a credit card. Logged-in issuance fields were not verified.'),
        europeana: guide('https://pro.europeana.eu/page/get-api', 'https://apis.europeana.eu/', 'Cultural heritage search', 'Personal API key (wskey)', ['Create a Europeana account or sign in.', 'Follow the official APIs page to request or manage a personal key in your account.', 'Copy the API key into the key field and test the connection.'], 'Personal API keys are free. Project keys provide higher request rates; item rights vary.'),
        texel3d: guide('https://3dtexel.com/wp-json/3dtexel-api/v1/openapi.json', 'https://3dtexel.com/api-keys/', 'Handmade CC0 texture downloads', 'User API key (Bearer token)', ['Sign in to your 3DTexel account and open API keys.', 'Create a user API key with read and download permissions.', 'Paste the key into the key field and test the connection.'], 'The official API lists free CC0 downloads at zero credits. AI and premium assets have different terms; DaVinci Stock Browser filters for handmade free assets.'),
        giphy: guide('https://developers.giphy.com/docs/api/', 'https://developers.giphy.com/dashboard/', 'GIF search', 'API key', ['Sign in to the GIPHY Developer Dashboard.', 'Choose Create an API Key and complete your application details for API access.', 'Copy the API key into the key field and test the connection.'], 'Keys start with beta limits. Production upgrades require review and may involve pricing.'),
        klipy: guide('https://docs.klipy.com/', 'https://partner.klipy.com/', 'GIF search', 'API key', ['Open the official KLIPY partner portal and sign in or register.', 'Follow Create API Key in the official documentation and portal.', 'Copy the API key into the key field and test the connection.'], 'Public documentation confirms the key route; account requirements, current form fields and entitlements were not verified.'),
        jamendo: guide('https://developer.jamendo.com/v3.0', 'https://devportal.jamendo.com/', 'Music search', 'Client ID', ['Sign in or create a Jamendo developer account.', 'Create an application in the developer portal and choose the appropriate API plan.', 'Copy its Client ID, not a client secret, into the key field and test the connection.'], 'API access and music licensing are separate. Commercial uses may need additional permission or licensing.'),
        freesound: guide('https://freesound.org/docs/api/authentication.html', 'https://freesound.org/apiv2/apply', 'Sound search and previews', 'Client secret/Api key', ['Sign in to Freesound and request API credentials from the application page.', 'Copy the Client secret/Api key into the API key field and test the connection.', 'For original WAV, FLAC and other source files, also enter the Client ID from that same application, then choose Log in to Freesound and authorize access.'], 'MP3 previews use the API key; originals require OAuth. New applications require PKCE under current Freesound docs; this app’s legacy login may fail until upgraded. Sound licences and API commercial-use terms still apply.'),
        youtube: guide('https://developers.google.com/youtube/data/getting-started', 'https://console.cloud.google.com/apis/library/youtube.googleapis.com', 'YouTube search', 'Google Cloud API key', ['Sign in to Google Cloud Console and select or create a project.', 'Enable YouTube Data API v3, then open APIs & services → Credentials and create an API key.', 'Paste the key into the key field and test the connection.'], 'Requests consume your project quota. This key enables search; downloading also needs the separate download tool and permission to use the media.'),
    };
    const keyHowTo = site => Object.hasOwn(KEY_HOWTO, site) ? KEY_HOWTO[site] : null;
    // Shared markup for Settings and welcome: guide content stays above the caller's credential input.
    function credentialGuide(h, site, source = {}) {
        const how = keyHowTo(site);
        if (!how && !source.keyUrl) return null;
        const link = (url, text) => h('a', { href: url, 'data-href': url, target: '_blank', rel: 'noopener noreferrer' }, text);
        return h('div', { class: 'tutorial' },
            h('h4', { text: how ? `How to get a ${how.credential}` : `Set up ${source.label || site}` }),
            how ? h('p', { class: 'muted', text: how.purpose }) : null,
            how?.note ? h('p', { class: 'warning', text: how.note }) : null,
            h('ol', {}, ...(how?.steps || ['Open the official account page below.', 'Follow the service’s instructions to obtain API credentials.', 'Paste your credential below and test the connection.']).map(text => h('li', { text }))),
            h('div', { class: 'guide-links' },
                how ? link(how.url, 'Setup guide') : null,
                link(how?.portal || source.keyUrl, 'Open credential page'),
                how ? h('time', { class: 'review-date', datetime: how.reviewed, text: `Reviewed ${new Date(how.reviewed + 'T00:00:00Z').toLocaleDateString('en-GB', { dateStyle: 'medium', timeZone: 'UTC' })}` }) : h('span', { class: 'review-date', text: 'Setup not reviewed' })));
    }

    // Numbered how-to from core/keysteps.js, shared by Settings → Sites and the welcome page so both always match.
    // **bold** marks a button or page name. Sites without steps fall back to credentialGuide. `open(url)` opens a link.
    const keySteps = () => root.KeySteps?.KEY_STEPS || (typeof module !== 'undefined' ? require('../core/keysteps.js').KEY_STEPS : {});
    function keyGuide(h, src, open) {
        const all = keySteps(), k = Object.hasOwn(all, src.name) ? all[src.name] : null;
        if (!k) return credentialGuide(h, src.name, src);
        const bold = text => text.split('**').map((part, i) => i % 2 ? h('b', { text: part }) : part);
        const steps = list => h('ol', { class: 'howto' }, ...list.map(t => h('li', {}, h('span', {}, ...bold(t)))));
        const host = k.url.replace(/^https?:\/\//, '').replace(/\/$/, '');
        return h('div', { class: 'tutorial' },
            h('div', { class: 'ktitle', text: `How to get ${/^[AEIOU]/i.test(src.label) ? 'an' : 'a'} ${src.label} key · about ${k.minutes} minutes` }),
            steps(k.steps),
            h('div', { class: 'kact' }, h('button', { type: 'button', text: `Open ${host} ↗`, onclick: () => open(k.url) }),
                h('span', { class: 'knote', text: k.note })),
            k.more ? h('div', { class: 'ktitle', text: k.more.title }) : null,
            k.more ? steps(k.more.steps) : null,
            k.more?.url ? h('div', { class: 'kact' }, h('button', { type: 'button', text: `${k.more.label} ↗`, onclick: () => open(k.more.url) })) : null);
    }

    const api = { keyHowTo, credentialGuide, keyGuide };
    if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Welcome = api;
})(typeof window !== 'undefined' ? window : globalThis);
