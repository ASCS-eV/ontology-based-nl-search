/**
 * Graceful-shutdown orchestration tests.
 *
 * Regression coverage for the dev/prod shutdown hang: before this, the
 * API entrypoint registered no SIGINT/SIGTERM handler (or used `process.once`
 * without draining open HTTP/SSE sockets), so active `/search/stream` sockets,
 * the ref'd Oxigraph worker thread, or a running Copilot runtime subprocess
 * kept the event loop alive and Ctrl+C / SIGTERM hung. These assert the drain
 * ordering, bounded socket drain + SSE teardown on a real `node:http` server,
 * signal wiring (`process.on` + `SIGBREAK`), watchdog, and double-signal
 * escalation.
 */
import { EventEmitter } from 'node:events'
import { createServer, type Server } from 'node:http'

import type { ServerType } from '@hono/node-server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createListenErrorHandler,
  createShutdownHandler,
  registerShutdownSignals,
  SHUTDOWN_SIGNALS,
  type ShutdownLogger,
} from '../lifecycle.js'

function fakeLogger(): ShutdownLogger {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}

/** A fake @hono/node-server server whose close() invokes its callback. */
function fakeServer(): ServerType & { closed: boolean } {
  const s = {
    closed: false,
    close(cb?: (err?: Error) => void) {
      s.closed = true
      cb?.()
      return s
    },
  }
  return s as unknown as ServerType & { closed: boolean }
}

describe('createShutdownHandler', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('closes server, idle connections, store, authoring, and LLM backend in order without force-closing when already drained', async () => {
    const order: string[] = []
    const server = fakeServer() as ServerType & {
      closed: boolean
      closeIdleConnections: () => void
      closeAllConnections: () => void
    }
    server.closeIdleConnections = () => order.push('idle')
    server.closeAllConnections = () => order.push('all')
    const exit = vi.fn()
    const handler = createShutdownHandler({
      getServer: () => server,
      closeStore: vi.fn().mockImplementation(async () => {
        order.push('store')
      }),
      closeAuthoring: vi.fn().mockImplementation(async () => {
        order.push('authoring')
      }),
      closeLlm: vi.fn().mockImplementation(async () => {
        order.push('llm')
      }),
      log: fakeLogger(),
      exit: exit as unknown as (code: number) => void,
    })

    // server.close is synchronous in the fake; record it via a spy wrap.
    const origClose = server.close.bind(server)
    server.close = ((cb?: (e?: Error) => void) => {
      order.push('server')
      return origClose(cb)
    }) as ServerType['close']

    await handler('SIGTERM')

    expect(order).toEqual(['server', 'idle', 'store', 'authoring', 'llm'])
    expect(server.closed).toBe(true)
    expect(exit).toHaveBeenCalledWith(0)
  })

  it('closes remaining active sockets after socketDrainMs when server.close stays pending', async () => {
    const order: string[] = []
    let finishClose: (() => void) | undefined
    const server = {
      close(cb?: () => void) {
        order.push('server')
        finishClose = cb
        return server
      },
      closeIdleConnections() {
        order.push('idle')
      },
      closeAllConnections() {
        order.push('all')
        finishClose?.()
      },
    } as unknown as ServerType
    const exit = vi.fn()
    const handler = createShutdownHandler({
      getServer: () => server,
      closeStore: vi.fn().mockImplementation(async () => {
        order.push('store')
      }),
      closeAuthoring: vi.fn().mockImplementation(async () => {
        order.push('authoring')
      }),
      closeLlm: vi.fn().mockImplementation(async () => {
        order.push('llm')
      }),
      log: fakeLogger(),
      exit: exit as unknown as (code: number) => void,
      socketDrainMs: 250,
      graceMs: 2_000,
    })

    const done = handler('SIGINT')
    expect(order).toEqual(['server', 'idle'])
    expect(exit).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(250)
    await done

    expect(order).toEqual(['server', 'idle', 'all', 'store', 'authoring', 'llm'])
    expect(exit).toHaveBeenCalledWith(0)
  })

  it('still closes the store, authoring engine, and LLM backend and exits 0 when the server is not up yet', async () => {
    const closeStore = vi.fn().mockResolvedValue(undefined)
    const closeAuthoring = vi.fn().mockResolvedValue(undefined)
    const closeLlm = vi.fn().mockResolvedValue(undefined)
    const exit = vi.fn()
    const handler = createShutdownHandler({
      getServer: () => null, // pre-serve() window
      closeStore,
      closeAuthoring,
      closeLlm,
      log: fakeLogger(),
      exit: exit as unknown as (code: number) => void,
    })

    await handler('SIGINT')

    expect(closeStore).toHaveBeenCalledOnce()
    expect(closeAuthoring).toHaveBeenCalledOnce()
    expect(closeLlm).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledWith(0)
  })

  it('force-exits 1 when a drain step stalls past the grace window', async () => {
    const exit = vi.fn()
    // closeStore never resolves — simulate a stuck worker.
    const handler = createShutdownHandler({
      getServer: () => null,
      closeStore: () => new Promise<void>(() => {}),
      closeAuthoring: vi.fn().mockResolvedValue(undefined),
      log: fakeLogger(),
      exit: exit as unknown as (code: number) => void,
      graceMs: 1000,
    })

    void handler('SIGTERM')
    // Nothing fired yet.
    expect(exit).not.toHaveBeenCalled()
    // Advance past the watchdog window.
    await vi.advanceTimersByTimeAsync(1000)
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('escalates a second signal to an immediate force-exit', async () => {
    const exit = vi.fn()
    const handler = createShutdownHandler({
      getServer: () => null,
      // First drain hangs so the second signal can escalate.
      closeStore: () => new Promise<void>(() => {}),
      closeAuthoring: vi.fn().mockResolvedValue(undefined),
      log: fakeLogger(),
      exit: exit as unknown as (code: number) => void,
      graceMs: 60_000,
    })

    void handler('SIGTERM') // begins draining, hangs on closeStore
    await handler('SIGINT') // second signal
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('exits 1 when server.close throws', async () => {
    const exit = vi.fn()
    const throwingServer = {
      close() {
        throw new Error('close failed')
      },
    } as unknown as ServerType
    const handler = createShutdownHandler({
      getServer: () => throwingServer,
      closeStore: vi.fn().mockResolvedValue(undefined),
      closeAuthoring: vi.fn().mockResolvedValue(undefined),
      log: fakeLogger(),
      exit: exit as unknown as (code: number) => void,
    })

    await handler('SIGTERM')
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('exits 1 when closeLlm rejects', async () => {
    const exit = vi.fn()
    const handler = createShutdownHandler({
      getServer: () => null,
      closeStore: vi.fn().mockResolvedValue(undefined),
      closeAuthoring: vi.fn().mockResolvedValue(undefined),
      closeLlm: vi.fn().mockRejectedValue(new Error('llm stop failed')),
      log: fakeLogger(),
      exit: exit as unknown as (code: number) => void,
    })

    await handler('SIGTERM')
    expect(exit).toHaveBeenCalledWith(1)
  })
})

describe('createShutdownHandler — real HTTP server socket regression', () => {
  const openServers: Server[] = []

  afterEach(async () => {
    while (openServers.length > 0) {
      const s = openServers.pop()!
      s.closeAllConnections?.()
      await new Promise<void>((resolve) => s.close(() => resolve()))
    }
  })

  it('closes an open SSE stream and exits 0 well before the watchdog ceiling', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      res.write('event: status\ndata: {"phase":"interpreting"}\n\n')
    })
    openServers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('expected numeric port')

    const ac = new AbortController()
    const res = await fetch(`http://127.0.0.1:${addr.port}/stream`, { signal: ac.signal })
    const reader = res.body!.getReader()
    await reader.read()

    const closeLlm = vi.fn().mockResolvedValue(undefined)
    let exitCode: number | null = null
    const startedAt = Date.now()
    const handler = createShutdownHandler({
      getServer: () => server,
      closeStore: vi.fn().mockResolvedValue(undefined),
      closeAuthoring: vi.fn().mockResolvedValue(undefined),
      closeLlm,
      log: fakeLogger(),
      exit: (code) => {
        exitCode = code
      },
      socketDrainMs: 50,
      graceMs: 2_000,
    })

    await handler('SIGINT')
    const elapsedMs = Date.now() - startedAt
    ac.abort()

    expect(exitCode).toBe(0)
    expect(closeLlm).toHaveBeenCalledOnce()
    // Without closeAllConnections(), server.close() would stall until graceMs (2000ms) and exit 1.
    expect(elapsedMs).toBeLessThan(1_000)
  })

  it('lets a fast in-flight HTTP response complete intact within socketDrainMs', async () => {
    let requestArrived!: () => void
    const arrived = new Promise<void>((resolve) => {
      requestArrived = resolve
    })
    let releaseResponse!: () => void
    const release = new Promise<void>((resolve) => {
      releaseResponse = resolve
    })

    const server = createServer((_req, res) => {
      requestArrived()
      void release.then(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true }))
      })
    })
    openServers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('expected numeric port')

    const responsePromise = fetch(`http://127.0.0.1:${addr.port}/refine`)
    await arrived

    let exitCode: number | null = null
    const handler = createShutdownHandler({
      getServer: () => server,
      closeStore: vi.fn().mockResolvedValue(undefined),
      closeAuthoring: vi.fn().mockResolvedValue(undefined),
      log: fakeLogger(),
      exit: (code) => {
        exitCode = code
      },
      socketDrainMs: 150,
      graceMs: 2_000,
    })

    const shutdownDone = handler('SIGTERM')
    releaseResponse()

    const res = await responsePromise
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({ ok: true })
    await shutdownDone
    expect(exitCode).toBe(0)
  })
})

describe('registerShutdownSignals', () => {
  it('binds SIGINT, SIGTERM, and SIGBREAK with on() so a second signal reaches escalation', async () => {
    const target = new EventEmitter()
    const exit = vi.fn()
    const handler = createShutdownHandler({
      getServer: () => null,
      closeStore: () => new Promise<void>(() => {}),
      closeAuthoring: vi.fn().mockResolvedValue(undefined),
      log: fakeLogger(),
      exit: exit as unknown as (code: number) => void,
      graceMs: 60_000,
    })

    registerShutdownSignals(target as unknown as Pick<NodeJS.Process, 'on'>, handler)

    for (const sig of SHUTDOWN_SIGNALS) {
      expect(target.listenerCount(sig)).toBe(1)
    }

    target.emit('SIGINT')
    expect(exit).not.toHaveBeenCalled()
    // Second SIGINT must still reach `handler` (fails if bound with `process.once`).
    target.emit('SIGINT')
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('invokes shutdown on SIGBREAK for Windows console break events', async () => {
    const target = new EventEmitter()
    const shutdown = vi.fn().mockResolvedValue(undefined)

    registerShutdownSignals(target as unknown as Pick<NodeJS.Process, 'on'>, shutdown)
    target.emit('SIGBREAK')

    expect(shutdown).toHaveBeenCalledWith('SIGBREAK')
  })
})

describe('createListenErrorHandler', () => {
  it('reports EADDRINUSE with an actionable message and exits non-zero', () => {
    const log = fakeLogger()
    const exit = vi.fn()
    const handler = createListenErrorHandler({ port: 3003, log, exit })

    handler(Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE' }))

    expect(exit).toHaveBeenCalledWith(1)
    const msg = vi.mocked(log.error).mock.calls[0]?.[0] as string
    expect(msg).toContain('3003')
    expect(msg).toMatch(/in use/i)
    expect(msg).toMatch(/clean-ports|API_PORT/) // actionable guidance
  })

  it('exits non-zero on a generic (non-EADDRINUSE) server error', () => {
    const log = fakeLogger()
    const exit = vi.fn()
    createListenErrorHandler({ port: 3003, log, exit })(new Error('boom'))
    expect(exit).toHaveBeenCalledWith(1)
  })
})
