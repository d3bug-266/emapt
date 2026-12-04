// Storage-agnostic data layer shared by the desktop app and the web app.
// Course data is replaceable; user progress is kept separate and is never overwritten by a course import.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core'));
  else root.StoreCore = factory(root.Core);
})(typeof self !== 'undefined' ? self : this, function (Core) {
  'use strict';

const DEFAULT_SETTINGS = {
  goalType: 'lectures', // 'lectures' | 'minutes'
  goalValue: 2,
  remindersEnabled: true,
  newDayEnabled: true,
  nudgesEnabled: true,
  nudgesPerDay: 3,
  minGapMinutes: 90,
  activeStart: '10:00',
  activeEnd: '23:00',
  launchAtStartup: true,
  theme: 'system', // 'light' | 'dark' | 'system'
  soundEnabled: true,
  soundName: 'chime', // 'chime' | 'bell' | 'pulse'
  volume: 70, // 0-100
  completionSound: true,
  notifyStyle: 'card', // 'card' | 'native' | 'both'
  recapEnabled: true,
  recapTime: '21:30',
  examDate: '', // YYYY-MM-DD or ''
};
const SOUND_NAMES = ['chime', 'bell', 'pulse'];
const NOTIFY_STYLES = ['card', 'native', 'both'];

function defaultProgress() {
  return {
    version: 1,
    completed: {}, // { [lectureNum]: { at: ISO } }
    notes: {}, // { [lectureNum]: string }
    labs: [], // extensible entries, see normalizeLab
    tracks: {}, // { [trackId]: { [itemId]: { status, at?, pct?, note? } } }
    trackItems: {}, // { [trackId]: [custom items you added] }
    settings: { ...DEFAULT_SETTINGS },
    state: {
      lastNewDayNotifiedDate: null,
      schedule: null, // { date, items: [{ at, fired }], lastMessageIndex }
      pausedUntil: 0,
      snoozeUntil: 0,
      lastRecapDate: null,
      focus: null, // { lectureId, startedAt, endsAt }
      seededTracks: [], // track ids whose starting state was applied once
      milestonesSeen: [],
      onboarded: false,
    },
  };
}

const LAB_TYPES = ['Lab', 'Practice', 'Note'];
const LAB_STATUS = ['Todo', 'In progress', 'Solved'];

function normalizeLab(l) {
  return {
    id: String(l.id || `lab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`),
    title: String(l.title || '').slice(0, 200),
    sectionId: l.sectionId ? String(l.sectionId) : '',
    type: LAB_TYPES.includes(l.type) ? l.type : 'Lab',
    date: /^\d{4}-\d{2}-\d{2}$/.test(l.date || '') ? l.date : Core.dateKey(new Date()),
    status: LAB_STATUS.includes(l.status) ? l.status : 'Todo',
    notes: String(l.notes || '').slice(0, 20000),
    extra: l.extra && typeof l.extra === 'object' ? l.extra : {}, // room for future fields
  };
}

const ISO_OK = (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v));

function sanitizeTrackEntry(e) {
  if (!e || typeof e !== 'object') return null;
  const status = Core.TRACK_STATUS.includes(e.status) ? e.status : 'todo';
  const out = { status };
  if (status === 'done' && ISO_OK(e.at)) out.at = e.at;
  if (status !== 'todo' && Number.isFinite(Number(e.pct))) out.pct = Math.max(0, Math.min(100, Math.round(Number(e.pct))));
  if (typeof e.note === 'string' && e.note) out.note = e.note.slice(0, 2000);
  if (status === 'todo' && !out.note) return null; // nothing worth storing
  return out;
}

function normalizeCustomItem(i) {
  const tags = Array.isArray(i.tags) ? i.tags : String(i.tags || '').split(',');
  return {
    id: String(i.id || `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`),
    title: String(i.title || '').trim().slice(0, 200),
    type: String(i.type || 'lab').slice(0, 20),
    difficulty: ['Beginner', 'Intermediate', 'Advanced'].includes(i.difficulty) ? i.difficulty : '',
    description: String(i.description || '').slice(0, 500),
    tags: tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 8),
    url: /^https:\/\//.test(i.url || '') ? String(i.url) : '',
    isNew: false,
    custom: true,
  };
}

/** Merge loaded JSON onto defaults so older files keep working after upgrades. */
function sanitizeProgress(raw) {
  const d = defaultProgress();
  if (!raw || typeof raw !== 'object') return d;
  const p = raw.progress && typeof raw.progress === 'object' ? raw.progress : raw; // accept export wrapper
  const completed = {};
  for (const [k, v] of Object.entries(p.completed || {})) {
    if (v && typeof v.at === 'string' && !Number.isNaN(Date.parse(v.at))) completed[k] = { at: v.at };
  }
  const notes = {};
  for (const [k, v] of Object.entries(p.notes || {})) if (typeof v === 'string' && v) notes[k] = v.slice(0, 2000);
  const tracks = {};
  for (const [tid, items] of Object.entries(p.tracks && typeof p.tracks === 'object' ? p.tracks : {})) {
    const m = {};
    for (const [iid, e] of Object.entries(items || {})) {
      const clean = sanitizeTrackEntry(e);
      if (clean) m[iid] = clean;
    }
    tracks[tid] = m;
  }
  const trackItems = {};
  for (const [tid, items] of Object.entries(p.trackItems && typeof p.trackItems === 'object' ? p.trackItems : {})) {
    if (Array.isArray(items)) trackItems[tid] = items.map(normalizeCustomItem).filter((i) => i.title);
  }
  return {
    version: 1,
    completed,
    notes,
    tracks,
    trackItems,
    labs: Array.isArray(p.labs) ? p.labs.map(normalizeLab) : [],
    settings: { ...d.settings, ...(p.settings || {}) },
    state: { ...d.state, ...(p.state || {}) },
  };
}

class DataStoreCore {
  /**
   * io (all synchronous; the web build preloads remote data before constructing):
   *   readCourseOverride() -> raw | null     writeCourseOverride(raw)     clearCourseOverride()
   *   readBundledCourse() -> raw             readBundledTracks() -> raw
   *   readProgress() -> { data, recovered }  writeProgress(progress)
   */
  constructor(io) {
    this.io = io;
    this.trackDefs = [];
    this.notices = []; // human-readable recovery messages shown once in the UI
    this.course = null;
    this.progress = null;
    this._saveTimer = null;
  }

  load() {
    // Course: imported copy if present and valid, otherwise the bundled seed.
    let rawCourse = null;
    const override = this.io.readCourseOverride();
    if (override) {
      try { this.course = Core.buildCourse(override); rawCourse = override; } catch { /* fall through to seed */ }
    }
    if (!this.course) {
      rawCourse = this.io.readBundledCourse();
      this.course = Core.buildCourse(rawCourse);
    }
    this.rawCourse = rawCourse;

    const p = this.io.readProgress();
    if (p.recovered) this.notices.push('Your progress file was damaged, so it was restored from the latest backup.');
    this.progress = sanitizeProgress(p.data);
    try {
      this.trackDefs = Core.buildTracks(this.io.readBundledTracks());
    } catch (err) {
      this.trackDefs = [];
      this.notices.push(`Tracks data could not be loaded: ${err.message}`);
    }
    const seeded = this.seedTracks();
    if (!p.data || seeded) this.save(); // create on first run, or persist the one-time starting state
    return this;
  }

  /** Debounced atomic save; flush() forces it (used on quit). */
  save(immediate = true) {
    if (!immediate) {
      clearTimeout(this._saveTimer);
      this._saveTimer = setTimeout(() => this.flush(), 300);
      return;
    }
    this.flush();
  }

  flush() {
    clearTimeout(this._saveTimer);
    this._saveTimer = null;
    this.io.writeProgress(this.progress);
  }

  // ---- tracks -----------------------------------------------------------

  /** Bundled track items plus any items you added yourself. */
  allTracks() {
    return this.trackDefs.map((t) => ({ ...t, items: [...t.items, ...(this.progress.trackItems[t.id] || [])] }));
  }

  /**
   * Apply each track's starting state once, without overwriting anything you already recorded.
   * Returns true if anything changed.
   */
  seedTracks() {
    const st = this.progress.state;
    if (!Array.isArray(st.seededTracks)) st.seededTracks = [];
    let changed = false;
    for (const t of this.trackDefs) {
      if (st.seededTracks.includes(t.id)) continue;
      const m = this.progress.tracks[t.id] || (this.progress.tracks[t.id] = {});
      for (const it of t.items) {
        if (it.initial && !m[it.id]) {
          const e = sanitizeTrackEntry(it.initial);
          if (e) m[it.id] = e;
        }
      }
      st.seededTracks.push(t.id);
      changed = true;
    }
    return changed;
  }

  _findTrackItem(trackId, itemId) {
    const track = this.allTracks().find((t) => t.id === trackId);
    if (!track) throw new Error(`Unknown track ${trackId}`);
    const item = track.items.find((i) => i.id === itemId);
    if (!item) throw new Error(`Unknown item ${itemId}`);
    return { track, item };
  }

  /** patch: { status?, pct?, note? }. Completing stamps the time; leaving "done" clears it. */
  setTrackItem(trackId, itemId, patch, nowMs = Date.now()) {
    this._findTrackItem(trackId, itemId);
    const m = this.progress.tracks[trackId] || (this.progress.tracks[trackId] = {});
    const cur = m[itemId] || { status: 'todo' };
    const next = { ...cur };
    if ('status' in patch) {
      if (!Core.TRACK_STATUS.includes(patch.status)) throw new Error('Invalid status');
      if (patch.status === 'done') {
        next.status = 'done';
        next.at = cur.status === 'done' && cur.at ? cur.at : new Date(nowMs).toISOString();
        next.pct = 100;
      } else {
        next.status = patch.status;
        delete next.at;
        if (patch.status === 'todo') delete next.pct;
        else if (cur.status === 'done') next.pct = 0; // reopened: start the percentage over
      }
    }
    if ('pct' in patch && next.status === 'progress') next.pct = Math.max(0, Math.min(100, Math.round(Number(patch.pct) || 0)));
    if ('note' in patch) {
      const note = String(patch.note || '').slice(0, 2000);
      if (note) next.note = note; else delete next.note;
    }
    const clean = sanitizeTrackEntry(next);
    if (clean) m[itemId] = clean; else delete m[itemId];
    this.save('note' in patch && Object.keys(patch).length === 1 ? false : true);
  }

  addTrackItem(trackId, raw) {
    if (!this.trackDefs.some((t) => t.id === trackId)) throw new Error(`Unknown track ${trackId}`);
    const item = normalizeCustomItem({ ...raw, id: undefined });
    if (!item.title) throw new Error('Title is required');
    const list = this.progress.trackItems[trackId] || (this.progress.trackItems[trackId] = []);
    list.push(item);
    this.save();
    return item;
  }

  deleteTrackItem(trackId, itemId) {
    const list = this.progress.trackItems[trackId] || [];
    if (!list.some((i) => i.id === itemId)) throw new Error('Only items you added can be deleted.');
    this.progress.trackItems[trackId] = list.filter((i) => i.id !== itemId);
    if (this.progress.tracks[trackId]) delete this.progress.tracks[trackId][itemId];
    this.save();
  }

  /** Completion timestamps from tracks, for streaks and activity. */
  trackActivity() {
    return Core.trackActivity(this.allTracks(), this.progress.tracks);
  }

  // ---- mutations --------------------------------------------------------

  setCompleted(id, done, nowMs = Date.now()) {
    if (!Core.lectureIndex(this.course).has(id)) throw new Error(`Unknown lecture ${id}`);
    if (done) {
      if (!this.progress.completed[id]) this.progress.completed[id] = { at: new Date(nowMs).toISOString() };
    } else {
      delete this.progress.completed[id];
    }
    this.save();
  }

  setNote(id, text) {
    const t = String(text || '').slice(0, 2000);
    if (t) this.progress.notes[id] = t;
    else delete this.progress.notes[id];
    this.save(false);
  }

  updateSettings(patch) {
    const s = { ...this.progress.settings };
    for (const k of Object.keys(DEFAULT_SETTINGS)) if (k in patch) s[k] = patch[k];
    s.goalValue = Math.max(1, Math.min(1000, Math.round(Number(s.goalValue) || 1)));
    s.nudgesPerDay = Math.max(0, Math.min(12, Math.round(Number(s.nudgesPerDay) || 0)));
    s.minGapMinutes = Math.max(0, Math.min(600, Math.round(Number(s.minGapMinutes) || 0)));
    if (!['lectures', 'minutes'].includes(s.goalType)) s.goalType = 'lectures';
    if (!['light', 'dark', 'system'].includes(s.theme)) s.theme = 'system';
    for (const k of ['remindersEnabled', 'newDayEnabled', 'nudgesEnabled', 'launchAtStartup', 'soundEnabled', 'completionSound', 'recapEnabled']) s[k] = !!s[k];
    if (!SOUND_NAMES.includes(s.soundName)) s.soundName = DEFAULT_SETTINGS.soundName;
    if (!NOTIFY_STYLES.includes(s.notifyStyle)) s.notifyStyle = DEFAULT_SETTINGS.notifyStyle;
    s.volume = Math.max(0, Math.min(100, Math.round(Number(s.volume))));
    if (Number.isNaN(s.volume)) s.volume = DEFAULT_SETTINGS.volume;
    if (s.examDate && !/^\d{4}-\d{2}-\d{2}$/.test(s.examDate)) s.examDate = '';
    if (!s.examDate) s.examDate = '';
    try { Core.parseHHMM(s.recapTime); } catch { s.recapTime = this.progress.settings.recapTime; }
    try {
      const a = Core.parseHHMM(s.activeStart);
      const b = Core.parseHHMM(s.activeEnd);
      if (b <= a) throw new Error('end before start');
    } catch {
      s.activeStart = this.progress.settings.activeStart;
      s.activeEnd = this.progress.settings.activeEnd;
    }
    this.progress.settings = s;
    this.save();
    return s;
  }

  patchState(patch) {
    Object.assign(this.progress.state, patch);
    this.save();
  }

  upsertLab(lab) {
    const n = normalizeLab(lab);
    if (!n.title.trim()) throw new Error('Title is required');
    const i = this.progress.labs.findIndex((x) => x.id === n.id);
    if (i >= 0) this.progress.labs[i] = n;
    else this.progress.labs.push(n);
    this.save();
    return n;
  }

  deleteLab(id) {
    this.progress.labs = this.progress.labs.filter((x) => x.id !== id);
    this.save();
  }

  // ---- import / export --------------------------------------------------

  exportProgress() {
    return { app: 'emapt-tracker', exportedAt: new Date().toISOString(), progress: this.progress };
  }

  importProgress(raw) {
    if (!raw || typeof raw !== 'object' || (!raw.progress && !raw.completed)) {
      throw new Error('This does not look like an eMAPT Tracker progress file.');
    }
    this.progress = sanitizeProgress(raw);
    this.seedTracks();
    this.flush();
  }

  /** Replace the course. Progress is untouched; completions for removed lectures simply stop counting. */
  importCourse(raw) {
    const course = Core.buildCourse(raw); // throws a readable error on bad input
    this.io.writeCourseOverride(raw);
    this.course = course;
    this.rawCourse = raw;
    const ids = new Set(course.lectures.map((l) => l.id));
    const orphaned = Object.keys(this.progress.completed).filter((k) => !ids.has(k)).length;
    return { lectures: course.lectures.length, sections: course.sections.length, orphaned };
  }

  resetCourseToBundled() {
    this.io.clearCourseOverride();
    this.rawCourse = this.io.readBundledCourse();
    this.course = Core.buildCourse(this.rawCourse);
  }

  // ---- sync -------------------------------------------------------------

  /**
   * Replace the synced parts of progress with data from another device. Device-local state
   * (reminder schedule, snooze, focus timer) is kept. Returns true when something changed.
   */
  applyRemote(raw) {
    const incoming = sanitizeProgress(raw);
    const keep = this.progress.state;
    const before = JSON.stringify([this.progress.completed, this.progress.notes, this.progress.tracks, this.progress.trackItems, this.progress.labs, this.progress.settings, keep.milestonesSeen, keep.onboarded]);
    this.progress.completed = incoming.completed;
    this.progress.notes = incoming.notes;
    this.progress.tracks = incoming.tracks;
    this.progress.trackItems = incoming.trackItems;
    this.progress.labs = incoming.labs;
    this.progress.settings = incoming.settings;
    keep.onboarded = keep.onboarded || incoming.state.onboarded;
    keep.milestonesSeen = [...new Set([...keep.milestonesSeen, ...incoming.state.milestonesSeen])];
    keep.seededTracks = [...new Set([...(keep.seededTracks || []), ...(incoming.state.seededTracks || [])])];
    const after = JSON.stringify([this.progress.completed, this.progress.notes, this.progress.tracks, this.progress.trackItems, this.progress.labs, this.progress.settings, keep.milestonesSeen, keep.onboarded]);
    return before !== after;
  }
  /**
   * Merge progress from another device without losing anything: completions are unioned (earliest time wins),
   * track items keep the most advanced status, notes keep the longer text, labs and custom items are unioned,
   * settings stay as they are on this device. Returns whether anything changed.
   */
  mergeRemote(raw) {
    const inc = sanitizeProgress(raw);
    const p = this.progress;
    const before = JSON.stringify([p.completed, p.notes, p.tracks, p.trackItems, p.labs, p.state.milestonesSeen, p.state.onboarded, p.state.seededTracks]);
    for (const [id, v] of Object.entries(inc.completed)) {
      if (!p.completed[id] || Date.parse(v.at) < Date.parse(p.completed[id].at)) p.completed[id] = v;
    }
    for (const [id, t] of Object.entries(inc.notes)) {
      if (!p.notes[id] || String(t).length > String(p.notes[id]).length) p.notes[id] = t;
    }
    const rank = { todo: 0, progress: 1, done: 2 };
    for (const [tid, items] of Object.entries(inc.tracks)) {
      const mine = (p.tracks[tid] = p.tracks[tid] || {});
      for (const [iid, e] of Object.entries(items)) {
        const cur = mine[iid];
        if (!cur || rank[e.status] > rank[cur.status] || (e.status === cur.status && e.status === 'progress' && (e.pct || 0) > (cur.pct || 0))) {
          mine[iid] = { ...e, note: e.note || (cur && cur.note) || undefined };
          if (mine[iid].note === undefined) delete mine[iid].note;
        } else if (!cur.note && e.note) cur.note = e.note;
      }
    }
    for (const [tid, list] of Object.entries(inc.trackItems)) {
      const mine = (p.trackItems[tid] = p.trackItems[tid] || []);
      for (const it of list) if (!mine.some((x) => x.id === it.id)) mine.push(it);
    }
    for (const lab of inc.labs) if (!p.labs.some((x) => x.id === lab.id)) p.labs.push(lab);
    p.state.onboarded = p.state.onboarded || inc.state.onboarded;
    p.state.milestonesSeen = [...new Set([...p.state.milestonesSeen, ...inc.state.milestonesSeen])];
    p.state.seededTracks = [...new Set([...(p.state.seededTracks || []), ...(inc.state.seededTracks || [])])];
    const after = JSON.stringify([p.completed, p.notes, p.tracks, p.trackItems, p.labs, p.state.milestonesSeen, p.state.onboarded, p.state.seededTracks]);
    return before !== after;
  }
}


  return { SOUND_NAMES, NOTIFY_STYLES, DataStoreCore, DEFAULT_SETTINGS, defaultProgress, sanitizeProgress, normalizeLab, LAB_TYPES, LAB_STATUS };
});
