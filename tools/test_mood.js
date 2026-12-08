/* Mood recognition, end to end except the model.

   Builds the deployed site twice with tools/build_site.mjs: once with the
   stand-in kit in tools/fixtures/mood-kit-stand-in (the real kit and model
   cannot be in this repository), once with no kit. Then drives a real browser
   through the first and checks what mood/entry.js does with a reading, where it
   refuses to start, and that no reading reaches analytics. The second must be
   the site exactly as it is.

   Needs esbuild where tools/build_site.mjs can import it:
     npm i --no-save esbuild@0.24.0
*/
const { chromium } = require('/opt/node22/lib/node_modules/playwright');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.dirname(__dirname);
const KIT = path.join(__dirname, 'fixtures', 'mood-kit-stand-in');
const TYPES = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css',
                '.svg':'image/svg+xml', '.png':'image/png', '.pdf':'application/pdf' };
const ENDPOINT = 'https://collector.test/e';

let pass = 0, fail = 0;
const ok = (n, c, d='') => c ? (pass++, console.log('  PASS  '+n))
                             : (fail++, console.log('  FAIL  '+n+(d?'  <- '+d:'')));

function sig() {
  // Author mark: stderr, tty-only, so redirected output stays clean.
  if (process.env.NO_BANNER === '1' || !process.stderr.isTTY) return;
  process.stderr.write('  ' + [104,105,107,124,115,39,121,104,111,116,104,117]
    .map(c => String.fromCharCode(c - 7)).join('') + '\n');
}

function serve(dir) {
  return http.createServer((rq, rs) => {
    const rel = decodeURIComponent(rq.url.split('?')[0]).replace(/^\/+/, '') || 'index.html';
    fs.readFile(path.join(dir, rel), (e, b) => {
      if (e) { rs.writeHead(404); return rs.end(); }
      let body = b;
      if (rel.endsWith('.html')) body = Buffer.from(String(b).replace(/data-analytics="[^"]*"/, 'data-analytics="' + ENDPOINT + '"'));
      rs.writeHead(200, { 'Content-Type': TYPES[path.extname(rel)] || 'application/octet-stream' });
      rs.end(body);
    });
  });
}

(async () => {
  sig();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mood-'));
  const WITH = path.join(tmp, 'with'), WITHOUT = path.join(tmp, 'without');

  console.log('A. the build');
  execFileSync('node', [path.join(__dirname, 'build_site.mjs'), WITHOUT, '--kit', path.join(tmp, 'no-kit')], { stdio: 'pipe' });
  ok('without a kit there is no mood.js', !fs.existsSync(path.join(WITHOUT, 'mood.js')));
  for (const p of ['index.html', 'demo.html']) {
    ok('without a kit ' + p + ' is the repository\'s, byte for byte',
      fs.readFileSync(path.join(WITHOUT, p), 'utf8') === fs.readFileSync(path.join(ROOT, p), 'utf8'));
  }
  ok('the kit and the build output are not copied into the site',
    !fs.existsSync(path.join(WITHOUT, '.mood-kit')) && !fs.existsSync(path.join(WITHOUT, '.git')) && !fs.existsSync(path.join(WITHOUT, '.github')));
  const log = String(execFileSync('node', [path.join(__dirname, 'build_site.mjs'), WITH, '--kit', KIT], { stdio: 'pipe' }));
  ok('with a kit it finds the reader and the model', /reader\.ts \+ MoodRecognition\.json/.test(log), log.trim());
  const js = fs.readFileSync(path.join(WITH, 'mood.js'), 'utf8');
  ok('the bundle keeps the kit\'s notices in its header', /Libraries\.dev Model License/.test(js) && /Copyright \(c\) 2026/.test(js));
  for (const p of ['index.html', 'demo.html']) {
    ok(p + ' loads mood.js, stamped', /<script src="mood\.js\?v=[0-9a-f]{8}" defer><\/script>\n<\/body>/.test(fs.readFileSync(path.join(WITH, p), 'utf8')));
  }

  const srv = serve(WITH);
  await new Promise(r => srv.listen(0, r));
  const BASE = 'http://localhost:' + srv.address().port;
  const br = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', args: ['--no-sandbox'] });

  async function open(ctxOpts, page, route) {
    const c = await br.newContext(Object.assign({ viewport: { width: 1440, height: 900 } }, ctxOpts));
    const p = await c.newPage();
    const sent = [], errors = [];
    await c.route(ENDPOINT, rt => { sent.push(rt.request().postData() || ''); rt.fulfill({ status: 204 }); });
    await c.route(/abacus|workers\.dev/, rt => rt.fulfill({ status: 204 }));
    if (route) await route(c);
    p.on('pageerror', e => errors.push(e.message));
    await p.goto(BASE + page);
    await p.waitForTimeout(400);
    return { c, p, sent, errors };
  }
  const read = (p, r) => p.evaluate(r => window.dispatchEvent(new CustomEvent('mood:stand-in', { detail: r })), r);
  const cardUp = p => p.$eval('.nudge--mood', n => n.classList.contains('is-up')).catch(() => false);
  const cardText = p => p.$eval('.nudge--mood .nudge__p', n => n.textContent.trim()).catch(() => '');

  console.log('\nB. a reader in Berkeley, with a mouse');
  {
    const { c, p, sent, errors } = await open({ timezoneId: 'America/Los_Angeles' }, '/');
    const s = await p.evaluate(() => window.__moodStandIn);
    ok('the reader starts', s && s.started === true, JSON.stringify(s));
    ok('with the usual pace kept in memory, not localStorage', s && s.baselineKey === null, JSON.stringify(s));
    ok('the footer says it is running', /Mood recognition/.test(await p.$eval('.foot__mood', n => n.textContent).catch(() => '')));
    ok('no card before any reading', !(await cardUp(p)));

    await read(p, { mood: 'lost', reaction: 0.8 });
    await p.waitForTimeout(500);
    ok('lost: the card comes up', await cardUp(p));
    ok('and says what it is for', /Looking for something/.test(await cardText(p)), await cardText(p));
    const links = await p.$$eval('.nudge--mood a', as => as.map(a => a.getAttribute('href')));
    ok('with the way out: work, robots, résumé, email',
      links.length === 4 && links[0] === '#work' && links[1] === 'demo.html' && links[2] === 'Resume.pdf' && /^mailto:/.test(links[3]), links.join(' '));
    ok('and is ignored by the reader', await p.$eval('.nudge--mood', n => n.hasAttribute('data-mood-ignore')));

    await read(p, { mood: null, reaction: 0.1 });
    await p.waitForTimeout(1500);
    ok('a calm reading does not drop it at once', await cardUp(p));
    await p.waitForTimeout(3200);
    ok('four seconds of calm does', !(await cardUp(p)));

    await read(p, { mood: 'confused', reaction: 0.2 });
    await p.waitForTimeout(400);
    ok('below 0.30 nothing comes up', !(await cardUp(p)));

    await read(p, { mood: 'confused', reaction: 0.7 });
    await p.waitForTimeout(400);
    ok('confused: it comes up with its own line', await cardUp(p) && /Not sure where to go/.test(await cardText(p)), await cardText(p));
    await p.click('.nudge--mood button');
    await p.waitForTimeout(400);
    ok('"Not now" puts it away', !(await cardUp(p)));
    await read(p, { mood: 'frustrated', reaction: 0.9 });
    await p.waitForTimeout(400);
    ok('and it stays away after another reading', !(await cardUp(p)));

    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForTimeout(1600);
    const words = /lost|confused|frustrated|mood|reaction/i;
    ok('analytics sent something to compare against', sent.length > 0, String(sent.length));
    ok('and none of it carries a reading', !sent.some(b => words.test(b)), sent.filter(b => words.test(b)).join(' | ').slice(0, 200));
    ok('nothing in localStorage from it', await p.evaluate(() => Object.keys(localStorage).filter(k => /mood/i.test(k)).length === 0));
    ok('no page errors', errors.length === 0, errors.join(' | '));
    await c.close();
  }

  console.log('\nC. where it does not start');
  for (const tz of ['Europe/Berlin', 'Europe/Dublin', 'Atlantic/Canary', 'Asia/Nicosia']) {
    const { c, p } = await open({ timezoneId: tz }, '/');
    const s = await p.evaluate(() => window.__moodStandIn || null);
    const note = await p.$('.foot__mood');
    ok(tz + ': no reader, no footer line', !s && !note, JSON.stringify(s));
    await c.close();
  }
  {
    const { c, p } = await open({ timezoneId: 'America/New_York', hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } }, '/');
    ok('a touch screen: no reader', !(await p.evaluate(() => window.__moodStandIn || null)));
    await c.close();
  }

  console.log('\nD. the robots page, while Python loads');
  {
    // A runtime that never finishes arriving: pyodide.js is a parser-blocking
    // script, so it is answered with a loadPyodide that never resolves rather
    // than left hanging, which would stall every script after it.
    const { c, p, errors } = await open({ timezoneId: 'America/Los_Angeles' }, '/demo.html', ctx => Promise.all([
      ctx.route(/cdn\.jsdelivr\.net\/pyodide\/.*\/pyodide\.js/, rt => rt.fulfill({ status: 200, contentType: 'text/javascript',
        body: 'window.loadPyodide = function () { return new Promise(function () {}); };' })),
      ctx.route(/raw\.githubusercontent\.com/, rt => rt.abort()),
    ]));
    ok('the Run button is locked', await p.$eval('#run', b => b.disabled));
    await read(p, { mood: null, reaction: 0.4, fastKind: 'disabled' });
    await p.waitForTimeout(400);
    ok('pressing it: the card says why', await cardUp(p) && /still loading/.test(await cardText(p)), await cardText(p));
    const links = await p.$$eval('.nudge--mood a', as => as.map(a => a.getAttribute('href')));
    ok('with the way back', links[0] === './' && links.includes('Resume.pdf'), links.join(' '));
    ok('no page errors', errors.length === 0, errors.join(' | '));
    await c.close();
  }

  console.log('\nE. where it sits');
  {
    const { c, p } = await open({ timezoneId: 'America/Los_Angeles' }, '/');
    await read(p, { mood: 'lost', reaction: 0.8 });
    await p.waitForTimeout(700);
    const covered = await p.evaluate(() => {
      const k = document.querySelector('.nudge--mood').getBoundingClientRect();
      return [...document.querySelectorAll('#intro a')].filter(a => {
        const r = a.getBoundingClientRect();
        return r.width && !(r.right <= k.left || r.left >= k.right || r.bottom <= k.top || r.top >= k.bottom);
      }).map(a => a.textContent.trim());
    });
    ok('at 1440 wide it covers none of the hero\'s links', covered.length === 0, covered.join(', '));
    await c.close();
  }
  {
    const { c, p } = await open({ timezoneId: 'America/Los_Angeles' }, '/');
    // Another corner card, the way the old comment prompt sat once it was up.
    await p.evaluate(() => {
      const n = document.createElement('div');
      n.className = 'nudge is-up'; n.style.height = '120px';
      document.body.appendChild(n);
    });
    await read(p, { mood: 'lost', reaction: 0.8 });
    await p.waitForTimeout(700);
    const gap = await p.evaluate(() => {
      const a = document.querySelector('.nudge.is-up:not(.nudge--mood)').getBoundingClientRect();
      const b = document.querySelector('.nudge--mood').getBoundingClientRect();
      return Math.round(a.top - b.bottom);
    });
    ok('with another corner card up, it stacks 12px above it', gap >= 11 && gap <= 13, String(gap));
    await c.close();
  }

  await br.close(); srv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
