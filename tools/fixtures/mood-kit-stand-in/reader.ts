/* A stand-in for Jakub Antalík's Mood recognition kit, for tools/test_mood.js
   only. The real kit and model cannot be in this repository (their license,
   4.1), so this reproduces the kit's documented interface and nothing else:
   createMoodReader({ model, onReading, baselineKey }) returning { start, stop }.

   Instead of reading the pointer it passes on whatever readings a test sends
   as "mood:stand-in" events, so what the page does with a reading can be
   checked without the model. It records what it was given on
   window.__moodStandIn for the same reason. */
export type Reading = { mood: string | null; reaction: number; fastKind?: string | null };

export function createMoodReader(opts: {
  model: unknown;
  onReading: (r: Reading) => void;
  baselineKey?: string | null;
}) {
  const w = window as any;
  w.__moodStandIn = { started: false, baselineKey: opts.baselineKey, model: opts.model };
  const relay = (e: Event) => opts.onReading((e as CustomEvent).detail);
  return {
    start() { w.__moodStandIn.started = true; window.addEventListener("mood:stand-in", relay); },
    stop() { window.removeEventListener("mood:stand-in", relay); },
  };
}
