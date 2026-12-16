#!/usr/bin/env node
/**
 * Dev launcher — sets NODE_OPTIONS for the API server's heap requirement
 * (Oxigraph WASM + SHACL validator + Copilot SDK subprocess ≈ 4–5 GB)
 * then delegates to turbo.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import readline from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  checkEnv,
  copyExampleToLocal,
  ENV_EXAMPLE,
  ENV_LOCAL,
  loadEnvFileIntoProcess,
  readRootFile,
} from './check-env.mjs'
import { cacheMatchesPin, readPin } from './fetch-ontology.mjs'

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url))

/**
 * Environment-file preflight for `pnpm dev`.
 *
 * The API dev server loads `.env.local` with Node's `--env-file-if-exists`, so
 * a missing file no longer kills it — but it does leave every setting at its
 * built-in default, which is not what a developer who never created the file
 * expects. Rather than let that surface later as a provider that was never
 * configured, create the file from the example (the documented setup step) and
 * say so, mirroring how the ontology preflight below materializes the cache.
 *
 * Misspelled keys get the same treatment as a failed ontology fetch: an
 * unmissable banner, never an abort — the servers still start.
 */
export function preflightEnvFile({
  readLocal = () => readRootFile(ENV_LOCAL),
  readExample = () => readRootFile(ENV_EXAMPLE),
  copyExample = copyExampleToLocal,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  const exampleContent = readExample()
  if (exampleContent === null) {
    stderr.write(`⚠  ${ENV_EXAMPLE} is missing — skipping the environment preflight.\n`)
    return
  }

  if (readLocal() === null) {
    if (!copyExample()) {
      stderr.write(`⚠  Could not create ${ENV_LOCAL} from ${ENV_EXAMPLE}.\n`)
      return
    }
    stdout.write(
      `• Created ${ENV_LOCAL} from ${ENV_EXAMPLE} (first run).\n` +
        `  Review AI_PROVIDER in it — the default (ollama) expects a local Ollama\n` +
        `  at OLLAMA_BASE_URL with the model in AI_MODEL already pulled.\n`
    )
    return
  }

  const result = checkEnv({ localContent: readLocal(), exampleContent })
  if (result.ok) return

  stderr.write(
    [
      '',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      `⚠  ${ENV_LOCAL} has ${result.problems.length} unrecognized setting(s). They are`,
      '   IGNORED at runtime, so the app silently uses the defaults instead:',
      '',
      ...result.problems.map((p) => `     • ${p}`),
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      '',
    ].join('\n')
  )
}

/**
 * Ontology preflight for `pnpm dev`.
 *
 * Without a materialized ontology the API starts DEGRADED and every search
 * returns empty results — a silent failure that reads as "my query is wrong"
 * rather than "no data is loaded". So before starting the dev servers we make
 * sure the pinned ontology cache exists, fetch it automatically when it does
 * not, and — if that fetch cannot complete (offline, proxy, changed pin) —
 * print an unmissable, actionable banner instead of booting into a broken app.
 *
 * It never aborts: developers working on non-search parts of the app can still
 * start the servers. The banner is the "better error message" — it turns a
 * mystery into a one-line fix.
 */
/** Spawn the fetcher script, inheriting stdio and the proxy-aware CLI path. */
function runFetchScript() {
  spawnSync(process.execPath, [join(SCRIPTS_DIR, 'fetch-ontology.mjs')], {
    stdio: 'inherit',
    env: process.env,
  })
}

export function preflightOntology({
  readPin: readPinFn = readPin,
  cacheMatchesPin: cacheMatchesPinFn = cacheMatchesPin,
  runFetch = runFetchScript,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  let pin
  try {
    pin = readPinFn()
  } catch (error) {
    // A missing/malformed pin is a repo-integrity problem the ontology package
    // reports at startup; don't let the launcher second-guess it.
    const message = error instanceof Error ? error.message : String(error)
    stderr.write(`⚠  Skipping ontology preflight: ${message}\n`)
    return
  }

  if (cacheMatchesPinFn(pin)) return

  stdout.write(
    `• Ontology cache not found — fetching the pinned distribution ` +
      `(${pin.package} ${pin.version})…\n`
  )
  // Delegate to the fetcher so its proxy handling and checksum/sentinel
  // verification apply; it stays advisory (exit 0) on a network hiccup.
  runFetch()

  if (cacheMatchesPinFn(pin)) {
    stdout.write(`✓ Ontology ready.\n`)
    return
  }

  stderr.write(
    [
      '',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      '⚠  ONTOLOGY NOT AVAILABLE — the API will start DEGRADED and every search',
      '   will return empty results.',
      '',
      `   The pinned distribution (${pin.package} ${pin.version}) could not be`,
      '   materialized. This is usually a network problem.',
      '',
      '   To fix, run this and read its output:',
      '       pnpm run fetch:ontology',
      '',
      '   • Behind a proxy? The fetcher honours HTTP_PROXY / HTTPS_PROXY and',
      '     NO_PROXY (same as git/pnpm) — export those in THIS shell, since',
      '     Node does not read them on its own.',
      '   • Offline? Point ONTOLOGY_ARTIFACTS_PATH at a local artifacts dir,',
      '     or declare sources in ontology-sources.json.',
      '',
      '   Starting the dev servers anyway (Ctrl+C to stop)…',
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
      '',
    ].join('\n')
  )
}

const ROOT_DIR = dirname(SCRIPTS_DIR)
const DEFAULT_DEV_CONCURRENCY = 20
/**
 * POSIX grace period after forwarding `SIGTERM` to Turbo's process group before
 * escalating to `SIGKILL` + port cleanup. Exceeds the API server's 5 s shutdown
 * watchdog so graceful store/authoring/LLM teardown finishes cleanly first.
 */
const DEFAULT_SHUTDOWN_GRACE_MS = 6_000
const SHUTDOWN_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGBREAK']

function defaultCleanPorts() {
  try {
    execFileSync(process.execPath, [join(SCRIPTS_DIR, 'clean-ports.mjs')], {
      cwd: ROOT_DIR,
      stdio: 'ignore',
    })
  } catch {
    // intentional: non-fatal best-effort port cleanup during shutdown.
  }
}

/** Terminate an entire child process tree by exact PID. */
export function killProcessTree(
  pid,
  { force = false, platform = process.platform, exec = execFileSync, kill = process.kill } = {}
) {
  if (!pid) return
  try {
    if (platform === 'win32') {
      const args = ['/PID', String(pid), '/T']
      if (force) args.push('/F')
      exec('taskkill', args, { stdio: 'ignore' })
    } else {
      kill(-pid, force ? 'SIGKILL' : 'SIGTERM')
    }
  } catch {
    // intentional: target process or group may already have exited.
  }
}

/** Create the signal-driven shutdown handler for a spawned `turbo` child. */
function createDevShutdown({ child, isWin, platform, graceMs, killTree, cleanPorts, proc, getRl }) {
  let shuttingDown = false
  return {
    isShuttingDown: () => shuttingDown,
    shutdown() {
      if (shuttingDown) {
        killTree(child.pid, { force: true, platform })
        cleanPorts()
        proc.exit(1)
        return
      }
      shuttingDown = true
      getRl()?.close()

      if (isWin) {
        // On Windows, `turbo`'s wrapper ignores SIGINT when stdin is ignored and
        // Windows has no graceful SIGTERM for console process trees; terminate
        // the spawned tree by PID and release dev ports directly.
        killTree(child.pid, { force: true, platform })
        cleanPorts()
        proc.exit(0)
        return
      }

      killTree(child.pid, { force: false, platform })
      const timer = setTimeout(() => {
        killTree(child.pid, { force: true, platform })
        cleanPorts()
        proc.exit(0)
      }, graceMs)
      timer.unref?.()

      const finish = () => {
        clearTimeout(timer)
        proc.exit(0)
      }
      if (child.exitCode !== null) finish()
      else child.once('exit', finish)
    },
  }
}

/**
 * Spawn `turbo run dev` asynchronously (no `execSync` blocking Node's signal
 * loop, no `cmd.exe` wrapper on Windows) and tear down its entire child process
 * tree on `SIGINT` / `SIGTERM` / `SIGBREAK`.
 */
export function launchTurboDev({
  concurrency = DEFAULT_DEV_CONCURRENCY,
  platform = process.platform,
  env = process.env,
  spawnFn = spawn,
  killTree = killProcessTree,
  cleanPorts = defaultCleanPorts,
  proc = process,
  stderr = process.stderr,
  graceMs = DEFAULT_SHUTDOWN_GRACE_MS,
  turboBin = join(ROOT_DIR, 'node_modules', 'turbo', 'bin', 'turbo'),
  hasTurboBin = existsSync(turboBin),
} = {}) {
  const isWin = platform === 'win32'
  const cmd = hasTurboBin ? proc.execPath : 'turbo'
  const args = hasTurboBin
    ? [turboBin, 'run', 'dev', `--concurrency=${concurrency}`]
    : ['run', 'dev', `--concurrency=${concurrency}`]

  const child = spawnFn(cmd, args, {
    cwd: ROOT_DIR,
    stdio: ['ignore', 'inherit', 'inherit'],
    shell: !hasTurboBin && isWin,
    detached: !isWin,
    env,
  })

  let rl = null
  const { isShuttingDown, shutdown } = createDevShutdown({
    child,
    isWin,
    platform,
    graceMs,
    killTree,
    cleanPorts,
    proc,
    getRl: () => rl,
  })

  for (const sig of SHUTDOWN_SIGNALS) {
    proc.on(sig, () => shutdown())
  }

  if (isWin && proc.stdin?.isTTY) {
    rl = readline.createInterface({ input: proc.stdin, output: proc.stdout })
    rl.on('SIGINT', () => shutdown())
  }

  child.on('error', (error) => {
    if (!isShuttingDown()) {
      rl?.close()
      stderr.write(`✗ Failed to launch dev runner (${cmd}): ${error?.message ?? error}\n`)
      proc.exit(1)
    }
  })

  child.on('exit', (code) => {
    if (!isShuttingDown()) {
      rl?.close()
      proc.exit(code ?? 0)
    }
  })

  return { child, shutdown }
}

// ── CLI ──────────────────────────────────────────────────────────────────────
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  // Environment first: the ontology preflight and the dev servers both read
  // settings that may only exist in `.env.local`.
  preflightEnvFile()
  loadEnvFileIntoProcess()
  preflightOntology()

  process.env.NODE_OPTIONS = [process.env.NODE_OPTIONS ?? '', '--max-old-space-size=8192']
    .filter(Boolean)
    .join(' ')

  // `turbo run dev` starts one PERSISTENT task per package that has a `dev`
  // script. Turbo refuses to run when its concurrency limit is not strictly
  // greater than the number of persistent tasks (otherwise the graph can never
  // make progress), and the default limit is 10. The workspace now has more
  // than 10 dev servers, so pin a generous limit here. Persistent watchers are
  // mostly idle after their initial compile, so a high cap is harmless — it
  // only needs to exceed the number of packages with a `dev` task.
  launchTurboDev({ concurrency: DEFAULT_DEV_CONCURRENCY })
}
