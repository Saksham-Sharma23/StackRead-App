# AUDIT6 — Folio crash, reliability, consistency and speed

The brief: find every bug, inconsistency, logic fault and missed optimisation,
starting with the one already seen — **in the Folio look, opening a file
crashes the app; every other look is fine.**

Read after [AUDIT5.md](AUDIT5.md) and [docs/AUDITS.md](docs/AUDITS.md) (audits
1–4, open items first). Items already open there (O1–O11) are not repeated.

**Method.** Code read by hand at commit `4c60705`, with the most time spent on
what changed since AUDIT5 was last checked: the second round of Folio work
(`4c60705` — expo-blur, `Glass`, `BlurRoot`, `folioSheets`, `folioTones`), the
reader, the three renderers, the library store and its persistence. §6 lists
what was read closely, what was skimmed, and what was not read.

**What was verified and what was not.**

- `npm run check` (2026-12-14): typecheck clean, **818 tests pass** before the
  fixes; **840** after (§8).
- **No device was available** (`adb devices` listed none), so the Folio crash
  could not be reproduced or its log read. §1 gives the most likely cause, the
  evidence for it, and a one-line way to confirm it on the phone.

**Severity**: **Critical** = crash or data loss in normal use · **High** =
wrong result in normal use · **Medium** = wrong in a common case · **Low** =
edge case, cost or tidiness. **Effort**: **S** under half a day · **M** 1–3
days.

### Status

| Finding | Severity | Area | Summary | Effort | State |
|---|---|---|---|---|---|
| F1 | **Critical** | Folio | Glass blurs the live reader (WebView / PDF view) — the likely cause of the open crash | S | **Fixed** — the reader has no live blur (since 2026-12-23 its glass is a still picture of the page); confirm on device |
| F2 | **High** | Folio | The busy overlay's blur sits inside its own blur target (Importing / Backup / Restoring) | S | **Fixed** |
| F3 | Medium | Folio | Eight formats lost their cover tints; the type no longer catches it | S | **Fixed** |
| F4 | Low | Folio / perf | The blur target wraps the whole app in every look, Classic included | S | **Fixed for the reader**; the board stays wrapped |
| A1 | **High** | reader | Any theme change while reading reloads the WebView and never re-sends the document | M | **Fixed** |
| A2 | Medium | reader | Images never report a position: chrome never auto-hides, progress stays "New" | S | **Fixed** |
| A3 | Medium | reader | "Go to page" is not a `Sheet`: immersive mode and auto-hide run underneath it | S | **Fixed** |
| A4 | Low | reader | Retry / unlock do not reset `booted`, so the first push can be lost | S | **Fixed** |
| A5 | Low | data | Files whose group row is missing are dropped by the next save | S | **Fixed** |
| A6 | Low | store | `addFiles` can list one id twice in a row | S | **Fixed** |
| A7 | Low | board | Search "show more" queries SQLite inside a state updater | S | **Fixed** |
| A8 | Low | images | Zoomed images pan into the letterbox; rotation does not re-clamp | S | **Fixed** |
| A9 | Low | pager | A flick against the drag direction turns the wrong way | S | **Fixed** |
| A10 | Low | search | The group-name fallback undercounts `total` | S | **Fixed** |
| P1 | Medium | perf | Search-index triggers rewrite both FTS tables on every row update | S | **Fixed** |
| P2 | Medium | perf | The Continue reading shelf walks every file on every library change | S | **Fixed** |
| P3 | Low | perf | Folio's glass re-blurs the open document every frame | — | **Fixed** (with F1) |
| C1–C8 | Low | consistency | Stale comments and docs, an MMKV leak, the crash log misses native crashes | S | **Fixed** |

---

## 1. The Folio crash

### What only Folio does when a file is open

Everything a look draws in the reader was checked against Classic: the
`ReaderTop`/`ReaderBottom` slots, the icons (`back`, `down` and `more` all
exist), the tone table (falls back safely), the theme (`folioTheme` is complete),
the page colours, the reading-font path and the stored reader-settings keys.
None of them can throw.

What *is* different is native. Since `4c60705`:

- **`App.tsx:352–401`** wraps the board **and the reader** in `BlurRoot`, an
  expo-blur `BlurTargetView` (Dimezis BlurView 3.1.0 underneath).
- In Folio only, every sheet and menu draws `Glass`
  ([ui/Glass.tsx](src/ui/Glass.tsx)). That is a native `BlurView` whose
  `blurTarget` is that root (`Glass.tsx:81`). It is used by SheetShell, so the
  File ▾, Group ▾, Chapters, Display, page-text and Go-to-page sheets; by
  PopoverMenu, the reader's ⋯ menu; by CardPreview, the long-press preview; and
  by the board's busy overlay.

So in Folio, from the moment a sheet, the ⋯ menu or the preview is on screen,
a BlurView is re-recording the reader's subtree every frame. That subtree
contains a **live Chromium WebView** or the **pdfium view**. In Classic the same
target exists but nothing ever reads it, so nothing different happens. That is
the one code path that runs only in Folio and only around the reader.

The commonest Folio way to open a file is the long-press preview's **Open**
button. There, the preview's BlurView keeps blurring the target while its Modal
fades out, and during that fade the reader mounts its WebView or PDF view
inside the target.

### Evidence, and what is not certain

- The library's README: *"The BlurTarget may not contain a BlurView that
  targets the same BlurTarget."* Its code has **no guard** against it (read at
  tag `version-3.1.0`). That rule is broken outright by F2.
- On Android 12+, `BlurTarget.dispatchDraw` records all its children into its
  own `RenderNode`. Every BlurView then draws that node again into a second,
  blurred node. The README says SurfaceView-based content cannot be captured.
  It does not mention WebView, whose content is drawn by a GPU functor.
- The crash log records JavaScript errors only (C6). An abort inside the render
  thread leaves no record. That matches what was seen: a crash, not the reader's
  "Couldn't display this file" alert, which is what a JS error in the reader
  would show.

**What I could not do without the phone** was read the native stack. So F1 is
the most likely cause, not a proven one.

### Confirm it in five minutes

1. In [ui/Glass.tsx:32](src/ui/Glass.tsx#L32), set `FOLIO_BLUR = false`. That
   is the escape hatch the file already provides: every glass surface becomes
   tint only. Build, then open files in Folio the way that crashed. If the crash
   is gone, F1 is confirmed.
2. Or read the crash itself:
   `adb logcat -b crash -d > crash.txt` right after it happens. The lines after
   `FATAL EXCEPTION` or `Fatal signal` name the library: `libhwui`, `blurview`
   and `libwebviewchromium` would each be telling.

### F1 — Fix (S)

Do not blur the reader. Two options:

- **Preferred:** blur only the board. Add a context, for example
  `GlassBlurContext` with a default of `true`, and render the reader under a
  provider set to `false`. The reader's sheets and menus are its React children
  even though they open in Modals, so they inherit it, and `Glass` falls back to
  its tint. The tints are already opaque enough to stand alone (`Glass.tsx`
  says so). The board keeps real frosted glass, which is where the design shows
  it.
- Or wrap only `LibraryScreen` in `BlurRoot` and put `ReaderTransition` beside
  it. Then make `Glass` render tint-only whenever a file is open; otherwise it
  blurs an empty target, which shows the window's navy background, because
  `setFrameClearDrawable(decorView.background)` paints that first.

Either way, add a test beside `folio.test.ts` that pins "no `BlurView` while the
reader is mounted". This also removes P3.

### F2 — The busy overlay blurs itself (High, S)

[LibraryScreen.tsx:1115](src/screens/LibraryScreen.tsx#L1115) renders `Glass`
directly in the board while Importing…, Building backup… or Restoring… is shown
in Folio. There is no Modal, so this BlurView is **inside the very target it
blurs**, which is the case the library forbids. On Android 12+ the target's
RenderNode would then contain a node that draws the target's RenderNode: a
cycle in the display list. If that path crashes, it crashes in the middle of a
restore. The restore is additive-then-commit, so the library survives, but the
user sees the app die during the one operation they are most nervous about.

**Fix:** a plain `View` with the tint there, which is what `Glass` itself falls
back to. A frosted HUD isn't worth this risk.

### F3 — Eight formats lost their Folio tints (Medium, S)

`4c60705` moved the tint tables from `folio.tsx` into
[looks/folioTones.ts](src/looks/folioTones.ts). The tables at `100a370` had
entries for `fb2, odt, rtf, slides, notebook, mime, tiff, mobi`. The new ones
do not, and the type changed from `Record<FileFormat, Tone>` to
`Partial<Record<…>>` (`folioTones.ts:14`, `:28`). Every one of those eight now
draws as plain text. The compiler check that CLAUDE.md §3.1 relies on ("a new
`FileFormat` also needs … Folio's cover tints") no longer exists.

**Fix:** restore the 16 entries from `git show 100a370:src/looks/folio.tsx`
(lines 82–124) and change both tables back to `Record<FileFormat, Tone>`. Keep
the `?? TEXT` fallback only for values read from old data.

### F4 — The blur target is paid for by every look (Low, S)

`BlurRoot` is mounted in every look "so toggling Folio doesn't remount the app".
On Android 12+ that means every frame of the board and the reader, in Classic
too, is drawn through one extra RenderNode re-record. Expo's
`UIManagerCompatibleBlurTarget` also turns `requestLayout()` into a no-op for
everything inside it. That has been harmless so far, but it now sits above the
PDF and WebView native views. Classic users carry the cost and the risk of a
feature they never see.

**Fix:** with F1's first option, mount `BlurRoot` only while Folio is on. One
remount when the switch is flipped is an acceptable price. Otherwise, at least
verify rotation and a PDF zoom in Classic on a device; see §5.

---

## 2. Bugs

### A1 — A theme change while reading blanks or truncates the document (High, M)

**Where.** [WebViewRenderer.tsx:390](src/renderers/WebViewRenderer.tsx#L390):
`html = useMemo(() => buildViewerHtml(theme…), [theme, …])`, handed to the
WebView as `source={{ html }}` (`:1281`).

**What happens.**

1. The theme object changes while a document is open. That happens when the
   phone switches between light and dark, which Classic and Folio both follow;
   when the user picks a look or theme from the reader's own ⋯ → Appearance;
   or when Folio is switched on or off.
2. `html` is rebuilt and the WebView **reloads the page**.
3. The fresh page posts `boot` and then `ready`. But `booted` and `rendered`
   are already `true`, so neither changes and **no effect re-runs**. The payload
   is not pushed again (`:1046–1066`). The batches and images have already
   drained, so they are not sent again either.

**What the user sees.**

- A document opened cold shows **a blank page**. The loading cover is not
  shown either, because `rendered` is still true.
- A document opened warm shows **only its inlined first chapters**, scrolled
  back to where it was opened, with the font settings it was opened with.

**Fix.**

- Build the HTML once per WebView, from the theme captured at mount
  (`useRef`), and send colour changes as a message. The page colours already
  travel in `settings`, so this adds `bg`, `fg`, `accent`, `border`, `gutter`
  and `surface` to it, or adds a `theme` message.
- If a reload is ever needed for another reason, treat it the way
  `handleRenderProcessGone` already does: reset `booted` and `rendered`,
  re-seed from `sourceRef`, and bump `webKey`.
- Add a test that pins `html` as independent of `theme`.

### A2 — Images never report a position (Medium, S)

[ImageRenderer.tsx](src/renderers/ImageRenderer.tsx) never calls `report` or
`setProgress`. The reader gates three things on a reported position, so for
an image file:

- the chrome **never hides by itself**, because `documentLive` at
  `ReaderScreen.tsx:300` is never true and the auto-hide effect returns early;
- the card shows **"New"** forever, and never reaches the Continue reading
  shelf;
- "Find in document" is still offered, and does nothing on an image.

**Fix:**

- When the image loads, call `report(file.id, 1, 1)` and `setProgress(file.id, 100)`.
- Leave the search item out of the menu for `image` (and for `comic` and
  `tiff`, which have no text either), as Chapters is left out when there is no
  table of contents.

### A3 — "Go to page" is outside the `Sheet` state (Medium, S)

[ReaderScreen.tsx:359](src/screens/ReaderScreen.tsx#L359) keeps the prompt in
its own `goTo` boolean. The `Sheet` type's own doc comment (`:49–57`) explains
why overlays must be a `Sheet` value: three behaviours key off
`sheet !== 'none'`. With the prompt open, `sheet` is `'none'`, so:

- the auto-hide timer keeps running;
- `immersive` (`:159`) turns true 2.5 seconds later;
- **the system bars hide while the prompt and keyboard are up**. That is
  exactly what the comment at `:156` says must never happen to a sheet.

**Fix:** make it `Sheet = … | 'goto'` and drop the boolean.

### A4 — Retry and unlock do not reset the boot handshake (Low, S)

`retryOpen` (`WebViewRenderer.tsx:323`) and the Office-password path mount a
fresh WebView (`webKey + 1`) but leave `booted` true from the old one. If the
new payload is ready before the new page has booted, the push effect posts
into a page that is not listening. The later `boot` changes nothing, so the
loading cover stays up. Unlocking takes seconds, so this is a race that will
rarely be lost; "Try again" on a quick failure is the likelier way in.

**Fix:** `setBooted(false)` and `setRendered(false)` in `retryOpen`, as
`handleRenderProcessGone` already does.

### A5 — Files whose group row is missing are dropped on the next save (Low, S)

`toLibrary` (`store/library.ts:142`) writes files group by group, so a file
whose `groupId` has no group row is never written. The DELETE that follows
removes it from the index. Reaching that state needs a group row to fail while
its files succeed, which `applyRowByRow` allows. The worst version:

1. The groups table is empty but the files table is not.
2. `load()` invents "New group" and **saves at once** (`:270`).
3. That save deletes every file row.

The bytes survive that launch (the prune interlock) but nothing references them
any more.

**Fix:** in `normalize`, put files whose group is missing into a "Recovered
files" group rather than leaving them out, and skip the starter-group save when
files exist.

### A6 — `addFiles` can list an id twice (Low, S)

`store/library.ts:458` always appends. It counts a re-added id correctly for
`fileCount` but does not dedupe `groupOrder`, and it does not take the id out
of its previous group when `groupId` changed. That gives a duplicate React key
and a card shown twice. Undo paths are the only callers that can do it today.

**Fix:** skip ids already in the target group, and remove the id from the old
group when it moves.

### A7 — Search "show more" queries inside a state updater (Low, S)

`LibraryScreen.tsx:466` calls `searchFiles` and `setResults` from inside the
`setPages` updater. React may run updaters twice, and CLAUDE.md already forbids
side effects there. Compute `next` from the current `pages`, then query and set
both.

### A8 — Zoomed images pan into empty space; rotation does not re-clamp (Low, S)

The pan limits in `ImageRenderer` use the window size, not the image's
`contain` rectangle, so a letterboxed image can be dragged to show the bands.
The comment at `:51` says a rotation re-clamps through `clampPan`, but nothing
calls it when `width` or `height` change. Clamp to the fitted image size, and
run `clampPan` in an effect on `[width, height]`.

### A9 — A flick against the drag direction turns the wrong way (Low, S)

The pager's `onEnd` takes the direction from the distance moved only
(`HorizontalPager.tsx:189`). If the finger drags left and then flicks right, it
pages *forward*. When `fast` decides the turn, take the sign from `velocityX`
instead.

### A10 — The group-name fallback undercounts search results (Low, S)

`db.ts:519` adds only the rows it fetched (`LIMIT`) to `total`, so "N results"
is low whenever a group-name match has more files than the page. Count with a
separate `count(*)`, as the main query does.

---

## 3. Speed and smoothness

### P1 — The search index is rewritten on every row update (Medium, S)

The `files_fts_update` and `files_tri_update` triggers (`db.ts:200`, `:298`) are
`AFTER UPDATE ON files`, so they fire on **any** update. The name is deleted
and re-inserted in **both** FTS tables when reading progress is saved, when
`lastOpened` is written on reader close, when a cover lands, and when the size
backfill touches every old row once.

**Fix:** `AFTER UPDATE OF name ON files`. The triggers are created with
`IF NOT EXISTS`, so drop and recreate them once, behind a new `meta` version,
as `FTS_INDEX_VERSION` does.

### P2 — The Continue reading shelf walks the whole library on every change (Medium, S)

`useContinueReading` (`selectors.ts:272`) runs `Object.values(filesById)`, two
filters, an MMKV read per opened file, and a sort, **every time `filesById`
changes**: each cover landing, each rename, each size backfilled. That is the
O(n)-per-mutation shape the normalised store exists to remove, back on the
board's own render path. At thousands of files it is a visible stall while
covers generate.

**Fix:** recompute only when the reader closes (`markOpened`) and when
`hiddenIds` changes, for example from a `shelfVersion` counter bumped there.
Or keep the shelf ids in the store and maintain them in `markOpened` and
`removeFile`.

### P3 — Folio's glass re-blurs the open document every frame

While a sheet is open over a WebView or PDF, the BlurView re-records and
re-blurs it every frame: battery and dropped frames. F1's fix removes it.

---

## 4. Consistency

| # | Where | What | Fix |
|---|---|---|---|
| C1 | [CLAUDE.md](CLAUDE.md) §7, "Current state" | Says 817 tests; there are 818 | Update |
| C2 | CLAUDE.md §2 | The stack table has no row for `expo-blur` (added in `4c60705`) | Add the row, with "loaded optionally, see ui/Glass.tsx" |
| C3 | [folio.tsx:156](src/looks/folio.tsx#L156), [NavBarScrim.tsx:16](src/components/NavBarScrim.tsx#L16) | "There is no blur in the build" and "expo-blur is deliberately not used" are both no longer true | Reword |
| C4 | [HorizontalPager.tsx:399](src/components/HorizontalPager.tsx#L399), [WebViewRenderer.tsx:1296](src/renderers/WebViewRenderer.tsx#L1296) | "the two neighbours are rendered empty" and "only the active file is mounted": WebView neighbours have been mounted with content since R5 | Reword (the shared `pageSettle` scale is still fine: all slots scale together) |
| C5 | [ImageRenderer.tsx:51](src/renderers/ImageRenderer.tsx#L51) | Claims rotation re-clamps; it does not | Fix with A8 |
| C6 | [ui/crashLog.ts](src/ui/crashLog.ts) | Only JS errors are recorded. A native crash, like the likely F1, leaves no report, so "Send a problem report" has nothing to send | On launch, read Android's `ApplicationExitInfo` (API 30+) for the last exit's reason and description, through a few lines in an existing local module (`incoming-files` or `pdf-text`), and fold it into the crash prompt |
| C7 | [ReaderScreen.tsx:220](src/screens/ReaderScreen.tsx#L220) | `lastInGroup.<groupId>` MMKV keys are never removed when a group is deleted | Remove in `removeGroup`'s commit path |
| C8 | [db.ts](src/storage/db.ts) column migration | One warning, "could not add lastProgress column", covers both columns | Name the column that failed |

Two UX notes, not bugs:

- **Drag-to-reorder cannot scroll the row** while a card is held, so a card
  can only be dropped on a slot that is already visible. In a long group that
  means several short drags.
- **Folio's selection frame** outlines the whole card slot, cover and title
  together, with the Classic radius. Fine, but not the canvas design.

---

## 5. To check on a device

Most of these can't be settled by reading code:

1. **F1:** the crash with `FOLIO_BLUR = false`, then `adb logcat -b crash` with it on.
2. **F2:** in Folio, run a restore and an import of a folder.
3. **A1:** open an EPUB cold, switch the phone's dark mode from the quick
   settings, and come back.
4. **F4:** in Classic, rotate with a PDF open and zoomed, and with an EPUB open.
   Both live inside the blur target now.
5. The AUDIT4 device checklist in [docs/AUDITS.md](docs/AUDITS.md) has still
   not been run.

---

## 6. Coverage

**Read closely:**

- `App.tsx`
- `ReaderScreen`, `HorizontalPager`, `FileRenderer`
- `WebViewRenderer` (preparation, delivery, handshake, messages), `PdfRenderer`, `ImageRenderer`
- `looks/folio`, `folioTones`, `registry`, `skin`, `appearance`, the `layout` reader slots
- `ui/Glass`, `theme`, `crashLog`, `useAppLifecycle`
- `SheetShell`, `PopoverMenu`, `CardPreview` (the Glass sites)
- `store/library`, `pendingRemoval`, `selectors`, `readerSettings`, `appearance`
- `storage/library`, `db`, `files` (prune), `lifecycle`
- `prefetch`, `DraggableCard`
- the expo-blur Android sources, and Dimezis BlurView 3.1.0's README and blur classes

**Skimmed:**

- `LibraryScreen` (the parts that moved in `4c60705`, search, sheets and the
  busy overlays)
- `AppearanceScreen`, `folioSheets`

**Not read this time:**

- the format converters (EPUB, MOBI, FB2, ODT, RTF, MIME and the rest); all
  have fixture tests
- `viewer.js` and `sanitize`, which have their own parse tests
- backup and restore, `bulkImport`, `incoming`, `thumbs` and the cover factory,
  all audited in depth in AUDIT4 and AUDIT5
- `ScrollPageIndicator`, `usePdfSearch`, `PageDots`, `sheets.tsx`
- the two native modules

So this audit is **not** a line-by-line pass over all ~37,000 lines. A second
pass over the unread list is the way to close that gap.

## 7. Order of work

1. **F1 + F2**, confirmed with the `FOLIO_BLUR` test first. This is the crash.
2. **A1.** The other way to lose a reader's place, and it affects every look.
3. **F3, A2, A3.** Small and visible.
4. **P1, P2.** Smoothness on large libraries.
5. The Low items and C1–C8, as one tidy-up commit.

---

## 8. What was done (2026-12-14)

Every finding above was fixed. `npm run check`: typecheck clean, **840 tests
pass**. 22 of them are new, in
[audit6.test.ts](src/__tests__/audit6.test.ts), and 4 were repaired because
they pinned spelling the fixes changed. **Nothing is verified on a device
yet**: §5 is still the checklist, and a native rebuild is needed for C6.

- **F1, F4, P3.** [App.tsx](App.tsx) wraps only the board in `BlurRoot`. The
  reader is drawn beside it, under `NoGlassBlur`
  ([ui/Glass.tsx](src/ui/Glass.tsx)). That is a context which makes every
  `Glass` beneath it, Modals included, render its tint and no BlurView. So no
  blur ever records the WebView or the PDF view, and Classic no longer draws the
  reader through the target either. The board itself stays wrapped in every
  look, so that toggling Folio does not remount it. That is the part of F4 left
  as it was, and the board holds no native document views.
- **F2.** The Folio busy overlay is a plain tinted view. The board has no
  `Glass` outside a Modal, and a test pins that.
- **F3.** All 19 formats have light and dark tints again, in tables typed
  `Record<FileFormat, Tone>`, so a new format fails to compile until it has
  one.
- **A1.** The viewer's theme colours are CSS variables, defined once in
  `:root` (`--sr-bg`, `--sr-dim`, `--sr-alt`, …), and the page separators use
  `--sr-border`. The renderer builds the page from the theme it mounted with
  and sends later themes as a `theme` message. `applyTheme` in viewer.js
  accepts only colour literals. A replaced WebView starts again from the mount
  theme.
- **A2.** `ImageRenderer` reports one page and sets progress to 100 when it is
  on screen. "Find in document" is left out for image, comic and TIFF. Folio's
  page capsule shows the file's place in its group for any one-page document,
  where it would otherwise have said "1 / 1".
- **A3.** `'goto'` is a `Sheet` value.
- **A4.** `retryOpen` resets `booted`, `rendered` and `viewerCurrentRef`.
- **A5.** `adoptOrphans` ([store/derived.ts](src/store/derived.ts), pure and
  tested) gathers files whose group is missing into "Recovered files" and
  saves it. A library with no groups and some files can no longer save itself
  empty.
- **A6.** `addFiles` never lists an id twice, takes it out of a previous
  group, and does not queue a cover twice.
- **A7.** "Show more" queries outside the state updater.
- **A8.** Pan limits come from the image's displayed size, once it has loaded,
  and are re-applied after a rotation.
- **A9.** A fling turns in the direction of its velocity.
- **A10.** `countMatches` counts name matches and group-title matches once
  each.
- **P1.** The update triggers are `AFTER UPDATE OF name`. Existing databases
  have theirs replaced once, behind `meta.nameTriggers`.
- **P2.** `shelfVersion` in the library store moves on a load, on
  `markOpened`, and when files are added or removed. The shelf watches that
  number, not `filesById`.
- **C1, C2.** CLAUDE.md now shows the test count, lists `expo-blur` in the
  stack table, describes the board-only blur target, and lists the new module.
- **C3–C5.** The stale comments are corrected in `folio.tsx`, `NavBarScrim`,
  `HorizontalPager`, `WebViewRenderer` and `ImageRenderer`.
- **C6.** A new local module,
  [modules/exit-info](modules/exit-info), reads Android's exit record
  (`getHistoricalProcessExitReasons`, API 30+). It returns a crash, a native
  crash or an ANR, and nothing for a normal exit. `crashLog.ts` offers such an
  exit through the existing crash prompt:
  - **once:** `lastExitSeen` in MMKV records the exits already considered;
  - **never twice:** when a JS record describes the same crash, the JS record
    wins;
  - **not from long ago:** on its first launch it offers only an exit from the
    last day.

  The module is optional, so an older binary simply reports nothing. **This
  needs a native rebuild** to take effect.
- **C7.** The reader's group bookmark has one key builder,
  [store/lastInGroup.ts](src/store/lastInGroup.ts). A group deletion clears
  its key once it is past undo, and only if the group is really gone: a
  multi-select removal is a batch too.
- **C8.** The column migrations run one at a time, and a failure names its
  column.
