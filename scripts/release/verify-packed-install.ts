/**
 * Install packed tarballs into a throwaway consumer outside the repository and
 * drive the installed executable with plain Node. Its npm cache belongs to that
 * consumer and is removed with it on normal completion or failure.
 *
 * Every tarball the installed tree needs comes from `--from`, so the only
 * registry traffic is for external dependencies. That matters beyond hermetic
 * verification: the harness packages declare the vendored framework as a peer,
 * those packages live in another release sequence, and this job must not depend
 * on the registry already carrying versions that match — one pull request may
 * bump both families before either publishes — so a dsh verification passes the
 * vendored family's pack output too, while publishing only its own
 * ([rationale](../../.agents/notes/implemented/process/2026-08-10-npm-release-sequences.md)).
 *
 * What this proves is that `files` selected a complete payload and that the
 * published dependency ranges resolve. A workspace link or a stale `lib/` in the
 * checkout cannot stand in for a missing file here.
 */

import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { acceptsNpmPlatform } from '../npm-platform.ts'
import { releaseFamily } from './families.ts'
import { capture, isEntry } from './process.ts'
import { packedManifest } from './tarball.ts'
import { verifyInstalledProductIsolation } from './installed-product-isolation.ts'

/**
 * Environment for the installed artifact: no host Node hooks, no host DeepSeek
 * Harness home, and no ambient npm user agent that would confuse npm.
 * @param consumerRoot - the throwaway consumer directory.
 * @returns The child environment.
 */
function consumerEnvironment(consumerRoot: string): NodeJS.ProcessEnv {
  const environment = { ...process.env }
  delete environment.npm_config_user_agent
  delete environment.NPM_CONFIG_USER_AGENT
  delete environment.NODE_OPTIONS
  delete environment.NODE_PATH
  environment.DSH_HOME = resolve(consumerRoot, '.dsh')
  environment.DSH_AGENTS_HOME = resolve(consumerRoot, '.agents')
  environment.DSH_TELEMETRY_DISABLED = '1'
  return environment
}

/**
 * Packed tarballs and their compatibility with the verification host, as `file:` dependency entries.
 *
 * The directories are read by their contents rather than a pack order file: a
 * directory here can hold tarballs packed only to satisfy a cross-sequence
 * dependency, which no release order describes.
 * @param directories - absolute directories holding packed tarballs.
 * @returns Package name to tarball URL, version, and host compatibility.
 */
function packedDependencies(directories: readonly string[]): Map<string, { url: string; version: string; compatible: boolean }> {
  const dependencies = new Map<string, { url: string; version: string; compatible: boolean }>()
  for (const directory of directories) {
    const tarballs = readdirSync(directory).filter(name => name.endsWith('.tgz')).sort()
    if (tarballs.length === 0) throw new Error(`${directory} holds no packed tarball`)
    for (const filename of tarballs) {
      const tarball = join(directory, filename)
      const manifest = packedManifest(tarball)
      const { name, version } = manifest
      if (typeof name !== 'string' || typeof version !== 'string') throw new Error(`${tarball} manifest lacks name/version`)
      const compatible = acceptsNpmPlatform(manifest.os, process.platform) && acceptsNpmPlatform(manifest.cpu, process.arch)
      dependencies.set(name, { url: pathToFileURL(tarball).href, version, compatible })
    }
  }
  return dependencies
}

/** Test the HTTP entry point and wait for the spawned server to exit. */
async function smokeWeb(bin: string, cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
  const child = spawn(process.execPath, [bin, 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  })
  let output = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
  const exited = new Promise<void>(resolve => child.once('close', () => resolve()))
  const signal = AbortSignal.timeout(90_000)
  try {
    const server = await new Promise<string>((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', code => reject(new Error('dsh web exited before readiness: ' + String(code))))
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      child.stdout.on('data', (chunk) => {
        output += chunk
        const match = /dsh web: (http:\/\/127\.0\.0\.1:\d+\/[^\s]*)\r?\n/u.exec(output)
        if (match?.[1]) resolve(match[1])
      })
    })
    const login = await fetch(server, { redirect: 'manual', signal })
    const location = login.headers.get('location')
    const cookies = login.headers.getSetCookie().filter(value => !value.includes('Max-Age=0'))
      .map(value => value.split(';', 1)[0]).join('; ')
    await login.body?.cancel()
    if (login.status !== 303 || location !== './' || !cookies) throw new Error('dsh web did not issue a browser session')
    const response = await fetch(new URL(location, server), { signal, headers: { cookie: cookies } })
    if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) {
      throw new Error('dsh web returned unexpected HTTP status or content type: ' + response.status)
    }
    await response.body?.cancel()
  } catch (error) {
    throw new Error('Packed dsh web did not start. ' + stderr, { cause: error })
  } finally {
    const forceStop = setTimeout(() => child.kill('SIGKILL'), 5_000)
    child.kill()
    await exited
    clearTimeout(forceStop)
  }
}

/** Install platform-compatible tarballs under --from and drive the --family entry. */
async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { family: { type: 'string' }, from: { type: 'string', multiple: true }, web: { type: 'boolean' } },
    allowPositionals: false,
  })
  if (values.family === undefined || values.from === undefined || values.from.length === 0) {
    throw new Error('usage: verify-packed-install.ts --family <dsh|vendor> --from <packed directory> [--from ...]')
  }

  const family = releaseFamily(values.family)
  const entry = family.installedEntry
  if (entry === undefined) {
    console.log(`release verify-packed-install: family ${family.id} publishes no executable, nothing to drive`)
    return
  }

  const root = process.cwd()
  const packed = packedDependencies(values.from.map(directory => resolve(root, directory)))
  const expected = packed.get(entry.packageName)
  if (expected === undefined) throw new Error(`${entry.packageName} is not among the packed tarballs`)

  const consumerRoot = mkdtempSync(join(tmpdir(), `dsh-packed-${family.id}-`))
  try {
    writeFileSync(join(consumerRoot, 'package.json'), `${JSON.stringify({
      name: `dsh-packed-install-${family.id}`,
      version: '0.0.0',
      private: true,
      dependencies: Object.fromEntries([...packed].filter(([, entryPacked]) => entryPacked.compatible)
        .map(([name, entryPacked]) => [name, entryPacked.url])),
      // Keep foreign-platform metadata local without turning those tarballs into required installations.
      optionalDependencies: Object.fromEntries([...packed].filter(([, entryPacked]) => !entryPacked.compatible)
        .map(([name, entryPacked]) => [name, entryPacked.url])),
    }, null, 2)}\n`)

    const environment = consumerEnvironment(consumerRoot)
    console.log(`release verify-packed-install: installing ${String(packed.size)} tarball(s) into ${consumerRoot}`)
    // Optional dependencies are omitted: the Landlock platform packages behind
    // them need a musl toolchain and one build per architecture, and a consumer
    // that cannot install them must still start — which is what optional means
    // here. Their entry package is a plain dependency of dsh-sandbox-local, so
    // its tarball is supplied through --from.
    const npmCli = process.env.DSH_NPM_CLI
    const npm = npmCli === undefined ? 'npm' : process.execPath
    const npmArgs = npmCli === undefined ? [] : [npmCli]
    const optional = values.web ? ['--include=optional'] : ['--omit=optional']
    capture(npm, [...npmArgs, 'install', '--cache', join(consumerRoot, '.npm-cache'), '--no-audit', '--no-fund', '--package-lock=false', ...optional, '--loglevel=error'],
      { cwd: consumerRoot, env: environment })

    const installedEntry = join(consumerRoot, 'node_modules', entry.packageName)
    const packageCount = verifyInstalledProductIsolation(installedEntry)
    console.log(`release verify-packed-install: ${String(packageCount)} default-product packages exclude experimental packages`)
    const bin = join(consumerRoot, 'node_modules', ...entry.packageName.split('/'), entry.binPath)
    const version = capture(process.execPath, [bin, '--version'], { cwd: consumerRoot, env: environment })
    if (version !== expected.version) {
      throw new Error(`installed ${entry.packageName} --version reported ${JSON.stringify(version)}, expected ${expected.version}`)
    }
    console.log(`release verify-packed-install: installed ${entry.packageName} reports ${version}`)
    if (values.web) {
      await smokeWeb(bin, consumerRoot, environment)
      const legacyHome = join(consumerRoot, '.dsh-original')
      const profileDirectory = join(legacyHome, 'profiles', 'web')
      mkdirSync(profileDirectory, { recursive: true })
      const legacyScope = ['@deepseek', 'ai'].join('-') + '/'
      const manifest = JSON.stringify({ private: true, dsh: { profile: {
        bundles: [legacyScope + 'dsh-base', legacyScope + 'dsh-web-app'],
      } } })
      const profileManifest = join(profileDirectory, 'package.json')
      writeFileSync(profileManifest, manifest)
      await smokeWeb(bin, consumerRoot, { ...environment, DSH_HOME: legacyHome })
      if (readFileSync(profileManifest, 'utf8') !== manifest) throw new Error('Existing profile manifest was modified')
      console.log('release verify-packed-install: Web returned HTML with a fresh and an existing profile')
    }
  } finally {
    rmSync(consumerRoot, { recursive: true, force: true })
  }
}

if (isEntry(import.meta.url)) await main()
