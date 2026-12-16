/**
 * Regression tests for the dev launcher's ontology preflight (`dev.mjs`).
 *
 * Without a materialized ontology the API boots DEGRADED and every search
 * silently returns nothing. The preflight turns that mystery into a fetched
 * ontology or an unmissable, actionable banner. These assert the three
 * outcomes — already present, auto-fetched, and unrecoverable — through the
 * dependency seams, with no network and no real cache touched.
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'

import { killProcessTree, launchTurboDev, preflightEnvFile, preflightOntology } from './dev.mjs'

const PIN = { package: 'demo-ontology', version: '1.2.3' }

/** A writable sink that records everything written to it. */
function sink() {
  const chunks = []
  return {
    write: (s) => chunks.push(s),
    get text() {
      return chunks.join('')
    },
  }
}

test('preflight is silent and does not fetch when the cache already matches', () => {
  const out = sink()
  const err = sink()
  let fetched = false
  preflightOntology({
    readPin: () => PIN,
    cacheMatchesPin: () => true,
    runFetch: () => {
      fetched = true
    },
    stdout: out,
    stderr: err,
  })
  assert.equal(fetched, false)
  assert.equal(out.text, '')
  assert.equal(err.text, '')
})

test('preflight auto-fetches and confirms readiness when the fetch succeeds', () => {
  const out = sink()
  const err = sink()
  const seen = []
  // Missing before the fetch, present after it.
  const cacheStates = [false, true]
  preflightOntology({
    readPin: () => PIN,
    cacheMatchesPin: () => cacheStates.shift(),
    runFetch: () => seen.push('fetched'),
    stdout: out,
    stderr: err,
  })
  assert.deepEqual(seen, ['fetched'])
  assert.match(out.text, /fetching the pinned distribution \(demo-ontology 1\.2\.3\)/)
  assert.match(out.text, /Ontology ready/)
  assert.equal(err.text, '')
})

test('preflight prints an actionable banner when the fetch cannot recover', () => {
  const out = sink()
  const err = sink()
  preflightOntology({
    readPin: () => PIN,
    cacheMatchesPin: () => false, // never becomes available
    runFetch: () => {},
    stdout: out,
    stderr: err,
  })
  assert.match(err.text, /ONTOLOGY NOT AVAILABLE/)
  assert.match(err.text, /DEGRADED/)
  assert.match(err.text, /pnpm run fetch:ontology/)
  assert.match(err.text, /HTTP_PROXY \/ HTTPS_PROXY/)
})

test('env preflight creates .env.local from the example on a first run', () => {
  const out = sink()
  const err = sink()
  let copied = false
  preflightEnvFile({
    readLocal: () => (copied ? 'AI_PROVIDER=ollama\n' : null),
    readExample: () => 'AI_PROVIDER=ollama\n',
    copyExample: () => {
      copied = true
      return true
    },
    stdout: out,
    stderr: err,
  })
  assert.equal(copied, true)
  assert.match(out.text, /Created \.env\.local from \.env\.example/)
  assert.match(out.text, /Review AI_PROVIDER/)
  assert.equal(err.text, '')
})

test('env preflight banners a misspelled key instead of letting it be ignored', () => {
  const out = sink()
  const err = sink()
  preflightEnvFile({
    readLocal: () => 'AI_PROVDER=ollama\n',
    readExample: () => 'AI_PROVIDER=ollama\n',
    copyExample: () => assert.fail('must not overwrite an existing .env.local'),
    stdout: out,
    stderr: err,
  })
  assert.match(err.text, /unrecognized setting/)
  assert.match(err.text, /did you mean AI_PROVIDER/)
  assert.match(err.text, /IGNORED at runtime/)
})

test('env preflight is silent when .env.local is present and clean', () => {
  const out = sink()
  const err = sink()
  preflightEnvFile({
    readLocal: () => 'AI_PROVIDER=ollama\n',
    readExample: () => 'AI_PROVIDER=ollama\n# API_PORT=3003\n',
    copyExample: () => assert.fail('must not overwrite an existing .env.local'),
    stdout: out,
    stderr: err,
  })
  assert.equal(out.text, '')
  assert.equal(err.text, '')
})

test('preflight skips (does not throw) when the pin cannot be read', () => {
  const out = sink()
  const err = sink()
  let fetched = false
  preflightOntology({
    readPin: () => {
      throw new Error('pin not found')
    },
    cacheMatchesPin: () => false,
    runFetch: () => {
      fetched = true
    },
    stdout: out,
    stderr: err,
  })
  assert.equal(fetched, false)
  assert.match(err.text, /Skipping ontology preflight: pin not found/)
})

test('killProcessTree invokes taskkill /T /F on Windows and negative-PID kill on POSIX', () => {
  const execCalls = []
  killProcessTree(4242, {
    force: true,
    platform: 'win32',
    exec: (cmd, args) => execCalls.push([cmd, args]),
  })
  assert.deepEqual(execCalls, [['taskkill', ['/PID', '4242', '/T', '/F']]])

  const killCalls = []
  killProcessTree(4242, {
    force: false,
    platform: 'linux',
    kill: (pid, sig) => killCalls.push([pid, sig]),
  })
  assert.deepEqual(killCalls, [[-4242, 'SIGTERM']])
})

test('launchTurboDev tears down the child process tree and cleans ports on SIGINT (win32)', () => {
  const child = Object.assign(new EventEmitter(), { pid: 9001, exitCode: null })
  const proc = Object.assign(new EventEmitter(), {
    execPath: '/usr/bin/node',
    stdin: { isTTY: false },
    stdout: process.stdout,
    exitedWith: null,
    exit(code) {
      this.exitedWith = code
    },
  })
  const killed = []
  let cleaned = 0
  const spawned = []

  launchTurboDev({
    concurrency: 20,
    platform: 'win32',
    hasTurboBin: true,
    turboBin: '/repo/node_modules/turbo/bin/turbo',
    spawnFn: (cmd, args, opts) => {
      spawned.push({ cmd, args, opts })
      return child
    },
    killTree: (pid, opts) => killed.push({ pid, ...opts }),
    cleanPorts: () => {
      cleaned++
    },
    proc,
  })

  assert.equal(spawned[0].cmd, '/usr/bin/node')
  assert.equal(spawned[0].opts.shell, false)
  proc.emit('SIGINT')
  assert.deepEqual(killed, [{ pid: 9001, force: true, platform: 'win32' }])
  assert.equal(cleaned, 1)
  assert.equal(proc.exitedWith, 0)

  // Second signal escalates immediately to non-zero exit.
  proc.emit('SIGINT')
  assert.equal(proc.exitedWith, 1)
})
