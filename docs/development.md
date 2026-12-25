# Development and releases

[Back to the README](../README.md)

## Install from source

The development install links the plugin folder.

```powershell
powershell -ExecutionPolicy Bypass -File install.ps1 -Dev
```

Use `-Uninstall` to remove the plugin while keeping downloads.

## Tests

```powershell
node --test "tests/*.test.js"
npm run test:ui
```

`test:ui` runs every `tools/check-*.cjs` in hidden windows on fake data (about 2 minutes). Add part of a name to run some of them: `npm run test:ui -- drag`. Run both before a release.

**UI work:** open `plugin/index.html` through any local web server to work with fake data (`js/mock-api.js` loads when there's no Electron bridge). Run outside Resolve with `npx electron plugin` (everything except Add to timeline works).

**RAM diagnostics:** the dev build records background RAM samples in the rolling diagnostics log. Run `node tools/newlogs.js --memory` for the latest samples and spikes. Add `--json` for per-process measurements and view context.

## Build a release

Use [Inno Setup 6](https://jrsoftware.org/inno-setup/downloads) and bump the version in `plugin/package.json` and `plugin/manifest.xml`. Write the release notes in `plugin/updates/v<version>.md`: a first line with the date (`<!-- 2026-12-24 -->`), then the text for the GitHub release. The panel shows the same text in **Settings → General → Update log** and once after the update. Put its pictures in `docs/media/v<version>/`. Build from a clean checkout of the commit you intend to tag.

```powershell
powershell -ExecutionPolicy Bypass -File installer/build.ps1
```

Every version uses the same installer look: full-window art, no title bar, and problems shown inside the window. The art is in `installer/art` (`npx electron installer/art/render.cjs` redraws it). After changing the installer, run this check. It opens the test windows behind the others and never touches the real panel:

```powershell
powershell -ExecutionPolicy Bypass -File tools/check-installer.ps1
```

To click through the test installer yourself, add `-Try ok`. To see a problem, use `noresolve`, `open`, `space`, `tools` or `link` instead of `ok`; `alltools` skips the tools page and `remove` shows the uninstaller. It installs into a temporary folder and removes itself when you close it.

The build produces `dist/StockBrowser-Setup-<version>.exe` and `dist/StockBrowser-<version>.zip`. Attach the Windows installer to a GitHub release tagged `v<version>` and use the notes file as its text (`gh release create v<version> --notes-file plugin/updates/v<version>.md`).

For a private repository, distribute updates through the Releases page. The panel's automatic updater requires a feed and ZIP that the installed panel can fetch without GitHub credentials. For an accessible update feed, pass `-Repo owner/name` to the build and attach the installer, ZIP, and generated `latest.json` to the release. Mark it as the latest release.
