// Node.js標準モジュールの補完データを web/src/data/node.json に書き出す
import { mkdirSync, writeFileSync } from 'node:fs'
import { builtinModules } from 'node:module'

const SKIP = new Set(['constants', 'sys', 'punycode', 'wasi', 'trace_events', 'inspector', 'inspector/promises', 'repl'])
const OWN_FUNCTION_PROPS = new Set(['length', 'name', 'prototype', 'arguments', 'caller'])

/** 名前 → プロパティ記述子。getterを実行しないよう、値は読まない */
function descriptors(obj) {
  const found = new Map()
  for (let o = obj; o && o !== Object.prototype && o !== Function.prototype; o = Object.getPrototypeOf(o)) {
    for (const [name, d] of Object.entries(Object.getOwnPropertyDescriptors(o))) if (!found.has(name)) found.set(name, d)
  }
  return [...found].filter(([n]) => !n.startsWith('_') && n !== 'constructor' && /^[\w$]+$/.test(n)).sort(([a], [b]) => (a < b ? -1 : 1))
}

const table = {}
for (const name of builtinModules) {
  if (name.startsWith('_') || name.startsWith('node:') || SKIP.has(name)) continue
  const mod = await import(`node:${name}`)
  const target = mod.default ?? mod
  table[name] = []
  for (const [n] of descriptors(target)) {
    if (typeof target === 'function' && OWN_FUNCTION_PROPS.has(n)) continue
    const value = target[n]
    const isClass = typeof value === 'function' && /^[A-Z]/.test(n) && value.prototype
    table[name].push([n, isClass ? 'class' : typeof value === 'function' ? 'function' : 'variable'])
    if (isClass) {
      table[`${name}.${n}`] = descriptors(value.prototype)
        .map(([m, d]) => [m, typeof d.value === 'function' ? 'method' : 'property'])
    }
  }
}
const out = new URL('../web/src/data/node.json', import.meta.url)
mkdirSync(new URL('.', out), { recursive: true })
const json = JSON.stringify(table)
writeFileSync(out, json)
console.log(`node.json: ${Object.keys(table).length} entries, ${Math.round(json.length / 1024)} KB`)
