@AGENTS.md

# StackRead — Android

React Native port of a desktop (Electron) file reader. Full project history in
[DETAIL.md](DETAIL.md) · usage and build in [README.md](README.md) · platform
setup in [docs/setup/android-setup.md](docs/setup/android-setup.md) · audits 1–4
merged in [docs/AUDITS.md](docs/AUDITS.md) (open items first; originals in
`docs/history/`), then [AUDIT5.md](AUDIT5.md), [AUDIT6.md](AUDIT6.md) and the current one, [AUDIT7.md](AUDIT7.md) · the work
queue in [TASKS.md](TASKS.md), [TASKS2.md](TASKS2.md) and [TASKS3.md](TASKS3.md) (optional
looks and themes, Pro).

This file is the **operational reference**: what the app is, how it is built,
the rules that cost real debugging time, and where each thing lives. It does not
repeat DETAIL.md's incident-by-incident record — it links to it.

---

## 1. What it is

A reader organised as a **2-D board** instead of a file list.

```
                    ← horizontal: one group (a row of related files) →
   ┌──────────────────────────────────────────────────────────────────┐
 ↑ │  Thesis refs   [ paper.pdf ][ ref1.pdf ][ ref2.epub ][ + ]       │
 │ ├──────────────────────────────────────────────────────────────────┤
 v │  Comics        [ vol1.cbz  ][ vol2.cbz ][ + ]                    │
 e ├──────────────────────────────────────────────────────────────────┤
 r │  Manuals       [ specs.docx ][ data.xlsx ][ + ]                  │
 t └──────────────────────────────────────────────────────────────────┘
```

Opening a file gives **vertical scroll to read** and **horizontal swipe to move
between files in the same group**. Reading a paper alongside its references
means putting them in one row and swiping, rather than juggling windows.

A **group is a logical tag, never a folder** (`FileEntry.groupId`). Moving a
file between groups is a one-field change and never touches disk. **Do not
introduce a directory-per-group anywhere** — a move must never be an operation
that can fail halfway.

---

## 2. Stack

Expo SDK 57.0.18 · RN 0.86.3 (New Architecture, cannot be disabled) · React
19.2.3 · TypeScript 6 (`strict`, `noUnusedLocals`, `noUnusedParameters`).

| Dependency | Role | Notes |
|---|---|---|
| `react-native-reanimated` 4.5.5 | animation | + `react-native-worklets` 0.10.1. Newer than the SDK's 4.5.1 on purpose, and excluded from `expo install`: 4.5.1 could leave the reader invisible (AUDIT7 P1) |
| `react-native-gesture-handler` ~2.32 | gestures | pager, cards, sheets |
| `zustand` 5 | state | selectors must return stable refs — §5.1 |
| `react-native-mmkv` 4 (Nitro) | hot state | synchronous, JSI-backed |
| `expo-sqlite` | library index | WAL + FTS5 |
| `expo-file-system` 57 | files | `File`/`Directory`/`Paths` classes |
| `react-native-pdf` | PDF | pdfium; largest dependency (~9 MB) |
| `react-native-webview` 13.16 | all HTML-ish formats | deliberately inert — §5.4 |
| `fflate` | zip | in memory only (ODT, slides, fallbacks). Archives on disk go through `zipDirectory.ts` (read) and `zipWriter.ts` (write): never its streaming `Unzip` (AUDIT7 D1) or `Zip`, which has no ZIP64 (D5) |
| `fast-xml-parser` | EPUB OPF/NCX | kept out of startup; pinned by `startupBundle.test.ts` (AUDIT4 E2) |
| `mammoth` ~1.12.3 | DOCX → HTML | lazy-imported; `includeEmbeddedStyleMap: false` is a security setting (AUDIT7 S2) |
| `xlsx` (SheetJS) | spreadsheets | lazy-imported; CDN tarball, not npm |
| `thumbhash` | blurred placeholders | 18 KB |
| `iconv-lite` | legacy text encodings for Markdown/HTML, FB2, RTF, e-mail | lazy-imported; plain text is decoded by the viewer instead (AUDIT5 A4) |
| `@noble/hashes`, `@noble/ciphers` | unlocking protected Word/Excel/PowerPoint | pure JS (Hermes has no WebCrypto); reached only through a lazy import of `officeCrypto.ts` |
| `utif2` | multi-page TIFF | lazy-imported; pages decoded one at a time and re-encoded as PNG (`png.ts`) |
| `expo-keep-awake`, `expo-screen-orientation` | screen on, rotation lock in the reader | lazy-imported, so an older binary loses the feature, not the reader |
| `expo-local-authentication` | app lock | reached only through `ui/deviceAuth.ts`, which checks the build has it |
| `expo-blur` | Folio's frosted glass, live over the board only | loaded optionally through `ui/Glass.tsx`; the reader's glass is a still picture instead (AUDIT6 F1) |
| `modules/pdf-text` | local Expo module | pdfium text + search |

**Expo Go cannot run this app** — five native modules are absent from it.
Testing means a dev client on a physical device.

---

## 3. How it works

### 3.1 Two renderer families, not eleven renderers

```
 FileRenderer  ──┬── PdfRenderer      (native pdfium)
                 ├── ImageRenderer    (native)
                 └── WebViewRenderer  (everything else)
                          │
                          └── prepare.ts ── switch on format ──> { html, pages }
```

Adding a format is **one function in
[prepare.ts](src/renderers/webview/prepare.ts)**, added to the switch in
`prepareFile()`, plus an entry in [formats.ts](src/storage/formats.ts). No
native module, no renderer component, no change to the pager. Six of the
original eleven formats were added this way, and the seven of AUDIT5 X3–X11
(FB2, ODT, slides, RTF, notebooks, MIME, TIFF) too: each a pure converter
module, lazy-imported, whose HTML goes through `sanitizeHtml`. A new
`FileFormat` also needs a line in `validateLibrary.ts` (restores reject
unknown formats), `WEBVIEW_FORMATS`, the `FileRenderer` switch, and Folio's
cover tints.

### 3.2 The open path, end to end

```
tap a card
   │
   ├─ prepareCache (memory, S3-FIFO)            hit → straight to render
   ├─ diskCache    (Paths.cache, 120 MB)        hit → deserialize
   │
   └─ miss: prepareFile()
        ├─ EPUB, comic, ZIP     read by index from disk, never whole (fileArchive.ts)
        ├─ other formats        read whole (JS thread — expo-file-system is native)
        ├─ cross to worklet     (SerializableArrayBuffer; copies — §6.3)
        ├─ unzip / parse        (worklet runtime, off the JS thread)
        ├─ sanitize             (native pass, then again in the viewer)
        └─ assemble HTML
                │
                └─ WebViewRenderer
                     ├─ JSON island   first payload, in the initial HTML
                     ├─ injectJavaScript(__srAppend(b64))   later batches
                     └─ wantImages ⇄ image   pictures near the reader
```

**Pictures load around the reader** (AUDIT7 R2, R5), for EPUBs and comics. The
page decides (`planPictures` in viewer.js: nearest first, `HOLD_BYTES` held, the
furthest released) and the host fetches one at a time (`pictureFetcher.ts`) through
`Prepared.fetchImages(tokens)`. So nothing limits a whole book or comic, only a
single picture. Each picture's markup carries its size (`pictures.ts`), so the
layout, and a saved place, do not move as pictures come and go. Anything left out
says so in its place (`.sr-missing`), never silently.

**Two worklet lanes** ([offload.ts](src/renderers/webview/offload.ts)): `user`
and `prefetch`. A single runtime processes in order, so opening a file while a
30 MB comic prefetched queued the user's own document behind it. Two runtimes is
the smallest number that removes that head-of-line blocking.

### 3.3 Caching, three tiers

| Tier | Where | Bound | Evicts |
|---|---|---|---|
| `prepareCache` | memory | 24 MB / 6 unpinned entries | S3-FIFO + ghost queue (30) |
| `diskCache` | `Paths.cache` | 120 MB total, 12 MB/entry | oldest first; OS may clear |
| `prefetch` | drives the above | `RADIUS = 1` | — |

The **pinned window** is the current file and its immediate neighbours; pinned
entries are not budgeted. `RADIUS = 1`, the pager's mount window and the pinned
window all agree on ±1 — deliberately, so three subsystems share one number.

### 3.4 Storage layout

```
/data/data/com.stackread.app/
├── files/library/
│   ├── <nanoid>.pdf            the copied file — original name is metadata only
│   ├── <nanoid>.thumb.jpg      generated cover, flat beside its file
│   └── library.json            legacy index; read once on migration, never written
├── files/mmkv/stackread        scroll, progress, zoom, anchors
├── databases/stackread.db      the live index (WAL + FTS5)
└── cache/stackread-prepared/   diskCache; disposable
```

Files are **copied in**, not referenced — the library cannot break when the
original moves. The directory is **flat**: group membership is a column, not a
path. Filenames on disk are generated ids, so a hostile or duplicate original
name can never collide or escape the directory.

### 3.5 The index

SQLite with WAL. `groups` and `files` tables, `files_by_group` index, and an
**external-content FTS5 table** over `files.name` kept in sync by triggers —
not by remembering to update it at each write site, which is the bug class this
project has already been bitten by twice.

Writes are **debounced, diffed and journalled**:
[libraryDiff.ts](src/storage/libraryDiff.ts) hashes each row and emits only what
changed, so a rename does not rewrite the library.

---

## 4. Walkthrough

**Install.** Universal APK ~120–160 MB (all four ABIs, no split config); an AAB
gives users a ~45–60 MB download. pdfium and Hermes+RN dominate; the JS bundle
is a small fraction.

**Add files.** System picker (wildcard MIME — vendor pickers filter unevenly —
then filtered by extension). Each file is copied to `files/library/<id>.<ext>`
and a row is inserted. Covers are rasterised lazily by
[PdfCoverFactory](src/components/PdfCoverFactory.tsx), one at a time, capped at
40/session, prioritising groups on screen.

**Open with / Share.** Other apps can hand StackRead a file (intent filters in
[app.config.js](app.config.js), read by `modules/incoming-files`). It is copied
on a native background thread into an "Opened files" group — remembered by id,
so it can be renamed — and opened; a file already present (same name and size)
is opened instead of duplicated. Only `content://` URIs are accepted, and the
copy can only land inside the app's files directory. See
[storage/incoming.ts](src/storage/incoming.ts).

**Import a folder or ZIP as a group.** "+ New group" offers both. Subfolders
are flattened into one group in natural order (`vol2` before `vol10`); the
group is named after the folder or ZIP, with " (2)" on a clash. Everything is
copied first and the group added last, so a cancel or failure leaves the
library untouched. ZIPs are read by their directory, through
[zipDirectory.ts](src/storage/zipDirectory.ts) and
[zipUnpack.ts](src/storage/zipUnpack.ts) — free of device APIs so the tests run
them on real archives — bounded by free space, 1,000 files per import, and names
reduced to their last segment (`..` entries are dropped). A plain "Add files"
still adds a `.zip` as one file. See
[storage/bulkImport.ts](src/storage/bulkImport.ts).

**Read.** Scroll to read, swipe for the next file in the row. Position is
written to MMKV on settle and to the index only on export.

**Export.** One `.zip`: `library.json` plus `files/`, of any size
([zipWriter.ts](src/storage/zipWriter.ts), ZIP64 when needed). Restore is
**additive-then-commit** — everything is written before `replaceLibrary`, so a
kill at any point leaves the previous library intact. The backup is read by its
directory ([restoreArchive.ts](src/storage/restoreArchive.ts)): every file's
length and checksum is verified, and files the index lists but the backup lacks
are named and asked about before anything is written (AUDIT7 D1, D3).

**App lock** (AUDIT7 S3), off by default, in Library ⋯. `components/AppLock.tsx`
wraps `Root`: at start nothing under it mounts until it is unlocked; after
`AWAY_MS` away it covers the app with a `Modal`, so an open document keeps its
place. Anything that opens a file by itself must wait for `useAppLock().locked`,
as `useIncomingFiles` does. It never shuts anyone out: the phone's PIN always
works, and a phone with no screen lock opens freely.

**Delete outside the app.** Not reachable without root — the data directory is
app-private and `READ/WRITE_EXTERNAL_STORAGE` are explicitly removed. If it
happens anyway, the card still renders from the index and only fails at open
time; nothing reconciles the index against disk. Known gap, AUDIT3.

---

## 5. Rules that cost real debugging time

### 5.1 Zustand selectors must return stable references

A selector that allocates on every call — `?? []`, `.filter()`, `.map()` — makes
Zustand see a new value each render and re-render forever. React reports it as
**"Maximum update depth exceeded"**, preceded by *"The result of getSnapshot
should be cached"*.

Hit **twice** on this project despite being written down. Both escapes are in
[src/store/selectors.ts](src/store/selectors.ts):

```ts
const groups = useLibrary(useShallow((s) => s.groups))   // compares contents

const raw = usePageNav((s) => s.toc[id])                  // or: raw slice
const toc = useMemo(() => raw ?? EMPTY_TOC, [raw])        // + shared constant
```

Never let the empty case allocate. Use a module-level `EMPTY_*` constant.

### 5.2 Gestures: decide participation in `.enabled()`, not `onUpdate`

By `onUpdate` the gesture has already won the touch. Bailing out there leaves it
holding a drag it refuses to act on, and the content underneath never receives
it — which is what made a zoomed PDF immovable.

In [HorizontalPager.tsx](src/components/HorizontalPager.tsx):
`.activeOffsetX([-24, 24])` · `.failOffsetY([-8, 8])` · `.maxPointers(1)` ·
`.enabled(!isZoomed && !seeking)`. The 24-vs-8 asymmetry is deliberate:
scrolling is used more than paging, so ambiguity must resolve toward scrolling.

Compose with `Gesture.Simultaneous`, never exclusively — an exclusive pager
starves the PDF view's own scroll and pinch.

Never wrap scrollable content in a `Pressable`; it is a touch sink. Use
`Gesture.Tap()` composed simultaneously.

**The reader's tap takes the finger's lift from whatever is under it.** A WebView
or a PDF view never sees a tap end, so nothing of its own that waits for one
works: links, sheet tabs, double-tap zoom. The document on screen is told about
the tap instead and answers whether it used it (`store/readerTap`: a WebView
through the `tap` message, a PDF through the `tap` prop).

**An animated style may only call worklets.** It runs on the UI thread, where calling
plain JS (`kit.press(theme)`) closes the app as soon as the view is drawn (AUDIT7 P17).
It typechecks. Work the value out before the hook; `worklets.test.ts` looks for such calls.

### 5.3 Group isolation is arithmetic, not a rule

`next = Math.max(0, Math.min(count - 1, next))` in the pager; card drags are
X-only and clamped to `[0, count-1]` of their own group (`dragEdge.ts`). There must be no code
path that pages or drags out of a group. Cross-group moves exist **only** behind
the 3-dot menu — a product requirement, to prevent accidental reorganization.

### 5.3a Where a card sits comes from one place

Every card in a row is laid out at the row's start and put in its place only by
`translateX`, from `strip.slots` (`GroupRow`), a shared value of id to slot. A
drag writes that value as it goes, so the neighbours step aside under the finger
and the drop is one spring into a gap that is already open. The store hears
about it once, at the end. Never add a layout animation or a second offset to a
card: two things placing it is what made the old drop jump.

Pick-up and drag are one gesture (`Pan().activateAfterLongPress`). As a
long-press beside a pan, a brisk move could start the pan before the card had
lifted. Pinned by `cardDrag.test.ts`.

### 5.4 The WebView is deliberately inert

`originWhitelist: ['about:blank']`, navigation refused, `allowFileAccess={false}`,
`allowFileAccessFromFileURLs={false}`, `allowUniversalAccessFromFileURLs={false}`,
`domStorageEnabled={false}`, `setSupportMultipleWindows={false}`. Content
arrives only via the JSON island and `injectJavaScript`; images are `blob:` URLs
built inside the viewer.

**Do not relax any of these without saying so explicitly** — the one planned
exception (scoped `allowingReadAccessToURL` for EPUB extraction) is deferred
precisely so it gets its own review.

**Two sanitiser passes, and both are load-bearing.**
[sanitize.ts](src/renderers/webview/sanitize.ts) (native side: element regexes
plus a start-tag tokenizer for attributes) runs before the content crosses the
bridge; `sanitize()` in
[viewerHtml.ts](src/renderers/webview/viewerHtml.ts) (DOM, inside the viewer) is
structurally stronger but runs next to the JS context. It runs on the first
paint **and on every streamed batch**. Their scope lists agree
deliberately — two sanitisers that disagree about their own scope are worse than
one, because the gap is invisible in both. Attributes are tokenised, not
regex-matched, because HTML separates attributes with `/` as well as whitespace
(`<svg/onload=…>`) — AUDIT4 D1.

**Behind both, a Content-Security-Policy** in the viewer's `<head>`:
`default-src 'none'` and a per-document script nonce. Content can fetch nothing
and inline handlers cannot run, whatever the sanitisers miss. Do not add a
source to it without the same explicit review the WebView props get.

**`escapeHtml` on the archive-listing path is not cosmetic.** `TEXT_RE` matches
`.html`, `.js`, `.ts`, `.css` and inlines those entries. Swapping it for
`sanitizeHtml` "for consistency" — which is imported into the same file — turns a
ZIP listing into an injection vector. Pinned by
[archiveText.test.ts](src/__tests__/archiveText.test.ts).

### 5.5 Page counts come from content, never from layout

Deriving pages from rendered height makes the total a function of screen width,
font size and orientation — a 145-page EPUB reported 295 and changed on
rotation.

Two tiers, in [pagination.ts](src/renderers/webview/pagination.ts):

1. The publisher's page list wins — EPUB 3 `<nav epub:type="page-list">`, EPUB 2
   NCX `<pageList>`. Labels can be roman numerals, so `PagePosition` carries a
   `label`, not just a number.
2. Otherwise `ceil(chars / 1000)` (W3C EPUB 3.3 Locators), `/1800` for DOCX.

### 5.5a The bars lie over the page; the page is never resized for them

Resizing it moved the text under the reader's eyes and drifted the saved place
(AUDIT7 P4). The page leaves room at its two ends and is told what the bars cover
now (`bars` message → `--sr-cover`, `--sr-foot`), which moves only what has to
stay in sight. And **every colour on a page comes from the page** (`pageParts`),
never from the app's theme, which may be dark while the page is light (P2).

**What the viewer adds to a page must not be text.** Find and every saved place count
the page's characters, so one added letter moves them all. A sheet's pinned column
letters are drawn from an attribute for this (`placeLetters`, AUDIT7 P24). A table's own
header cannot be pinned: the box it scrolls sideways in is what it would stick to.

### 5.6 State is split by update frequency

`store/scroll` is **not a React store** — it is a module-level API over MMKV,
because it is written on every scroll settle. Putting hot state in Zustand
re-renders the pager on every tick.

`store/pageNav` is keyed **per fileId** because the pager keeps several
renderers mounted; a renderer must `forget()` on unmount.

The library store is **normalized** (`filesById` + `groupOrder`), with
`fileCount` and `pdfsNeedingCovers` maintained incrementally — recomputing them
walked every file on every keystroke of a rename.

**A position on its way to being restored is not a position** (AUDIT7 R1). A long
book paints its first sections and the rest arrives after, so until then the page
is not where the reader was. The viewer marks those reports `held` and the host
does not save them. Anything new that saves a position from the viewer must
respect it; `readingPlace.test.ts` runs the whole journey. **Find holds the place
too** (R6): nothing is saved while it is open, nor after it closes until the reader
moves (`find` in viewer.js, `searchHold.ts` for PDFs). And anything that moves every
line, a new width or type size, goes through `beforeRelayout()` (R8).

**A document's own title** (AUDIT7 U12) is `FileEntry.title`; show files through
`titleOf(file)`, never `file.name`. It is set once, for a file never opened or
renamed, and written when the reader closes: replacing the entry of the open file
reloads its page.

### 5.6a Searching a document must take one pass

A pattern like `/<script[\s\S]*?<\/script>/` looks to the end of the file from
every unclosed `<script>`, so a small hostile file froze the app (AUDIT7 S1). Use
[markup.ts](src/renderers/webview/markup.ts) for anything that spans a tag and its
end; `markup.test.ts` holds it to a time limit.

### 5.7 Persistence must be verified against a process kill

`moveSync` on Android throws `NoSuchFileException` **on the destination** when it
does not exist, even with `overwrite: true` and even after `create()`. The
temp-then-rename pattern is unusable here.

The original failure was silent: writes were caught and logged, the library
looked fine in memory, and `pruneOrphans()` deleted the files on next launch.
If you touch persistence, **test by force-quitting from recents** — not by
reloading. Full account in [DETAIL.md §6.3](DETAIL.md).

`pruneOrphans` **never runs on an empty library.** "The index says no files" and
"the index failed to load" are indistinguishable, and pruning on the second
deletes everything. The walk is chunked at 8 ms and re-checks that interlock
*every slice*, because it yields and the library can empty mid-walk.

### 5.8 The splash hands off to a window, not to React

Three colours have to agree or launch flashes. `expo-splash-screen` paints
`windowSplashScreenBackground`; when it hides, the activity shows `AppTheme`'s
`android:windowBackground`; only then does React paint.

`Theme.AppCompat.DayNight` defaults that middle layer to **white**, so a
dark-themed app flashes white between the splash and the first frame — and
holding the splash longer makes it *more* visible. The fix is
`android.backgroundColor` in [app.json](app.json), which becomes
`@color/activityBackground`. All three are `#0e1a3b`, sampled from the logo's
own tile because the artwork is not transparent.

`App.tsx` holds the splash until `useLibrary.loaded`, with a 4s failsafe: that
store's `load()` has no rejection path, so gating on the flag alone would turn a
recoverable read error into a launch screen that never leaves.

---

## 6. Problems faced, and what each one changed

Condensed. Each links to the full account.

| Problem | Cause | Fix |
|---|---|---|
| **23-minute build failure** ([§6.1](DETAIL.md)) | 4 ABIs + parallel Kotlin daemons exhausted RAM; clang OOM-killed | [tune-gradle.mjs](scripts/tune-gradle.mjs), dev vs release modes |
| **Reported a failed build as successful** ([§6.2](DETAIL.md)) | piped Gradle through `tail`; shell reports the *last* command's status | **Never pipe a build.** Redirect to a file, `echo $?` |
| **Files vanished after force-quit** ([§6.3](DETAIL.md)) | silent write failure; `pruneOrphans` then deleted the unreferenced files | throw from `applyDiff`, `.bak` copy, empty-library interlock |
| **PDF completely unresponsive** ([§6.4](DETAIL.md)) | `Pressable` wrapping scrollable content — a touch sink | `Gesture.Tap()` composed simultaneously |
| **Zoomed PDF could not be panned** ([§6.5](DETAIL.md)) | pager bailed in `onUpdate`, after already winning the touch | decide in `.enabled()` — §5.2 |
| **`prebuild` discarded Gradle tuning** ([§6.7](DETAIL.md)) | `android/` is generated; hand edits are destroyed | re-apply from scripts, every time |
| **Infinite render loop, twice** ([§6.10](DETAIL.md)) | allocating Zustand selector | `useShallow` + `EMPTY_*` constants — §5.1 |
| **Fix applied to one copy of duplicated code** ([§6.12](DETAIL.md)) | two sanitisers with drifting scope | scope lists made to agree, and said so in both |
| **A regex that typechecks and takes the viewer down** ([§6.13](DETAIL.md)) | the viewer is a template literal; `tsc` validates the *string* | [viewerHtml.test.ts](src/__tests__/viewerHtml.test.ts) parses the emitted script |
| **145-page EPUB reported 295** ([§5.2](DETAIL.md)) | pages derived from rendered height | content-based pagination — §5.5 |
| **Restore could destroy the library** (AUDIT2 §1.1) | delete-then-write, whole archive in memory | streaming, additive-then-commit |
| **Neighbour wrote another file's position** (R5) | warm-cached neighbour reports like any renderer | `activeRef` guard on the three persistence calls |
| **Prune scheduled before the store loaded** (R6) | interlock read an empty `filesById` | schedule after `set()`; pinned by test |

---

## 7. Where things live

```
App.tsx              splash gate, lazy ReaderScreen, root providers
src/
  components/        board cards, pager, sheets, scroll indicator
  screens/           LibraryScreen (board) · ReaderScreen (full-screen)
  renderers/         PdfRenderer · ImageRenderer · WebViewRenderer
    webview/         prepare · epub · pagination · sanitize · viewerHtml
                     offload (worklets) · prepareCache · diskCache · prefetch
  storage/           db (SQLite+FTS5) · files · paths · thumbs · backup
                     library · libraryDiff · lifecycle · formats
  store/             Zustand stores; scroll is MMKV, not React
  ui/                theme · motion · perf · openTransition
  __tests__/         Node's own runner — 1,072 tests. `support/` runs shipped modules
                     on a stand-in device with real files (openFromDisk.test.ts)
modules/pdf-text/    Expo module bridging pdfium text + search
modules/incoming-files/  Expo module: files from "Open with" and "Share"
modules/exit-info/   Expo module: why the last process ended (native crash reports)
modules/app-privacy/ Expo module: keeps the screen out of recent apps while the app lock is on
modules/screen-picture/  Expo module: a small in-memory picture of the window, for the reader's glass
scripts/             tune-gradle · setup-signing · release-check · dev tools
plugins/             Expo config plugins (withDialogAccent: Android dialog accent)
.github/workflows/   android-release.yml — CI release build
```

**[lifecycle.ts](src/storage/lifecycle.ts) is the one place that knows when a
`file.id` stops being valid.** Every id-keyed cache is cleared through it. If
you add a cache keyed by file id, wire it there — a missing call is invisible
until the id is reused.

---

## 8. Working practice

- **`npm run check` before any reload** — regenerates the viewer script, then
  typecheck plus tests. The viewer's JavaScript is a real file,
  `src/renderers/webview/viewer/viewer.js`, inlined through the generated
  `viewerScript.generated.ts` (`npm run viewer`, AUDIT5 E4); a test fails if
  the generated file is stale. The page and its CSS in `viewerHtml.ts` are
  still a template literal, so tsc sees only a string there: backticks and
  single backslashes inside it break things that typecheck.
- JS changes arrive over **Fast Refresh**. A native rebuild is needed only for a
  new native module, an `app.json` plugin/package change, or an SDK upgrade.
- **Never pipe a build through `tail`** — the shell reports the last command's
  status, which once masked a FAILED Gradle build as exit 0. Redirect to a file
  and `echo $?`.
- Comments explain **why**, especially where a fix looks arbitrary. A bare
  tuning constant with no rationale will be "cleaned up" by the next reader.
  Prefer deriving a constant from another (`MAX_GHOSTS = 5 * MAX_TAIL_ENTRIES`)
  over a hand-picked number.
- **Repair tests, don't delete them.** Several pinned *spelling* rather than
  behaviour and broke on a rename; each was rewritten to assert the property it
  was actually guarding, with a note saying why the looser match is right.
- Only `arm64-v8a` is built for development. That is wrong for a release APK —
  [the CI workflow](.github/workflows/android-release.yml) builds all four.

### Measuring

`__DEV__`-gated instrumentation in [src/ui/perf.ts](src/ui/perf.ts) emits four
lines:

```
[perf] startup   bundle-eval Xms · store-hydrate Yms → first-paint Zms
[perf] prepare   epub 4.2MB [user] → read Xms · cross Yms · unzip Zms · assemble Wms = Tms
[perf] viewer    boot Xms → ready Yms · N batches · M images
[perf] longtask  measure() Xms over N anchors
```

**Read them from a release build** (`npm run apk:dev`), never `npm run android`
— debug numbers are 3–8× off and will lie about the size of a win.

### Current state

R0–R6 of [TASKS2.md](TASKS2.md) are complete. [docs/history/AUDIT4.md](docs/history/AUDIT4.md) — crash
paths, data integrity, security, release — has every A–E finding fixed and
recorded in its status table; **none of it is yet verified on a device**, and
its device checklist is the next step. 1,072 tests pass.

TASKS2 **R7 (ship readiness)**: crash and error reporting is local and
opt-in. A fatal crash offers to email a report on the next launch — a native
one too, read from Android's exit record by `modules/exit-info` (Android 11+,
AUDIT6 C6); handled
failures (library save and open, a file that will not open, search-index
problems, failed imports) are kept, path-scrubbed, in `ui/crashLog.ts`
(`noteError`), and travel with that email or from Settings > Send a problem
report. Nothing is sent by itself. A vendor (Sentry) is still undecided: it
needs a DSN and would send data off the device. The root error boundary
exists (AUDIT4 A10), and `versionCode` is automated (R7-3): it is the commit
count, from `scripts/versioning.cjs` — never edit it by hand, and never
rewrite `main`'s history without raising the floor in `app.json`.

**`react-native-pdf` is patched** (`patches/`, applied by `postinstall`): an
idempotent `drawPdf()`, an exact-position restore (`initialPositionOffset`
prop, `onPositionChanged` event) that the instant mid-document reopen depends
on, `PageTaps` with the `tap` prop (links and double-tap zoom, §5.2), and
**`SharpPages`**, which replaces the viewer's page loader and cache so a
page stays sharp through a zoom: each page whole at its fitted size, plus tiles
at fixed steps of zoom (×1.5), asked for during the pinch and kept for the way
back. It sits in `com.github.barteksc.pdfviewer` because the parts it replaces
are package-private there. It costs about 50 MB more memory while a PDF is open
on a 1080p phone. Upgrading the library means re-making the patch (keep only
`android/src`, `android/build.gradle`, `fabric` and `index.*`: `patch-package` also
picks up build output, and on Windows the filter must be
`--include "^(android.src.|android.build\.gradle$|fabric|index\.)"`, as it sees
backslashes); the native parts need a native rebuild. Pinned by `pdfZoom.test.ts`. The
`build.gradle` part raises pdfium to 1.0.33: 1.0.32 drops every link in a PDF (AUDIT7 P19),
and `modules/pdf-text` must name the same version (`pdfLinks.test.ts`).

**Folio is the default look.** Apple-style, in light and dark: Appearance →
Look → Folio, with its own Automatic / Light / Dark (`StoredAppearance.folioMode`,
kept apart from the palette looks' themes). `DEFAULT_APPEARANCE.look` is
`'folio'`; Folio and Classic are free (`FREE_LOOKS`), and a Pro look without
Pro draws Folio, not Classic (`resolveAppearance`). It began as a switch over
the stored look; a saved `folio: true` from that build loads as the look
(`sanitizeAppearance`) and the switch is gone from Library ⋯. Classic stays a
choice. The other two looks are Notebook and Terminal, and the themes are
Daylight, Paper, Midnight, OLED and Terminal: Modern, Shelf, Sepia, Forest and
Ember were removed at the user's request, and a saved one loads as Folio or as
the nearest theme (`RETIRED_THEMES`). Pinned by `folio.test.ts` and `appearance.test.ts`. Its palettes
(`FOLIO_PALETTES`) are deliberately not in `THEME_NAMES`. It adds optional
skin slots: `Fab` (the board's Add button → the Add sheet), `readerTopHeight`,
and
its own `kit` (looks/folioKit.ts; ink on page for the primary button, glass
surfaces). Folio's reader bars follow the page's darkness for documents (`useChromeTheme`).
`plugins/withDialogAccent.js` sets `colorAccent`, so Android's own dialogs and
cursors take Folio's accent instead of AppCompat's teal (needs a native build).
Folio's frosted glass is [ui/Glass.tsx](src/ui/Glass.tsx), and it sees what is
behind it in two ways. **Over the board, live**: `expo-blur` on Android blurs a
`BlurTargetView`, so App.tsx wraps **the board only** in `BlurRoot`. **Over the
reader, a still**: `ReaderGlass` takes a small picture of the page as a sheet or
the ⋯ menu opens (`modules/screen-picture`, in memory, never on disk) and Glass
blurs that. The reader never gets a live blur: one re-recording the WebView or
PDF view was the likely cause of Folio's crash on opening a file (AUDIT6 F1).
Never put a `Glass` in the board's own
tree outside a Modal — it would be inside the target it blurs (AUDIT6 F2).
Keep expo-blur's `intensity` tiny and set the blur with `blurReductionFactor`:
it lays its own white over the blur as intensity rises, which is what made the
glass look like fog. **Text straight on a sheet is `theme.fg` or
`kit.onSheet(theme)`**, and coloured text goes on a `kit.panel`; `looksKit.test.ts`
checks both over a black and a white backdrop.
The module is loaded via
`requireOptionalNativeModule('ExpoBlur')` so a dev client built before it was
added still launches (plain views, tint only). A static `expo-blur` import is
pinned against by `folio.test.ts`. `SheetShell`, `CardPreview` and
`PopoverMenu` draw glass when the kit's surface has a `glass` colour; Folio's design is the "All screens"
page of the design canvas.

Two rules AUDIT4 added that are easy to undo by accident:

1. **Nothing heavy in the startup graph.** `startupBundle.test.ts` walks the
   static imports from `index.ts`; the EPUB parser, the reader and the WebView
   host must not be reachable. Take shared state from import-free modules
   (`prefetchState.ts` is the example).
2. **pdfium is leased.** `storage/pdfiumLease.ts` — one document at a time,
   never torn down mid-load. Any new code that mounts `react-native-pdf` takes
   the lease.

And one from AUDIT5 E3:

3. **Classic is a skin.** Screens render chrome through
   `slots = skin ?? CLASSIC_BOARD` (board, `looks/classicBoard.tsx`) or
   `CLASSIC_READER` (reader, `looks/classicReader.tsx`), never
   `skin ? <A/> : <B/>`. A new piece of chrome is a new slot with a Classic
   implementation, or it gets built twice and fixed once. Keep the reader half
   out of anything the board imports (startup bundle).

And one from AUDIT7 A2:

4. **A shared part has one design.** Whatever every look has (sheets, prompts,
   menus, search, toasts, the error screen) is one component that takes its type,
   colours and corners from `useKit()`, which is never null: `makeKit.ts` builds
   a kit from a look's fonts and corner, and Folio writes its own. Never ask
   `useLook()` in `components/`, and never write `kit ?`; if a look must differ,
   add a field to `LookKit`. The reader's top bar is not one of these: it is Back ·
   File ▾ · Group ▾ · ⋯, two boxes, in every look. Never merge them into a title
   (tried in U13, and the user had it undone). Buttons are `KitButton`, `StepButton` (48 dp) and
   `Toggle`. No text under 12, but for three captions in the reader bars. `looksKit.test.ts` holds all of this, with the
   contrast of every kit in every theme.
