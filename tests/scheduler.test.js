import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
const require = createRequire(import.meta.url);
const { DataStore } = require('./helpers/fs-data.js');
const { Scheduler } = require('../shared/scheduler-core');
const { readJSON, writeJSON } = require('./helpers/store.js');
const C = require('../shared/core.js');

const SEED = path.join(__dirname, '..', 'data', 'emapt_course_data.json');
const at = (d, h, m = 0) => new Date(2026, 2, d, h, m).getTime();

let dir, data, clock, shown, sched;
function make(rng) {
  data = new DataStore(dir, SEED).load();
  shown = [];
  sched = new Scheduler({ data, notify: (n) => shown.push(n), now: () => clock, rng });
}
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emapt-'));
  clock = at(10, 9, 0);
  make();
});

describe('New Day notification', () => {
  it('fires immediately on launch at 9 AM, once', () => {
    sched.tick();
    expect(shown.filter((n) => n.kind === 'newday')).toHaveLength(1);
    expect(shown[0].body).toBe('Next up: 1.1 Android Architecture');
    sched.tick(); clock += 60000; sched.tick();
    expect(shown.filter((n) => n.kind === 'newday')).toHaveLength(1);
  });
  it('does not repeat after an app restart on the same day', () => {
    sched.tick();
    data.flush();
    make();
    sched.tick();
    expect(shown.filter((n) => n.kind === 'newday')).toHaveLength(0);
  });
  it('fires when the clock crosses midnight while running', () => {
    clock = at(10, 23, 59); sched.tick();
    shown.length = 0;
    clock = at(11, 0, 0); sched.tick();
    expect(shown.filter((n) => n.kind === 'newday')).toHaveLength(1);
  });
  it('fires once after resume from a multi-day sleep', () => {
    sched.tick(); shown.length = 0;
    clock = at(14, 8, 0); sched.tick(); sched.tick();
    expect(shown.filter((n) => n.kind === 'newday')).toHaveLength(1);
  });
  it('is held while paused and fires when the pause ends', () => {
    sched.pauseUntilTomorrow();
    sched.tick();
    expect(shown).toHaveLength(0);
    clock = at(11, 0, 1); sched.tick();
    expect(shown.filter((n) => n.kind === 'newday')).toHaveLength(1);
  });
  it('is silent when disabled and not replayed when re-enabled the same day', () => {
    data.updateSettings({ remindersEnabled: false });
    sched.tick();
    data.updateSettings({ remindersEnabled: true });
    sched.tick();
    expect(shown.filter((n) => n.kind === 'newday')).toHaveLength(0);
  });
});

describe('random nudges', () => {
  it('persists the schedule and does not reshuffle on restart', () => {
    clock = at(10, 0, 5);
    sched.tick();
    const first = JSON.stringify(data.progress.state.schedule.items);
    data.flush();
    make();
    sched.tick();
    expect(JSON.stringify(data.progress.state.schedule.items)).toBe(first);
  });
  it('plans N nudges within active hours with the minimum gap', () => {
    clock = at(10, 0, 5);
    sched.tick();
    const items = data.progress.state.schedule.items;
    expect(items).toHaveLength(3);
    items.forEach((i) => {
      expect(C.inActiveHours(i.at, 600, 1380) || i.at === at(10, 23)).toBe(true);
    });
    for (let k = 1; k < items.length; k++) expect(items[k].at - items[k - 1].at).toBeGreaterThanOrEqual(90 * 60000);
  });
  it('regenerates for the new day', () => {
    clock = at(10, 0, 5); sched.tick();
    const d1 = data.progress.state.schedule.date;
    clock = at(11, 0, 5); sched.tick();
    expect(data.progress.state.schedule.date).not.toBe(d1);
  });
  it('fires a due nudge once, then never again', () => {
    clock = at(10, 0, 5); sched.tick();
    shown.length = 0;
    data.progress.state.schedule.items = [{ at: at(10, 12), fired: false }];
    clock = at(10, 12, 1); sched.tick(); sched.tick();
    expect(shown.filter((n) => n.kind === 'nudge')).toHaveLength(1);
    make(); clock = at(10, 12, 2); sched.tick();
    expect(shown.filter((n) => n.kind === 'nudge')).toHaveLength(0);
  });
  it('skips when today\'s goal is met', () => {
    clock = at(10, 0, 5); sched.tick(); shown.length = 0;
    data.updateSettings({ goalValue: 1 });
    data.setCompleted('1.1', true, at(10, 9));
    data.progress.state.schedule.items = [{ at: at(10, 14), fired: false }];
    clock = at(10, 14, 1); sched.tick();
    expect(shown.filter((n) => n.kind === 'nudge')).toHaveLength(0);
    expect(data.progress.state.schedule.items[0].fired).toBe(true);
  });
  it('skips within 30 minutes of a completion', () => {
    clock = at(10, 0, 5); sched.tick(); shown.length = 0;
    data.setCompleted('1.1', true, at(10, 13, 50));
    data.progress.state.schedule.items = [{ at: at(10, 14), fired: false }];
    clock = at(10, 14, 1); sched.tick();
    expect(shown.filter((n) => n.kind === 'nudge')).toHaveLength(0);
  });
  it('drops stale nudges after a long sleep', () => {
    clock = at(10, 0, 5); sched.tick(); shown.length = 0;
    data.progress.state.schedule.items = [{ at: at(10, 11), fired: false }];
    clock = at(10, 18); sched.tick();
    expect(shown.filter((n) => n.kind === 'nudge')).toHaveLength(0);
  });
  it('does not fire while paused or snoozed', () => {
    clock = at(10, 0, 5); sched.tick(); shown.length = 0;
    data.progress.state.schedule.items = [{ at: at(10, 12), fired: false }];
    clock = at(10, 11, 45);
    sched.pauseForOneHour();
    clock = at(10, 12, 1); sched.tick();
    expect(shown.filter((n) => n.kind === 'nudge')).toHaveLength(0);
  });
  it('snooze re-fires an hour later', () => {
    clock = at(10, 12); sched.tick(); shown.length = 0;
    sched.snooze();
    clock = at(10, 12, 30); sched.tick();
    expect(shown.filter((n) => n.kind === 'nudge')).toHaveLength(0);
    clock = at(10, 13, 1); sched.tick();
    expect(shown.filter((n) => n.kind === 'nudge')).toHaveLength(1);
  });
  it('never repeats the same message twice in a row', () => {
    clock = at(10, 12); sched.tick();
    let last = null;
    for (let i = 0; i < 200; i++) {
      const msg = sched.fireNudge({ type: 'lectures', value: 5 }, sched.todayKey());
      expect(msg).not.toBe(last);
      last = msg;
    }
  });
  it('test notification always sends', () => {
    sched.tick(); shown.length = 0;
    sched.sendTest();
    expect(shown).toHaveLength(1);
    expect(shown[0].kind).toBe('test');
  });
});

describe('persistence and recovery', () => {
  it('keeps progress separate from course data and survives a course import', () => {
    data.setCompleted('1.1', true);
    const raw = JSON.parse(fs.readFileSync(SEED, 'utf8'));
    raw.sections[0].lectures = raw.sections[0].lectures.slice(1); // drop 1.1
    const r = data.importCourse(raw);
    expect(r.orphaned).toBe(1);
    expect(data.progress.completed['1.1']).toBeDefined();
    expect(fs.existsSync(path.join(dir, 'progress.json'))).toBe(true);
  });
  it('rejects a bad course file without touching the current one', () => {
    expect(() => data.importCourse({ sections: [] })).toThrow();
    expect(data.course.lectures).toHaveLength(73);
  });
  it('recovers from a corrupt progress file using the backup', () => {
    data.setCompleted('1.1', true);
    data.setCompleted('1.2', true); // second write rotates the first into .bak
    fs.writeFileSync(path.join(dir, 'progress.json'), '{ not json');
    make();
    expect(data.notices.length).toBe(1);
    expect(data.progress.completed['1.1']).toBeDefined();
  });
  it('starts clean when the file is missing and there is no backup', () => {
    make();
    expect(Object.keys(data.progress.completed)).toHaveLength(0);
  });
  it('writes atomically with no leftover temp file', () => {
    const f = path.join(dir, 'x.json');
    writeJSON(f, { a: 1 }); writeJSON(f, { a: 2 });
    expect(readJSON(f).data).toEqual({ a: 2 });
    expect(JSON.parse(fs.readFileSync(f + '.bak', 'utf8'))).toEqual({ a: 1 });
    expect(fs.existsSync(f + '.tmp')).toBe(false);
  });
  it('round-trips export and import', () => {
    data.setCompleted('2.4', true);
    data.upsertLab({ title: 'Lab A', type: 'Lab', status: 'Solved' });
    const exp = JSON.parse(JSON.stringify(data.exportProgress()));
    make();
    data.importProgress(exp);
    expect(data.progress.completed['2.4']).toBeDefined();
    expect(data.progress.labs[0].status).toBe('Solved');
  });
  it('validates settings', () => {
    const s = data.updateSettings({ goalValue: -5, nudgesPerDay: 99, activeStart: '23:00', activeEnd: '10:00', theme: 'neon' });
    expect(s.goalValue).toBe(1);
    expect(s.nudgesPerDay).toBe(12);
    expect(s.activeStart).toBe('10:00');
    expect(s.theme).toBe('system');
  });
});
