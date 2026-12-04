// Builds the static website into public/. Deploy that folder to Firebase Hosting (or any static host).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const out = path.join(root, 'public');
const rel = (...p) => path.join(root, ...p);

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const copy = (from, to) => { fs.mkdirSync(path.dirname(path.join(out, to)), { recursive: true }); fs.copyFileSync(rel(from), path.join(out, to)); };

// the app
copy('web/styles.css', 'styles.css');
copy('web/app.js', 'app.js');
if (!fs.existsSync(rel('web/fonts/inter.woff2'))) require('./copy-fonts');
copy('web/fonts/inter.woff2', 'fonts/inter.woff2');
for (const f of ['core', 'store-core', 'scheduler-core', 'service']) copy(`shared/${f}.js`, `shared/${f}.js`);
copy('data/emapt_course_data.json', 'data/emapt_course_data.json');
copy('data/tracks.json', 'data/tracks.json');
for (const f of fs.readdirSync(rel('assets/sounds'))) copy(`assets/sounds/${f}`, `assets/sounds/${f}`);

// web shell
const version = require(rel('package.json')).version;
copy('web/web.css', 'web.css');
copy('web/web-boot.js', 'web-boot.js');
copy('web/manifest.webmanifest', 'manifest.webmanifest');
copy('web/firebase-config.js', 'firebase-config.js');
fs.writeFileSync(path.join(out, 'index.html'), fs.readFileSync(rel('web/index.html'), 'utf8').replace('__VERSION__', version));

// icons
require('./make-web-icons').write(path.join(out, 'icons'));

esbuild.buildSync({
  entryPoints: [rel('web/src/backend.js')],
  bundle: true, minify: true, format: 'iife', target: ['es2020'], outfile: path.join(out, 'backend.js'), legalComments: 'none', logLevel: 'warning',
});

// service worker: precache every file except the config (so editing it never needs a cache bust) and the worker itself
const files = [];
(function walk(d) {
  for (const n of fs.readdirSync(d)) {
    const p = path.join(d, n);
    if (fs.statSync(p).isDirectory()) walk(p); else files.push(path.relative(out, p).split(path.sep).join('/'));
  }
})(out);
const hash = crypto.createHash('sha1');
for (const f of files.sort()) hash.update(f).update(fs.readFileSync(path.join(out, f)));
const shell = ['./', ...files.filter((f) => f !== 'sw.js').map((f) => './' + f)];
const sw = fs.readFileSync(rel('web/sw.js'), 'utf8').replace('__BUILD__', hash.digest('hex').slice(0, 12)).replace('__SHELL__', JSON.stringify(shell));
fs.writeFileSync(path.join(out, 'sw.js'), sw);

const cfg = fs.readFileSync(rel('web/firebase-config.js'), 'utf8');
const placeholder = /YOUR_API_KEY|YOUR_PROJECT_ID/.test(cfg);
console.log(`Built ${files.length + 1} files into public/`);
console.log(placeholder ? 'Firebase is NOT configured yet: the site runs in this-browser-only mode. Edit web/firebase-config.js and rebuild.' : 'Firebase config found.');
