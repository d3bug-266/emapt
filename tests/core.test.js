import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const C = require('../shared/core.js');
const raw = require('../data/emapt_course_data.json');

const course = C.buildCourse(raw);
const local = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const iso = (y, mo, d, h = 12, mi = 0) => new Date(y, mo - 1, d, h, mi).toISOString();

describe('duration parsing', () => {
  it('parses MM:SS', () => expect(C.parseDuration('30:11')).toBe(1811));
  it('parses minutes above 59', () => expect(C.parseDuration('59:02')).toBe(3542));
  it('parses leading zeros', () => expect(C.parseDuration('07:25')).toBe(445));
  it('parses H:MM:SS', () => expect(C.parseDuration('1:02:03')).toBe(3723));
  it('rejects garbage', () => {
    expect(() => C.parseDuration('abc')).toThrow();
    expect(() => C.parseDuration('10:75')).toThrow();
    expect(() => C.parseDuration(null)).toThrow();
  });
  it('formats hours and minutes', () => {
    expect(C.formatHM(108667)).toBe('30h 11m');
    expect(C.formatHM(0)).toBe('0m');
    expect(C.formatHM(1500)).toBe('25m');
  });
});

describe('course data', () => {
  it('loads 73 lectures in 3 sections with computed totals', () => {
    expect(course.sections).toHaveLength(3);
    expect(course.lectures).toHaveLength(73);
    expect(C.formatHM(course.totalSeconds)).toBe('30h 11m');
  });
  it('ignores the declared total_seconds field', () => {
    const bad = JSON.parse(JSON.stringify(raw));
    bad.sections[0].total_seconds = 1;
    bad.total_duration = '1h 0m';
    expect(C.buildCourse(bad).totalSeconds).toBe(course.totalSeconds);
  });
  it('keys lectures by num even when titles repeat', () => {
    const titles = course.lectures.map((l) => l.title);
    expect(new Set(titles).size).toBeLessThan(titles.length);
    expect(new Set(course.lectures.map((l) => l.id)).size).toBe(73);
    const smali = course.lectures.filter((l) => l.title === 'Smali Code').map((l) => l.id);
    expect(smali).toEqual(['2.4', '2.5', '2.6', '2.7']);
  });
  it('completing one duplicate-title lecture leaves the others untouched', () => {
    const p = C.computeProgress(course, { '2.4': { at: iso(2026, 1, 1) } });
    expect(p.doneCount).toBe(1);
    expect(C.nextLecture(course, { '2.4': {} }).id).toBe('1.1');
  });
  it('rejects duplicate nums', () => {
    const dup = { sections: [{ id: 1, title: 'a', lectures: [{ num: '1.1', title: 'x', duration: '01:00' }, { num: '1.1', title: 'y', duration: '01:00' }] }] };
    expect(() => C.buildCourse(dup)).toThrow(/Duplicate/);
  });
  it('rejects empty or malformed input', () => {
    expect(() => C.buildCourse({})).toThrow();
    expect(() => C.buildCourse(null)).toThrow();
  });
});

describe('progress math', () => {
  it('weights percentage by watch time', () => {
    const p = C.computeProgress(course, { '3.29': { at: iso(2026, 1, 1) } });
    expect(p.doneSeconds).toBe(C.parseDuration('22:49'));
    expect(p.pct).toBeCloseTo((1369 / course.totalSeconds) * 100, 6);
    expect(p.sections[2].doneCount).toBe(1);
  });
  it('flags a completed section', () => {
    const all = Object.fromEntries(course.sections[1].lectures.map((l) => [l.id, { at: iso(2026, 1, 1) }]));
    const p = C.computeProgress(course, all);
    expect(p.sections[1].complete).toBe(true);
    expect(p.sections[0].complete).toBe(false);
  });
  it('detects milestones once', () => {
    expect(C.crossedMilestone(20, 26, [])).toBe(25);
    expect(C.crossedMilestone(20, 26, [25])).toBe(null);
    expect(C.crossedMilestone(20, 80, [])).toBe(75);
    expect(C.crossedMilestone(26, 24, [])).toBe(null);
  });
});

describe('streak', () => {
  it('counts consecutive days', () => {
    expect(C.computeStreak(['2026-03-01', '2026-03-02', '2026-03-03'], '2026-03-03')).toBe(3);
  });
  it('stays alive through today if yesterday was active', () => {
    expect(C.computeStreak(['2026-03-01', '2026-03-02'], '2026-03-03')).toBe(2);
  });
  it('breaks after a missed day', () => {
    expect(C.computeStreak(['2026-03-01'], '2026-03-03')).toBe(0);
    expect(C.computeStreak(['2026-03-01', '2026-03-03'], '2026-03-03')).toBe(1);
  });
  it('crosses midnight and month boundaries by local date', () => {
    // 23:50 on Feb 28 and 00:10 on Mar 1 are two different local days.
    const completed = {
      '1.1': { at: iso(2026, 2, 28, 23, 50) },
      '1.2': { at: iso(2026, 3, 1, 0, 10) },
    };
    const days = C.completionDays(course, completed);
    expect([...days].sort()).toEqual(['2026-02-28', '2026-03-01']);
    expect(C.computeStreak(days, '2026-03-01')).toBe(2);
  });
  it('is stable across a DST change', () => {
    expect(C.addDays('2026-03-28', 2)).toBe('2026-03-30');
    expect(C.addDays('2026-10-24', 2)).toBe('2026-10-26');
    expect(C.daysBetween('2026-03-28', '2026-03-30')).toBe(2);
  });
});

describe('pace and estimates', () => {
  it('returns nodata without activity', () => {
    expect(C.estimateFinish(10000, C.averageDailySeconds(course, {}, '2026-03-10'), '2026-03-10').status).toBe('nodata');
  });
  it('averages from the first active day in the window', () => {
    const completed = { '1.1': { at: iso(2026, 3, 8) }, '1.2': { at: iso(2026, 3, 10) } };
    const avg = C.averageDailySeconds(course, completed, '2026-03-10');
    expect(avg).toBeCloseTo((1811 + 1469) / 3, 6);
  });
  it('projects a finish date', () => {
    const e = C.estimateFinish(36000, 3600, '2026-03-10');
    expect(e).toMatchObject({ status: 'ok', days: 10, date: '2026-03-20' });
    expect(C.estimateFinish(0, 100, '2026-03-10').status).toBe('done');
  });
  it('evaluates goals in both modes', () => {
    expect(C.goalProgress({ type: 'lectures', value: 2 }, { lectures: 1, seconds: 3000 })).toMatchObject({ done: 1, met: false });
    expect(C.goalProgress({ type: 'minutes', value: 45 }, { lectures: 1, seconds: 3000 })).toMatchObject({ done: 50, met: true });
  });
});

describe('missed-midnight New Day logic', () => {
  it('shows on first ever launch', () => expect(C.shouldShowNewDay(null, '2026-03-10')).toBe(true));
  it('shows after midnight when last date is yesterday', () => expect(C.shouldShowNewDay('2026-03-09', '2026-03-10')).toBe(true));
  it('shows after several days away', () => expect(C.shouldShowNewDay('2026-03-01', '2026-03-10')).toBe(true));
  it('never shows twice on the same day', () => expect(C.shouldShowNewDay('2026-03-10', '2026-03-10')).toBe(false));
  it('does not show if the clock moved backwards', () => expect(C.shouldShowNewDay('2026-03-10', '2026-03-09')).toBe(false));
  it('PC turned on at 9 AM fires once, then not again', () => {
    let last = '2026-03-09';
    const today = C.dateKey(new Date(2026, 2, 10, 9, 0));
    expect(C.shouldShowNewDay(last, today)).toBe(true);
    last = today;
    expect(C.shouldShowNewDay(last, C.dateKey(new Date(2026, 2, 10, 9, 5)))).toBe(false);
  });
  it('treats corrupt stored values as never notified', () => expect(C.shouldShowNewDay('garbage', '2026-03-10')).toBe(true));
});

describe('random schedule', () => {
  const base = { dateKey: '2026-03-10', startMin: 600, endMin: 1380, count: 3, minGapMin: 90 };
  const rngs = [() => 0, () => 0.999999, Math.random, () => 0.5];

  it('stays inside active hours and respects the minimum gap (many random runs)', () => {
    for (let run = 0; run < 500; run++) {
      const s = C.generateSchedule(base);
      expect(s).toHaveLength(3);
      for (const t of s) {
        expect(t).toBeGreaterThanOrEqual(C.atMinutes(base.dateKey, 600));
        expect(t).toBeLessThanOrEqual(C.atMinutes(base.dateKey, 1380));
      }
      for (let i = 1; i < s.length; i++) expect(s[i] - s[i - 1]).toBeGreaterThanOrEqual(90 * 60000);
    }
  });
  it('holds at extreme random values', () => {
    for (const rng of rngs) {
      const s = C.generateSchedule(base, rng);
      for (let i = 1; i < s.length; i++) expect(s[i] - s[i - 1]).toBeGreaterThanOrEqual(90 * 60000);
      expect(s[s.length - 1]).toBeLessThanOrEqual(C.atMinutes(base.dateKey, 1380));
    }
  });
  it('schedules fewer when the window cannot fit the gap', () => {
    const s = C.generateSchedule({ ...base, startMin: 600, endMin: 780, count: 5, minGapMin: 90 });
    expect(s.length).toBe(3);
    for (let i = 1; i < s.length; i++) expect(s[i] - s[i - 1]).toBeGreaterThanOrEqual(90 * 60000);
  });
  it('only schedules in the future when notBefore is given', () => {
    const now = C.atMinutes(base.dateKey, 20 * 60);
    const s = C.generateSchedule({ ...base, notBeforeMs: now });
    expect(s.length).toBeGreaterThan(0);
    s.forEach((t) => expect(t).toBeGreaterThanOrEqual(now));
  });
  it('returns nothing for empty windows or zero count', () => {
    expect(C.generateSchedule({ ...base, count: 0 })).toEqual([]);
    expect(C.generateSchedule({ ...base, notBeforeMs: C.atMinutes(base.dateKey, 1400) })).toEqual([]);
  });
});

describe('nudge due logic and skip rules', () => {
  const t = (h, m = 0) => local(2026, 3, 10, h, m);
  it('fires only the newest overdue nudge and marks all handled', () => {
    const items = [{ at: t(10), fired: false }, { at: t(12), fired: false }, { at: t(15), fired: false }];
    const r = C.dueNudges(items, t(12, 30));
    expect(r.fireIndex).toBe(1);
    expect(r.markIndices).toEqual([0, 1]);
  });
  it('drops stale nudges after a long sleep but marks them handled', () => {
    const r = C.dueNudges([{ at: t(10), fired: false }], t(16));
    expect(r.fireIndex).toBe(null);
    expect(r.markIndices).toEqual([0]);
  });
  it('never refires already-fired entries', () => {
    expect(C.dueNudges([{ at: t(10), fired: true }], t(10, 5))).toEqual({ fireIndex: null, markIndices: [] });
  });
  const ok = { goalMet: false, courseComplete: false, lastCompletionMs: 0, nowMs: t(14), recentMs: 30 * 60000, inActive: true };
  it('skips when the goal is met', () => expect(C.nudgeSkipReason({ ...ok, goalMet: true })).toBe('goal-met'));
  it('skips within 30 minutes of a completion', () => {
    expect(C.nudgeSkipReason({ ...ok, lastCompletionMs: t(13, 45) })).toBe('recent-completion');
    expect(C.nudgeSkipReason({ ...ok, lastCompletionMs: t(13, 20) })).toBe(null);
  });
  it('skips outside active hours and when the course is done', () => {
    expect(C.nudgeSkipReason({ ...ok, inActive: false })).toBe('outside-active-hours');
    expect(C.nudgeSkipReason({ ...ok, courseComplete: true })).toBe('course-complete');
  });
  it('detects active hours', () => {
    expect(C.inActiveHours(t(10), 600, 1380)).toBe(true);
    expect(C.inActiveHours(t(9, 59), 600, 1380)).toBe(false);
    expect(C.inActiveHours(t(23), 600, 1380)).toBe(false);
  });
});

describe('message rotation', () => {
  it('has at least 12 messages', () => expect(C.NUDGE_MESSAGES.length).toBeGreaterThanOrEqual(12));
  it('never repeats the previous message', () => {
    const ctx = C.nudgeContext({ course, completed: {}, goal: { type: 'lectures', value: 1 }, todayKey: '2026-03-10' });
    const eligible = C.eligibleMessageIndexes(ctx);
    let last = -1;
    for (let i = 0; i < 2000; i++) {
      const idx = C.pickMessageIndex(eligible, last);
      expect(idx).not.toBe(last);
      last = idx;
    }
  });
  it('fills in placeholders and leaves none unresolved', () => {
    const completed = { '1.1': { at: iso(2026, 3, 9) } };
    const ctx = C.nudgeContext({ course, completed, goal: { type: 'lectures', value: 2 }, todayKey: '2026-03-10' });
    C.eligibleMessageIndexes(ctx).forEach((i) => {
      const text = C.renderMessage(i, ctx);
      expect(text).not.toMatch(/[{}]/);
      expect(text.length).toBeGreaterThan(5);
    });
    expect(C.renderMessage(0, ctx)).toBe("Let's continue. 1.2 Android Security Features is up next.");
  });
  it('only uses streak messages when the streak is at risk', () => {
    const ctx = C.nudgeContext({ course, completed: {}, goal: { type: 'lectures', value: 1 }, todayKey: '2026-03-10' });
    expect(ctx.streakAtRisk).toBe(false);
    const idx = C.eligibleMessageIndexes(ctx);
    idx.forEach((i) => expect(C.NUDGE_MESSAGES[i].needs).not.toBe('streakAtRisk'));
  });
});
