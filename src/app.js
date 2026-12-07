/* Antenn TV – renderer */
(() => {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const api = window.antenn;

  const store = {
    get(k, d) { try { const v = localStorage.getItem('antenn.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { localStorage.setItem('antenn.' + k, JSON.stringify(v)); }
  };

  const PAGE = 300;
  const state = {
    catalog: null,
    byId: new Map(),
    countries: new Map(),
    categories: {},
    playlists: store.get('playlists', []),   // [{ id, name, url }]
    plChannels: new Map(),                     // playlistId -> channels[] | 'loading' | Error
    favorites: new Set(store.get('favorites', [])),
    recents: store.get('recents', []),
    view: store.get('view', null),
    hideGeo: store.get('hideGeo', false),
    query: '',
    category: '',
    list: [],
    limit: PAGE,
    current: null,
    hls: null,
    timer: null,
    token: 0
  };

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const initials = (name) => (name || '?').replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  const catName = (id) => state.categories[id] || (id ? id.charAt(0).toUpperCase() + id.slice(1) : '');
  const hash = (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };

  function logoHtml(ch) {
    const ini = `<span class="ini">${esc(initials(ch.name))}</span>`;
    if (!ch.logo) return ini;
    return `<img src="${esc(ch.logo)}" loading="lazy" referrerpolicy="no-referrer" alt="" data-ini="${esc(initials(ch.name))}">`;
  }
  // Replace broken logos with initials
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (img.tagName === 'IMG' && img.dataset.ini !== undefined) {
      const span = document.createElement('span');
      span.className = 'ini';
      span.textContent = img.dataset.ini;
      img.replaceWith(span);
    }
  }, true);

  /* ---------------- M3U playlists ---------------- */

  function nameComma(line) {
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') inQ = !inQ;
      else if (line[i] === ',' && !inQ) return i;
    }
    return -1;
  }

  function parseM3U(text, pl) {
    const out = new Map();
    let cur = null, opts = {};
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      if (line.startsWith('#EXTINF')) {
        const c = nameComma(line);
        const attrs = {};
        (c >= 0 ? line.slice(0, c) : line).replace(/([\w-]+)="([^"]*)"/g, (m, k, v) => { attrs[k.toLowerCase()] = v; });
        cur = { name: (c >= 0 ? line.slice(c + 1) : '').trim() || attrs['tvg-name'] || 'Unnamed', attrs };
      } else if (line.startsWith('#EXTVLCOPT:')) {
        const body = line.slice(11);
        const i = body.indexOf('=');
        if (i > 0) {
          const k = body.slice(0, i).toLowerCase(), v = body.slice(i + 1);
          if (k === 'http-referrer' || k === 'http-referer') opts.referrer = v;
          if (k === 'http-user-agent') opts.user_agent = v;
        }
      } else if (!line.startsWith('#')) {
        if (cur && /^https?:\/\//i.test(line)) {
          const id = `pl:${pl.id}:${cur.name}`;
          const group = cur.attrs['group-title'] || '';
          if (!out.has(id)) {
            out.set(id, {
              id, name: cur.name, country: (cur.attrs['tvg-country'] || '').slice(0, 2).toUpperCase() || null,
              categories: group ? [group] : [], website: null, logo: cur.attrs['tvg-logo'] || null,
              geoBlocked: /geo|Ⓖ/i.test(cur.name), streams: [], source: pl.name
            });
          }
          out.get(id).streams.push({ url: line, quality: null, label: null, referrer: opts.referrer || null, user_agent: opts.user_agent || null });
        }
        cur = null; opts = {};
      }
    }
    return [...out.values()];
  }

  async function loadPlaylist(pl) {
    state.plChannels.set(pl.id, 'loading');
    try {
      const text = await api.fetchText(pl.url);
      if (!/#EXTM3U|#EXTINF/i.test(text)) throw new Error('The link did not return an M3U playlist.');
      const chans = parseM3U(text, pl);
      chans.forEach((c) => state.byId.set(c.id, c));
      state.plChannels.set(pl.id, chans);
    } catch (err) {
      state.plChannels.set(pl.id, new Error(String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')));
    }
    renderSidebar();
    if (state.view && (state.view.type === 'playlist' && state.view.id === pl.id || state.view.type === 'fav' || state.view.type === 'recent')) refreshList(true);
  }

  /* ---------------- Views ---------------- */

  function viewChannels() {
    const v = state.view || { type: 'all' };
    const all = state.catalog ? state.catalog.channels : [];
    switch (v.type) {
      case 'country': return all.filter((c) => c.country === v.code);
      case 'fav': return [...state.favorites].map((id) => state.byId.get(id)).filter(Boolean);
      case 'recent': return state.recents.map((id) => state.byId.get(id)).filter(Boolean);
      case 'playlist': { const p = state.plChannels.get(v.id); return Array.isArray(p) ? p : []; }
      default: return all;
    }
  }

  function viewTitle() {
    const v = state.view || { type: 'all' };
    if (v.type === 'country') { const c = state.countries.get(v.code); return c ? `${c.flag} ${c.name}` : v.code; }
    if (v.type === 'fav') return '★ Favourites';
    if (v.type === 'recent') return '🕘 Recently watched';
    if (v.type === 'playlist') { const p = state.playlists.find((x) => x.id === v.id); return p ? '📃 ' + p.name : 'Playlist'; }
    return '🌍 All channels';
  }

  function setView(v) {
    state.view = v;
    store.set('view', v);
    state.limit = PAGE;
    state.category = '';
    renderSidebar();
    refreshList(true);
    $('#channelList').scrollTop = 0;
  }

  function refreshList(rebuildCategories) {
    const base = viewChannels();
    if (rebuildCategories) {
      const cats = new Map();
      base.forEach((c) => c.categories.forEach((k) => cats.set(k, (cats.get(k) || 0) + 1)));
      const sel = $('#category');
      sel.innerHTML = '<option value="">All categories</option>' +
        [...cats.entries()].sort((a, b) => catName(a[0]).localeCompare(catName(b[0])))
          .map(([k, n]) => `<option value="${esc(k)}">${esc(catName(k))} (${n})</option>`).join('');
      sel.value = state.category;
    }
    const q = state.query.trim().toLowerCase();
    state.list = base.filter((c) =>
      (!state.hideGeo || !c.geoBlocked) &&
      (!state.category || c.categories.includes(state.category)) &&
      (!q || c.name.toLowerCase().includes(q) || c.categories.some((k) => catName(k).toLowerCase().includes(q))));
    renderList();
  }

  /* ---------------- Rendering ---------------- */

  function navItem({ key, icon, label, count, active, removable }) {
    return `<div class="nav-item${active ? ' active' : ''}" data-key="${esc(key)}">
      <span class="flag">${icon}</span><span class="label">${esc(label)}</span>
      ${count != null ? `<span class="count">${count}</span>` : ''}
      ${removable ? `<button class="remove" data-remove="${esc(removable)}" title="Remove playlist">✕</button>` : ''}
    </div>`;
  }

  function renderSidebar() {
    const v = state.view || {};
    $('#specialNav').innerHTML =
      navItem({ key: 'fav', icon: '★', label: 'Favourites', count: state.favorites.size, active: v.type === 'fav' }) +
      navItem({ key: 'recent', icon: '🕘', label: 'Recently watched', count: state.recents.length, active: v.type === 'recent' }) +
      navItem({ key: 'all', icon: '🌍', label: 'All channels', count: state.catalog ? state.catalog.channels.length : null, active: v.type === 'all' });

    $('#playlistNav').innerHTML = state.playlists.length
      ? state.playlists.map((p) => {
        const d = state.plChannels.get(p.id);
        const count = Array.isArray(d) ? d.length : d === 'loading' ? '…' : d instanceof Error ? '!' : null;
        return navItem({ key: 'pl:' + p.id, icon: '📃', label: p.name, count, active: v.type === 'playlist' && v.id === p.id, removable: p.id });
      }).join('')
      : '<div class="muted small" style="padding:2px 10px 6px">No playlists yet</div>';

    const f = $('#countryFilter').value.trim().toLowerCase();
    const list = state.catalog ? state.catalog.countries : [];
    $('#countryNav').innerHTML = list
      .filter((c) => !f || c.name.toLowerCase().includes(f) || c.code.toLowerCase() === f)
      .map((c) => navItem({ key: 'c:' + c.code, icon: c.flag, label: c.name, count: c.count, active: v.type === 'country' && v.code === c.code }))
      .join('');
  }

  function channelRow(ch) {
    const playing = state.current && state.current.id === ch.id;
    const q = ch.streams.map((s) => parseInt(s.quality, 10) || 0).reduce((a, b) => Math.max(a, b), 0);
    const sub = [ch.categories.map(catName).join(', '), ch.source].filter(Boolean).join(' · ');
    return `<div class="ch${playing ? ' playing' : ''}" data-id="${esc(ch.id)}">
      <div class="logo">${logoHtml(ch)}</div>
      <div class="info">
        <div class="name">${esc(ch.name)}${q >= 720 ? '<span class="badge hd">HD</span>' : ''}${ch.geoBlocked ? '<span class="badge geo" title="Only available in its home country">Geo</span>' : ''}</div>
        <div class="sub">${esc(sub) || '&nbsp;'}</div>
      </div>
      <button class="star${state.favorites.has(ch.id) ? ' on' : ''}" data-star="${esc(ch.id)}" title="Favourite">${state.favorites.has(ch.id) ? '★' : '☆'}</button>
    </div>`;
  }

  function renderList() {
    $('#viewTitle').textContent = viewTitle();
    $('#viewCount').textContent = `${state.list.length} channel${state.list.length === 1 ? '' : 's'}`;
    const el = $('#channelList');
    const v = state.view || {};
    if (!state.list.length) {
      let msg = 'No channels match your filters.';
      if (!state.catalog) msg = 'Loading…';
      else if (v.type === 'fav' && !state.favorites.size) msg = 'No favourites yet.<br>Click ☆ next to a channel to add it.';
      else if (v.type === 'recent' && !state.recents.length) msg = 'Nothing watched yet.';
      else if (v.type === 'playlist') {
        const d = state.plChannels.get(v.id);
        if (d === 'loading') msg = 'Loading playlist…';
        else if (d instanceof Error) msg = 'Could not load this playlist:<br>' + esc(d.message);
      }
      el.innerHTML = `<div class="empty">${msg}</div>`;
      return;
    }
    const shown = state.list.slice(0, state.limit);
    el.innerHTML = shown.map(channelRow).join('') +
      (state.list.length > shown.length ? `<button class="btn ghost more" id="showMore">Show more (${state.list.length - shown.length} left)</button>` : '');
  }

  function markPlaying() {
    document.querySelectorAll('.ch.playing').forEach((n) => n.classList.remove('playing'));
    if (!state.current) return;
    const row = document.querySelector(`.ch[data-id="${CSS.escape(state.current.id)}"]`);
    if (row) { row.classList.add('playing'); row.scrollIntoView({ block: 'nearest' }); }
  }

  /* ---------------- Favourites & recents ---------------- */

  function toggleFav(id) {
    if (state.favorites.has(id)) state.favorites.delete(id); else state.favorites.add(id);
    store.set('favorites', [...state.favorites]);
    renderSidebar();
    if (state.view && state.view.type === 'fav') refreshList(true); else {
      document.querySelectorAll(`[data-star="${CSS.escape(id)}"]`).forEach((b) => {
        const on = state.favorites.has(id); b.classList.toggle('on', on); b.textContent = on ? '★' : '☆';
      });
    }
    updateFavNow();
  }

  function addRecent(id) {
    state.recents = [id, ...state.recents.filter((x) => x !== id)].slice(0, 40);
    store.set('recents', state.recents);
  }

  function updateFavNow() {
    const b = $('#favNow');
    const on = state.current && state.favorites.has(state.current.id);
    b.textContent = on ? '★' : '☆';
    b.classList.toggle('on', !!on);
  }

  /* ---------------- Player ---------------- */

  const video = $('#video');
  video.volume = store.get('volume', 0.8);
  video.addEventListener('volumechange', () => store.set('volume', video.volume));

  function showStatus(html, kind) {
    const s = $('#status');
    s.innerHTML = html;
    s.className = 'status' + (kind === 'error' ? ' error' : '');
  }
  const hideStatus = () => $('#status').classList.add('hidden');

  function stopPlayback() {
    clearTimeout(state.timer);
    if (state.hls) { try { state.hls.destroy(); } catch { /* ignore */ } state.hls = null; }
    video.onplaying = null; video.onerror = null;
    video.removeAttribute('src');
    try { video.load(); } catch { /* ignore */ }
  }

  function updateNowPanel(ch, idx) {
    $('#placeholder').classList.add('hidden');
    $('#nowLogo').innerHTML = logoHtml(ch);
    $('#nowName').textContent = ch.name;
    const c = ch.country && state.countries.get(ch.country);
    $('#nowMeta').textContent = [c ? `${c.flag} ${c.name}` : null, ch.categories.map(catName).join(', '), ch.source].filter(Boolean).join(' · ');
    $('#streamSelect').innerHTML = ch.streams.map((s, i) =>
      `<option value="${i}">Source ${i + 1}${s.quality ? ' · ' + esc(s.quality) : ''}${s.label ? ' · ' + esc(s.label) : ''}</option>`).join('');
    $('#streamSelect').value = String(idx);
    $('#streamSelect').disabled = ch.streams.length < 2;
    $('#qualitySelect').innerHTML = '<option value="-1">Auto quality</option>';
    $('#qualitySelect').disabled = true;
    $('#websiteBtn').disabled = !ch.website;
    updateFavNow();
  }

  async function play(ch, idx = 0) {
    const token = ++state.token;
    stopPlayback();
    state.current = ch;
    if (idx === 0) { addRecent(ch.id); renderSidebar(); }
    updateNowPanel(ch, idx);
    markPlaying();

    const s = ch.streams[idx];
    if (!s) {
      showStatus(`<b>${esc(ch.name)}</b> is not responding right now.<br><span class="muted small">The stream may be offline, or only available inside its home country.</span>`, 'error');
      return;
    }
    showStatus(`Connecting to <b>${esc(ch.name)}</b>…${ch.streams.length > 1 ? `<br><span class="muted small">Source ${idx + 1} of ${ch.streams.length}</span>` : ''}`);

    const fail = (why) => {
      if (token !== state.token) return;
      console.warn('Stream failed:', s.url, why);
      play(ch, idx + 1);
    };

    await api.setStreamRule({ referrer: s.referrer, userAgent: s.user_agent });
    if (token !== state.token) return;

    state.timer = setTimeout(() => fail('timeout'), 20000);
    video.onplaying = () => { if (token === state.token) { clearTimeout(state.timer); hideStatus(); } };

    if (/\.mpd(\?|$)/i.test(s.url)) { fail('DASH not supported'); return; }
    const direct = /\.(mp4|webm|ogv|mp3|aac)(\?|$)/i.test(s.url);

    if (!direct && window.Hls && window.Hls.isSupported()) {
      const hls = new window.Hls({ enableWorker: true, manifestLoadingMaxRetry: 1, levelLoadingMaxRetry: 2, fragLoadingMaxRetry: 3, maxBufferLength: 30 });
      state.hls = hls;
      let recovered = false;
      hls.on(window.Hls.Events.ERROR, (_e, data) => {
        if (!data.fatal || token !== state.token) return;
        if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR && !recovered) { recovered = true; hls.recoverMediaError(); return; }
        fail(data.details);
      });
      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        if (token !== state.token) return;
        video.play().catch(() => { /* autoplay may need a click */ });
        const levels = hls.levels || [];
        if (levels.length > 1) {
          $('#qualitySelect').innerHTML = '<option value="-1">Auto quality</option>' +
            levels.map((l, i) => ({ l, i })).sort((a, b) => (b.l.height || 0) - (a.l.height || 0))
              .map(({ l, i }) => `<option value="${i}">${l.height ? l.height + 'p' : Math.round((l.bitrate || 0) / 1000) + ' kbps'}</option>`).join('');
          $('#qualitySelect').disabled = false;
        }
      });
      hls.loadSource(s.url);
      hls.attachMedia(video);
    } else {
      video.onerror = () => fail('media error');
      video.src = s.url;
      video.play().catch(() => { /* ignore */ });
    }
  }

  function zap(delta) {
    if (!state.list.length) return;
    let i = state.current ? state.list.findIndex((c) => c.id === state.current.id) : -1;
    i = (i + delta + state.list.length) % state.list.length;
    if (i >= state.limit) { state.limit = i + PAGE; renderList(); }
    play(state.list[i]);
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else $('#playerWrap').requestFullscreen().catch(() => { /* ignore */ });
  }

  /* ---------------- Events ---------------- */

  $('#sidebar').addEventListener('click', (e) => {
    const rm = e.target.closest('[data-remove]');
    if (rm) {
      e.stopPropagation();
      const p = state.playlists.find((x) => x.id === rm.dataset.remove);
      if (p && confirm(`Remove the playlist "${p.name}"?`)) {
        state.playlists = state.playlists.filter((x) => x.id !== p.id);
        store.set('playlists', state.playlists);
        state.plChannels.delete(p.id);
        if (state.view && state.view.type === 'playlist' && state.view.id === p.id) setView({ type: 'fav' }); else renderSidebar();
      }
      return;
    }
    const item = e.target.closest('.nav-item');
    if (!item) return;
    const k = item.dataset.key;
    if (k === 'fav' || k === 'recent' || k === 'all') setView({ type: k });
    else if (k.startsWith('c:')) setView({ type: 'country', code: k.slice(2) });
    else if (k.startsWith('pl:')) {
      const id = k.slice(3);
      const d = state.plChannels.get(id);
      setView({ type: 'playlist', id });
      if (d instanceof Error || d === undefined) { const p = state.playlists.find((x) => x.id === id); if (p) loadPlaylist(p); }
    }
  });

  $('#channelList').addEventListener('click', (e) => {
    const star = e.target.closest('[data-star]');
    if (star) { e.stopPropagation(); toggleFav(star.dataset.star); return; }
    if (e.target.id === 'showMore') { state.limit += PAGE; renderList(); markPlaying(); return; }
    const row = e.target.closest('.ch');
    if (row) { const ch = state.list.find((c) => c.id === row.dataset.id); if (ch) play(ch); }
  });

  let searchTimer = null;
  $('#search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { state.query = e.target.value; state.limit = PAGE; refreshList(); markPlaying(); }, 150);
  });
  $('#category').addEventListener('change', (e) => { state.category = e.target.value; state.limit = PAGE; refreshList(); markPlaying(); });
  $('#hideGeo').checked = state.hideGeo;
  $('#hideGeo').addEventListener('change', (e) => { state.hideGeo = e.target.checked; store.set('hideGeo', state.hideGeo); refreshList(true); markPlaying(); });
  $('#countryFilter').addEventListener('input', renderSidebar);

  $('#streamSelect').addEventListener('change', (e) => { if (state.current) play(state.current, parseInt(e.target.value, 10)); });
  $('#qualitySelect').addEventListener('change', (e) => { if (state.hls) state.hls.currentLevel = parseInt(e.target.value, 10); });
  $('#favNow').addEventListener('click', () => { if (state.current) toggleFav(state.current.id); });
  $('#websiteBtn').addEventListener('click', () => { if (state.current && state.current.website) api.openExternal(state.current.website); });
  $('#copyBtn').addEventListener('click', async () => {
    if (!state.current) return;
    const s = state.current.streams[parseInt($('#streamSelect').value, 10) || 0];
    if (s) { await navigator.clipboard.writeText(s.url); $('#copyBtn').textContent = '✓'; setTimeout(() => { $('#copyBtn').textContent = '⧉'; }, 1200); }
  });
  $('#pipBtn').addEventListener('click', () => {
    if (document.pictureInPictureElement) document.exitPictureInPicture();
    else if (video.readyState > 0) video.requestPictureInPicture().catch(() => { /* ignore */ });
  });
  $('#fsBtn').addEventListener('click', toggleFullscreen);
  video.addEventListener('dblclick', (e) => { e.preventDefault(); toggleFullscreen(); });
  $('#theater').addEventListener('click', () => $('#app').classList.toggle('theater'));
  $('#refresh').addEventListener('click', () => loadCatalog(true));

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key.toLowerCase() === 'f') { e.preventDefault(); $('#search').focus(); return; }
    const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName) || $('#plDialog').open;
    if (typing) { if (e.key === 'Escape') document.activeElement.blur(); return; }
    if (e.key === 'ArrowDown' || e.key === 'PageDown') { e.preventDefault(); zap(1); }
    else if (e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); zap(-1); }
    else if (e.key.toLowerCase() === 'f') toggleFullscreen();
    else if (e.key.toLowerCase() === 'm') video.muted = !video.muted;
    else if (e.key.toLowerCase() === 't') $('#app').classList.toggle('theater');
    else if (e.key === ' ') { e.preventDefault(); if (video.paused) video.play().catch(() => {}); else video.pause(); }
  });

  /* ---------------- Playlist dialog ---------------- */

  const dlg = $('#plDialog');
  $('#addPlaylist').addEventListener('click', () => { $('#plForm').reset(); $('#plError').textContent = ''; dlg.showModal(); });
  $('#plCancel').addEventListener('click', () => dlg.close());
  dlg.querySelectorAll('.quick [data-url]').forEach((b) => b.addEventListener('click', () => {
    $('#plName').value = b.dataset.name; $('#plUrl').value = b.dataset.url;
  }));
  $('#plForm').addEventListener('submit', (e) => {
    e.preventDefault();
    let url = $('#plUrl').value.trim();
    const name = $('#plName').value.trim();
    // Convert a GitHub "blob" page link into the raw file link
    const gh = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/(.+)$/i.exec(url);
    if (gh) url = `https://raw.githubusercontent.com/${gh[1]}/${gh[2]}/${gh[3]}`;
    if (!/^https?:\/\//i.test(url)) { $('#plError').textContent = 'Please enter a link starting with http:// or https://'; return; }
    if (state.playlists.some((p) => p.url === url)) { $('#plError').textContent = 'That playlist is already added.'; return; }
    const pl = { id: hash(url), name: name || 'Playlist', url };
    state.playlists.push(pl);
    store.set('playlists', state.playlists);
    dlg.close();
    setView({ type: 'playlist', id: pl.id });
    loadPlaylist(pl);
  });

  /* ---------------- Startup ---------------- */

  async function loadCatalog(force) {
    $('#footerInfo').textContent = force ? 'Refreshing channel database…' : 'Loading channel database…';
    $('#refresh').disabled = true;
    try {
      const cat = await api.loadCatalog(!!force);
      state.catalog = cat;
      state.categories = cat.categories;
      state.countries = new Map(cat.countries.map((c) => [c.code, c]));
      cat.channels.forEach((c) => state.byId.set(c.id, c));
      if (!state.view) {
        const info = await api.info();
        state.view = state.countries.has(info.country) ? { type: 'country', code: info.country } : { type: 'all' };
      }
      const when = cat.updated ? new Date(cat.updated).toLocaleString() : 'unknown';
      $('#footerInfo').textContent = `${cat.channels.length.toLocaleString()} channels in ${cat.countries.length} countries · updated ${when}` + (cat.warning ? ' · ⚠ ' + cat.warning : '');
      setView(state.view);
      markPlaying();
    } catch (err) {
      const msg = String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      $('#footerInfo').textContent = '⚠ ' + msg;
      $('#viewTitle').textContent = 'Could not load channels';
      $('#channelList').innerHTML = `<div class="empty">${esc(msg)}<br><br><button class="btn" id="retry">Try again</button></div>`;
      $('#retry').addEventListener('click', () => loadCatalog(true));
    } finally {
      $('#refresh').disabled = false;
    }
  }

  renderSidebar();
  loadCatalog(false);
  state.playlists.forEach(loadPlaylist);
})();
