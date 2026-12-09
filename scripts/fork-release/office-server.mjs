/** Serve exact Office archives to pnpm during the credential-free build. */
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { basename, join } from 'node:path'

const directory = process.argv[2]
const port = Number(process.argv[3])
const scope = process.env.REBRAND_NPM_SCOPE
if (!directory || !Number.isInteger(port) || !scope) throw new Error('Supply the scope, archive directory and port')
const { 'libreoffice-kit': pin } = JSON.parse(readFileSync(new URL('./upstream-artifacts.json', import.meta.url), 'utf8'))
const origin = 'http://127.0.0.1:' + port
const packages = new Map()
for (const name of Object.keys(pin.artifacts)) {
  const filename = scope.slice(1) + '-' + name + '-' + pin.version + '.tgz'
  const hash = createHash('sha512')
  for await (const chunk of createReadStream(join(directory, filename))) hash.update(chunk)
  const scopedName = scope + '/' + name
  const version = { name: scopedName, version: pin.version, dist: {
    tarball: origin + '/' + filename,
    integrity: 'sha512-' + hash.digest('base64'),
  } }
  packages.set(scopedName, JSON.stringify({ name: scopedName, 'dist-tags': { latest: pin.version }, versions: { [pin.version]: version } }))
}

createServer((request, response) => {
  const name = decodeURIComponent(request.url ?? '/').slice(1)
  const packument = packages.get(name)
  if (packument !== undefined) {
    response.writeHead(200, { 'content-type': 'application/json' }).end(packument)
    return
  }
  if (name !== basename(name) || !/^[a-z0-9.-]+\.(?:tgz|txt)$/u.test(name)) {
    response.writeHead(404).end()
    return
  }
  const path = join(directory, name)
  const stat = statSync(path, { throwIfNoEntry: false })
  if (!stat?.isFile()) {
    response.writeHead(404).end()
    return
  }
  response.writeHead(200, { 'content-length': stat.size })
  createReadStream(path).on('error', error => response.destroy(error)).pipe(response)
}).listen(port, '127.0.0.1')
