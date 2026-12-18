// Credential how-to guides for each key site (used by Settings → Sites). The welcome flow is vaulted in vault/welcome/.
(function (root) {

    // Review dates refer to public provider documentation. Never include saved credentials in guide content.
    /** @typedef {{url: string, portal: string, purpose: string, credential: string, steps: string[], note: string, reviewed: string}} CredentialGuide */
    /** @returns {CredentialGuide} */
    const guide = (url, portal, purpose, credential, steps, note = '') => ({ url, portal, purpose, credential, steps, note, reviewed: '2026-12-18' });
    const KEY_HOWTO = {
        brave: guide('https://api-dashboard.search.brave.com/documentation/quickstart', 'https://api-dashboard.search.brave.com/register', 'Web image search', 'API key', ['Verify your email, then activate Search under Plans using a payment card.', 'Under API Keys, click Add API Key, name the key and paste it here.', 'Test the key, then select Brave under Images. Brave stays outside All by default.'], 'Searches and key tests use your API credits. Results come from websites, not a stock-image licence: check reuse rights. Review Brave storage terms and your plan before keeping results or downloads. Image search returns up to 200 results without further pages.'),
        pexels: guide('https://help.pexels.com/hc/en-us/articles/900004904026-How-do-I-get-an-API-key', 'https://www.pexels.com/api/', 'Video and photo search', 'API key', ['Sign in to your Pexels account.', 'Open the API account page and review current access.', 'If you already have a key, copy it into the box above and click Test.'], 'New API key issuance is currently paused according to Pexels. Existing key entry remains available.'),
        pixabay: guide('https://pixabay.com/api/docs/', 'https://pixabay.com/api/docs/', 'Video and image search', 'API key', ['Sign in or create a Pixabay account.', 'Open the API documentation and find the key parameter.', 'Copy your personal API key into the box above and click Test.'], 'Free API access has rate and usage limits.'),
        unsplash: guide('https://unsplash.com/documentation', 'https://unsplash.com/oauth/applications', 'Photo search', 'Access Key', ['Sign in to Unsplash and register as a developer.', 'Open Your apps, choose New Application and complete the required details.', 'Copy the Access Key, not the Secret Key, into the box above and click Test.'], 'New apps start in demo mode. Higher production limits require approval and compliance with API guidelines.'),
        flickr: guide('https://www.flickrhelp.com/hc/en-us/articles/4404070036884-Flickr-API', 'https://www.flickr.com/services/api/keys/apply/', 'Photo search', 'Application Key', ['Sign in with a Flickr Pro account.', 'Choose Apply for Non-Commercial Key or Apply for Commercial Key. Describe your use and submit the form.', 'When approved, paste the Key above and click Test. Keep the Secret private.'], 'A Flickr Pro subscription is required to request a key. Commercial requests need approval. Individual photo licences still apply.'),
        smithsonian: guide('https://api.data.gov/signup/', 'https://api.data.gov/signup/', 'Smithsonian Open Access search', 'api.data.gov API key', ['Open the official api.data.gov signup page in your browser.', 'Complete the signup form and follow its instructions to receive an API key.', 'Paste that API key into the box above and click Test.'], 'Enable JavaScript in your browser to use the signup form.'),
        shutterstock: guide('https://api-reference.shutterstock.com/', 'https://www.shutterstock.com/account/developers/apps', 'Paid stock search and licensing', 'OAuth access token', ['Sign in to Shutterstock and create an application in Account → Developers.', 'Open the application details and choose **Token** → **Generate token**.', 'For licensing, select licenses.create, licenses.view and purchases.view. Click **Continue** and sign in.', 'Copy the access token immediately. Shutterstock displays it only once.', 'Paste the token above and click Test. Enter your API subscription ID if needed and leave sandbox enabled for testing.', 'Disable sandbox only when you are ready to pay for licences.'], 'A website subscription alone does not provide API licensing. Live downloads can spend your subscription allowance or money.'),
        magnific: guide('https://docs.magnific.com/quickstart', 'https://www.magnific.com/user/organization/api-keys', 'Music search', 'Magnific API key', ['Sign in with your organization’s administrator email.', 'Open **API Keys** in the dashboard and generate a key.', 'Paste the key and test the connection.'], 'Enterprise users may need to request access from their Magnific representative. Charges depend on your plan. Stock Browser requests free tracks and retains the “Music by Freepik” credit.'),
        coverr: guide('https://coverr.co/developers', 'https://coverr.co/developers', 'Video search', 'API key', ['Sign in or create a Coverr account.', 'Go to **Profile** → **API** and create an application. Copy its API key.', 'Paste the API key in the box above and click Test.'], 'Check the developer page for free request limits.'),
        europeana: guide('https://pro.europeana.eu/page/get-api', 'https://www.europeana.eu/account/api-keys', 'Cultural heritage search', 'Personal API key (wskey)', ['Create a Europeana account or sign in.', 'Open **API keys** in your account and request a personal key. Copy it once it appears.', 'Paste the API key in the box above and click Test.'], 'Personal API keys are free. Project keys provide higher request rates; item rights vary.'),
        texel3d: guide('https://3dtexel.com/wp-json/3dtexel-api/v1/openapi.json', 'https://3dtexel.com/api-keys/', 'Handmade CC0 texture downloads', 'User API key (Bearer token)', ['Sign in or create a free 3DTexel account. Open **API keys**.', 'Create a key with **read** and **download** permissions.', 'Paste the key into the box above and click Test.'], 'The official API lists free CC0 downloads at zero credits. AI and premium assets have different terms; Stock Browser filters for handmade free assets.'),
        giphy: guide('https://developers.giphy.com/docs/api/', 'https://developers.giphy.com/dashboard/', 'GIF search', 'API key', ['Sign in to the GIPHY Developer Dashboard.', 'Click **Create an API Key**, choose the API option and complete the application details.', 'Paste the API key in the box above and click Test.'], 'Keys start with beta limits. Production upgrades require review and may involve pricing.'),
        klipy: guide('https://docs.klipy.com/', 'https://partner.klipy.com/', 'GIF search', 'API key', ['Open the official KLIPY partner portal and sign in or register.', 'Open **API Keys** and create a platform for your app. Copy its key.', 'Paste the API key in the box above and click Test.'], 'Testing keys allow up to 100 requests per hour.'),
        jamendo: guide('https://developer.jamendo.com/v3.0/authentication', 'https://devportal.jamendo.com/', 'Music search', 'Client ID', ['Sign in or create a Jamendo developer account.', 'Select **Create an application** and choose a plan. Stock Browser only needs **Read only** access.', 'Paste the **Client ID** above and click Test. Keep the client secret private.'], 'API access and music licensing are separate. Commercial uses may need additional permission or licensing.'),
        freesound: guide('https://freesound.org/docs/api/authentication.html', 'https://freesound.org/apiv2/apply/', 'Sound search and previews', 'Client secret/Api key', ['Sign in to Freesound and request API credentials from the application page.', 'Copy the Client secret/Api key into the API key field and test the connection.', 'For original WAV, FLAC and other source files, also enter the Client ID from that same application, then choose Log in to Freesound and authorize access.'], 'MP3 previews use the API key; originals require OAuth. Applications registered from November 2026 require PKCE, which Stock Browser does not yet support. Sound licences and API commercial-use terms still apply.'),
        youtube: guide('https://developers.google.com/youtube/registering_an_application', 'https://console.cloud.google.com/apis/library/youtube.googleapis.com', 'YouTube search', 'Google Cloud API key', ['Sign in to Google Cloud Console and select or create a project.', 'Enable YouTube Data API v3, then open APIs & services → Credentials and create an API key.', 'Paste the key into the box above and click Test.'], 'Requests consume your project quota. This key enables search; downloading also needs the separate download tool and permission to use the media.'),
    };
    const keyHowTo = site => Object.hasOwn(KEY_HOWTO, site) ? KEY_HOWTO[site] : null;
    function guideSteps(h, list) {
        const bold = text => text.split('**').map((part, i) => i % 2 ? h('b', { text: part }) : part);
        return h('ol', { class: 'howto' }, ...list.map(t => h('li', {}, h('span', {}, ...bold(t)))));
    }
    function credentialGuide(h, site, source = {}) {
        const how = keyHowTo(site);
        if (!how && !source.keyUrl) return null;
        const link = (url, text) => h('a', { href: url, 'data-href': url, target: '_blank', rel: 'noopener noreferrer' }, text);
        return h('div', { class: 'tutorial' },
            h('div', { class: 'ktitle', text: how ? `Set up your ${how.credential}` : `Set up ${source.label || site}` }),
            how?.note ? h('p', { class: 'knote', text: how.note }) : null,
            guideSteps(h, how?.steps || ['Open the official account page below.', 'Follow the site’s instructions to get your credentials.', 'Paste your credential above and test the connection.']),
            h('div', { class: 'guide-links' },
                how && how.url !== how.portal ? link(how.url, 'Setup guide') : null,
                link(how?.portal || source.keyUrl, 'Open setup page'),
                how ? h('time', { class: 'review-date', datetime: how.reviewed, text: `Reviewed ${new Date(how.reviewed + 'T00:00:00Z').toLocaleDateString('en-GB', { dateStyle: 'medium', timeZone: 'UTC' })}` }) : h('span', { class: 'review-date', text: 'Setup not reviewed' })));
    }

    // Numbered how-to from core/keysteps.js, shared by Settings → Sites and the welcome page so both always match.
    // **bold** marks a button or page name. Sites without steps fall back to credentialGuide. `open(url)` opens a link.
    const keySteps = () => root.KeySteps?.KEY_STEPS || (typeof module !== 'undefined' ? require('../core/keysteps.js').KEY_STEPS : {});
    function keyGuide(h, src, open) {
        const all = keySteps(), k = Object.hasOwn(all, src.name) ? all[src.name] : null;
        if (!k) return credentialGuide(h, src.name, src);
        return h('div', { class: 'tutorial' },
            h('div', { class: 'ktitle', text: `Set up your ${src.label} key${k.minutes ? ' · about ' + k.minutes + ' minutes' : ''}` }),
            h('p', { class: 'knote', text: k.note }),
            guideSteps(h, k.steps),
            h('div', { class: 'kact' }, h('button', { type: 'button', text: `Open ${src.label} ↗`, title: k.url, onclick: () => open(k.url) })),
            k.more ? h('div', { class: 'ktitle', text: k.more.title }) : null,
            k.more ? guideSteps(h, k.more.steps) : null,
            k.more?.url ? h('div', { class: 'kact' }, h('button', { type: 'button', text: `${k.more.label} ↗`, onclick: () => open(k.more.url) })) : null);
    }

    const api = { keyHowTo, credentialGuide, keyGuide };
    if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Welcome = api;
})(typeof window !== 'undefined' ? window : globalThis);
