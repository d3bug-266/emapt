/* Web shell: builds window.api (same surface as the desktop preload) on top of the shared core,
   then loads the UI. Data lives in localStorage and, when Firebase is configured and you are signed in,
   is mirrored to Firestore. Reminder state (schedule, snooze, focus) stays on each device. */
(() => {
  'use strict';
  const { Core, StoreCore, SchedulerCore, AppService } = window;
  const LS = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
  };
  const $ = (id) => document.getElementById(id);
  const VERSION = window.EMAPT_VERSION || 'web';

  const deviceId = (() => {
    let id = LS.get('emapt:device');
    if (!id) { id = Math.random().toString(36).slice(2) + Date.now().toString(36); LS.set('emapt:device', id); }
    return id;
  })();

  const listeners = { state: [], nav: [] };
  const emitState = () => { if (service) listeners.state.forEach((f) => f(service.snapshot())); };
  let service = null; let data = null; let scheduler = null;

  // --------------------------------------------------------------- state ---
  const web = {
    scope: 'local',
    account: null,
    sync: 'local', // local | syncing | synced | offline
    cloudConfigured: false,
    deferredInstall: null,
  };
  const remindersHere = () => LS.get('emapt:remindersHere') !== '0';
  const notifPermission = () => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
  const meta = () => ({
    version: VERSION, dataDir: '', packaged: false, platform: 'web',
    account: web.account ? (web.account.email || web.account.name) : null, accountName: web.account ? web.account.name : '', accountPhoto: web.account ? web.account.photo : '', lastSyncAt: web.lastSyncAt || null, syncError: web.syncError || '', sync: web.sync, cloudConfigured: web.cloudConfigured,
    remindersHere: remindersHere(), notifPermission: notifPermission(), canInstall: !!web.deferredInstall,
  });
  const setSync = (s) => { if (web.sync !== s) { web.sync = s; emitState(); } };

  // ------------------------------------------------------------- storage ---
  const key = (n) => `emapt:${n}:${web.scope}`;
  function readJson(k) {
    const raw = LS.get(k);
    if (raw == null) return { found: false };
    try { return { found: true, value: JSON.parse(raw) }; } catch { return { found: true, corrupt: raw }; }
  }
  let applyingRemote = false;
  let io;
  const syncMeta = {
    read() { try { return JSON.parse(LS.get(key('sync')) || '{}'); } catch { return {}; } },
    write(m) { LS.set(key('sync'), JSON.stringify(m)); },
  };

  function makeIO(bundledCourse, bundledTracks) {
    return {
      readCourseOverride: () => { const r = readJson('emapt:course'); return r.found && !r.corrupt ? r.value : null; },
      writeCourseOverride: (raw) => { LS.set('emapt:course', JSON.stringify(raw)); },
      clearCourseOverride: () => LS.del('emapt:course'),
      readBundledCourse: () => bundledCourse,
      readBundledTracks: () => bundledTracks,
      readProgress() {
        const k = key('progress');
        const r = readJson(k);
        if (!r.found) return { data: null, recovered: false };
        if (!r.corrupt) return { data: r.value, recovered: false };
        LS.set(`${k}:corrupt:${Date.now()}`, r.corrupt);
        const b = readJson(`${k}:bak`);
        if (b.found && !b.corrupt) return { data: b.value, recovered: true };
        return { data: null, recovered: false };
      },
      writeProgress(p) {
        const k = key('progress');
        const prev = LS.get(k);
        if (prev) LS.set(`${k}:bak`, prev);
        if (!LS.set(k, JSON.stringify(p))) {
          emitToast('Could not save: browser storage is full or blocked.');
          return;
        }
        if (!applyingRemote) markDirty();
      },
    };
  }
  function emitToast(msg) { window.dispatchEvent(new CustomEvent('emapt-toast', { detail: msg })); }

  // ---------------------------------------------------------------- sync ---
  let pushTimer = null; let pushing = false; let unsub = null;
  const subset = () => {
    const p = data.progress;
    return {
      completed: p.completed, notes: p.notes, tracks: p.tracks, trackItems: p.trackItems, labs: p.labs, settings: p.settings,
      state: { onboarded: p.state.onboarded, milestonesSeen: p.state.milestonesSeen, seededTracks: p.state.seededTracks },
    };
  };
  function markDirty() {
    if (!web.account || !window.EmaptBackend.configured) return;
    const m = syncMeta.read(); m.dirty = true; syncMeta.write(m);
    clearTimeout(pushTimer);
    pushTimer = setTimeout(push, 700);
    setSync(navigator.onLine ? 'syncing' : 'offline');
  }
  async function push(attempt = 0) {
    if (!web.account || pushing) return;
    const m = syncMeta.read();
    if (!m.dirty) { setSync(navigator.onLine ? 'synced' : 'offline'); return; }
    pushing = true;
    try {
      const snapshotJson = JSON.stringify(subset());
      const res = await window.EmaptBackend.push(web.account.uid, { payload: snapshotJson, rev: (m.rev || 0) + 1, updatedAt: Date.now(), updatedBy: deviceId }, m.rev || 0);
      const now = syncMeta.read();
      if (res.conflict) {
        // Another device saved first: merge its data into ours, then try again. Nothing is lost.
        mergeRemoteDoc(res.conflict);
        pushing = false;
        if (attempt < 4) return push(attempt + 1);
        throw new Error('Too many conflicting updates');
      }
      now.rev = Math.max(now.rev || 0, res.rev || 0);
      now.synced = true;
      now.lastSyncAt = Date.now();
      if (JSON.stringify(subset()) === snapshotJson) now.dirty = false; else { now.dirty = true; clearTimeout(pushTimer); pushTimer = setTimeout(push, 300); }
      syncMeta.write(now);
      web.lastSyncAt = now.lastSyncAt;
      setSync(now.dirty ? 'syncing' : 'synced');
    } catch (e) {
      console.warn('[sync] push failed', e);
      web.syncError = e.message || String(e);
      setSync('offline');
      clearTimeout(pushTimer); pushTimer = setTimeout(push, 15000);
    } finally { pushing = false; }
  }
  function parseDoc(doc) { try { return JSON.parse(doc.payload); } catch { return null; } }
  function commit(fn) {
    applyingRemote = true;
    let changed = false;
    try { changed = fn(); data.flush(); } finally { applyingRemote = false; }
    if (changed) { scheduler && scheduler.tick(); emitState(); }
    return changed;
  }
  /** Replace local synced data with the remote copy (the remote is newer and we have no unsent changes). */
  function applyRemoteDoc(doc) {
    const raw = parseDoc(doc); if (!raw) return false;
    const changed = commit(() => data.applyRemote(raw));
    const m = syncMeta.read(); m.rev = Math.max(m.rev || 0, doc.rev || 0); m.dirty = false; m.synced = true; m.lastSyncAt = Date.now(); syncMeta.write(m);
    web.lastSyncAt = m.lastSyncAt;
    return changed;
  }
  /** Merge the remote copy into ours (we have unsent changes); marks us dirty so the merged result is pushed. */
  function mergeRemoteDoc(doc) {
    const raw = parseDoc(doc); if (!raw) return false;
    const changed = commit(() => data.mergeRemote(raw));
    const m = syncMeta.read(); m.rev = Math.max(m.rev || 0, doc.rev || 0); m.dirty = true; syncMeta.write(m);
    return changed;
  }
  async function startSync() {
    const B = window.EmaptBackend;
    setSync(navigator.onLine ? 'syncing' : 'offline');
    let first = true;
    unsub = B.subscribe(web.account.uid, ({ data: doc, fromCache }) => {
      const m = syncMeta.read();
      if (first) {
        first = false;
        if (!doc) {
          if (fromCache && !navigator.onLine) { setSync('offline'); return; }
          m.dirty = true; syncMeta.write(m); push(); return; // first device ever: upload what we have
        }
        if (!m.synced && web.fresh) { applyRemoteDoc(doc); setSync('synced'); return; } // new device: download
        if (!m.synced || m.dirty) { mergeRemoteDoc(doc); push(); return; } // had local data: merge, never overwrite
      }
      if (!doc) return;
      if ((doc.rev || 0) > (m.rev || 0)) {
        if (doc.updatedBy === deviceId) { m.rev = doc.rev; syncMeta.write(m); }
        else if (m.dirty) { mergeRemoteDoc(doc); push(); }
        else applyRemoteDoc(doc);
      }
      setSync(fromCache && !navigator.onLine ? 'offline' : (syncMeta.read().dirty ? 'syncing' : 'synced'));
    }, (err) => { console.warn('[sync]', err); web.syncError = err.message; setSync('offline'); });
  }
  async function syncNow() {
    if (!web.account) return;
    setSync('syncing');
    try {
      const doc = await window.EmaptBackend.fetch(web.account.uid);
      const m = syncMeta.read();
      if (doc && (doc.rev || 0) > (m.rev || 0) && doc.updatedBy !== deviceId) { if (m.dirty) mergeRemoteDoc(doc); else applyRemoteDoc(doc); }
      if (syncMeta.read().dirty) await push(); else { web.lastSyncAt = Date.now(); setSync('synced'); }
      web.syncError = '';
    } catch (e) { web.syncError = e.message; setSync('offline'); }
    emitState();
  }

  // --------------------------------------------------------------- sound ---
  const sounds = {};
  let audioBlocked = false;
  function playSound(name, volumePct) {
    const v = volumePct === undefined ? data.progress.settings.volume : volumePct;
    try {
      const a = sounds[name] || (sounds[name] = new Audio(`assets/sounds/${name}.wav`));
      a.currentTime = 0;
      a.volume = Math.max(0, Math.min(1, v / 100));
      return a.play().then(() => { audioBlocked = false; }).catch(() => { audioBlocked = true; });
    } catch { audioBlocked = true; return Promise.resolve(); }
  }
  // Browsers only allow sound after a click or key press on the page. Unlock on the first one.
  const unlock = () => {
    ['chime'].forEach((n) => {
      const a = sounds[n] || (sounds[n] = new Audio(`assets/sounds/${n}.wav`));
      a.volume = 0; a.play().then(() => { a.pause(); a.currentTime = 0; audioBlocked = false; }).catch(() => {});
    });
  };
  ['pointerdown', 'keydown', 'touchstart'].forEach((e) => window.addEventListener(e, unlock, { once: true, passive: true }));

  // -------------------------------------------------------------- reminders ---
  let currentCard = null; let cardTimer = null;
  const soundFor = (kind) => (kind === 'focus' ? 'arpeggio' : data.progress.settings.soundName);
  function cardButtons(p) {
    const open = !!p.lectureId && !data.progress.completed[p.lectureId];
    switch (p.kind) {
      case 'focus': return open ? ['done', 'open'] : ['open'];
      case 'nudge': return open ? ['start', 'snooze'] : ['open', 'snooze'];
      case 'newday': case 'recap': return open ? ['start', 'open'] : ['open'];
      default: return [];
    }
  }
  const LABEL = { start: 'Start session', snooze: 'Snooze 1h', done: 'Mark as done', open: 'Open' };
  const EYEBROW = { newday: 'New day', nudge: 'Reminder', recap: 'Daily recap', focus: 'Focus session', test: 'Test' };

  function hideCard() { clearTimeout(cardTimer); const c = $('remCard'); if (c) c.hidden = true; currentCard = null; }
  function showCard(p) {
    let c = $('remCard');
    if (!c) {
      c = document.createElement('div');
      c.id = 'remCard'; c.className = 'rem-card'; c.setAttribute('role', 'alertdialog'); c.setAttribute('aria-live', 'assertive');
      document.body.appendChild(c);
    }
    currentCard = { kind: p.kind, lectureId: p.lectureId || null };
    c.textContent = '';
    const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
    const x = mk('button', 'rem-x', '×'); x.setAttribute('aria-label', 'Dismiss'); x.onclick = () => hideCard();
    c.append(x, mk('div', 'rem-eyebrow', EYEBROW[p.kind] || 'eMAPT Tracker'), mk('div', 'rem-title', p.title), mk('div', 'rem-body', p.body));
    const actions = mk('div', 'rem-actions');
    cardButtons(p).forEach((name, i) => {
      const b = mk('button', 'btn' + (i === 0 ? ' primary' : ''), LABEL[name]);
      b.onclick = () => cardAction(name);
      actions.appendChild(b);
    });
    if (audioBlocked) actions.appendChild(mk('span', 'rem-hint', 'Sound blocked: click anywhere on the page once to enable.'));
    c.appendChild(actions);
    c.hidden = false;
    clearTimeout(cardTimer);
    cardTimer = setTimeout(hideCard, 60000);
  }
  function cardAction(name, override) {
    const c = override || currentCard;
    hideCard();
    if (!c) return;
    switch (name) {
      case 'start': scheduler.startFocus(c.lectureId || undefined); emitState(); break;
      case 'snooze': scheduler.snooze(); break;
      case 'done': if (c.lectureId) { service.setCompleted(c.lectureId, true); emitState(); } break;
      case 'open': listeners.nav.forEach((f) => f(c.kind === 'focus' ? 'course' : 'dashboard')); window.focus(); break;
      default:
    }
  }
  async function systemNotify(p) {
    if (notifPermission() !== 'granted' || !document.hidden) return;
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const actions = cardButtons(p).filter((a) => a !== 'open').slice(0, 2).map((a) => ({ action: a, title: LABEL[a] }));
      const opts = { body: p.body, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: 'emapt-' + p.kind, renotify: true, requireInteraction: p.kind === 'focus', data: { lectureId: p.lectureId || null }, actions };
      if (reg && reg.showNotification) await reg.showNotification(p.title, opts);
      else { const n = new Notification(p.title, { body: p.body, icon: 'icons/icon-192.png' }); n.onclick = () => window.focus(); }
    } catch (e) { console.warn('[notify]', e); }
  }
  function notify(p) {
    if (!remindersHere()) return;
    const s = data.progress.settings;
    if (s.soundEnabled) playSound(soundFor(p.kind));
    showCard(p);
    systemNotify(p);
  }

  // ------------------------------------------------------------ file i/o ---
  function pickFile() {
    return new Promise((resolve) => {
      const i = document.createElement('input');
      i.type = 'file'; i.accept = 'application/json,.json'; i.style.display = 'none';
      i.onchange = () => resolve(i.files && i.files[0] ? i.files[0] : null);
      i.oncancel = () => resolve(null);
      document.body.appendChild(i); i.click(); setTimeout(() => i.remove(), 60000);
    });
  }
  async function readPicked() {
    const f = await pickFile();
    if (!f) return null;
    if (f.size > 5 * 1024 * 1024) throw new Error('That file is too large.');
    try { return JSON.parse(await f.text()); } catch { throw new Error('That file is not valid JSON.'); }
  }
  function download(name, obj) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  // ------------------------------------------------------------ api object ---
  function buildApi() {
    const S = service;
    window.api = {
      getState: async () => S.getState(),
      setCompleted: async (id, d) => S.setCompleted(id, d),
      setNote: async (id, t) => S.setNote(id, t),
      updateSettings: async (p) => S.updateSettings(p),
      upsertLab: async (l) => S.upsertLab(l),
      deleteLab: async (id) => S.deleteLab(id),
      markOnboarded: async () => S.markOnboarded(),
      markMilestone: async (m) => S.markMilestone(m),
      sendTestNotification: async () => S.sendTestNotification(),
      previewSound: async (n, v) => playSound(n, v),
      startFocus: async (id) => S.startFocus(id),
      stopFocus: async () => S.stopFocus(),
      pauseReminders: async (m) => S.pauseReminders(m),
      setTrackItem: async (t, i, p) => S.setTrackItem(t, i, p),
      addTrackItem: async (t, i) => S.addTrackItem(t, i),
      deleteTrackItem: async (t, i) => S.deleteTrackItem(t, i),
      openExternal: async (url) => {
        const u = new URL(String(url));
        const ok = new Set(['app.hextree.io', 'www.mobilehackinglab.com', 'academy.mobilehackinglab.com']);
        if (u.protocol !== 'https:' || !ok.has(u.hostname)) throw new Error('That link is not allowed.');
        window.open(u.toString(), '_blank', 'noopener,noreferrer');
      },
      openDataFolder: async () => {},
      exportProgress: async () => { data.flush(); download(`emapt-progress-${Core.dateKey(new Date())}.json`, S.exportProgress()); return { path: 'Downloads' }; },
      importProgress: async () => { const raw = await readPicked(); if (!raw) return { canceled: true }; return { snapshot: S.importProgress(raw) }; },
      importCourse: async () => { const raw = await readPicked(); if (!raw) return { canceled: true }; return S.importCourse(raw); },
      resetCourse: async () => S.resetCourse(),
      onStateChanged: (cb) => listeners.state.push(cb),
      onNavigate: (cb) => listeners.nav.push(cb),
      web: {
        signOut: async () => { flushAll(); try { if (unsub) unsub(); await window.EmaptBackend.signOut(); } finally { location.reload(); } },
        syncNow: async () => { await syncNow(); return S.snapshot(); },
        signIn: async () => { LS.del('emapt:mode'); location.reload(); },
        setRemindersHere: async (on) => { LS.set('emapt:remindersHere', on ? '1' : '0'); return S.snapshot(); },
        enableNotifications: async () => {
          if (typeof Notification !== 'undefined') { try { await Notification.requestPermission(); } catch { /* ignore */ } }
          return S.snapshot();
        },
        install: async () => {
          const d = web.deferredInstall; if (!d) return;
          d.prompt(); try { await d.userChoice; } catch { /* ignore */ }
          web.deferredInstall = null; emitState();
        },
      },
    };
  }
  function flushAll() { try { data && data.flush(); } catch { /* ignore */ } }

  // ------------------------------------------------------------- auth UI ---
  function authOverlay(B) {
    return new Promise((resolve) => {
      const el = document.createElement('div');
      el.className = 'auth-wrap';
      el.innerHTML = `
        <div class="auth-hero" aria-hidden="true">
          <div class="hero-ring"><svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="50" class="r0"/><circle cx="60" cy="60" r="50" class="r1"/></svg><span>73%</span></div>
          <ul>
            <li>One progress, every device</li>
            <li>Windows, Linux, phone: tick it once, see it everywhere</li>
            <li>Reminders, streaks, focus timer and exam countdown</li>
          </ul>
        </div>
        <div class="auth-card" role="dialog" aria-labelledby="authTitle">
          <div class="auth-brand"><span class="brand-mark" aria-hidden="true"></span><span class="brand-name">eMAPT Tracker</span></div>
          <h1 id="authTitle">Welcome back</h1>
          <p class="muted">Sign in with your Google account to load your progress on this device.</p>
          <button class="gbtn" id="authGoogle" type="button">
            <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.6 5.9c4.4-4.1 7-10.1 7-17.6z"/><path fill="#FBBC05" d="M10.5 28.7a14.5 14.5 0 0 1 0-9.4l-7.9-6.1a24 24 0 0 0 0 21.6l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.6-5.9c-2.1 1.4-4.9 2.3-8.3 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z"/></svg>
            <span>Continue with Google</span>
          </button>
          <div class="auth-err" id="authErr" role="alert" hidden></div>
          <p class="auth-note">Your data is stored in your own Firebase project and only your account can read it.</p>
          <button type="button" class="linkbtn" id="authLocal">Use on this browser only, without syncing</button>
        </div>`;
      document.body.appendChild(el);
      const err = (m) => { const e = el.querySelector('#authErr'); e.textContent = m || ''; e.hidden = !m; };
      el.querySelector('#authGoogle').onclick = async (ev) => {
        const btn = ev.currentTarget; btn.disabled = true; err('');
        try { await B.google(); } catch (e) { err(e.message); }
        btn.disabled = false;
      };
      el.querySelector('#authLocal').onclick = () => { LS.set('emapt:mode', 'local'); el.remove(); resolve({ user: null }); };
      window.__authDone = (user) => { el.remove(); resolve({ user }); };
    });
  }

  // ---------------------------------------------------------------- boot ---
  async function loadJson(url) {
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`Could not load ${url}`);
    return r.json();
  }
  function fatal(msg) {
    document.body.insertAdjacentHTML('beforeend', `<div class="auth-wrap"><div class="auth-card"><h1>Could not start</h1><p class="muted">${String(msg).replace(/[<>&]/g, '')}</p><button class="btn primary" onclick="location.reload()">Reload</button></div></div>`);
  }

  async function boot() {
    const B = window.EmaptBackend;
    web.cloudConfigured = !!(B && B.init(window.EMAPT_FIREBASE_CONFIG));
    let user = null;
    if (web.cloudConfigured) {
      // Wait for Firebase to restore a previous session before deciding what to show.
      user = await new Promise((res) => { let done = false; B.onAuth((u) => { if (!done) { done = true; res(u); } else if (window.__authDone && u) window.__authDone(u); else if (!u && service) location.reload(); }); });
      if (!user && LS.get('emapt:mode') !== 'local') {
        const r = await authOverlay(B);
        user = r.user || null;
      }
    }
    if (user) {
      web.account = { uid: user.uid, email: user.email, name: user.name, photo: user.photo };
      web.scope = user.uid;
      web.lastSyncAt = syncMeta.read().lastSyncAt || null;
      // Carry over progress saved in this browser before you signed in.
      const local = LS.get('emapt:progress:local');
      if (local && !LS.get(`emapt:progress:${user.uid}`)) {
        LS.set(`emapt:progress:${user.uid}`, local);
      }
    }
    const [course, tracks] = await Promise.all([loadJson('data/emapt_course_data.json'), loadJson('data/tracks.json')]);
    io = makeIO(course, tracks);
    web.fresh = LS.get(key('progress')) == null;
    data = new StoreCore.DataStoreCore(io);
    data.load();
    scheduler = new SchedulerCore.Scheduler({ data, notify });
    scheduler.onChange = () => emitState();
    service = AppService.createService({ data, scheduler, meta, afterMutation: () => {} });
    buildApi();
    scheduler.start();
    setInterval(() => scheduler.tickFocus(), 5000);
    const wake = () => { if (!document.hidden) scheduler.tick(); };
    document.addEventListener('visibilitychange', () => { if (document.hidden) flushAll(); else wake(); });
    window.addEventListener('focus', wake);
    window.addEventListener('pagehide', flushAll);
    window.addEventListener('online', () => { if (web.account) { push(); setSync('syncing'); } wake(); });
    window.addEventListener('offline', () => web.account && setSync('offline'));
    window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); web.deferredInstall = e; emitState(); });
    window.addEventListener('appinstalled', () => { web.deferredInstall = null; emitState(); });
    window.addEventListener('emapt-toast', (e) => { const t = document.getElementById('toasts'); if (t) { const d = document.createElement('div'); d.className = 'toast'; d.textContent = e.detail; t.appendChild(d); setTimeout(() => d.remove(), 6000); } });

    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      navigator.serviceWorker.register('sw.js').catch((e) => console.warn('[sw]', e));
      navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.type === 'notif-action') cardAction(e.data.action, { kind: 'nudge', lectureId: e.data.lectureId }); });
    }
    const qa = new URLSearchParams(location.search).get('action');
    if (qa) { history.replaceState(null, '', location.pathname); setTimeout(() => cardAction(qa, { kind: 'nudge', lectureId: (service.snapshot().ui.focus || {}).lectureId || undefined }), 800); }

    // Load the UI last so window.api exists when it starts.
    await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'app.js'; s.onload = res; s.onerror = () => rej(new Error('Could not load app.js')); document.body.appendChild(s); });
    document.getElementById('boot')?.remove();
    if (web.account) startSync();
  }

  window.__emaptTest = { get data() { return data; }, get scheduler() { return scheduler; }, get service() { return service; }, notify, web };
  boot().catch((e) => { console.error(e); fatal(e.message || e); });
})();
