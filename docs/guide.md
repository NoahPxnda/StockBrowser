# Stock Browser guide

[Back to the README](../README.md)

## What you can find

| Type | Where it comes from |
|---|---|
| Videos and images | Pixabay, NASA (space and Earth footage), Internet Archive (old public-domain films), Openverse |
| Sound effects | Freesound, Internet Archive, Openverse |
| Music | Openverse, Internet Archive, Jamendo, YouTube |
| Textures | Poly Haven, ambientCG |
| Illustrations and vectors | Openverse, Wikimedia Commons |
| GIFs and stickers | GIPHY, KLIPY |
| Your own files | Any folder on your computer, searched without copying anything |

More sites (Unsplash, Flickr, Wikimedia Commons, The Met, Smithsonian and others) can be switched on in Settings.

You can also **paste a link** into the search box (a YouTube video or playlist, or a page from one of the sites above) and Stock Browser downloads what's behind it.

## Site API keys

NASA, Internet Archive, Openverse, Poly Haven, and ambientCG work without a key. For sites that require your own API key, open **Settings → Sites and keys**, paste the key, and use **Test** to check it.

| Site | Where to get a key |
|---|---|
| Pixabay | https://pixabay.com/api/docs/ (shown on the page once you're logged in) |
| Freesound | https://freesound.org/apiv2/apply/ (use the "Client secret/Api key") |
| Unsplash | https://unsplash.com/oauth/applications (the "Access Key") |
| Flickr | https://www.flickr.com/services/api/keys/apply/ (Pro required for new keys. Commercial use requires approval.) |
| Smithsonian | https://api.data.gov/signup/ (free key, sent by email) |
| YouTube | https://console.cloud.google.com/apis/library/youtube.googleapis.com (a key with "YouTube Data API v3" turned on) |
| Jamendo | https://devportal.jamendo.com/ (the "Client ID" of an app you create) |
| GIPHY | https://developers.giphy.com/dashboard/ (create an "API" app) |
| KLIPY | https://partner.klipy.com/ (create an app) |
| Shutterstock (paid) | https://www.shutterstock.com/account/developers/apps (needs a paid API plan) |

Freesound offers free API access for noncommercial use. Original downloads require a client ID and login. Stock Browser currently supports that login only for applications registered before November 2026.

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
- **Media Pool only** adds it to the Media Pool without touching the timeline. If no timeline is open when you click **Add to timeline**, choose **Create Timeline**, **Media Pool only** or **Cancel**. Cancel keeps downloaded files.
- Or **drag** a card into Resolve. If it isn't downloaded yet, a longer drag starts the download. Drag again once it's ready. A marked drag reuses the Media Pool clip or imports the original file into the open bin. If you let go before Resolve is ready, drag again. Use **Add to timeline** for Shift / Alt (picture or sound only).

### Use just part of a clip
In the player, press **I** to set where the clip starts and **O** for where it ends (or drag the `[ ]` handles). **Add to timeline** uses these marks for this placement and leaves saved Media Pool marks alone. Even with part-only downloads enabled, an available full file is reused. Without one, that setting downloads just the selected part for supported links.

Import and drag ask before replacing saved Media Pool marks. **Alt+X** clears the panel marks. In the same session it also restores complete ranges replaced by a drag, unless you've edited them in Resolve. An approved import or replacement of a single In or Out point stays saved.

### Pick several at once
Ctrl-click (or Shift-click, or use the tick box) to pick multiple cards, then use the bar at the bottom to act on all of them. Press **Esc** to clear your picks.

### Music or sound effect?
Some sounds land in the wrong category. Right-click a sound card (or use "Save as" in the preview) to change it. The file moves to the right folder and Stock Browser remembers.

### Credits
Click **Credits for this timeline** in the status bar to see matching stock clips, with the ones that need credit listed first. **Copy all** uses the displayed list. If the timeline is empty or can't be read, choose **Whole Library** to see all downloads. The credit text is also saved as a small `.txt` file next to each download.

### YouTube
With a YouTube key and yt-dlp, you can download video with sound, video only, or audio only, and optionally just a section. Files are converted to formats Resolve opens (H.264/AAC). On the YouTube tab, or by pasting a playlist link, **Download all** saves a whole playlist into its own folder. Tracks you already have are skipped. No account is needed to use the app. For links that need you signed in, you can turn on Site cookies in Settings > Downloads (Firefox, or an imported cookies.txt); YouTube may block accounts used this way. If YouTube asks for a "not a bot" check, the app pauses YouTube lookups and downloads for a while.

Note: anything from YouTube, GIFs, and pasted links from other sites have unclear rights. They're marked "check the rights yourself", and the "commercial use" filter hides them.

## Where your files go

By default, downloads go to `Videos\Stock Library`, with a folder each for Videos, Sound Effects, Music and Images. You can change any of these folders in Settings. You can also choose which Media Pool bin each type goes into (for example `Audio/SFX`; the bin is created if it's missing).

Stock Browser remembers every item across all your Resolve projects, so nothing is ever downloaded twice.

Your media stays in those folders; the app's own data does not. The index of what you downloaded, your tags and the record of converted files are kept in `%APPDATA%\StockBrowser\libraries\<id>` (one folder per library), and thumbnails in `%LOCALAPPDATA%\StockBrowser\cache`. Settings → Folders and bins shows both. Older libraries are moved there once when the app starts; the old files are renamed `.moved-to-appdata`, never deleted.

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

Make and edit groups, covers and tags yourself in the Library; search finds files by tag. Groups and tags you already have are kept. New files arrive ungrouped. The panel can look up a missing album cover online.
