// Pure, dependency-free logic shared by the main process, the renderer and the tests.
// Nothing in here touches the filesystem, the DOM or the clock unless a clock value is passed in.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Core = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MS_MIN = 60000;
  const MS_HOUR = 3600000;

  // ---------------------------------------------------------------- time ---

  /** "MM:SS" (MM may exceed 59, e.g. "59:02") or "H:MM:SS" -> seconds. */
  function parseDuration(str) {
    if (typeof str !== 'string') throw new Error('Duration must be a string like "MM:SS"');
    const m = /^\s*(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)\s*$/.exec(str);
    if (!m) throw new Error(`Invalid duration "${str}"`);
    const hours = m[1] !== undefined ? Number(m[1]) : 0;
    const minutes = Number(m[2]);
    if (m[1] !== undefined && minutes > 59) throw new Error(`Invalid duration "${str}"`);
    return hours * 3600 + minutes * 60 + Number(m[3]);
  }

  /** seconds -> "Xh Ym" (whole minutes, truncated like a video length; "0m" for zero). */
  function formatHM(seconds) {
    const totalMin = Math.floor(Math.max(0, seconds) / 60);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  }

  const pad2 = (n) => String(n).padStart(2, '0');

  /** Local calendar date as YYYY-MM-DD. */
  function dateKey(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }

  /** YYYY-MM-DD -> Date at local midnight. */
  function parseKey(key) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
    if (!m) throw new Error(`Invalid date key "${key}"`);
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }

  /** Shift a date key by n days. Uses noon to stay clear of DST edges. */
  function addDays(key, n) {
    const d = parseKey(key);
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() + n);
    return dateKey(d);
  }

  function daysBetween(fromKey, toKey) {
    const a = parseKey(fromKey);
    const b = parseKey(toKey);
    a.setHours(12, 0, 0, 0);
    b.setHours(12, 0, 0, 0);
    return Math.round((b - a) / 86400000);
  }

  /** "HH:MM" -> minutes after midnight. */
  function parseHHMM(str) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(str));
    if (!m) throw new Error(`Invalid time "${str}"`);
    const mins = Number(m[1]) * 60 + Number(m[2]);
    if (Number(m[1]) > 24 || Number(m[2]) > 59 || mins > 1440) throw new Error(`Invalid time "${str}"`);
    return mins;
  }

  /** Epoch ms of `minutes` after local midnight of the given date key (DST-safe). */
  function atMinutes(key, minutes) {
    const d = parseKey(key);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, minutes).getTime();
  }

  function minutesOfDay(ms) {
    const d = new Date(ms);
    return d.getHours() * 60 + d.getMinutes();
  }

  // -------------------------------------------------------------- course ---

  /**
   * Validate and normalise a course JSON (the schema of emapt_course_data.json).
   * Lecture `num` is the identity. Declared totals are ignored on purpose.
   */
  function buildCourse(raw) {
    if (!raw || typeof raw !== 'object') throw new Error('Course file must be a JSON object');
    if (!Array.isArray(raw.sections) || raw.sections.length === 0) {
      throw new Error('Course file needs a non-empty "sections" array');
    }
    const seen = new Set();
    const lectures = [];
    const sections = raw.sections.map((s, si) => {
      if (!s || typeof s !== 'object') throw new Error(`Section ${si + 1} is not an object`);
      if (!Array.isArray(s.lectures)) throw new Error(`Section ${si + 1} needs a "lectures" array`);
      const sectionId = s.id !== undefined && s.id !== null ? String(s.id) : String(si + 1);
      const sectionLectures = s.lectures.map((l, li) => {
        if (!l || typeof l !== 'object') throw new Error(`Lecture ${li + 1} in section ${sectionId} is not an object`);
        const num = l.num !== undefined && l.num !== null ? String(l.num).trim() : '';
        if (!num) throw new Error(`Lecture ${li + 1} in section ${sectionId} has no "num"`);
        if (seen.has(num)) throw new Error(`Duplicate lecture number "${num}"`);
        seen.add(num);
        const seconds = parseDuration(l.duration);
        const lecture = {
          id: num,
          num,
          title: String(l.title ?? '').trim() || `Lecture ${num}`,
          duration: String(l.duration).trim(),
          seconds,
          sectionId,
        };
        lectures.push(lecture);
        return lecture;
      });
      return {
        id: sectionId,
        title: String(s.title ?? `Section ${sectionId}`).trim(),
        lectures: sectionLectures,
        totalSeconds: sectionLectures.reduce((a, l) => a + l.seconds, 0),
      };
    });
    return {
      name: String(raw.course_name ?? 'Course'),
      sections,
      lectures,
      totalSeconds: lectures.reduce((a, l) => a + l.seconds, 0),
    };
  }

  function lectureIndex(course) {
    return new Map(course.lectures.map((l) => [l.id, l]));
  }

  /** completed: { [lectureId]: { at: ISO string } } */
  function computeProgress(course, completed) {
    const done = completed || {};
    let doneCount = 0;
    let doneSeconds = 0;
    const sections = course.sections.map((s) => {
      let dc = 0;
      let ds = 0;
      for (const l of s.lectures) {
        if (Object.prototype.hasOwnProperty.call(done, l.id)) {
          dc += 1;
          ds += l.seconds;
        }
      }
      doneCount += dc;
      doneSeconds += ds;
      return {
        id: s.id,
        doneCount: dc,
        totalCount: s.lectures.length,
        doneSeconds: ds,
        totalSeconds: s.totalSeconds,
        pct: s.totalSeconds ? (ds / s.totalSeconds) * 100 : 0,
        complete: s.lectures.length > 0 && dc === s.lectures.length,
      };
    });
    return {
      doneCount,
      totalCount: course.lectures.length,
      doneSeconds,
      totalSeconds: course.totalSeconds,
      pct: course.totalSeconds ? (doneSeconds / course.totalSeconds) * 100 : 0,
      sections,
    };
  }

  function nextLecture(course, completed) {
    const done = completed || {};
    return course.lectures.find((l) => !Object.prototype.hasOwnProperty.call(done, l.id)) || null;
  }

  // ---------------------------------------------------- activity & streak ---

  /** Per-day totals for the n days ending at endKey (oldest first). */
  function secondsByDay(course, completed, endKey, nDays) {
    const idx = lectureIndex(course);
    const days = [];
    const map = {};
    for (let i = nDays - 1; i >= 0; i--) {
      const row = { date: addDays(endKey, -i), seconds: 0, lectures: 0 };
      days.push(row);
      map[row.date] = row;
    }
    for (const [id, rec] of Object.entries(completed || {})) {
      const lec = idx.get(id);
      if (!lec || !rec || !rec.at) continue;
      const t = Date.parse(rec.at);
      if (Number.isNaN(t)) continue;
      const row = map[dateKey(new Date(t))];
      if (row) {
        row.seconds += lec.seconds;
        row.lectures += 1;
      }
    }
    return days;
  }

  function dayStats(course, completed, key) {
    const [row] = secondsByDay(course, completed, key, 1);
    return { seconds: row.seconds, lectures: row.lectures };
  }

  /** Local dates (YYYY-MM-DD) on which at least one lecture was completed. */
  function completionDays(course, completed, extra = []) {
    const idx = lectureIndex(course);
    const set = new Set();
    for (const [id, rec] of Object.entries(completed || {})) {
      if (!idx.has(id) || !rec || !rec.at) continue;
      const t = Date.parse(rec.at);
      if (!Number.isNaN(t)) set.add(dateKey(new Date(t)));
    }
    for (const iso of extra) {
      const t = Date.parse(iso);
      if (!Number.isNaN(t)) set.add(dateKey(new Date(t)));
    }
    return set;
  }

  /**
   * Consecutive days with a completion. A streak stays alive through today
   * if you haven't done anything yet but did yesterday.
   */
  function computeStreak(days, todayKey) {
    const set = days instanceof Set ? days : new Set(days);
    let cursor = set.has(todayKey) ? todayKey : addDays(todayKey, -1);
    let n = 0;
    while (set.has(cursor)) {
      n += 1;
      cursor = addDays(cursor, -1);
    }
    return n;
  }

  /** Average seconds/day over the last 7 days, counting from your first active day in that window. */
  function averageDailySeconds(course, completed, todayKey, windowDays = 7) {
    const rows = secondsByDay(course, completed, todayKey, windowDays);
    const first = rows.findIndex((r) => r.seconds > 0);
    if (first === -1) return 0;
    const span = rows.length - first;
    return rows.reduce((a, r) => a + r.seconds, 0) / span;
  }

  function estimateFinish(remainingSeconds, avgSecondsPerDay, todayKey) {
    if (remainingSeconds <= 0) return { status: 'done' };
    if (!(avgSecondsPerDay > 0)) return { status: 'nodata' };
    const days = Math.ceil(remainingSeconds / avgSecondsPerDay);
    return {
      status: 'ok',
      days,
      date: addDays(todayKey, days),
      minutesPerDay: Math.round(avgSecondsPerDay / 60),
    };
  }

  /** Daily goal progress. goal = { type: 'lectures' | 'minutes', value } */
  function goalProgress(goal, stats) {
    const isMinutes = goal.type === 'minutes';
    const done = isMinutes ? Math.floor(stats.seconds / 60) : stats.lectures;
    const target = Math.max(1, Number(goal.value) || 1);
    return { done, target, unit: isMinutes ? 'min' : 'lectures', met: done >= target, pct: Math.min(100, (done / target) * 100) };
  }

  const MILESTONES = [25, 50, 75, 100];
  /** Highest milestone crossed going from prevPct to newPct that hasn't been shown yet. */
  function crossedMilestone(prevPct, newPct, seen) {
    const done = new Set(seen || []);
    let hit = null;
    for (const m of MILESTONES) {
      if (prevPct < m && newPct >= m && !done.has(m)) hit = m;
    }
    return hit;
  }

  function lastCompletionMs(completed, extra = [], atOrBeforeMs = Infinity) {
    let max = 0;
    const consider = (iso) => {
      const t = iso ? Date.parse(iso) : NaN;
      if (!Number.isNaN(t) && t <= atOrBeforeMs && t > max) max = t; // ignore timestamps from the future
    };
    extra.forEach(consider);
    for (const rec of Object.values(completed || {})) consider(rec && rec.at);
    return max;
  }

  // ------------------------------------------------------ notifications ---

  /** True when `today` is a later calendar day than the last day we notified. */
  function shouldShowNewDay(lastNotifiedKey, todayKey) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(todayKey)) return false;
    if (!lastNotifiedKey || !/^\d{4}-\d{2}-\d{2}$/.test(lastNotifiedKey)) return true;
    return todayKey > lastNotifiedKey; // ISO dates sort lexicographically
  }

  function inActiveHours(nowMs, startMin, endMin) {
    const m = minutesOfDay(nowMs);
    return m >= startMin && m < endMin;
  }

  /**
   * Random nudge times inside [start, end) of one day.
   * Method: draw n offsets in the slack left after reserving (n-1)*gap, sort them,
   * then add i*gap to the i-th. That guarantees the minimum gap without rejection sampling.
   * If the window can't fit `count` nudges at the requested gap, fewer are scheduled.
   */
  function generateSchedule(opts, rng = Math.random) {
    const { dateKey: key, startMin, endMin, count, minGapMin, notBeforeMs = 0 } = opts;
    const windowStart = Math.max(atMinutes(key, startMin), notBeforeMs);
    const windowEnd = atMinutes(key, endMin);
    const windowMin = (windowEnd - windowStart) / MS_MIN;
    if (!(windowMin > 0) || !(count > 0)) return [];
    const gap = Math.max(0, minGapMin);
    const maxFit = gap > 0 ? Math.floor(windowMin / gap) + 1 : count;
    const n = Math.min(Math.floor(count), maxFit);
    const slackMs = (windowMin - (n - 1) * gap) * MS_MIN;
    const offsets = Array.from({ length: n }, () => Math.floor((rng() * slackMs) / 1000) * 1000).sort((a, b) => a - b);
    return offsets.map((off, i) => windowStart + off + i * gap * MS_MIN);
  }

  /**
   * Decide which schedule entries to act on. After sleep several can be overdue:
   * only the newest (if still fresh) fires; every overdue one is marked handled.
   */
  function dueNudges(items, nowMs, staleMs = 2 * MS_HOUR) {
    const due = [];
    items.forEach((it, i) => {
      if (!it.fired && it.at <= nowMs) due.push(i);
    });
    if (!due.length) return { fireIndex: null, markIndices: [] };
    const newest = due.reduce((a, b) => (items[b].at > items[a].at ? b : a));
    return { fireIndex: nowMs - items[newest].at <= staleMs ? newest : null, markIndices: due };
  }

  /** Why a due nudge should be dropped, or null to show it. */
  function nudgeSkipReason({ goalMet, courseComplete, lastCompletionMs: last, nowMs, recentMs, inActive }) {
    if (courseComplete) return 'course-complete';
    if (!inActive) return 'outside-active-hours';
    if (goalMet) return 'goal-met';
    // a timestamp in the future (clock changed) must not suppress reminders
    if (last && nowMs >= last && nowMs - last < recentMs) return 'recent-completion';
    return null;
  }



  // ------------------------------------------------------------- tracks ---
  // External learning tracks (Hextree, Mobile Hacking Lab, ...). Items are keyed by id, never by title.

  const TRACK_STATUS = ['todo', 'progress', 'done'];

  /** Validate and normalise a tracks definition file. */
  function buildTracks(raw) {
    if (!raw || !Array.isArray(raw.tracks) || !raw.tracks.length) throw new Error('Tracks file needs a non-empty "tracks" array');
    const seenTracks = new Set();
    return raw.tracks.map((t, ti) => {
      const id = String(t.id || '').trim();
      if (!id) throw new Error(`Track ${ti + 1} has no id`);
      if (seenTracks.has(id)) throw new Error(`Duplicate track id "${id}"`);
      seenTracks.add(id);
      if (!Array.isArray(t.items)) throw new Error(`Track "${id}" needs an "items" array`);
      const seen = new Set();
      const items = t.items.map((it, ii) => {
        const iid = String(it.id || '').trim();
        if (!iid) throw new Error(`Item ${ii + 1} in track "${id}" has no id`);
        if (seen.has(iid)) throw new Error(`Duplicate item id "${iid}" in track "${id}"`);
        seen.add(iid);
        const type = String(it.type || 'course');
        const out = {
          id: iid,
          title: String(it.title || '').trim() || iid,
          type,
          difficulty: it.difficulty ? String(it.difficulty) : '',
          description: String(it.description || ''),
          tags: Array.isArray(it.tags) ? it.tags.map(String) : [],
          url: /^https:\/\//.test(it.url || '') ? String(it.url) : '',
          isNew: !!it.isNew,
        };
        if (it.initial && TRACK_STATUS.includes(it.initial.status)) out.initial = { ...it.initial };
        return out;
      });
      return {
        id,
        name: String(t.name || id),
        provider: String(t.provider || t.name || id),
        url: /^https:\/\//.test(t.url || '') ? String(t.url) : '',
        primaryType: String(t.primaryType || items[0]?.type || 'course'),
        doneLabel: String(t.doneLabel || 'Done'),
        typeLabels: t.typeLabels && typeof t.typeLabels === 'object' ? t.typeLabels : {},
        items,
      };
    });
  }

  /** state: { [itemId]: { status, at?, pct?, note? } } */
  function trackProgress(track, state) {
    const st = state || {};
    const byType = {};
    let done = 0;
    let progress = 0;
    for (const it of track.items) {
      const b = byType[it.type] || (byType[it.type] = { total: 0, done: 0, progress: 0 });
      b.total += 1;
      const s = st[it.id] && st[it.id].status;
      if (s === 'done') { b.done += 1; done += 1; } else if (s === 'progress') { b.progress += 1; progress += 1; }
    }
    const primary = byType[track.primaryType] || { total: 0, done: 0, progress: 0 };
    return {
      total: track.items.length, done, progress, byType, primary,
      pct: primary.total ? (primary.done / primary.total) * 100 : 0,
      complete: primary.total > 0 && primary.done === primary.total,
    };
  }

  /** ISO timestamps of every completed track item (feeds streaks and activity). */
  function trackActivity(tracks, trackState) {
    const out = [];
    for (const t of tracks || []) {
      const st = (trackState || {})[t.id] || {};
      for (const it of t.items) {
        const e = st[it.id];
        if (e && e.status === 'done' && e.at) out.push(e.at);
      }
    }
    return out;
  }

  // ------------------------------------------------- exam pace and recap ---

  /**
   * How much per day is needed to finish by the exam date, compared with the current pace.
   * daysLeft counts whole days until the exam (0 = exam day). Study days available = max(1, daysLeft).
   */
  function requiredPace({ remainingSeconds, remainingLectures, todayKey, examKey, avgSecondsPerDay }) {
    if (!examKey || !/^\d{4}-\d{2}-\d{2}$/.test(examKey)) return { status: 'none' };
    const daysLeft = daysBetween(todayKey, examKey);
    if (remainingLectures <= 0) return { status: 'complete', daysLeft };
    if (daysLeft < 0) return { status: 'passed', daysLeft };
    const studyDays = Math.max(1, daysLeft);
    const requiredSecPerDay = remainingSeconds / studyDays;
    return {
      status: 'ok',
      daysLeft,
      studyDays,
      requiredMinPerDay: Math.ceil(requiredSecPerDay / 60),
      lecturesPerDay: Math.max(1, Math.ceil(remainingLectures / studyDays)),
      avgMinPerDay: Math.round((avgSecondsPerDay || 0) / 60),
      // 5% tolerance so a pace that rounds to the target counts as on track
      onTrack: (avgSecondsPerDay || 0) >= requiredSecPerDay * 0.95,
      hasPace: (avgSecondsPerDay || 0) > 0,
    };
  }

  /** 'wait' before the recap time, 'fire' inside the grace window, 'stale' after it, 'done' once shown today. */
  function recapDue({ lastRecapKey, todayKey, nowMs, recapMin, graceMs = 2 * MS_HOUR }) {
    if (lastRecapKey && lastRecapKey >= todayKey) return 'done';
    const at = atMinutes(todayKey, recapMin);
    if (nowMs < at) return 'wait';
    return nowMs - at <= graceMs ? 'fire' : 'stale';
  }

  function recapMessage({ lectures, minutes, goalMet, goalLeft, streak, next, otherToday = 0 }) {
    const nextText = next ? ` Next up: ${next}.` : '';
    if (goalMet) {
      return {
        title: 'Goal met today',
        body: `${lectures} lecture${lectures === 1 ? '' : 's'}, ${minutes} min.${streak > 1 ? ` ${streak}-day streak.` : ''} Nice work.`,
      };
    }
    if (lectures > 0) {
      return { title: 'Good progress today', body: `${lectures} lecture${lectures === 1 ? '' : 's'}, ${minutes} min. ${goalLeft} to reach today's goal.${nextText}` };
    }
    if (otherToday > 0) {
      return { title: 'Progress logged today', body: `${otherToday} track item${otherToday === 1 ? '' : 's'} completed, so your streak is safe.${nextText}` };
    }
    if (streak > 0) {
      return { title: `Your ${streak}-day streak is at risk`, body: `One lecture before midnight keeps it alive.${nextText}` };
    }
    return { title: 'Nothing logged today', body: `A single lecture restarts the momentum.${nextText}` };
  }

  /** True when a focus session ended long ago (app was asleep or closed) and should be dropped silently. */
  function focusStale(focus, nowMs, staleMs = 30 * MS_MIN) {
    return !!focus && nowMs - focus.endsAt > staleMs;
  }

  const NUDGE_MESSAGES = [
    { text: "Let's continue. {next} is up next." },
    { text: 'One lecture now keeps the streak alive.', needs: 'streakAtRisk' },
    { text: "You're {pct}% through. Keep going." },
    { text: 'A focused {mins}-minute session: {next}.' },
    { text: '{left} lectures to go. Pick one and press play.' },
    { text: 'Ready when you are. Next: {next}.' },
    { text: 'Small steps add up. Try {next} now.' },
    { text: '{next} is waiting whenever you are.' },
    { text: 'Quick check-in: want to knock out {next}?' },
    { text: 'Time for a short session. {next} takes about {mins} minutes.' },
    { text: "{streak}-day streak. Don't let it slip today.", needs: 'streakAtRisk' },
    { text: 'Section {sectionId} has {sectionLeft} lectures left.' },
    { text: 'Back to it. {next}, whenever you are ready.' },
    { text: '{goalLeft} to go for today\'s goal.', needs: 'goalLeft' },
    { text: 'Steady progress beats cramming. {next}?' },
    { text: '{daysLeft} days to the exam. {next} keeps you on pace.', needs: 'daysLeft' },
    { text: 'Exam in {daysLeft} days with {left} lectures to go. Start with {next}.', needs: 'daysLeft' },
  ];

  function nudgeContext({ course, completed, goal, todayKey, examKey, extra = [] }) {
    const progress = computeProgress(course, completed);
    const next = nextLecture(course, completed);
    const today = dayStats(course, completed, todayKey);
    const gp = goalProgress(goal, today);
    const streak = computeStreak(completionDays(course, completed, extra), todayKey);
    const extraToday = extra.filter((iso) => dateKey(new Date(Date.parse(iso))) === todayKey).length;
    const section = next ? progress.sections.find((s) => s.id === next.sectionId) : null;
    const examDays = examKey && /^\d{4}-\d{2}-\d{2}$/.test(examKey) ? daysBetween(todayKey, examKey) : 0;
    return {
      daysLeft: examDays >= 1 ? examDays : 0,
      next: next ? `${next.num} ${next.title}` : '',
      mins: next ? Math.max(1, Math.round(next.seconds / 60)) : 0,
      pct: Math.floor(progress.pct),
      left: progress.totalCount - progress.doneCount,
      streak,
      streakAtRisk: streak > 0 && today.lectures === 0 && extraToday === 0,
      sectionId: next ? next.sectionId : '',
      sectionLeft: section ? section.totalCount - section.doneCount : 0,
      goalLeft: gp.met ? '' : `${gp.target - gp.done} ${gp.unit === 'min' ? 'more min' : gp.target - gp.done === 1 ? 'lecture' : 'lectures'}`,
    };
  }

  function eligibleMessageIndexes(ctx) {
    const out = [];
    NUDGE_MESSAGES.forEach((m, i) => {
      if (m.needs && !ctx[m.needs]) return;
      out.push(i);
    });
    return out;
  }

  /** Pick an eligible message index that differs from the previous one. */
  function pickMessageIndex(eligible, lastIndex, rng = Math.random) {
    const pool = eligible.length > 1 ? eligible.filter((i) => i !== lastIndex) : eligible;
    return pool[Math.floor(rng() * pool.length)];
  }

  function renderMessage(index, ctx) {
    return NUDGE_MESSAGES[index].text.replace(/\{(\w+)\}/g, (_, k) => String(ctx[k] ?? ''));
  }

  return {
    MS_MIN, MS_HOUR, MILESTONES, NUDGE_MESSAGES,
    parseDuration, formatHM, dateKey, parseKey, addDays, daysBetween, parseHHMM, atMinutes, minutesOfDay,
    buildCourse, lectureIndex, computeProgress, nextLecture,
    secondsByDay, dayStats, completionDays, computeStreak, averageDailySeconds, estimateFinish,
    goalProgress, crossedMilestone, lastCompletionMs,
    TRACK_STATUS, buildTracks, trackProgress, trackActivity,
    requiredPace, recapDue, recapMessage, focusStale,
    shouldShowNewDay, inActiveHours, generateSchedule, dueNudges, nudgeSkipReason,
    nudgeContext, eligibleMessageIndexes, pickMessageIndex, renderMessage,
  };
});
