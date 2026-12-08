#!/usr/bin/env python3
"""Contrast gates for the site's two palettes, read out of the CSS that ships.

- site.css: the home page, the 404 page and the admin forward.
- demo.css: the remap at the top of the file, which points the tokens that
  style.css, demo.css and demo.js's canvases read onto the same white, ink
  and red as site.css.

Every pair that carries text is checked at the floor its role needs: prose at
7:1, metadata at 4.5:1, links at 4.5:1, and white type on the red at 4.5:1.
Hairlines are checked inside a band: visible, but not a divider.

Each file's first `:root { ... }` block is read on its own, so a token in one
file can never satisfy a check meant for the other.

    python3 tools/check_contrast.py
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent


def tokens(path):
    block = re.search(r":root\s*\{(.*?)\n\}", path.read_text(), re.S).group(1)
    return {m.group(1): m.group(2) for m in re.finditer(r"(--[\w-]+):\s*(#[0-9a-fA-F]{3,8})\s*;", block)}


def srgb_to_lin(c):
    c /= 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def lum(h):
    h = h.lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    r, g, b = (srgb_to_lin(int(h[i:i + 2], 16)) for i in (0, 2, 4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a, b):
    la, lb = lum(a), lum(b)
    hi, lo = max(la, lb), min(la, lb)
    return (hi + 0.05) / (lo + 0.05)


# file -> (foreground, background, floor, what it carries)
PAIRS = {
    "site.css": [
        ("--ink",   "--paper",   7.0, "prose"),
        ("--ink",   "--paper-2", 7.0, "prose on a table head or the card"),
        ("--ink-2", "--paper",   7.0, "secondary prose, captions, notes"),
        ("--ink-2", "--paper-2", 7.0, "secondary prose on a band"),
        ("--ink-3", "--paper",   4.5, "dates, tools, metadata"),
        ("--ink-3", "--paper-2", 4.5, "metadata on a band"),
        ("--red",   "--paper",   4.5, "links and section labels"),
        ("--red-2", "--paper",   4.5, "a hovered link"),
        ("--red",   "--red-w",   4.5, "a link inside a :target wash"),
        ("--ink",   "--red-w",   7.0, "prose inside a :target wash"),
        ("--paper", "--red",     4.5, "white type on the red button"),
        ("--paper", "--red-2",   4.5, "white type on the hovered button"),
    ],
    "demo.css": [
        ("--ink",    "--paper",    7.0, "prose on a plate"),
        ("--ink",    "--paper-2",  7.0, "prose on a recessed band"),
        ("--ink-2",  "--paper",    7.0, "secondary prose"),
        ("--ink-3",  "--paper",    4.5, "muted labels"),
        ("--ink-3",  "--paper-2",  4.5, "muted labels on a band"),
        ("--signal", "--paper",    4.5, "links and the live trace"),
        ("--signal", "--signal-w", 4.5, "a link on its own wash"),
        ("--accent", "--paper",    4.5, "the second categorical"),
        ("--paper",  "--signal",   4.5, "white type on a solid button"),
    ],
}

# Hairlines are meant to be felt, not seen: too low and they vanish, too high
# and they become heavy dividers.
HAIRLINES = {
    "site.css": [("--rule", "--paper", 1.05, 1.4), ("--rule-2", "--paper", 1.15, 1.9), ("--rule", "--paper-2", 1.02, 1.3)],
    "demo.css": [("--rule", "--paper", 1.05, 1.4), ("--rule-2", "--paper", 1.15, 1.9)],
}


def main():
    _sig()
    bad = 0
    for name, pairs in PAIRS.items():
        T = tokens(ROOT / name)
        print(f"{name}\n%-10s %-10s %8s %7s   %s" % ("fg", "bg", "ratio", "floor", "carries"))
        for fg, bg, floor, what in pairs:
            c = contrast(T[fg], T[bg])
            ok = c >= floor
            bad += not ok
            print("%-10s %-10s %7.2f:1 %7.1f   %s%s" % (fg, bg, c, floor, what, "" if ok else "   <-- TOO LOW"))
        for fg, bg, lo, hi in HAIRLINES[name]:
            c = contrast(T[fg], T[bg])
            ok = lo <= c <= hi
            bad += not ok
            print("%-10s %-10s %7.2f:1  %.2f-%.2f   hairline%s" % (fg, bg, c, lo, hi, "" if ok else
                  ("   <-- TOO LOUD" if c > hi else "   <-- INVISIBLE")))
        print()
    print("all gates pass" if not bad else "%d problems" % bad)
    return 1 if bad else 0


def _sig():
    """Author signature. stderr, tty-only, so redirected output stays clean."""
    import os, sys
    if os.environ.get("NO_BANNER") == "1" or not sys.stderr.isatty():
        return
    print("  " + "".join(chr(c - 7) for c in
          (104,105,107,124,115,39,121,104,111,116,104,117)), file=sys.stderr)


if __name__ == "__main__":
    sys.exit(main())
