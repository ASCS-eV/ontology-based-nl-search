/**
 * Copilot session-pool lifecycle tests.
 *
 * Regression coverage for shutting down the pre-warmed Copilot session pool:
 * `closeCopilotPool()` must disconnect cached sessions, discard sessions from
 * an in-flight replenishment that finishes after shutdown begins, suppress
 * further background replenishment, tolerate disconnect failures, and allow
 * clean re-initialization via `getPersistentSession()` or test reset.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface FakeSession {
  id: number
  disconnect: ReturnType<typeof vi.fn>
  sendAndWait: ReturnType<typeof vi.fn>
}

const h = vi.hoisted(() => ({
  nextId: 1,
  created: [] as FakeSession[],
  createImpl: null as (() => Promise<FakeSession>) | null,
  sendAndWaitImpl: null as (() => Promise<unknown>) | null,
}))

function makeSession(rejectDisconnect = false): FakeSession {
  const session: FakeSession = {
    id: h.nextId++,
    disconnect: rejectDisconnect
      ? vi.fn().mockRejectedValue(new Error('disconnect failed'))
      : vi.fn().mockResolvedValue(undefined),
    sendAndWait: vi.fn(() => (h.sendAndWaitImpl ? h.sendAndWaitImpl() : Promise.resolve())),
  }
  h.created.push(session)
  return session
}

vi.mock('@github/copilot-sdk', () => ({
  approveAll: {},
  defineTool: (name: string, def: Record<string, unknown>) => ({ name, ...def }),
  CopilotClient: class {
    async start(): Promise<void> {}
    async getStatus() {
      return { version: '1.0.85', protocolVersion: 3 }
    }
    async listModels() {
      return []
    }
    async createSession(): Promise<FakeSession> {
      return h.createImpl ? h.createImpl() : makeSession()
    }
  },
}))

vi.mock('@ontology-search/core/config', () => ({
  getConfig: vi.fn().mockReturnValue({ AI_MODEL: 'test-model', GITHUB_TOKEN: undefined }),
}))

vi.mock('@ontology-search/ontology/domain-registry', () => ({
  getPrimaryDomain: vi.fn().mockResolvedValue('demo'),
}))

vi.mock('../agent-context.js', () => ({
  getStaticCore: () => 'static prompt core',
  getAgentContext: vi.fn().mockResolvedValue({ vocabulary: { domains: [] } }),
  buildRequestPrompt: vi.fn().mockResolvedValue({ tail: 'retrieved tail' }),
}))

import {
  closeCopilotPool,
  getPersistentSession,
  primeCacheInBackground,
  resetCopilotPoolForTests,
} from '../copilot-agent.js'
import { resetCopilotClientForTests } from '../copilot-client.js'

/** Flush queued microtasks so fire-and-forget replenishment finishes. */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
  }
}

beforeEach(() => {
  h.nextId = 1
  h.created = []
  h.createImpl = null
  h.sendAndWaitImpl = null
  resetCopilotPoolForTests()
  resetCopilotClientForTests()
})

describe('closeCopilotPool', () => {
  it('disconnects cached pooled sessions and tolerates disconnect rejections', async () => {
    let call = 0
    h.createImpl = async () => {
      call++
      return makeSession(call === 2)
    }

    // getPersistentSession() triggers background replenishment (3 pooled) plus
    // 1 inline session returned directly because the pool starts empty.
    await getPersistentSession()
    await flushMicrotasks()
    expect(h.created).toHaveLength(4)

    expect(() => closeCopilotPool()).not.toThrow()
    await flushMicrotasks()

    const disconnected = h.created.filter((s) => s.disconnect.mock.calls.length === 1)
    expect(disconnected).toHaveLength(3)
  })

  it('disconnects sessions from an in-flight replenishment that settles after close', async () => {
    const resolvers: Array<(s: FakeSession) => void> = []
    h.createImpl = () =>
      new Promise<FakeSession>((resolve) => {
        resolvers.push(resolve)
      })

    const warm = getPersistentSession()
    await flushMicrotasks()
    // 3 background pool creations + 1 inline session from getPersistentSession.
    expect(resolvers).toHaveLength(4)

    // Shutdown happens BEFORE the in-flight pool creations resolve.
    closeCopilotPool()
    for (const resolve of resolvers) resolve(makeSession())
    await warm
    await flushMicrotasks()

    // The 3 background pool sessions must be disconnected instead of cached.
    const disconnected = h.created.filter((s) => s.disconnect.mock.calls.length === 1)
    expect(disconnected).toHaveLength(3)
  })

  it('reopens pool replenishment on subsequent getPersistentSession() after close', async () => {
    closeCopilotPool()

    await getPersistentSession()
    await flushMicrotasks()
    // 3 background pool sessions + 1 returned placeholder session.
    expect(h.created).toHaveLength(4)
  })

  it('aborts an in-flight background cache-priming turn and disconnects its session', async () => {
    let markStarted!: () => void
    const primingStarted = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    h.sendAndWaitImpl = () => {
      markStarted()
      return new Promise(() => {})
    }

    primeCacheInBackground()
    await primingStarted
    const primingSession = h.created.find((s) => s.sendAndWait.mock.calls.length === 1)
    expect(primingSession).toBeDefined()
    expect(primingSession!.disconnect).not.toHaveBeenCalled()

    closeCopilotPool()
    await flushMicrotasks()
    expect(primingSession!.disconnect).toHaveBeenCalledOnce()
  })
})
