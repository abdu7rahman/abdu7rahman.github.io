# portfolio

[![site](https://img.shields.io/badge/site-abdu7rahman.github.io-a1192b?style=flat-square)](https://abdu7rahman.github.io)
[![code size](https://img.shields.io/github/languages/code-size/abdu7rahman/abdu7rahman.github.io?style=flat-square)](https://github.com/abdu7rahman/abdu7rahman.github.io)
[![last commit](https://img.shields.io/github/last-commit/abdu7rahman/abdu7rahman.github.io?style=flat-square)](https://github.com/abdu7rahman/abdu7rahman.github.io/commits/main)

Served by GitHub Pages from this repository's root. The site has no build step of its own: the
Pages workflow copies it as it is, and only adds Mood recognition when its kit is available (see
below).

- **`index.html`** is the home page: about, selected projects, the measured results,
  experience and education, and skills. It is plain HTML in one stylesheet, **`site.css`**,
  which `404.html` and `admin.html` share, with one self-hosted font and two small scripts:
  `analytics.js`, the page-view beacon, and `video.js`, which plays the hardware run in place
  on a click and calls nobody before it.
- **`demo.html`** runs some of the repositories in the browser through Pyodide. Three demos
  fetch their Python from GitHub as the page loads; three run copies of private repositories,
  each recorded in `vendor/*/PROVENANCE.md` with its commit and a SHA-256 per file. `style.css`
  and `demo.css` style it, and `demo.js` and `lab.js` drive it.
- **`404.html`**, and **`admin.html`**, which forwards to the traffic dashboard. The dashboard is
  the Cloudflare worker in `worker/`.
- **`written.html`** forwards to the root, where the written page now lives, and **`sw.js`**
  retires the service worker the old WebGL building installed. The building and the written
  page's 3D world are both gone.

The baked files under `assets/` come from `tools/`: `bake_arm.py` (the UR12e and Hand-E mesh
the arm demos draw), `bake_qlc_costs.py` (the Go2 course cost fields) and `gen_og.js` (the
social card, and `apple-touch-icon.png` at the root, rendered from `favicon.svg`).

## Design

An academic homepage, deliberately plain: white paper, near-black ink and one red
(`#a1192b`, 7.8:1 on white) for headings, links and the rule along the top. The text is set
in STIX Two Text, self-hosted as a single variable woff2 (`assets/fonts/`, SIL Open Font
License); the demo page's controls and readouts keep the system sans and mono. Tables are three-rule booktabs, the experience list is a two-column CV, and nothing
moves. `tools/check_contrast.py` holds every text colour in `site.css` and `demo.css` to its
WCAG floor, so a token change that fails one fails the gate.

## Search

`robots.txt` lets every crawler in and points at `sitemap.xml`, which lists the home page, the
demos page and the CV. The pages that should stay out of results (`admin.html`, `404.html`,
`written.html`) carry a `noindex` tag instead of a Disallow line, because a crawler has to fetch
a page to read it. The home page's JSON-LD describes the site (`WebSite`, where Google takes
the site name from), the page (`ProfilePage`) and the person (`Person`, tied to the GitHub and
LinkedIn profiles by `sameAs`); check it at validator.schema.org after changing it. Search
Console verification lives in two places, and both have to stay: the
`google-site-verification` meta tag in `index.html`, and `google5fb9858539a691c2.html` at
the root, whose one line must not change. Google checks for them periodically and drops the
verification when they are gone, so the oddly named file is not clutter.

## Stamps

Pages sends `cache-control: max-age=600` on everything, so local links carry a content hash.
Run `python3 tools/stamp.py` after changing any stamped file; `--check` fails on a stale one.

## Mood recognition

When a reader looks lost, confused or stuck, a card in the corner offers a way out: the
selected projects, the demos page, the CV, email. On the demos page, pressing Run while Python
is still loading gets the reason instead. The reading comes from Jakub Antalík's
[Mood recognition](https://libraries.dev/mood-recognition), a small on-device model that reads
how the pointer moves, presses and scrolls. Nothing leaves the page.

The kit and the model are under the Libraries.dev Model License, which keeps them out of public
repositories, so neither is in this one. `mood/entry.js` is the part that decides what the page
does with a reading; `.github/workflows/pages.yml` checks the kit out of a private repository,
and `tools/build_site.mjs` bundles the two into `mood.js` on the deployed site only. Without the
kit the build is this repository unchanged. Three things switch it on, all in GitHub settings:

1. **Pages source.** Settings, Pages, Build and deployment, Source: GitHub Actions.
2. **The kit.** A private repository `abdu7rahman/mood-kit` (or another, named in the Actions
   variable `MOOD_KIT_REPO`) holding the two downloads from libraries.dev, unzipped.
3. **Access.** A fine-grained token with read-only Contents on that repository only, saved as
   the Actions secret `MOOD_KIT_TOKEN`.

The license's other conditions are enforced in `mood/entry.js`: it never starts in a European
time zone (the license excludes people in the EU at work or as job candidates, which is most
of who reads a portfolio), it keeps the reader's baseline in memory rather than `localStorage`,
nothing sends a reading anywhere, and the footer says it is running. It also stays off on touch
screens, where there is no pointer path to read.

## Gates

All of these pass before a push. The `node` suites drive a real Chromium, which is why
there is no CI badge above: they are not run on a hosted runner. `test_mood.js` builds the site
with a stand-in for the kit (`tools/fixtures/mood-kit-stand-in`), so it needs esbuild first:
`npm i --no-save esbuild@0.24.0`.

```bash
node tools/test_analytics.js    node tools/test_mood.js
python3 tools/check_contrast.py python3 tools/stamp.py --check
```

The worker has two more: `tools/test_worker.mjs`, which needs `wrangler dev` running, and
`tools/test_sweep.mjs`, which runs against a local SQLite database. See `worker/README.md`.
