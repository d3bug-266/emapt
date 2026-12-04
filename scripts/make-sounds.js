// Synthesises the notification sounds as 16-bit mono WAV files in assets/sounds. No dependencies.
const fs = require('fs');
const path = require('path');
const SR = 44100;

/** notes: [{ t, f, dur, decay, partials: [[ratio, gain]], gain }] */
function render(notes, totalSec) {
  const n = Math.floor(totalSec * SR);
  const buf = new Float32Array(n);
  for (const note of notes) {
    const start = Math.floor(note.t * SR);
    const len = Math.min(n - start, Math.floor(note.dur * SR));
    for (let i = 0; i < len; i++) {
      const t = i / SR;
      const attack = Math.min(1, t / 0.004);
      const env = attack * Math.exp(-note.decay * t);
      let v = 0;
      for (const [ratio, g] of note.partials) v += g * Math.sin(2 * Math.PI * note.f * ratio * t);
      buf[start + i] += v * env * (note.gain ?? 1);
    }
  }
  // normalise to a safe peak and fade the tail so there is never a click
  let peak = 0;
  for (const v of buf) peak = Math.max(peak, Math.abs(v));
  const scale = peak ? 0.85 / peak : 1;
  const fade = Math.floor(0.03 * SR);
  for (let i = 0; i < n; i++) {
    let g = scale;
    if (i > n - fade) g *= (n - i) / fade;
    buf[i] *= g;
  }
  return buf;
}

function wav(samples) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), i * 2));
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const soft = [[1, 1], [2, 0.25], [3, 0.07]];
const bellParts = [[1, 1], [2.01, 0.5], [2.76, 0.3], [4.07, 0.15], [5.4, 0.08]];
const sounds = {
  // two rising notes: friendly, clearly audible
  chime: render([
    { t: 0, f: 1046.5, dur: 1.4, decay: 3.2, partials: soft },
    { t: 0.17, f: 1568, dur: 1.3, decay: 3.2, partials: soft },
  ], 1.5),
  // single bell strike with inharmonic partials
  bell: render([{ t: 0, f: 660, dur: 2.4, decay: 2.1, partials: bellParts }], 2.4),
  // three short beeps: hard to miss
  pulse: render([0, 0.22, 0.44].map((t) => ({ t, f: 880, dur: 0.14, decay: 16, partials: [[1, 1], [2, 0.15]] })), 0.7),
  // quiet confirmation when a lecture is ticked
  tick: render([
    { t: 0, f: 1318.5, dur: 0.2, decay: 22, partials: [[1, 1], [2, 0.3]] },
    { t: 0.06, f: 1760, dur: 0.2, decay: 22, partials: [[1, 1], [2, 0.3]] },
  ], 0.3),
  // rising arpeggio for milestones and finished focus sessions
  arpeggio: render([523.25, 659.25, 783.99, 1046.5].map((f, i) => ({ t: i * 0.11, f, dur: 1.2, decay: 3.6, partials: soft })), 1.6),
};

const out = path.join(__dirname, '..', 'assets', 'sounds');
fs.mkdirSync(out, { recursive: true });
for (const [name, samples] of Object.entries(sounds)) {
  fs.writeFileSync(path.join(out, `${name}.wav`), wav(samples));
}
console.log('Sounds written to assets/sounds/:', Object.keys(sounds).join(', '));
