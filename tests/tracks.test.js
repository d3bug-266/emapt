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
const raw = require('../data/tracks.json');
const tracks = C.buildTracks(raw);
const hx = tracks.find((t) => t.id === 'hextree-android');
const mhl = tracks.find((t) => t.id === 'mhl-android');
const at = (d, h, m = 0) => new Date(2026, 2, d, h, m).getTime();

describe('bundled tracks data', () => {
  it('has 14 Hextree courses plus 1 lab, and 25 Mobile Hacking Lab labs', () => {
    const p = C.trackProgress(hx, {});
    expect(p.byType.course.total).toBe(14);
    expect(p.byType.lab.total).toBe(1);
    expect(C.trackProgress(mhl, {}).byType.lab.total).toBe(25);
  });
  it('uses unique ids across all tracks (never titles)', () => {
    const ids = tracks.flatMap((t) => t.items.map((i) => i.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(40);
  });
  it('links every Hextree item to the official https site', () => {
    hx.items.forEach((i) => expect(i.url).toMatch(/^https:\/\/app\.hextree\.io\/(courses|lab)\//));
  });
  it('gives every lab a difficulty from the known set', () => {
    mhl.items.forEach((i) => expect(['Beginner', 'Intermediate', 'Advanced']).toContain(i.difficulty));
    const count = (d) => mhl.items.filter((i) => i.difficulty === d).length;
    expect([count('Beginner'), count('Intermediate'), count('Advanced')]).toEqual([4, 13, 8]);
  });
  it('rejects malformed track files', () => {
    expect(() => C.buildTracks({})).toThrow();
    expect(() => C.buildTracks({ tracks: [{ id: 'a', items: [{ id: 'x' }, { id: 'x' }] }] })).toThrow(/Duplicate item/);
    expect(() => C.buildTracks({ tracks: [{ id: 'a', items: [{ title: 'no id' }] }] })).toThrow(/no id/);
  });
  it('drops non-https links', () => {
    const t = C.buildTracks({ tracks: [{ id: 'a', url: 'javascript:alert(1)', items: [{ id: 'x', url: 'http://evil' }] }] })[0];
    expect(t.url).toBe('');
    expect(t.items[0].url).toBe('');
  });
});

describe('track progress math', () => {
  it('counts the primary type for the headline percentage', () => {
    const st = { 'hx-first-android-app': { status: 'done' }, 'hx-android-bug-bounty': { status: 'progress', pct: 10 }, 'hx-intent-attack-surface-lab': { status: 'done' } };
    const p = C.trackProgress(hx, st);
    expect(p.primary).toMatchObject({ done: 1, total: 14, progress: 1 });
    expect(p.pct).toBeCloseTo((1 / 14) * 100, 6);
    expect(p.byType.lab.done).toBe(1);
    expect(p.complete).toBe(false);
  });
  it('reports completion when every primary item is done', () => {
    const st = Object.fromEntries(mhl.items.map((i) => [i.id, { status: 'done' }]));
    expect(C.trackProgress(mhl, st).complete).toBe(true);
  });
  it('collects activity timestamps only from completed items', () => {
    const iso = new Date(2026, 2, 5, 12).toISOString();
    const out = C.trackActivity(tracks, { 'hextree-android': { 'hx-first-android-app': { status: 'done', at: iso }, 'hx-android-bug-bounty': { status: 'progress' } } });
    expect(out).toEqual([iso]);
  });
});

describe('streak and activity with tracks', () => {
  const course = C.buildCourse(require('../data/emapt_course_data.json'));
  const day = (d) => new Date(2026, 2, d, 12).toISOString();
  it('counts a track completion as an active day', () => {
    const days = C.completionDays(course, { '1.1': { at: day(8) } }, [day(9), day(10)]);
    expect(C.computeStreak(days, '2026-03-10')).toBe(3);
  });
  it('does not mark the streak at risk when a track item was done today', () => {
    const g = { type: 'lectures', value: 2 };
    const base = { course, completed: { '1.1': { at: day(9) } }, goal: g, todayKey: '2026-03-10' };
    expect(C.nudgeContext({ ...base, extra: [] }).streakAtRisk).toBe(true);
    expect(C.nudgeContext({ ...base, extra: [day(10)] }).streakAtRisk).toBe(false);
  });
  it('recap says progress was logged when only track items were done', () => {
    const m = C.recapMessage({ lectures: 0, minutes: 0, goalMet: false, streak: 3, next: 'x', otherToday: 2 });
    expect(m.title).toBe('Progress logged today');
    expect(m.body).toContain('2 track items');
  });
  it('ignores completions from the future when checking recent activity', () => {
    const now = at(10, 14);
    expect(C.lastCompletionMs({}, [new Date(2026, 10, 1).toISOString()], now)).toBe(0);
    expect(C.lastCompletionMs({}, [new Date(2026, 2, 10, 13, 50).toISOString()], now)).toBe(new Date(2026, 2, 10, 13, 50).getTime());
  });
});

let dir, data;
const make = () => { data = new DataStore(dir, SEED).load(); };
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emapt-t-'));
  make();
});

describe('seeding your current progress', () => {
  it('starts with the four completed Hextree courses on their real dates', () => {
    const st = data.progress.tracks['hextree-android'];
    const done = Object.entries(st).filter(([, e]) => e.status === 'done').map(([id]) => id).sort();
    expect(done).toEqual(['hx-bluetooth-re-basics', 'hx-first-android-app', 'hx-research-device-setup', 'hx-reverse-android-apps']);
    expect(C.dateKey(new Date(st['hx-first-android-app'].at))).toBe('2026-11-24');
    expect(C.dateKey(new Date(st['hx-research-device-setup'].at))).toBe('2026-11-27');
    expect(C.dateKey(new Date(st['hx-reverse-android-apps'].at))).toBe('2026-11-28');
    expect(C.dateKey(new Date(st['hx-bluetooth-re-basics'].at))).toBe('2026-12-01');
    expect(st['hx-android-bug-bounty']).toMatchObject({ status: 'progress', pct: 10 });
    const p = C.trackProgress(data.allTracks()[0], st);
    expect(p.primary).toMatchObject({ done: 4, total: 14 });
  });
  it('marks the three enrolled Mobile Hacking Lab labs as in progress', () => {
    const st = data.progress.tracks['mhl-android'];
    expect(Object.keys(st).sort()).toEqual(['mhl-guess-me', 'mhl-secure-notes', 'mhl-strings']);
    Object.values(st).forEach((e) => expect(e.status).toBe('progress'));
  });
  it('seeds only once: later changes survive a restart', () => {
    data.setTrackItem('hextree-android', 'hx-first-android-app', { status: 'todo' });
    data.setTrackItem('mhl-android', 'mhl-strings', { status: 'done' });
    data.flush(); make();
    expect(data.progress.tracks['hextree-android']['hx-first-android-app']).toBeUndefined();
    expect(data.progress.tracks['mhl-android']['mhl-strings'].status).toBe('done');
  });
  it('never overwrites an existing entry when an older progress file is imported', () => {
    const exp = JSON.parse(JSON.stringify(data.exportProgress()));
    exp.progress.state.seededTracks = [];
    exp.progress.tracks['hextree-android']['hx-first-android-app'] = { status: 'progress', pct: 40 };
    data.importProgress(exp);
    expect(data.progress.tracks['hextree-android']['hx-first-android-app']).toMatchObject({ status: 'progress', pct: 40 });
  });
  it('upgrades a file saved before tracks existed without touching lecture progress', () => {
    fs.writeFileSync(path.join(dir, 'progress.json'), JSON.stringify({ version: 1, completed: { '1.1': { at: new Date().toISOString() } } }));
    make();
    expect(data.progress.completed['1.1']).toBeDefined();
    expect(data.progress.tracks['hextree-android']['hx-first-android-app'].status).toBe('done');
  });
});

describe('editing track items', () => {
  it('stamps completion time, sets 100%, and clears both when reopened', () => {
    data.setTrackItem('mhl-android', 'mhl-food-store', { status: 'done' }, at(10, 9));
    let e = data.progress.tracks['mhl-android']['mhl-food-store'];
    expect(e).toMatchObject({ status: 'done', pct: 100 });
    expect(new Date(e.at).getTime()).toBe(at(10, 9));
    data.setTrackItem('mhl-android', 'mhl-food-store', { status: 'done' }, at(11, 9)); // idempotent
    expect(data.progress.tracks['mhl-android']['mhl-food-store'].at).toBe(e.at);
    data.setTrackItem('mhl-android', 'mhl-food-store', { status: 'progress' });
    e = data.progress.tracks['mhl-android']['mhl-food-store'];
    expect(e.status).toBe('progress');
    expect(e.at).toBeUndefined();
    expect(e.pct).toBe(0);
    data.setTrackItem('mhl-android', 'mhl-food-store', { status: 'todo' });
    expect(data.progress.tracks['mhl-android']['mhl-food-store']).toBeUndefined();
  });
  it('clamps progress percentages and only applies them while in progress', () => {
    data.setTrackItem('hextree-android', 'hx-android-bug-bounty', { pct: 250 });
    expect(data.progress.tracks['hextree-android']['hx-android-bug-bounty'].pct).toBe(100);
    data.setTrackItem('hextree-android', 'hx-android-services', { pct: 50 }); // still todo: ignored
    expect(data.progress.tracks['hextree-android']['hx-android-services']).toBeUndefined();
  });
  it('keeps a note on an otherwise untouched item and removes it when emptied', () => {
    data.setTrackItem('mhl-android', 'mhl-tide-lock', { note: 'Needs frida' });
    expect(data.progress.tracks['mhl-android']['mhl-tide-lock']).toEqual({ status: 'todo', note: 'Needs frida' });
    data.setTrackItem('mhl-android', 'mhl-tide-lock', { note: '' });
    expect(data.progress.tracks['mhl-android']['mhl-tide-lock']).toBeUndefined();
  });
  it('rejects unknown tracks, items and statuses', () => {
    expect(() => data.setTrackItem('nope', 'x', { status: 'done' })).toThrow();
    expect(() => data.setTrackItem('mhl-android', 'nope', { status: 'done' })).toThrow();
    expect(() => data.setTrackItem('mhl-android', 'mhl-strings', { status: 'finished' })).toThrow();
  });
  it('lets you add a new lab and delete it, but not delete bundled ones', () => {
    const it = data.addTrackItem('mhl-android', { title: 'Brand New Lab', type: 'lab', difficulty: 'Advanced', tags: 'RCE, Kernel', url: 'https://www.mobilehackinglab.com/x' });
    expect(it.custom).toBe(true);
    expect(it.tags).toEqual(['RCE', 'Kernel']);
    expect(data.allTracks().find((t) => t.id === 'mhl-android').items).toHaveLength(26);
    data.setTrackItem('mhl-android', it.id, { status: 'done' });
    data.flush(); make();
    expect(data.allTracks().find((t) => t.id === 'mhl-android').items).toHaveLength(26);
    expect(data.progress.tracks['mhl-android'][it.id].status).toBe('done');
    data.deleteTrackItem('mhl-android', it.id);
    expect(data.allTracks().find((t) => t.id === 'mhl-android').items).toHaveLength(25);
    expect(data.progress.tracks['mhl-android'][it.id]).toBeUndefined();
    expect(() => data.deleteTrackItem('mhl-android', 'mhl-strings')).toThrow(/added/);
    expect(() => data.addTrackItem('mhl-android', { title: '  ' })).toThrow();
  });
  it('rejects non-https links on custom items and sanitises bad stored data', () => {
    const it = data.addTrackItem('mhl-android', { title: 'X', url: 'file:///etc/passwd' });
    expect(it.url).toBe('');
    fs.writeFileSync(path.join(dir, 'progress.json'), JSON.stringify({ tracks: { 'mhl-android': { 'mhl-strings': { status: 'weird', at: 'nope', pct: 'x' }, a: 5 } }, trackItems: { 'mhl-android': 'bad' } }));
    make();
    // the corrupt entry is discarded, then the one-time starting state (enrolled) applies
    expect(data.progress.tracks['mhl-android']['mhl-strings']).toEqual({ status: 'progress' });
    expect(data.progress.tracks['mhl-android'].a).toBeUndefined();
    expect(data.progress.trackItems['mhl-android']).toBeUndefined();
  });
  it('round-trips through export and import', () => {
    data.setTrackItem('mhl-android', 'mhl-food-store', { status: 'done' });
    data.addTrackItem('hextree-android', { title: 'Extra Module', type: 'course' });
    const exp = JSON.parse(JSON.stringify(data.exportProgress()));
    make();
    data.importProgress(exp);
    expect(data.progress.tracks['mhl-android']['mhl-food-store'].status).toBe('done');
    expect(data.allTracks()[0].items.some((i) => i.title === 'Extra Module')).toBe(true);
  });
});

describe('scheduler with tracks', () => {
  it('does not warn about a streak at risk when a track item was completed today', () => {
    const clock = at(10, 9);
    const shown = [];
    const sched = new Scheduler({ data, notify: (n) => shown.push(n), now: () => clock });
    data.setCompleted('1.1', true, at(9, 12));
    data.setTrackItem('mhl-android', 'mhl-food-store', { status: 'done' }, at(10, 8));
    sched.tick(); shown.length = 0;
    const c2 = at(10, 21, 40);
    const s2 = new Scheduler({ data, notify: (n) => shown.push(n), now: () => c2 });
    s2.tick();
    const r = shown.find((n) => n.kind === 'recap');
    expect(r.title).toBe('Progress logged today');
  });
});
