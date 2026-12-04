import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
const { DataStore } = require('./helpers/fs-data');
const { Scheduler } = require('../shared/scheduler-core');
const { createService } = require('../shared/service');

function make() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-'));
  const data = new DataStore(dir, path.join(__dirname, '../data/emapt_course_data.json'));
  data.load();
  const sent = [];
  const scheduler = new Scheduler({ data, notify: (n) => sent.push(n) });
  const kinds = [];
  const svc = createService({ data, scheduler, meta: () => ({ v: 1 }), afterMutation: (k) => kinds.push(k) });
  const ids = data.course.sections.flatMap((x) => x.lectures.map((l) => l.id));
  return { svc, data, kinds, ids };
}

describe('service', () => {
  it('snapshot has course, settings and meta', () => {
    const { svc } = make();
    const s = svc.getState();
    expect(s.course.sections).toHaveLength(3);
    expect(s.meta.v).toBe(1);
    expect(Array.isArray(s.notices)).toBe(true);
  });
  it('setCompleted updates snapshot and notifies host', () => {
    const { svc, kinds, ids } = make();
    const s = svc.setCompleted(ids[0], true);
    expect(Object.keys(s.completed)).toContain(ids[0]);
    expect(kinds).toContain('progress');
    expect(Object.keys(svc.setCompleted(ids[0], false).completed)).not.toContain(ids[0]);
  });
  it('markMilestone is idempotent', () => {
    const { svc } = make();
    svc.markMilestone(25); svc.markMilestone(25);
    expect(svc.snapshot().ui.milestonesSeen.filter((x) => x === 25)).toHaveLength(1);
  });
  it('settings changes flag settings kind', () => {
    const { svc, kinds } = make();
    svc.updateSettings({ goalValue: 3 });
    expect(kinds).toContain('settings');
    expect(svc.snapshot().settings.goalValue).toBe(3);
  });
  it('applyRemote replaces synced fields but keeps device state', () => {
    const { svc, data, ids } = make();
    svc.setCompleted(ids[0], true);
    const remote = JSON.parse(JSON.stringify(data.progress));
    remote.completed = { [ids[1]]: { at: new Date().toISOString() } };
    data.progress.state.lastNewDayNotifiedDate = '2020-01-01';
    expect(data.applyRemote(remote)).toBe(true);
    expect(Object.keys(data.progress.completed)).toEqual([ids[1]]);
    expect(data.progress.state.lastNewDayNotifiedDate).toBe('2020-01-01');
  });
});

describe('mergeRemote', () => {
  it('unions completions, keeps earliest time, most advanced track status, unions labs', () => {
    const { data, ids } = make();
    data.setCompleted(ids[0], true);
    const mine = JSON.parse(JSON.stringify(data.progress));
    const remote = JSON.parse(JSON.stringify(mine));
    remote.completed = { [ids[1]]: { at: '2026-01-01T10:00:00.000Z' }, [ids[0]]: { at: '2020-01-01T00:00:00.000Z' } };
    remote.labs = [{ id: 'lab-x', title: 'Remote lab', type: 'Lab', status: 'Todo' }];
    const firstTrack = Object.keys(data.progress.tracks)[0];
    remote.tracks = { 'hextree-android': { 'ht-zzz': { status: 'done', at: '2026-01-01T10:00:00.000Z' } } };
    expect(data.mergeRemote(remote)).toBe(true);
    expect(Object.keys(data.progress.completed).sort()).toEqual([ids[0], ids[1]].sort());
    expect(data.progress.completed[ids[0]].at).toBe('2020-01-01T00:00:00.000Z');
    expect(data.progress.labs.some((l) => l.id === 'lab-x')).toBe(true);
    expect(data.progress.tracks['hextree-android']['ht-zzz'].status).toBe('done');
    expect(data.mergeRemote(remote)).toBe(false); // idempotent
    void firstTrack;
  });
  it('never downgrades a track item', () => {
    const { data } = make();
    const tid = Object.keys(data.progress.tracks).find((t) => Object.values(data.progress.tracks[t]).some((e) => e.status === 'done'));
    const iid = Object.keys(data.progress.tracks[tid]).find((i) => data.progress.tracks[tid][i].status === 'done');
    const remote = JSON.parse(JSON.stringify(data.progress));
    remote.tracks[tid][iid] = { status: 'progress', pct: 10 };
    data.mergeRemote(remote);
    expect(data.progress.tracks[tid][iid].status).toBe('done');
  });
});
