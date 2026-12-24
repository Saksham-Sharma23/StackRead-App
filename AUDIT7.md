# AUDIT7 — can StackRead replace Google Drive and ReadEra?

The brief: review the whole codebase for logic, structure, bugs and
vulnerabilities; review the user experience; propose a better settings layout;
say what to add; and judge the app as a full replacement for Google Drive and
ReadEra, with Apple-level reliability and smoothness.

Read after [AUDIT6.md](AUDIT6.md) and [docs/AUDITS.md](docs/AUDITS.md). Items
already open there (O1–O11) and features already listed in
[ROADMAP.md](ROADMAP.md) are referred to, not claimed as new.

**The short answer.** The reading engine, gestures, caching and security design
are strong. Two faults must be fixed before anyone trusts the app with their
only copy of a book: **restoring a backup damages EPUB, comic and Office files**
(D1), and **a long book loses your place when reopened** (R1). After those, the
gap to ReadEra is mostly reading tools, and the gap to Drive is safety: a lost
phone is a lost library.

### What was verified and what was not

- `npm run check` at commit `09a29ac`: typecheck clean, 862 tests pass.
- Findings marked **Run** were reproduced on this PC in Node. D1, D2 and D3 use
  the same fflate calls as the app, in a separate script; R1 and R3 run the real
  functions from `viewer.js`; S1 runs the real `sanitizeHtml`.
- Findings marked **Read** come from reading the code only.
- **Nothing was run on a phone**; none was connected. Speed, crashes and visual
  points need checking on one.
- The review itself changed no app code. §9 lists what was not read.
- **Every D, R, S and U finding, and B1–B4, A2 and A6, were fixed afterwards**
  (22 December 2026); each section says how. 1,033 tests pass, and R1, R2, R3, R5
  and R8 were also checked on the real page in desktop Chrome. **None of it has
  been run on a phone** (A5).

**Severity**: **Critical** = data loss or damage in normal use · **High** =
wrong result in normal use · **Medium** = wrong in a common case · **Low** =
edge case or tidiness. **Effort**: **S** under half a day · **M** 1–3 days ·
**L** a week or more.

### Status

| Finding | Severity | Summary | Evidence | Effort | State |
|---|---|---|---|---|---|
| D1 | **Critical** | Restore damages every file that is itself a ZIP, and reports success | Run | M | **Fixed** |
| R1 | **Critical** | Reopening a long book past its first chapters loses the place, then saves the wrong one | Run | M | **Fixed** |
| D3 | **High** | An incomplete backup can be restored; the old files are then deleted | Run + Read | S | **Fixed** |
| D2 | **High** | "Import ZIP as group" damages some nested files the same way | Run | S (with D1) | **Fixed** |
| D4 | **High** | Undo can lose a file for good | Run (model) | S | **Fixed** |
| D5 | **High** | Backups over 4 GB, or with over 65,535 entries, are written wrongly | Read | M | **Fixed** |
| S1 | **High** | A small hostile HTML file freezes the app | Run | S | **Fixed** |
| R2 | **High** | Pictures disappear from illustrated EPUBs with no notice | Read | M | **Fixed** |
| R3 | **High** | Footnote and chapter links can open the wrong chapter | Run | S | **Fixed** |
| R4 | **High** | CSV files with accented letters show garbled text | Run | S | **Fixed** |
| R5 | **High** | Comics over 40 MB are refused | Read | L | **Fixed** |
| D6 | Medium | A backup leaves out text position, zoom, appearance and reading settings | Read | S | **Fixed** |
| D7 | Medium | Restore copies everything in one step and can freeze; no progress or cancel | Read | M | **Fixed** |
| D8 | Medium | Missing files are skipped, but the backup still reports the full count | Read | S | **Fixed** |
| D9 | Medium | If the database cannot open, the app looks empty, as if new | Read | S | **Fixed** |
| D10 | Medium | "Add files" skips a different file that has the same name | Read | S | **Fixed** |
| R6 | Medium | Find moves your saved place and does not return you | Read | S | **Fixed** |
| R7 | Medium | Find misses chapters still loading, and stops at 500 matches | Read | M | **Fixed** |
| R8 | Medium | Rotating or changing the font loses the place; large text files always do | Read | M | **Fixed** |
| R9 | Medium | A failed search or image replaces a readable document with the error screen | Read | S | **Fixed** |
| R10 | Medium | PDF search shows "no matches" when the search itself failed | Read | S | **Fixed** |
| R11 | Medium | If the reader's web page crashes, it returns to where you opened, not where you were | Read | S | **Fixed** |
| S2 | Medium | `mammoth` has a known hang that a crafted DOCX can trigger | Read | S | **Fixed** |
| S3 | Low | Unsized files can fill the disk; missed crashes; unchecked settings; no app lock | Read | S | **Fixed** |
| U1–U14 | see §4 | Consistency, readability and ease of use | mixed | | **Fixed** |
| B1–B4, A1–A6 | Low | Smaller faults and structure | Read | S–M | B1–B4, A2, A6 **fixed**; A1 and A4 mostly; A3 as files are next changed; **A5 open** |

---

## 1. Files and backups

### D1. Restoring a backup damages EPUBs, comics and Office files — Critical

EPUB, CBZ, DOCX, XLSX, PPTX, ODT and ZIP files are ZIP archives themselves. The
backup stores them unchanged inside a larger ZIP. That part is right.

The restore ([backup.ts:545](src/storage/backup.ts#L545)) reads the archive as a
stream and finds each file's end by looking for ZIP markers. The markers inside
an EPUB look the same as the backup's own, so files are cut or joined at the
wrong place.

| File in the backup | Original size | After restore | Error shown |
|---|---|---|---|
| EPUB 1 | 300,478 bytes | 1,048,462 bytes | none |
| EPUB 2 | 300,478 bytes | 247,869 bytes | none |
| PDF | 500,000 bytes | 500,000 bytes, identical | none |

The restore then commits, and
[`pruneToManifest`](src/storage/backup.ts#L773) deletes the previous library's
files. Restoring on the same phone can hide the fault, because files already
present are kept. A new phone is the case that fails, and that is what a backup
is for.

**Existing backup files are fine.** Reading the same archive through its index
returned every file byte for byte. Only the restore code is wrong.

**Fix.** Read the ZIP's central directory first, using `FileHandle.offset`, then
copy each entry from its recorded position and length. Check size and CRC before
committing. Add a test whose backup contains a real EPUB; today's tests use only
files that are not ZIPs.

**Fixed.** [zipDirectory.ts](src/storage/zipDirectory.ts) reads the directory
first, then copies each file from its recorded place and checks its length and
CRC-32. One damaged file stops the restore with nothing changed. It also reads
backups over 4 GB whose positions wrapped (D5 stops new ones being written that
way). The restore's reading half moved to
[restoreArchive.ts](src/storage/restoreArchive.ts), so the tests run the code
that ships instead of a copy of it.

### D2. "Import ZIP as group" has the same fault — High

[zipUnpack.ts:73](src/storage/zipUnpack.ts#L73) uses the same stream reader. It
fails for ZIPs that store files uncompressed without sizes in the headers: a
300,493-byte file came out as 300,571 bytes. ZIPs with sizes in the headers, and
compressed ones, were correct. Use the D1 reader here too.

**Fixed**, with the same reader. One change in behaviour: a ZIP that was cut
short is now refused, where before the files that had arrived whole were kept.

### D3. An incomplete backup can replace a good library — High

A backup cut off in the middle of a file is refused. One cut off exactly between
two files gives no error. Nothing then checks that every file named in the index
arrived, so the restore commits with files missing and deletes the old ones.

**Fix.** Before committing, compare the restored files with the index. If any
are missing, name them and ask before going on. Delete nothing until then.

**Fixed.** A backup cut short anywhere is refused before anything is written. If
a whole backup lists files it does not hold, the app names them and offers "Keep
my library" or "Restore the rest". A file still on the phone under the same entry
does not count as missing.

### D4. Undo can lose a file — High

1. Remove file A. A five-second Undo appears.
2. Delete A's group within those five seconds.
3. Tap Undo for A.

Deleting the group drops A's entry
([library.ts:388](src/store/library.ts#L388)), and Undo only un-hides an entry
that no longer exists. A does not come back, and cleanup later deletes its file.

**Fix.** Undo should put back the entry it already holds, and the group if it is
gone. Better, replace the five-second window with a Trash (§6).

**Fixed** as described: Undo puts back the entry, its group if that has gone too,
and its place in the row. The Trash is still to come (§6).

### D5. Very large backups are written wrongly — High

The export has no size limit, but fflate's streaming writer does not write ZIP64.
Past 4 GB, positions wrap round; past 65,535 entries, the count does. A comic or
scan library reaches 4 GB easily.

**Fix.** Write ZIP64, or split the backup into numbered parts. Until then, stop
with a clear message rather than write a file that cannot be read back.

**Fixed.** [zipWriter.ts](src/storage/zipWriter.ts) writes ZIP64 when a backup
needs it and a plain ZIP when it does not. A 4.57 GB archive it wrote was read
back correctly by this app's reader and by Python's. A backup that fails part way
deletes its unfinished file. One backup holds up to 500,000 entries; past that it
stops with a message.

### D6–D10. Smaller data problems

- **D6. A backup is not a full copy.** It carries scroll position and progress
  only. Text position, zoom, appearance and reading settings are left out, so on
  a new phone books open at the wrong place, and on the same phone an old text
  position overrides the restored one.
- **D7. Restore can freeze the app.** `commitStagedFiles`
  ([backup.ts:702](src/storage/backup.ts#L702)) copies every file in one loop on
  the JS thread. Android may offer to close the app during a multi-gigabyte
  restore. Copy one file per step, show progress, allow Cancel, and keep the
  screen on.
- **D8.** Export skips files it cannot find but reports the whole library's
  count. Say "412 of 415 files; 3 were missing".
- **D9.** `loadLibrary` returns an empty library when the database cannot open
  ([library.ts:118](src/storage/library.ts#L118)). The user sees a new app and
  thinks everything is gone. Show "Your library could not be opened" with Retry
  and Send a report.
- **D10.** "Add files" skips by name alone, so a second, different `notes.pdf` is
  dropped. "Open with" compares name and size; do the same, and offer "Keep
  both". Plain Add also has no progress, cancel or free-space check.

**Fixed.**

- **D6.** A backup now carries each file's text position, zoom and pan, and the
  appearance and reading settings. App lock stays with the phone. A restore clears
  the old places first, so the restored ones win. Older backups still restore.
- **D7.** Files are copied one at a time off the JS thread, with progress, a Cancel
  and the screen kept on. Cancelled or failed, the library is left as it was. A
  backup has the same.
- **D8.** The app says "412 of 415 files backed up", names the missing ones, and
  asks before saving.
- **D9.** The board says the library could not be opened, with Try again and Send a
  report. Nothing acts on the empty library meanwhile.
- **D10.** Only the real duplicate is skipped. Add files has progress, a Cancel and
  a free-space check.

---

## 2. Reading

### R1. A long book loses your place when reopened — Critical

An EPUB opens by showing its first three sections, then loads the rest. The
saved place is usually in the part not loaded yet. `nodeAt`
([viewer.js:799](src/renderers/webview/viewer/viewer.js#L799)) has no upper
limit: for a place past the loaded text it returns the last loaded line. So
`scrollToAnchor` scrolls there and reports success, the real place is never kept
for later, and the wrong place is saved over it.

Measured with a book saved at character 140,200 and only its start loaded: it
reported success and reported a new position of 5,800.

**Fix.** Return "not yet" when the place is past the loaded text. Pass
`streaming` when opening from the cache too
([WebViewRenderer.tsx:297](src/renderers/WebViewRenderer.tsx#L297)). Do not save
any position until the restored one is reached. Then test on a real book: read
to 70%, force-quit, reopen.

**Fixed** as described. Choosing a page, chapter, link or search result while the
book loads still wins; scrolling by hand does not cancel the return. Two more
ways to lose the place turned up and were fixed too: swiping to the next file and
back rebuilt the page at the place where the book was first opened, and repeated
the last page or chapter jump. Until the right chapter arrives, the first
sections are still what shows.

### R2. Pictures disappear from illustrated books — High

An EPUB image over 2 MB, or any image after the book's first 24 MB, is removed
with no placeholder ([epub.ts:518](src/renderers/webview/epub.ts#L518)). Images
are counted in reading order, so later chapters lose theirs.

**Fix.** Load images as they come near the screen and release those far away. As
a first step, show the "picture not shown" box that comics already have.

**Fixed.** The page asks for the pictures around the reader, nearest first, holds
up to 48 MB of them and releases the furthest (`planPictures` in
[viewer.js](src/renderers/webview/viewer/viewer.js)). There is no limit for the
book. A single picture over 10 MB, or one that cannot be read, says so in its
place. A picture's space is kept from the start, from the size in its file, so
the text does not move as pictures come and go.

### R3. Links can open the wrong chapter — High

`findHrefTarget` ([viewer.js:690](src/renderers/webview/viewer/viewer.js#L690))
looks for a link's id across the whole book and ignores the chapter it names.
Many books reuse `fn1` in every chapter. In the test, `ch1.xhtml#fn1` opened
`endnotes.xhtml`. A link to `notes.xhtml` also opened `endnotes.xhtml`, because
paths are matched by partial text.

**Fix.** Find the chapter first by exact path, then the id inside it.

**Fixed** as described. The chapter list's links are now resolved from the file
they are written in, so books that keep it in another folder, or that have spaces
or accents in their file names, work too. If the named chapter lacks the id, it
opens at its start. Links to a note inside a table went to the top of the book;
fixed as well.

### R4. CSV files show garbled text — High

`XLSX.read` ([prepare.ts:325](src/renderers/webview/prepare.ts#L325)) is given
raw bytes with no encoding, so UTF-8 without a marker is read as Windows text:
`José Müller` becomes `JosÃ© MÃ¼ller`. Detect the encoding with the existing
`textEncoding.ts` and pass the matching `codepage`; `65001` fixed the test file.

**Fixed.** A CSV is decoded like any other text file, then given to `XLSX.read`
as text. UTF-8, UTF-16 and older Windows files all read correctly, including when
the first accent comes late in a long file.

### R5. Many files are refused by size — High for comics

The limits are 40 MB for comics and ZIPs, 100 MB for EPUB and 6 MB for text and
HTML ([formats.ts:224](src/storage/formats.ts#L224)). Scanned comic volumes are
often over 40 MB. The limit exists because the whole archive is read into
memory. The indexed ZIP reader from D1 removes that need: read the index, then
one page at a time.

**Fixed for comics (CBZ and CBT), ZIPs and EPUBs.** They are read from disk by
their index ([fileArchive.ts](src/renderers/webview/fileArchive.ts)): a 60 MB
comic opens after reading under 1 MB of it. The limit is now 4 GB. Covers are read
the same way. Text and HTML keep their 6 MB limit, because they are shown as one
page. A ZIP whose index is damaged is still read whole, up to 100 MB.

### R6–R11. Smaller reading problems

- **R6. Find moves your place.** Typing a word jumps to the first match in the
  book, not the nearest, and saves that as your position. Start from the current
  page, do not save while Find is open, and offer "Back to where you were".
- **R7.** Find covers only the chapters loaded so far and stops at 500 matches.
  Say "Searching…" until the book is complete, and show "500+".
- **R8.** Rotation and font changes re-measure but do not return to the same
  sentence. A large plain-text file is one block, so its saved text position is
  always 0. Re-anchor after both, and split text into paragraphs.
- **R9.** `handle()` reports every failure as a document error
  ([viewer.js:1540](src/renderers/webview/viewer/viewer.js#L1540)). Only a
  failure to show the document should replace it.
- **R10.** `usePdfSearch` turns any failure into "0 matches". One bad page ends
  the whole search. Skip that page, and say when the search failed.
- **R11.** After the web page restarts, it reloads from the position at opening.
  Use the latest one. The restart counter also never resets, so a long session
  can run out of retries.

**Fixed.**

- **R6.** A search starts from the page being read. Nothing is saved while Find is
  open, nor after it closes until the reader scrolls from where it left them, and
  the bar offers "Back to where you were". PDFs follow the same rule
  ([searchHold.ts](src/renderers/searchHold.ts)).
- **R7.** Every match is found and counted; only those near the current one are
  drawn. While chapters are still arriving the bar says "Searching…", or a count
  with a "+", and never "none".
- **R8.** A place is now a character, not a paragraph. Rotation and a new font,
  size, spacing or margin return to it. Plain text is laid out in blocks.
- **R9.** Only a document that cannot be shown brings up the error screen.
- **R10.** A page pdfium cannot read is passed over, and a search that fails says
  "failed".
- **R11.** A restarted page opens at the latest saved place. A death long after the
  last one no longer counts towards the limit.

---

## 3. Security

The design is sound: the web page has no network access, two sanitisers run, a
content policy sits behind them, only `content://` files are accepted, passwords
are kept for the session only, and nothing leaves the phone by itself.

### S1. A small hostile HTML file freezes the app — High

The native sanitiser's patterns take far longer as unclosed tags repeat. It runs
on the JS thread, and the limit for HTML is 6 MB.

| Repeated text | 160 KB | 320 KB | 640 KB |
|---|---|---|---|
| `<script>` | 1.5 s | 3.2 s | 14.3 s |
| `<!--` | 3.0 s | 13.4 s | not run |
| `<iframe ` | 3.8 s | 22.9 s | not run |

These are PC times; a phone is slower. EPUB chapters, e-mail and saved web pages
pass through the same code. Prefetch means a file can freeze the app while the
user reads the one next to it.

**Fix.** Replace the patterns that search for a closing tag with one forward
scan, as the attribute pass already does. Add a time-limited test.

**Fixed.** [markup.ts](src/renderers/webview/markup.ts) does that scan, for the
sanitiser and for every other place that searched a document the same way. Each
hostile file above, at 2 MB, now has to finish in under 2 seconds in the tests.
Its results match the old patterns on 20,000 random documents.

### S2. Known vulnerabilities in dependencies — Medium

`npm audit` lists 26 packages: 2 critical, 11 high, 13 moderate. Most, including
both criticals (`cross-spawn`, `shell-quote`), look like build tools that are
not in the app. Two are in it:

- **`mammoth` 1.12.2** can hang on a crafted style map. A DOCX can carry its own,
  and the app reads it by default, so a hostile file can trigger this. Update to
  1.12.3 and pass `includeEmbeddedStyleMap: false`.
- **`fast-xml-parser`** has slow paths in features the app does not use. Update
  it with the next release.

**Fixed.** `mammoth` is 1.12.3, pinned to 1.12.x, and a style map inside a document
is no longer read. Confirmed first: with 1.12.2 a map of about 60 characters hung
for over 20 seconds. `fast-xml-parser` is 5.12.1. Nine build tools were updated
too, both criticals among them.

`npm audit` still lists 15 packages (5 high, 10 moderate). They belong to Expo's
command line and project setup, to `react-native-blob-util`'s build script, and to
a CSS-in-SVG feature the app does not use. They need the next Expo patch release,
which changes native code: take it when there is a phone to test on.

### S3. Smaller points — Low

- `incoming-files` checks free space only when the sending app reports a size. A
  file without one can fill the disk. Stop the copy at the free-space limit.
- `exit-info` reads only the latest exit, so a crash followed by a normal close
  is never reported. Read the last few and take the newest unseen crash.
- Reader settings are loaded without checking each value; appearance already
  checks.
- There is no app lock. A Drive replacement holds private papers (§6).

**Fixed.** All four need a new native build except the settings check.

- A received file stops copying when 64 MB of free space would be left, and the
  part copied is deleted.
- `exit-info` looks through the last 16 exits for the newest crash.
- Reader settings and reading switches are checked one by one when loaded; a bad
  one falls back to its default without losing the others.
- **App lock**, in Library ⋯, off by default. It takes fingerprint, face, or the
  phone's PIN or pattern, at every start and after a minute away. The page is kept
  out of the recent-apps list. It hides the library from someone holding the
  unlocked phone; it does not encrypt it. On return, the page can show for an
  instant before the lock covers it.

---

## 4. User experience

### What already works well

Vertical to read and sideways for the next file is simple and distinctive.
Gestures rarely fight. PDFs reopen on a picture of the exact page. Page numbers
do not change with rotation. Card menus offer Move left and Move right, so
reordering does not depend on dragging. System "reduce motion" is respected.

### One app in every theme

The six looks share data and gestures, but not all their parts. Only Folio has a
full parts kit (`useKit`), so in the other five looks prompts, toasts, errors and
the find bar fall back to Classic's.

| # | Where looks differ | Make it |
|---|---|---|
| U1 | Three switch designs: two green Folio ones of different sizes, and Android's | One `Switch` in the accent colour |
| U2 | Folio menus put text first and the icon last; others put the icon first and "Name: On" | One row: icon, label, value or switch on the right |
| U3 | Menus outside Folio ignore the look's font, so Notebook and Terminal show the system font | Every part takes fonts from the look |
| U4 | Classic's Display panel has 5 page themes; the others have 7, with −/+ still active at the limit | One Display panel for all looks |
| U5 | Classic has no reading fonts or light/dark choice, and its Appearance screen has dead ends | Every look offers the same choices |
| U6 | Trying another Pro look and coming back overwrites your chosen colours | Remember colours for each look |
| U7 | Folio's status bar follows the app theme, but its reader bars follow the page. A Night page in light mode puts dark icons on a dark page | Take the status bar colour from the same source |

**How to keep it that way.** Give every look a kit, so a look supplies only
colours, fonts and corners, and one set of parts draws everything. Then test that
every look fills every slot. This is the change that delivers "consistent in
every theme"; fixing screens one at a time will drift again.

**Fixed.** Every look now has a kit ([makeKit.ts](src/looks/makeKit.ts); Folio
writes its own), and there is one of each shared part: switch, buttons, menus,
prompts, toasts, library search, and the Display, file and group sheets.
`looksKit.test.ts` checks that every kit is complete, that its colours reach 4.5 in
every theme, and that no shared part asks which look it is in.

- **U5.** Classic has Automatic, Light and Dark, and the reading fonts. Its pages
  are its own white and near-black again (2026-12-23); the other looks share theirs.
- **U6.** Each look keeps its own colours while others are tried.
- **U7.** Each reader bar sets the status bar to suit its own background.

### Easy to read

**U8. Faint text is too faint in all twelve palettes.** Accessibility guidance
asks for a contrast of 4.5 for small text. This colour is used for file counts,
sizes, search hints and notes.

| Palette | Faint text on background | on cards |
|---|---|---|
| Paper | 2.49 | 2.83 |
| Classic light | 2.60 | 2.78 |
| Sepia | 2.61 | 2.88 |
| Daylight | 2.73 | 2.99 |
| Folio light | 3.33 | 3.62 |
| Terminal | 3.39 | 3.23 |
| Classic dark | 3.84 | 3.52 |
| Midnight | 3.85 | 3.52 |
| OLED | 3.91 | 3.64 |
| Ember | 4.12 | 3.82 |
| Folio dark | 4.14 | 3.36 |
| Forest | 4.33 | 3.95 |

The palettes also define a proper text colour for accent buttons (5.2 or better
everywhere), but the card preview and the error screen use plain white instead.
On Terminal's accent that is 1.52, close to unreadable. Use the palette's colour,
and add a contrast test so a new theme cannot fail.

**Fixed.** Every palette's three text colours now reach 4.5 on all its surfaces, and
`contrast.test.ts` holds them there. Nothing draws plain white on the accent any
more.

**U9. Small text and small buttons.** Labels go down to 9.5–11 pt. Several
buttons are 26–34 dp where Android advises 48: Classic's tools, the find bar
arrows and the card menu. Use 12 pt and 48 dp as minimums.

**Fixed**, for the controls named here. No text in the app is under 12 pt, and a
test keeps it so. The tiny pictures of each look in Appearance are the exception.

### Easy to use

- **U10. Bars hide after 2.5 seconds, always.** I found no check for a screen
  reader. Someone using TalkBack can lose the controls mid-use. Do not auto-hide
  when one is on.
- **U11. Some actions have no way back.** "Start over" and "Mark as unread"
  erase the place at once. Give both an Undo.
- **U12. Card titles waste space.** In the October screenshots, names break
  mid-word (`02-install-jdk-and-t` / `ools.md`) and repeat the extension the
  badge already shows. The badge also covers preview text. Use the cleaned title
  everywhere, and the document's own title where it has one.
- **U13. The reader bar shows two cut-off names** (`01-prerequisites…`,
  `JavaS…`). Show the file name in full width, with the group as a small line
  above; tapping either opens its list.
- **U14. Wording.** Replace "file(s)" and "problem(s)" with real plurals, use one
  spelling of Undo, and say "Remove" rather than "will be deleted" while it can
  still be undone. Dragging a card stops at the screen edge; it should scroll the
  row.

**Fixed.**

- **U10.** With a screen reader on, the bars neither hide themselves nor hide on a
  tap.
- **U11.** "Start over" and "Mark as unread" offer Undo for five seconds, and it
  brings back the exact place and zoom.
- **U12.** Cards, search, sheets and the reader show the cleaned title, or the
  document's own when it has a real one. Only a file not opened before takes its
  document's title, so a name the user knows never changes, and a renamed file keeps
  the user's name. The real file name is in the card's menu and in File info.
- **U13. Undone, at the user's request (2026-12-23).** The reader bar was made one
  title, and is Back · File ▾ · Group ▾ · ⋯ again in every look. The two boxes stay,
  cut-off names included; the full names are in the lists they open.
- **U14.** A card held at the row's edge scrolls the row, faster nearer the edge.
  The wording was already done with the first fixes.

### Smooth and immersive

- **Measure first.** No release-build timings exist yet (O-list). Set targets on
  one mid-range phone: board ready within 1 second, a cached file within 200 ms,
  a new 5 MB book within 1 second, no frame over 32 ms while swiping.
- **Move slow work off the JS thread.** The S1 sanitiser, the D7 copy, TIFF pages
  and spreadsheets all block it.
- **Open into reading.** Hide the bars as soon as the page appears on a reopened
  book. Show them on a first open, so new users learn they exist.
- **Keep the page still.** Restore the place before showing the page (R1, R8). A
  book that jumps after opening feels unreliable more than a slow one does.

---

## 5. A better settings layout

**Today.** There is no Settings screen. The board's ⋯ menu mixes Appearance,
backup and problem reports. Reading behaviour is only in the reader's ⋯ menu, so
it cannot be found without opening a file. Storage used, backup date, version and
privacy policy are not shown anywhere I found.

**Proposed.** One screen, opened by a gear on the board, the same in every look.
Each row shows its current value, so most questions are answered without tapping.

```
 Settings
 ┌──────────────────────────────────────────────┐
 │ ⚠ Last backup: never            Back up now  │   shown only when it matters
 └──────────────────────────────────────────────┘

 APPEARANCE
   Look                                 Folio  >
   Light or dark                    Automatic  >
   Colours                              Paper  >

 READING                       applies to every file
   Page theme                           Sepia  >
   Font and size                 Literata, 18  >
   Tap edges to turn pages                 [on]
   Keep screen on                          [on]
   Lock rotation                          [off]

 LIBRARY AND STORAGE
   Storage used                        2.4 GB  >   by group, largest files, clear cache
   Trash                              3 files  >
   Check files                    All present  >

 BACKUP
   Back up now
   Automatic backup                       Off  >
   Restore from a backup                       >

 PRIVACY
   Lock app                               Off  >
   Privacy policy                              >

 HELP AND ABOUT
   How StackRead works                         >
   Send a problem report                       >
   Version                      2.5.0 (build)
```

Rows for Trash, app lock and automatic backup arrive with those features. Do not
show them early.

**Rules that keep it simple**

1. **Settings are defaults; the reader keeps the quick controls.** The reader's
   "Display" panel edits the same values, with a live page behind it.
2. **Two levels at most.** A choice opens one list or one panel.
3. **Changes apply at once.** No Save button.
4. **The board's ⋯ menu keeps only board actions:** New group, Import, Select,
   Sort, Settings. Nothing is removed; backup and reports move into Settings.
5. **Dangerous rows say what happens.** Restore must say "This replaces your
   current library of 160 files" before it starts.

---

## 6. What to add

Most reading features are already in the roadmap. The order below follows what
people would miss first after leaving each app.

| Order | Feature | Replaces | In roadmap? | Effort |
|---|---|---|---|---|
| 1 | Automatic backup to a folder the user picks, including one synced by Drive, with "last backup" shown | Drive | Yes, as Pro | M |
| 2 | Trash that keeps files for 30 days | Drive | No | M |
| 3 | Missing-file check, with a clear card state | both | Yes | S |
| 4 | Bookmarks | ReadEra | Yes | M |
| 5 | Sort and filter: recent, name, progress, type | both | Yes | S |
| 6 | PDF night mode | ReadEra | Yes, as Pro | S–M |
| 7 | Highlights and notes, with export | ReadEra | Yes, as Pro | L |
| 8 | Search inside all documents | both | Yes, as Pro | L |
| 9 | ~~App lock with fingerprint~~ (done, S3) | Drive | No | S |
| 10 | Read aloud | ReadEra | Yes, as Pro | M |
| 11 | Storage screen, and duplicate detection by content | Drive | No | M |
| 12 | Home-screen widget and shortcuts for the last book | ReadEra | No | M |
| 13 | Scan the phone for books | ReadEra | No | M |
| 14 | Dictionary and translate for selected text | ReadEra | No | S |
| 15 | Keep any file type, opened by another app when StackRead cannot | Drive | No | M |

**Make basic backup free.** It protects the user's own files. Charging for
schedules or cloud targets is reasonable; charging for safety would cost trust.

**A feature only StackRead can offer:** two files of one group side by side, or a
quick switch between a paper and its reference that keeps both places. It is the
reason the board exists, and neither ReadEra nor Drive does it well.

---

## 7. What can go wrong as a full replacement

| Situation | What happens today | What is needed |
|---|---|---|
| Phone lost, broken or reset | Everything is gone unless the user made a backup by hand; Android's own backup is off | Automatic backup and a reminder |
| App uninstalled, or its data cleared | The whole library is deleted, as Android does for any app | Say so on first run; backups live outside the app |
| User deletes the original after adding it | Safe: StackRead holds its own copy | Tell the user, or they keep both |
| User keeps the original | Every file takes twice the space | Offer to delete the original after a checked copy |
| Original is edited later | StackRead still shows the old version | "Update from original", or say it is a copy |
| Two devices | Two unrelated libraries | Do not promise sync; backup and restore first |
| Sharing with others | One-off copies only; no links | Be clear that this is a personal library |
| Any other file type (old .doc, CBR, video) | Refused | Feature 15 |
| Thousands of files in one group | One long row; the whole index loads at start (O-list) | Sort, filter, a grid view, load on demand |
| Storage full in the middle of an import | Folder and ZIP imports check first; plain Add does not | One check for every path |
| App update with a database change | An open failure looks like an empty library (D9) | A clear error, and a copy of the index before migrating |

**Positioning.** "Replaces ReadEra" is reachable with items 1–7. "Replaces Google
Drive" is not, without sync, sharing links and web access, which would need
servers and would break the promise that nothing leaves the phone. A truthful
line is **"your private library: everything you read, in one place, on your
phone"**, and backups can still go to the user's own Drive.

---

## 8. Structure, and smaller faults

**A1. One ZIP reader.** The app has three ways to read a ZIP: fflate's stream,
fflate in memory, and the worklet's own. The faults in D1, D2 and D5 and the
limit in R5 all come from this. One reader that uses the index and reads by
position would fix all four.

*Mostly done.* Backups, imports, comics, ZIPs, EPUBs and covers use the indexed
reader. The worklet's own only decompresses for it. fflate still reads ODT, slides
and zipped FB2 in memory, and ZIPs whose index is damaged.

**A2. A kit for every look** (§4). This is the same lesson as "Classic is a skin".
**Fixed.**

**A3. Very large files.** `LibraryScreen.tsx`, `ReaderScreen.tsx`,
`WebViewRenderer.tsx`, `prepare.ts` and `viewer.js` each hold many jobs. Split
them by job when next changed, not as a project of its own.

**A4. Tests check pieces, not journeys.** 862 tests passed while D1 and R1 existed.
Add a few whole journeys with real files: back up → restore → compare every byte;
open → read → kill → reopen → same sentence. Run the device ones before each
release.

*Mostly done.* Backup and restore, opening from disk, places, Find and undo run as
journeys through the shipped code. The device ones remain.

**A5. No device pass has been recorded** for the work since AUDIT4. This is now
the largest risk in the project, larger than any single finding here.

**A6. Out-of-date comments.** `palettes.ts` says Folio is on trial;
`FileRenderer` mentions a "next phase"; ROADMAP says the licence is Expo's
template, which is already fixed; TASKS3 says Classic is the default. **Fixed.**

**Smaller faults, all Low**

- **B1.** Group "Move up" and "Move down" can be wrongly enabled after a move:
  `groupActions` watches only the number of groups
  ([LibraryScreen.tsx:862](src/screens/LibraryScreen.tsx#L862)).
- **B2.** Reading positions of files dropped by a restore stay in storage.
- **B3.** Back does nothing during a bulk import, and Classic's overlay lets
  touches through to the board.
- **B4.** Classic search results leave out the group name and the count.

All four are **fixed**. Back now cancels an import, backup or restore, and search
results are grouped by group name with a count, in every look.

---

## 9. Coverage

**Read closely:** storage, stores, both screens, all three renderers, the web
viewer, EPUB, sanitiser, caches, pager, sheets, looks, native modules, the
release workflow and the privacy policy.

**Skimmed:** the format converters (RTF, ODT, PPTX, FB2, MOBI, TIFF, e-mail,
notebook, protected Office files), book styles, animation helpers, `ROADMAP.md`
and `TASKS3.md`. Reading found no fault worth listing in them. They were not
tested with damaged files.

**Not read:** the patch to `react-native-pdf`, the build scripts, most test
files, the icon and font tables, all of DETAIL, PLAN, REVIEW, TASKS and TASKS2,
and AUDIT5 in full. Of the screenshots I looked at four, from October, all in
Classic; none shows Folio.

---

## 10. Order of work

**Stage 1 — trust** (before any new feature or wider release)
1. ~~D1, D2 and D3: the indexed ZIP reader, with checks before anything is deleted.~~ Done.
2. ~~R1: keep the place. Then R8.~~ Done.
3. ~~D4, D5, S1–S3, R3, R4.~~ Done.
4. A device pass: the open checklist, plus "back up → restore on a second phone"
   and "read to 70% → force-quit → reopen".

**Stage 2 — safety and one consistent app**
5. The Settings screen (§5) and automatic backup. ~~D6–D10.~~ Done.
6. ~~A kit for every look, then U1–U7. Contrast and sizes: U8 and U9.~~ Done.
7. Trash and the missing-file check.

**Stage 3 — better than ReadEra**
8. ~~R2 and R5 on the new ZIP reader: every picture, any size of comic.~~ Done.
9. ~~Find (R6, R7).~~ Done. Bookmarks, sort and filter, PDF night mode.
10. Highlights, search inside documents, read aloud.

**Ready to call reliable when:** the two journeys in A4 pass on two phones, a
2 GB library backs up and restores with every byte checked, and the timing
targets in §4 are met on a release build.

---

## 11. On a real phone, 2026-12-23

v3.3.0 on an Android 16 phone (vivo, 1080 × 2400), Folio dark, page set to
Paper, margins 0, over a group of 14 files, one of each kind. All fixed in the
code; what a second try on the phone confirmed is under the table. Pinned by
`phoneRun.test.ts` unless another test is named.

| | What was seen | Cause | Fix |
|---|---|---|---|
| P1 | The ⋯ menu could leave an empty navy screen instead of the document | Reanimated 4.5.1 counts a view inside a `GestureDetector` once when it mounts and twice when it goes. Leaving a board of about 13 cards stopped its clean-up timer; the next view started it again, and it dropped the reader's opacity before React had been given it. Any animated part could be hit | Reanimated 4.5.5, kept from `expo install --fix` by `expo.install.exclude`. The test runs the installed collector through the journey |
| P2 | Spreadsheets and table headers could not be read | A light page took its cells and rules from the dark app theme | `pageParts`: every page colour comes from the page. Held to 4.5:1 for every page in every theme |
| P3 | A dark line cut through a line of text; a short note ended half way down | A page line painted every A4 height, whatever was there | No page lines; the page reaches the foot of the screen |
| P4 | Showing the bars pushed the text down, and the place drifted | The page was resized by the height of the status bar | The page fills the window and is only told what the bars cover (`bars` message, `applyBars`) |
| P5 | Fit columns, its hint and the bars were drawn over each other | Fixed distances from the bottom | Placed above whatever the bars cover |
| P6 | A sheet's row numbers vanished while scrolling | A sticky column under a CSS mask | The fade is a strip over the table (`.sr-edge`) |
| P7 | Long lines of code could not be reached | A sideways drag turns the file | Code wraps |
| P8 | A one-screen document stayed "New" | Its scroll range is 0, and so was its progress | Read once it is shown in full (`perceivedSpeed.test.ts`) |
| P9 | No link and no double-tap zoom worked in any PDF | The PDF view waits for the finger to lift, and the reader's tap gesture takes the lift | The view is told where the tap was: `tap` prop, `PdfView.setTap`, `PageTaps` in the patch |
| P10 | Double-tapping a picture left the bars showing | The first tap had already toggled them | `readerTap.doubled()` puts them back |
| P11 | The clock was black on black after reading a white page | The phone recolours the icons and looks again only when the app asks for a different colour | `ui/StatusIcons`. Folio's reader bar also has a shade under the icons |
| P12 | A one-page PDF's cover began with a black band | The view centres a short document; the cover was cut from the top | `firstPageBand`. A cover already cut wrongly is made again when its file is next opened |
| P13 | "Tap edges to turn p…" | The menu was 280 wide | 320, and labels may take two lines |
| P14 | "Thermod / ynamics" on a cover | One type size for every title | `coverTitleSize`, by the longest word |
| P15 | "Swipe for next" showed an empty picture | It never used the cover | It does |
| P16 | Find said "none" in a scanned PDF | It has no text to search | It says so |
| P17 | Chapters closed the app, and so would "Move to group…" (v3.2.1 to v3.3.1) | `kit.press(theme)`, plain JS, was called inside an animated style, which runs on the UI thread | The colour is worked out before. `worklets.test.ts` reads every worklet for such calls |
| P18 | Find opened by itself, with the old words, in the next file | The ← button left the reader without closing it | Leaving the reader closes it |
| P19 | Still no link worked in any PDF, inside or to the web | P9 was half of it. `pdfiumandroid` 1.0.32 throws away every link it finds: a size check is the wrong way round | 1.0.33, the first with the fix, in the patch and in `modules/pdf-text`. `pdfLinks.test.ts` keeps the two the same |
| P20 | Sideways, the phone's own buttons sat on the reader's ⋯ button and took its taps | Only the top and bottom of the screen were kept clear | `ui/sideRoom.ts` in both bars of every look; Find, the ⋯ menu, sheets, toasts and Appearance too |
| P21 | Going to another sheet and back lost the row | A tab always went to row 1 | Each sheet's place is kept until the file is closed (`leftAt` in viewer.js) |
| P22 | Fit columns broke words in the middle ("Pape/r") | Every column got the same share of the page | `columnWidths` in viewer.js: as wide as its longest word, smaller type before broken words. One layout instead of three, so half the wait on the largest sheet |
| P23 | The Fit columns button showed on sheets that already fit | It asked whether any sheet of the file was wide, or had been | It asks about the sheet on show |
| P24 | The column letters scrolled away in a long sheet | The header stuck to the box the table scrolls sideways in, which never moves up or down | A strip over it that sticks to the page (`placeLetters`) |
| P25 | Sideways, the phone's buttons covered part of Fit columns | The page was not told about the sides | `side` in the `bars` message, `--sr-side` |
| P26 | Find did not show a match in a column out of sight | It only moved the page up and down | `showColumn` |

v3.3.1 was then tried on the same phone (2026-12-24): P1, P2, P4, P5, P8, P11, P13,
P14, P15, P16 and double-tap zoom (P9) are confirmed fixed. It found P17 to P25, whose
fixes are not confirmed on a phone. P22 to P26 were checked on the real page in desktop
Chrome (P26 was found there), and first ship in v3.3.3.

Also tried there and working: row numbers in a 300-row sheet (P6), a 40-page comic,
turning the phone in a comic, a PDF and a sheet (each returns to its place), and
double-tapping a picture. A comic has no double-tap zoom.
