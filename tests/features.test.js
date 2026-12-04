import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
const require = createRequire(import.meta.url);
const C = require('../shared/core.js');
const { DataStore } = require('./helpers/fs-data.js');
const { Scheduler } = require('../shared/scheduler-core');

const SEED = path.join(__dirname, '..', 'data', 'emapt_course_data.json');
const course = C.buildCourse(require('../data/emapt_course_data.json'));
const at = (d, h, m = 0) => new Date(2026, 2, d, h, m).getTime();

describe('exam pace', () => {
  const base = { remainingSeconds: 108667, remainingLectures: 73, todayKey: '2026-03-10' };
  it('returns none without a date', () => expect(C.requiredPace({ ...base, examKey: '' }).status).toBe('none'));
  it('computes the daily requirement', () => {
    const r = C.requiredPace({ ...base, examKey: '2026-04-09', avgSecondsPerDay: 0 }); // 30 days
    expect(r).toMatchObject({ status: 'ok', daysLeft: 30, studyDays: 30, lecturesPerDay: 3, hasPace: false });
    expect(r.requiredMinPerDay).toBe(Math.ceil(108667 / 30 / 60));
  });
  it('flags on track vs behind', () => {
    const need = 108667 / 30;
    expect(C.requiredPace({ ...base, examKey: '2026-04-09', avgSecondsPerDay: need }).onTrack).toBe(true);
    expect(C.requiredPace({ ...base, examKey: '2026-04-09', avgSecondsPerDay: need * 0.5 }).onTrack).toBe(false);
  });
  it('handles exam day, past dates and a finished course', () => {
    expect(C.requiredPace({ ...base, examKey: '2026-03-10', avgSecondsPerDay: 0 }).studyDays).toBe(1);
    expect(C.requiredPace({ ...base, examKey: '2026-03-01' }).status).toBe('passed');
    expect(C.requiredPace({ ...base, remainingLectures: 0, remainingSeconds: 0, examKey: '2026-04-09' }).status).toBe('complete');
  });
  it('adds exam messages only when an exam is upcoming', () => {
    const g = { type: 'lectures', value: 2 };
    const without = C.nudgeContext({ course, completed: {}, goal: g, todayKey: '2026-03-10' });
    expect(without.daysLeft).toBe(0);
    const withExam = C.nudgeContext({ course, completed: {}, goal: g, todayKey: '2026-03-10', examKey: '2026-04-09' });
    expect(withExam.daysLeft).toBe(30);
    const examMsgs = C.NUDGE_MESSAGES.map((m, i) => (m.needs === 'daysLeft' ? i : -1)).filter((i) => i >= 0);
    expect(examMsgs.length).toBe(2);
    examMsgs.forEach((i) => {
      expect(C.eligibleMessageIndexes(without)).not.toContain(i);
      expect(C.eligibleMessageIndexes(withExam)).toContain(i);
      expect(C.renderMessage(i, withExam)).not.toMatch(/[{}]/);
    });
  });
});

describe('recap logic', () => {
  const recapMin = 21 * 60 + 30;
  const args = (h, m, last = null) => ({ lastRecapKey: last, todayKey: '2026-03-10', nowMs: at(10, h, m), recapMin });
  it('waits before the time', () => expect(C.recapDue(args(21, 0))).toBe('wait'));
  it('fires in the grace window', () => {
    expect(C.recapDue(args(21, 30))).toBe('fire');
    expect(C.recapDue(args(23, 29))).toBe('fire');
  });
  it('goes stale after the grace window', () => expect(C.recapDue(args(23, 31))).toBe('stale'));
  it('only once per day, and ignores a clock moved backwards', () => {
    expect(C.recapDue(args(22, 0, '2026-03-10'))).toBe('done');
    expect(C.recapDue(args(22, 0, '2026-03-11'))).toBe('done');
  });
  it('writes the right message for each situation', () => {
    expect(C.recapMessage({ lectures: 3, minutes: 80, goalMet: true, streak: 5, next: 'x' }).title).toBe('Goal met today');
    expect(C.recapMessage({ lectures: 1, minutes: 25, goalMet: false, goalLeft: '1 lecture', streak: 5, next: 'x' }).body).toContain('1 lecture to reach');
    expect(C.recapMessage({ lectures: 0, minutes: 0, goalMet: false, streak: 4, next: '2.4 Smali Code' }).title).toBe('Your 4-day streak is at risk');
    expect(C.recapMessage({ lectures: 0, minutes: 0, goalMet: false, streak: 0, next: 'x' }).title).toBe('Nothing logged today');
  });
  it('treats an old focus session as stale', () => {
    expect(C.focusStale({ endsAt: at(10, 9) }, at(10, 9, 29))).toBe(false);
    expect(C.focusStale({ endsAt: at(10, 9) }, at(10, 9, 31))).toBe(true);
    expect(C.focusStale(null, at(10, 9))).toBe(false);
  });
});

let dir, data, clock, shown, sched;
function make() {
  data = new DataStore(dir, SEED).load();
  shown = [];
  sched = new Scheduler({ data, notify: (n) => shown.push(n), now: () => clock });
}
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emapt-f-'));
  clock = at(10, 9, 0);
  make();
});

describe('scheduler: recap', () => {
  it('fires once at 21:30 and carries the next lecture id when the goal is unmet', () => {
    sched.tick(); shown.length = 0;
    clock = at(10, 21, 29); sched.tick();
    expect(shown.filter((n) => n.kind === 'recap')).toHaveLength(0);
    clock = at(10, 21, 31); sched.tick(); sched.tick();
    const r = shown.filter((n) => n.kind === 'recap');
    expect(r).toHaveLength(1);
    expect(r[0].title).toBe('Nothing logged today');
    expect(r[0].lectureId).toBe('1.1');
  });
  it('warns about a streak at risk', () => {
    data.setCompleted('1.1', true, at(9, 12));
    data.setCompleted('1.2', true, at(8, 12));
    sched.tick(); shown.length = 0;
    clock = at(10, 21, 40); sched.tick();
    expect(shown.find((n) => n.kind === 'recap').title).toBe('Your 2-day streak is at risk');
  });
  it('is skipped (not replayed) when the PC was off through the grace window', () => {
    sched.tick(); shown.length = 0;
    clock = at(10, 23, 50); sched.tick();
    expect(shown.filter((n) => n.kind === 'recap')).toHaveLength(0);
    expect(data.progress.state.lastRecapDate).toBe('2026-03-10');
  });
  it('can be disabled', () => {
    data.updateSettings({ recapEnabled: false });
    sched.tick(); shown.length = 0;
    clock = at(10, 21, 40); sched.tick();
    expect(shown.filter((n) => n.kind === 'recap')).toHaveLength(0);
  });
  it('retries while paused and fires when the pause ends inside the window', () => {
    sched.tick(); shown.length = 0;
    clock = at(10, 21, 31); sched.pauseForOneHour();
    sched.tick();
    expect(shown.filter((n) => n.kind === 'recap')).toHaveLength(0);
    clock = at(10, 22, 35); sched.tick();
    expect(shown.filter((n) => n.kind === 'recap')).toHaveLength(1);
  });
});

describe('scheduler: focus sessions', () => {
  it('starts for the lecture length rounded up to whole minutes', () => {
    const f = sched.startFocus('1.1'); // 30:11 -> 31 min
    expect(f.endsAt - f.startedAt).toBe(31 * 60000);
    expect(data.progress.state.focus.lectureId).toBe('1.1');
  });
  it('defaults to the next lecture and survives a restart', () => {
    data.setCompleted('1.1', true);
    expect(sched.startFocus().lectureId).toBe('1.2');
    data.flush(); make();
    expect(data.progress.state.focus.lectureId).toBe('1.2');
  });
  it('notifies once when the time is up and carries the lecture id', () => {
    sched.startFocus('2.14'); // 07:25 -> 8 min
    clock += 7 * 60000; expect(sched.tickFocus()).toBe(false);
    clock += 61000; expect(sched.tickFocus()).toBe(true);
    expect(sched.tickFocus()).toBe(false);
    const n = shown.filter((x) => x.kind === 'focus');
    expect(n).toHaveLength(1);
    expect(n[0].lectureId).toBe('2.14');
    expect(n[0].body).toContain('2.14 Analyzer');
    expect(data.progress.state.focus).toBe(null);
  });
  it('drops a session that ended long ago without notifying', () => {
    sched.startFocus('2.14');
    clock += 3 * 3600000;
    expect(sched.tickFocus()).toBe(true);
    expect(shown.filter((x) => x.kind === 'focus')).toHaveLength(0);
  });
  it('suppresses nudges while a session runs, and can be stopped', () => {
    clock = at(10, 0, 5); sched.tick(); shown.length = 0;
    data.progress.state.schedule.items = [{ at: at(10, 12), fired: false }];
    clock = at(10, 11, 50); sched.startFocus('1.1');
    clock = at(10, 12, 1); sched.tick();
    expect(shown.filter((n) => n.kind === 'nudge')).toHaveLength(0);
    sched.stopFocus();
    expect(data.progress.state.focus).toBe(null);
  });
  it('throws when nothing is left to study', () => {
    course.lectures.forEach((l) => data.setCompleted(l.id, true));
    expect(() => sched.startFocus()).toThrow();
  });
});

describe('new settings', () => {
  it('validates sound, style, volume, recap time and exam date', () => {
    const s = data.updateSettings({ soundName: 'airhorn', notifyStyle: 'loud', volume: 250, recapTime: '99:99', examDate: 'soon' });
    expect(s.soundName).toBe('chime');
    expect(s.notifyStyle).toBe('card');
    expect(s.volume).toBe(100);
    expect(s.recapTime).toBe('21:30');
    expect(s.examDate).toBe('');
  });
  it('accepts valid values', () => {
    const s = data.updateSettings({ soundName: 'bell', notifyStyle: 'both', volume: 35, recapTime: '20:00', examDate: '2027-01-15', soundEnabled: false });
    expect(s).toMatchObject({ soundName: 'bell', notifyStyle: 'both', volume: 35, recapTime: '20:00', examDate: '2027-01-15', soundEnabled: false });
  });
  it('upgrades an old progress file that has none of the new fields', () => {
    fs.writeFileSync(path.join(dir, 'progress.json'), JSON.stringify({ version: 1, completed: { '1.1': { at: new Date().toISOString() } }, settings: { goalValue: 4 } }));
    make();
    expect(data.progress.settings).toMatchObject({ goalValue: 4, soundEnabled: true, soundName: 'chime', volume: 70, notifyStyle: 'card', recapEnabled: true });
    expect(data.progress.state.focus).toBe(null);
  });
});
