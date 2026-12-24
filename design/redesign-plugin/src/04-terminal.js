// ============================================================== TERMINAL ===
// JetBrains Mono everywhere. Raw file names are a feature here, not a bug.
const TM = {}
TM.top = (s, cmd = 'ls') => {
  const h = AL('V', { gap: 4, p: [10, 8, 8, 16], n: 'Header' }); add(s, h); fw(h)
  const r = AL('H', { ai: 'CENTER' }); add(h, r); fw(r)
  const p = T('~/stackread $ ' + cmd, { f: 'jbB', s: 16 }); p.setRangeFills(0, 11, F('accent')); p.setRangeFills(11, 13, F('ink3')); add(r, p); add(r, RC(9, 18, 'accent', { n: 'cursor' })); grow(r); add(r, iconBtn('more', 'ink2'))
  return h
}
TM.search = (s, text) => { const w = rowH(s, { p: [6, 16, 6, 16] }); const f = AL('H', { h: 40, r: 2, stroke: 'line', p: [0, 12], gap: 8, ai: 'CENTER', n: 'Field' }); add(w, f); fw(f); add(f, T('>', { f: 'jbB', s: 14, c: 'accent' }), T(text, { f: 'jb', s: 13, c: 'ink3' })) }
TM.bar = (p, n = 10) => { const k = Math.round(p * n); return '█'.repeat(k) + '·'.repeat(n - k) }
TM.card = (f, g) => {
  const c = AL('V', { w: 152, h: 172, r: 2, fill: 'surface', stroke: 'line', p: [10, 10, 10, 10], gap: 6, clip: true, n: 'Card / ' + f.file })
  const t = T(f.file, { f: 'jbM', s: 11, lh: 15, max: 2 }); add(c, t); fw(t)
  const d = RC(10, 1, 'line'); add(c, d); d.layoutSizingHorizontal = 'FILL'
  const sn = T('// ' + f.snip, { f: 'jb', s: 10, lh: 15, c: 'ink3', max: 5 }); add(c, sn); fw(sn)
  grow(c)
  add(c, T(f.p >= 1 ? '[' + TM.bar(1, 8) + '] done' : `[${TM.bar(f.p, 8)}] ${String(Math.round(f.p * 100)).padStart(2, ' ')}%`, { f: 'jb', s: 10, c: f.p > 0 ? g.c : 'ink3' }))
  const ft = AL('H'); add(c, ft); fw(ft); add(ft, T(f.fmt.toLowerCase(), { f: 'jbM', s: 10, c: g.c })); grow(ft); add(ft, T(f.size.replace(' ', ''), { f: 'jb', s: 10, c: 'ink3' }))
  return c
}
TM.board = (theme, name = 'Library board') => {
  TH = theme; const s = SCR(name); add(s, SB()); TM.top(s, 'ls')
  add(rowH(s, { p: [0, 16, 4, 16] }), T(`# ${TOTAL} files · ${GROUPS.length} groups · by name`, { f: 'jb', s: 11, c: 'ink3' }))
  TM.search(s, 'grep -i …')
  for (const g of GROUPS) {
    const h = rowH(s, { p: [16, 8, 8, 16], gap: 8 }); add(h, RC(4, 16, g.c)); const n = T(`[${g.name}]`, { f: 'jbB', s: 14 }); add(h, n); add(h, T(`${g.count}`, { f: 'jb', s: 12, c: 'ink3' })); grow(h); add(h, iconBtn('more', 'ink3', 18))
    const r = AL('H', { gap: 8, p: [0, 16] }); add(s, r); for (const f of g.files) add(r, TM.card(f, g))
    const a = AL('V', { w: 80, h: 172, r: 2, stroke: 'line', dash: [2, 3], ai: 'CENTER', jc: 'CENTER' }); add(a, T('[+] add', { f: 'jb', s: 12, c: 'ink2' })); add(r, a)
  }
  GB(s); return s
}
TM.empty = theme => {
  TH = theme; const s = SCR('Empty board'); add(s, SB()); TM.top(s, 'ls')
  const b = AL('V', { gap: 6, p: [8, 16, 0, 16] }); add(s, b); fw(b)
  const L = (t, c = 'ink2', f = 'jb') => { const x = T(t, { f, s: 13, lh: 20, c, w: 328 }); add(b, x); return x }
  L('total 0', 'ink3'); gap(b, 10)
  L('# A board, not a folder.', 'accent', 'jbB')
  L('# Put related files in one group — a paper and its references, say.', 'ink2')
  L('# Swipe sideways to move between them while you read.', 'ink2')
  L('# A group is just a label: moving a file never touches it.', 'ink3'); gap(b, 18)
  const box = AL('V', { gap: 0, stroke: 'line', r: 2 }); add(b, box); fw(box)
  for (const [k, t, d] of [['a', 'add files', 'pick files to copy in'], ['f', 'import folder', 'a folder becomes a group'], ['z', 'import zip', 'unpacked into a new group']]) {
    const r = AL('H', { h: 52, p: [0, 14], gap: 12, ai: 'CENTER' }); add(box, r); fw(r)
    const key = AL('H', { w: 26, h: 26, r: 2, fill: k === 'a' ? 'accent' : 'raised', jc: 'CENTER', ai: 'CENTER' }); add(key, T(k, { f: 'jbB', s: 13, c: k === 'a' ? 'onAccent' : 'ink' })); add(r, key)
    const v = AL('V', { gap: 2 }); add(r, v); v.layoutGrow = 1; add(v, T(t, { f: 'jbM', s: 14 }), T(d, { f: 'jb', s: 10, c: 'ink3' }))
  }
  gap(b, 18); const pr = T('~/stackread $ ', { f: 'jbB', s: 14, c: 'accent' }); add(b, pr)
  GB(s); return s
}
TM.reader = (theme, rt) => {
  TH = theme; const s = SCR('Reader'); add(s, SB())
  const top = rowH(s, { h: 44, p: [0, 4, 0, 4], gap: 4, fill: 'surface' }); add(top, iconBtn('back', 'accent', 20))
  const pth = T('javaspringbootnotes/02-install-jdk-and-tools.md', { f: 'jb', s: 12, c: 'ink2', max: 1 }); add(top, pth); pth.layoutGrow = 1
  add(top, textBtn('Aa', 'jbB', 'ink', 14))
  const body = AL('V', { gap: 12, p: [20, 18, 120, 18] }); add(s, body); fw(body)
  const L = (t, f = 'jb', c = 'ink', size = 14, lh = 23) => { const x = T(t, { f, s: size, lh, c, w: 324 }); add(body, x); return x }
  const h1 = L('# Install JDK and Tools', 'jbB', 'ink', 19, 26); h1.setRangeFills(0, 1, F('accent'))
  L('Step-by-step install instructions for Windows, macOS and Linux. After this file you’ll have a working Java 21 + Maven + Docker + IDE setup.', 'jb', 'ink2')
  const h2 = L('## What you’ll learn', 'jbB', 'ink', 15, 24); h2.setRangeFills(0, 2, F('accent'))
  L('- How to install Java 21 (Eclipse Temurin) and set JAVA_HOME.\n- How to install IntelliJ IDEA.\n- How to verify everything works.', 'jb', 'ink')
  const code = AL('V', { p: [10, 12], fill: 'raised' }); add(body, code); fw(code); code.strokes = F('accent'); code.strokeWeight = 0; code.strokeLeftWeight = 2; code.strokeTopWeight = 0; code.strokeRightWeight = 0; code.strokeBottomWeight = 0
  add(code, T('$ java -version\nopenjdk 21.0.4 2024-07-16 LTS', { f: 'jb', s: 12, lh: 19, c: 'g1' }))
  const st = AL('H', { w: 360, h: 26, fill: 'accent', p: [0, 10], gap: 12, ai: 'CENTER', n: 'Status line' })
  add(st, T('READ', { f: 'jbB', s: 11, c: 'onAccent' }), T('02/106', { f: 'jbM', s: 11, c: 'onAccent' })); grow(st); add(st, T('p3/9  [███······] 33%', { f: 'jbM', s: 11, c: 'onAccent' }))
  at(s, st, 0, 726)
  const nx = AL('H', { w: 360, h: 48, fill: 'bg', p: [6, 10, 0, 10] }); add(nx, T('← 01-prerequisites', { f: 'jb', s: 11, c: 'ink3' })); grow(nx); add(nx, T('03-your-first… →', { f: 'jb', s: 11, c: 'ink3' }))
  at(s, nx, 0, 752)
  GB(s); return s
}

// ================================================================= MINIS ===
// 154×112 previews of each look in its home theme, for the Appearance picker.
const MINI = {}
MINI.Notebook = () => {
  TH = 'Paper'; const f = FR(154, 112, { fill: 'bg', n: 'Preview / Notebook' })
  for (let y = 22; y < 112; y += 10) at(f, RC(154, 1, 'rule'), 0, y)
  at(f, RC(1, 112, 'margin'), 16, 0)
  at(f, T('StackRead', { f: 'frSI', s: 11, c: 'ink' }), 22, 4)
  at(f, RC(46, 8, 'g1', { o: 0.9, rot: -3 }), 22, 30)
  for (let i = 0; i < 3; i++) { at(f, RC(38, 54, 'surface', { stroke: 'line', rot: i % 2 ? 3 : -2 }), 26 + i * 44, 50); at(f, RC(38, 54, 'surface', { stroke: 'line', fx: [SH(1, 0, 0.08)] }), 22 + i * 44, 46); at(f, RC(38, 1, 'margin'), 22 + i * 44, 58); at(f, RC(16, 6, i === 1 ? 'g2' : 'g1', { o: 0.85, rot: 4 }), 33 + i * 44, 42) }
  return f
}
MINI.Terminal = () => {
  TH = 'Terminal'; const f = FR(154, 112, { fill: 'bg', n: 'Preview / Terminal' })
  const p = T('~/stackread $', { f: 'jbB', s: 9, c: 'accent' }); at(f, p, 8, 6); at(f, RC(5, 10, 'accent'), 82, 7)
  at(f, RC(138, 14, null, { stroke: 'line', r: 1 }), 8, 22)
  for (let j = 0; j < 2; j++) { at(f, RC(3, 8, j ? 'g2' : 'g1'), 8, 44 + j * 34); at(f, RC(54, 4, 'ink', { o: 0.8 }), 14, 46 + j * 34); for (let i = 0; i < 3; i++) { at(f, RC(44, 20, 'surface', { stroke: 'line', r: 1 }), 8 + i * 48, 56 + j * 34); at(f, RC(28, 3, 'ink2', { o: 0.7 }), 12 + i * 48, 61 + j * 34); at(f, RC(18, 2, j ? 'g2' : 'g1'), 12 + i * 48, 70 + j * 34) } }
  return f
}
