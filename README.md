# Antenn TV

Browse and watch free, publicly available TV channels by country on Windows.

## Where the channels come from
- **iptv-org** (built in): community database of publicly available streams, with
  channels, countries, categories and logos. Downloaded at start-up and cached for 24 h.
  Adult and closed channels are filtered out.
- **Your own M3U playlists** (optional): "+ Add" in the sidebar. One-click option for
  **Free-TV/IPTV**, a smaller curated list of free-to-air channels.

Some channels are geo-blocked (only work inside their home country) and public streams
can go offline without notice. The app tries the next source automatically.

## Build (GitHub Actions)
1. Create a new GitHub repository, e.g. `antenn-tv`.
2. Upload the **contents** of this folder so the repo root looks like:
   ```
   .github/workflows/build.yml
   build/icon.ico
   build/icon.png
   src/index.html
   src/app.js
   src/styles.css
   main.js
   preload.js
   package.json
   README.md
   .gitignore
   ```
3. Actions → "Build Windows installer" runs automatically (or use "Run workflow").
4. Open the finished run → download the **AntennTV-Setup** artifact → unzip → run the installer.

## Run locally (optional)
```
npm install
npm start
```

## Shortcuts
↑/↓ change channel · F fullscreen (or double-click) · M mute · Space pause ·
T theater mode · Ctrl+F search
