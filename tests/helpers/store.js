// Crash-safe JSON persistence: atomic write (temp + rename) with a rolling backup and auto-recovery.
const fs = require('fs');
const path = require('path');

function readFileJSON(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * Read JSON from `file`. If it is missing, fall back to `file.bak`; if it is corrupt,
 * quarantine it as `file.corrupt-<ts>` and recover from the backup.
 * Returns { data, recovered } where data is null when nothing usable exists.
 */
function readJSON(file) {
  const bak = file + '.bak';
  try {
    return { data: readFileJSON(file), recovered: false };
  } catch (err) {
    if (err.code !== 'ENOENT') {
      try { fs.renameSync(file, `${file}.corrupt-${Date.now()}`); } catch { /* ignore */ }
    }
  }
  try {
    const data = readFileJSON(bak);
    return { data, recovered: true };
  } catch {
    return { data: null, recovered: false };
  }
}

/** Write atomically: temp file -> fsync -> rotate current to .bak -> rename temp over target. */
function writeJSON(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const json = JSON.stringify(data, null, 2);
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, json);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (fs.existsSync(file)) {
    // Only back up a file that still parses, so a bad file never overwrites a good backup.
    try {
      readFileJSON(file);
      fs.copyFileSync(file, file + '.bak');
    } catch { /* keep the previous backup */ }
  }
  fs.renameSync(tmp, file);
}

module.exports = { readJSON, writeJSON };
