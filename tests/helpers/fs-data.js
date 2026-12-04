// Desktop data layer: the shared store backed by files in the app's userData folder.
const fs = require('fs');
const path = require('path');
const { readJSON, writeJSON } = require('./store');
const SC = require('../../shared/store-core');

function makeFsIO(dir, bundledCoursePath, bundledTracksPath) {
  const courseFile = path.join(dir, 'course.json');
  const progressFile = path.join(dir, 'progress.json');
  const tracksPath = bundledTracksPath || path.join(path.dirname(bundledCoursePath), 'tracks.json');
  return {
    readCourseOverride: () => readJSON(courseFile).data,
    writeCourseOverride: (raw) => writeJSON(courseFile, raw),
    clearCourseOverride: () => {
      try { fs.unlinkSync(courseFile); } catch { /* ignore */ }
      try { fs.unlinkSync(courseFile + '.bak'); } catch { /* ignore */ }
    },
    readBundledCourse: () => JSON.parse(fs.readFileSync(bundledCoursePath, 'utf8')),
    readBundledTracks: () => JSON.parse(fs.readFileSync(tracksPath, 'utf8')),
    readProgress: () => readJSON(progressFile),
    writeProgress: (p) => writeJSON(progressFile, p),
  };
}

class DataStore extends SC.DataStoreCore {
  constructor(userDataDir, bundledCoursePath, bundledTracksPath) {
    super(makeFsIO(userDataDir, bundledCoursePath, bundledTracksPath));
    this.dir = userDataDir;
  }
}

module.exports = { ...SC, DataStore };
