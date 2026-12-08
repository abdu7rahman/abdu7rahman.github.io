/* When a reader looks lost or stuck, the page offers a way out.

   The reading comes from Jakub Antalík's Mood recognition
   (https://libraries.dev/mood-recognition): one small on-device model that
   reads frustration, confusion or being lost from how the pointer moves,
   presses and scrolls. No camera and no server; the readings never leave the
   page. This file is only the part that decides what the page does with them.

   The kit and the model are under the Libraries.dev Model License, which does
   not allow either into a public repository (section 4.1). So neither is in
   this one: the Pages workflow checks them out of a private repository, and
   tools/build_site.mjs bundles them with this file into mood.js, which only the
   deployed site carries. Without them the site is exactly what it was. Two
   more of its conditions are enforced here rather than only noted:

   - 4.6 keeps it away from people in the EU at work or as job candidates. A
     portfolio's readers are mostly that, so the reader never starts in a
     European time zone, nor when the time zone cannot be read.
   - 4.7 keeps the readings from being stored or sent with anything that
     identifies the person. Nothing here stores or sends them, and
     analytics.js never sees them. The reader's sense of your usual pace is
     kept in memory (baselineKey: null), so nothing outlives the tab, which is
     the promise analytics.js makes too.

   Readers are told it is running: the footer says so as soon as it starts. */
import { createMoodReader } from "mood-kit";
import model from "mood-model";

// Every European zone, the EU's Atlantic regions and Cyprus. Wider than the EU
// on purpose: a time zone is a proxy, and its error should fall on the side of
// not running.
var EUROPE = /^(Europe\/|Atlantic\/(Azores|Madeira|Canary|Faroe|Reykjavik)|Africa\/Ceuta|Asia\/(Nicosia|Famagusta))/;

// How strongly the kit says to react before the card comes up. Its own curve
// starts at 0.30 of the reading and is full at 0.65.
var SHOW_AT = 0.3;
// A card that left the moment the reading dipped would flicker; it waits for
// this long of calm, then goes.
var CALM_MS = 4000;
// "Not now" holds for this long. Not for good: unlike the comment prompt, this
// one only ever appears because something looked wrong.
var SNOOZE_MS = 10 * 60 * 1000;

var SAY = {
  lost: "Looking for something? These are where most people are headed.",
  confused: "Not sure where to go next? Here are the usual places.",
  frustrated: "Something not going your way? Here are the usual places."
};

export function inEurope(tz) {
  if (tz === undefined) {
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { return true; }
  }
  return !tz || EUROPE.test(tz);
}

function finePointer() {
  // It reads pointer paths; on a touch screen there is no pointer to circle or
  // shake, and it would be guessing from scrolling alone.
  return !!(window.matchMedia && window.matchMedia("(pointer: fine)").matches);
}

function el(tag, cls, text) {
  var n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
}

function start() {
  var demo = document.body.classList.contains("runner-page");
  var mail = document.querySelector('a[href^="mailto:"]');
  var links = demo
    ? [["./", "Home page"], ["Resume.pdf", "CV"]]
    : [["#work", "Selected projects"], ["demo.html", "Interactive demos"], ["Resume.pdf", "CV"]];
  if (mail) links.push([mail.getAttribute("href"), "Email"]);

  // A small card in the bottom corner. If another corner card is ever up it
  // stacks above it rather than covering it (see place). data-mood-ignore:
  // what happens inside it is the reader using the way out, not more evidence
  // of being lost.
  var card = el("div", "nudge nudge--mood");
  card.setAttribute("role", "complementary");
  card.setAttribute("aria-label", "Shortcuts");
  card.setAttribute("data-mood-ignore", "");
  var p = el("p", "nudge__p");
  p.setAttribute("aria-live", "polite");
  p.innerHTML =
    '<svg class="nudge__i" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="9.5"/><path d="m15.5 8.5-2.2 4.8-4.8 2.2 2.2-4.8z"/></svg>';
  var say = el("span");
  p.appendChild(say);
  var row = el("div", "nudge__a");
  links.forEach(function (l, i) {
    var a = el("a", "nudge__b" + (i === 0 ? " nudge__b--go" : ""), l[1]);
    a.href = l[0];
    if (/\.pdf$/i.test(l[0])) a.target = "_blank";
    row.appendChild(a);
  });
  var no = el("button", "nudge__b", "Not now");
  no.type = "button";
  row.appendChild(no);
  card.appendChild(p);
  card.appendChild(row);

  var open = false, shown = null, calm = 0, snoozedUntil = 0;
  // Over any other corner card that is up, 12px clear of its top edge;
  // otherwise wherever the stylesheet puts a nudge. The comment prompt this
  // was written for is gone with the redesign; the rule costs one query and
  // keeps the corner safe for whatever sits there next.
  function place() {
    var other = document.querySelector(".nudge.is-up:not(.nudge--mood)");
    card.style.bottom = other
      ? Math.round(window.innerHeight - other.getBoundingClientRect().top + 12) + "px" : "";
  }
  function show(text) {
    clearTimeout(calm); calm = 0;
    if (text !== shown) { say.textContent = text; shown = text; }
    if (open) return;
    open = true;
    if (!card.parentNode) document.body.appendChild(card);
    place();
    requestAnimationFrame(function () { requestAnimationFrame(function () {
      if (open) card.classList.add("is-up");
    }); });
  }
  function hide() {
    clearTimeout(calm); calm = 0;
    open = false;
    card.classList.remove("is-up");
  }
  no.addEventListener("click", function () { snoozedUntil = Date.now() + SNOOZE_MS; hide(); });
  // Using a link is the problem solved.
  row.addEventListener("click", function (e) { if (e.target.closest("a")) hide(); });

  // The one step on these pages that can block: the planner's Run button is
  // disabled until 24 MB of Python has arrived. Pressing it then is the
  // clearest frustration there is, and it has a plain answer.
  function blockedRun() {
    var run = demo && document.getElementById("run");
    if (!run || !run.disabled) return null;
    var label = (document.getElementById("run-label") || run).textContent || "";
    return /fail/i.test(label)
      ? "Python did not load here. A reload usually fixes it; the console below says what went wrong."
      : "Python is still loading, about 24 MB the first time. The Run button wakes up when it is ready.";
  }

  // A timer rather than a count of calm readings, so it works the same whether
  // the kit reports every frame or only when something changes.
  function onReading(r) {
    var mood = r && r.mood;
    var react = (r && typeof r.reaction === "number") ? r.reaction : 0;
    var wants = (mood === "lost" || mood === "confused" || mood === "frustrated") && react >= SHOW_AT;
    var blocked = (mood === "frustrated" || (r && r.fastKind === "disabled")) ? blockedRun() : null;
    if ((wants || blocked) && Date.now() >= snoozedUntil) {
      show(blocked || SAY[mood]);
    } else if (open && !calm) {
      calm = setTimeout(hide, CALM_MS);
    }
  }

  var reader = createMoodReader({ model: model, baselineKey: null, onReading: onReading });
  // If starting is asynchronous and fails, the card never comes up; that is
  // the whole cost, and it should not surface as an unhandled rejection.
  var started = reader.start();
  if (started && typeof started.catch === "function") started.catch(function () {});
  window.addEventListener("pagehide", function () { if (reader.stop) reader.stop(); });

  // Told, not buried: the footer says it is running, and what it reads.
  var foot = document.querySelector(".foot .foot__l");
  if (foot && foot.parentNode) {
    var note = el("p", "foot__mood");
    note.innerHTML = 'This page adapts while you use it: ' +
      '<a href="https://libraries.dev/mood-recognition" target="_blank" rel="noopener">Mood recognition</a> ' +
      'by Jakub Antalík reads how the pointer moves, presses and scrolls, on your device, and sends nothing.';
    foot.parentNode.appendChild(note);
  }
}

function boot() {
  if (inEurope() || !finePointer()) return;
  try { start(); } catch (e) {
    // A kit that changed its interface costs this feature, never the page.
    if (window.console) console.warn("mood recognition off:", e && e.message);
  }
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
else boot();
