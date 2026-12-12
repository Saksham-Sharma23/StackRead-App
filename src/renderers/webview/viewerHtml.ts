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
   * ([AUDIT2 §2.1](../../AUDIT2.md)).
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
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0;
    background: ${theme.gutter};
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

  /* ---- paper mode: A4-proportioned sheets on a grey gutter ---- */
  #paper {
    margin: 0 auto;
    background: var(--sr-paper);
    box-shadow: 0 1px 6px rgba(0,0,0,0.28);
    /* Page separators are painted, not DOM nodes, so they cost nothing to
       scroll past and never interfere with text selection. */
    background-repeat: repeat-y;
  }
  #paper.paper-mode {
    padding: 34px var(--sr-margin) 60px;
  }

  /* ---- flow / items modes fill the screen instead ---- */
  #paper.flow-mode  { background: ${theme.bg}; box-shadow: none; padding: 14px 14px 60px; max-width: none; }
  #paper.items-mode { background: ${theme.gutter}; box-shadow: none; padding: 0 0 60px; max-width: none; }

  h1, h2, h3, h4 { line-height: 1.28; margin: 1.6em 0 .6em; font-weight: 650; }
  h1 { font-size: 1.7em; } h2 { font-size: 1.4em; } h3 { font-size: 1.18em; }
  p { margin: 0 0 1em; }
  a { color: var(--sr-link, ${theme.accent}); }
  hr { border: 0; border-top: 1px solid ${theme.border}; margin: 1.8em 0; }
  blockquote {
    margin: 1em 0; padding: .2em 0 .2em 1em;
    border-left: 3px solid ${theme.border}; color: ${theme.fgDim};
  }
  code {
    background: var(--sr-code, ${theme.surfaceAlt});
    padding: .15em .38em; border-radius: 4px;
    font: .88em/1.5 ui-monospace, Menlo, Consolas, monospace;
  }
  pre {
    background: var(--sr-code, ${theme.surfaceAlt});
    padding: 12px 14px; border-radius: 9px;
    overflow-x: auto;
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
    border: 1px solid ${theme.border};
    padding: 7px 10px;
    text-align: left;
    white-space: nowrap;
  }
  /* Wide tables (AUDIT5 D7). An overflowing table fades out at its right edge,
     so it reads as cut off and scrollable rather than simply ending; the fade
     goes once it is scrolled to the end. */
  .sr-scroll-x.sr-overflow {
    -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 36px), transparent);
    mask-image: linear-gradient(to right, #000 calc(100% - 36px), transparent);
  }
  .sr-scroll-x.sr-overflow.sr-at-end { -webkit-mask-image: none; mask-image: none; }
  /* Fit columns: the whole sheet at the page's width, cells wrapping. */
  #paper.sr-fit table { width: 100%; min-width: 0; table-layout: fixed; font-size: 12px; }
  #paper.sr-fit th, #paper.sr-fit td { white-space: normal; overflow-wrap: anywhere; padding: 5px 6px; }
  .sr-table-hint, .sr-fit-toggle {
    position: fixed; z-index: 20; border-radius: 18px;
    background: rgba(20, 20, 26, 0.88); color: #fff; font-size: 13px;
  }
  .sr-table-hint {
    left: 50%; bottom: 84px; transform: translateX(-50%);
    padding: 8px 14px; max-width: 86vw; text-align: center;
    transition: opacity 400ms; pointer-events: none;
  }
  .sr-fit-toggle { right: 14px; bottom: 84px; padding: 8px 14px; border: 0; font-weight: 600; }
  /* A Markdown table is prose, not a grid: its cells wrap and the table fits
     the page when it can, scrolling only past min-content (markdown.ts). */
  table.sr-md { width: auto; min-width: 0; font-size: 0.9em; }
  table.sr-md th, table.sr-md td { white-space: normal; }
  li.sr-task { list-style: none; margin-left: -1.2em; }
  .sr-md-img { font-style: italic; color: ${theme.fgDim}; }
  thead th {
    position: sticky;
    top: 0;
    z-index: 2;
    background: ${theme.surfaceAlt};
    font-weight: 600;
  }

  /* ---- spreadsheet grid: column letters across, row numbers down ----
     Both are pinned, and the corner cell is pinned on both axes so it stays
     put while scrolling in either direction. */
  .sr-grid .sr-colhead {
    text-align: center;
    min-width: 72px;
    color: ${theme.fgDim};
    font-weight: 600;
  }
  .sr-grid .sr-rowhead {
    position: sticky;
    left: 0;
    z-index: 2;
    min-width: 44px;
    text-align: right;
    background: ${theme.surfaceAlt};
    color: ${theme.fgDim};
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }
  .sr-grid .sr-corner {
    position: sticky;
    left: 0;
    top: 0;
    z-index: 4;
    min-width: 44px;
    background: ${theme.surfaceAlt};
  }
  .sr-grid thead th { z-index: 3; }
  .sr-grid td { background: ${theme.surface}; }

  /* ---- sheet tabs ---- */
  .sr-tabs {
    position: sticky; top: 0; z-index: 3;
    display: flex; gap: 6px; overflow-x: auto;
    padding: 8px 2px; margin-bottom: 4px;
    background: ${theme.bg};
    border-bottom: 1px solid ${theme.border};
  }
  .sr-tab {
    flex: 0 0 auto;
    padding: 6px 13px; border-radius: 7px;
    border: 1px solid ${theme.border};
    background: ${theme.surfaceAlt}; color: ${theme.fgDim};
    font-size: 13px; font-weight: 500;
  }
  .sr-tab.active { background: ${theme.accent}; border-color: ${theme.accent}; color: #fff; }
  .sr-sheet { display: none; }
  .sr-sheet.active { display: block; }
  /* A book keeps its own typefaces (bookCss.ts) until the reader picks one in
     the Display sheet; then the reader's choice wins everywhere but code. The
     book's CSS has had every !important removed, so this one always holds. */
  .sr-user-font #paper,
  .sr-user-font #paper *:not(pre):not(code):not(kbd):not(samp) {
    font-family: var(--sr-font) !important;
  }

  /* Shown above a grid cut to the sheetGrid.ts limits. */
  .sr-sheet-note {
    margin: 6px 2px 8px; font-size: 13px; line-height: 1.4;
    color: ${theme.fgDim};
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
  .sr-chapter + .sr-chapter { border-top: 1px solid ${theme.border}; margin-top: 2.4em; padding-top: 2.4em; }

  /* Comic pages are real pages: full-bleed, separated by the gutter. */
  .sr-comic img { display: block; width: 100%; margin: 0 auto 10px; background: #fff; }
  /* Pages arrive a few at a time (AUDIT5 A1). Until one does it holds a
     page-shaped space, so the pages below it are near their final positions
     and the counter is right before the images land. */
  .sr-comic img:not([src]) { aspect-ratio: 2 / 3; }
  /* A page too large to load. It is still a page: it keeps its place in the
     count and says why it is empty, instead of the book silently skipping it. */
  .sr-comic .sr-missing {
    display: flex; align-items: center; justify-content: center;
    aspect-ratio: 2 / 3; margin: 0 auto 10px; padding: 24px;
    background: ${theme.surfaceAlt}; color: ${theme.fgDim};
    font-size: 14px; text-align: center;
  }

  #err { padding: 24px; color: ${theme.fgDim}; text-align: center; font-size: 14px; }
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
(function () {
  var post = function (msg) {
    if (window.ReactNativeWebView) {
      window.ReactNativeWebView.postMessage(JSON.stringify(msg));
    }
  };

  var el = document.getElementById('paper');
  var mode = 'paper';        // 'paper' | 'items' | 'flow'
  var pageHeight = 0;        // px between painted separators (cosmetic only)
  var itemTops = [];         // page offsets (items mode)

  /*
   * How many anchors and item images have already been measured.
   *
   * Content is only ever *appended* -- appendChunk uses
   * insertAdjacentHTML('beforeend') -- so an offsetTop read before a batch is
   * still correct after it. These let an append measure only what arrived,
   * instead of re-reading the whole document once per batch.
   *
   * Reset by any full measure, which is every call site except the append.
   */
  var measuredAnchors = 0;
  var measuredItems = 0;

  /**
   * Page count supplied by native, derived from the document's **content**.
   *
   * The previous build divided rendered height by a fixed box, which made the
   * total depend on screen size and font — a 145-page book reported 295 and the
   * number changed on rotation. Layout no longer decides how many pages exist;
   * it only decides where they fall on screen.
   */
  var contentPages = 0;
  /** Offsets of publisher page boundaries, when the book declares them. */
  var pbTops = [];
  var pbLabels = [];

  /**
   * Scrollable range in px, refreshed by every measure().
   *
   * Cached because reading document.body.scrollHeight forces the browser to
   * flush layout, and the scroll handler needs this value sixty times a second.
   * Anything that can change it already re-measures.
   *
   * No backticks in this comment, deliberately: this whole file is one
   * template literal, so a backtick here terminates it and the build fails
   * with errors pointing somewhere else entirely.
   */
  var scrollRange = 0;

  /**
   * A text-offset restore waiting for the content that contains it.
   *
   * The anchor twin of pendingScroll: with progressive delivery a saved
   * position can name text that has not been appended yet.
   */
  var pendingAnchor = 0;

  /*
   * Requests that arrived before the content they address.
   *
   * A book is delivered progressively, so a restored scroll position or a TOC
   * jump can name somewhere that has not been appended yet. Silently dropping
   * those is what the two-state boot/ready split already guards against for the
   * first paint; these cover the same hazard for the batches after it.
   *
   * Retried by appendChunk as content lands, and cleared once satisfied so a
   * later batch cannot yank a reader who has since scrolled somewhere else.
   */
  var pendingScroll = 0;
  var pendingHref = null;

  /*
   * Whether every batch of the current document has arrived.
   *
   * A followed link whose target is not in the DOM is parked in pendingHref
   * only while more content is coming; once the document is complete, a missing
   * target is simply missing, and parking it would make a later, unrelated
   * append jump the reader somewhere they never asked to go.
   */
  var streamingDone = true;

  /** A4 proportion, used only to space the painted separators. */
  var PAGE_ASPECT = 1.414;
  /** Comfortable reading measure. */
  var MAX_PAPER_WIDTH = 704;   // 44rem

  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /*
   * Wide tables (AUDIT5 D7).
   *
   * Sideways scrolling inside a table is a two-finger drag, because a
   * one-finger horizontal drag belongs to the pager (it turns the file). Nobody
   * would find that on their own, so: an overflowing table fades at its right
   * edge, the first one in a document brings up a short hint saying how to
   * scroll it, and a spreadsheet gets a Fit columns button that sets the whole
   * sheet at the page's width instead.
   *
   * The button and hint are made here, by the viewer, never by content, so no
   * sanitiser is asked to allow them.
   */
  var tableHintShown = false;
  var fitButton = null;

  function setupTables() {
    var boxes = el.querySelectorAll('.sr-scroll-x');
    var any = false;
    for (var i = 0; i < boxes.length; i++) {
      var box = boxes[i];
      var wide = box.scrollWidth > box.clientWidth + 2;
      box.classList.toggle('sr-overflow', wide);
      markTableEnd(box);
      if (wide) any = true;
    }
    if (any && !tableHintShown && !el.classList.contains('sr-fit')) {
      tableHintShown = true;
      var hint = document.createElement('div');
      hint.className = 'sr-table-hint';
      hint.textContent = 'Drag with two fingers to scroll wide tables sideways';
      document.body.appendChild(hint);
      setTimeout(function () { hint.style.opacity = '0'; }, 3500);
      setTimeout(function () { if (hint.parentNode) hint.parentNode.removeChild(hint); }, 4200);
    }
    var sheet = el.querySelector('.sr-sheet');
    if (sheet && (any || el.classList.contains('sr-fit')) && !fitButton) {
      fitButton = document.createElement('button');
      fitButton.className = 'sr-fit-toggle';
      fitButton.textContent = 'Fit columns';
      fitButton.setAttribute('aria-pressed', 'false');
      fitButton.addEventListener('click', function (e) {
        e.stopPropagation();
        var on = el.classList.toggle('sr-fit');
        fitButton.textContent = on ? 'Actual width' : 'Fit columns';
        fitButton.setAttribute('aria-pressed', on ? 'true' : 'false');
        measure();
        setupTables();
      });
      document.body.appendChild(fitButton);
    } else if (!sheet && fitButton) {
      fitButton.parentNode.removeChild(fitButton);
      fitButton = null;
    }
  }

  function markTableEnd(box) {
    box.classList.toggle('sr-at-end', box.scrollLeft + box.clientWidth >= box.scrollWidth - 2);
  }

  /**
   * Decodes a text file the host could not.
   *
   * Hermes has no decoders for legacy encodings, so for a file that is not
   * UTF-8 the host sends the raw bytes as base64 with the encoding it detected
   * (textEncoding.ts), and Chromium's TextDecoder, which knows every WHATWG
   * encoding, does the decoding here (AUDIT5 A4). A label this WebView does not
   * know falls back to windows-1252, which never fails and keeps ASCII intact.
   */
  function decodeText(b64, label) {
    var binary = atob(b64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    var decoder;
    try { decoder = new TextDecoder(label); } catch (e) { decoder = new TextDecoder('windows-1252'); }
    return decoder.decode(bytes);
  }

  /**
   * Strip anything executable or remote-loading from file-supplied HTML.
   * The analogue of the desktop app's DOMPurify pass.
   */
  function sanitize(html) {
    var doc = new DOMParser().parseFromString(html, 'text/html');

    var kill = doc.querySelectorAll('script, iframe, object, embed, link, meta, base, form, style');
    for (var i = 0; i < kill.length; i++) kill[i].parentNode.removeChild(kill[i]);

    var all = doc.body ? doc.body.querySelectorAll('*') : [];
    for (var j = 0; j < all.length; j++) {
      var node = all[j];
      var attrs = Array.prototype.slice.call(node.attributes || []);
      for (var k = 0; k < attrs.length; k++) {
        var name = attrs[k].name.toLowerCase();
        /*
         * Namespaced handlers count too.
         *
         * \`indexOf('on') === 0\` misses \`ev:onload\` and \`xlink:onclick\`,
         * which the native pre-pass already strips. The two passes disagreeing
         * about what an event handler *is* is how the weaker one ends up
         * trusted.
         */
        var local = name.indexOf(':') >= 0 ? name.slice(name.indexOf(':') + 1) : name;

        if (local.indexOf('on') === 0) {
          node.removeAttribute(attrs[k].name);
        } else if (local === 'style') {
          // Typography and spacing only -- the same rule as the native pass.
          var style = safeInlineStyle(attrs[k].value || '');
          if (style) node.setAttribute(attrs[k].name, style);
          else node.removeAttribute(attrs[k].name);
        } else if (isUrlAttr(local) && isExecutableScheme(attrs[k].value || '')) {
          node.removeAttribute(attrs[k].name);
        }
      }
    }
    return doc.body ? doc.body.innerHTML : '';
  }

  /**
   * Inline style properties a document may keep, and the value rule.
   *
   * The same list and rule as INLINE_STYLE_PROPS / SAFE_STYLE_VALUE in
   * sanitize.ts, held equal by sanitize.test.ts. Colour, background, position
   * and size go; so does any value with a paren, backslash, ampersand, slash,
   * angle bracket or at-sign, which is every way CSS can load or hide anything.
   */
  var INLINE_STYLE_PROPS = [
    'text-align',
    'text-indent',
    'text-decoration',
    'text-decoration-line',
    'text-decoration-style',
    'text-transform',
    'font-style',
    'font-weight',
    'font-variant',
    'font-size',
    'font-family',
    'vertical-align',
    'letter-spacing',
    'word-spacing',
    'white-space',
    'margin',
    'margin-top',
    'margin-right',
    'margin-bottom',
    'margin-left',
    'padding',
    'padding-top',
    'padding-right',
    'padding-bottom',
    'padding-left',
    'list-style-type',
    'display',
  ];
  var SAFE_STYLE_VALUE = /^[\\w\\s.,%#'"+-]*$/;

  function safeInlineStyle(raw) {
    var kept = [];
    var decls = String(raw).split(';');
    for (var i = 0; i < decls.length; i++) {
      var at = decls[i].indexOf(':');
      if (at < 0) continue;
      var prop = decls[i].slice(0, at).trim().toLowerCase();
      var value = decls[i].slice(at + 1).replace(/!\\s*important/gi, '').trim();
      if (!value || INLINE_STYLE_PROPS.indexOf(prop) < 0) continue;
      if (!SAFE_STYLE_VALUE.test(value)) continue;
      kept.push(prop + ':' + value);
    }
    return kept.join(';');
  }

  /**
   * Attributes whose value the browser will fetch or execute.
   *
   * Matched on the *local* name, so \`xlink:href\` is covered — it was not
   * before, while the native pre-pass in \`sanitize.ts\` did cover it. Same list
   * as that pass, deliberately: two sanitisers that disagree about their own
   * scope are worse than one, because the gap is invisible in both.
   */
  function isUrlAttr(local) {
    return (
      local === 'href' ||
      local === 'src' ||
      local === 'action' ||
      local === 'formaction' ||
      local === 'data' ||
      local === 'poster'
    );
  }

  /**
   * Whether an attribute value resolves to an executable scheme.
   *
   * The previous test was \`/^(javascript|data:text\\/html|vbscript):/\` against a
   * value that had only been trimmed and lowercased — **no entity decoding and
   * no control-character stripping** — so \`java&#09;script:\` walked straight
   * past it. The browser's URL parser decodes those before deciding what to do,
   * so anything comparing against a raw string is checking a different value
   * from the one that will actually be used.
   *
   * This mirrors \`attrValue\` + \`EXECUTABLE_SCHEME\` in
   * [sanitize.ts](sanitize.ts). That module's header calls this DOM pass "the
   * stronger of the two" on the grounds that it works on a parsed tree rather
   * than on regexes — true of its *structural* half, and it was not true of the
   * scheme check until now.
   */
  function isExecutableScheme(raw) {
    var v = String(raw);

    // Numeric entities first: \`&#x6a;\` and \`&#106;\` are both 'j'.
    v = v.replace(/&#x([0-9a-f]+);?/gi, function (_, h) {
      return String.fromCharCode(parseInt(h, 16));
    });
    v = v.replace(/&#(\\d+);?/g, function (_, d) {
      return String.fromCharCode(parseInt(d, 10));
    });
    v = v.replace(/&(tab|newline);/gi, ' ');

    // Then every control character and space, which is the padding trick:
    // \`java\\tscript:\` and \`java script:\` both reach the parser as one word.
    v = v.replace(/[\\u0000-\\u0020]/g, '').toLowerCase();

    return (
      v.indexOf('javascript:') === 0 ||
      v.indexOf('vbscript:') === 0 ||
      v.indexOf('data:text/html') === 0
    );
  }

  // ---------------------------------------------------------------- layout --

  /**
   * Recomputes page geometry.
   *
   * Runs after render and on every resize, so rotating the phone produces a new
   * (correct) page count rather than freezing the old one.
   */
  /*
   * Timing threshold for a single measure(), in ms.
   *
   * One frame at 60Hz. Anything over it dropped a frame, which is the only
   * definition of "long task" that matters to a reader scrolling a book.
   */
  var SR_DEBUG = ${debug ? 'true' : 'false'};
  var SR_LONG_TASK_MS = 16;

  /**
   * measure(), wrapped so the host can see when it becomes expensive.
   *
   * The real work is in measureImpl below; this exists only to time it. It is
   * a branch on a constant rather than two different emitted scripts, so the
   * viewer the tests parse is byte-for-byte the viewer that ships apart from
   * one boolean.
   *
   * Worth timing specifically because appendChunk calls it once per delivered
   * batch and it walks every page anchor in the document -- so on a long book
   * the cost grows with each batch rather than staying flat. Watching this
   * number stop growing is how R3-1 is verified.
   */
  function measure(incremental) {
    if (!SR_DEBUG) { measureImpl(incremental); return; }
    var t0 = Date.now();
    measureImpl(incremental);
    var dt = Date.now() - t0;
    if (dt > SR_LONG_TASK_MS) post({ type: 'perf', ms: dt, anchors: pbTops.length });
  }

  function measureImpl(incremental) {
    if (mode === 'paper') {
      var width = Math.min(MAX_PAPER_WIDTH, window.innerWidth);
      el.style.maxWidth = width + 'px';
      pageHeight = Math.round(width * PAGE_ASPECT);

      // Paint a separator line at every page boundary.
      el.style.backgroundImage =
        'repeating-linear-gradient(to bottom,' +
        'transparent 0px,' +
        'transparent ' + (pageHeight - 2) + 'px,' +
        '${theme.border} ' + (pageHeight - 2) + 'px,' +
        '${theme.border} ' + pageHeight + 'px)';
      el.style.backgroundSize = '100% ' + pageHeight + 'px';
    } else if (mode === 'items') {
      // Real pages: record where each one starts.
      // Every page, including one too large to load, which still has a number.
      var imgs = el.querySelectorAll('.sr-comic > img, .sr-comic > .sr-missing');
      if (!incremental) { itemTops = []; measuredItems = 0; }
      for (var i = measuredItems; i < imgs.length; i++) itemTops.push(imgs[i].offsetTop);
      measuredItems = imgs.length;
    }

    /*
     * Publisher page boundaries, if this book declared any.
     *
     * Only anchors added since the last measure are read. Each offsetTop on a
     * freshly mutated DOM forces a layout flush, and appendChunk calls this
     * once per delivered batch -- so re-reading every anchor made loading a
     * 600-page book O(batches x pages) forced layouts, over a document that
     * grew with each one. That is why a long book got progressively janky
     * *while* it loaded rather than being uniformly slow.
     *
     * Safe because content is only ever appended, so an anchor measured
     * before a batch has an unchanged offsetTop after it. Everything that can
     * move an existing anchor -- a resize, a font change, an image finishing
     * decode, a whole new document -- takes the full path instead.
     */
    var breaks = el.querySelectorAll('.sr-pb');
    if (!incremental) { pbTops = []; pbLabels = []; measuredAnchors = 0; }
    for (var b = measuredAnchors; b < breaks.length; b++) {
      pbTops.push(breaks[b].offsetTop);
      pbLabels.push(breaks[b].getAttribute('data-page') || String(b + 1));
    }
    measuredAnchors = breaks.length;

    /*
     * Scrollable range, cached here rather than read per frame.
     *
     * \`progress()\` runs on every scroll frame and read
     * \`document.body.scrollHeight\` each time, which forces a synchronous
     * layout — the browser must flush pending style and reflow work before it
     * can answer. That is the expensive half of the scroll handler, and it
     * survived the change that stopped *posting* unchanged frames: the read
     * happens before any comparison can skip it.
     *
     * Free to cache here because this function has already forced layout by
     * reading \`offsetTop\` above, and the value changes only when something
     * re-measures — a resize, an appended batch, an image finishing decode —
     * all of which call \`measure()\`.
     */
    scrollRange = document.body.scrollHeight - window.innerHeight;
  }

  function totalPages() {
    if (mode === 'flow') return 0;                 // a grid has no pages
    if (mode === 'items') return itemTops.length;
    if (pbTops.length) return pbTops.length;       // the publisher's own count
    return contentPages || 1;
  }

  /**
   * How far through the document we are, 0..1.
   *
   * Reads the cached range from \`measure()\`. See there for why this must not
   * touch \`scrollHeight\` itself: it runs on every scroll frame, and that
   * property forces a layout flush.
   */
  function progress() {
    if (scrollRange <= 0) return 0;
    return Math.min(1, Math.max(0, window.scrollY / scrollRange));
  }

  /**
   * The anchor array in play, or null when pages are estimated from characters.
   *
   * Extracted so \`currentPage\` and \`seekToPage\` cannot disagree about which
   * array they are addressing — they are inverse operations over the same
   * index, and a mismatch shows up as a seek landing one page off.
   */
  function activeAnchors() {
    if (mode === 'items') return itemTops;
    return pbTops.length ? pbTops : null;
  }

  /**
   * 1-based index of the last anchor at or above \`y\`, by binary search.
   *
   * Anchors are \`offsetTop\` values collected in document order, so the array is
   * sorted by construction — which is what makes a binary search valid here.
   * The previous linear scan ran on every scroll frame, so a 1200-page book
   * cost up to 1200 comparisons at 60fps; this is ~11.
   *
   * Returns at least 1: being above the first anchor still means page one.
   */
  function anchorIndexAt(anchors, y) {
    var lo = 0;
    var hi = anchors.length - 1;
    var found = 0;
    while (lo <= hi) {
      // (lo + hi) >>> 1 rather than Math.floor: same result, and it cannot
      // overflow into a float on a pathological array length.
      var mid = (lo + hi) >>> 1;
      if (anchors[mid] <= y) { found = mid + 1; lo = mid + 1; }
      else hi = mid - 1;
    }
    return Math.max(1, found);
  }

  function currentPage() {
    var total = totalPages();
    if (!total) return 0;

    // Anchored positions: the last boundary scrolled past. This is what gives a
    // reflowable book its true print page number.
    var anchors = activeAnchors();
    if (anchors) {
      // The 0.35 bias asks "what page is the reader looking at", not "what page
      // starts at the top edge" — a boundary just above the fold has already
      // been read past.
      return anchorIndexAt(anchors, window.scrollY + window.innerHeight * 0.35);
    }

    // Estimated pages: position is proportional, because the count comes from
    // character totals rather than anything measurable on screen.
    return Math.min(total, Math.max(1, Math.round(progress() * (total - 1)) + 1));
  }

  /** The label to show — a print page number can be roman numerals. */
  function currentLabel() {
    if (pbTops.length) {
      var p = currentPage();
      return pbLabels[p - 1] || String(p);
    }
    return String(currentPage());
  }

  /*
   * The last position actually posted, so an unchanged frame can be dropped.
   *
   * Every 'pos' message is a JSON string across the bridge, and the native
   * handler answers it with three MMKV reads, up to three writes and a Zustand
   * set. At 60fps that is the single busiest path in the app — and during a
   * long flick almost every frame reports the *same page*, because a page is
   * hundreds of pixels tall. Only \`scrollY\` and \`percent\` really move.
   *
   * Initialised to -1 rather than 0 so the very first report always sends: page
   * 0 is a real value for a document still measuring, and starting at 0 would
   * swallow it.
   */
  var lastCurrent = -1;
  var lastTotal = -1;
  var lastPercent = -1;
  var lastScrollY = -1;

  /**
   * Post the current position, unless nothing a consumer cares about moved.
   *
   * \`force\` bypasses the comparison, for the callers that must always deliver:
   * a seek has to confirm where it landed even if it landed where it started,
   * or the native side keeps waiting on a jump it thinks never completed.
   */
  function reportPosition(force) {
    var current = currentPage();
    var total = totalPages();
    var percent = Math.round(progress() * 100);
    var scrollY = Math.round(window.scrollY);

    /*
     * Scroll offset is compared to the *whole pixel*, not the raw float.
     *
     * A momentum scroll produces sub-pixel offsets, so the raw value differs on
     * every single frame and this check would never fire. Rounding costs
     * nothing — the value is only used to restore position, where a pixel is
     * far below what anyone notices.
     */
    if (
      !force &&
      current === lastCurrent &&
      total === lastTotal &&
      percent === lastPercent &&
      scrollY === lastScrollY
    ) {
      return;
    }

    lastCurrent = current;
    lastTotal = total;
    lastPercent = percent;
    lastScrollY = scrollY;

    post({
      type: 'pos',
      current: current,
      total: total,
      label: currentLabel(),
      percent: percent,
      scrollY: scrollY,
    });

    scheduleAnchorReport();
  }

  /*
   * The anchor is reported on settle, never per frame.
   *
   * Computing it walks the text index and measures a Range per probe -- ~11
   * measurements for a binary search, each forcing layout. That is nothing
   * once, and ruinous sixty times a second. A reading position only needs to be
   * durable, not live: the scroll offset already tracks the finger, and this
   * lands a moment after the finger stops.
   */
  var anchorTimer = null;
  function scheduleAnchorReport() {
    if (anchorTimer) clearTimeout(anchorTimer);
    anchorTimer = setTimeout(function () {
      anchorTimer = null;
      var offset = anchorAtTop();
      if (offset >= 0) post({ type: 'anchor', offset: offset });
    }, 250);
  }

  var ticking = false;
  window.addEventListener('scroll', function () {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(function () {
      ticking = false;
      reportPosition();
    });
  }, { passive: true });

  window.addEventListener('resize', function () {
    measure();
    reportPosition(true);
  });

  /** Scrolls to a page, serving seek requests from the native scrollbar. */
  function seekToPage(page) {
    var total = totalPages();
    if (!total) return;
    var target = Math.min(total, Math.max(1, page));

    var anchors = activeAnchors();
    var y;
    if (anchors) {
      y = anchors[target - 1] || 0;
    } else {
      // Estimated pages have no anchor, so seek proportionally through the
      // scrollable range — consistent with how the position is reported, which
      // is why both read the same cached value rather than measuring here.
      y = total > 1 ? ((target - 1) / (total - 1)) * scrollRange : 0;
    }

    window.scrollTo(0, y);
    reportPosition(true);
  }

  /** Scrolls to a TOC target, matched against the chapter it came from. */
  /** The element an href points at, if it is in the DOM yet. */
  function findHrefTarget(href) {
    var hash = href.indexOf('#');
    var path = hash >= 0 ? href.slice(0, hash) : href;
    var frag = hash >= 0 ? href.slice(hash + 1) : null;

    var node = null;
    if (frag) node = el.querySelector('[id="' + cssEscape(frag) + '"]');
    if (!node && path) {
      // Chapters carry their source path, so a fragment-less link still lands.
      var chapters = el.querySelectorAll('.sr-chapter');
      for (var i = 0; i < chapters.length; i++) {
        var src = chapters[i].getAttribute('data-src') || '';
        if (src === path || src.indexOf(path) >= 0 || path.indexOf(src) >= 0) {
          node = chapters[i];
          break;
        }
      }
    }
    return node;
  }

  function seekToHref(href) {
    if (!href) return;
    var node = findHrefTarget(href);
    /*
     * Not here yet.
     *
     * With progressive delivery a chapter link can name content still in
     * flight, so remember it and let appendChunk retry rather than dropping the
     * tap. Before streaming this branch was unreachable, which is why it simply
     * returned.
     */
    if (!node) {
      pendingHref = href;
      return;
    }

    // Satisfied: drop any competing restore so the two cannot fight over the
    // scroll position as later batches land.
    pendingHref = null;
    pendingScroll = 0;

    window.scrollTo(0, node.offsetTop);
    reportPosition(true);
  }

  /* ==================== find in document ====================
   *
   * Search over a flat index of the document's text nodes, not over the DOM.
   *
   * Why not window.find(): it cannot report how many matches exist, cannot be
   * styled, moves the selection (which fights text selection on Android), and
   * does not survive the DOM mutations that streaming appends cause. It answers
   * "go to the next one" and nothing else this needs.
   *
   * The index is a flat array of {node, start} plus one concatenated string, so
   * a match is found by indexOf over that string and then mapped back to the
   * node and offset that contain it. That mapping is the whole trick: it means
   * the search coordinate is a character offset into the document's text, which
   * is exactly the coordinate the native side speaks (see search/types.ts) and
   * the one that survives a font change or a rotation.
   */

  /** Flat text index: parallel arrays, built once per document version. */
  var textNodes = [];
  var textStarts = [];
  var textAll = '';
  var textIndexStale = true;

  /** Current match set and where we are in it. */
  var matches = [];
  var matchIndex = -1;
  var matchQuery = '';

  /**
   * Walks every text node under the paper element, in document order.
   *
   * Skips nothing structural on purpose: page-break anchors are zero-height
   * spans with no text, and script/style never reach the viewer because the
   * sanitiser strips them before content is posted.
   */
  function buildTextIndex() {
    textNodes = [];
    textStarts = [];
    var parts = [];
    var offset = 0;

    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null, false);
    var node;
    while ((node = walker.nextNode())) {
      var value = node.nodeValue;
      if (!value) continue;
      textNodes.push(node);
      textStarts.push(offset);
      parts.push(value);
      offset += value.length;
    }

    textAll = parts.join('');
    textIndexStale = false;
  }

  /**
   * Node and offset containing a character position, by binary search.
   *
   * The same reasoning as the page anchors: textStarts is sorted by
   * construction, and a linear scan here would be O(nodes) per match on a book
   * with tens of thousands of text nodes.
   */
  function nodeAt(pos) {
    var lo = 0;
    var hi = textStarts.length - 1;
    var found = -1;
    while (lo <= hi) {
      var mid = (lo + hi) >>> 1;
      if (textStarts[mid] <= pos) { found = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    if (found < 0) return null;
    return { index: found, offset: pos - textStarts[found] };
  }

  /**
   * Builds a Range spanning [start, start+length) of the flat text.
   *
   * A match can straddle several text nodes -- "the cat" where a bold "cat"
   * starts a new node -- so start and end are resolved independently rather
   * than assuming one node holds both.
   */
  function rangeFor(start, length) {
    var from = nodeAt(start);
    var to = nodeAt(start + length - 1);
    if (!from || !to) return null;

    var range = document.createRange();
    range.setStart(textNodes[from.index], from.offset);
    range.setEnd(textNodes[to.index], to.offset + 1);
    return range;
  }

  function isSearchWordChar(ch) {
    if (!ch) return false;
    // Unicode-aware rather than \\w, which is ASCII-only and would make whole
    // word matching behave differently in Cyrillic or Greek text.
    return /[\\p{L}\\p{N}]/u.test(ch);
  }

  /**
   * Finds every match and paints them.
   *
   * Highlights are applied by wrapping each match in a mark element, from the
   * LAST match backwards. Wrapping mutates the DOM and invalidates every offset
   * after the point of mutation, so going forwards would corrupt the positions
   * of all subsequent matches. Backwards, each wrap only disturbs text after
   * itself, which has already been handled.
   */
  function runSearch(query, opts) {
    clearHighlights();
    matchQuery = query || '';
    matches = [];
    matchIndex = -1;

    if (!matchQuery) {
      post({ type: 'search', total: 0, current: 0, query: '' });
      return;
    }

    if (textIndexStale) buildTextIndex();

    var matchCase = !!(opts && opts.matchCase);
    var wholeWord = !!(opts && opts.wholeWord);
    var limit = (opts && opts.limit) || 500;

    var haystack = matchCase ? textAll : textAll.toLowerCase();
    var needle = matchCase ? matchQuery : matchQuery.toLowerCase();

    var from = 0;
    var truncated = false;
    var found = [];

    for (;;) {
      var at = haystack.indexOf(needle, from);
      if (at === -1) break;
      // Advanced before any skip, so a rejected candidate cannot loop forever.
      from = at + needle.length;

      if (wholeWord) {
        var before = at > 0 ? haystack[at - 1] : '';
        var after = at + needle.length < haystack.length ? haystack[at + needle.length] : '';
        if (isSearchWordChar(before) || isSearchWordChar(after)) continue;
      }

      if (found.length >= limit) { truncated = true; break; }
      found.push(at);
    }

    // Painted last-first: see the note above about offsets shifting.
    for (var i = found.length - 1; i >= 0; i--) {
      var range = rangeFor(found[i], needle.length);
      if (!range) continue;
      try {
        var mark = document.createElement('mark');
        mark.className = 'sr-hit';
        range.surroundContents(mark);
        matches.unshift(mark);
      } catch (e) {
        /*
         * surroundContents throws when the range partially selects a non-text
         * node -- a match spanning a tag boundary, like "the <em>cat</em>".
         * Skipping it loses one highlight rather than the whole search; the
         * count below reports what was actually painted, so navigation stays
         * consistent with what is on screen.
         */
      }
    }

    // The index describes a DOM that has just been rewritten by the wrapping.
    textIndexStale = true;

    post({
      type: 'search',
      total: matches.length,
      current: matches.length ? 1 : 0,
      truncated: truncated,
      query: matchQuery
    });

    if (matches.length) goToMatch(0);
  }

  /** Scrolls to one match and marks it current. */
  function goToMatch(index) {
    if (!matches.length) return;

    // Wraps in both directions: past the last match is the first.
    var next = ((index % matches.length) + matches.length) % matches.length;

    if (matchIndex >= 0 && matches[matchIndex]) {
      matches[matchIndex].className = 'sr-hit';
    }
    matchIndex = next;
    var mark = matches[next];
    mark.className = 'sr-hit sr-hit-current';

    // Centred rather than scrolled to the top edge: a match at the very top of
    // the viewport reads as cut off, and gives no context above it.
    var top = mark.getBoundingClientRect().top + window.scrollY;
    window.scrollTo(0, Math.max(0, top - window.innerHeight * 0.4));

    post({ type: 'search', total: matches.length, current: next + 1, query: matchQuery });
    reportPosition(true);
  }

  /* ==================== position anchors ====================
   *
   * A reading position that survives a font change, a margin change and a
   * rotation.
   *
   * scrollY does not: it is a pixel offset into a layout that every one of
   * those inputs rewrites. Page *counts* were fixed the same way long ago --
   * derived from content rather than from layout, because a count that changed
   * on rotation was a count of the screen, not of the book. This is the same
   * correction applied to position.
   *
   * The anchor is a character offset into the document's text, which is exactly
   * the coordinate the search index already speaks and the one the native side
   * models in search/types.ts. Reusing it is the point: one notion of "where in
   * the document", shared by find-in-document, position restore and anything
   * later that needs to name a spot.
   */

  /**
   * Character offset of the text currently at the top of the viewport.
   *
   * Found by walking the flat text index and asking each node where it sits.
   * That is O(nodes) and far too slow for a scroll frame -- so this is called
   * only when a position is *stored*, never on the reporting path.
   *
   * Returns -1 when there is no usable anchor: an empty document, or one whose
   * nodes are all inside collapsed elements. Callers fall back to scrollY.
   */
  function anchorAtTop() {
    if (textIndexStale) buildTextIndex();
    if (!textNodes.length) return -1;

    // A little below the top edge: the line straddling the boundary is the one
    // the reader is looking at, and anchoring to the line above it drifts the
    // restore upward a little more on every reopen.
    var targetY = window.scrollY + window.innerHeight * 0.15;

    /*
     * Binary search over nodes by vertical position.
     *
     * Text nodes are in document order, and document order is (for ordinary
     * flowing text) increasing vertical position -- so the array is sorted by
     * the key being searched. Floats and absolutely positioned elements can
     * violate that; the result is then a slightly wrong anchor rather than a
     * broken one, which is an acceptable trade for not walking every node.
     */
    var lo = 0;
    var hi = textNodes.length - 1;
    var best = 0;

    while (lo <= hi) {
      var mid = (lo + hi) >>> 1;
      var y = nodeTop(textNodes[mid]);
      if (y === null) { lo = mid + 1; continue; }
      if (y <= targetY) { best = mid; lo = mid + 1; }
      else hi = mid - 1;
    }

    return textStarts[best];
  }

  /**
   * Top of a text node in document coordinates, or null if it has no box.
   *
   * A Range is the only way to measure a text node: it has no offsetTop of its
   * own, and using its parent element would collapse every line of a long
   * paragraph to the same position -- which is precisely the resolution this
   * needs to keep.
   */
  function nodeTop(node) {
    try {
      var range = document.createRange();
      range.selectNodeContents(node);
      var rect = range.getBoundingClientRect();
      // A zero box means the node is inside something collapsed or empty.
      if (!rect || (rect.top === 0 && rect.bottom === 0)) return null;
      return rect.top + window.scrollY;
    } catch (e) {
      return null;
    }
  }

  /**
   * Scrolls so the text at the given offset is at the top of the viewport.
   *
   * Returns true when it landed, false when the offset is past what has
   * arrived -- which is a real case with progressive delivery, and the caller
   * parks the request until more content lands.
   */
  function scrollToAnchor(offset) {
    if (typeof offset !== 'number' || offset < 0) return false;
    if (textIndexStale) buildTextIndex();
    if (!textNodes.length) return false;

    var pos = nodeAt(offset);
    if (!pos) return false;

    var node = textNodes[pos.index];
    var y = nodeTop(node);
    if (y === null) return false;

    // Same 15% bias as when the anchor was taken, so storing and restoring are
    // inverse operations rather than each drifting by a fraction of a screen.
    window.scrollTo(0, Math.max(0, y - window.innerHeight * 0.15));
    return true;
  }

  /** Removes every highlight and restores the text nodes it split. */
  function clearHighlights() {
    var marks = el.querySelectorAll('mark.sr-hit');
    for (var i = 0; i < marks.length; i++) {
      var mark = marks[i];
      var parent = mark.parentNode;
      if (!parent) continue;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      // Rejoins the text nodes the wrap split, so a second search sees the
      // document as one node per run rather than three, and offsets stay
      // comparable between searches.
      parent.normalize();
    }
    matches = [];
    matchIndex = -1;
    textIndexStale = true;
  }

  function cssEscape(s) {
    return String(s).replace(/["\\\\]/g, '\\\\$&');
  }

  /**
   * Installs the reading font sent by the host: one @font-face block whose
   * faces are data: URLs, the only font source the CSP allows. An empty string
   * removes it. Re-measures once the face has actually loaded, since a new
   * typeface changes every line break.
   */
  /* ==================== taps are not long presses ====================
   *
   * A tap on the page selected a word. The host's tap gesture (the one that
   * shows and hides the reader's bars) claims the touch when the finger lifts,
   * so this page never sees the lift: it sees touchstart, then nothing, and
   * after the long-press delay decides the finger is still down -- context
   * menu, a selected word -- before a touchcancel finally arrives. Measured on
   * device: touchstart, contextmenu about 490ms later, then the cancel.
   *
   * The host knows it was a tap and says so ({type:'tap'}). That touch -- and
   * only that touch, by id -- then has its long press refused and any
   * selection it made cleared. A real long press is a new touch, so selecting
   * text by holding a finger down works exactly as before.
   */
  var touchId = 0;
  var tappedTouch = -1;

  document.addEventListener('touchstart', function () { touchId++; }, { passive: true, capture: true });

  function isPhantom() { return tappedTouch === touchId; }

  function clearPhantomSelection() {
    var s = window.getSelection();
    if (s && !s.isCollapsed) s.removeAllRanges();
  }

  function noteHostTap() {
    tappedTouch = touchId;
    // The message can arrive after the long press already fired.
    clearPhantomSelection();
  }

  document.addEventListener('contextmenu', function (e) {
    if (isPhantom()) e.preventDefault();
  }, true);

  document.addEventListener('selectionchange', function () {
    if (isPhantom()) clearPhantomSelection();
  });

  /*
   * A book's own stylesheet, installed beside the content.
   *
   * It cannot ride inside the content: sanitize() removes style elements from
   * file-supplied markup, which is right for markup and is why no book's
   * stylesheet ever applied. This one was normalised on the native side
   * (bookCss.ts) -- every rule scoped under #paper, nothing remote, fonts as
   * data: URIs -- and the CSP above still blocks anything it might have missed.
   * Written as textContent, so it is only ever CSS.
   *
   * A failure here is a book without its styling, never a failed open.
   */
  function installBookCss(css) {
    try {
      var tag = document.getElementById('sr-book');
      if (!css) {
        if (tag && tag.parentNode) tag.parentNode.removeChild(tag);
        return;
      }
      if (!tag) {
        tag = document.createElement('style');
        tag.id = 'sr-book';
        document.head.appendChild(tag);
      }
      tag.textContent = css;
      // A book's fonts change every line break once they have loaded.
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(function () { measure(); reportPosition(true); });
      }
    } catch (e) {
      post({ type: 'warn', message: 'book stylesheet: ' + String(e) });
    }
  }

  function installFont(css) {
    var el = document.getElementById('sr-font');
    if (!el) {
      el = document.createElement('style');
      el.id = 'sr-font';
      document.head.appendChild(el);
    }
    el.textContent = css || '';
    var settle = function () { measure(); reportPosition(true); };
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(settle);
    else requestAnimationFrame(settle);
  }

  /**
   * Whether a #rgb / #rrggbb colour is dark. The same test as isDarkColor in
   * the host module, which sets the page's starting color-scheme; anything
   * that is not a hex colour counts as light.
   */
  function isDarkHex(color) {
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(color).trim());
    if (!m) return false;
    var hex = m[1].length === 3 ? m[1].replace(/./g, function (c) { return c + c; }) : m[1];
    var r = parseInt(hex.slice(0, 2), 16);
    var g = parseInt(hex.slice(2, 4), 16);
    var b = parseInt(hex.slice(4, 6), 16);
    return 0.299 * r + 0.587 * g + 0.114 * b < 128;
  }

  /** Applies reader typography without touching the document itself. */
  function applySettings(s) {
    if (!s) return;
    var root = document.documentElement.style;
    if (s.fontSize) root.setProperty('--sr-font-size', s.fontSize + 'px');
    if (s.lineHeight) root.setProperty('--sr-line-height', String(s.lineHeight));
    if (s.margin != null) root.setProperty('--sr-margin', s.margin + 'px');
    if (s.paper) {
      root.setProperty('--sr-paper', s.paper);
      // The page colour decides how the browser draws its own parts --
      // scrollbars, selection, form controls -- so a dark page says so.
      root.colorScheme = isDarkHex(s.paper) ? 'dark' : 'light';
    }
    if (s.ink) root.setProperty('--sr-ink', s.ink);
    // Set by the optional looks only. An empty string removes the property,
    // which puts the stylesheet's own value back.
    if (s.fontFamily != null) {
      root.setProperty('--sr-font', s.fontFamily);
      // A reading font the user picked beats the book's own (see .sr-user-font).
      var cl = document.documentElement.classList;
      if (cl) {
        if (s.fontFamily) cl.add('sr-user-font');
        else cl.remove('sr-user-font');
      }
    }
    if (s.link != null) root.setProperty('--sr-link', s.link);
    if (s.code != null) root.setProperty('--sr-code', s.code);

    // Geometry depends on type size, so re-measure after the style lands.
    requestAnimationFrame(function () { measure(); reportPosition(true); });
  }

  // ------------------------------------------------- two-finger table pan --

  /**
   * Horizontal scrolling inside wide tables.
   *
   * Single-finger drags are left alone so the native pager still owns
   * swipe-to-change-file; moving within a wide table is a two-finger gesture.
   * Pinch-zoom is also two-fingered, so we only claim the gesture while the
   * distance between the fingers stays roughly constant.
   */
  (function () {
    var target = null, lastX = 0, startSpread = 0, panning = false;

    function spread(t) {
      var dx = t[0].clientX - t[1].clientX;
      var dy = t[0].clientY - t[1].clientY;
      return Math.sqrt(dx * dx + dy * dy);
    }
    function centroidX(t) { return (t[0].clientX + t[1].clientX) / 2; }

    document.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 2) { target = null; panning = false; return; }
      var node = e.target;
      while (node && node !== document.body) {
        if (node.classList && node.classList.contains('sr-scroll-x')) break;
        node = node.parentNode;
      }
      target = (node && node.classList && node.classList.contains('sr-scroll-x')) ? node : null;
      if (!target) return;
      lastX = centroidX(e.touches);
      startSpread = spread(e.touches);
      panning = false;
    }, { passive: true });

    document.addEventListener('touchmove', function (e) {
      if (!target || e.touches.length !== 2) return;

      var nowSpread = spread(e.touches);
      var x = centroidX(e.touches);

      // Fingers separating or closing by a meaningful amount is a pinch —
      // leave it to the browser rather than swallowing it as a pan.
      if (!panning && Math.abs(nowSpread - startSpread) > 24) { target = null; return; }

      panning = true;
      target.scrollLeft -= (x - lastX);
      markTableEnd(target);
      lastX = x;
      e.preventDefault();
    }, { passive: false });

    document.addEventListener('touchend', function () {
      target = null; panning = false;
    }, { passive: true });
  })();

  // ---------------------------------------------------------------- render --

  /** Sheet tab switching, for multi-sheet workbooks. */
  document.addEventListener('click', function (e) {
    var tab = e.target;
    if (!tab.classList || !tab.classList.contains('sr-tab')) return;

    var tabs = el.querySelectorAll('.sr-tab');
    var sheets = el.querySelectorAll('.sr-sheet');
    for (var i = 0; i < tabs.length; i++) tabs[i].classList.remove('active');
    for (var j = 0; j < sheets.length; j++) sheets[j].classList.remove('active');

    tab.classList.add('active');
    var wanted = el.querySelector('.sr-sheet[data-sheet="' + tab.getAttribute('data-sheet') + '"]');
    if (wanted) wanted.classList.add('active');

    window.scrollTo(0, 0);
    measure();
    reportPosition(true);
  });

  /* ==================== links ====================
   *
   * Every link tap is handled here and never becomes a navigation (AUDIT4 B6).
   *
   * Left to the browser, an in-book link -- a footnote, a chapter's own table of
   * contents -- resolved against about:blank and went nowhere. Worse, an
   * external one failed the WebView's origin whitelist, and react-native-webview
   * answers that by handing the URL to the OS: a book could open the browser,
   * the dialler or the store with a URL of its choosing, without asking.
   *
   * Now: in-book links scroll to their target, resolved against the chapter
   * they sit in; anything with a scheme goes to the host as a message, and the
   * host decides whether to offer it to the user. Capture phase, so the default
   * is prevented before anything else sees the click.
   */

  /** Resolves an in-book href against the path of the chapter it appears in. */
  function resolveHref(base, href) {
    if (href.charAt(0) === '#') return base + href;

    var hash = href.indexOf('#');
    var path = hash >= 0 ? href.slice(0, hash) : href;
    var frag = hash >= 0 ? href.slice(hash) : '';
    try { path = decodeURIComponent(path); } catch (e) { /* keep it as written */ }

    if (!base || path.charAt(0) === '/') return path.replace(/^[/]+/, '') + frag;

    var parts = base.split('/');
    parts.pop();
    var segs = path.split('/');
    for (var i = 0; i < segs.length; i++) {
      if (segs[i] === '.' || segs[i] === '') continue;
      if (segs[i] === '..') parts.pop();
      else parts.push(segs[i]);
    }
    return parts.join('/') + frag;
  }

  /** Scrolls to an in-book target; parks it only while more content is coming. */
  function followInternalLink(target) {
    if (findHrefTarget(target) || !streamingDone) seekToHref(target);
  }

  document.addEventListener('click', function (e) {
    var start = e.target && e.target.nodeType === 1 ? e.target : e.target && e.target.parentElement;
    var link = start && start.closest ? start.closest('a, area') : null;
    if (!link) return;

    // SVG links carry xlink:href; a link with neither is just styled text.
    var href = link.getAttribute('href') || link.getAttribute('xlink:href') || '';
    e.preventDefault();
    if (!href) return;

    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      post({ type: 'link', href: href.slice(0, 2048) });
      return;
    }

    var chapter = link.closest('.sr-chapter');
    var base = chapter ? chapter.getAttribute('data-src') || '' : '';
    followInternalLink(resolveHref(base, href));
  }, true);

  function render(payload) {
    /*
     * Nothing to render is not an error.
     *
     * Every read below assumes an object, so a falsy payload used to throw on
     * the very first property and be reported to the host as a failed open --
     * a document that had prepared perfectly well. Returning quietly is the
     * correct behaviour: the host still pushes content on 'boot', so a viewer
     * that got here with nothing simply waits for the message path.
     */
    if (!payload) return;
    try {
      mode = payload.mode || 'paper';
      contentPages = payload.totalPages || 0;
      streamingDone = !payload.streaming;
      if (payload.settings) applySettings(payload.settings);

      el.className =
        mode === 'paper' ? 'paper-mode' : mode === 'items' ? 'items-mode' : 'flow-mode';

      // The document's own stylesheet, or none -- never the previous one's.
      installBookCss(payload.css || '');

      if (payload.format === 'text') {
        el.classList.add('plain');
        if (payload.mono) el.classList.add('mono');
        el.textContent = payload.encoding
          ? decodeText(payload.content, payload.encoding)
          : payload.content;
      } else {
        el.innerHTML = sanitize(payload.content);
      }

      // A new document starts unfitted, with the hint not yet shown.
      el.classList.remove('sr-fit');
      tableHintShown = false;
      if (fitButton) { fitButton.parentNode.removeChild(fitButton); fitButton = null; }

      measure();
      setupTables();

      // Images change layout when they finish decoding, so re-measure then.
      var imgs = el.querySelectorAll('img');
      var pending = imgs.length;
      for (var i = 0; i < imgs.length; i++) {
        if (imgs[i].complete) { pending--; continue; }
        imgs[i].addEventListener('load', function () {
          if (--pending <= 0) { measure(); reportPosition(true); }
        });
        imgs[i].addEventListener('error', function () {
          if (--pending <= 0) { measure(); reportPosition(true); }
        });
      }

      /*
       * Restore the remembered position once layout has settled.
       *
       * With progressive delivery the saved offset can be past the end of what
       * has arrived, so an unreachable target is parked in pendingScroll and
       * retried by appendChunk as the document grows. The rAF loop below still
       * handles the ordinary case, where the position is inside the first paint
       * and only needs layout to settle.
       */
      /*
       * An anchor is preferred over the pixel offset when the payload carries
       * one, because it is the only one of the two that still means the same
       * thing after a rotation or a font change. scrollY remains the fallback:
       * a document with no usable text nodes still has to restore somewhere.
       */
      pendingAnchor = 0;
      if (typeof payload.anchor === 'number' && payload.anchor > 0) {
        if (scrollToAnchor(payload.anchor)) {
          pendingScroll = 0;
          reportPosition(true);
          /*
           * Ready, then return -- the early exit used to skip the ready at the
           * bottom of this function. Every document read before has an anchor,
           * so reopening one left the host waiting forever: the loading cover
           * never lifted, the rest of the book never streamed, and seek,
           * search and settings were never sent (AUDIT4 B1).
           */
          post({ type: 'ready' });
          return;
        }
        // Past what has arrived so far: park it for appendChunk, exactly as an
        // unreachable scroll offset is parked.
        if (payload.streaming) pendingAnchor = payload.anchor;
      }

      var target = payload.scroll || 0;
      pendingScroll = 0;
      if (target > 0) {
        var tries = 0;
        (function settle() {
          window.scrollTo(0, target);
          if (Math.abs(window.scrollY - target) <= 2) {
            /*
             * Layout grew while this loop ran — that is what it was waiting
             * for — so the cached scroll range measured before it is short.
             * Refreshing it here keeps the first reported percentage honest;
             * without it a restored position reads as further through the
             * document than it is, until the next resize or append.
             */
            measure();
            reportPosition(true);
            return;
          }
          if (++tries < 12) {
            requestAnimationFrame(settle);
          } else if (payload.streaming) {
            // Out of tries and still short: the content is not here yet rather
            // than the layout being unsettled.
            pendingScroll = target;
          }
        })();
      }

      reportPosition(true);
      post({ type: 'ready' });
    } catch (e) {
      el.innerHTML = '<div id="err">Could not display this file.<br>' + escapeHtml(String(e)) + '</div>';
      post({ type: 'error', message: String(e) });
    }
  }

  // Content is pushed from native; both channels exist across RN versions.
  window.addEventListener('message', function (e) { handle(e.data); });
  document.addEventListener('message', function (e) { handle(e.data); });

  function handle(raw) {
    try {
      var msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!msg) return;
      if (msg.type === 'seek') seekToPage(msg.page);
      else if (msg.type === 'seekHref') seekToHref(msg.href);
      else if (msg.type === 'settings') applySettings(msg.settings);
      else if (msg.type === 'font') installFont(msg.css);
      else if (msg.type === 'tap') noteHostTap();
      else if (msg.type === 'image') attachImage(msg.token, msg.mime, msg.data);
      else if (msg.type === 'search') runSearch(msg.query, msg);
      else if (msg.type === 'searchNext') goToMatch(matchIndex + 1);
      else if (msg.type === 'searchPrev') goToMatch(matchIndex - 1);
      else if (msg.type === 'searchClear') clearHighlights();
      else render(msg);
    } catch (e) {
      post({ type: 'error', message: String(e) });
    }
  }

  /**
   * Appends a batch of deferred content to the end of the document.
   *
   * The native side sends these after 'ready', so a long book paints its first
   * screens immediately and grows behind the reader instead of making them wait
   * for the whole assembly.
   *
   * Three things make this safe to do under a reader who is already scrolling:
   *
   *  - Content is appended, never re-rendered, so the existing DOM and the
   *    reader's scroll offset are untouched. Browsers keep scrollY fixed when
   *    content is added *below* the viewport, which is the only place this ever
   *    adds anything.
   *  - measure() re-runs so the new .sr-pb anchors and image offsets are
   *    picked up. Page *count* does not change: it came from the whole book's
   *    character total at parse time.
   *  - A pending seek is retried once the batch it needs has landed, since a
   *    restore or a TOC jump can target a chapter that had not arrived yet.
   */
  /**
   * Entry point for a streamed batch delivered by injectJavaScript.
   *
   * Exposed on window because the host calls it by name rather than posting a
   * message. Two things are avoided by that:
   *
   *  - postMessage on Android compiles to evaluateJavascript with the payload
   *    wrapped by JSONObject.toString(), so the batch is JSON-escaped a second
   *    time on the native side. injectJavaScript has no such wrapper.
   *  - the batch travels base64-encoded, whose alphabet contains nothing a JS
   *    string literal has to escape -- so V8 tokenises it as one opaque string
   *    instead of parsing several hundred kilobytes of escaped markup.
   *
   * The decode is a tight built-in loop rather than a parser, which is the
   * trade: 4/3 the bytes, a fraction of the work.
   */
  /**
   * Replace the content-derived page count with the exact one.
   *
   * The first paint of an EPUB can carry a *provisional* total: phase 2 has not
   * counted the book's text yet, so the number comes from the uncompressed byte
   * sizes in the archive's central directory. This lands the real figure once
   * the remainder has been assembled.
   *
   * It never touches a book that declares its own page-list -- those report
   * from pbTops, which totalPages() prefers over contentPages, so the publisher
   * still wins exactly as before.
   */
  window.__srPages = function (total) {
    if (typeof total !== 'number' || total <= 0) return;
    if (total === contentPages) return;
    contentPages = total;
    reportPosition(true);
  };

  window.__srAppend = function (b64, isLast) {
    try {
      var binary = atob(b64);
      var bytes = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      appendChunk(new TextDecoder('utf-8').decode(bytes), isLast);
    } catch (e) {
      /*
       * A warning, not an error. The host treats error as a failed open and
       * replaces the whole renderer with an error screen -- discarding a book
       * that is on screen and readable for want of one batch (AUDIT4 B4).
       */
      post({ type: 'warn', message: 'batch decode failed: ' + String(e) });
    }
  };

  function appendChunk(html, isLast) {
    if (!html) return;

    /*
     * Parsed into a fragment rather than concatenated onto innerHTML.
     *
     * Re-assigning innerHTML would re-parse and rebuild the entire document —
     * seconds of work on a long book, every batch, and it would destroy and
     * recreate every image already decoded. insertAdjacentHTML appends without
     * touching what is already there.
     */
    /*
     * Sanitised here exactly as render() sanitises the first paint -- AUDIT4 D1.
     * Batches used to go in raw, so chapter four onward of every book was
     * protected by the native regex pass alone: the "two passes, both
     * load-bearing" rule held only for the first three chapters.
     */
    el.insertAdjacentHTML('beforeend', sanitize(html));

    /*
     * New text means the flat search index no longer describes the document.
     *
     * Marked stale rather than rebuilt: rebuilding on every batch would walk
     * the whole document once per chunk, and nothing needs the index until a
     * search actually runs. An in-flight result set is left alone on purpose --
     * its marks are still in the DOM and still navigable; re-running the query
     * would move the reader out from under themselves mid-scroll.
     */
    textIndexStale = true;

    /*
     * The one incremental measure in the viewer.
     *
     * Every other call site takes the full path -- deliberately, and by
     * default: measure() with no argument re-reads everything, so a call site
     * added later is correct-but-slower rather than fast-but-wrong. Only this
     * one can prove nothing above it moved, because appending is all it does.
     */
    measure(true);
    setupTables();

    // A parked anchor is tried first: it is the more accurate of the two, and
    // succeeding here means the pixel fallback is not needed at all.
    if (pendingAnchor > 0 && scrollToAnchor(pendingAnchor)) {
      pendingAnchor = 0;
      pendingScroll = 0;
    }

    // A seek requested before its target existed can now be satisfied.
    if (pendingHref) {
      var href = pendingHref;
      pendingHref = null;
      seekToHref(href);
    } else if (pendingScroll > 0) {
      // Restoring a position deep in the book: keep trying as content arrives,
      // and stop once we can actually reach it. measure() ran immediately
      // above, so the cached range already reflects the batch just appended.
      if (scrollRange >= pendingScroll) {
        window.scrollTo(0, pendingScroll);
        pendingScroll = 0;
      }
    }

    reportPosition(true);
    if (isLast) {
      streamingDone = true;
      post({ type: 'complete' });
    }
  }

  /**
   * Turns one delivered image into a blob: URL and attaches it to its element.
   *
   * Images arrive as base64 over postMessage — the bridge is a string channel,
   * so there is no way around encoding them for transit — but they are decoded
   * to bytes here and handed to the browser as a Blob. That matters: the giant
   * base64 string is transient and garbage-collected, while what the page holds
   * onto is binary, decoded lazily by the image pipeline rather than sitting in
   * the DOM as a data: URI the parser has to carry.
   *
   * The alternative was pointing the WebView at extracted files on disk, which
   * on Android has no scoped form — allowFileAccess is all-or-nothing across
   * the app sandbox. Blobs get the memory win with the viewer still unable to
   * reach the filesystem at all.
   */
  var blobUrls = [];

  function attachImage(token, mime, data) {
    if (!token || !data) return;
    try {
      var binary = atob(data);
      var bytes = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

      var url = URL.createObjectURL(new Blob([bytes], { type: mime || 'image/jpeg' }));
      // Tracked so they can be released; a blob: URL is a live reference and
      // the browser will not reclaim its bytes while one exists.
      blobUrls.push(url);

      // Every element referencing this token — a cover reused as a chapter
      // illustration is one entry delivered once.
      var targets = el.querySelectorAll('[data-sr-img="' + cssEscape(token) + '"]');
      for (var t = 0; t < targets.length; t++) {
        if (String(targets[t].tagName).toLowerCase() === 'image') {
          // An SVG image -- an EPUB cover, usually. It has no src; it takes
          // href (SVG 2, which every Android WebView in support reads).
          targets[t].setAttribute('href', url);
        } else {
          targets[t].src = url;
        }
        // Re-measure once it decodes: an image changes layout, which moves
        // every page anchor below it.
        targets[t].addEventListener('load', onImageSettled);
        targets[t].addEventListener('error', onImageSettled);
      }
    } catch (e) {
      // A single unreadable image must not take the book down.
      // One image is never worth the document: warn, and leave it empty.
      post({ type: 'warn', message: 'image: ' + String(e) });
    }
  }

  /*
   * Coalesced re-measure.
   *
   * Images land one after another and each one shifts the layout below it.
   * Measuring per image would be O(images) full passes over the document; one
   * pass after the flurry settles is enough, because nothing reads the geometry
   * in between.
   */
  var settleTimer = null;
  function onImageSettled() {
    if (settleTimer) return;
    settleTimer = setTimeout(function () {
      settleTimer = null;
      measure();
      reportPosition(true);
    }, 120);
  }

  // Release blob references when the page goes away, so their bytes can be
  // reclaimed rather than living as long as the WebView does.
  window.addEventListener('pagehide', function () {
    for (var i = 0; i < blobUrls.length; i++) URL.revokeObjectURL(blobUrls[i]);
    blobUrls = [];
  });

  /*
   * Report pinch-zoom to the native side.
   *
   * The pager disables horizontal paging while a renderer is zoomed in: a
   * horizontal drag on a zoomed page must pan that page, not flip to the next
   * file. The PDF renderer gets this from onScaleChanged; the WebView has no
   * such callback, so scale is read from visualViewport -- the only API that
   * reports the *pinch* scale rather than CSS zoom.
   *
   * Guarded because visualViewport is absent on old WebViews; there the pager
   * simply stays enabled, which is the behaviour before this existed.
   */
  if (window.visualViewport) {
    var lastScale = 1;
    var scaleTimer = null;
    window.visualViewport.addEventListener('resize', function () {
      var s = window.visualViewport.scale || 1;
      // Coalesce: a pinch fires this continuously and each post is a bridge
      // crossing that re-renders the pager's enabled state.
      if (Math.abs(s - lastScale) < 0.01) return;
      lastScale = s;
      if (scaleTimer) return;
      scaleTimer = setTimeout(function () {
        scaleTimer = null;
        post({ type: 'scale', scale: lastScale });
      }, 50);
    });
  }

  /*
   * Render the inlined first paint, if the host embedded one.
   *
   * Read from a JSON island rather than received as a message, so the document
   * arrived through Chromium's HTML parser instead of its JavaScript one. See
   * the initialPayload parameter for why that matters.
   *
   * boot is still posted, and posted first: the host uses it to know the script
   * is alive, and nothing about that changes. What the host skips when it has
   * inlined a payload is the content push, not the handshake -- so a build
   * where the two sides disagree renders once rather than not at all.
   */
  var initialIsland = document.getElementById('sr-initial');

  post({ type: 'boot', scroll: ${initialScroll} });

  if (initialIsland) {
    try {
      /*
       * Parse first, then check -- do not hand the result straight on.
       *
       * This used to be a single nested expression whose own fallback string
       * decoded to the one value render() could not survive. Both halves of it
       * could yield null and neither was inspected before the call, so an
       * island holding nothing became a thrown TypeError and a failed open.
       */
      var initial = JSON.parse(initialIsland.textContent || 'null');
      if (initial) render(initial);
    } catch (e) {
      // A malformed island must not leave a blank viewer with no way back: the
      // host still has the payload and pushes it on boot when no ready follows.
      post({ type: 'error', message: 'initial payload unreadable: ' + String(e) });
    }
  }
})();
</script>
</body>
</html>`
}
