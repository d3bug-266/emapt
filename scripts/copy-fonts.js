// Copies the Inter variable font from node_modules into web/ so the app works offline.
const fs = require('fs');
const path = require('path');

const src = path.join(__dirname, '..', 'node_modules', '@fontsource-variable', 'inter', 'files');
const dst = path.join(__dirname, '..', 'web', 'fonts');
fs.mkdirSync(dst, { recursive: true });

const wanted = 'inter-latin-wght-normal.woff2';
try {
  fs.copyFileSync(path.join(src, wanted), path.join(dst, 'inter.woff2'));
  console.log('Bundled Inter font.');
} catch (e) {
  console.warn('Inter font not found; the app will fall back to the system UI font.', e.message);
}
