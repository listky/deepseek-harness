/** Stage unmodified signed native applications from the pinned upstream npm release. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { stageCuaHelperPayload } from '../cua-helper/payload.ts'

const { 'cua-macos': pin } = JSON.parse(readFileSync(new URL('./upstream-artifacts.json', import.meta.url), 'utf8'))
const provider = 'packages/experimental/cua-macos'
const manifest = JSON.parse(readFileSync(join(provider, 'package.json'), 'utf8'))
if (manifest.version !== pin.version) throw new Error('The fork release requires a new reviewed signed macOS artifact')
const filename = 'dsh-cua-macos-' + pin.version + '.tgz'
const response = await fetch('https://registry.npmjs.org/@deepseek-ai/dsh-cua-macos/-/' + filename, {
  signal: AbortSignal.timeout(90_000),
})
if (!response.ok) throw new Error('Could not download the signed upstream provider: ' + response.status)
const bytes = Buffer.from(await response.arrayBuffer())
const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
if (integrity !== pin.artifacts['dsh-cua-macos']) throw new Error('Upstream macOS provider integrity mismatch')

const temp = mkdtempSync(join(tmpdir(), 'dsh-fork-macos-'))
try {
  writeFileSync(join(temp, filename), bytes)
  execFileSync('tar', ['-xzf', filename], { cwd: temp })
  const archive = join(temp, 'package')
  const source = join(archive, 'native')
  const receipt = JSON.parse(readFileSync(join(archive, 'cua-helper.json'), 'utf8'))
  if (receipt.version !== pin.version) throw new Error('Unexpected signed helper version')
  const buildInputs = ['Package.swift', 'Info.plist', 'DSHComputerUse.icns', 'build_app.py', 'protocol.schema.json']
  for (const entry of readdirSync(join(source, 'Sources'), { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) buildInputs.push(relative(source, join(entry.parentPath, entry.name)).split(sep).join('/'))
  }
  const trackedSwift = execFileSync('git', ['ls-files', '-z', provider + '/native/Sources'], { encoding: 'utf8' })
    .split('\0').filter(Boolean).map(path => path.slice((provider + '/native/').length))
  if (trackedSwift.length === 0 || trackedSwift.some(path => !buildInputs.includes(path))) {
    throw new Error('The upstream provider does not contain the complete native source tree')
  }
  for (const path of buildInputs) {
    const tracked = execFileSync('git', ['show', 'HEAD:' + provider + '/native/' + path])
    if (!tracked.equals(readFileSync(join(source, path)))) throw new Error('Signed helper source differs: ' + path)
    const local = readFileSync(join(provider, 'native', path))
    if (!tracked.equals(local)) throw new Error('Local helper source differs: ' + path)
  }
  stageCuaHelperPayload(archive, provider, { sourceDigest: pin.sourceDigest })
  console.log('Staged the upstream signed macOS applications from ' + filename)
} finally {
  rmSync(temp, { recursive: true, force: true })
}
