# Stock Browser

**Find free videos, photos, music and sound effects, and drop them straight into your DaVinci Resolve edit.**

Stock Browser is a panel inside DaVinci Resolve Studio. You type what you're looking for ("rain on window", "city timelapse", "upbeat piano"), see results from many free sites in one place, preview them by hovering, and add the ones you like to your timeline with one click. Everything you download is kept in one library, so you never download the same thing twice.

## What you can find

| Type | Where it comes from |
|---|---|
| Videos and images | Pexels, Pixabay, NASA (space and Earth footage), Internet Archive (old public-domain films), Openverse |
| Sound effects | Freesound, Internet Archive, Openverse |
| Music | Openverse, Internet Archive, Jamendo, YouTube |
| Textures | Poly Haven, ambientCG |
| Illustrations and vectors | Openverse, Wikimedia Commons |
| GIFs and stickers | GIPHY, KLIPY |
| Your own files | Any folder on your computer, searched without copying anything |

More sites (Unsplash, Flickr, Wikimedia Commons, The Met, Smithsonian and others) can be switched on in Settings.

You can also **paste a link** into the search box (a YouTube video or playlist, or a page from one of the sites above) and Stock Browser downloads what's behind it.

## What you need

- Windows
- **DaVinci Resolve Studio** (the paid version; the free version doesn't allow panels like this)
- Optional but useful: **ffmpeg**, **yt-dlp** and **Deno** (the installer offers to set these up). They're needed for YouTube downloads and for converting some file types so Resolve can open them.

## Install

1. Download `StockBrowser-Setup-<version>.exe` from the Releases page and run it.
2. Restart DaVinci Resolve.
3. In Resolve, open **Workspace → Workflow Integrations → Stock Browser**.

To remove it, uninstall it like any other Windows program. Your downloads are kept.

## First-time setup: get a few free keys

Some sites ask you to sign up for a free "API key" so they know who's using them. It takes a minute each and costs nothing. A few sites (NASA, Internet Archive, Openverse, Poly Haven, ambientCG) work with no key at all, so you can start searching right away.

Click the **gear icon** to open Settings, go to **Sites & keys**, and paste your keys. Each key is checked the moment you paste it, and there's a **Test** button if you want to be sure. Sites still waiting for a key are listed under "Add a key to use these sites".

| Site | Where to get a key |
|---|---|
| Pexels | https://www.pexels.com/api/new/ |
| Pixabay | https://pixabay.com/api/docs/ (shown on the page once you're logged in) |
| Freesound | https://freesound.org/apiv2/apply/ (use the "Client secret/Api key") |
| Unsplash | https://unsplash.com/oauth/applications (the "Access Key") |
| Flickr | https://www.flickr.com/services/apps/create/apply/ (non-commercial key; commercial use needs Flickr's approval) |
| Smithsonian | https://api.data.gov/signup/ (free key, sent by email) |
| YouTube | https://console.cloud.google.com/apis/library/youtube.googleapis.com (a key with "YouTube Data API v3" turned on) |
| Jamendo | https://devportal.jamendo.com/ (the "Client ID" of an app you create) |
| GIPHY | https://developers.giphy.com/dashboard/ (create an "API" app) |
| KLIPY | https://partner.klipy.com/ (create an app) |
| Shutterstock (paid) | https://www.shutterstock.com/developers/apps (needs a paid API plan) |

Tip: for original-quality WAV/FLAC sound effects instead of MP3s, also paste the Freesound client ID and log in once.

## Using it

### Search and browse
1. Pick a **type** (Video, Image, Illustration, Texture, GIF, Sound or Music).
2. Type your search. Use the **tabs** to look at one site at a time, or **All** to search everything at once.
3. Use **Filters** to narrow things down (for example "commercial use only").

Two special tabs: **Folders** searches your own folders (add them in Settings → Library), and **Library** shows everything you've already downloaded.

### Preview
- **Hover** over a card to preview it. Sounds play right away and show a waveform.
- **Click** a card (or press Enter) for the big player.
- In the player: **Space** plays/pauses, **J / K / L** play backward / stop / forward, **← →** step a frame, **↑ ↓** go to the previous or next result.
- The top bar has a volume slider, a mute button, and **Normalize**, which plays every sound at the same loudness (your files aren't changed).

### Get it into Resolve
- **Add to timeline** puts the clip at your playhead on a new track (video, audio, or both), or on the outermost track when that one is entirely empty. "Add all" one after another keeps the clips on the first one's track.
- **Media Pool only** adds it to the Media Pool without touching the timeline.
- Or just **drag** a card into Resolve. If it isn't downloaded yet, a longer drag starts the download; drag again once it's ready. A clip with In/Out marks lands marked: the original file goes into the open Media Pool bin with those marks, and no trimmed copy is made. If you let go before Resolve is ready, drag again. Shift / Alt (picture or sound only) work on **Add to timeline**, not on a drag.

### Use just part of a clip
In the player, press **I** to set where the clip starts and **O** for where it ends (or drag the `[ ]` handles). Then "Add to timeline" adds only that part. Press **Alt+X** to clear. The whole file is still downloaded once, so you can grab a different part later.

### Pick several at once
Ctrl-click (or Shift-click, or use the tick box) to pick multiple cards, then use the bar at the bottom to act on all of them. Press **Esc** to clear your picks.

### Music or sound effect?
Some sounds land in the wrong category. Right-click a sound card (or use "Save as" in the preview) to change it. The file moves to the right folder and Stock Browser remembers.

### Credits
Click **Credits for this timeline** in the status bar to see every stock clip on your current timeline, with the ones that need credit listed first. Each has a **Copy** button. The credit text is also saved as a small `.txt` file next to each download.

### YouTube
With a YouTube key and yt-dlp, you can download video with sound, video only, or audio only, and optionally just a section. Files are converted to formats Resolve opens (H.264/AAC). On the YouTube tab, or by pasting a playlist link, **Download all** saves a whole playlist into its own folder. Tracks you already have are skipped. No account is needed to use the app. For links that need you signed in, you can turn on Site cookies in Settings > Downloads (Firefox, or an imported cookies.txt); YouTube may block accounts used this way. If YouTube asks for a "not a bot" check, the app pauses YouTube lookups and downloads for a while.

Note: anything from YouTube, GIFs, and pasted links from other sites have unclear rights. They're marked "check the rights yourself", and the "commercial use" filter hides them.

## Where your files go

By default, downloads go to `Videos\Stock Library`, with a folder each for Videos, Sound Effects, Music and Images. You can change any of these folders in Settings. You can also choose which Media Pool bin each type goes into (for example `Audio/SFX`; the bin is created if it's missing).

Stock Browser remembers every item across all your Resolve projects, so nothing is ever downloaded twice.

Your media stays in those folders; the app's own data does not. The index of what you downloaded, your tags and the record of converted files are kept in `%APPDATA%StockBrowserlibraries<id>` (one folder per library), and thumbnails in `%LOCALAPPDATA%StockBrowsercache`. Settings → Folders and bins shows both. Older libraries are moved there once when the app starts; the old files are renamed `.moved-to-appdata`, never deleted.

Converted files (Settings → Downloads) are named `<original>_converted.<ext>`, and go to the library's `Converted` folder or next to the original, as you choose. Existing converted files keep their names.

## Settings at a glance

Open Settings with the gear icon. There's a search box on the left that finds any setting.

- **General**: previews, preview loudness, display, help and tools.
- **Sites and keys**: turn sites on or off and paste keys. **On** gives a site its own tab; **In All** includes it in the All search.
- **Search** and **Browsing**: search defaults, and how results look and open.
- **Downloads**: quality, YouTube options, and **Automatically copy over site tags** (off by default).
- **Folders and bins**: where files go, Media Pool bins, timeline behavior.
- **Library**: your own folders, album covers and what's already downloaded.
- **Shortcuts** and **Developer**.

## Groups and tags

Make and edit groups, covers and tags yourself in the Library; search finds files by tag. Groups and tags you already have are kept. New files arrive ungrouped. The panel can look up a missing album cover online. It does not group or tag files for you, and there are no AI features.

## Updates

Stock Browser checks for a new version at most once a day and offers to update. The new version starts the next time you reopen the panel.

---

## For developers

**Install from source** (links the folder instead of copying it):

```
powershell -ExecutionPolicy Bypass -File install.ps1 -Dev
```

Use `-Uninstall` to remove the plugin while keeping downloads.

**Tests**

```
node --test "tests/*.test.js"
```

**UI work:** open `plugin/index.html` through any local web server to work with fake data (`js/mock-api.js` loads when there's no Electron bridge). Run outside Resolve with `npx electron plugin` (everything except Add to timeline works).

**RAM diagnostics:** the dev build records background RAM samples in the rolling diagnostics log. Run `node tools/newlogs.js --memory` for the latest samples and spikes. Add `--json` for per-process measurements and view context.

**Releasing:** needs Inno Setup 6 (`winget install JRSoftware.InnoSetup`; free for non-commercial use).

```
powershell -ExecutionPolicy Bypass -File installer\build.ps1 -Repo owner/name
```

This builds `dist\StockBrowser-Setup-<version>.exe`, `dist\StockBrowser-<version>.zip` and `dist\latest.json`. Bump the version in `plugin\package.json` first, then upload the three files to a GitHub release tagged `v<version>` and mark it as the latest. Installed panels read `https://github.com/<owner/name>/releases/latest/download/latest.json`, verify the sha256, and copy the update over.
