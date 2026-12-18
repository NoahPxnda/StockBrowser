// Compact Settings guides. **bold** marks a button or field.
// checked records review against public provider pages, including documentation for signed-in steps.
const KEY_STEPS = {
    pexels: { url: 'https://www.pexels.com/api/', checked: '2026-12-18',
        note: 'Pexels has paused new API key requests. You can still use an existing key.',
        steps: ['Open the Pexels API page and sign in.', 'Find and copy your existing API key.', 'Paste it in the box above and click **Test**.'] },
    pixabay: { url: 'https://pixabay.com/api/docs/', minutes: 2, checked: '2026-12-18',
        note: 'Sign in to see your personal key in the documentation.',
        steps: ['Open the Pixabay API documentation and sign in or create an account.', 'Find **Search Images**. In the **Parameters** table, copy the value next to **key (required)**.', 'Paste it in the box above and click **Test**.'] },
    youtube: { url: 'https://console.cloud.google.com/apis/library/youtube.googleapis.com', minutes: 15, checked: '2026-12-18',
        note: 'Searches count toward your Google Cloud project’s daily quota.',
        steps: ['Open Google Cloud and sign in with your Google account.', 'Select a project or create one.', 'On the **YouTube Data API v3** page, click **Enable**.', 'Go to **APIs & services** → **Credentials** → **Create credentials** → **API key**.', 'Copy the key, paste it in the box above and click **Test**.'] },
    freesound: { url: 'https://freesound.org/apiv2/apply/', minutes: 5, checked: '2026-12-18',
        note: 'Search and previews work with an API key. For original files, Stock Browser only supports applications registered before November 2026. Newer apps require PKCE for login.',
        steps: ['Open the Freesound application page and sign in or create an account.', 'Complete and submit the form.', 'Copy the **Client secret / API key**, paste it in the box above and click **Test**.'],
        // Optional second part: the key gives MP3 previews; originals need the Client ID and a one-time authorize on freesound.org.
        more: { title: 'Original files for older applications', url: 'https://freesound.org/home/app_permissions/', label: 'Manage Freesound access',
            steps: ['On the same page, copy the **Client ID** shown next to your key.', 'Expand **Original-file downloads** below. Paste the ID into **Client ID** and click **Log in to Freesound**.', 'Click **Authorize** on Freesound.'] } },
    unsplash: { url: 'https://unsplash.com/oauth/applications', minutes: 10, checked: '2026-12-18',
        note: 'Demo apps can make 50 requests per hour.',
        steps: ['Sign in or join Unsplash. Register as a developer, then open **Your apps**.', 'Click **New Application**, accept the terms and give it a name.', 'Copy the **Access Key**. Keep the **Secret Key** private.', 'Paste the Access Key above and click **Test**.'] },
    brave: { url: 'https://api-dashboard.search.brave.com/register', minutes: 12, checked: '2026-12-18',
        note: 'Brave requires a payment card to activate a plan. Searches beyond the monthly free credit cost money.',
        steps: ['Create a Brave Search API account, verify your email and sign in.', 'Open **Plans** and activate the **Search** plan.', 'Open **API Keys**, click **Add API Key** and name your key.', 'Copy the key, paste it in the box above and click **Test**.'] },
};

if (typeof module === 'object' && module.exports) module.exports = { KEY_STEPS };
else window.KeySteps = { KEY_STEPS };
