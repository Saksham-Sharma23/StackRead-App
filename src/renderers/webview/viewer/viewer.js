/*
 * The viewer's script: everything that runs inside the WebView.
 *
 * A real JavaScript file since AUDIT5 E4. It used to be ~1,700 lines inside a
 * TypeScript template literal in viewerHtml.ts, so it had no syntax
 * highlighting or lint, every backslash had to be doubled, and a backtick in a
 * comment broke the build. tsc checked only that the string was a string.
 *
 * How it reaches the page:
 *   - `npm run viewer` (part of `npm run check`) turns this file into the
 *     string constant in viewerScript.generated.ts;
 *   - viewerHtml.ts inlines that string in the page's one nonce'd <script>,
 *     after a `var SR_CONFIG = {...}` line that carries the four values the
 *     host decides per page: debug, initialScroll and the border colour;
 *   - viewerHtml.test.ts parses the emitted script and runs parts of it, and a
 *     test fails if the generated file is older than this one.
 *
 * Rules that still hold: no imports, no network (the page's CSP is
 * default-src 'none'), and no closing script tag anywhere in this file, not
 * even in a comment, since it is inlined inside a script element.
 */
/* global SR_CONFIG */
(function () {
  var post = function (msg) {
    if (window.ReactNativeWebView) {
      window.ReactNativeWebView.postMessage(JSON.stringify(msg));
    }
  };

  var el = document.getElementById('paper');
  var mode = 'paper';        // 'paper' | 'items' | 'flow'
  var coverTop = 0;          // px the reader's top bar covers now; 0 while it is hidden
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

  /**
   * Whether the page is somewhere other than where the reader left it, or asked
   * to go, because that part of the document has not arrived.
   *
   * Nothing may be saved while this is true (AUDIT7 R1). A long book reopens
   * with only its first sections, so what is on screen is not the reader's
   * place; saving it replaced the real one, and closing the book then lost it
   * for good. The position is still reported, marked held, for the page counter.
   *
   * Scrolling by hand does not end it, on purpose: the restore arrives within
   * moments and is what they opened the book for, while giving it up would throw
   * the saved place away over one stray drag. Asking for a page, a chapter, a
   * link or a search result does.
   */
  function restoring() {
    return pendingAnchor > 0 || pendingScroll > 0 || pendingHref !== null;
  }

  /** The reader chose somewhere else to be, or the restore is over. */
  function dropRestore() {
    pendingAnchor = 0;
    pendingScroll = 0;
    pendingHref = null;
  }

  /*
   * Find-in-document's hold on the reading place, or null (AUDIT7 R6).
   *
   * Finding a word is a look elsewhere, not reading on. So the first letters
   * typed remember where the reader was, `spot`; nothing is saved while Find is
   * open; and closing it keeps the hold until they scroll from where it left
   * them, which is when they have chosen to read there.
   *
   *   open  the bar is showing
   *   spot  where they were, for "Back to where you were"
   *   from  the text at the top of the screen then: the search starts here
   *   away  a match has moved the page since
   *   at    scroll offset when the bar closed
   */
  var find = null;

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
   * scroll it, and a spreadsheet too wide for the page gets a Fit columns
   * button that sets the whole sheet at the page's width instead.
   *
   * The button and hint are made here, by the viewer, never by content, so no
   * sanitiser is asked to allow them.
   */
  var tableHintShown = false;
  var fitButton = null;

  function setupTables() {
    var boxes = el.querySelectorAll('.sr-scroll-x');
    var any = false;
    // Whether the sheet on show is too wide for the page before any fitting.
    var wideSheet = false;
    for (var i = 0; i < boxes.length; i++) {
      var box = boxes[i];
      // A sheet behind another has no width, and is seen to when it is shown.
      if (box.clientWidth && box.querySelector('.sr-grid')) {
        wideSheet = fitSheet(box) || wideSheet;
        placeLetters(box);
      }
      var wide = box.scrollWidth > box.clientWidth + 2;
      box.classList.toggle('sr-overflow', wide);
      markTableEnd(box);
      placeEdge(box, wide);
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
    if (wideSheet && !fitButton) {
      fitButton = document.createElement('button');
      fitButton.className = 'sr-fit-toggle';
      fitButton.textContent = 'Fit columns';
      fitButton.setAttribute('aria-pressed', 'false');
      fitButton.addEventListener('click', function (e) {
        e.stopPropagation();
        beforeRelayout();
        var on = el.classList.toggle('sr-fit');
        fitButton.textContent = on ? 'Actual width' : 'Fit columns';
        fitButton.setAttribute('aria-pressed', on ? 'true' : 'false');
        afterRelayout();
      });
      document.body.appendChild(fitButton);
    }
    if (fitButton) fitButton.hidden = !wideSheet;
  }

  /**
   * Fits the sheet on show to the page, when Fit columns is on. Answers whether
   * it was too wide to begin with; one that is not is left as it is.
   *
   * The widths are worked out from the text and given to a fixed layout, so the
   * page is laid out once. Letting the browser find them, and asking it whether
   * they fitted, took four layouts: eighteen seconds for the largest sheet.
   */
  function fitSheet(box) {
    var table = box.querySelector('.sr-grid');
    // As wide as it comes, read while it is; unfitting a sheet to ask is a layout too.
    if (!box.classList.contains('sr-fitted')) box.srWidth = box.scrollWidth;
    var wide = box.srWidth > box.clientWidth + 2;

    var fit = wide && el.classList.contains('sr-fit');
    var heads = table.querySelectorAll('thead th');
    // Less the half of the table's outer lines that falls outside it.
    var plan = fit ? columnWidths(columnText(box), box.clientWidth - 1) : null;
    box.classList.toggle('sr-fitted', fit);
    table.style.width = fit ? plan.total + 'px' : '';
    table.style.fontSize = fit ? plan.size + 'px' : '';
    for (var i = 0; i < heads.length; i++) heads[i].style.width = fit ? plan.widths[i] + 'px' : '';
    return wide;
  }

  /**
   * How wide each column of a fitted sheet is, and its type size.
   *
   * Every column used to get the same share, so a column of names was broken in
   * the middle of words beside a half-empty column of years. Now none is
   * narrower than its longest word. When the words do not fit, the type gets
   * smaller, down to 10; only then may words break, and only in the columns
   * wider than a fair share. With so many columns that a share is a few letters
   * nothing is broken: whole words that still scroll can be read, slivers cannot.
   *
   * `columns` has the widest word and the widest cell of each, in ems.
   */
  function columnWidths(columns, page) {
    // A cell's own space is half an em each side, and a line. The half is for rounding.
    var width = function (ems, size) { return (ems + 1) * size + 1.5; };
    var sum = function (of) { return columns.reduce(function (n, c) { return n + of(c); }, 0); };

    var size = 12;
    var word = function (c) { return width(c.word, size); };
    var cell = function (c) { return width(c.cell, size); };
    var least = sum(word);
    if (least > page) {
      size = Math.max(10, Math.floor(size * page / least * 10) / 10);
      least = sum(word);
    }

    // The most any column may take for them all to fill the page, by halving.
    var level = function (of) {
      var low = 0, high = page;
      for (var i = 0; i < 24; i++) {
        var mid = (low + high) / 2;
        if (sum(function (c) { return of(c, mid); }) > page) high = mid;
        else low = mid;
      }
      return low;
    };

    var of = word;
    if (least > page) {
      var share = level(function (c, most) { return Math.min(word(c), most); });
      if (share >= size * 4) of = function (c) { return Math.min(word(c), share); };
    } else {
      // Room to spare goes to the narrowest first, so short cells stay on one line.
      var most = level(function (c, m) { return Math.max(word(c), Math.min(cell(c), m)); });
      of = function (c) { return Math.max(word(c), Math.min(cell(c), most)); };
    }
    var widths = columns.map(of);
    var total = widths.reduce(function (n, w) { return n + w; }, 0);
    // Everything on one line with room left: spread over the page, as it was before.
    if (total < page) widths = widths.map(function (w) { return w * page / total; });
    return { size: size, widths: widths, total: Math.max(page, total) };
  }

  /**
   * The widest word and the widest cell of each column, in ems; the row numbers
   * are the first. A letter is measured once and its width looked up after that,
   * because a large sheet has a hundred thousand cells.
   */
  function columnText(box) {
    var family = window.getComputedStyle(box).fontFamily;
    // The text of a sheet never changes, so only a new font asks again.
    if (box.srColumns && box.srFamily === family) return box.srColumns;

    var pen = document.createElement('canvas').getContext('2d');
    pen.font = '100px ' + family;
    var letters = {};
    var measure = function (text) {
      var wide = 0;
      for (var i = 0; i < text.length; i++) {
        var ch = text.charAt(i);
        if (letters[ch] === undefined) letters[ch] = pen.measureText(ch).width / 100;
        wide += letters[ch];
      }
      return wide;
    };

    var rows = box.querySelectorAll('tbody tr');
    var columns = [];
    var heads = box.querySelectorAll('thead th');
    for (var h = 0; h < heads.length; h++) {
      var name = measure(heads[h].textContent) * 1.1;
      columns.push({ word: name, cell: name });
    }
    // Rows still to come that a merged cell above fills, by column.
    var held = [];
    for (var r = 0; r < rows.length; r++) {
      var cells = rows[r].children;
      var c = 0;
      for (var k = 0; k < cells.length; k++) {
        while (held[c] > 0) held[c++]--;
        var across = cells[k].colSpan || 1;
        for (var a = 0; a < across; a++) held[c + a] = (cells[k].rowSpan || 1) - 1;
        // A merged cell has the room of all its columns, so it asks none for more.
        if (across === 1 && columns[c]) {
          // Row numbers are drawn a little bolder.
          var bold = k === 0 ? 1.1 : 1;
          var words = cells[k].textContent.split(/\s+/);
          var full = 0;
          for (var w = 0; w < words.length; w++) {
            // A hyphen stays with what is before it, and the line may turn after it.
            var parts = words[w].match(/[^-]*-+|[^-]+/g) || [];
            for (var q = 0; q < parts.length; q++) {
              var wide = measure(parts[q]) * bold;
              full += wide;
              if (wide > columns[c].word) columns[c].word = wide;
            }
            if (w) full += measure(' ');
          }
          if (full > columns[c].cell) columns[c].cell = full;
        }
        c += across;
      }
      while (c < held.length) { if (held[c] > 0) held[c]--; c++; }
    }
    box.srFamily = family;
    box.srColumns = columns;
    return columns;
  }

  /**
   * The column letters, kept in sight down a long sheet.
   *
   * The table's own header cannot stay: the box it scrolls sideways in is a
   * scroller, so that is what the header sticks to, and that box never moves up
   * or down. So the letters are drawn again in a strip over it, which sticks to
   * the page and follows the box sideways (markTableEnd).
   *
   * They come from an attribute and are not text, because Find and every saved
   * place count the page's text.
   */
  function lettersOf(box) {
    var strip = box.previousElementSibling;
    return strip && strip.className === 'sr-letters' ? strip : null;
  }

  function placeLetters(box) {
    var strip = lettersOf(box);
    if (!strip) {
      strip = document.createElement('div');
      strip.className = 'sr-letters';
      strip.setAttribute('aria-hidden', 'true');
      strip.appendChild(document.createElement('div'));
      box.parentNode.insertBefore(strip, box);
    }
    var row = strip.firstChild;
    var head = box.querySelector('thead tr');
    var at = head.getBoundingClientRect();
    // The table has a margin inside its box; the strip starts where the box does.
    var gap = at.top - box.getBoundingClientRect().top;

    var lefts = [];
    for (var i = 0; i < head.children.length; i++) lefts.push(head.children[i].getBoundingClientRect().left);
    lefts.push(at.right);
    row.textContent = '';
    for (var c = 0; c < head.children.length; c++) {
      var cell = document.createElement('span');
      cell.setAttribute('data-letter', head.children[c].textContent);
      cell.style.width = (lefts[c + 1] - lefts[c]) + 'px';
      row.appendChild(cell);
    }

    var tabs = el.querySelector('.sr-tabs');
    strip.style.top = 'calc(var(--sr-cover) + ' + ((tabs ? tabs.offsetHeight : 0) - gap) + 'px)';
    row.style.top = gap + 'px';
    row.style.height = at.height + 'px';
    row.style.fontSize = window.getComputedStyle(head.parentNode.parentNode).fontSize;
    row.scrollLeft = box.scrollLeft;
  }

  /**
   * The fade over a wide table's right edge: a strip laid over it, not a mask on
   * it. Under a mask some phones stop drawing a sheet's pinned row numbers.
   */
  var EDGE = 36;
  function placeEdge(box, wide) {
    var edge = box.nextElementSibling;
    if (!edge || edge.className !== 'sr-edge') edge = null;
    // Inside another table or a fixed page the strip would be placed from there.
    if (!wide || box.offsetParent !== document.body) {
      if (edge) edge.parentNode.removeChild(edge);
      return;
    }
    if (!edge) {
      edge = document.createElement('div');
      edge.className = 'sr-edge';
      edge.setAttribute('aria-hidden', 'true');
      box.parentNode.insertBefore(edge, box.nextSibling);
    }
    edge.style.left = (box.offsetLeft + box.clientWidth - EDGE) + 'px';
    edge.style.top = box.offsetTop + 'px';
    edge.style.height = box.offsetHeight + 'px';
  }

  function markTableEnd(box) {
    var letters = lettersOf(box);
    if (letters) letters.firstChild.scrollLeft = box.scrollLeft;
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
         * `indexOf('on') === 0` misses `ev:onload` and `xlink:onclick`,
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
  var SAFE_STYLE_VALUE = /^[\w\s.,%#'"+-]*$/;

  function safeInlineStyle(raw) {
    var kept = [];
    var decls = String(raw).split(';');
    for (var i = 0; i < decls.length; i++) {
      var at = decls[i].indexOf(':');
      if (at < 0) continue;
      var prop = decls[i].slice(0, at).trim().toLowerCase();
      var value = decls[i].slice(at + 1).replace(/!\s*important/gi, '').trim();
      if (!value || INLINE_STYLE_PROPS.indexOf(prop) < 0) continue;
      if (!SAFE_STYLE_VALUE.test(value)) continue;
      kept.push(prop + ':' + value);
    }
    return kept.join(';');
  }

  /**
   * Attributes whose value the browser will fetch or execute.
   *
   * Matched on the *local* name, so `xlink:href` is covered — it was not
   * before, while the native pre-pass in `sanitize.ts` did cover it. Same list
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
   * The previous test was `/^(javascript|data:text\/html|vbscript):/` against a
   * value that had only been trimmed and lowercased — **no entity decoding and
   * no control-character stripping** — so `java&#09;script:` walked straight
   * past it. The browser's URL parser decodes those before deciding what to do,
   * so anything comparing against a raw string is checking a different value
   * from the one that will actually be used.
   *
   * This mirrors `attrValue` + `EXECUTABLE_SCHEME` in
   * [sanitize.ts](sanitize.ts). That module's header calls this DOM pass "the
   * stronger of the two" on the grounds that it works on a parsed tree rather
   * than on regexes — true of its *structural* half, and it was not true of the
   * scheme check until now.
   */
  function isExecutableScheme(raw) {
    var v = String(raw);

    // Numeric entities first: `&#x6a;` and `&#106;` are both 'j'.
    v = v.replace(/&#x([0-9a-f]+);?/gi, function (_, h) {
      return String.fromCharCode(parseInt(h, 16));
    });
    v = v.replace(/&#(\d+);?/g, function (_, d) {
      return String.fromCharCode(parseInt(d, 10));
    });
    v = v.replace(/&(tab|newline);/gi, ' ');

    // Then every control character and space, which is the padding trick:
    // `java\tscript:` and `java script:` both reach the parser as one word.
    v = v.replace(/[\u0000-\u0020]/g, '').toLowerCase();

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
  var SR_DEBUG = SR_CONFIG.debug;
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
    sizeFixedPages(incremental);
    if (mode === 'paper') {
      var width = Math.min(MAX_PAPER_WIDTH, window.innerWidth);
      el.style.maxWidth = width + 'px';
      /*
       * No page lines. One used to be painted every A4 height, which knows
       * nothing of the lines of text, so it ran straight through one of them.
       * The page bar says which page this is; it always counted by content.
       */
    } else if (mode === 'items') {
      // Real pages: record where each one starts.
      // Every page, including one too large to load, which still has a number.
      // `.sr-page` is a page of slides or of a fixed-layout book (AUDIT5 X3).
      var imgs = el.querySelectorAll('.sr-comic > img, .sr-comic > .sr-missing, .sr-page');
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
     * `progress()` runs on every scroll frame and read
     * `document.body.scrollHeight` each time, which forces a synchronous
     * layout — the browser must flush pending style and reflow work before it
     * can answer. That is the expensive half of the scroll handler, and it
     * survived the change that stopped *posting* unchanged frames: the read
     * happens before any comparison can skip it.
     *
     * Free to cache here because this function has already forced layout by
     * reading `offsetTop` above, and the value changes only when something
     * re-measures — a resize, an appended batch, an image finishing decode —
     * all of which call `measure()`.
     */
    scrollRange = document.body.scrollHeight - window.innerHeight;
  }

  /**
   * Scales fixed-layout pages (AUDIT5 X3) to the content width.
   *
   * Each page box declares its designed size (`data-fxl-w`, `data-fxl-h`);
   * its content is laid out at that size and zoomed to fit, so a 1200px page
   * fills a 400px screen exactly. `zoom` rather than a transform because zoom
   * changes the layout size too, so the pages below sit where they should
   * and offsets stay true. Re-run on every full measure, so a rotation
   * rescales them; an incremental measure sizes only the new ones.
   */
  function sizeFixedPages(incremental) {
    var pages = el.querySelectorAll('.sr-fxl');
    if (!pages.length) return;
    var width = el.clientWidth || window.innerWidth;
    for (var i = 0; i < pages.length; i++) {
      var page = pages[i];
      if (incremental && page.getAttribute('data-fxl-sized') === String(width)) continue;
      var w = parseFloat(page.getAttribute('data-fxl-w')) || 0;
      var h = parseFloat(page.getAttribute('data-fxl-h')) || 0;
      var inner = page.firstElementChild;
      if (!w || !h || !inner) continue;
      inner.style.width = w + 'px';
      inner.style.height = h + 'px';
      inner.style.zoom = String(width / w);
      page.setAttribute('data-fxl-sized', String(width));
    }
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
   * Reads the cached range from `measure()`. See there for why this must not
   * touch `scrollHeight` itself: it runs on every scroll frame, and that
   * property forces a layout flush.
   */
  function progress() {
    // All of it is on the screen, so all of it has been seen: a one-screen note
    // said "New" for ever. Not while more of the document is still to come.
    if (scrollRange <= 0) return shown && streamingDone ? 1 : 0;
    return Math.min(1, Math.max(0, window.scrollY / scrollRange));
  }

  /**
   * The anchor array in play, or null when pages are estimated from characters.
   *
   * Extracted so `currentPage` and `seekToPage` cannot disagree about which
   * array they are addressing — they are inverse operations over the same
   * index, and a mismatch shows up as a seek landing one page off.
   */
  function activeAnchors() {
    if (mode === 'items') return itemTops;
    return pbTops.length ? pbTops : null;
  }

  /**
   * 1-based index of the last anchor at or above `y`, by binary search.
   *
   * Anchors are `offsetTop` values collected in document order, so the array is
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
   * hundreds of pixels tall. Only `scrollY` and `percent` really move.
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
   * `force` bypasses the comparison, for the callers that must always deliver:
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

    // Find has closed and the reader has scrolled on from there: reading again.
    if (find && !find.open && Math.abs(window.scrollY - find.at) > 2) find = null;

    post({
      type: 'pos',
      current: current,
      total: total,
      label: currentLabel(),
      percent: percent,
      scrollY: scrollY,
      held: restoring() || find !== null
    });

    scheduleAnchorReport();
  }

  /*
   * The anchor is reported on settle, never per frame.
   *
   * Computing it walks the text index and measures a Range per probe -- some
   * thirty measurements for its binary searches, each forcing layout. That is nothing
   * once, and ruinous sixty times a second. A reading position only needs to be
   * durable, not live: the scroll offset already tracks the finger, and this
   * lands a moment after the finger stops.
   */
  var anchorTimer = null;
  function scheduleAnchorReport() {
    if (anchorTimer) clearTimeout(anchorTimer);
    anchorTimer = setTimeout(function () {
      anchorTimer = null;
      // Not their place, so not a position to keep; the restore reports again.
      if (restoring()) return;
      // Taken even while Find holds the place: a rotation returns to it.
      var here = currentSpot();
      if (!find && here.offset >= 0) post({ type: 'anchor', offset: here.offset });
    }, 250);
  }

  var ticking = false;
  window.addEventListener('scroll', function () {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(function () {
      ticking = false;
      reportPosition();
      planSoon();
    });
  }, { passive: true });

  /*
   * A new width moves every line, so the reader is taken back to theirs
   * (AUDIT7 R8). By now the page is already laid out at the new width, so the
   * place is the one kept when they last stopped scrolling.
   *
   * Only a new width. The keyboard and the reader's own bars change the height
   * all the time, and moving the text for those would be a jolt, not a fix.
   */
  function pageWidth() { return document.documentElement.clientWidth; }
  var laidOutWidth = pageWidth();

  window.addEventListener('resize', function () {
    if (pageWidth() === laidOutWidth) {
      measure();
      reportPosition(true);
      return;
    }
    laidOutWidth = pageWidth();
    if (spot && !moving && !restoring()) moving = { spot: spot, touch: touchId };
    afterRelayout();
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

    dropRestore();
    leaveFind();
    window.scrollTo(0, Math.max(0, y - coverTop));
    reportPosition(true);
  }

  /** A path as written or percent-encoded, in one form, so the two compare equal. */
  function samePath(path) {
    try { return decodeURIComponent(path); } catch (e) { return path; }
  }

  function byId(root, id) {
    var node = root.querySelector('[id="' + cssEscape(id) + '"]');
    // A link may name an id percent-encoded, as any URL fragment can be.
    if (!node && id.indexOf('%') >= 0) node = root.querySelector('[id="' + cssEscape(samePath(id)) + '"]');
    return node;
  }

  /**
   * The element an href points at, if it is in the DOM yet.
   *
   * The chapter first, by its exact path, and then the id inside it. Ids are
   * unique within one file of a book, not across the book: many books call the
   * first footnote of every chapter "fn1". Searching the whole document for the
   * id opened whichever chapter used it first, and matching paths by partial
   * text sent notes.xhtml to endnotes.xhtml (AUDIT7 R3).
   *
   * A chapter that has the wrong id, or lacks the right one, opens at its start:
   * the book named that chapter, and anywhere else would be a guess.
   */
  function findHrefTarget(href) {
    var hash = href.indexOf('#');
    var path = hash >= 0 ? href.slice(0, hash) : href;
    var frag = hash >= 0 ? href.slice(hash + 1) : '';

    // Everything but an EPUB is one file, whose links name no path.
    if (!path) return frag ? byId(el, frag) : null;

    var wanted = samePath(path);
    var chapters = el.querySelectorAll('.sr-chapter');
    for (var i = 0; i < chapters.length; i++) {
      if (samePath(chapters[i].getAttribute('data-src') || '') !== wanted) continue;
      return (frag && byId(chapters[i], frag)) || chapters[i];
    }
    return null;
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
     * returned. Once everything has arrived it is a target that does not exist,
     * and waiting for it would hold the reading position for good.
     */
    if (!node) {
      if (streamingDone) return;
      dropRestore();
      pendingHref = href;
      return;
    }

    // Satisfied: drop any competing restore so the two cannot fight over the
    // scroll position as later batches land.
    dropRestore();
    leaveFind();

    // Not offsetTop, which counts from the nearest table cell or positioned box:
    // a note inside a table scrolled to the top of the book.
    window.scrollTo(0, Math.max(0, node.getBoundingClientRect().top + window.scrollY - coverTop));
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

  /** Which of `textNodes` are worth measuring: not blank, not in a hidden sheet. */
  var textSolid = [];

  /*
   * The current matches: where each starts in the text, in order.
   *
   * All of them are found and counted, but only those around the current one are
   * drawn (AUDIT7 R7). Drawing is what costs, since each one rewrites the
   * document, and it used to be the limit on finding too: a common word stopped
   * at 500, which could be long before the page being read.
   *
   * The limit left is a guard for memory. A one-letter search of the longest
   * novel stays under it.
   */
  var MAX_MATCHES = 1000000;
  var MAX_PAINTED = 500;
  var matches = [];
  var matchLength = 0;
  var matchIndex = -1;
  var matchQuery = '';
  var matchOpts = null;
  var matchesCut = false;

  /** The drawn matches: the mark elements of each from `paintedFrom` on. */
  var marks = [];
  var paintedFrom = 0;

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
    textSolid = [];
    var parts = [];
    var offset = 0;
    var sheets = el.querySelectorAll('.sr-sheet').length > 1;

    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null, false);
    var node;
    while ((node = walker.nextNode())) {
      var value = node.nodeValue;
      if (!value) continue;
      /*
       * Half the text nodes of a typical book are the line breaks between its
       * tags. They have no place on the page, and a search over positions that
       * landed on one used to take a wrong turn and answer with some earlier
       * paragraph.
       */
      if (/\S/.test(value) && !(sheets && inHiddenSheet(node))) textSolid.push(textNodes.length);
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

  function isSearchWordChar(ch) {
    if (!ch) return false;
    // Unicode-aware rather than \w, which is ASCII-only and would make whole
    // word matching behave differently in Cyrillic or Greek text.
    return /[\p{L}\p{N}]/u.test(ch);
  }

  /** Finds every match of the current query in what has arrived so far. */
  function findMatches() {
    matches = [];
    matchesCut = false;
    if (textIndexStale) buildTextIndex();

    var matchCase = !!(matchOpts && matchOpts.matchCase);
    var wholeWord = !!(matchOpts && matchOpts.wholeWord);

    var haystack = matchCase ? textAll : lower(textAll);
    var needle = matchCase ? matchQuery : lower(matchQuery);
    matchLength = needle.length;

    var from = 0;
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

      if (matches.length >= MAX_MATCHES) { matchesCut = true; break; }
      matches.push(at);
    }
  }

  /** Lower case of the same length: one letter, the Turkish dotted I, grows by one. */
  function lower(s) {
    return s.replace(/\u0130/g, 'i').toLowerCase();
  }

  /**
   * Runs a search and goes to its first match from where the reader was.
   *
   * Not the first in the book: that is usually hundreds of pages from the one
   * they are after (AUDIT7 R6). Every letter typed starts again from the same
   * place, so a longer word is not looked for from wherever its first letters
   * happened to match.
   */
  function runSearch(query, opts) {
    clearHighlights();
    matchQuery = query || '';

    if (!matchQuery) {
      if (opts && opts.closed) closeFind();
      postSearch();
      return;
    }

    if (!find || !find.open) openFind();
    matchOpts = opts;
    findMatches();
    goToFirst();
  }

  /** Remembers where the reader is before a match moves the page. */
  function openFind() {
    // A place not reached yet is still the reader's, though the page is elsewhere.
    var waiting = restoring();
    var here = waiting ? null : spotAt(window.scrollY);
    // Opened again before they scrolled: the place it is holding is the older one.
    if (find) {
      find.open = true;
    } else {
      find = {
        open: true,
        away: false,
        at: 0,
        spot: !waiting ? currentSpot() : { offset: pendingAnchor > 0 ? pendingAnchor : -1, dy: 0, y: pendingScroll }
      };
    }
    find.from = here ? here.offset : waiting ? Math.max(0, find.spot.offset) : 0;
  }

  function closeFind() {
    if (!find) return;
    find.open = false;
    find.at = window.scrollY;
    // No match took them anywhere, so wherever they are is where they read.
    if (!find.away) {
      find = null;
      reportPosition(true);
    }
  }

  /** The reader asked for a page or a chapter: a closed Find holds nothing. */
  function leaveFind() {
    if (find && !find.open) find = null;
  }

  /** "Back to where you were." */
  function backFromFind() {
    if (!find) return;
    dropRestore();
    find.away = false;
    if (find.spot.offset >= textAll.length && !streamingDone) pendingAnchor = find.spot.offset;
    else returnTo(find.spot);
    postSearch();
    reportPosition(true);
  }

  /** What the find bar shows. */
  function postSearch() {
    post({
      type: 'search',
      query: matchQuery,
      total: matches.length,
      current: matchIndex + 1,
      truncated: matchesCut,
      // More of the document is on its way, and may hold more matches.
      pending: matchQuery !== '' && !streamingDone,
      away: find !== null && find.away
    });
  }

  /**
   * The first match from where the reader was, or the document's first once
   * there are none after that. Until everything has arrived there still may be,
   * so then it waits, and -1 is the answer.
   */
  function firstMatch() {
    var from = find ? find.from : 0;
    for (var i = 0; i < matches.length; i++) if (matches[i] >= from) return i;
    return matches.length && streamingDone ? 0 : -1;
  }

  function goToFirst() {
    var first = firstMatch();
    if (first >= 0) goToMatch(first);
    else postSearch();
  }

  function stepMatch(delta) {
    if (matchIndex >= 0) goToMatch(matchIndex + delta);
    else goToMatch(delta > 0 ? Math.max(0, firstMatch()) : -1);
  }

  /**
   * The rest of the document has arrived while a search was open: counts it in,
   * without moving a reader who already has a match in front of them.
   */
  function refreshSearch() {
    if (!matchQuery) return;
    var at = matchIndex >= 0 ? matches[matchIndex] : -1;
    unpaint();
    matchIndex = -1;
    findMatches();
    if (at < 0) { goToFirst(); return; }
    // Text is only ever added at the end, so the same match starts at the same place.
    matchIndex = matches.indexOf(at);
    paintAround(matchIndex);
    markCurrent(true);
    postSearch();
  }

  /**
   * Draws the matches around one of them.
   *
   * Highlights are applied by wrapping each match in a mark element, from the
   * LAST match backwards. Wrapping mutates the DOM and invalidates every offset
   * after the point of mutation, so going forwards would corrupt the positions
   * of all subsequent matches. Backwards, each wrap only disturbs text after
   * itself, which has already been handled.
   */
  function paintAround(index) {
    unpaint();
    if (textIndexStale) buildTextIndex();
    paintedFrom = Math.max(0, Math.min(index - MAX_PAINTED / 2, matches.length - MAX_PAINTED));
    var to = Math.min(matches.length, paintedFrom + MAX_PAINTED);
    for (var i = to - 1; i >= paintedFrom; i--) marks[i - paintedFrom] = paintMatch(matches[i]);
    // The index describes a DOM that has just been rewritten by the wrapping.
    textIndexStale = true;
  }

  /**
   * Wraps one match, piece by piece: "the cat" with a bold "cat" is two pieces of
   * text in two elements, and one mark cannot hold both. Such a match used to be
   * left out of the results altogether.
   */
  function paintMatch(start) {
    var end = start + matchLength;
    var pieces = [];
    var last = nodeAt(end - 1);
    for (var n = last ? last.index : -1; n >= 0; n--) {
      var from = Math.max(0, start - textStarts[n]);
      var to = Math.min(end, n + 1 < textStarts.length ? textStarts[n + 1] : textAll.length) - textStarts[n];
      // The line break between two table cells is not somewhere a mark can go.
      if (/\S/.test(textAll.slice(textStarts[n] + from, textStarts[n] + to))) {
        try {
          var range = document.createRange();
          range.setStart(textNodes[n], from);
          range.setEnd(textNodes[n], to);
          var mark = document.createElement('mark');
          mark.className = 'sr-hit';
          range.surroundContents(mark);
          pieces.unshift(mark);
        } catch (e) { /* one undrawn piece; the match still counts */ }
      }
      if (textStarts[n] <= start) break;
    }
    return pieces;
  }

  function markCurrent(on) {
    var pieces = marks[matchIndex - paintedFrom] || [];
    for (var i = 0; i < pieces.length; i++) pieces[i].className = on ? 'sr-hit sr-hit-current' : 'sr-hit';
  }

  /** Scrolls to one match and marks it current. */
  function goToMatch(index) {
    if (!matches.length) return;

    // Wraps in both directions: past the last match is the first.
    var next = ((index % matches.length) + matches.length) % matches.length;

    markCurrent(false);
    if (!marks[next - paintedFrom]) paintAround(next);
    matchIndex = next;
    markCurrent(true);

    dropRestore();
    if (find) find.away = true;

    var mark = marks[next - paintedFrom][0];
    if (mark) {
      // In a workbook, the match may be on a sheet that is not showing.
      var sheet = mark.closest && mark.closest('.sr-sheet');
      if (sheet && !sheet.classList.contains('active')) showSheet(sheet.getAttribute('data-sheet'));
      // Centred rather than scrolled to the top edge: a match at the very top of
      // the viewport reads as cut off, and gives no context above it.
      var top = mark.getBoundingClientRect().top + window.scrollY;
      window.scrollTo(0, Math.max(0, top - window.innerHeight * 0.4));
      showColumn(mark);
    }

    postSearch();
    reportPosition(true);
  }

  /**
   * Scrolls a wide table sideways to a match in a column that is out of sight.
   * Moving down the page alone left the match found and nowhere to be seen.
   */
  function showColumn(mark) {
    var box = mark.closest && mark.closest('.sr-scroll-x');
    if (!box) return;
    var at = mark.getBoundingClientRect();
    var view = box.getBoundingClientRect();
    var corner = box.querySelector('.sr-corner');
    var left = view.left + (corner ? corner.getBoundingClientRect().width : 0);
    if (at.left >= left && at.right <= view.right - EDGE) return;
    box.scrollLeft += at.left - left - (view.right - left) * 0.3;
    markTableEnd(box);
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

  /*
   * A place is a *character*, not a paragraph (AUDIT7 R8). It used to be the
   * start of the run of text it was in, which for a long paragraph is a screen
   * or more above, and for a plain text file was always 0: one run of text.
   *
   * The line it is taken from, and put back to, is a little below the top edge:
   * the one straddling the edge is what the reader is looking at, and anchoring
   * to the line above drifted the restore upward a little more on every reopen.
   */
  function readingLine() { return window.innerHeight * 0.15; }

  /**
   * Largest index in [low, high] whose top is at or above `y`, or -1.
   *
   * Text is in document order, and document order is (for ordinary flowing
   * text) increasing vertical position, so it is sorted by the key searched.
   * Floats can violate that; the result is then a slightly wrong place rather
   * than a broken one, an acceptable trade for not measuring every node.
   *
   * What has no box answers null, and is passed over to the next that has one.
   */
  function lastAbove(low, high, topOf, y) {
    var best = -1;
    while (low <= high) {
      var mid = (low + high) >>> 1;
      var at = mid;
      var top = topOf(at);
      while (top === null && at < high) top = topOf(++at);
      if (top !== null && top <= y) { best = at; low = at + 1; }
      else high = mid - 1;
    }
    return best;
  }

  /**
   * Top of a text node in document coordinates, or null if it has no box.
   *
   * A Range is the only way to measure a text node: it has no offsetTop of its
   * own, and its parent element can hold many of them.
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

  /** The line one character sits on: { top, height }, or null if it has no box. */
  function charLine(node, at) {
    try {
      var range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      var rect = range.getBoundingClientRect();
      if (!rect || (rect.top === 0 && rect.bottom === 0)) return null;
      return { top: rect.top + window.scrollY, height: rect.bottom - rect.top };
    } catch (e) {
      return null;
    }
  }

  /** The line of a character, or of the nearest one after it that is drawn. */
  function lineNear(node, at) {
    var length = node.nodeValue.length;
    for (var i = Math.min(at, length - 1); i < length; i++) {
      var line = charLine(node, i);
      if (line) return line;
    }
    var top = nodeTop(node);
    return top === null ? null : { top: top, height: 0 };
  }

  /** Height of the document, from the last measure (see scrollRange). */
  function pageEnd() { return scrollRange + window.innerHeight; }

  /** How far below `top` the next text after node `index` begins. */
  function gapAfter(index, top) {
    var k = lastAbove(0, textSolid.length - 1, function (i) { return textSolid[i]; }, index) + 1;
    for (; k < textSolid.length; k++) {
      var next = nodeTop(textNodes[textSolid[k]]);
      if (next !== null) return next - top;
    }
    return pageEnd() - top;
  }

  /**
   * The text at height `y` of the document, or null if there is none.
   *
   *   offset  first character of the line there
   *   dy      how far below the top of that line `y` is
   *   line    the line's height, and
   *   gap     the distance to the next text: `dy` can be most of a picture
   *
   * Far too slow for a scroll frame, so it runs when a place is *kept*.
   */
  function spotAt(y) {
    if (textIndexStale) buildTextIndex();
    if (!textSolid.length) return null;

    // Two pixels of slack: a place put back lands within a rounding of its own
    // line, and must be read as that line and not the one before.
    var k = lastAbove(0, textSolid.length - 1, function (i) { return nodeTop(textNodes[textSolid[i]]); }, y + 2);
    var index = textSolid[Math.max(0, k)];
    var node = textNodes[index];
    var topOf = function (i) { var line = charLine(node, i); return line && line.top; };

    var at = Math.max(0, lastAbove(0, node.nodeValue.length - 1, topOf, y + 2));
    var line = lineNear(node, at);
    if (!line) return null;
    var first = lastAbove(0, at, topOf, line.top - 1) + 1;
    while (first < at && !charLine(node, first)) first++;

    return { offset: textStarts[index] + first, dy: y - line.top, line: line.height, gap: gapAfter(index, line.top) };
  }

  /**
   * Where the reader is, kept until they scroll.
   *
   * Kept, not worked out each time, because putting a place back is not exact:
   * the sentence that was mid-line is now at the start of one. Dragging the text
   * size through ten steps would otherwise walk up the page.
   */
  var spot = null;

  function currentSpot() {
    if (!spot || Math.abs(window.scrollY - spot.y) > 2) spot = takeSpot();
    return spot;
  }

  function takeSpot() {
    var y = window.scrollY;
    var line = y + readingLine();
    var s = spotAt(line) || { offset: -1, dy: 0 };
    s.y = y;
    s.top = y <= 0;
    s.sheet = shownSheet();
    // Comics and slides: the page, and how far down it.
    if (mode === 'items' && itemTops.length) {
      s.item = anchorIndexAt(itemTops, line) - 1;
      s.part = (line - itemTops[s.item]) / itemHeight(s.item);
    }
    return s;
  }

  function itemHeight(i) {
    var end = i + 1 < itemTops.length ? itemTops[i + 1] : pageEnd();
    return Math.max(1, end - itemTops[i]);
  }

  /** Puts a place back at the reading line. False if its text cannot be found. */
  function returnTo(s) {
    if (s.sheet && s.sheet !== shownSheet()) showSheet(s.sheet);

    var y = s.y;
    if (s.top) {
      y = 0;
    } else if (s.item >= 0 && s.item < itemTops.length) {
      y = itemTops[s.item] + s.part * itemHeight(s.item) - readingLine();
    } else if (s.offset >= 0) {
      if (textIndexStale) buildTextIndex();
      var at = nodeAt(s.offset);
      var line = at && lineNear(textNodes[at.index], at.offset);
      if (!line) return false;
      var dy = s.dy;
      // Well past its text is inside a picture, which has been resized too.
      if (s.line && dy > s.line * 2) dy = dy * gapAfter(at.index, line.top) / Math.max(1, s.gap);
      else if (line.height) dy = Math.min(dy, line.height * 2);
      y = line.top + dy - readingLine();
    }

    window.scrollTo(0, Math.max(0, y));
    s.y = window.scrollY;
    spot = s;
    // The page moved, not the reader.
    if (find && !find.open) find.at = window.scrollY;
    return true;
  }

  /**
   * Around anything that moves every line: note the place, change the page,
   * return to it (AUDIT7 R8). Measuring alone kept the scroll offset, which
   * after a change of text size is another chapter.
   *
   * Several changes can come before the page is laid out again, as when a
   * slider is dragged; the place is the one from before the first.
   */
  var moving = null;

  function beforeRelayout() {
    if (!moving && !restoring()) moving = { spot: currentSpot(), touch: touchId };
  }

  function afterRelayout() {
    var was = moving;
    moving = null;
    // A new width, type size or turn of the phone changes which tables are too
    // wide. First, as fitting a sheet changes how long it is.
    setupTables();
    measure();
    // Not from under a finger: a font can finish loading as they start to read.
    if (was && was.touch === touchId && !restoring()) returnTo(was.spot);
    reportPosition(true);
  }

  /**
   * Scrolls so the text at the given offset is at the reading line.
   *
   * Returns true when it landed, false when the offset is past what has
   * arrived -- which is a real case with progressive delivery, and the caller
   * parks the request until more content lands.
   */
  function scrollToAnchor(offset) {
    if (typeof offset !== 'number' || !(offset >= 0)) return false;
    if (textIndexStale) buildTextIndex();

    // nodeAt answers with the last node for anything past the end, which is
    // right for a finished document and wrong for one still arriving: it sent
    // every deep place in a long book to the end of its first sections and
    // called that a success (AUDIT7 R1).
    if (!streamingDone && offset >= textAll.length) return false;

    return returnTo({ offset: offset, dy: 0 });
  }

  /** Removes every highlight and restores the text nodes it split. */
  function unpaint() {
    var drawn = el.querySelectorAll('mark.sr-hit');
    var parents = [];
    for (var i = 0; i < drawn.length; i++) {
      var mark = drawn[i];
      var parent = mark.parentNode;
      if (!parent) continue;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      if (parents[parents.length - 1] !== parent) parents.push(parent);
    }
    // Rejoins the text nodes the wrap split, so a second search sees the
    // document as one node per run rather than three, and offsets stay
    // comparable between searches.
    for (var p = 0; p < parents.length; p++) parents[p].normalize();
    marks = [];
    paintedFrom = 0;
    if (drawn.length) textIndexStale = true;
  }

  function clearHighlights() {
    unpaint();
    matches = [];
    matchIndex = -1;
    matchesCut = false;
    matchQuery = '';
  }

  function cssEscape(s) {
    return String(s).replace(/["\\]/g, '\\$&');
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

  /*
   * What the host's tap landed on.
   *
   * The same claim that keeps the lift from this page keeps the click from
   * it: a link, a workbook's sheet tab or the Fit columns button never fired.
   * The host says where the tap was (its coordinates are CSS pixels of the
   * unzoomed page; a pinch is undone through visualViewport). If what is
   * there acts on a click, the page clicks it, and either way answers, so the
   * host shows or hides its bars only for a tap on plain content.
   */
  var TAPPABLE = 'a, area, button, summary, label, input, select, textarea';

  function tapTarget(x, y) {
    var vv = window.visualViewport;
    var scale = vv && vv.scale ? vv.scale : 1;
    var hit = document.elementFromPoint(
      (vv ? vv.offsetLeft : 0) + x / scale,
      (vv ? vv.offsetTop : 0) + y / scale
    );
    var target = hit && hit.closest ? hit.closest(TAPPABLE) : null;
    if (!target) return null;
    // A link with no target is styled text (see the link handler below).
    var tag = target.tagName;
    if ((tag === 'A' || tag === 'AREA') && !target.getAttribute('href') && !target.getAttribute('xlink:href')) return null;
    return target;
  }

  function hostTap(msg) {
    noteHostTap();
    var handled = false;
    if (typeof msg.x === 'number' && typeof msg.y === 'number' && msg.x >= 0 && msg.y >= 0) {
      try {
        var target = tapTarget(msg.x, msg.y);
        if (target) {
          handled = true;
          if (target.focus && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) target.focus();
          else target.click();
        }
      } catch (e) { /* a tap the page cannot place is the host's */ }
    }
    if (typeof msg.id === 'number') post({ type: 'tapResult', id: msg.id, handled: handled });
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
        document.fonts.ready.then(function () {
          // The text was laid out in a stand-in until now; whatever that moved,
          // the place is the one from before.
          if (spot && !moving && !restoring()) moving = { spot: spot, touch: touchId };
          afterRelayout();
        });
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
    beforeRelayout();
    el.textContent = css || '';
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(afterRelayout);
    else requestAnimationFrame(afterRelayout);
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
    if (shown) beforeRelayout();
    var root = document.documentElement.style;
    if (s.fontSize) root.setProperty('--sr-font-size', s.fontSize + 'px');
    if (s.lineHeight) root.setProperty('--sr-line-height', String(s.lineHeight));
    if (s.margin != null) root.setProperty('--sr-margin', s.margin + 'px');
    if (s.top != null) root.setProperty('--sr-top', s.top + 'px');
    if (s.bottom != null) root.setProperty('--sr-bottom', s.bottom + 'px');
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
    requestAnimationFrame(afterRelayout);
  }

  /**
   * How much of the screen the reader's bars cover: none while they are hidden.
   *
   * The bars lie over the page and never resize it, so showing them moves no
   * text. What this moves is only what has to stay in sight: the sheet tabs
   * under the top bar, the table buttons above the bottom one.
   */
  function applyBars(b) {
    coverTop = b.top || 0;
    var root = document.documentElement.style;
    root.setProperty('--sr-cover', coverTop + 'px');
    root.setProperty('--sr-foot', (b.bottom || 0) + 'px');
    // The phone's own buttons, when it is turned sideways.
    root.setProperty('--sr-side', (b.side || 0) + 'px');
  }

  /**
   * The page's colours changed while it is open (AUDIT6 A1).
   *
   * The page's own colours are CSS variables, so this restyles in place. The
   * host used to rebuild the page instead, which reloaded the WebView and lost
   * the document: nothing sent it again to the fresh page.
   *
   * Only colour literals are accepted, so a value cannot smuggle anything else
   * into the stylesheet.
   */
  var THEME_VARS = {
    bg: '--sr-bg', fg: '--sr-fg', fgDim: '--sr-dim', accent: '--sr-accent',
    border: '--sr-border', surfaceAlt: '--sr-alt', surface: '--sr-surface', gutter: '--sr-gutter'
  };
  var COLOR_RE = /^(#[0-9a-fA-F]{3,8}|rgba?\([0-9., ]+\))$/;
  function applyTheme(t) {
    if (!t || typeof t !== 'object') return;
    var root = document.documentElement.style;
    for (var key in THEME_VARS) {
      if (typeof t[key] === 'string' && COLOR_RE.test(t[key])) root.setProperty(THEME_VARS[key], t[key]);
    }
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

  /** The name of the workbook sheet on show, or null when there is only one or none. */
  function shownSheet() {
    var sheet = mode === 'flow' ? el.querySelector('.sr-sheet.active') : null;
    return sheet ? sheet.getAttribute('data-sheet') : null;
  }

  function inHiddenSheet(node) {
    var sheet = node.parentNode.closest('.sr-sheet');
    return sheet !== null && !sheet.classList.contains('active');
  }

  function showSheet(name) {
    var all = el.querySelectorAll('.sr-tab, .sr-sheet');
    for (var i = 0; i < all.length; i++) {
      if (all[i].getAttribute('data-sheet') === name) all[i].classList.add('active');
      else all[i].classList.remove('active');
    }
    // Which text has a place on the page has changed, and with it the reader's.
    textIndexStale = true;
    spot = null;
    // A sheet has no width until it is shown. First, as fitting it changes its length.
    setupTables();
    measure();
  }

  /**
   * Where each sheet was left. A workbook is read by going between its sheets,
   * and coming back to row 1 of a long one meant finding the row again (AUDIT7
   * P21). Until the file is closed; the sheet on show is what a reopen returns to.
   */
  var leftAt = {};

  /** Sheet tab switching, for multi-sheet workbooks. */
  document.addEventListener('click', function (e) {
    var tab = e.target;
    if (!tab.classList || !tab.classList.contains('sr-tab')) return;
    var from = shownSheet();
    var to = tab.getAttribute('data-sheet');
    if (from !== null) leftAt[from] = currentSpot();
    showSheet(to);
    // The tab of the sheet on show goes to its top, as one never opened does.
    if (from === to || !leftAt[to] || !returnTo(leftAt[to])) window.scrollTo(0, 0);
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

  /** Whether a document is on the page. */
  var shown = false;

  /** Characters of plain text in one block, up to the end of its line. */
  var TEXT_BLOCK = 4000;

  /**
   * Shows plain text as blocks of whole lines (AUDIT7 R8).
   *
   * As one run of text, a long file had to be laid out whole for every place
   * measured in it. Each block ends with its line break, so the text reads,
   * searches and copies exactly as before.
   */
  function showText(text) {
    el.textContent = '';
    for (var from = 0; from < text.length;) {
      var end = text.length - from > TEXT_BLOCK ? text.indexOf('\n', from + TEXT_BLOCK) + 1 : 0;
      if (!end) end = text.length;
      var block = document.createElement('div');
      block.textContent = text.slice(from, end);
      el.appendChild(block);
      from = end;
    }
  }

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
      shown = false;
      clearHighlights();
      find = null;
      spot = null;
      leftAt = {};
      moving = null;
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
        showText(payload.encoding ? decodeText(payload.content, payload.encoding) : payload.content);
      } else {
        el.innerHTML = sanitize(payload.content);
      }
      textIndexStale = true;
      shown = true;
      // Before measuring: each picture's space is part of the layout.
      resetPictures(payload.lazyPictures === true);
      collectPictures();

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
        // Once each: a picture that loads later replaces a blank of its own size.
        imgs[i].addEventListener('load', function () {
          if (--pending === 0) { measure(); reportPosition(true); }
        }, { once: true });
        imgs[i].addEventListener('error', function () {
          if (--pending === 0) { measure(); reportPosition(true); }
        }, { once: true });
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
      dropRestore();
      if (typeof payload.anchor === 'number' && payload.anchor > 0) {
        if (scrollToAnchor(payload.anchor)) {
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
      if (target > 0) {
        // Parked from the start, so nothing is saved until it is reached.
        pendingScroll = target;
        var tries = 0;
        (function settle() {
          // Reached by a batch, or the reader went somewhere else.
          if (pendingScroll !== target) return;
          window.scrollTo(0, target);
          var there = Math.abs(window.scrollY - target) <= 2;
          if (!there && ++tries < 12) {
            requestAnimationFrame(settle);
            return;
          }
          // Out of tries and still short with more to come: the content is not
          // here yet rather than the layout being unsettled. Left parked.
          if (!there && !streamingDone) return;
          pendingScroll = 0;
          /*
           * Layout grew while this loop ran — that is what it was waiting
           * for — so the cached scroll range measured before it is short.
           * Refreshing it here keeps the first reported percentage honest;
           * without it a restored position reads as further through the
           * document than it is, until the next resize or append.
           */
          measure();
          reportPosition(true);
        })();
      }

      reportPosition(true);
      post({ type: 'ready' });
    } catch (e) {
      shown = false;
      el.innerHTML = '<div id="err">Could not display this file.<br>' + escapeHtml(String(e)) + '</div>';
      post({ type: 'error', message: String(e) });
    }
  }

  // Content is pushed from native; both channels exist across RN versions.
  window.addEventListener('message', function (e) { handle(e.data); });
  document.addEventListener('message', function (e) { handle(e.data); });

  /**
   * Runs one message from the host.
   *
   * Only a document that cannot be shown is an error, which replaces the page
   * with an error screen. render() says that itself. A search, a jump or a font
   * that fails leaves the document as readable as it was (AUDIT7 R9), so it is a
   * warning, and for a search the find bar says so.
   */
  function handle(raw) {
    var msg = null;
    try {
      msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!msg) return;
      if (msg.type === 'seek') seekToPage(msg.page);
      else if (msg.type === 'seekHref') seekToHref(msg.href);
      else if (msg.type === 'settings') applySettings(msg.settings);
      else if (msg.type === 'theme') applyTheme(msg.theme);
      else if (msg.type === 'bars') applyBars(msg);
      else if (msg.type === 'font') installFont(msg.css);
      else if (msg.type === 'tap') hostTap(msg);
      else if (msg.type === 'image') attachImage(msg.token, msg.mime, msg.data);
      else if (msg.type === 'search') runSearch(msg.query, msg);
      else if (msg.type === 'searchNext') stepMatch(1);
      else if (msg.type === 'searchPrev') stepMatch(-1);
      else if (msg.type === 'searchBack') backFromFind();
      else render(msg);
    } catch (e) {
      post({ type: shown ? 'warn' : 'error', message: String(e) });
      if (msg && msg.type === 'search') post({ type: 'search', query: msg.query, total: 0, current: 0, failed: true });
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
      if (isLast) finishStream();
    }
  };

  /** The host has nothing more to send, and the last batch could not say so. */
  window.__srEnd = function () { if (!streamingDone) finishStream(); };

  /**
   * Everything there is has arrived: settle whatever was still waiting for it.
   *
   * A place past the end now means the document is shorter than it was, so the
   * nearest there is will do, and a chapter that never came does not exist.
   */
  function finishStream() {
    streamingDone = true;
    if (!(pendingAnchor > 0 && scrollToAnchor(pendingAnchor)) && pendingScroll > 0) {
      window.scrollTo(0, pendingScroll);
    }
    dropRestore();
    refreshSearch();
    reportPosition(true);
    post({ type: 'complete' });
  }

  function appendChunk(html, isLast) {
    if (!html) {
      if (isLast) finishStream();
      return;
    }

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
    collectPictures();
    planSoon();

    /*
     * New text means the flat search index no longer describes the document.
     *
     * Marked stale rather than rebuilt: rebuilding on every batch would walk
     * the whole document once per chunk, and nothing needs the index until a
     * search actually runs. An open search is counted again once, when the
     * last batch is in (refreshSearch).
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

    if (isLast) finishStream();
    else reportPosition(true);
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

  function blobUrl(mime, data) {
    var binary = atob(data);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: mime || 'image/jpeg' }));
  }

  /** An SVG image takes href (SVG 2, which every Android WebView in support reads). */
  function isSvgImage(node) {
    return String(node.tagName).toLowerCase() === 'image';
  }

  function attachImage(token, mime, data) {
    if (!token) return;
    if (pictures[token]) { attachPicture(pictures[token], mime, data); return; }
    if (!data) return;
    try {
      var url = blobUrl(mime, data);
      // Tracked so they can be released; a blob: URL is a live reference and
      // the browser will not reclaim its bytes while one exists.
      blobUrls.push(url);

      // Every element referencing this token — a cover reused as a chapter
      // illustration is one entry delivered once.
      var targets = el.querySelectorAll('[data-sr-img="' + cssEscape(token) + '"]');
      for (var t = 0; t < targets.length; t++) {
        if (isSvgImage(targets[t])) targets[t].setAttribute('href', url);
        else targets[t].src = url;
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

  /* ==================== pictures around the reader ====================
   *
   * An EPUB or a comic loads its pictures as the reader comes near them, and
   * lets the furthest go when it holds too many (AUDIT7 R2, R5). They used to
   * all be loaded, so there had to be a limit on all of them, and past it a
   * book's pictures were missing and a comic would not open.
   *
   * The page decides and the host fetches. planPictures walks outward from the
   * picture at the top of the screen, further ahead than behind, and keeps as
   * many as fit in HOLD_BYTES. What it lacks it asks for, nearest first; what it
   * has beyond them it drops. A book whose pictures all fit ends up with all of
   * them, exactly as before.
   *
   * A picture that is not loaded still takes its real space: a blank drawing of
   * the same size stands in for it, from the size in the markup or the one it
   * had when it was here. So nothing moves as pictures come and go.
   */

  /** Compressed bytes held at once. The browser decodes only what is near the screen. */
  var HOLD_BYTES = 48000000;
  /** Pictures asked for at once: one on its way and the next few. */
  var ASK_AHEAD = 4;

  /** By token: { token, bytes, nodes, url, failed }. Empty unless the host fetches on request. */
  var pictures = {};
  /** Every place a picture appears, in document order. */
  var places = [];
  var lazyPictures = false;
  /** The last list asked for, so the same one is not sent twice. */
  var asked = '';

  function resetPictures(lazy) {
    for (var token in pictures) if (pictures[token].url) URL.revokeObjectURL(pictures[token].url);
    pictures = {};
    places = [];
    asked = '';
    lazyPictures = lazy;
  }

  /** Finds the pictures in the page, keeping what is known about those already here. */
  function collectPictures() {
    if (!lazyPictures) return;
    places = [];
    var nodes = el.querySelectorAll('[data-sr-img]');
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      var token = node.getAttribute('data-sr-img');
      var p = pictures[token];
      if (!p) p = pictures[token] = { token: token, bytes: Number(node.getAttribute('data-sr-len')) || 0, nodes: [], url: null, failed: false };
      places.push({ node: node, picture: p });
      if (p.nodes.indexOf(node) >= 0) continue;
      p.nodes.push(node);
      // A later chapter can use a picture that is already loaded.
      if (p.url) showPicture(p, node);
      else holdPlace(node, node.getAttribute('data-sr-size'));
    }
  }

  /** Stands a blank of the picture's size in for it. SVG images have a size of their own. */
  function holdPlace(node, size) {
    if (isSvgImage(node)) { node.removeAttribute('href'); return; }
    node.onload = node.onerror = null;
    var m = /^(\d+)x(\d+)$/.exec(size || '');
    if (!m) { node.removeAttribute('src'); return; }
    /*
     * The shape is said twice. The blank carries it for whatever the book's own
     * stylesheet does with an image's size, but takes a moment to load, and a
     * saved place is restored before that: so the element is told as well. The
     * width goes again once the blank is there: left on, it would stretch a
     * picture whose stylesheet gives only a height.
     */
    node.style.aspectRatio = 'auto ' + m[1] + ' / ' + m[2];
    if (!node.getAttribute('width') && !node.getAttribute('height')) {
      node.setAttribute('width', m[1]);
      node.setAttribute('data-sr-held', '');
      node.onload = function () { releaseWidth(node); };
    }
    node.src = 'data:image/svg+xml,' + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="' + m[1] + '" height="' + m[2] + '"/>');
  }

  /** Takes back the width holdPlace lent. */
  function releaseWidth(node) {
    node.onload = null;
    if (!node.hasAttribute('data-sr-held')) return;
    node.removeAttribute('data-sr-held');
    node.removeAttribute('width');
  }

  function showPicture(p, node) {
    if (isSvgImage(node)) { node.setAttribute('href', p.url); return; }
    releaseWidth(node);
    node.onerror = function () { failPicture(p); planPictures(); };
    // Only a picture whose size was not known moves anything when it arrives.
    node.onload = node.getAttribute('data-sr-size') ? null : function () {
      node.onload = null;
      if (node.naturalWidth) node.setAttribute('data-sr-size', node.naturalWidth + 'x' + node.naturalHeight);
      onImageSettled();
    };
    node.src = p.url;
  }

  /** The host's answer for one picture: its bytes, or none if it could not be read. */
  function attachPicture(p, mime, data) {
    // Asked for twice while the first was on its way.
    if (p.url || p.failed) return;
    try {
      if (!data) throw new Error('unreadable');
      p.url = blobUrl(mime, data);
      for (var i = 0; i < p.nodes.length; i++) showPicture(p, p.nodes[i]);
    } catch (e) {
      failPicture(p);
    }
    planPictures();
  }

  /** Says a picture is missing, where it would have been. */
  function failPicture(p) {
    if (p.url) URL.revokeObjectURL(p.url);
    p.url = null;
    p.failed = true;
    for (var i = 0; i < places.length; i++) {
      var node = places[i].node;
      if (places[i].picture !== p || isSvgImage(node) || !node.parentNode) continue;
      var note = document.createElement('span');
      note.className = 'sr-missing';
      note.textContent = 'This picture could not be shown';
      node.parentNode.replaceChild(note, node);
      places[i].node = note;
    }
    onImageSettled();
  }

  function dropPicture(p) {
    URL.revokeObjectURL(p.url);
    p.url = null;
    for (var i = 0; i < p.nodes.length; i++) holdPlace(p.nodes[i], p.nodes[i].getAttribute('data-sr-size'));
  }

  /** The first place at or below the top of the screen. Places are in page order. */
  function placeAtTop() {
    var low = 0, high = places.length - 1;
    while (low < high) {
      var mid = (low + high) >> 1;
      if (places[mid].node.getBoundingClientRect().bottom > 0) high = mid;
      else low = mid + 1;
    }
    return low;
  }

  function planPictures() {
    if (!lazyPictures || !places.length) return;
    var top = placeAtTop();
    var ahead = top, behind = top - 1;
    var keep = {};
    var want = [];
    var held = 0;
    var full = false;
    for (var step = 0; !full && (ahead < places.length || behind >= 0); step++) {
      // Two ahead for each one behind, until one side runs out.
      var forward = behind < 0 || (step % 3 !== 2 && ahead < places.length);
      var p = places[forward ? ahead++ : behind--].picture;
      if (keep[p.token] || p.failed) continue;
      full = held + p.bytes > HOLD_BYTES;
      if (full) break;
      held += p.bytes;
      keep[p.token] = true;
      if (!p.url && want.length < ASK_AHEAD) want.push(p.token);
    }

    // Only when something had to be left out: until then everything is kept.
    if (full) for (var token in pictures) if (pictures[token].url && !keep[token]) dropPicture(pictures[token]);

    var list = want.join();
    if (list && list !== asked) post({ type: 'wantImages', tokens: want });
    asked = list;
  }

  /** Follows the reader, a few times a second at most: each look reads layout. */
  var planTimer = null;
  function planSoon() {
    if (!lazyPictures || planTimer) return;
    planTimer = setTimeout(function () {
      planTimer = null;
      planPictures();
    }, 150);
  }

  /** The host is ready to fetch: this page has just been shown, or shown again. */
  window.__srPictures = function () {
    asked = '';
    planPictures();
  };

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
    resetPictures(false);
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

  post({ type: 'boot', scroll: SR_CONFIG.initialScroll });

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
