# DarkByte — APK Store

A static, mobile-first APK storefront that runs entirely on GitHub Pages. No server, no build step, no accounts: the site reads `catalog.json`, and every APK download points at a GitHub Release asset.

- **Store URL (after Pages is enabled):** `https://charlie187-dev.github.io/darkbyte/`
- **Repo:** `Charlie187-dev/darkbyte` (public)
- **Publish flow:** GitHub Release + `catalog.json` update, handled by `scripts/publish.py`

## How it works

1. You build and sign an APK.
2. `scripts/publish.py` reads its metadata with `aapt2`, verifies its signature, uploads it to a GitHub Release, rewrites `catalog.json`, and commits + pushes.
3. GitHub Pages redeploys. The store lists the app; anyone with the link can view it and download the APK.
4. Android's browser handles the download and shows the install prompt — web pages cannot silently install APKs.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Storefront shell, app dialog, install guide |
| `assets/style.css` | All styling (self-contained, no external fonts) |
| `assets/app.js` | Catalog fetch/cache, search, filters, hash routing, details, copy checksum |
| `assets/logo.svg` | Store logo / favicon |
| `catalog.json` | The live catalog the site reads |
| `scripts/publish.py` | APK publisher (release upload + catalog update + git commit) |
| `icons/`, `screenshots/` | Images copied here by the publisher |
| `.nojekyll` | Tells GitHub Pages to serve files as-is |

## Preview locally

```sh
cd darkbyte-store
python3 -m http.server 8080
# open http://localhost:8080
```

## Publish an app

Requirements: `gh` logged in (`gh auth login`), `aapt2`, `apksigner`, `git`, and a clone with a configured remote.

```sh
# check what would happen first
python3 scripts/publish.py /path/to/MyApp.apk --dry-run \
  --category Tools \
  --description "What the app does." \
  --release-notes "First release." \
  --icon /path/to/icon.png \
  --screenshot /path/to/shot1.png

# actually publish
python3 scripts/publish.py /path/to/MyApp.apk \
  --category Tools \
  --description "What the app does." \
  --release-notes "First release." \
  --icon /path/to/icon.png \
  --screenshot /path/to/shot1.png \
  --featured
```

What the script does:

- `aapt2 dump badging` → package name, versionCode, versionName, label, minSdk.
- `apksigner verify --print-certs` → stores `signerSha256`.
- Uploads the APK to a GitHub Release tagged `<package>-v<versionName>` (override with `--tag`).
- Copies icon/screenshots into the repo, updates `catalog.json`, commits only those files and pushes.

For a new app you must supply `--category` and `--description` (or `--description-file`). For updates, run the same command with the new APK; existing `description`, `category`, `developer`, `iconUrl`, `screenshots` and `featured` are kept unless you pass them again. `releaseNotes` defaults to `Version <version>` when omitted, and `publishedAt` stays on the original publish date.

Guardrails:

- Refuses a lower `versionCode` than what's in the catalog (`--allow-downgrade` to override).
- Refuses an update signed by a different certificate (`--allow-signer-change` to override). Android itself rejects such updates anyway.
- `--dry-run` prints the exact catalog entry and release URL without touching anything.
- `--no-push` commits locally without pushing.
- Use `--no-featured` to remove the featured spotlight from an app.

**Remember:** every release needs the same keystore as before. Back up your keystores. If the APK's launcher icon is an adaptive XML icon (`mipmap-anydpi-v26/...xml`), the script skips extracting it and the site shows a monogram instead — pass `--icon` to supply a PNG.

## Manual publish (alternative)

1. Create a GitHub Release whose tag is `<package>-v<versionName>`, e.g. `aether.fx-v2.4`.
2. Upload the APK to that release (URL pattern: `https://github.com/Charlie187-dev/darkbyte/releases/download/<tag>/<file>.apk`).
3. Edit `catalog.json` → add/update the app entry and set `updatedAt` to today.
4. Commit and push.

## Catalog schema

```json
{
  "schema": 1,
  "store": { "name": "DarkByte", "tagline": "Apps, straight from the source." },
  "updatedAt": "2026-12-25",
  "apps": [
    {
      "id": "example",
      "name": "Example",
      "developer": "Your name",
      "packageName": "com.example.app",
      "versionName": "1.2.0",
      "versionCode": 12,
      "category": "Tools",
      "description": "Multi-line description.\nSecond line.",
      "releaseNotes": "What's new in 1.2.0",
      "iconUrl": "icons/example.png",
      "screenshots": ["screenshots/example-1.png"],
      "apkUrl": "https://github.com/Charlie187-dev/darkbyte/releases/download/com.example.app-v1.2.0/Example-1.2.0.apk",
      "apkSize": 12345678,
      "apkSha256": "64-char-hex",
      "signerSha256": "64-char-hex",
      "minSdk": 26,
      "publishedAt": "2026-12-20",
      "updatedAt": "2026-12-25",
      "featured": true
    }
  ]
}
```

- Only `id` and `name` are strictly required by the site; everything else is optional and degrades gracefully.
- `iconUrl` and `screenshots` accept repository-relative paths or `https://` URLs.
- `apkUrl` must be `https://` (GitHub Release asset links work).
- Set `featured: true` on one app to show the spotlight card above the grid.

## First-time GitHub setup

```sh
# from the darkbyte-store folder
git init -b main
git add .
git commit -m "Initial DarkByte storefront"
gh repo create Charlie187-dev/darkbyte --public --source=. --remote=origin --push

# enable GitHub Pages from the root of main with the API
gh api -X POST repos/Charlie187-dev/darkbyte/pages \
  -f "source[branch]=main" -f "source[path]=/"
```

Once the Pages build finishes, the store is live at `https://charlie187-dev.github.io/darkbyte/`.

If you rename the repo or use a different owner, update `REPO` in `assets/app.js` and `DEFAULT_REPO` in `scripts/publish.py`.

## Notes and limits

- The repo is public, so the catalog and every APK in Releases are readable by anyone with the URL. Only publish what you're happy to share.
- Web pages can't detect installed apps or auto-update them. Users download the newer APK and install it over the old one (same signing key keeps app data).
- For in-app install/update buttons later, wrap this same HTML in a thin WebView APK with a `DownloadListener` that hands the APK to `PackageInstaller`.
- If an in-app browser (Facebook/Messenger/TikTok) blocks downloads, open the page in Chrome.
- GitHub Pages serves static files from the repo root; `.nojekyll` keeps asset folders untouched.
