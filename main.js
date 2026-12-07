// Antenn TV – main process
// Loads the iptv-org public channel database, caches it locally and
// helps the player with CORS / Referer / User-Agent where streams need it.

const { app, BrowserWindow, ipcMain, session, shell, net } = require('electron');
const path = require('path');
const fs = require('fs');

const API = 'https://iptv-org.github.io/api/';
const DATASETS = ['channels', 'streams', 'countries', 'categories', 'logos'];
const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000; // refresh once a day

let mainWindow = null;
let streamRule = null; // { referrer, userAgent } for the stream currently playing

// Look like a normal Chrome browser – some broadcasters block "Electron" user agents
app.userAgentFallback = app.userAgentFallback
  .replace(/\s(Electron|antenn-tv|Antenn TV)\/\S+/gi, '');

const cacheDir = () => path.join(app.getPath('userData'), 'cache');
const cacheFile = (name) => path.join(cacheDir(), `${name}.json`);
const metaFile = () => path.join(cacheDir(), 'meta.json');

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

async function download(name) {
  const res = await net.fetch(API + name + '.json');
  if (!res.ok) throw new Error(`${name}.json: HTTP ${res.status}`);
  const text = await res.text();
  JSON.parse(text); // validate before caching
  fs.writeFileSync(cacheFile(name), text, 'utf8');
}

async function loadRaw(force) {
  fs.mkdirSync(cacheDir(), { recursive: true });
  const meta = readJson(metaFile()) || {};
  const haveAll = DATASETS.every((n) => fs.existsSync(cacheFile(n)));
  const stale = !meta.updated || Date.now() - meta.updated > CACHE_MAX_AGE_MS;
  let warning = null;

  if (force || !haveAll || stale) {
    try {
      await Promise.all(DATASETS.map(download));
      meta.updated = Date.now();
      fs.writeFileSync(metaFile(), JSON.stringify(meta), 'utf8');
    } catch (err) {
      if (!haveAll) throw new Error('Could not download the channel list. Check your internet connection. (' + err.message + ')');
      warning = 'Could not refresh the channel list – showing cached data.';
    }
  }
  const raw = {};
  for (const n of DATASETS) raw[n] = readJson(cacheFile(n)) || [];
  return { raw, updated: meta.updated || null, warning };
}

function qualityValue(q) {
  const m = /(\d+)/.exec(q || '');
  return m ? parseInt(m[1], 10) : 0;
}

function buildCatalog(raw) {
  const channelMap = new Map();
  for (const c of raw.channels) {
    if (c.is_nsfw || c.closed) continue; // no adult or closed channels
    channelMap.set(c.id, c);
  }

  // Pick the best logo per channel (main feed, in use, PNG/SVG preferred)
  const logos = new Map();
  for (const l of raw.logos) {
    if (!channelMap.has(l.channel) || !l.url) continue;
    const score = (l.feed ? 0 : 4) + (l.in_use ? 2 : 0) + (/png|svg/i.test(l.format || '') ? 1 : 0);
    const cur = logos.get(l.channel);
    if (!cur || score > cur.score) logos.set(l.channel, { score, url: l.url });
  }

  const streamsByChannel = new Map();
  for (const s of raw.streams) {
    if (!s.channel || !s.url || !channelMap.has(s.channel)) continue;
    if (!streamsByChannel.has(s.channel)) streamsByChannel.set(s.channel, []);
    streamsByChannel.get(s.channel).push({
      url: s.url,
      title: s.title || null,
      quality: s.quality || null,
      label: s.label || null,
      referrer: s.referrer || null,
      user_agent: s.user_agent || null
    });
  }

  const channels = [];
  const countryCounts = {};
  for (const [id, streams] of streamsByChannel) {
    const c = channelMap.get(id);
    // Prefer 24/7, non geo-blocked, higher quality streams first
    streams.sort((a, b) => {
      const pa = (a.label ? 1 : 0), pb = (b.label ? 1 : 0);
      if (pa !== pb) return pa - pb;
      return qualityValue(b.quality) - qualityValue(a.quality);
    });
    const geoBlocked = streams.every((s) => /geo/i.test(s.label || ''));
    channels.push({
      id,
      name: c.name,
      country: c.country,
      categories: c.categories || [],
      website: c.website || null,
      logo: (logos.get(id) || {}).url || c.logo || null,
      geoBlocked,
      streams
    });
    countryCounts[c.country] = (countryCounts[c.country] || 0) + 1;
  }
  channels.sort((a, b) => a.name.localeCompare(b.name));

  const countries = raw.countries
    .filter((c) => countryCounts[c.code])
    .map((c) => ({ code: c.code, name: c.name, flag: c.flag || '', count: countryCounts[c.code] }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const categories = {};
  for (const c of raw.categories) categories[c.id] = c.name;

  return { channels, countries, categories };
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 880,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#0b1020',
    title: 'Antenn TV',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));

  // Any link that tries to open a new window goes to the default browser instead
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

function setupNetwork() {
  const ses = session.defaultSession;
  const isStreamRequest = (d) => d.webContentsId && (d.resourceType === 'xhr' || d.resourceType === 'media');

  // Add Referer / User-Agent when a stream requires it
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const h = details.requestHeaders;
    if (isStreamRequest(details)) {
      if (h.Origin === 'null') delete h.Origin;
      if (streamRule) {
        if (streamRule.referrer) {
          h.Referer = streamRule.referrer;
          try { h.Origin = new URL(streamRule.referrer).origin; } catch { /* ignore */ }
        }
        if (streamRule.userAgent) h['User-Agent'] = streamRule.userAgent;
      }
    }
    callback({ requestHeaders: h });
  });

  // Many broadcasters don't send CORS headers – a desktop app doesn't need that restriction
  ses.webRequest.onHeadersReceived((details, callback) => {
    if (!isStreamRequest(details)) return callback({});
    const h = details.responseHeaders || {};
    for (const k of Object.keys(h)) {
      const lk = k.toLowerCase();
      if (lk === 'access-control-allow-origin' || lk === 'access-control-allow-headers' || lk === 'access-control-allow-credentials') delete h[k];
    }
    h['Access-Control-Allow-Origin'] = ['*'];
    h['Access-Control-Allow-Headers'] = ['*'];
    callback({ responseHeaders: h });
  });
}

ipcMain.handle('catalog:load', async (_e, opts) => {
  const { raw, updated, warning } = await loadRaw(!!(opts && opts.force));
  return { ...buildCatalog(raw), updated, warning };
});

ipcMain.handle('stream:rule', (_e, rule) => {
  streamRule = rule && (rule.referrer || rule.userAgent) ? rule : null;
  return true;
});

ipcMain.handle('net:text', async (_e, url) => {
  if (!/^https?:\/\//i.test(url)) throw new Error('Only http(s) links are supported');
  const res = await net.fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.text();
});

ipcMain.handle('shell:open', (_e, url) => {
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
});

ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  country: (app.getLocaleCountryCode() || '').toUpperCase()
}));

app.whenReady().then(() => {
  setupNetwork();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
