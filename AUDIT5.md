# AUDIT5 — Everyday use: bugs, UX gaps, structure, features and formats

The brief was the whole app, read from the point of view of someone who uses it
every day. Find the bugs, vulnerabilities, UI/UX problems and logic and
structural faults. List the features it should gain and the formats it should
add.

Read after [docs/history/AUDIT4.md](docs/history/AUDIT4.md). AUDIT4 was about crashes, data integrity and
security. This one is about what a reader *notices*: missing pages, text that
won't resize, a tap that does nothing, a library that can't be tidied. The two
overlap only where noted.

**Method.** Every module under `src/`, plus `App.tsx`, `app.config.js`, both
local Expo modules, [ROADMAP.md](ROADMAP.md) and [PLAN.md](PLAN.md), was read
by hand. Each finding gives:

- where it is;
- what happens, step by step;
- what the user sees;
- the fix.

Line links are to the tree at commit `4a73486`.

**What was verified and what was not.**

- `npm run check` (2026-12-11): typecheck clean, **629 tests pass**.
- **No device was used.** Everything in §2 A was confirmed by reading the code.
  §2 B lists the items that depend on runtime behaviour and must be confirmed
  on a phone.
- None of AUDIT4's fixes have been verified on a device either. Its device
  checklist (AUDIT4 §4) is still the first thing to run.

**Effort scale** used throughout: **S** ≈ under half a day, **M** ≈ 1–3 days,
**L** ≈ a week or more.

### Status

| Finding | Severity | Area | Summary | State |
|---|---|---|---|---|
| A1 | **High** | comics | Pages over 2 MB, and every page past 24 MB, are dropped without notice | **Fixed** — see "What was done" |
| A2 | **High** | markdown | Every source line becomes its own paragraph; tables, nesting and more are missing | **Fixed** |
| A3 | Medium | text | Font size, line height and font don't apply to `.txt` / `.log` | **Fixed** |
| A4 | Medium | text | Text is decoded as UTF-8 only; UTF-16 and legacy encodings are garbled | **Fixed**, including Markdown/HTML and Greek, Hebrew, Arabic, Thai |
| A5 | Medium | board | Dragging a card during another card's undo window moves the wrong card | **Fixed** |
| A6 | Medium | navigation | A card tapped while the reader is closing opens and is then torn down | **Fixed** |
| A7 | Medium | storage | The busy overlay doesn't block touches during restore, export or import | **Fixed** |
| A8 | Medium | PDF | Web links inside PDFs do nothing | **Fixed** |
| A9 | Medium | storage | Backups leave full copies in cache; export has no free-space check | **Fixed** |
| A10 | Low | storage | The restore picker accepts `application/zip` only (verify) | **Fixed** |
| A11 | Low | storage | "Open with" can reopen a file that is in its undo window | **Fixed** |
| A12 | Low | board | Group rename can start from a stale title | **Fixed** |
| A13 | Low | perf | The reader's file list reads file sizes from disk, synchronously (groups of 200+ older files: every swipe) | **Fixed** |
| A14 | Low | formats | TIFF imports but can never be opened | **Fixed** |
| A15 | **High** | reader | The viewer payload sent comic page bytes through `JSON.stringify`, one key per byte | **Fixed** (found while fixing A1) |
| A16 | **High** | PDF | Password-protected PDFs cannot be opened at all (reported by the user) | **Fixed**; Word, Excel and PowerPoint (Office 2010+) unlock too; ZIP/CBZ and DRM EPUBs explained |
| B1 | **High (if confirmed)** | gestures | An image's pan gesture probably blocks the swipe to the next file | **Fixed** with D9; verify |
| B2 | — | process | AUDIT4's device checklist has not been run | Open |
| C1 | Low | security | `data:` navigations are allowed in the viewer | Open |
| C2 | Low | privacy | Every "Open with" file is kept forever and goes into every backup | Open |
| C3 | Low | privacy | Backups are unencrypted zips | Note |
| C4 | Info | intents | StackRead is offered for every unknown file type (deliberate) | Note |
| D1 | **High** | library | Basic file management is missing | **Fixed** |
| D2 | Medium | library | Group rename is a bare tap on the title; groups can't be reordered | **Fixed** |
| D3 | Medium | import | Size limits and duplicates surface at open time, not import time | **Fixed** |
| D4 | Medium | search | Search is hidden, names-only, prefix-only and fails on CJK | **Fixed** |
| D5 | **High** | reader | The screen sleeps while reading | **Fixed**; needs a native rebuild |
| D6 | Medium | reader | Error screens are dead ends with raw error text | **Fixed** |
| D7 | Medium | reader | Wide tables need a two-finger drag nobody will discover | **Fixed** (hint, edge fade, Fit columns) |
| D8 | Medium | reader | Navigation gaps: group switch, tap zones, volume keys, rotation, go-to-page | **Fixed** except volume keys; rotation needs a native rebuild |
| D9 | Low | images | Zoom ignores the focal point; pan position isn't restored | **Fixed** (with B1) |
| D10 | Low | library | Delete is greyed out on the last group with no reason given | **Fixed** |
| D11 | Medium | a11y | Unlabelled cards, no font-scale handling, gesture-only reorder | **Fixed** |
| E1 | Medium | structure | File type is derived from the display name in one place, from `format` elsewhere | **Fixed** (before D1's rename) |
| E2 | Medium | structure | Visible order and stored order live in two stores and are joined by index | **Fixed** |
| E3 | Medium | structure | Every look duplicates Classic's components | **Fixed** |
| E4 | Low | structure | The 2,100-line viewer is a template literal | **Fixed** (script is viewer/viewer.js) |
| E5 | Low | structure | Large files whose comments are mostly incident history | **Fixed** for the worst blocks (prepare, formats, backup, epub, WebViewRenderer, LibraryScreen); LibraryScreen split |
| E6 | Low | docs | Drift: test count, an orphaned docstring, ZIP-preview types | **Fixed** |
| F5 | — | feature | Last-opened time per file, for a continue-reading shelf | **Done**, with the shelf |
| X3–X11 | — | formats | FB2, CBT, ODT, PPTX/ODP, RTF, SVG, notebooks, MHTML/EML, multi-page TIFF | **Done**; fixed-layout EPUB too; needs a native rebuild |
| X13 | — | formats | MOBI / PRC / AZW / AZW3 / PalmDOC (DRM-free) | **Done**; KF8 reassembly approximate |

### What was done (A1–A6, A15)

None of this has been run on a device yet; §5's verification list covers
each item. `npm run check` after the fixes: typecheck clean, **690 tests
pass** (61 new).

- **A1 — comics.** Pages are no longer unzipped when the comic is opened.
  `comicFromArchive` lists and budgets them from the central directory as
  before. It then returns a page stream (`Prepared.streamImages`) that fetches
  three pages per crossing to the worker while the renderer delivers them. JS
  holds one batch, not the book, so the 2 MB-per-page and 24 MB-total cuts are
  gone. What remains is a guard against hostile archives: 10 MB per page and
  96 MB declared in total. A page past either keeps its number and shows "Page
  N is too large to show" in its place. Undelivered pages hold a page-shaped
  space. The archive handle reloads from disk instead of closing over the
  bytes, and is released after the first full pass. The disk cache declines a
  stream, as it declines `loadImages`.
- **A15 — the payload.** Found while fixing A1. `WebViewRenderer` built its
  viewer payload as `{ ...prepared, … }`, so every field went through
  `JSON.stringify`. That includes a comic's or archive listing's `images`
  (a `Uint8Array` becomes an object with one key per byte, so a 12 MB comic
  became a string of over 100 MB) and a finished EPUB's `rest` (most of the
  book, sent again batch by batch afterwards). `viewerFields()` now copies
  exactly the seven fields the page reads.
- **A2 — Markdown.** A new module,
  [markdown.ts](src/renderers/webview/markdown.ts), renders Markdown at
  prepare time. It covers:
  - paragraph joining and hard breaks;
  - multi-line and lazy quotes;
  - nested and loose/tight lists, and task lists;
  - GitHub tables with alignment;
  - both emphasis syntaxes and strikethrough, with code spans protected;
  - setext headings, with heading ids prefixed `md-`;
  - reference links, autolinks and bare URLs.

  Its output now goes through both sanitisers. The viewer's own renderer is
  removed. Raw HTML is still shown as text, and images load only from `data:`
  URLs (others show their alt text). The disk cache's format version moved to
  3, so old raw-Markdown entries are dropped. Page counts are unchanged:
  they are still counted on the source.
- **A3 — plain text.** `#paper.plain` inherits the reading font, size and line
  height. `.log` files get a `mono` class: monospace, sized from
  `--sr-font-size`.
- **A4 — encodings.** A new module,
  [textEncoding.ts](src/renderers/webview/textEncoding.ts). UTF-8 keeps the
  native `File.text()` fast path. Only a result containing U+FFFD or NUL
  triggers detection, which checks in order:
  1. byte-order mark;
  2. UTF-16 without a mark;
  3. strict UTF-8;
  4. a per-encoding grammar plus common-character score, for GB18030, Big5,
     Shift-JIS, EUC-JP, EUC-KR, Windows-1251 and KOI8-R;
  5. Windows-1252 as the fallback.

  UTF-16 and Windows-1252 are decoded natively. Other legacy `.txt` files
  travel as base64 with their label, and the viewer decodes them with
  Chromium's `TextDecoder`. Page counts come from `charCount`, in characters.
  **Remaining gap:** Markdown and HTML in a legacy CJK or Cyrillic encoding
  fall back to Windows-1252, because they are converted before the viewer
  sees them. Greek, Arabic, Hebrew and Thai legacy encodings are not detected.
- **A5 — reorder.** `reorderWithinGroup(groupId, fileId, targetId)` moves by
  id through [store/reorder.ts](src/store/reorder.ts). The row turns drag
  positions into ids against the list it drew. Files in their undo window keep
  their place relative to the others.
- **A6 — reader close race.** `App.tsx` counts opens. A close records the open
  it belongs to, and `handleClosed` does nothing if another open has happened
  since. `handleOpenFile` waits for a loading PDF before replacing any mounted
  reader (AUDIT4 A8), which "Open with" used to do on its own. When a closing
  reader is replaced, `ReaderTransition` is remounted (`key`), so the new file
  grows from its card instead of sitting folded and invisible.

**Tests repaired, not deleted.** Seven existing tests pinned the old structure:

- the disk-cache version literal;
- the "Open with" wait;
- the single-bytes-read rule;
- the A8 close callback;
- the comic budget;
- the two viewer Markdown link tests.

Each now asserts the property it was guarding, with a note saying why. The
Markdown link-safety cases moved, extended, to
[markdown.test.ts](src/__tests__/markdown.test.ts).

### What was done (A7–A14)

`npm run check` after these: typecheck clean, **704 tests pass** (14 new).
None of it has been run on a device yet.

- **A7 — busy overlay.** Both overlays now take every touch: the board's
  "Importing… / Building backup… / Restoring…" and the app's "Opening file…".
  They are labelled for TalkBack. Hardware back does nothing while the board
  is busy. "Open with" and "Share" are held while the board is busy
  (`useIncomingFiles(loaded && !boardBusy, …)`); received files wait in the
  native queue and are taken once it is idle.
- **A8 — PDF links.** `offerExternalLink` moved to
  [renderers/externalLink.ts](src/renderers/externalLink.ts). `PdfRenderer`
  passes it as `onPressLink`, for the file on screen only. In-document links
  were already jumped to by the native view. Known limit: react-native-pdf
  splits its event message on `|`, so a URL containing one is cut short.
- **A9 — backup copies.**
  - Export copies are named to the second.
  - Copies more than a day old are deleted before each export and when the
    board loads. They are dated from their own name, by
    [exportCopies.ts](src/storage/exportCopies.ts). A day, because the share
    sheet returns before Drive or email have finished reading the file.
  - Export checks free space against the library's size plus the 200 MB
    reserve before writing, and refuses with a readable message.
  - The restore picker's copy is deleted when the restore finishes or fails,
    and when the confirm is cancelled or dismissed.
  - Copies left by restores before this fix stay until Android clears the
    cache.
- **A10 — restore picker.** Accepts `application/zip`,
  `application/x-zip-compressed` and `application/octet-stream`. Restore
  validates the contents regardless.
- **A11 — "Open with".** Files in their undo window are left out of the
  duplicate check, so a fresh copy is made. Undoing the removal instead was
  rejected: the file may belong to a deleted group, which no longer exists to
  restore it into.
- **A12 — rename draft.** `startEditing` seeds the draft from the current
  title; both title buttons use it.
- **A13 — sizes.** On launch, after the first frames and in 8 ms slices,
  `scheduleSizeBackfill` stats each entry without a `size` once.
  `recordSizes` then writes all of them to the index in one go, never over a
  known size, so the fallback stat is not reached again. *Correction to the
  finding:* `fileSize` already had a 200-entry cache, so the per-swipe cost
  applied only to the first open, and to groups of more than 200 older files,
  where the oldest-first cache misses on every pass.
- **A14 — TIFF.** The picker import uses `canReceive` (known **and**
  renderable), the rule folder, ZIP and "Open with" imports already used. A
  skipped TIFF is named in the existing "Some files were skipped" alert.

### What was done (A16)

Reported after the A1–A14 fixes: password-protected files could not be
opened. `npm run check`: typecheck clean, **711 tests pass** (7 new). Not yet
run on a device.

- **PDF.** When pdfium refuses with "Password required or incorrect
  password", [PdfRenderer](src/renderers/PdfRenderer.tsx) shows
  [PdfPasswordPrompt](src/components/PdfPasswordPrompt.tsx) in place of the
  page, instead of the raw error.
  - **Retry.** Each password tried is a new attempt: the lease is released,
    a new one is taken, and a new native view is mounted (`key`). The failed
    view is never reloaded in place with a lease already marked settled
    (AUDIT4 A8).
  - **Wrong password.** It says so and asks again.
- **Where the password lives.** [store/pdfPasswords.ts](src/store/pdfPasswords.ts)
  keeps it in memory, by file id, for the session only. It is never written to
  MMKV, the index or a backup. It is cleared through `lifecycle.ts`, like
  every id-keyed cache.
- **No pictures.** No cover and no preview frames are captured for a
  protected PDF. Both would put an unencrypted image of its pages on disk, and
  the cover on the board. The board's long-press preview gets no text from it
  either.
- **Search and the text view.** `modules/pdf-text` takes an optional password:
  a trailing nullable argument to `extractText`/`pageText`, and an option to
  `search`. It is passed only when there is one, so ordinary calls keep the
  arity older binaries expect. **This part is Kotlin and needs a native
  rebuild.** Until then, the document opens and reads, but find-in-document
  and Select text fail for protected PDFs.
- **Word and Excel.** These cannot be unlocked yet; doing so needs
  MS-OFFCRYPTO decryption. A protected `.docx` is recognised by its
  compound-file header, and a protected `.xlsx` by SheetJS's error. Both now
  explain that the file is protected and what to do instead (remove the
  password, or save as PDF), rather than showing a zip error.
- **Not covered.** Encrypted ZIP/CBZ entries and DRM-protected EPUBs still
  fail with a generic error; both are in §4.

### What was done (D1–D11, with B1 and E1)

`npm run check`: typecheck clean, **727 tests pass** (16 new). Not yet run on a
device. **Two new native packages, `expo-keep-awake` and
`expo-screen-orientation`, were added with `npx expo install`, so this needs a
native rebuild** (as does the `pdf-text` change from A16). Both are imported
lazily, so the current binary keeps working without them; it just lacks those
two features.

- **E1.** Every card, sheet and preview takes a file's type from its stored
  name, not its display name, so renaming cannot change a badge.
- **D1 — file management.** The file ⋯ menu adds:
  - Rename…, through a new [TextPromptSheet](src/components/TextPromptSheet.tsx);
  - Move left / right;
  - Share or open in…, which copies the file under its display name to a
    dated cache folder, swept after a day like exports
    ([shareFile.ts](src/storage/shareFile.ts));
  - File info;
  - Mark as finished / Start over / Mark as unread;
  - Select…, a multi-select mode: a tap toggles a card, which shows a check,
    and a bottom bar offers Move (one Move sheet for all) and Remove (one
    undoable batch). Back leaves the mode.

  Groups can be sorted by name or by newest.
- **D2.** The group ⋯ menu adds Rename…, Move up and Move down
  (`moveGroup`). Tapping the title still renames, as a shortcut.
- **D3.** The picker import refuses files over their format's open limit and
  names them in the summary. It asks once before adding duplicates (same name
  and size): Skip, or Add again.
- **D4 — search.**
  - The field shows from the first file.
  - A trigram FTS5 index (`files_tri`, created with its triggers in one
    guarded batch, so writes cannot break) matches any substring of three or
    more characters, in any script.
  - Shorter queries keep the word-prefix index; one- and two-character CJK
    queries scan names with `LIKE`.
  - Files whose group title matches follow the name matches.
  - The query planning is pure and tested
    ([searchQuery.ts](src/storage/searchQuery.ts)).
- **D5.** The screen stays on while the reader is open, released when it
  closes. It can be turned off in the reader's ⋯ menu.
- **D6.** [ErrorView](src/components/ErrorView.tsx) replaces both renderers'
  error text. It gives plain words for missing, too-large, protected and
  renderer-crash cases, and hides library jargon. Actions: Try again (a
  fresh open), Open in another app, and Remove from library (with the usual
  undo).
- **D7 — wide tables.**
  - An overflowing table fades at its right edge until scrolled to the end.
  - The first one in a document shows a three-second hint about the
    two-finger drag.
  - A spreadsheet gets a Fit columns / Actual width button.

  All of this is built by the viewer, not by content.
- **D8 — reader navigation.**
  - Switching group returns to the file last read in it (MMKV, per group).
  - The reader's ⋯ menu adds "Tap edges to turn pages" (left and right
    thirds jump a page; images move to the next file), "Lock rotation", and
    "Go to page…" for documents with pages.
  - **Not done: volume-key paging.** It needs native key handling in
    `MainActivity` through a config plugin, which could not be built or
    tested here.
- **D9 + B1 — images.** Pinch zooms about the fingers and double-tap zooms
  where it lands. The pan position is remembered with the zoom, as window
  fractions, and cleared with the file. The pan uses manual activation and
  joins only when zoomed, which fixes the probable B1 swipe block.
- **D10.** Delete stays available on the last group and explains why the
  group has to stay.
- **D11 — accessibility.**
  - Cards (Classic and looks) have a role, a label ("PDF, Thesis.pdf, 42
    percent read") and a hint.
  - Card text is capped at 1.3× the system font size.
  - The add tile and dropdowns have roles.
  - Move left/right gives reordering without a drag.

### What was done (X1, X2, E3)

`npm run check`: typecheck clean, **737 tests pass** (10 new). Not yet run on
a device.

- **X1 — text and code.** 43 new rows in [formats.ts](src/storage/formats.ts),
  all through the existing text viewer:
  - data: .json .xml .yaml/.yml .toml .ini .conf .cfg .env;
  - subtitles and markup: .srt .vtt .tex .rst .org .nfo;
  - code: .py .js .jsx .tsx .java .kt .kts .c .h .cpp .cc .hpp .cs .go .rs
    .swift .rb .php .sh .bash .ps1 .lua .r .dart .scala .css .sql.

  A new `mono` flag gives code, data and logs a monospace face; prose text
  keeps the reading font. All use `text/plain`, so StackRead joins no new share
  sheets. **`.ts` is deliberately left out**: it is as often an MPEG
  transport-stream video as TypeScript (`.tsx` is in).
- **X2 — spreadsheets.** .ods, .xlsm and .xlsb go through SheetJS, tested on
  real files SheetJS writes. Their MIME types were added to the intent
  filters in `app.config.js`, which needs the native rebuild to take effect.
- **E3 — Classic is a skin.**
  - [classicBoard.tsx](src/looks/classicBoard.tsx) implements the board's
    slots: header, empty state, search, action sheet, new-group button, row
    header, title style, card and add tile.
  - [classicReader.tsx](src/looks/classicReader.tsx) implements the reader's:
    top bar, bottom bar, Jump-to-file, Switch-group and Display sheets.
  - `LibraryScreen`, `GroupRow` and `ReaderScreen` render
    `slots = skin ?? CLASSIC_*` with no structural branch, so the rename
    field, header, search and bars each exist once.
  - What Classic draws is unchanged: the inline blocks were moved with their
    styles.
  - The reader half is imported only by the reader, so the startup bundle is
    unchanged. A test pins that no `{skin ? (` branch comes back.
  - `skin` itself is kept only where a difference is genuinely look-only
    (a sheet subtitle, the status-bar style).

### What was done (follow-ups: encoding, protected files, reporting, E2, E4–E6)

`npm run check`: typecheck clean, **761 tests pass**. Not yet run on a device.

- **Encoding (A4, finished).**
  - Markdown and HTML in a legacy encoding are decoded natively by
    `iconv-lite`, lazy-imported. Plain text still goes to the viewer.
  - Greek (1253), Hebrew (1255), Arabic (1256) and Thai (874) are now
    detected. These alphabets share byte values with Cyrillic, so they are
    told apart by a letter-frequency likelihood, not a count. All 17 real
    encoded samples are detected and decode exactly, Russian in both
    encodings included.
- **Protected files.**
  - A password-protected ZIP or comic is recognised from its central
    directory and refused with a sentence; before, a comic opened with every
    page blank.
  - A DRM-protected EPUB (Adobe `rights.xml`, Readium LCP `license.lcpl`, or
    a real cipher in `encryption.xml`) is refused by name. Obfuscated fonts
    are not mistaken for DRM. See [zipProbe.ts](src/renderers/webview/zipProbe.ts).
  - **Not done: unlocking protected Word/Excel files.** It needs
    MS-OFFCRYPTO agile decryption: 100,000 rounds of SHA-512 key derivation
    and AES-256, two crypto dependencies, encrypted fixtures to test against,
    and keeping the decrypted document out of the disk cache. A task of its
    own. They still say they are protected and what to do.
- **Error reporting (TASKS2 R7-1, partly).** Handled failures are kept in
  `ui/crashLog.ts`: the last 20, path-scrubbed, never file names. They go out
  with the opt-in crash email or from Settings > Send a problem report.
  Routed: library open/save, failed opens (PDF and WebView), search index and
  queries, imports, deletes, received files. **No vendor**: Sentry needs a DSN
  and would send data off the device, so it is the owner's decision.
- **Minor.**
  - A PDF link containing `|` is passed whole. The react-native-pdf patch was
    rebuilt by hand; regenerating it with patch-package swept in Gradle build
    output.
  - `.numbers` opens through SheetJS, tested on a real file.
  - The launch sweep also clears document-picker copies over a day old.
- **E2.** One definition of a group's visible order (`visibleIds` in
  `store/reorder.ts`, `visibleGroupIds` in `selectors.ts`), used by the row,
  Move left/right, group switching and the delete count.
- **E4.** The viewer's script is a real file,
  [viewer/viewer.js](src/renderers/webview/viewer/viewer.js), taken verbatim
  from what the template emitted.
  - The four values it used to interpolate arrive in a `SR_CONFIG` line.
  - `npm run viewer` (first step of `npm run check`) writes the inlined
    constant, and a test fails if it is stale.
  - `viewerHtml.ts` went from about 2,140 lines to 459.
- **E5 (partly).** LibraryScreen's import, backup and restore handlers and
  their busy state moved, unchanged, to
  [useBoardTransfers.ts](src/screens/useBoardTransfers.ts): 1,478 lines down
  to 1,235. Comments that are incident history were **not** trimmed. That is
  a careful editorial pass, deciding which history is still the "why".
- **E6.** The orphaned `extensionOf` docstring is back above its function.

---

## 1. Summary

- **The foundations are sound.** Architecture, security and data integrity hold
  up. No exploitable issue was found. One memory problem large enough to
  threaten a comic open, A15, turned up while A1 was being fixed.
- **What a reader notices first** is format fidelity: comics with pages missing
  (A1), Markdown in one-line paragraphs (A2), plain text stuck at 14 px
  monospace (A3), and garbled non-UTF-8 text (A4).
- **The logic bugs are at the edges between subsystems:** the undo window
  against reordering (A5), the close animation against a new open (A6), and a
  long operation against an interactive board (A7).
- **The library can't yet be tidied.** No file rename, no group reorder, no
  multi-select, no share, no file info (D1, D2).
- **The reader lacks the basics every reading app has.** Keep-screen-on (D5)
  is the most-complained-about omission in the category.
- **About a dozen common formats are cheap to add.** For most it is one entry
  in [formats.ts](src/storage/formats.ts) (§4).

---

## 2. Findings

### A. Bugs (confirmed from source)

#### A1 — Comics lose pages without saying so · High

[prepare.ts:361-373](src/renderers/webview/prepare.ts#L361-L373).
`comicFromArchive` chooses which pages to show before unzipping:

- a page whose declared size is over `MAX_INLINE_IMAGE_BYTES` (2 MB,
  [line 161](src/renderers/webview/prepare.ts#L161)) is skipped;
- once the chosen pages reach `MAX_TOTAL_IMAGE_BYTES` (24 MB,
  [line 175](src/renderers/webview/prepare.ts#L175)) the loop stops.

`totalPages` is the number kept
([line 409](src/renderers/webview/prepare.ts#L409)), so the page counter agrees
with the shortened book and nothing tells the reader anything is missing.
`MAX_PREPARE_BYTES` allows a CBZ of 40 MB, so in practice:

- A 40 MB comic of ~1.5 MB pages shows the first ~16 of ~26 pages.
- One 2.5 MB double-page spread in the middle is silently missing; the story
  jumps.
- A high-resolution scan with every page over 2 MB doesn't open at all: "Comic
  pages were too large to display"
  ([line 401](src/renderers/webview/prepare.ts#L401)).

The budget predates two changes. Pages are now streamed to the viewer as binary
by token rather than embedded, and the archive is parked on the worker (AUDIT4
A2). What still costs memory is unzipping *every chosen page up front*.

**Fix.**

1. **Now (S).** When pages are dropped, show a notice through the existing
   `warn` path: "Showing 16 of 26 pages — the rest are too large to load at
   once".
2. **Then (M).** Load pages lazily. List every page and emit one placeholder
   per page. Unzip and deliver pages in a window around the visible one,
   through the parked archive handle, and revoke blob URLs well behind the
   reader. Drop the 2 MB skip. Keep a per-page ceiling only as a guard against
   a decompression bomb, checked against the declared size.
3. **Test.** A fixture with one oversized page and a total over budget must
   list every page.

#### A15 — The viewer payload sent page bytes through JSON · High · Fixed

[WebViewRenderer.tsx](src/renderers/WebViewRenderer.tsx) built the payload
as `{ ...prepared, scroll, anchor, settings, streaming }` and posted
`JSON.stringify(payload)`, or inlined it as the JSON island. `Prepared`
carries:

- **`images`**, whose `bytes` are a `Uint8Array`. `JSON.stringify` writes
  that as `{"0":255,"1":216,…}`, about 13 characters per byte. A comic's
  chosen pages (up to 24 MB) became a payload string of hundreds of
  megabytes, which was then escaped again by Android's `JSONObject` and parsed
  twice in the WebView. The archive listing's previews did the same.
- **`rest`**, which for a finished EPUB in the cache (`replacePrepared`) is
  most of the book, sent in the first payload and then again batch by batch.

The viewer reads none of these. Fixed by `viewerFields()`; see "What was done"
above.

#### A2 — Markdown makes every line its own paragraph · High

[viewerHtml.ts:493-578](src/renderers/webview/viewerHtml.ts#L493-L578).
`renderMarkdown` walks the source line by line. Any line that isn't a heading,
rule, quote, list item or fence is pushed as its own `<p>`
([line 572](src/renderers/webview/viewerHtml.ts#L572)). Most Markdown is
hard-wrapped at ~80 columns: every README, most notes, anything from
`git`-adjacent tools. So a paragraph renders as a stack of one-line paragraphs
with paragraph spacing between them. Quotes have the same problem, one
`<blockquote>` per line.

Also missing or wrong:

- **Tables.** GFM pipe tables render as raw `| a | b |` text.
- **Nested lists.** Indentation is ignored, so they come out flat.
- **List items that continue onto the next line.** The continuation closes the
  list and becomes a paragraph.
- **Setext headings.** The `---` under a heading becomes an `<hr>`.
- **Unsupported syntax:** task lists, `_em_` / `__strong__`, indented code
  blocks, bare URLs and reference-style links.
- **Code spans.** The emphasis passes run after them, so `` `a**b**c` `` is
  bolded inside the code.
- **Relative images.** `![](img/x.png)` can never load (the CSP allows only
  `blob:` / `data:`) and shows as a broken image. Render the alt text instead.

**Fix.** Two routes:

1. **Fix in place.**
   - Buffer consecutive paragraph lines and join them with a space. A line
     ending in two spaces or `\` becomes a `<br>`.
   - Buffer quote lines the same way.
   - Protect code spans with placeholders before the emphasis passes.
   - Add pipe tables wrapped in `.sr-scroll-x`, and nest lists by indent.
2. **Render in [prepare.ts](src/renderers/webview/prepare.ts)** with a small,
   lazy-imported parser (`marked` or similar), the way DOCX uses mammoth.
   - Both sanitiser passes then run on its output.
   - Link and image URLs must keep `safeUrl`'s scheme check.
   - The parser must stay out of the startup graph (`startupBundle.test.ts`).

Route 2 is recommended. A hand-written parser in the viewer will keep
collecting edge cases, and the output already passes two sanitisers. Either
way, add these fixtures:

- a wrapped paragraph gives one `<p>`;
- a pipe table gives a `<table>`;
- `[x](javascript:…)` gives `#`.

#### A3 — Text size, line spacing and font don't apply to .txt and .log · Medium

[viewerHtml.ts:343](src/renderers/webview/viewerHtml.ts#L343):
`#paper.plain { white-space: pre-wrap; font: 14px/1.6 ui-monospace, … }`. The
`font` shorthand sets size and line height outright. So the Display sheet's
`--sr-font-size` and `--sr-line-height`
([lines 159-176](src/renderers/webview/viewerHtml.ts#L159-L176)) and the looks'
`--sr-font` never reach plain text. A novel saved as `.txt`, common for
public-domain and web-novel downloads, is stuck at 14 px monospace whatever the
reader sets.

**Fix (S).** Prose `.txt` inherits `#paper`'s font, size and line height and
keeps only `white-space: pre-wrap`. Keep monospace for `.log`, and for the code
formats in §4, through a separate class (`plain mono`), still sized by
`--sr-font-size`.

#### A4 — Text that isn't UTF-8 is garbled · Medium

[prepare.ts:649](src/renderers/webview/prepare.ts#L649):
`await target.text()` decodes as UTF-8. That garbles:

- UTF-16 files, i.e. Windows Notepad's "Unicode" and many older subtitle and
  `.txt` e-books;
- books in Windows-1251/1252, GBK/GB18030, Big5, Shift-JIS or EUC-KR, which is
  a large share of `.txt` e-books outside English.

The board snippet already handles part of this.
[decodePrefix](src/storage/snippet.ts#L153) falls back to Latin-1 for
non-UTF-8 bytes (AUDIT4 A7). So a card's preview and the opened file can
disagree.

**Fix (S–M).**

1. **Byte-order mark.** `EF BB BF`, `FF FE` and `FE FF` select utf-8,
   utf-16le and utf-16be.
2. **UTF-8, strictly.** Try `TextDecoder('utf-8', { fatal: true })` (verify
   that Hermes supports `fatal`; fflate's `strFromU8` with an `isUtf8` check is
   the fallback).
3. **Anything else.** Send the bytes to the viewer. Chromium's `TextDecoder`
   supports every WHATWG encoding. Pick one with a byte-frequency heuristic or a
   small lazy-imported detector.
4. **A manual override.** Add "Text encoding…" to the reader menu for when the
   guess is wrong, remembered per file in MMKV.

Apply the same handling to CSV/TSV, Markdown, and HTML that has no
`<meta charset>`.

#### A5 — Dragging a card can move a different card · Medium

[useGroupFileIds](src/store/selectors.ts#L61-L77) leaves out ids in their undo
window (`hiddenIds`). So a row's cards, and `DraggableCard`'s `index` and
`count`, are positions in the *visible* list.
[DraggableCard.tsx:165](src/components/DraggableCard.tsx#L165) computes the
drop target in that space and calls `onReorder(index, target)`. That reaches
[reorderWithinGroup](src/store/library.ts#L444), which splices
`s.groupOrder[groupId]`, and that array still contains the hidden id.

Scenario:

1. The row is `[A, B, C, D]`. Remove B; the undo toast shows.
2. Within 5 s, drag D to the front. D's visible index is 2.
3. The store splices index 2 of `[A, B, C, D]`, which is C. **C moves to the
   front; D stays.**
4. If the removal is undone, B reappears in a position nobody chose.

The window is 5 seconds, but remove-then-tidy is exactly when people reorder.

**Fix (S).** Reorder by id, e.g. `reorderWithinGroup(groupId, fileId,
beforeId | null)`, or translate visible indices to ids at the call site and
resolve them against `groupOrder` in the store. Test: a hidden id in the middle,
a reorder by visible index, and an assertion that the *dragged* id moved. See
E2 for the structural cause.

#### A6 — A card tapped while the reader is closing is torn down · Medium

[App.tsx:198-241](App.tsx#L198-L241). Closing happens in two steps:

1. `handleClose` sets `closing`. The board mounts under the folding reader
   ([line 280](App.tsx#L280)) and takes touches.
2. When the fold ends, `ReaderTransition` calls `handleClosed`. That waits for
   `whenPdfiumSettled`, up to 2 s for a PDF still loading, and then calls
   `setReading(null)` unconditionally ([line 238](App.tsx#L238)).

If a card is tapped during that window, `handleOpenFile` sets `closing=false`
and `reading=newFile`. Then:

- The close already under way still calls `handleClosed`, or its pending
  pdfium wait resolves. Either way `setReading(null)` unmounts the reader the
  user just opened.
- `ReaderTransition` is not keyed by file (only its child is). It is the same
  instance, mid-fold, so the entrance doesn't replay.

**User sees:** press back and immediately tap the next book, and nothing opens,
or a reader flashes and vanishes. This is a very common gesture. After a PDF
the window is up to 2 s.

**Fix (S).**

- Add an open generation. `handleOpenFile` increments `openGen.current`.
  `handleClosed` captures the generation when the close started and does
  nothing if it has changed by the time the wait resolves.
- Key `ReaderTransition` by `reading.id`, so a new open gets a fresh entrance.
- The alternative, making the board ignore touches while `closing`, is simpler
  but makes the board feel dead for 0.3–2 s.

#### A7 — The busy overlay doesn't block the board · Medium

[LibraryScreen.tsx:1063-1068](src/screens/LibraryScreen.tsx#L1063-L1068). The
"Importing… / Restoring… / Building backup…" overlay has
`pointerEvents="none"`, so every card, menu and button under it still works.

- **Files added during a restore are deleted.** The restore commits the backup's
  index, and [pruneToManifest](src/storage/backup.ts#L686) removes every
  library file not in the backup. A file added mid-restore, through the picker
  or "Open with", is copied in and then vanishes.
- **Other edits during a restore act on a library about to be replaced.** A file
  opened, moved or removed mid-restore reads or edits the old library.
- **Removals during an export can break it.** A removal's commit deletes bytes
  the archive is about to read; the export fails with a raw error.

**Fix (S).**

- Let the overlay take touches (`pointerEvents="auto"`, with an accessibility
  label for the state).
- Disable Settings and "+" while busy.
- Block hardware back during a restore.
- "Open with" arrives through `App.tsx`, not the board, so queue incoming files
  in [incoming.ts](src/storage/incoming.ts) until the restore finishes.

#### A8 — Links in PDFs do nothing · Medium

[PdfRenderer.tsx:~500-512](src/renderers/PdfRenderer.tsx#L500-L512). The
`<Pdf>` element passes no `onPressLink`, and react-native-pdf's default handler
is a no-op. Tapping a URL, a DOI or a reference link in a paper does nothing.
Links within the document are jumped to natively and are unaffected. For the
paper-plus-references use case in CLAUDE.md §1, web links are the ones that
matter.

**Fix (S).** Move `offerExternalLink`
([WebViewRenderer.tsx:185](src/renderers/WebViewRenderer.tsx#L185)) into a
shared module; it already restricts to http/https and asks first. Pass it as
`onPressLink`. Consider allowing `mailto:` behind the same prompt. Check on a
device that internal links still jump.

#### A9 — Backups leave full copies on the device · Medium

- **Exports are never deleted.** Each export writes
  `Paths.cache/stackread-<YYYYMMDD-HHMM>.zip`
  ([backup.ts:160](src/storage/backup.ts#L160)) and hands it to the share sheet,
  and nothing deletes it. Android clears an app's cache only under storage
  pressure, so each backup leaves a copy of the whole library behind. A 3 GB
  library backed up weekly fills a phone. Android's storage settings show
  StackRead's cache growing with no explanation.
- **Export never checks free space.** A library bigger than the free space fails
  partway with a raw error and leaves the partial zip behind.
- **Restore makes an extra copy that is never deleted.** The picker uses
  `copyToCacheDirectory: true`
  ([LibraryScreen.tsx:635-637](src/screens/LibraryScreen.tsx#L635-L637)), so
  the backup is copied into cache before anything reads it.
  - That copy is made before the restore's own free-space budget
    ([backup.ts:441-446](src/storage/backup.ts#L441-L446)) is computed, so the
    budget can't see it.
  - A restore therefore needs about three times the backup's size free (the
    picker copy, staging, the library), and the first copy can fill the device
    unchecked.
- **Two exports in the same minute get the same filename.** The second
  overwrites the first, which the share target may still be reading.

**Fix (S).**

- At the start of each export, and at launch, delete earlier `stackread-*.zip`
  files from cache. Don't delete straight after `shareAsync` resolves: on
  Android it can resolve before the receiving app has finished reading.
- Timestamp names to the second.
- Before exporting, check that free space covers the library size plus a
  reserve.
- Delete the picker's copy in a `finally` after restore. Better, read the
  `content://` URI directly with `copyToCacheDirectory: false`, if
  expo-file-system 57 can stream it (check the v57 docs).

#### A10 — The restore picker may grey out valid backups · Low (verify)

[LibraryScreen.tsx:636](src/screens/LibraryScreen.tsx#L636) asks the system
picker for `application/zip` only. File providers label files by their own
rules. Drive and some file managers report a `.zip` as
`application/x-zip-compressed` or `application/octet-stream`, and the backup
then can't be picked. The intent filters already allow for this
([app.config.js:57-61](app.config.js#L57-L61), and `MIME_ALIASES` in
[formats.ts](src/storage/formats.ts)).

**Fix (S).** `type: ['application/zip', 'application/x-zip-compressed',
'application/octet-stream']`. Restore validates the archive's contents anyway.

#### A11 — "Open with" can reopen a file that is being removed · Low

[incoming.ts:75](src/storage/incoming.ts#L75) checks for duplicates against
`Object.values(library.filesById)`. That still holds files in their 5 s undo
window, because backgrounding no longer commits them (AUDIT4 E4).

Scenario: remove a file, switch to a file manager, and "Open with" the same
file. StackRead opens the entry that is about to be deleted, and the commit
then deletes its bytes under the open reader.

**Fix (S).** Treat the incoming file as an undo: cancel the pending removal and
open the entry. That is what the user evidently wants. At the least, leave
`hiddenIds` out of the duplicate check.

#### A12 — Group rename can start from a stale title · Low

[GroupRow.tsx:117](src/components/GroupRow.tsx#L117) seeds `draft` from
`group.title` once, at mount, and resyncs it only on a no-op commit. If the
title changes while the row stays mounted, the editor opens with the old name
and saving puts it back. That can happen:

- through a restore that keeps the group ids;
- through the second title editor in the same file
  ([line 176](src/components/GroupRow.tsx#L176));
- through a future rename item in the ⋯ menu (D2).

**Fix (S).** Seed the draft when entering edit mode:
`setDraft(group.title); setEditing(true)`.

#### A13 — The reader's file list reads sizes from disk on every swipe · Low

[ReaderScreen.tsx:332-343](src/screens/ReaderScreen.tsx#L332-L343) builds the
Jump-to-file rows with `formatBytes(f.size ?? fileSize(f))`, memoised on
`[files, index]`, and the looks' file sheet does the same. `fileSize` is a
synchronous filesystem stat for every entry imported before `size` was
recorded. It has a 200-entry cache evicted oldest first. So the first render
stats every such file, and in a group of more than 200 the cache misses on
every pass: each change of `index`, which is every swipe, stats them all again
on the JS thread. (The original version of this finding missed the cache and
said every group; corrected while fixing it.)

**Fix (S).** Backfill `size` once, in a chunked pass after load like
`pruneOrphans`, and drop the fallback. Or show no size when it's unknown.

#### A14 — TIFF imports but can never open · Low

[formats.ts:65-66](src/storage/formats.ts#L65-L66) registers `tiff` / `tif`
with `supported: false`. `isKnownExtension` accepts them, so the picker
([files.ts:71](src/storage/files.ts#L71)) and folder/ZIP import copy them in.
The card shows "soon" for ever, and opening fails. The share path already
refuses them (`isRenderable` in
[incomingName.ts:48](src/storage/incomingName.ts#L48)), and
`extensionForMime`'s comment explains why. Office scanners and fax apps produce
multi-page TIFF, so people will try.

**Fix (S).** Refuse unsupported formats at import, with a message naming what
was skipped. Or support TIFF (§4).

### B. Verify on a device

#### B1 — Swiping away from an unzoomed image probably doesn't page · High if confirmed

[ImageRenderer.tsx:74-96](src/renderers/ImageRenderer.tsx#L74-L96). The
comment says "At scale 1 this gesture never activates, which leaves the
horizontal drag free for the pager." The code does not do that:

- The pan has no `.enabled()`, `minPointers` or `manualActivation`. It
  activates at RNGH's default distance and merely returns early in `onUpdate`
  ([line 85](src/renderers/ImageRenderer.tsx#L85)). That is the pattern CLAUDE.md
  §5.2 names.
- Its default activation distance is shorter than the pager's
  `activeOffsetX(±24)`.
- The two gestures are in different detectors, and neither declares
  `simultaneousWithExternalGesture`.

So the image's pan should claim the touch first, and the pager never sees the
swipe.

**Check.** In a group of two images, swipe from the first. If it doesn't page,
or pages only on a hard fling, fix it:

- Gate the pan on zoom, the way the pager gates on it: either `.enabled(zoomed)`
  from React state mirrored from `onScaleChange`, or `manualActivation(true)`,
  activating in `onTouchesMove` only when `scale.value > 1`.
- Correct the comment.

#### B2 — AUDIT4's device checklist is outstanding

AUDIT4 §4, "Device verification matrix", has not been run. Run it in the same
session as §5's checks below.

### C. Security and privacy

The posture is strong, and this audit found nothing exploitable. What holds:

- A CSP of `default-src 'none'` with a per-document script nonce.
- Two sanitiser passes, including every streamed batch.
- The inert WebView props.
- Link interception: in-book links seek, external links are http/https only and
  ask first.
- Restore is validated, staged and size-capped.
- ZIP entry names are reduced to their last segment.
- SQL is parameterised throughout.
- Incoming files are `content://` only, and copies are confined to the app's
  files directory.

The items below are hardening and privacy.

#### C1 — `data:` navigations are allowed · Low

[WebViewRenderer.tsx:198-199](src/renderers/WebViewRenderer.tsx#L198-L199):
`allowOnlyBundledContent` returns true for any `data:` URL. Nothing can
navigate the viewer today: links are intercepted, the CSP blocks script, and
`form-action 'none'` blocks forms. But if a future gap did navigate the top
frame to `data:text/html,…`, that document would load **without the viewer's
CSP** and with the native bridge, because Android exposes the JavaScript
interface to every page in the WebView. Bridge messages are validated (AUDIT4
D5), which limits the damage.

**Fix (S).** Allow `data:` only for the initial load, or only for the exact
initial URL, if the platform reports one at all. Check on a device which URL
the first load actually reports.

#### C2 — "Open with" keeps every file forever · Low (privacy)

[incoming.ts](src/storage/incoming.ts) copies every received file into "Opened
files" permanently. It stays in the library, in search and in every backup. A
payslip or a medical PDF opened once from an email then travels in every backup
the user shares.

**Fix (M).** Give "Open with" an "Open without saving" mode: a temporary entry,
removed when the reader closes. Or let "Opened files" entries expire after N
days unopened (a setting), and say in that group that these are copies.

#### C3 — Backups are plain zips · Low (note)

A backup goes wherever the user shares it (Drive, email, chat) and holds every
file and reading position unencrypted. That's acceptable for now. Say so in the
backup flow ("Backups aren't encrypted"). An optional passphrase is a later,
**L** item: zip AES needs native support or a vetted JS implementation.

#### C4 — StackRead is offered for every unknown file · Info (deliberate)

[app.config.js:57-61](app.config.js#L57-L61) adds `application/octet-stream` to
the VIEW filter because vendor file managers label `.epub`, `.cbz` and `.md`
that way. As a side effect, StackRead appears in "Open with" for `.apk`, `.exe`
and anything else. That is not a vulnerability (only `content://` is accepted,
and copies are confined), but the refusal should be a clear "StackRead can't
open .apk files", not a generic failure.

### D. User experience

#### D1 — Basic file management is missing · High

The file ⋯ menu offers Open, Move and Remove. A library that people live in
also needs:

| Action | Why | Effort |
|---|---|---|
| **Rename file** | Download names are rarely readable (`9781234567890_v3_final.pdf`). Depends on E1 | S |
| **Multi-select** (move, remove) | Tidying 30 files one menu at a time is where people give up | M |
| **Share / Open in another app** | Send a paper to a colleague; open a DOCX in an editor | S (`expo-sharing` already in use) |
| **File info** | Size, format, added date, pages, progress, original name | S |
| **Mark finished / reset progress** | Progress currently only grows | S |
| **Sort a row** | By name, added or recently read, on top of manual order | S–M |

#### D2 — Group rename is a bare tap; groups can't be reordered · Medium

- **Rename is easy to trigger and impossible to find.** It is a bare tap on the
  title ([GroupRow.tsx:154](src/components/GroupRow.tsx#L154),
  [176](src/components/GroupRow.tsx#L176)). It fires by accident while
  scrolling, and no menu mentions it.
- **Group order is fixed.** Groups stay in creation order, with no way to move
  one.

**Fix (S).** Add "Rename", "Move up" and "Move down" to the group's ⋯ menu
(LibraryScreen, near [line 811](src/screens/LibraryScreen.tsx#L811)). Add a
`reorderGroups` action to [library.ts](src/store/library.ts). Keep the tap if it
tests well, but make it no longer the only way. Long-press drag of whole rows
can come later.

#### D3 — Problems surface when opening, not when importing · Medium

- **Size limits.** `MAX_PREPARE_BYTES` is enforced only when opening. A 60 MB
  CSV is copied in and gets a card, and only fails with "This file is too large
  to display" when tapped. Check at import, and say so then.
- **Duplicates.** The picker never checks for them. Adding the same PDF twice
  makes two cards and two copies on disk. The share path already deduplicates
  by name and size; use the same check, offering "Add anyway / Skip".
- **TIFF.** See A14.

#### D4 — Search is hard to find and misses obvious matches · Medium

[db.ts:380](src/storage/db.ts#L380). The index is FTS5 with the `unicode61`
tokenizer ([line 169](src/storage/db.ts#L169)), over names only. The problems:

- **It's hidden until the library has 12 files** (`SEARCH_THRESHOLD`,
  [LibraryScreen.tsx:71](src/screens/LibraryScreen.tsx#L71)).
- **It matches prefixes of whole words only.** "book" doesn't find
  "Handbook".
- **Chinese and Japanese names mostly can't be found.** `unicode61` treats an
  unbroken run of CJK characters as one token, so searching part of such a name
  finds nothing.
- **Group titles aren't searched.**

**Fix (M).**

- Add a second FTS5 table with `tokenize = "trigram"` (SQLite ≥ 3.34; confirm
  the version expo-sqlite bundles). Use it for queries of 3 characters or more
  and keep the prefix index for shorter ones.
- Include group titles in the results.
- Show the search field always, or at least from 5 files.
- Content search is on [ROADMAP.md](ROADMAP.md) and is a separate, larger item.

#### D5 — The screen sleeps while reading · High

There is no keep-awake anywhere. At a 30-second system timeout, the screen dims
mid-page, and reading apps are judged on this before almost anything else.

**Fix (S).**

- Use `expo-keep-awake`, active while a reader is open and the app is in the
  foreground. Check its v57 API first (AGENTS.md).
- Add a Display setting: "Keep screen on: Always / 5 min after last scroll /
  Off". The timeout variant saves battery when the phone is put down open.

#### D6 — Error screens are dead ends · Medium

- **The WebView error view is text only**
  ([WebViewRenderer.tsx:~1194-1201](src/renderers/WebViewRenderer.tsx#L1194-L1201)),
  with no action.
- **PDF errors show raw text.**
  [PdfRenderer.tsx:459](src/renderers/PdfRenderer.tsx#L459) shows `String(e)`,
  so a protected PDF reads "Error: Password required or incorrect password".
- **Import, export and restore alerts show raw messages**
  ([LibraryScreen.tsx:479](src/screens/LibraryScreen.tsx#L479), 574, 586, 626,
  663, 673).

**Fix (S–M).** Build one `ErrorView` with a mapping from cause to message:

| Cause | Message and action |
|---|---|
| Password-protected | "This PDF is password-protected", plus Enter password (on ROADMAP) |
| Too large | Size and limit, plus "Open in another app" |
| Missing on disk | "This file is missing", plus Remove |
| Unreadable | "This file couldn't be read", plus Retry |

Every case also offers Retry, Open in another app and Remove from library.

#### D7 — Wide tables need a two-finger drag · Medium

[viewerHtml.ts:1563-1616](src/renderers/webview/viewerHtml.ts#L1563-L1616).
Horizontal scrolling of `.sr-scroll-x` (spreadsheets, wide HTML/DOCX tables) is
a **two-finger** pan, because one-finger horizontal drags belong to the pager
(§5.2). Nobody will discover it. A sheet wider than the screen looks cut off,
and a one-finger drag changes file instead.

**Fix.**

1. **(S)** A one-time hint the first time a scrollable table is visible, plus
   an edge fade or scroll bar on `.sr-scroll-x` so it reads as scrollable.
2. **(S)** For spreadsheets, a "Fit columns" toggle (scale the table to the
   width, pinch to zoom).
3. **(M, needs its own review against §5.2)** One-finger scrolling for tables,
   with the pager taking over at the table's edge.

#### D8 — Reader navigation gaps · Medium

| Gap | Where | Fix | Effort |
|---|---|---|---|
| Switching group opens its first file | [ReaderScreen.tsx:326](src/screens/ReaderScreen.tsx#L326) `setIndex(0)` | Open the group's most recently read file (`useLastRead` knows it) | S |
| Tap only toggles the bars | ReaderScreen | Optional tap zones: left/right third pages a screen, middle toggles bars | S |
| No volume-key paging | — | A small native key hook in a local module; off by default | M |
| No rotation lock | — | Reader menu toggle (`expo-screen-orientation`; verify v57) | S |
| No go-to-page | — | Tap the page indicator to type a page or label (labels may be roman — §5.5) | S |

#### D9 — Image zoom feels off · Low

[ImageRenderer.tsx](src/renderers/ImageRenderer.tsx):

- Pinch zooms around the image's centre, not between the fingers.
- Double-tap zooms the centre, not where you tapped.
- A remembered zoom is restored, but its pan position isn't, so the image
  reopens zoomed into the middle.

**Fix (S–M).** Use the pinch's `focalX`/`focalY` and the tap's `x`/`y` to
translate as scale changes. Persist `tx`/`ty` beside the scale.

#### D10 — Delete is greyed out on the last group, with no reason given · Low

[LibraryScreen.tsx:811](src/screens/LibraryScreen.tsx#L811):
`disabled: groups.length <= 1`. The item is greyed out and nothing explains
why. Either explain it ("You need at least one group") or allow it and create a
fresh empty group.

#### D11 — Accessibility · Medium

- **Cards aren't announced.** The card's `Pressable`
  ([FileCard.tsx](src/components/FileCard.tsx)) has no `accessibilityLabel` or
  `accessibilityRole`, so TalkBack reads fragments. Label it "PDF, Thesis.pdf,
  42 percent read".
- **Large system fonts aren't handled.** No `maxFontSizeMultiplier` is set
  anywhere. Cards are a fixed size with 12 px names, so at the largest system
  font sizes they clip. Check at 200% and cap where the layout can't grow.
- **Reordering is gesture-only.** It needs a long-press drag. Add "Move left" /
  "Move right" to the file menu; that helps everyone, not only TalkBack users.
- **Roles are missing** on `AddTile` and `Dropdown`.

### E. Structure

#### E1 — File type comes from the display name in one place · Medium

[FileCard.tsx:137-138](src/components/FileCard.tsx#L137-L138) derives the badge
and the "soon" pill from `file.name`. Everything else (prepare, renderers,
thumbs) uses `file.format` and the stored name. They agree today only because
names are never edited. Rename-file (D1) would split them: rename `book.epub`
to `Book`, and its card loses the badge and shows "soon".

**Fix (S).** Derive from `file.format` everywhere. The display name is
metadata only, the same rule CLAUDE.md §3.4 states for names on disk. Do this
before D1.

#### E2 — Visible order and stored order are joined by index · Medium

Order lives in the library store; visibility lives in `pendingRemoval`. Every
place an index crosses from one to the other is a potential bug, and A5 is one.

**Fix (M).** Use one selector for a group's visible order, and do every
mutation by id, never by index. Audit the other index-based paths, such as
`moveFileToGroup` callers and the pager's `index`, while there.

#### E3 — Every look duplicates Classic's components · Medium

The optional looks (TASKS3) were added beside Classic rather than as skins over
shared components:

- the header and search exist twice in
  [LibraryScreen.tsx](src/screens/LibraryScreen.tsx) (e.g. both
  `SEARCH_THRESHOLD` branches, [lines 890](src/screens/LibraryScreen.tsx#L890)
  and [934](src/screens/LibraryScreen.tsx#L934));
- the title editor exists twice in
  [GroupRow.tsx](src/components/GroupRow.tsx#L140-L180);
- the bars and sheets exist twice in
  [ReaderScreen.tsx](src/screens/ReaderScreen.tsx).

So every feature is built twice, and every fix risks landing in one copy only,
the bug class in CLAUDE.md §6 ("fix applied to one copy of duplicated code").

**Fix (M).** Make Classic one skin among several: shared components with
style and slot props. Do it before D1/D2 add more chrome, or those features get
built twice.

#### E4 — The viewer is a 2,100-line template literal · Low

[viewerHtml.ts](src/renderers/webview/viewerHtml.ts) (2,127 lines) is checked
only by [viewerHtml.test.ts](src/__tests__/viewerHtml.test.ts), which parses the
emitted script. It gets no lint and no editor support, and a backtick in a
comment breaks the build.

**Fix (M).** Move the viewer script and CSS into real `.js`/`.css` files and
inline them into the string at build time, through a Metro transform or a
generate step run by `npm run check`. Keep the parse test.

#### E5 — Large files whose comments are mostly history · Low

LibraryScreen (1,212 lines), WebViewRenderer (1,250) and viewerHtml (2,127)
are hard to scan. In most of them comments outnumber code, and many are
incident history ("this used to…", "previously…"). Keep the *why* next to the
code and move the *what happened* into [DETAIL.md](DETAIL.md). Split
LibraryScreen's import, backup and restore handlers into a hook.

#### E6 — Drift · Low

- [CLAUDE.md](CLAUDE.md) said 528 tests ([lines 379](CLAUDE.md#L379) and
  [434](CLAUDE.md#L434)) when there were 629. Now kept current: 727 after
  the A1–A16 and D1–D11 fixes.
- [formats.ts:79](src/storage/formats.ts#L79): the docstring "Lowercased
  extension without the dot…" sits above `MAX_PREPARE_BYTES`. It belongs to
  `extensionOf` ([line 150](src/storage/formats.ts#L150)).
- `TEXT_RE` ([prepare.ts:195](src/renderers/webview/prepare.ts#L195)) previews
  `.json`, `.xml`, `.js`, `.ts` and `.css` inside ZIPs, but none of those can
  be imported on their own. Adding them as text formats (§4) removes the
  inconsistency. Keep `escapeHtml` on that path (CLAUDE.md §5.4).

### What was done (zoomed images pan; Kindle and Palm e-books)

`npm run check`: typecheck clean, **817 tests pass**. Not yet run on a device.

- **A zoomed image can be dragged (D9 follow-up, reported on a device).**
  The pan waits for the double-tap to fail, and on Android a Tap has no
  distance limit unless one is set, so a drag never failed it and a quick drag
  did nothing. The double-tap now fails past 12pt of movement
  ([ImageRenderer.tsx](src/renderers/ImageRenderer.tsx)).
- **MOBI, PRC, AZW, AZW3 and PalmDOC `.pdb` (X13)**, DRM-free, in
  [mobi.ts](src/renderers/webview/mobi.ts):
  - PalmDOC LZ77 and trailing record entries handled.
  - MOBI 6: `filepos` links become anchors; `recindex` images resolve.
  - KF8 (AZW3, and the KF8 half of joint files): stylesheets come from FDST
    flows and go through the book-CSS normaliser. `kindle:embed` images
    resolve.
  - Headings give a chapter list; the declared cover goes on the card.
  - DRM and HUFF/CDIC compression are refused with a reason. KFX is not
    supported.
  - **Approximate:** KF8 fragments are placed where the skeleton's closing tags
    start, not at their FRAG-index offsets. Text order is kept; some wrapping
    styles can be lost. `kindle:pos` links are dropped.
  - Fixtures are generated to the published layouts. Check a real store book
    on a device.

### What was done (E5)

The longest comment blocks that told the story of a fix ("this used to…",
"the previous version…") were rewritten as the present-tense reason, with a
link to the audit entry that keeps the history. Cut in prepare.ts, formats.ts,
backup.ts, epub.ts, WebViewRenderer.tsx and LibraryScreen.tsx. The warnings
that stop a fix being undone stay: why staging is not renamed into place, why
SheetJS is lazy-imported, why size limits are checked before any read. Code is
unchanged; 808 tests pass. Shorter history blocks elsewhere were left alone.

### What was done (Office unlock, continue reading, PDF highlights, formats)

`npm run check`: typecheck clean, **808 tests pass**. Not yet run on a device.
A **native rebuild** is needed: the `pdf-text` module and the
react-native-pdf patch changed, and new MIME types were added to the intent
filters.

- **Protected Word, Excel and PowerPoint files unlock.**
  - The reader asks for the password in place of the page, as for a PDF.
  - [officeCrypto.ts](src/renderers/webview/officeCrypto.ts) implements
    MS-OFFCRYPTO agile encryption (Office 2010 and later), using
    `@noble/hashes` and `@noble/ciphers`. Pure JS, because Hermes has no
    WebCrypto.
  - The password is kept in memory for the session only. The unlocked
    document is marked `sensitive` and never written to the disk cache.
  - Office 2007's standard encryption and old `.xls` protection still get a
    sentence saying what to do.
  - Tested on real encrypted files made with msoffcrypto-tool.
- **Continue reading.**
  - Each file has a `lastOpened` time (F5): a database column with a
    migration, accepted in backups and part of the diff hash.
  - It is written in one batch when the reader closes. Writing it while the
    reader is open would replace the current entry and reload the document.
  - A shelf at the top of the board shows up to 12 files in progress, most
    recent first. It is hidden while searching.
  - It is drawn with the active look's own card, title and row styles, so it
    needed no new slot.
- **PDF search matches are highlighted.**
  - The `pdf-text` module now returns each page's size with its match
    rectangles.
  - [pdfHighlights.ts](src/renderers/pdfHighlights.ts) turns them into
    fractions of the page.
  - The react-native-pdf patch gains a `highlights` prop, drawn by an
    `onDrawAll` layer. The current match is a stronger colour.
  - Changing the highlights redraws the page; it does not reload the
    document.
- **Formats (X3–X11).** Each is a pure converter returning escaped HTML plus
  its images as tokens, lazy-imported by prepare.ts. The output goes through
  both sanitisers.
  - **FB2/FBZ** ([fb2.ts](src/renderers/webview/fb2.ts)):
    - The XML prolog's encoding is honoured; Windows-1251 is decoded through
      iconv-lite.
    - Sections give a chapter list. Footnotes link both ways. `<binary>`
      pictures become images, and the declared cover becomes the card.
    - A `.fb2.zip` holding one book opens as the book, not as a listing.
  - **CBT** ([tar.ts](src/renderers/webview/tar.ts)):
    - Told apart from a zip by content.
    - Fed to the unchanged comic path through an archive-handle adapter.
    - Page one becomes the cover.
  - **ODT** ([odf.ts](src/renderers/webview/odf.ts)):
    - Formatting is read from styles, following parent styles.
    - Headings, numbered and bulleted lists, tables, links, footnotes and
      images are kept, and the headings give a chapter list.
    - A protected ODT says so.
  - **PPTX and ODP** ([pptx.ts](src/renderers/webview/pptx.ts), odf.ts):
    - One reading page per slide, counted exactly.
    - Shapes are read in reading order, with bullets by level, pictures,
      tables and speaker notes.
    - Deliberately not a picture of the slide, so the text follows the
      reader's font and size.
    - A protected PPTX unlocks like Word.
  - **RTF** ([rtf.ts](src/renderers/webview/rtf.ts)):
    - Code pages come from `\ansicpg` and per-font `\fcharset`, for old
      Cyrillic and CJK files.
    - Handles `\uN` with its fallback, both `\'hh` escapes and raw 8-bit
      bytes, and bold, italic, underline, strike and super/subscript.
    - Font tables, pictures and field instructions are skipped.
  - **SVG**:
    - Drawn by the native image view (expo-image lists SVG as supported on
      Android), which runs no script and loads nothing.
    - Not in the WebView.
  - **Jupyter notebooks** ([notebook.ts](src/renderers/webview/notebook.ts)):
    - Markdown cells go through the Markdown renderer. Code cells show their
      prompt.
    - Outputs: text, results, errors without ANSI codes, and PNG/JPEG/GIF
      figures.
    - HTML and JavaScript outputs are never rendered.
  - **MHTML and EML** ([mime.ts](src/renderers/webview/mime.ts)):
    - A full MIME parser: base64, quoted-printable, RFC 2047 headers,
      RFC 2231 filenames and any charset.
    - A web archive shows its page, with images from the archive's own parts.
      Every other `src` and `srcset` is removed.
    - An e-mail shows its headers, HTML (or text) body, `cid:` images,
      forwarded messages and an attachment list.
    - `message/rfc822` is not in the share sheet, where apps use it to pick a
      mail app.
  - **Multi-page TIFF** ([tiff.ts](src/renderers/webview/tiff.ts)):
    - Decoded with `utif2`, which handles LZW, Deflate, PackBits, CCITT
      G3/G4 and JPEG.
    - Re-encoded by a small PNG encoder ([png.ts](src/renderers/webview/png.ts)):
      greyscale for fax pages.
    - Shown like a comic, one page decoded per delivery.
    - TIFFs imported earlier as `image` open as `tiff`, decided when the
      library is read.
  - **Fixed-layout EPUB**:
    - `rendition:layout` `pre-paginated` is honoured, for the whole book or
      per page.
    - Each page keeps its declared size, from its viewport `<meta>`, the
      book's viewport or an SVG `viewBox`, and the viewer zooms it to the
      screen width.
    - The book's CSS keeps positions, sizes and colours, scoped to the page
      box. `position: fixed` becomes `absolute`.
    - Shown page by page and counted exactly. The disk cache version was
      bumped so cached copies re-parse.
  - `.doc` and `.ppt` are now known but declined with a reason. They took
    over TIFF's old role as the "known but not openable" example.
- **Limits worth knowing.**
  - Inline `style` attributes are still filtered to typography by both
    sanitisers. A fixed-layout page that positions things with inline styles,
    rather than its stylesheet, has those elements flow instead.
  - TIFF pages and Office decryption run on the JS thread. A large scan is a
    noticeable pause per page.

---

## 3. Features to add

[ROADMAP.md](ROADMAP.md) already lists password PDFs, a continue-reading
shelf, PDF night mode, bookmarks, highlights and notes, sort/filter, the
missing-file check, TTS, content search, reading stats and automatic backups.
Its order is right. The table below adds what it doesn't cover and slots it in
around those items.

| # | Feature | Why it matters day to day | Effort | Depends on |
|---|---|---|---|---|
| F1 | Keep screen on (D5) | The first thing a reader notices | S | — |
| F2 | Rename file, file info, share / open in another app (D1) | Library hygiene; getting files *out* | S each | E1 |
| F3 | Reorder groups, rename from the menu (D2) | Rows in a useful order | S | — |
| F4 | Error screen with Retry / Remove / Open in another app (D6) | No dead ends | S | — |
| F5 | Last-opened timestamp per file | Needed by continue-reading and "sort by recent" on ROADMAP | S | — |
| F6 | Comic mode: one page per screen, fit to screen, right-to-left for manga, lazy pages | Comics are a headline format; vertical-only scroll suits webtoons but not manga | M | A1 |
| F7 | Text encoding detection and override (A4) | Non-English `.txt` libraries | S–M | — |
| F8 | Storage screen: library size, cache size, clear cache, clean up "Opened files" | Users see the app's size grow and can't act (A9, C2) | S | — |
| F9 | Multi-select move/remove | Tidying | M | E2 |
| F10 | Tap zones; volume-key paging; rotation lock; go-to-page (D8) | Standard reader expectations | S–M | — |
| F11 | Typography: justify, hyphenation, paragraph spacing | Standard in every e-reader | S | — |
| F12 | Restore that merges instead of replacing | Moving between devices without losing either library | M | — |
| F13 | "Open without saving" for incoming files (C2) | Privacy; avoids clutter | M | — |
| F14 | About / version / licences / privacy policy | Play requires a privacy policy; open-source licences must be shown | S | — |
| F15 | Duplicate check at import (D3) | Avoids double copies | S | — |

---

## 4. Formats

**Supported now:**

- **Documents:** PDF, EPUB, DOCX.
- **Images:** PNG, JPG/JPEG, GIF, WebP, BMP, AVIF, HEIC/HEIF.
- **Text and web:** TXT/LOG, MD/Markdown, HTML/HTM.
- **Spreadsheets:** XLSX, XLS, CSV, TSV.
- **Archives:** CBZ, ZIP (a browsable listing).
- **Added since (X3–X11):** FB2/FBZ, CBT, ODT, PPTX/ODP, RTF, SVG, IPYNB,
  MHTML/MHT/EML, TIFF/TIF (multi-page), and fixed-layout EPUB.
- **Listed but not openable:** DOC, PPT (binary Office).

**To add, in order of value for effort.** Each new format is one function in
[prepare.ts](src/renderers/webview/prepare.ts) plus a row in
[formats.ts](src/storage/formats.ts) (CLAUDE.md §3.1). Some need only the row.

| # | Formats | Who asks | How | Effort |
|---|---|---|---|---|
| X1 | **Plain-text family:** `.json .xml .yaml/.yml .toml .ini .conf .srt .vtt .tex .rst .org .sql`, source files (`.py .js .ts .java .kt .c .cpp .h .go .rs .sh .rb .php .swift .cs`) | Students, developers, subtitle users | `formats.ts` entries routed to the text path, monospace class (A3). Add to `INCOMING_MIME_TYPES` where a MIME type exists | S |
| X2 | **More spreadsheets:** `.ods .xlsm .xlsb`, `.numbers` (verify) | Office and LibreOffice users | SheetJS already reads them; `formats.ts` entries | S |
| X3 | **FB2 / FBZ** | Very common for Russian-language e-books | XML → HTML in prepare.ts; images are base64 `<binary>` elements. On ROADMAP | S |
| X4 | **CBT** (tar) | Some comic collections | Tar is a trivial format to read in JS; reuse the comic path | S |
| X5 | **ODT** | LibreOffice documents | `content.xml` → HTML. On ROADMAP | M |
| X6 | **PPTX / ODP** | Students with lecture slides | One page per slide: text, images and notes in order. Not a faithful layout, but readable | M |
| X7 | **RTF** | Old documents, some legal or medical exports | A pure-JS RTF → HTML converter | M |
| X8 | **SVG** | Diagrams | Draw it **natively** (expo-image, no script execution), not in the WebView. Verify on a device | S–M |
| X9 | **Jupyter `.ipynb`** | Students, data people | JSON → Markdown/code cells, reusing the Markdown renderer (A2) | S–M |
| X10 | **MHTML / EML** | Saved web pages; saved emails | Parse MIME parts → HTML + images, through both sanitisers | M |
| X11 | **TIFF** (multi-page) | Scanned documents, fax apps | A pure-JS decoder (e.g. UTIF) → page images through the comic path | M |
| X12 | **CB7 / CBR** | Comic collections | 7z/RAR need native decoders; check the unRAR licence for CBR | L |
| X13 | **MOBI / AZW3** (DRM-free) | Old Kindle libraries | PalmDOC/KF8 parsing → HTML. On ROADMAP | L |
| X14 | **DjVu** | Scanned books, academic archives | Native decoder | L |
| X15 | **Legacy `.doc`** | Old Word files | Binary format; worth it only with a maintained library | L |

**EPUB gaps:**

- **DRM detection (S).** `encryption.xml` is read only to skip obfuscated fonts
  ([epub.ts:262-266](src/renderers/webview/epub.ts#L262-L266),
  [bookFonts.ts:51](src/renderers/webview/bookFonts.ts#L51)). When it lists
  content documents (Adobe or Readium LCP DRM), the chapters are ciphertext, and
  the reader shows garbage or a parse error. Say "This book is DRM-protected and
  can't be opened in StackRead" instead.
- **Fixed-layout EPUB (M).** Books with `rendition:layout` `pre-paginated`
  (children's books, comics, cookbooks) are reflowed like ordinary books, which
  breaks their layout. Render each page at its own viewport size, scaled to
  fit, one per screen.

---

## 5. The plan

Each phase can ship on its own. The phases are ordered by what an everyday
reader notices, and each lists its findings.

### Phase 1 — What readers notice first (2–3 days)

| # | Task | Findings |
|---|---|---|
| 1.1 | Plain text inherits the reading font, size and line height; `mono` class for `.log` and code | A3 |
| 1.2 | Markdown through a lazy-imported parser in prepare.ts, sanitised twice; fixture tests | A2 |
| 1.3 | Encoding detection (BOM, strict UTF-8, viewer `TextDecoder`) + reader-menu override | A4 |
| 1.4 | Comic truncation notice now; lazy page windowing next | A1 |
| 1.5 | Keep screen on while reading | D5 |
| 1.6 | PDF `onPressLink` → shared `offerExternalLink` | A8 |

### Phase 2 — Correctness (1–2 days)

| # | Task | Findings |
|---|---|---|
| 2.1 | Reorder by id; test with a hidden id mid-row | A5, E2 |
| 2.2 | Open generation in `App.tsx`; key `ReaderTransition` by file | A6 |
| 2.3 | Overlay takes touches; queue "Open with" during restore; block back | A7 |
| 2.4 | "Open with" in the undo window undoes the removal | A11 |
| 2.5 | Seed the group-title draft on edit | A12 |
| 2.6 | Gate the image pan on zoom (after confirming B1) | B1 |

### Phase 3 — Storage hygiene (1 day)

| # | Task | Findings |
|---|---|---|
| 3.1 | Clean old export zips; name to the second; free-space check before export | A9 |
| 3.2 | Delete the restore picker's copy (or read the URI directly); widen its MIME list | A9, A10 |
| 3.3 | Backfill `size`; drop the synchronous stat | A13 |
| 3.4 | Refuse unsupported formats, oversize files and (optionally) duplicates at import | A14, D3 |
| 3.5 | Restrict `data:` to the initial load | C1 |

### Phase 4 — Everyday UX (about a week)

| # | Task | Findings |
|---|---|---|
| 4.1 | File type from `format`, not name | E1 (before 4.2) |
| 4.2 | Rename file, file info, share / open in another app, mark finished | D1 |
| 4.3 | Group menu: rename, move up/down; `reorderGroups` | D2 |
| 4.4 | `ErrorView` with friendly causes and actions | D6 |
| 4.5 | Group switch opens last-read; tap zones; go-to-page; rotation lock | D8 |
| 4.6 | Trigram search index; group titles in results; search always visible | D4 |
| 4.7 | Accessibility pass: labels, font-scale caps, menu-based reorder | D11 |
| 4.8 | Table scroll hint and "Fit columns" | D7 |

### Phase 5 — Formats, batch 1 (1–2 days)

| # | Task | Findings |
|---|---|---|
| 5.1 | Text family and code files | X1, E6 |
| 5.2 | ODS / XLSM / XLSB | X2 |
| 5.3 | FB2/FBZ, CBT | X3, X4 |
| 5.4 | EPUB DRM detection | §4 |

### Phase 6 — Structure (alongside the above)

| # | Task | Findings |
|---|---|---|
| 6.1 | Classic as a skin over shared components, before Phase 4 adds more chrome | E3 |
| 6.2 | Viewer into real files, inlined at build | E4 |
| 6.3 | Move incident history from comments into DETAIL.md; split LibraryScreen handlers | E5 |
| 6.4 | Fix the CLAUDE.md test count and the orphaned docstring | E6 |

### Device verification (after Phases 1–3)

Run on a **release** build (`npm run apk:dev`). Test persistence by
**force-quitting from recents**, never by reloading.

1. **Image swipe (B1).** In a group of two images, swipe from the first. It
   must page.
2. **Reader race (A6).** Open a PDF, press back, and tap another card at once.
   Repeat 20 times. The new file must open every time.
3. **Reorder (A5).** Remove the second card in a row, then drag the last card
   to the front within 5 s. The dragged card must be the one that moves. Undo,
   and check the order.
4. **Restore (A7, A9, A10).**
   - Start a restore and try to tap cards. Nothing must respond.
   - Pick a backup from Drive. It must be selectable.
   - Afterwards, Android Settings → Storage → StackRead cache must not hold a
     copy of the backup.
5. **Text (A3, A4).** Open a UTF-16 `.txt`, a Windows-1251 `.txt` and a Shift-JIS
   `.txt`. All must be readable, and the font-size slider must change all three.
   A `.log` must stay monospace and still resize. A wrapped README (A2) must
   show whole paragraphs and its tables.
6. **Comics (A1, A15).** Open a 35 MB CBZ with 2.5 MB pages. Every page must
   be present and numbered; pages fill in from the top. Scroll to the end,
   go back, reopen: the pages must load again (the archive re-parks from
   disk). Watch the `[perf]` heap line: it should stay flat, not jump by the
   comic's size.
7. **Keep-awake (D5).** With a 30 s system timeout, leave a book open for
   2 minutes. The screen must stay on.
8. **PDF links (A8).** Tap a URL in a paper. The confirm prompt must appear,
   then the browser.
9. **Then the AUDIT4 matrix (B2).**

---

## 6. What this audit did not cover

- **No device.** §2 B and the verification list above replace that with
  evidence.
- **No dependency scan.** `npm audit` was not run.
- **No iOS review.** The app targets Android.
- **No performance measurement.** No `[perf]` numbers were taken. A13 and the
  comic budget (A1) should be measured on a release build before and after.
- **Pro / paywall.** [store/pro.ts](src/store/pro.ts) is a scaffold:
  `PAYWALL_ENABLED = false`, and `useIsPro` returns true while it is off. A real
  entitlement check (Play Billing, with a receipt check that survives
  reinstall and restore) must exist before the flag is turned on. It was not
  reviewed beyond that.
