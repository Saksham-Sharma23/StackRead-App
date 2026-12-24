// ================================================================ SHARED ===
// Screens every look has, drawn once: the board's sheets and Appearance.
const UI = {}
// action sheet rows: [icon, title, subtitle?, danger?]
UI.actionSheet = (s, h, title, sub, rows, titleFont = 'uiS') => {
  scrim(s); const sh = sheet(s, h)
  const hd = AL('V', { gap: 4, p: [6, 20, 14, 20] }); add(sh, hd); fw(hd); add(hd, T(title, { f: titleFont, s: 20, ls: -1 })); if (sub) add(hd, T(sub, { s: 13, c: 'ink2' }))
  for (const [ic, t, d, danger] of rows) {
    const r = rowH(sh, { h: d ? 68 : 54, gap: 14 })
    const tile = AL('H', { w: 44, h: 44, r: 12, fill: 'raised', jc: 'CENTER', ai: 'CENTER' }); add(r, tile); add(tile, I(ic, 22, danger ? 'danger' : 'ink'))
    const v = AL('V', { gap: 2 }); add(r, v); v.layoutGrow = 1
    add(v, T(t, { f: 'uiM', s: 16, c: danger ? 'danger' : 'ink' })); if (d) { const dt = T(d, { s: 13, lh: 18, c: 'ink2' }); add(v, dt); fw(dt) }
    add(r, I('right', 18, 'ink3'))
  }
  return sh
}
UI.librarySheet = theme => { const s = NB.board(theme, 'Library sheet'); UI.actionSheet(s, 330, 'Library', 'Backups include every file and its groups', [['palette', 'Appearance', 'Look, colour theme and reading defaults'], ['upload', 'Back up library…'], ['restore', 'Restore from backup…']], 'frSI'); return s }
// Appearance — the one new screen, set in the type of the look you are in.
UI.appearance = (theme, st = {}) => {
  TH = theme
  const S = Object.assign({ title: 'frSI', titleSize: 24, label: 'plexM', body: 'lit', name: 'frS', ls: 8, selLook: 'Notebook', selTheme: 'Paper', paper: true, r: 3 }, st)
  const s = SCR('Appearance'); if (S.paper) NB.paper(s); add(s, SB())
  const top = rowH(s, { h: 56, p: [0, 20, 0, 4], gap: 4, n: 'Top bar' }); add(top, iconBtn('back', 'ink')); add(top, T('Appearance', { f: S.title, s: S.titleSize, ls: -1 }))
  const body = AL('V', { gap: 12, p: [4, 20, 0, 20], n: 'Body' }); add(s, body); fw(body)
  const label = t => { const l = T(t, { f: S.label, s: 11, ls: S.ls, c: 'ink3', u: true }); add(body, l); return l }
  label('Look')
  const looks = [['Notebook', 'Ruled paper, tape'], ['Terminal', 'Mono, for code notes']]
  for (let i = 0; i < looks.length; i += 2) {
    const r = AL('H', { gap: 12 }); add(body, r); fw(r)
    for (const [name, d] of looks.slice(i, i + 2)) {
      const sel = name === S.selLook
      const t = AL('V', { gap: 8, w: 154, n: 'Look / ' + name }); add(r, t)
      const keep = TH; const pv = MINI[name](); TH = keep; pv.cornerRadius = S.r; pv.strokes = F(sel ? 'accent' : 'line'); pv.strokeWeight = sel ? 2.5 : 1; pv.strokeAlign = 'INSIDE'; add(t, pv)
      if (sel) { const ck = AL('H', { w: 22, h: 22, r: 11, fill: 'accent', jc: 'CENTER', ai: 'CENTER' }); add(ck, I('check', 14, 'onAccent', 2.4)); at(pv, ck, 124, 8) }
      const lb = AL('V', { gap: 1 }); add(t, lb); add(lb, T(name, { f: S.name, s: 14, c: sel ? 'accent' : 'ink' }), T(d, { f: S.body, s: 12, c: 'ink3' }))
    }
  }
  gap(body, 6); label('Colour theme')
  const names = Object.keys(THEMES)
  for (let i = 0; i < 8; i += 4) {
    const r = AL('H', { gap: 10 }); add(body, r); fw(r)
    for (const t of names.slice(i, i + 4)) {
      const sel = t === S.selTheme
      const c = AL('V', { gap: 6, w: 72.5, ai: 'CENTER', n: 'Theme / ' + t }); add(r, c)
      const sw = FR(72.5, 52, { fill: t + '/bg', r: 12, stroke: sel ? 'accent' : 'line', sw: sel ? 2.5 : 1, n: 'Swatch' })
      at(sw, RC(34, 24, t + '/surface', { r: 5, stroke: t + '/line' }), 10, 10); at(sw, RC(20, 3, t + '/ink', { r: 2 }), 16, 18); at(sw, EL(12, t + '/accent'), 50, 30); at(sw, RC(8, 8, t + '/g2', { r: 2 }), 12, 38)
      add(c, sw, T(t, { f: S.body, s: 11, c: sel ? 'ink' : 'ink2' }))
    }
  }
  gap(body, 4)
  const tg = (t, d, on) => { const r = AL('H', { gap: 12, ai: 'CENTER', p: [8, 0] }); add(body, r); fw(r); const v = AL('V', { gap: 2 }); add(r, v); v.layoutGrow = 1; add(v, T(t, { f: S.name, s: 15 }), T(d, { f: S.body, s: 12, c: 'ink3' })); add(r, toggle(on)) }
  tg('Follow system light and dark', S.selTheme + ' by day, Midnight at night', true)
  tg('Snippets on cards', 'First lines of the file under its title', true)
  GB(s); return s
}
