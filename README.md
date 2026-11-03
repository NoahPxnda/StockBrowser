# Stock Browser

A DaVinci Resolve Studio panel for searching, previewing and adding free stock media:
videos and images from **Pexels** and **Pixabay**, sound effects from **Freesound**, and (no key needed)
space/Earth footage from **NASA**, public-domain films and audio from the **Internet Archive**, and music,
sounds and images from **Openverse**, CC0 textures from **Poly Haven** and **ambientCG**, and files in **your own folders**
(e.g. Texturelabs downloads) without copying them. Off by default and switched on in Settings: Unsplash, YouTube,
**Jamendo** (music), **GIPHY** and **KLIPY** (GIFs and stickers; KLIPY is what Discord uses), Wikimedia Commons, The Met, the Cleveland Museum of Art, **Flickr** (CC photos) and the **Smithsonian** (CC0 images). Paste a link into the search box
to download what's behind it.

## Install

For other people: run `StockBrowser-Setup-<version>.exe` (see **Releases** below). It installs the panel, copies
Resolve's own WorkflowIntegration.node from their Resolve Studio install, and offers to install ffmpeg and yt-dlp.

From this folder (development):

```
powershell -ExecutionPolicy Bypass -File install.ps1
```

Restart Resolve, then open **Workspace > Workflow Integrations > Stock Browser**.
(`-Dev` links the folder instead of copying it; `-Uninstall` removes the plugin but keeps your downloads.)

On first start, open Settings (gear icon) and paste the free API keys:

| Site | Where to get a key |
|---|---|
| Pexels | https://www.pexels.com/api/new/ |
| Pixabay | https://pixabay.com/api/docs/ (shown on the page once logged in) |
| Freesound | https://freesound.org/apiv2/apply/ (the "Client secret/Api key") |
| Unsplash | https://unsplash.com/oauth/applications (the "Access Key") |
| Flickr | https://www.flickr.com/services/apps/create/apply/ (non-commercial key; commercial use needs Flickr's approval) |
| Smithsonian | https://api.data.gov/signup/ (free key, sent by email) |
| Shutterstock (paid) | https://www.shutterstock.com/developers/apps (your own app + token with the licenses.create scope; downloads need a paid API plan) |
| YouTube | https://console.cloud.google.com/apis/library/youtube.googleapis.com (a key with "YouTube Data API v3" on) |
| Jamendo | https://devportal.jamendo.com/ (the "Client ID" of an app you create) |
| GIPHY | https://developers.giphy.com/dashboard/ (an "API" app) |
| KLIPY | https://partner.klipy.com/ (create an app; test keys allow 100 requests an hour) |

Keys are checked as soon as they're pasted. Sites waiting for a key aren't in the Sites list (they're under "Add a key
to use these sites"), and a reminder above the results lists them until you choose "Don't remind me again".

For original WAV/FLAC sounds instead of HQ MP3s, also paste the Freesound client ID and log in once.

## How it works

- **Types**: Video, Image, Texture, GIF, Sound, Music. **Tabs** switch the site; only sites that have the chosen type are shown.
  Sound and Music are both sounds: sites that know the difference are asked for the right one, and results are sorted
  by category. Anything not marked as music counts as a sound effect (and is saved to Sound Effects).
- **Correcting music / sound effect**: right-click a sound card, or "Save as" in its preview. A downloaded file moves to
  the right folder (the library follows it, so it still never downloads twice), unless it has gone into a Resolve project
  (added, imported or dragged): then it stays where it is so no project loses it. Corrections stick for good.
- **YouTube sorting**: music if it's an official release ("Artist - Topic" channel, "Provided to YouTube by"), in
  YouTube's Music category or tagged with a music topic, unless the title/tags say sound effect, SFX, FX or free sound.
  The Sound tab leans the search towards sound effects; the Music tab asks for YouTube's Music category.
  **Folders** searches the folders added in Settings; **Library** is everything already downloaded.
- **Sites** (Settings → Sites): each has **On** (gets a tab) and **In All** (searched by the All tab). Unsplash, Flickr, Smithsonian, YouTube,
  Wikimedia Commons, The Met and the Cleveland Museum start off. Your folders start out of All.
- **Hover** to preview (click the playing waveform or picture to move its playhead), click elsewhere on the card, double-click, or Enter for the big player. Ctrl-click (or Shift-click, or the tick) picks cards: while anything is picked, plain clicks add or remove cards, Esc empties the basket and clicks open the player again. Use the bar at the bottom on everything picked. Sounds always show a waveform the panel draws (plus the cover when there is one);
  videos show their shape (16:9, 9:16 vertical, ...).
- **Top bar**: preview volume, mute, and **Normalize** (every sound you hover or play at the same loudness; files unchanged).
- **Add to timeline** puts the clip at the playhead on the first free track and moves the playhead to its end.
- **Drag** a card into Resolve. A drag only starts after a clear move, so a click with a wobble opens the player instead.
  A clip that isn't downloaded yet downloads on a longer drag; drag again once it's ready.
- **No duplicates, nothing downloads twice.** Clips are identified by site + ID across every project. Files go to
  `Videos\Stock Library` by default, with a folder per type (Videos, Sound Effects, Music, Images) that can each be changed.
- **YouTube** (key + yt-dlp): video with audio, video only or audio only, optionally just a part; formats Resolve opens (H.264/AAC).
  yt-dlp downloads in Your folders (and clips already in the project) are recognised by the [video ID] in the file name.
- **Playlists** (YouTube tab, or a pasted playlist link): "Download all" saves every track into a folder named after the
  playlist, e.g. `Music\Ape Escape\Title [ID].mp3`, with the cover as `folder.jpg`. Each track counts on its own: tracks you
  already have are skipped. Showing playlists makes page 1 of a YouTube search cost 200 instead of 100 daily units.
- **Pasted links**: pages of the sites above are looked up through their API (title, credit, licence known); YouTube
  watch links with `&list=` give the video and the playlist; direct file links are fetched as they are; other sites go
  through yt-dlp and are marked "check the rights yourself".
- **Covers**: downloaded MP3s and MP4s get the thumbnail / album cover (and title/artist from yt-dlp). In MP4s it's stored
  as metadata, not as an extra track. WAVs can't hold one.
- **GIFs** download as MP4; **stickers** become ProRes 4444 with their transparent background. Most GIFs are clips of
  films and shows: their rights are unknown, so they're marked and the "commercial use" filter hides them.
- WebM/Ogg files (Wikimedia) and sticker GIFs are converted with ffmpeg so Resolve can open them.
- **In / out like in Resolve's Media Pool**: in the player (or while hovering a card) press **I** and **O**, drag the
  [ ] handles on the bar, or Shift-drag across it; **Alt+X** clears. "Add to timeline" then places only that part
  (Resolve's source in/out), "Media Pool only" sets the clip's In / Out there. The whole file is downloaded once.
  Marks stay per clip until the panel closes. The player: Space, **J K L** (backward / stop / forward, faster with
  each press), ← → a frame (Shift: a second), ↑ ↓ the previous / next result.
- **Media Pool bins** (Settings → Where files go): a bin per type (e.g. `Audio/SFX`, made when missing), or the bin
  that's open in the Media Pool, for every project or only the open one. Clips already in the project are reused.
- **Previews start at once**: sounds play right away and are levelled as soon as they're measured. YouTube sounds
  get a hover preview too: their audio link is looked up in the background (yt-dlp) for the cards on screen.
- **Credits for this timeline** (status bar) lists the stock clips on the current timeline, the ones needing credit first.
  Each clip has a **Copy** button; the site's own credit text is used when it has one. That text is also kept in the
  library and saved as a small `.txt` next to the downloaded file.
- **AI tags** (optional, Settings → AI): tags like "Anime", "Rain" or "Upbeat" on library items and folder files,
  made in the background while the panel isn't used, by the panel's own models (free, offline after a one-time
  ~300 MB download) or your own AI connection (Claude, OpenAI, Gemini key, or Ollama / LM Studio on your computer).
  Filter by them (Filters → Tag), click a card's tag, or right-click → Edit tags…. A tag you remove stays removed.
- **Settings** is split into pages (Sites & keys, Where files go, Downloads, YouTube, Your folders, Sound, AI). It has a
  **Test** button for each API key and says plainly whether ffmpeg and yt-dlp were found.

## Releases and updates

```
powershell -ExecutionPolicy Bypass -File installer\build.ps1 -Repo owner/name
```

Builds `dist\StockBrowser-Setup-<version>.exe`, `dist\StockBrowser-<version>.zip` and `dist\latest.json` (needs
Inno Setup 6: `winget install JRSoftware.InnoSetup`; its free license is for non-commercial use). Bump the version in
`plugin\package.json`, then upload the three files to a GitHub release tagged `v<version>` on that repository and mark it
as the latest. Installed panels check `https://github.com/<owner/name>/releases/latest/download/latest.json` at most once
a day, offer the update, check its sha256, and copy it over; the new version runs once the panel is reopened.

## Development

```
node --test "tests/*.test.js"
```

Open `plugin/index.html` through any local web server to work on the UI with fake data (`js/mock-api.js` loads when there is no Electron bridge).
Run outside Resolve with `npx electron plugin` (standalone mode: everything except Add to timeline).

`plugin/vendor/ai` (the AI model worker, ONNX Runtime and the AI SDKs) is built from the repo's `package.json`:

```
npm install
npm run vendor
```
