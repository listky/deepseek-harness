/** Project npm package identities into a distribution scope on a release checkout. */
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { TextDecoder } from 'node:util'

const root = resolve(import.meta.dirname, '..')
const scope = process.env.REBRAND_NPM_SCOPE?.trim()
const upstream = '@deepseek-ai'
if (!scope || !/^@[a-z0-9][a-z0-9-]*$/u.test(scope) || scope === upstream) {
  throw new Error('REBRAND_NPM_SCOPE must be a separate npm user or organization scope (for example @listky)')
}

// Include regex literals, encoded npm URLs and scope-only path components.
const npmScope = /(?:@|%40)deepseek-ai(?![a-z0-9_-]|\.[a-z0-9])/giu
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  .split('\0').filter(Boolean)

function project(text) {
  return text.replace(npmScope, match => {
    const at = match.startsWith('%') ? '%40' : '@'
    return at + scope.slice(1)
  })
}

const manifestPath = join(root, 'apps/cli/package.json')
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
if (![upstream + '/dsh', scope + '/dsh'].includes(manifest.name) || manifest.bin?.dsh !== 'lib/bin.js') {
  throw new Error('Unexpected CLI manifest or previously projected to a different npm scope; use a clean release checkout')
}

let changed = 0
for (const file of files) {
  if (file === 'scripts/rebrand-npm.mjs' || file.startsWith('scripts/fork-release/')
    || file.startsWith('.agents/notes/archived/') || /^(?:licen[cs]e|copying)(?:[.-]|$)|^notice(?:.(?:md|txt))?$/iu.test(basename(file))) continue
  const target = join(root, file)
  if (!lstatSync(target).isFile()) continue
  const bytes = readFileSync(target)
  if (!bytes.includes('deepseek-ai')) continue
  let original
  try {
    original = decoder.decode(bytes)
  } catch (error) {
    throw new Error('Cannot read an npm scope reference as UTF-8 in ' + file, { cause: error })
  }
  const updated = project(original)
  if (updated === original) continue
  writeFileSync(target, updated)
  changed += 1
}

console.log('Projected npm scope to ' + scope + ' in ' + changed + ' tracked files')
