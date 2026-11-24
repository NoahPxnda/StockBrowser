// Key steps shown under "How to get a <Site> key". Plain text; **bold** marks a button or page name.
// `checked` is the date the steps were compared with the real site; null = the page could not be read then.
const KEY_STEPS = {
    pexels: { url: 'https://www.pexels.com/api/', minutes: 3, checked: '2026-11-24',
        note: 'Pexels has paused new key requests on that page. If you cannot get one, turn Pexels off or use another site.',
        steps: ['Open **pexels.com/api** with the button below.', 'Log in, or make a free account.', 'Click **Get Started**. If it says new keys are paused, come back later.', 'Copy the key, paste it in the box above, then click **Test**.'] },
    pixabay: { url: 'https://pixabay.com/api/docs/', minutes: 5, checked: '2026-11-24',
        note: 'Free. Pixabay allows 100 requests per minute.',
        steps: ['Open **pixabay.com/api/docs** with the button below.', 'Log in, or make a free account. It only asks for an email and a password.', 'Scroll to **Search Images**. In the Parameters table, your key is written next to `key (required)`.', 'Copy it, paste it in the box above, then click **Test**.'] },
    youtube: { url: 'https://console.cloud.google.com/apis/library/youtube.googleapis.com', minutes: 15, checked: '2026-11-24',
        note: 'Free, with a daily limit of 10,000 units. A search costs 100.',
        steps: ['Sign in with a Google account and open the button below.', 'Create a project in the Google Cloud console, if you have none.', 'Click **Enable** on **YouTube Data API v3**.', 'Open **Credentials**, click **Create credentials**, then **API key**.', 'Copy the key, paste it in the box above, then click **Test**.'] },
    freesound: { url: 'https://freesound.org/apiv2/apply/', minutes: 5, checked: null,
        note: 'Free. The same page also gives the Client ID for original-quality downloads.',
        steps: ['Open **freesound.org/apiv2/apply** with the button below.', 'Log in, or make a free account.', 'Fill in the short form and submit it.', 'Copy the **Client secret / API key**, paste it in the box above, then click **Test**.'] },
    unsplash: { url: 'https://unsplash.com/oauth/applications', minutes: 10, checked: '2026-11-24',
        note: 'Free: 50 requests an hour while the app is in demo mode.',
        steps: ['Open **unsplash.com/developers** with the button below and click **Register as a developer**.', 'Log in, or make a free account.', 'Click **New Application**, accept the terms and give it a name.', 'Copy the **Access Key**, paste it in the box above, then click **Test**.'] },
    brave: { url: 'https://api-dashboard.search.brave.com/register', minutes: 12, checked: '2026-11-24',
        note: 'Brave asks for a card to prevent abuse. Searches beyond the monthly free credit cost money.',
        steps: ['Open the Brave Search API dashboard with the button below and register.', 'Pick a plan under **Get started**. Brave asks for a card.', 'Open **API Keys** and click **Add API Key**.', 'Copy the key, paste it in the box above, then click **Test**.'] },
    lastfm: { url: 'https://www.last.fm/api/account/create', minutes: 4, checked: null,
        note: 'Free. Only the API key is needed, not the shared secret.',
        steps: ['Open **last.fm/api/account/create** with the button below.', 'Log in, or sign up for free.', 'Fill in the form. A name is enough; the callback URL can stay empty.', 'Copy the **API key**, paste it in the box above, then click **Test**.'] },
    tmdb: { url: 'https://www.themoviedb.org/settings/api', minutes: 6, checked: null,
        note: 'Free for personal use. Either the v3 key or the read token works.',
        steps: ['Open **themoviedb.org/settings/api** with the button below.', 'Log in, or make a free account.', 'Click **Create** and choose **Developer**, then fill in the short form.', 'Copy the **API Key**, paste it in the box above, then click **Test**.'] },
};

if (typeof module === 'object' && module.exports) module.exports = { KEY_STEPS };
else window.KeySteps = { KEY_STEPS };
