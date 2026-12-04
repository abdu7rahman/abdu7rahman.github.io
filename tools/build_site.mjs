#!/usr/bin/env node
/* The deployed copy of the site, for the Pages workflow.

     node tools/build_site.mjs OUT_DIR [--kit DIR]

   Copies the repository as Pages serves it from the root. If Jakub Antalík's
   Mood recognition kit is present -- DIR, else $MOOD_KIT_DIR, else .mood-kit/,
   a checkout of the private repository that holds it -- bundles it with
   mood/entry.js into OUT_DIR/mood.js and adds that script to index.html and
   demo.html, stamped like every other local link. Without the kit the output
   is the site exactly as it is, and that is not an error.

   The kit is found rather than named: the module that exports createMoodReader
   and the MoodRecognition.json beside it, wherever the download put them. The
   kit's copyright notice goes into the bundle's header, because its license
   (4.4) does not allow it to be dropped, and minifying would drop it. */
import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PAGES = ["index.html", "demo.html"];
const SKIP = new Set([".git", ".github", ".mood-kit", "node_modules", "_site"]);
const CODE = /\.(ts|tsx|js|mjs)$/;

function sig() {
  // Author mark: stderr, tty-only, so redirected and CI output stays clean.
  if (process.env.NO_BANNER === "1" || !process.stderr.isTTY) return;
  process.stderr.write("  " + [104, 105, 107, 124, 115, 39, 121, 104, 111, 116, 104, 117]
    .map((c) => String.fromCharCode(c - 7)).join("") + "\n");
}

async function exists(p) {
  try { await stat(p); return true; } catch { return false; }
}

async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await walk(p));
    else out.push(p);
  }
  return out;
}

/* The reader module, the model and the kit's notices. A module that imports
   React is the provider's file, which re-exports the reader; the reader itself
   needs nothing, so a React-free match wins. */
export async function findKit(dir) {
  if (!await exists(dir)) return null;
  const files = await walk(dir);
  const readers = [];
  for (const f of files.filter((f) => CODE.test(f) && !/\.d\.ts$/.test(f))) {
    const src = await readFile(f, "utf8");
    if (/export\s+(async\s+)?function\s+createMoodReader\b|export\s+(const|let|var)\s+createMoodReader\b|export\s*\{[^}]*\bcreateMoodReader\b[^}]*\}/.test(src)) {
      readers.push({ f, react: /from\s+["']react["']/.test(src) });
    }
  }
  readers.sort((a, b) => a.react - b.react || a.f.length - b.f.length);
  const model = files.find((f) => /^moodrecognition\.json$/i.test(path.basename(f)));
  const notices = [];
  for (const f of files.filter((f) => /^(license|licence|notice)/i.test(path.basename(f)))) {
    for (const line of (await readFile(f, "utf8")).split("\n")) {
      if (/copyright|\(c\)|©/i.test(line)) notices.push(line.trim());
    }
  }
  if (!readers.length || !model) {
    return { missing: [!readers.length && "a module exporting createMoodReader", !model && "MoodRecognition.json"].filter(Boolean) };
  }
  return { reader: readers[0].f, model, notices: [...new Set(notices)] };
}

async function copySite(out) {
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const outName = path.relative(ROOT, out).split(path.sep)[0];
  for (const e of await readdir(ROOT)) {
    if (SKIP.has(e) || e === outName) continue;
    await cp(path.join(ROOT, e), path.join(out, e), { recursive: true });
  }
}

async function bundle(kit, out) {
  let esbuild;
  try { esbuild = await import("esbuild"); } catch {
    throw new Error("the kit is here but esbuild is not: npm i --no-save esbuild@0.24.0");
  }
  const header = [
    "Includes Mood recognition by Jakub Antalik (https://libraries.dev/mood-recognition),",
    "under the Libraries.dev Model License. Ships inside this site only.",
    ...kit.notices,
  ].join("\n * ");
  await esbuild.build({
    entryPoints: [path.join(ROOT, "mood", "entry.js")],
    bundle: true,
    minify: true,
    format: "iife",
    target: ["es2019"],
    legalComments: "inline",
    alias: { "mood-kit": kit.reader, "mood-model": kit.model },
    banner: { js: "/*!\n * " + header + "\n */" },
    outfile: path.join(out, "mood.js"),
    logLevel: "warning",
  });
  const js = await readFile(path.join(out, "mood.js"));
  const v = createHash("sha256").update(js).digest("hex").slice(0, 8);
  const tag = `<script src="mood.js?v=${v}" defer></script>`;
  for (const page of PAGES) {
    const p = path.join(out, page);
    const html = await readFile(p, "utf8");
    if (html.includes('src="mood.js')) continue;
    if (!html.includes("</body>")) throw new Error(page + " has no </body> to add mood.js before");
    await writeFile(p, html.replace("</body>", tag + "\n</body>"));
  }
  return { bytes: js.length, v };
}

async function main() {
  sig();
  const args = process.argv.slice(2);
  const out = path.resolve(args.find((a) => !a.startsWith("--")) || "_site");
  const k = args.indexOf("--kit");
  const kitDir = path.resolve(k >= 0 ? args[k + 1] : (process.env.MOOD_KIT_DIR || path.join(ROOT, ".mood-kit")));
  await copySite(out);
  const kit = await findKit(kitDir);
  if (!kit) {
    console.log(`site -> ${out}  (no mood kit at ${kitDir}: built without it)`);
    return;
  }
  if (kit.missing) throw new Error(`${kitDir} is missing ${kit.missing.join(" and ")}`);
  const b = await bundle(kit, out);
  console.log(`site -> ${out}  mood.js ${(b.bytes / 1024).toFixed(1)} KB (v=${b.v}) from ` +
              `${path.relative(kitDir, kit.reader)} + ${path.relative(kitDir, kit.model)}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error("build_site: " + e.message); process.exit(1); });
}
