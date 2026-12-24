import { VIEWER_SCRIPT } from './viewer/viewerScript.generated.ts'
/**
 * The WebView renderer host.
 *
 * This is the mobile equivalent of the desktop app's HTML renderers. Electron
 * *was* a browser, so every non-PDF format there was web code; a WebView gives
 * us the same environment back, which means the same rendering approach works
 * with no native module per format.
 *
 * The page is deliberately self-contained (no network, no CDN): content is
 * pushed in over `postMessage`, and results are posted back the same way. That
 * keeps the security surface tiny — the WebView never navigates anywhere.
 *
 * Formats handled here: plain text, sanitized HTML, spreadsheets, comics and
 * archive listings. EPUB, DOCX and Markdown are converted to HTML natively and
 * share the HTML path.
 */

export interface ViewerTheme {
  bg: string
  fg: string
  fgDim: string
  accent: string
  border: string
  surfaceAlt: string
  surface: string
  gutter: string
}

/**
 * How a format is measured and presented.
 *
 *  - `paper`  — reflowable text laid out as A4-proportioned sheets.
 *  - `items`  — genuinely discrete pages (comic images); counted exactly.
 *  - `flow`   — a grid or listing with no meaningful page concept.
 */
export type ViewerMode = 'paper' | 'items' | 'flow'

/**
 * Whether a `#rgb` / `#rrggbb` colour is dark, by relative luminance.
 *
 * Decides the page's `color-scheme`, which tells the browser how to draw what
 * it draws itself — scrollbars, form controls, default text and selection
 * colours. It used to compare the background against one hard-coded hex that
 * matched no theme in the app (Classic dark is `#0b0c11`, and the looks have
 * their own), so every dark page was declared light. Measuring the colour
 * works for every theme, including ones added later. The viewer has the same
 * test in its own script, for the page colour it receives in settings.
 *
 * Anything that is not a hex colour counts as light, the browser's default.
 */
export function isDarkColor(color: string): boolean {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())
  if (!m) return false
  const hex = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1]
  const r = parseInt(hex.slice(0, 2), 16)
  const g = parseInt(hex.slice(2, 4), 16)
  const b = parseInt(hex.slice(4, 6), 16)
  // ITU-R BT.601 luma; below the midpoint reads as a dark surface.
  return 0.299 * r + 0.587 * g + 0.114 * b < 128
}

/**
 * A fresh CSP nonce per document.
 *
 * Content cannot read it -- browsers hide a script's nonce from the DOM once
 * the page has parsed -- and markup injected later could not use it anyway,
 * since it never becomes a script element the policy would admit. So this needs
 * to be unpredictable to the *file*, which `Math.random` is; it is not a secret
 * from anyone with the device.
 */
function makeNonce(): string {
  let out = ''
  while (out.length < 24) out += Math.random().toString(36).slice(2)
  return out.slice(0, 24)
}

/**
 * The values the viewer's script takes from the host, per page (AUDIT5 E4).
 *
 * The script itself is a constant (viewer/viewer.js), so what used to be
 * interpolated into it arrives as one object instead. JSON, with `<` escaped,
 * so no value can close the script element it sits in.
 */
function scriptConfig(config: { debug: boolean; initialScroll: number }): string {
  return JSON.stringify(config).replace(/</g, '\\u003c')
}

export function buildViewerHtml(
  theme: ViewerTheme,
  initialScroll: number,
  /**
   * Emit timing for the viewer's own long tasks.
   *
   * Optional and defaulting to off, so the four existing tests keep calling
   * this with two arguments. The host passes `__DEV__`.
   *
   * It gates a *value*, not a code path — see SR_DEBUG in the emitted script.
   * The script the tests parse is therefore the same script in both modes,
   * which it would not be if the timing were interpolated in or out.
   */
  debug = false,
  /**
   * The first-paint payload, delivered **inside the document**.
   *
   * When present it is embedded below as a `<script type="application/json">`
   * island and rendered at boot, instead of crossing the bridge as a message.
   *
   * ## Why this is worth a parameter
   *
   * `postMessage` on Android compiles to `evaluateJavascript` with the payload
   * JSON-escaped **twice** — once by us, once by `JSONObject.toString()` in
   * `RNCWebViewManagerImpl.kt` — and the result is then handed to V8 as
   * JavaScript *source*. So the document is escaped twice, parsed by a
   * JavaScript parser, and parsed again by `JSON.parse`
   * ([AUDIT2 §2.1](../../docs/history/AUDIT2.md)).
   *
   * A JSON island is read by Chromium's HTML parser as ordinary text, so all
   * of that collapses to one `JSON.parse`. The `boot` -> push -> `ready` round
   * trip disappears with it.
   *
   * ## Why not the content directly in the div
   *
   * Because `render()` is where the viewer's DOM sanitiser runs, and it is the
   * stronger of the two passes. Writing content straight into the markup would
   * skip it — a security regression, and exactly the kind
   * [CLAUDE.md](../../CLAUDE.md) requires be called out rather than slipped in.
   * The island keeps the entire existing render path, sanitiser included, and
   * changes only how the bytes arrive.
   */
  initialPayload?: unknown,
): string {
  const nonce = makeNonce()
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
${
    /*
     * A Content-Security-Policy for the whole viewer -- AUDIT4 D1 and D3.
     *
     * The WebView refuses *navigation*, but fetch, XHR and image loads are not
     * navigations: a sanitised HTML, DOCX or Markdown file kept an img pointing
     * at a remote server, and opening the document told that server so. And
     * the sanitisers are the only thing between a hostile file and script in
     * this page. This makes both properties of the page itself:
     *
     *  - default-src 'none': nothing is fetched from anywhere -- no network, no
     *    files -- unless a directive below allows it.
     *  - script-src with a per-document nonce: only the program below runs.
     *    Inline event handlers in content (onerror=, onload=) cannot execute
     *    whatever either sanitiser misses, because a nonce policy forbids them.
     *  - img-src / media-src blob: and data:: images arrive as blob: URLs built
     *    in this page; nothing else is a legitimate source.
     *  - style-src 'unsafe-inline': the viewer's own stylesheet and the
     *    reader-settings styles are inline. Styles cannot fetch here anyway --
     *    default-src covers what url() could load.
     *
     * Host-side injectJavaScript and postMessage are evaluated by the WebView
     * itself and are not subject to the page's policy, so streaming and
     * messaging are unaffected.
     */
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src blob: data:; media-src blob: data:; font-src data:; base-uri 'none'; form-action 'none'">`
  }
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=6, user-scalable=yes">
<style>
  :root {
    color-scheme: ${isDarkColor(theme.bg) ? 'dark' : 'light'};
    /* Reader controls live here, so changing one restyles the document
       instantly without re-parsing or re-sending it. */
    --sr-font-size: 17px;
    --sr-line-height: 1.65;
    --sr-margin: 22px;
    --sr-paper: ${theme.surface};
    --sr-ink: ${theme.fg};
    /* The app theme, as variables so a theme change restyles the page in
       place (applyTheme in viewer.js) instead of reloading it (AUDIT6 A1). */
    --sr-bg: ${theme.bg};
    --sr-fg: ${theme.fg};
    --sr-dim: ${theme.fgDim};
    --sr-accent: ${theme.accent};
    --sr-border: ${theme.border};
    --sr-alt: ${theme.surfaceAlt};
    --sr-surface: ${theme.surface};
    --sr-gutter: ${theme.gutter};
    /* The reader's bars lie over the page, never beside it, so showing them
       moves nothing. top and bottom are the room the page leaves for them at
       its two ends (settings); cover and foot are what they hide right now
       (applyBars), 0 while they are away. */
    --sr-top: 34px;
    --sr-bottom: 60px;
    --sr-cover: 0px;
    --sr-foot: 0px;
    --sr-side: 0px;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0;
    background: var(--sr-gutter);
    color: var(--sr-ink);
  }
  body {
    /* --sr-font is set only by the optional looks (TASKS3 L5); unset, this is
       the viewer's own stack, unchanged. */
    font-family: var(--sr-font, -apple-system, "Segoe UI", Roboto, sans-serif);
    font-size: var(--sr-font-size);
    line-height: var(--sr-line-height);
    word-wrap: break-word;
    overflow-wrap: break-word;
    -webkit-text-size-adjust: 100%;
  }

  /* Publisher page boundaries. Invisible, but their positions are what let a
     reflowable book report its real print page number. */
  .sr-pb { display: block; height: 0; overflow: hidden; }

  /* ---- paper mode: one sheet, on a gutter where the screen is wider ---- */
  #paper {
    margin: 0 auto;
    /* To the foot of the screen, however little it holds: a short page used to
       stop part way down and leave the gutter under it. */
    min-height: 100vh;
    background: var(--sr-paper);
    box-shadow: 0 1px 6px rgba(0,0,0,0.28);
  }
  #paper.paper-mode { padding: var(--sr-top) var(--sr-margin) var(--sr-bottom); }

  /* The room at the top is already there; a heading's own space on top of it is too much. */
  #paper.paper-mode > :first-child, .sr-chapter:first-child > :first-child { margin-top: 0; }

  /* ---- flow / items modes fill the screen instead ---- */
  #paper.flow-mode  { background: var(--sr-bg); box-shadow: none; padding: var(--sr-top) 14px var(--sr-bottom); max-width: none; }
  #paper.items-mode { background: var(--sr-gutter); box-shadow: none; padding: 0 0 var(--sr-bottom); max-width: none; }

  h1, h2, h3, h4 { line-height: 1.28; margin: 1.6em 0 .6em; font-weight: 650; }
  h1 { font-size: 1.7em; } h2 { font-size: 1.4em; } h3 { font-size: 1.18em; }
  p { margin: 0 0 1em; }
  a { color: var(--sr-link, var(--sr-accent)); }
  hr { border: 0; border-top: 1px solid var(--sr-border); margin: 1.8em 0; }
  blockquote {
    margin: 1em 0; padding: .2em 0 .2em 1em;
    border-left: 3px solid var(--sr-border); color: var(--sr-dim);
  }
  code {
    background: var(--sr-code, var(--sr-alt));
    padding: .15em .38em; border-radius: 4px;
    font: .88em/1.5 ui-monospace, Menlo, Consolas, monospace;
  }
  /* Wrapped. A sideways drag turns the file, so a line running off the edge of a
     code block could not be reached at all. */
  pre {
    background: var(--sr-code, var(--sr-alt));
    padding: 12px 14px; border-radius: 9px;
    white-space: pre-wrap; overflow-wrap: anywhere;
  }
  pre code { background: none; padding: 0; }
  img { max-width: 100%; height: auto; }
  /* A cover drawn as an SVG with a viewBox scales to the page width by its own
     aspect ratio. Only with a viewBox: without one, height:auto would collapse
     an icon to the browser's 150px default. */
  svg[viewBox] { max-width: 100%; height: auto; }
  ul, ol { padding-left: 1.5em; margin: 0 0 1em; }
  li { margin: .3em 0; }

  /* ---- tables ----
     A width of 100% was the bug behind unreachable spreadsheet columns: it
     forces the table to the container width, so columns squeeze instead of
     overflowing and there is nothing left for overflow-x to scroll. */
  .sr-scroll-x {
    /* hidden, not auto: a single-finger drag must reach the pager so
       swipe-to-change-file keeps working. Horizontal movement comes from the
       two-finger handler below, which sets scrollLeft directly. */
    overflow-x: hidden;
    overflow-y: visible;
    max-width: 100%;
  }
  table {
    width: max-content;
    min-width: 100%;
    border-collapse: collapse;
    margin: 1em 0;
    font-size: 14px;
  }
  th, td {
    border: 1px solid var(--sr-border);
    padding: 7px 10px;
    text-align: left;
    white-space: nowrap;
  }
  /* Wide tables (AUDIT5 D7). An overflowing table fades out at its right edge,
     so it reads as cut off and scrollable rather than simply ending; the fade
     goes once it is scrolled to the end. */
  .sr-edge {
    position: absolute; z-index: 5; width: 36px; pointer-events: none;
    background: linear-gradient(to right, transparent, var(--sr-paper));
  }
  .sr-scroll-x.sr-at-end + .sr-edge { display: none; }
  /* Fit columns: the whole sheet at the page's width, each column as wide as its
     longest word at least. The widths and the type size are set on the table
     (fitSheet in viewer.js), and columnWidths there counts on this padding. */
  .sr-fitted .sr-grid { table-layout: fixed; min-width: 0; }
  .sr-fitted .sr-grid th, .sr-fitted .sr-grid td { min-width: 0; padding: .4em .5em; }
  .sr-fitted .sr-grid td { white-space: normal; overflow-wrap: anywhere; }
  /* Drawn the other way round from the page, so they show on any of them, and
     above the reader's own bars whenever those are up. */
  .sr-table-hint, .sr-fit-toggle {
    position: fixed; z-index: 20; border-radius: 18px;
    background: var(--sr-ink); color: var(--sr-paper); font-size: 13px;
    transition: bottom 200ms ease-out, right 200ms ease-out, opacity 400ms;
  }
  .sr-table-hint {
    left: 50%; bottom: calc(var(--sr-foot) + 72px); transform: translateX(-50%);
    padding: 8px 14px; width: max-content; max-width: 86vw; text-align: center;
    pointer-events: none;
  }
  .sr-fit-toggle {
    right: calc(14px + var(--sr-side)); bottom: calc(var(--sr-foot) + 20px); min-height: 40px;
    padding: 8px 16px; border: 0; font-weight: 600;
  }
  /* A Markdown table is prose, not a grid: its cells wrap and the table fits
     the page when it can, scrolling only past min-content (markdown.ts). */
  table.sr-md { width: auto; min-width: 0; font-size: 0.9em; }
  table.sr-md th, table.sr-md td { white-space: normal; }
  li.sr-task { list-style: none; margin-left: -1.2em; }
  .sr-md-img { font-style: italic; color: var(--sr-dim); }
  thead th {
    position: sticky;
    top: 0;
    z-index: 2;
    background: var(--sr-alt);
    font-weight: 600;
  }

  /* ---- spreadsheet grid: column letters across, row numbers down ----
     Both are pinned, and the corner cell is pinned on both axes so it stays
     put while scrolling in either direction. */
  .sr-grid .sr-colhead {
    text-align: center;
    min-width: 72px;
    color: var(--sr-dim);
    font-weight: 600;
  }
  .sr-grid .sr-rowhead {
    position: sticky;
    left: 0;
    z-index: 2;
    min-width: 44px;
    text-align: right;
    background: var(--sr-alt);
    color: var(--sr-dim);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }
  .sr-grid .sr-corner {
    position: sticky;
    left: 0;
    top: 0;
    z-index: 4;
    min-width: 44px;
    background: var(--sr-alt);
  }
  .sr-grid thead th { z-index: 3; }
  .sr-grid td { background: var(--sr-surface); }
  /* The letters again, over the table's own and staying at the top of the page
     (placeLetters in viewer.js). No height, so nothing below it moves. Above
     the grid's pinned cells, under the fade at the edge and the sheet tabs. */
  .sr-letters {
    position: sticky; z-index: 5; height: 0; pointer-events: none;
    transition: top 200ms ease-out;
  }
  .sr-letters > div {
    position: absolute; left: 0; right: 0; overflow: hidden;
    display: flex;
  }
  .sr-letters span {
    flex: none; box-sizing: border-box;
    display: flex; align-items: center; justify-content: center;
    border: 1px solid var(--sr-border); border-left-width: 0;
    background: var(--sr-alt); color: var(--sr-dim); font-weight: 600;
  }
  .sr-letters span::before { content: attr(data-letter); }
  .sr-letters span:first-child { position: sticky; left: 0; z-index: 1; border-left-width: 1px; }

  /* ---- sheet tabs ---- */
  .sr-tabs {
    position: sticky; top: var(--sr-cover); z-index: 6; transition: top 200ms ease-out;
    display: flex; gap: 6px; overflow-x: auto;
    padding: 8px 2px; margin-bottom: 4px;
    background: var(--sr-bg);
    border-bottom: 1px solid var(--sr-border);
  }
  .sr-tab {
    flex: 0 0 auto;
    padding: 6px 13px; border-radius: 7px;
    border: 1px solid var(--sr-border);
    background: var(--sr-alt); color: var(--sr-dim);
    font-size: 13px; font-weight: 500;
  }
  .sr-tab.active { background: var(--sr-accent); border-color: var(--sr-accent); color: var(--sr-bg); }
  .sr-sheet { display: none; }
  .sr-sheet.active { display: block; }
  /* A book keeps its own typefaces (bookCss.ts) until the reader picks one in
     the Display sheet; then the reader's choice wins everywhere but code. The
     book's CSS has had every !important removed, so this one always holds. */
  .sr-user-font #paper,
  .sr-user-font #paper *:not(pre):not(code):not(kbd):not(samp):not(.sr-fxl-inner *) {
    font-family: var(--sr-font) !important;
  }

  /* Shown above a grid cut to the sheetGrid.ts limits. */
  .sr-sheet-note {
    margin: 6px 2px 8px; font-size: 13px; line-height: 1.4;
    color: var(--sr-dim);
  }

  /* ---- find-in-document highlights ----
     A background only: no padding or border, because a mark wraps a run of
     text mid-line and anything that changes its metrics would reflow the
     paragraph around it -- which moves every other match on screen. */
  mark.sr-hit {
    background: rgba(255, 214, 10, 0.42);
    color: inherit;
    border-radius: 2px;
  }
  mark.sr-hit-current {
    /* The one the reader was sent to. Distinct enough to find at a glance
       without repainting the page. */
    background: rgba(255, 159, 10, 0.85);
  }

  /* Plain text keeps its own whitespace but must still wrap on a phone.

     It inherits the reading font, size and line height like every other
     document. It used to set font: 14px/1.6 monospace, and that shorthand
     overrode --sr-font-size and --sr-line-height, so a novel saved as .txt
     ignored the Display sheet entirely (AUDIT5 A3). Logs keep a monospace
     face, which their column alignment needs, but are still sized by the
     reader; 0.88 evens out monospace's larger x-height. */
  #paper.plain { white-space: pre-wrap; overflow-wrap: anywhere; }
  #paper.plain.mono,
  .sr-user-font #paper.plain.mono {
    font-family: ui-monospace, Menlo, Consolas, monospace !important;
    font-size: calc(var(--sr-font-size) * 0.88);
  }

  /* EPUB chapters are concatenated; give each a visible break. */
  .sr-chapter + .sr-chapter { border-top: 1px solid var(--sr-border); margin-top: 2.4em; padding-top: 2.4em; }

  /* Comic pages are real pages: full-bleed, separated by the gutter. */
  .sr-comic img { display: block; width: 100%; margin: 0 auto 10px; background: #fff; }
  /* Pages arrive a few at a time (AUDIT5 A1). Until one does it holds a
     page-shaped space, so the pages below it are near their final positions
     and the counter is right before the images land. */
  .sr-comic img:not([src]) { aspect-ratio: 2 / 3; }
  /* A page too large to load. It is still a page: it keeps its place in the
     count and says why it is empty, instead of the book silently skipping it. */
  .sr-missing {
    display: inline-block; padding: 6px 10px; border-radius: 6px;
    background: var(--sr-alt); color: var(--sr-dim); font-size: 14px;
  }
  .sr-comic .sr-missing {
    display: flex; border-radius: 0; align-items: center; justify-content: center;
    aspect-ratio: 2 / 3; margin: 0 auto 10px; padding: 24px;
    background: var(--sr-alt); color: var(--sr-dim);
    font-size: 14px; text-align: center;
  }

  /* Fixed-layout EPUB pages (AUDIT5 X3): each keeps its designed size and is
     zoomed to the screen width by the viewer (sizeFixedPages). The page is
     its own world: its own colours on white, its own type, nothing escaping
     the box. The reader's font and size controls do not reach inside. */
  .sr-chapter.sr-fxl + .sr-chapter.sr-fxl { border-top: 0; margin-top: 0; padding-top: 0; }
  .sr-fxl { margin: 0 auto 10px; overflow: hidden; background: #fff; }
  .sr-fxl-inner {
    position: relative; overflow: hidden; contain: paint;
    color: #000; background: #fff;
    font-size: 16px; line-height: normal; text-align: left;
  }
  .sr-fxl-inner img, .sr-fxl-inner svg { max-width: none; }

  /* Slides (PPTX, ODP) as reading pages, one card each (AUDIT5 X3). */
  .sr-pages { padding: 12px 10px 0; }
  .sr-slide {
    margin: 0 auto 14px; max-width: 760px; padding: 18px var(--sr-margin) 14px;
    background: var(--sr-paper); color: var(--sr-ink); border-radius: 10px;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.18);
  }
  .sr-slide > h2 { margin-top: 0.2em; }
  .sr-slide img { display: block; max-width: 100%; height: auto; margin: 0.6em auto; }
  .sr-slide-num { font-size: 12px; color: var(--sr-dim); letter-spacing: 0.04em; text-transform: uppercase; }
  .sr-slide-notes {
    margin-top: 1em; padding: 0.6em 0.8em; border-left: 3px solid var(--sr-border);
    color: var(--sr-dim); font-size: 0.92em;
  }
  .sr-slide-notes-label { font-size: 12px; font-weight: 600; margin-bottom: 0.2em; }

  /* A tab character in RTF and ODT text: a visible gap. */
  .sr-tabstop { display: inline-block; min-width: 2em; }

  /* Notebooks (AUDIT5 X3): cells, their prompts and outputs. */
  .sr-nb-cell { margin: 1em 0; }
  .sr-nb-label { font-size: 12px; color: var(--sr-dim); font-family: ui-monospace, Menlo, Consolas, monospace; }
  .sr-nb-out { margin-top: 0.4em; padding-left: 0.6em; border-left: 3px solid var(--sr-border); }
  .sr-nb-out pre { margin: 0.3em 0; }
  .sr-nb-out img { display: block; max-width: 100%; height: auto; background: #fff; }
  .sr-nb-error, .sr-nb-stderr { color: #d9443a; }
  .sr-nb-note { font-size: 13px; color: var(--sr-dim); }

  /* E-mail (AUDIT5 X3): the header block, attachments, forwarded mail. */
  .sr-mail-head { padding-bottom: 0.8em; margin-bottom: 1em; border-bottom: 1px solid var(--sr-border); font-size: 0.92em; }
  .sr-mail-head h2 { margin: 0 0 0.4em; }
  .sr-mail-key { color: var(--sr-dim); display: inline-block; min-width: 3.2em; }
  .sr-mail-attachments { margin-top: 1.4em; padding-top: 0.8em; border-top: 1px solid var(--sr-border); font-size: 0.92em; }
  .sr-mail-size { color: var(--sr-dim); }
  .sr-mail-forward { margin: 1.4em 0 0; padding-left: 0.8em; border-left: 3px solid var(--sr-border); }

  #err { padding: 24px; color: var(--sr-dim); text-align: center; font-size: 14px; }
</style>
</head>
<body>
<div id="paper"></div>
${
    /*
     * `== null`, not `=== undefined`.
     *
     * The only caller passes `useRef(payload).current`, and on a cold open that
     * state initialises to **`null`** rather than being absent — so the strict
     * check let a null through, `JSON.stringify` turned it into the four
     * characters `null`, and the boot code below found a present island holding
     * nothing. `render(null)` then threw on `payload.mode` and the reader showed
     * "Couldn't open this file" for every WebView format on its first open.
     *
     * Loose equality is the whole point here: absent and empty must behave the
     * same, because both mean "the host has nothing to inline yet".
     */
    initialPayload == null
      ? ''
      : /*
         * Every < becomes the JSON escape sequence for it.
         *
         * A JSON island is a raw-text element, so the only thing that can end
         * it early is a closing script tag -- and the content is an arbitrary
         * file, which may well contain one. Escaping is content-preserving:
         * JSON.parse decodes it straight back.
         *
         * **Note the doubled backslash below.** This is a template literal, so
         * a single one would be the character < itself and the replacement
         * would be a silent no-op -- which is exactly what the test for this
         * caught on the first attempt.
         */
        `<script id="sr-initial" type="application/json">${JSON.stringify(initialPayload).replace(
          /</g,
          '\\u003c',
        )}</script>`
  }
<script nonce="${nonce}">
var SR_CONFIG = ${scriptConfig({ debug, initialScroll })};
${VIEWER_SCRIPT}
</script>
</body>
</html>`
}
