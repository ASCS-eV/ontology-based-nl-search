/**
 * Process lifecycle — graceful shutdown orchestration.
 *
 * Extracted from the entrypoint so the drain sequence is unit-testable
 * without spawning a full server (the cold-start + Oxigraph worker make
 * a child-process test slow and flaky). The entrypoint wires this via
 * `registerShutdownSignals` (`process.on('SIGINT'|'SIGTERM'|'SIGBREAK', …)`);
 * tests drive it with both fakes and real `node:http` listeners to assert the
 * drain ordering, active-socket teardown, watchdog, and double-signal
 * escalation.
 *
 * Why this matters beyond dev ergonomics: a process that ignores
 * SIGTERM never drains in-flight requests and never releases the
 * ref'd Oxigraph worker thread or long-lived LLM subprocess, so it hangs
 * `turbo dev` on Ctrl+C and stalls container/orchestrator rollouts (which
 * SIGTERM then SIGKILL after a grace period).
 */
import type { ServerType } from '@hono/node-server'

/** Signals that initiate graceful shutdown (incl. `SIGBREAK` for Windows Ctrl+Break). */
export const SHUTDOWN_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const

/** Minimal logger surface the shutdown runner needs. */
export interface ShutdownLogger {
  info(message: string, data?: Record<string, unknown>): void
  warn(message: string, data?: Record<string, unknown>): void
  error(message: string, error?: unknown, data?: Record<string, unknown>): void
}

export interface ShutdownDeps {
  /** Returns the HTTP listener, or null if `serve()` hasn't run yet. */
  getServer: () => ServerType | null
  /** Release the SPARQL store (terminates the Oxigraph worker thread). */
  closeStore: () => Promise<void>
  /** Release the in-process authoring engine (drops the WASM module refs). */
  closeAuthoring: () => Promise<void>
  /** Release any long-lived LLM backend resources (e.g. subprocesses, session pools). */
  closeLlm?: () => Promise<void>
  log: ShutdownLogger
  /** Process exit — injectable so tests don't kill the runner. */
  exit: (code: number) => void
  /**
   * Hard ceiling on graceful drain. If a step stalls past this, force-
   * exit rather than hang. Default 5s.
   */
  graceMs?: number
  /**
   * Drain window given to fast in-flight HTTP responses after `server.close()`
   * + `closeIdleConnections()` before forcefully closing remaining open sockets
   * (such as long-lived SSE streams). Clamped to `graceMs`. Default 500ms.
   */
  socketDrainMs?: number
}

const DEFAULT_GRACE_MS = 5_000
const DEFAULT_SOCKET_DRAIN_MS = 500

export interface ListenErrorDeps {
  /** The port we tried to bind — surfaced in the EADDRINUSE message. */
  port: number
  log: ShutdownLogger
  /** Process exit — injectable so tests don't kill the runner. */
  exit: (code: number) => void
}

/**
 * Handle a fatal HTTP-server `error` event. The common case is `EADDRINUSE`
 * (the port is already taken — usually a stale or duplicate instance): surface
 * a clear, actionable message and exit non-zero, instead of letting the
 * unhandled `error` event crash the process with a raw stack trace. Returned as
 * a handler so it can be attached to the server `serve()` returns and
 * unit-tested without binding a real socket.
 */
export function createListenErrorHandler(
  deps: ListenErrorDeps
): (err: NodeJS.ErrnoException) => void {
  return (err) => {
    if (err.code === 'EADDRINUSE') {
      deps.log.error(
        `Port ${deps.port} is already in use — another instance may be running. ` +
          `Free it (e.g. \`node scripts/clean-ports.mjs ${deps.port}\`) or set API_PORT to a different port.`,
        err
      )
    } else {
      deps.log.error('HTTP server error', err)
    }
    deps.exit(1)
  }
}

/**
 * Bind shutdown signals with `on` (not `once`) so a second Ctrl+C reaches
 * `shutdown()`'s double-signal escalation instead of bypassing it, and include
 * `SIGBREAK` for Windows Ctrl+Break / console close events.
 */
export function registerShutdownSignals(
  target: Pick<NodeJS.Process, 'on'>,
  shutdown: (signal: string) => Promise<void>
): void {
  for (const signal of SHUTDOWN_SIGNALS) {
    target.on(signal, () => void shutdown(signal))
  }
}

/**
 * Stop accepting new connections, drop idle keep-alive sockets immediately,
 * and give fast in-flight HTTP responses up to `socketDrainMs` to finish before
 * forcibly closing long-lived sockets (such as open `/search/stream` or
 * `/author/stream` SSE connections) so `server.close()` cannot stall until the
 * outer watchdog fires.
 */
function closeServer(server: ServerType, socketDrainMs: number): Promise<void> {
  const closable = server as ServerType & {
    closeIdleConnections?: () => void
    closeAllConnections?: () => void
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false
    let drainTimer: ReturnType<typeof setTimeout> | null = null
    const finish = () => {
      if (settled) return
      settled = true
      if (drainTimer !== null) {
        clearTimeout(drainTimer)
        drainTimer = null
      }
      resolve()
    }

    try {
      server.close(() => finish())
      closable.closeIdleConnections?.()
    } catch (error) {
      reject(error)
      return
    }

    if (settled) return
    drainTimer = setTimeout(() => {
      drainTimer = null
      closable.closeAllConnections?.()
    }, socketDrainMs)
    drainTimer.unref?.()
  })
}

/**
 * Build a shutdown handler bound to `deps`. The returned function is
 * idempotent-by-escalation: the first call drains; a second concurrent
 * call (impatient double Ctrl+C) forces an immediate non-zero exit.
 *
 * Drain order:
 *   1. stop accepting new connections, close idle sockets, and close any
 *      remaining open sockets (e.g. active SSE streams) after `socketDrainMs`,
 *   2. release the SPARQL store / worker thread,
 *   3. release the in-process authoring engine,
 *   4. release the LLM backend (if provided),
 *   5. exit 0.
 * A watchdog timer force-exits (code 1) if any async step stalls.
 */
export function createShutdownHandler(deps: ShutdownDeps): (signal: string) => Promise<void> {
  const graceMs = deps.graceMs ?? DEFAULT_GRACE_MS
  const socketDrainMs = Math.min(deps.socketDrainMs ?? DEFAULT_SOCKET_DRAIN_MS, graceMs)
  let shuttingDown = false

  return async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) {
      deps.log.warn('Second shutdown signal — forcing exit', { signal })
      deps.exit(1)
      return
    }
    shuttingDown = true
    deps.log.info('Shutting down', { signal })

    const watchdog = setTimeout(() => {
      deps.log.error('Graceful shutdown timed out — forcing exit', undefined, { graceMs })
      deps.exit(1)
    }, graceMs)
    // Don't let the watchdog itself keep the event loop alive.
    watchdog.unref?.()

    try {
      const server = deps.getServer()
      if (server) {
        await closeServer(server, socketDrainMs)
      }
      await deps.closeStore()
      await deps.closeAuthoring()
      await deps.closeLlm?.()
      clearTimeout(watchdog)
      deps.log.info('Shutdown complete', { signal })
      deps.exit(0)
    } catch (error) {
      clearTimeout(watchdog)
      deps.log.error('Error during shutdown', error)
      deps.exit(1)
    }
  }
}
