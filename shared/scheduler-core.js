// Reminder scheduler, shared by the desktop and web apps. The notifier and clock are injected.
// Reliability model: a 30 s tick compares "now" with persisted timestamps. There are no long
// timeouts, so sleep/resume, clock changes and restarts cannot lose or duplicate notifications.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core'));
  else root.SchedulerCore = factory(root.Core);
})(typeof self !== 'undefined' ? self : this, function (Core) {
  'use strict';

const TICK_MS = 30000;
const RECENT_COMPLETION_MS = 30 * Core.MS_MIN;
const SNOOZE_MS = Core.MS_HOUR;

class Scheduler {
  /**
   * @param {{data: import('./data').DataStore, notify: (n: object) => void, now?: () => number, rng?: () => number}} deps
   */
  constructor({ data, notify, now = Date.now, rng = Math.random }) {
    this.data = data;
    this.notify = notify;
    this.now = now;
    this.rng = rng;
    this.timer = null;
    this.onChange = () => {};
  }

  start() {
    this.stop();
    this.tick();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  get settings() { return this.data.progress.settings; }
  get state() { return this.data.progress.state; }
  todayKey() { return Core.dateKey(new Date(this.now())); }

  isPaused() { return this.now() < (this.state.pausedUntil || 0); }

  /** Called at launch, on resume, on unlock and from every tick. */
  tick() {
    try {
      this.checkNewDay();
      this.ensureSchedule();
      this.checkNudges();
      this.checkRecap();
    } catch (err) {
      console.error('[scheduler]', err);
    }
  }

  // ---- New Day ------------------------------------------------------------

  checkNewDay() {
    const today = this.todayKey();
    if (!Core.shouldShowNewDay(this.state.lastNewDayNotifiedDate, today)) return false;
    const s = this.settings;
    if (!s.remindersEnabled || !s.newDayEnabled) {
      // Mark handled so switching reminders on later today doesn't fire a stale "new day".
      this.data.patchState({ lastNewDayNotifiedDate: today });
      return false;
    }
    if (this.isPaused()) return false; // fires when the pause ends (same tick logic, still unseen today)
    // Persist first: if showing throws, we would rather miss one than show it twice.
    this.data.patchState({ lastNewDayNotifiedDate: today });
    const next = Core.nextLecture(this.data.course, this.data.progress.completed);
    this.notify({
      kind: 'newday',
      title: 'New day. Let\'s complete some lectures.',
      body: next ? `Next up: ${next.num} ${next.title}` : 'You have finished every lecture. Time to review and practise.',
      lectureId: next ? next.id : null,
    });
    return true;
  }

  // ---- Random nudges ------------------------------------------------------

  scheduleSignature() {
    const s = this.settings;
    return [s.nudgesPerDay, s.minGapMinutes, s.activeStart, s.activeEnd].join('|');
  }

  ensureSchedule() {
    const today = this.todayKey();
    const sig = this.scheduleSignature();
    const cur = this.state.schedule;
    if (cur && cur.date === today && cur.sig === sig) return;

    const s = this.settings;
    const nowMs = this.now();
    // Same day, settings changed: keep what already fired and only re-plan the remainder.
    const firedToday = cur && cur.date === today ? cur.items.filter((i) => i.fired) : [];
    const count = Math.max(0, s.nudgesPerDay - firedToday.length);
    const times = Core.generateSchedule(
      {
        dateKey: today,
        startMin: Core.parseHHMM(s.activeStart),
        endMin: Core.parseHHMM(s.activeEnd),
        count,
        minGapMin: s.minGapMinutes,
        notBeforeMs: nowMs,
      },
      this.rng
    );
    this.data.patchState({
      schedule: {
        date: today,
        sig,
        items: [...firedToday, ...times.map((at) => ({ at, fired: false }))],
        lastMessageIndex: cur ? cur.lastMessageIndex : -1,
      },
    });
  }

  checkNudges() {
    const s = this.settings;
    const st = this.state;
    const nowMs = this.now();
    if (!s.remindersEnabled || !s.nudgesEnabled || !st.schedule) return;
    if (this.isPaused()) return;

    // Snooze: a nudge requested for later.
    if (st.snoozeUntil) {
      if (nowMs < st.snoozeUntil) return;
      this.data.patchState({ snoozeUntil: 0 });
      this.maybeFireNudge(nowMs);
      return;
    }

    const items = st.schedule.items;
    const { fireIndex, markIndices } = Core.dueNudges(items, nowMs);
    if (!markIndices.length) return;
    // Persist "fired" before notifying so a crash can't cause a duplicate.
    for (const i of markIndices) items[i].fired = true;
    this.data.save();
    if (fireIndex !== null) this.maybeFireNudge(nowMs);
  }

  maybeFireNudge(nowMs) {
    const s = this.settings;
    const { course, progress } = this.data;
    const todayKey = this.todayKey();
    const goal = { type: s.goalType, value: s.goalValue };
    const today = Core.dayStats(course, progress.completed, todayKey);
    if (this.state.focus && this.state.focus.endsAt > nowMs) return { skipped: 'focus-session' };
    const reason = Core.nudgeSkipReason({
      goalMet: Core.goalProgress(goal, today).met,
      courseComplete: !Core.nextLecture(course, progress.completed),
      lastCompletionMs: Core.lastCompletionMs(progress.completed, this.data.trackActivity(), nowMs),
      nowMs,
      recentMs: RECENT_COMPLETION_MS,
      inActive: Core.inActiveHours(nowMs, Core.parseHHMM(s.activeStart), Core.parseHHMM(s.activeEnd)),
    });
    if (reason) return { skipped: reason };
    return { shown: this.fireNudge(goal, todayKey) };
  }

  fireNudge(goal, todayKey, kind = 'nudge') {
    const { course, progress } = this.data;
    const ctx = Core.nudgeContext({ course, completed: progress.completed, goal, todayKey, examKey: this.settings.examDate, extra: this.data.trackActivity() });
    const sched = this.state.schedule;
    const last = sched ? sched.lastMessageIndex : -1;
    const idx = Core.pickMessageIndex(Core.eligibleMessageIndexes(ctx), last, this.rng);
    if (sched) {
      sched.lastMessageIndex = idx;
      this.data.save();
    }
    const body = Core.renderMessage(idx, ctx);
    const next = Core.nextLecture(course, progress.completed);
    this.notify({ kind, title: 'Time to continue', body, lectureId: next ? next.id : null });
    return body;
  }

  sendTest() {
    const s = this.settings;
    return this.fireNudge({ type: s.goalType, value: s.goalValue }, this.todayKey(), 'test');
  }


  // ---- daily recap --------------------------------------------------------

  checkRecap() {
    const s = this.settings;
    if (!s.recapEnabled) return false;
    const today = this.todayKey();
    const nowMs = this.now();
    const due = Core.recapDue({ lastRecapKey: this.state.lastRecapDate, todayKey: today, nowMs, recapMin: Core.parseHHMM(s.recapTime) });
    if (due === 'wait' || due === 'done') return false;
    if (due === 'fire' && (!s.remindersEnabled || this.isPaused())) return false; // retry until the grace window closes
    this.data.patchState({ lastRecapDate: today });
    if (due === 'stale') return false;
    const { course, progress } = this.data;
    const goal = { type: s.goalType, value: s.goalValue };
    const stats = Core.dayStats(course, progress.completed, today);
    const gp = Core.goalProgress(goal, stats);
    const next = Core.nextLecture(course, progress.completed);
    if (!next) return false;
    const extra = this.data.trackActivity();
    const msg = Core.recapMessage({
      lectures: stats.lectures,
      minutes: Math.round(stats.seconds / 60),
      goalMet: gp.met,
      goalLeft: `${gp.target - gp.done} ${gp.unit === 'min' ? 'more min' : gp.target - gp.done === 1 ? 'lecture' : 'lectures'}`,
      streak: Core.computeStreak(Core.completionDays(course, progress.completed, extra), today),
      otherToday: extra.filter((iso) => Core.dateKey(new Date(Date.parse(iso))) === today).length,
      next: `${next.num} ${next.title}`,
    });
    this.notify({ kind: 'recap', ...msg, lectureId: gp.met ? null : next.id });
    return true;
  }

  // ---- focus sessions -----------------------------------------------------

  /** Start a focus timer lasting as long as the lecture (rounded up to whole minutes). */
  startFocus(lectureId) {
    const idx = Core.lectureIndex(this.data.course);
    const lec = idx.get(lectureId) || Core.nextLecture(this.data.course, this.data.progress.completed);
    if (!lec) throw new Error('No lecture left to focus on.');
    const now = this.now();
    const focus = { lectureId: lec.id, startedAt: now, endsAt: now + Math.ceil(lec.seconds / 60) * Core.MS_MIN };
    this.data.patchState({ focus });
    this.onChange();
    return focus;
  }

  stopFocus() {
    this.data.patchState({ focus: null });
    this.onChange();
  }

  /** Called every few seconds. Fires the end-of-session notification once. */
  tickFocus() {
    const f = this.state.focus;
    const nowMs = this.now();
    if (!f || nowMs < f.endsAt) return false;
    this.data.patchState({ focus: null });
    if (!Core.focusStale(f, nowMs)) {
      const lec = Core.lectureIndex(this.data.course).get(f.lectureId);
      if (lec) {
        this.notify({
          kind: 'focus',
          title: 'Focus session complete',
          body: `Finished ${lec.num} ${lec.title}? Mark it done to keep your progress current.`,
          lectureId: lec.id,
        });
      }
    }
    this.onChange();
    return true;
  }

  // ---- user controls ------------------------------------------------------

  snooze() {
    this.data.patchState({ snoozeUntil: this.now() + SNOOZE_MS });
    this.onChange();
  }

  pauseForOneHour() {
    this.data.patchState({ pausedUntil: this.now() + Core.MS_HOUR });
    this.onChange();
  }

  pauseUntilTomorrow() {
    const tomorrow = Core.addDays(this.todayKey(), 1);
    this.data.patchState({ pausedUntil: Core.atMinutes(tomorrow, 0) });
    this.onChange();
  }

  resume() {
    this.data.patchState({ pausedUntil: 0 });
    this.onChange();
  }
}


  return { Scheduler, TICK_MS };
});
