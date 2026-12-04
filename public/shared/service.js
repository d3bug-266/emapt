// The app's operations (everything the UI can ask for), independent of Electron and the browser.
// The desktop main process and the web adapter both wrap this, so behaviour stays identical.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core'));
  else root.AppService = factory(root.Core);
})(typeof self !== 'undefined' ? self : this, function (Core) {
  'use strict';

  /**
   * @param {{data: object, scheduler: object, meta: () => object, afterMutation?: (kind: string) => void}} deps
   * afterMutation(kind) lets the host refresh its own UI (tray, system settings, sync indicator).
   */
  function createService({ data, scheduler, meta, afterMutation = () => {} }) {
    const after = (kind) => afterMutation(kind);

    function snapshot() {
      const p = data.progress;
      return {
        course: {
          name: data.course.name,
          sections: data.course.sections.map((s) => ({
            id: s.id,
            title: s.title,
            lectures: s.lectures.map((l) => ({ id: l.id, num: l.num, title: l.title, duration: l.duration, seconds: l.seconds, sectionId: l.sectionId })),
          })),
        },
        completed: p.completed,
        notes: p.notes,
        tracks: data.allTracks(),
        trackState: p.tracks,
        labs: p.labs,
        settings: p.settings,
        ui: {
          onboarded: p.state.onboarded,
          milestonesSeen: p.state.milestonesSeen,
          pausedUntil: p.state.pausedUntil,
          focus: p.state.focus,
        },
        meta: meta(),
      };
    }

    return {
      snapshot,
      getState: () => ({ ...snapshot(), notices: data.notices.splice(0) }),
      setCompleted(id, done) {
        data.setCompleted(String(id), !!done);
        scheduler.tick();
        after('progress');
        return snapshot();
      },
      setNote(id, text) { data.setNote(String(id), text); after('progress'); return true; },
      updateSettings(patch) {
        data.updateSettings(patch || {});
        scheduler.tick();
        after('settings');
        return snapshot();
      },
      upsertLab(lab) { data.upsertLab(lab || {}); after('progress'); return snapshot(); },
      deleteLab(id) { data.deleteLab(String(id)); after('progress'); return snapshot(); },
      markOnboarded() { data.patchState({ onboarded: true }); after('progress'); return snapshot(); },
      markMilestone(m) {
        const seen = new Set(data.progress.state.milestonesSeen);
        seen.add(Number(m));
        data.patchState({ milestonesSeen: [...seen] });
        after('progress');
        return true;
      },
      sendTestNotification: () => scheduler.sendTest(),
      startFocus(id) { scheduler.startFocus(id ? String(id) : undefined); return snapshot(); },
      stopFocus() { scheduler.stopFocus(); return snapshot(); },
      pauseReminders(mode) {
        if (mode === 'hour') scheduler.pauseForOneHour();
        else if (mode === 'tomorrow') scheduler.pauseUntilTomorrow();
        else scheduler.resume();
        after('state');
        return snapshot();
      },
      setTrackItem(trackId, itemId, patch) {
        data.setTrackItem(String(trackId), String(itemId), patch || {});
        scheduler.tick();
        after('progress');
        return snapshot();
      },
      addTrackItem(trackId, item) { data.addTrackItem(String(trackId), item || {}); after('progress'); return snapshot(); },
      deleteTrackItem(trackId, itemId) { data.deleteTrackItem(String(trackId), String(itemId)); after('progress'); return snapshot(); },

      exportProgress: () => data.exportProgress(),
      importProgress(raw) {
        data.importProgress(raw);
        scheduler.tick();
        after('settings');
        return snapshot();
      },
      importCourse(raw) {
        const summary = data.importCourse(raw);
        scheduler.tick();
        after('course');
        return { summary, snapshot: snapshot() };
      },
      resetCourse() { data.resetCourseToBundled(); after('course'); return snapshot(); },
    };
  }

  return { createService };
});
