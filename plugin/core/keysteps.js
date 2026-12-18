// Key steps shown under "How to get a <Site> key". Plain text; **bold** marks a button or page name.
// `checked` is the date the steps were compared with the real site; null = the page could not be read then.
const KEY_STEPS = {
    pexels: { url: 'https://www.pexels.com/api/', checked: '2026-12-18',
        note: 'Pexels has paused new API key requests. You can still use an existing key.',
        steps: ['Open the Pexels API page and sign in.', 'Copy your existing API key.', 'Paste it in the box above and click **Test**.'] },
    pixabay: { url: 'https://pixabay.com/api/docs/', minutes: 2, checked: '2026-11-24',
        note: 'Free. No payment card required.',
        steps: ['Open the Pixabay API documentation and sign in or create an account.', 'Find **Search Images**. In the **Parameters** table, copy the value next to **key (required)**.', 'Paste it in the box above and click **Test**.'] },
    youtube: { url: 'https://console.cloud.google.com/apis/library/youtube.googleapis.com', minutes: 15, checked: '2026-11-24',
        note: 'Searches count toward your Google Cloud project’s daily quota.',
        steps: ['Open Google Cloud and sign in with your Google account.', 'Select a project or create one.', 'On the **YouTube Data API v3** page, click **Enable**.', 'Go to **Credentials** → **Create credentials** → **API key**.', 'Copy the key, paste it in the box above and click **Test**.'] },
    freesound: { url: 'https://freesound.org/apiv2/apply/', minutes: 5, checked: null,
        note: 'The API key lets you preview sounds. For original files, follow the extra steps below.',
        steps: ['Open the Freesound application page and sign in or create an account.', 'Complete and submit the form.', 'Copy the **Client secret / API key**, paste it in the box above and click **Test**.'],
        // Optional second part: the key gives MP3 previews; originals need the Client ID and a one-time authorize on freesound.org.
        more: { title: 'Optional: original WAV and FLAC files', url: 'https://freesound.org/home/app_permissions/', label: 'Manage Freesound access',
            steps: ['On the same page, copy the **Client ID** shown next to your key.', 'Paste it in the **Client ID** box and click **Log in to Freesound**.', 'Click **Authorize** on Freesound.'] } },
    unsplash: { url: 'https://unsplash.com/oauth/applications', minutes: 10, checked: '2026-11-24',
        note: 'Demo apps have a lower hourly request limit.',
        steps: ['Sign in to Unsplash and register as a developer if prompted.', 'Click **New Application**, accept the terms and give it a name.', 'Copy the **Access Key**, paste it in the box above and click **Test**.'] },
    brave: { url: 'https://api-dashboard.search.brave.com/register', minutes: 12, checked: '2026-11-24',
        note: 'Brave asks for a card to prevent abuse. Searches beyond the monthly free credit cost money.',
        steps: ['Sign in to the Brave Search API dashboard or create an account.', 'Choose a plan under **Get started**.', 'Open **API Keys** and click **Add API Key**.', 'Copy the key, paste it in the box above and click **Test**.'] },
};

if (typeof module === 'object' && module.exports) module.exports = { KEY_STEPS };
else window.KeySteps = { KEY_STEPS };
