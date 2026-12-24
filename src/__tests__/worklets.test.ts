import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import ts from 'typescript'

/*
 * What runs on the UI thread may only call what can run there (AUDIT7 P17).
 *
 * An animated style that called `kit.press(theme)`, an ordinary function, closed
 * the app the moment Chapters or "Move to group…" was drawn. It typechecks, and
 * nothing in Node draws those lists, so the source is read instead.
 */

const SRC = new URL('../', import.meta.url)
const HOOKS =
  /^(useAnimatedStyle|useDerivedValue|useAnimatedReaction|useAnimatedProps|useAnimatedScrollHandler|useFrameCallback|runOnUI|scheduleOnUI)$/
const GESTURES =
  /^(onBegin|onStart|onUpdate|onEnd|onFinalize|onChange|onTouchesDown|onTouchesMove|onTouchesUp|onTouchesCancelled)$/

const parse = (path: string, text: string) =>
  ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)

const files = (readdirSync(SRC, { recursive: true }) as string[])
  .map((path) => path.replaceAll('\\', '/'))
  .filter((path) => /\.tsx?$/.test(path) && !path.startsWith('__tests__/') && !path.includes('.generated.'))
  .map((path) => parse(path, readFileSync(new URL(path, SRC), 'utf8')))

type Fn = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration
const isFn = (node: ts.Node): node is Fn =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)

function marked(fn: Fn): boolean {
  const first = fn.body && ts.isBlock(fn.body) ? fn.body.statements[0] : undefined
  return !!first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === 'worklet'
}

/** Handed to a hook or a gesture that makes a worklet of it by itself. */
function handedOver(fn: Fn): boolean {
  if (!ts.isCallExpression(fn.parent)) return false
  const callee = fn.parent.expression
  if (ts.isIdentifier(callee)) return HOOKS.test(callee.text)
  return ts.isPropertyAccessExpression(callee) && GESTURES.test(callee.name.text)
}

function nameOf(fn: Fn): string | undefined {
  if (fn.name) return fn.name.text
  // `const f = useCallback(() => …)` is named by the variable too.
  const wrapped = ts.isCallExpression(fn.parent) && fn.parent.expression.getText() === 'useCallback'
  const holder = wrapped ? fn.parent.parent : fn.parent
  return ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name) ? holder.name.text : undefined
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node)
  ts.forEachChild(node, (child) => walk(child, visit))
}

/** Functions of this app that say they are worklets. */
const known = new Set<string>()
for (const file of files) walk(file, (node) => isFn(node) && marked(node) && nameOf(node) && known.add(nameOf(node)!))

/** Calls in a file's worklets that the UI thread cannot make. */
function badCalls(file: ts.SourceFile): string[] {
  const allowed = new Set(known)
  const bad: string[] = []

  walk(file, (node) => {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) return
    if (!/^react-native-(reanimated|worklets)$/.test(node.moduleSpecifier.text)) return
    const names = node.importClause?.namedBindings
    if (names && ts.isNamedImports(names)) for (const n of names.elements) allowed.add(n.name.text)
  })

  const check = (worklet: Fn) => {
    // What it declares inside itself is part of it.
    const own = new Set<string>()
    walk(worklet, (node) => isFn(node) && nameOf(node) && own.add(nameOf(node)!))
    walk(worklet.body!, (node) => {
      if (!ts.isCallExpression(node)) return
      const callee = node.expression
      const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1
      const report = () => bad.push(`${file.fileName}:${line} calls ${callee.getText()}`)
      if (ts.isIdentifier(callee)) {
        if (!allowed.has(callee.text) && !own.has(callee.text)) report()
      } else if (ts.isPropertyAccessExpression(callee)) {
        // The app's own bundles of functions. Arrays, maps and Math are the runtime's.
        if (/^(kit|skin|slots|look)$/.test(callee.expression.getText())) report()
      }
    })
  }

  const find = (node: ts.Node) => {
    if (isFn(node) && node.body && (marked(node) || handedOver(node))) check(node)
    else ts.forEachChild(node, find)
  }
  find(file)
  return bad
}

test('P17: no animation calls a function the UI thread cannot run', () => {
  assert.deepEqual(files.flatMap(badCalls), [])
})

test('P17: the call that closed the app is caught', () => {
  const was = parse(
    'was.tsx',
    `import { useAnimatedStyle, interpolateColor } from 'react-native-reanimated'
     const tint = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(p.value, [0, 1], ['transparent', kit.press(theme)]) }))
     const other = useAnimatedStyle(() => ({ opacity: shade(theme) }))`,
  )
  assert.deepEqual(badCalls(was), ['was.tsx:2 calls kit.press', 'was.tsx:3 calls shade'])
})

test('P18: leaving the reader closes Find, however it is left', () => {
  const reader = files.find((file) => file.fileName === 'screens/ReaderScreen.tsx')!.text
  assert.match(reader, /return \(\) => \{\s*flushLibrarySave\(\)[\s\S]{0,140}?useSearch\.getState\(\)\.close\(\)\s*\}\s*\}, \[\]\)/)
})
