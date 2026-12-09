/** Reuse the published macOS flock prebuilds for the same native source. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const version = '0.1.2'
const upstream = '@deepseek-ai/node-addon-system'
const out = 'native/system/.release/prebuild-artifacts'
const base = 'native/system/packages'
const pins = [
  ['', 'EFn8K+mXIXiw6s3rxX+cgp2hZTEAQdVIsURhrXnBxycSXvtQ1EQpsSVzoNKtKAQI0I0VqkEcVEjHzS/PeaGsvw=='],
  ['-darwin-arm64', 'IR0cx8um19mLCZaJ+H5PLblKr6Eg3PWvVo8eTQBr/SwH2nh5tM9CD9/5fHweNS9Pjt15UdFlGqnvLSd/w+O6Rw=='],
  ['-darwin-x64', 'XDbmquNapk9aT28y4EKn9lbONVr9YNs1NM/GKH1Gi5gUhjOT9wgRaTv72FJdNaVIInbPAYbPoyn7/y+MzQMNNg=='],
]
mkdirSync(out, { recursive: true })
const archives = new Map()
for (const [suffix, sha512] of pins) {
  const name = 'node-addon-system' + suffix + '-' + version + '.tgz'
  const response = await fetch('https://registry.npmjs.org/' + upstream + suffix + '/-/' + name, {
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error('Cannot download upstream native archive ' + name)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (createHash('sha512').update(bytes).digest('base64') !== sha512) throw new Error('Native archive integrity mismatch: ' + name)
  writeFileSync(join(out, name), bytes)
  archives.set(suffix, name)
}
const read = (suffix, path) => execFileSync('tar', ['-xOzf', archives.get(suffix), 'package/' + path], { cwd: out })
const entry = JSON.parse(readFileSync(join(base, 'entry/package.json'), 'utf8'))
if (entry.version !== version) throw new Error('Review the new macOS native prebuilds before publishing')
for (const source of ['src/flock.c', 'src/main.c']) {
  if (!read('', source).equals(readFileSync(join(base, 'entry', source)))) throw new Error('Native source differs: ' + source)
}
for (const platform of ['darwin-arm64', 'darwin-x64']) {
  if (!read('-' + platform, 'prebuilds.json').equals(readFileSync(join(base, platform, 'prebuilds.json')))) {
    throw new Error('The prebuild manifest differs from the pinned ' + platform + ' artifact')
  }
  const dir = join(out, 'prebuild-' + platform)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'system.node'), read('-' + platform, 'bin/system.node'), { mode: 0o755 })
}
