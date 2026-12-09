/** Bind the projected Office dependency entries to the exact fork tarballs. */
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const { 'libreoffice-kit': office } = JSON.parse(readFileSync(new URL('./upstream-artifacts.json', import.meta.url)))
const scope = process.env.REBRAND_NPM_SCOPE
const destination = process.argv[2]
const origin = process.argv[3]
if (!scope || !destination || !origin) throw new Error('Set REBRAND_NPM_SCOPE and supply the Office tarball directory and URL')
const lockfile = 'pnpm-lock.yaml'
let lock = readFileSync(lockfile, 'utf8')
for (const [name, oldIntegrity] of Object.entries(office.artifacts)) {
  const filename = scope.slice(1) + '-' + name + '-' + office.version + '.tgz'
  const hash = createHash('sha512')
  for await (const bytes of createReadStream(join(destination, filename))) hash.update(bytes)
  const integrity = 'sha512-' + hash.digest('base64')
  const header = "  '" + scope + '/' + name + '@' + office.version + "':\n    resolution: {integrity: "
  const resolved = header + integrity + ', tarball: ' + new URL(filename, origin).href + '}'
  if (lock.includes(resolved)) continue
  if (!lock.includes(header + oldIntegrity + '}')) throw new Error('Unexpected Office lockfile entry for ' + name)
  lock = lock.replace(header + oldIntegrity + '}', resolved)
}
writeFileSync(lockfile, lock)
