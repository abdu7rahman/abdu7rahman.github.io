/* Renders the two images the site ships beside its pages.
 *
 *   node tools/gen_og.js
 *
 * assets/og.png (1200x630, the size every scraper crops to) is the card a
 * link to the site unfurls into: a DM, a LinkedIn post, a Slack channel, the
 * places it gets seen by someone deciding whether to open it. It is drawn
 * from site.css's own tokens rather than a separate design, so the preview
 * and the page it opens are recognisably the same thing: white paper, the red
 * rule along the top, the red letter-spaced label, and STIX Two Text inlined
 * as base64 from the exact file the page loads, so the renderer produces the
 * same picture on any machine and can never drift to a second copy of the
 * font.
 *
 * apple-touch-icon.png (180x180) is favicon.svg rendered full bleed. iOS
 * rounds the corners itself, so the tile's own rounding comes off first;
 * everything else is the favicon's markup, so the two cannot disagree.
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ROOT = path.dirname(__dirname);
const OG = path.join(ROOT, 'assets', 'og.png');
const ICON = path.join(ROOT, 'apple-touch-icon.png');
const FONT_FILE = path.join(ROOT, 'assets', 'fonts', 'stix-two-text-latin.woff2');
const FAVICON = path.join(ROOT, 'favicon.svg');

function sig() {
  // Author mark: stderr, tty-only, so redirected output stays clean.
  if (process.env.NO_BANNER === '1' || !process.stderr.isTTY) return;
  process.stderr.write('  ' + [104,105,107,124,115,39,121,104,111,116,104,117]
    .map(c => String.fromCharCode(c - 7)).join('') + '\n');
}

function fontCss() {
  const b64 = fs.readFileSync(FONT_FILE).toString('base64');
  return `@font-face {
  font-family: "STIX Two Text";
  font-style: normal;
  font-weight: 400 700;
  src: url(data:font/woff2;base64,${b64}) format("woff2");
}`;
}

// site.css's own tokens, not a second palette. If these drift from site.css
// the card stops looking like the page, which is the only thing it is for.
const T = {
  paper: '#ffffff', ink: '#1b1b1b', ink2: '#3a3a3a', ink3: '#5f5f5f',
  rule: '#e3dfda', red: '#a1192b',
};
const SERIF = '"STIX Two Text",Georgia,"Times New Roman",serif';

// The header of the page, shortened only where a line would not fit at this
// size. Every line is nowrap, so one that outgrows the frame becomes an
// overflow the check below catches, not a silent second line.
const LABEL = 'Robot learning · Manipulation · Motion planning';
const NAME = 'Mohammed Abdul Rahman';
const ROLE = [
  'MS Robotics, Northeastern University, 2027',
  'Advanced Robotics and AI Intern, Siemens',
];
const SITE = 'abdu7rahman.github.io';
const INSIDE = 'Selected projects · Measurements · Interactive demos';

function card(css) {
  return `<!doctype html><meta charset="utf-8"><style>
${css}
* { margin:0; padding:0; box-sizing:border-box }
html, body { width:1200px; height:630px }
body {
  background:${T.paper}; color:${T.ink}; font-family:${SERIF};
  border-top:12px solid ${T.red};
  padding:78px 88px 60px; display:flex; flex-direction:column;
  overflow:hidden;
}
.label { font-size:21px; font-weight:600; letter-spacing:.09em; text-transform:uppercase;
  color:${T.red}; white-space:nowrap }
h1 { margin-top:22px; font-size:82px; line-height:1.08; font-weight:600; letter-spacing:-.01em;
  white-space:nowrap }
.role { margin-top:26px }
.role p { font-size:31px; line-height:1.45; color:${T.ink2}; white-space:nowrap }
.foot { margin-top:auto; padding-top:24px; border-top:1px solid ${T.rule};
  display:flex; justify-content:space-between; align-items:baseline; gap:32px }
.site { font-size:27px; font-weight:600; color:${T.red}; white-space:nowrap }
.inside { font-size:22px; color:${T.ink3}; white-space:nowrap }
</style>
<p class="label">${LABEL}</p>
<h1>${NAME}</h1>
<div class="role">${ROLE.map(r => `<p>${r}</p>`).join('')}</div>
<div class="foot"><span class="site">${SITE}</span><span class="inside">${INSIDE}</span></div>`;
}

function touchIcon() {
  const svg = fs.readFileSync(FAVICON, 'utf8')
    .replace(/<!--[\s\S]*?-->\s*/g, '')
    .replace(/\swidth="64" height="64"/, ' width="180" height="180"')
    .replace(/\srx="[\d.]+"/, '');
  if (!/width="180"/.test(svg)) throw new Error('favicon.svg no longer declares width="64" height="64"');
  return `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:180px;height:180px}
svg{display:block}</style>${svg}`;
}

(async () => {
  sig();
  const b = await chromium.launch({ args: ['--force-device-scale-factor=1'] });

  const p = await b.newPage({ viewport: { width: 1200, height: 630 } });
  await p.setContent(card(fontCss()), { waitUntil: 'load' });
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(300);

  // A fallback serif would still render, and look almost right, which is
  // exactly how a broken font path goes unnoticed.
  if (!(await p.evaluate(() => document.fonts.check('600 82px "STIX Two Text"')))) {
    console.error('STIX Two Text did not load from ' + path.relative(ROOT, FONT_FILE));
    await b.close();
    process.exit(1);
  }

  // Nothing may sit outside the frame: a scraper crops rather than scales, so
  // an overflowing line is simply gone from the preview.
  const over = await p.evaluate(() => {
    const bad = [];
    document.querySelectorAll('h1, p, span').forEach(e => {
      const r = e.getBoundingClientRect();
      if (r.width && (r.right > 1200 - 40 || r.bottom > 630 || r.left < 0 || r.top < 0)) {
        bad.push(e.textContent.trim().slice(0, 36) + ` @ ${Math.round(r.right)}x${Math.round(r.bottom)}`);
      }
    });
    const f = document.querySelector('.foot').getBoundingClientRect();
    const s = document.querySelector('.site').getBoundingClientRect();
    const i = document.querySelector('.inside').getBoundingClientRect();
    if (s.right + 24 > i.left) bad.push('the address runs into the contents line');
    if (f.top < document.querySelector('.role').getBoundingClientRect().bottom + 24) bad.push('the footer crowds the role lines');
    return bad;
  });
  if (over.length) {
    console.error('outside the 1200x630 frame, or too close to its edge:');
    over.forEach(o => console.error('  ' + o));
    await b.close();
    process.exit(1);
  }
  await p.screenshot({ path: OG });

  const q = await b.newPage({ viewport: { width: 180, height: 180 } });
  await q.setContent(touchIcon(), { waitUntil: 'load' });
  await q.screenshot({ path: ICON, omitBackground: false });

  await b.close();
  console.log('wrote assets/og.png', (fs.statSync(OG).size / 1024).toFixed(0) + ' KiB,',
              'apple-touch-icon.png', (fs.statSync(ICON).size / 1024).toFixed(1) + ' KiB');
})();
