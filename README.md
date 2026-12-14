# ClientClub Downloader

A Chromium Manifest V3 extension (`v4.0.23`) for saving course videos from ClientClub member portals — the HighLevel (GoHighLevel) membership area used by many agencies and coaches — as local MP4 files.

## How ClientClub Courses Are Delivered

ClientClub portals live on `clientclub.net` subdomains and on agency-branded custom domains, all running HighLevel's membership product. Lesson videos are hosted on HighLevel's media stack (`content.apisystem.tech` and related CDNs, including Bunny `b-cdn.net` hosts) and are usually delivered as HLS playlists; some lessons embed Vimeo, Wistia, Loom, or YouTube instead. The extension's `gohighlevel` detector recognises the HighLevel course player by its page fingerprint rather than by domain, which is why it also works on white-labelled portals.

### What It Does

- **HighLevel course player detection:** `detectors/gohighlevel-detector.js` finds the active lesson video and its title on `clientclub.net`, `highleveltechie.com`, and custom-domain portals.
- **HLS to MP4 in the browser:** Segments are fetched in an offscreen document and remuxed into one MP4 with `serp-stream-engine` (Mediabunny); progressive MP4 sources are saved directly.
- **Quality choice:** Available renditions are offered before saving.
- **Embedded third-party players:** Vimeo, Wistia, Loom, and YouTube lessons inside a portal are handled by their dedicated handlers.
- **Download tracker:** A floating in-page manager shows progress per lesson, and an unfinished download returns its free-tier slot.

## Repository Layout

```text
.
├── extension/
│   ├── manifest.json                 # MV3 manifest (v4.0.23)
│   ├── background-enhanced.js        # Service worker and download queue
│   ├── content-enhanced-modular.js   # Content-script entry point
│   ├── detectors/gohighlevel-detector.js
│   ├── handlers/gohighlevel-handler.js
│   ├── detectors/ & handlers/        # Vimeo, Wistia, Loom, YouTube, Circle support
│   ├── download-manager/             # Floating in-page queue
│   ├── offscreen.html                # HLS/DASH-to-MP4 remux host
│   ├── popup.html / popup-enhanced.js
│   ├── auth/                         # SERP email OTP activation modules
│   └── modules/                      # serp-stream-engine, hls2mp4, dash2mp4, Mediabunny
├── scripts/package-extension.mjs     # Manifest validator and ZIP release packager
├── CHANGELOG.md
└── LICENSE
```

## Loading Unpacked Locally

Works in Chrome, Brave, Edge, Arc, Opera, and Vivaldi:

1. Download `clientclub-downloader-v4.0.23.zip` from [GitHub Releases](https://github.com/GanjaFarmer/clientclub-downloader/releases), or build it:
   ```bash
   node scripts/package-extension.mjs
   ```
2. Extract the archive to a folder you will keep (or load `extension/` directly).
3. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the folder.
4. Log in to your ClientClub portal, open a lesson, and start the download from the page control or the toolbar popup.

## Chrome Permissions Explained

- Host access lists `clientclub.net`, `highleveltechie.com`, `content.apisystem.tech`, Bunny CDN, and the Vimeo, Wistia, Loom, YouTube, and Kajabi media hosts. Because ClientClub portals are often served from an agency's own domain, the manifest also includes `*://*/*`; the content script only activates when it detects a HighLevel course player.
- `downloads` — writes the MP4.
- `activeTab`, `tabs`, `scripting` — reads the open lesson and mounts the controls.
- `cookies`, `declarativeNetRequestWithHostAccess` — uses your signed-in session and sets the headers the media CDN expects.
- `offscreen` — segment joining and MP4 muxing off the page thread.
- `storage` — activation and queue state.

## Links & Help

- Official product page: [ClientClub Downloader](https://apps.serp.co/clientclub-downloader?via=github)
- Documentation & support: [help.serp.store](https://help.serp.store/en/)

## Usage Notice & Licensing

Intended for saving courses you have legitimate access to, for personal offline study. Respect the course creator's rights.

- Extension source in this repository is released under the MIT License — see [LICENSE](./LICENSE).
- Bundled **Mediabunny** (`extension/modules/serp-stream-engine/mediabunny.min.mjs` and `extension/modules/mediabunny/`) is licensed under MPL-2.0 — see [`extension/modules/serp-stream-engine/THIRD_PARTY_NOTICES.txt`](./extension/modules/serp-stream-engine/THIRD_PARTY_NOTICES.txt) and [`extension/modules/serp-stream-engine/mediabunny.LICENSE.txt`](./extension/modules/serp-stream-engine/mediabunny.LICENSE.txt).

## Store Listings

- **Chrome Web Store:** https://chromewebstore.google.com/detail/mflejcdofaopecogphmkimehoaocajod
- **Firefox Add-ons (AMO):** https://addons.mozilla.org/en-US/firefox/addon/clientclub-downloader/
