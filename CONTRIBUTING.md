# Contributing

Thank you for contributing to `ontology-based-nl-search`! This guide covers our quality standards, development workflow, and conventions.

## Development Setup

```bash
# Install dependencies (project uses pnpm workspaces)
pnpm install

# Start development server (API on :3003, web UI on :5174)
pnpm dev

# Run full validation (typecheck + lint + format + tests)
pnpm run validate
```

## Quality Standards

### Code Style

- **TypeScript strict mode** — no `any` unless explicitly justified
- **Prettier** for formatting (auto-applied on commit via Husky)
- **ESLint** with Prettier config
- **Conventional Commits** for all commit messages

### Testing Requirements

| Type        | Tool       | What is enforced                                  | When     |
| ----------- | ---------- | ------------------------------------------------- | -------- |
| Unit        | Vitest     | Per-package coverage floors (below) on pure units | Every PR |
| Integration | Vitest     | Key flows (behavior tests, not a coverage %)      | Every PR |
| E2E         | Playwright | Critical paths                                    | Every PR |

**Coverage is measured and gated per package, not globally** (`pnpm run coverage`,
wired into the Unit Tests CI job). A global threshold would wobble run-to-run: the
heaviest code paths — `compiler-vocab`, `property-paths`, `schema-queries` — are
exercised only by the oxigraph-WASM cold-start integration tests, and coverage
instrumentation measurably worsens their documented cold-start timeout. So the gate
covers the **pure, fast, instrumentation-safe** packages, and the oxigraph
cold-start packages are deliberately excluded (guarded by their behavior tests, not
by a percentage).

Enforced floors (in each package's `vitest.config.ts`; **ratchet up, never down**):

| Package                       | Lines | Statements | Functions | Branches |
| ----------------------------- | ----- | ---------- | --------- | -------- |
| `@ontology-search/slots`      | 95    | 95         | 95        | 90       |
| `@ontology-search/graphql-ir` | 90    | 90         | 95        | 80       |

`@ontology-search/api-types` is type-only (zero runtime), so there is nothing to
instrument. New pure packages should add a floor here as they gain logic.

## Code Quality Criteria

These 31 criteria are the repository's reviewable contract. Every PR must
uphold them; CI gates several and the rest are review-checklist rules.
Opening a new violation in unrelated code is grounds to request changes —
fix or surface it within the PR's scope, do not bundle.

### Constants & configuration

1. **No `process.env` outside `packages/core/src/config/`** (and
   `apps/web/vite.config.ts`). All env vars are declared in the Zod schema
   and consumed via `getConfig()`. CI grep-gates this.
2. **No port, URL, MIME type, status code, or SSE event name as an inline
   literal** in business logic. They live as named exports under
   `@ontology-search/core/{http,sse,errors}` or `@ontology-search/api-types`.
3. **Namespace IRIs come from `@ontology-search/core/rdf/prefixes`.** No
   inline `'http://www.w3.org/...'` in source.
4. **No domain-name string literals** (`'hdmap'`, `'envited-x'`, `'manifest'`,
   `'georeference'`) outside the `DomainRegistry`. UI fallbacks come from the
   registry's primary domain — never a hardcoded guess.
5. **Numeric literals > 1 in business logic require a `const NAME = …`
   declaration** that names the unit (e.g. `MAX_BODY_BYTES`, `COPY_FEEDBACK_MS`,
   `MAX_AGENT_STEPS`). Loop indices and 0/-1/1 boundaries are exempt.

### Architecture

6. **Layering is enforced.** `core` has zero workspace deps; `sparql` and
   `ontology` depend only on `core`; `search` depends only on
   `core`/`sparql`/`ontology`/`api-types`; `llm` depends only on the above;
   apps depend on packages — packages never depend on apps. (`api-types` is a
   browser-safe contract any layer above it may import; it depends only on the
   leaf IR packages it embeds, `slots` and `authoring-ir`.) No upward import.
   CI gate: `pnpm run check:layers` (`scripts/check-layers.mjs`) asserts the
   declared workspace-dependency graph is acyclic and strictly downward against a
   layer-rank map; its regression tests live in `scripts/check-layers.test.mjs`.
   (`madge --circular` cannot enforce this — `exports`-subpath imports with no
   tsconfig `paths` are unresolvable to its source resolver, so it would pass
   vacuously.)
7. **Apps never own reusable logic.** If a file in `apps/api/src` or
   `apps/web/src` could be imported by another app, it belongs in a package.
8. **Types crossing the HTTP boundary live in `@ontology-search/api-types`.**
   The web app does not redefine response shapes.
9. **Schema metadata is graph-driven.** No hardcoded list of domains, shape
   groups, asset superclasses, or display labels. If you find yourself
   writing `switch(group)`, you owe a runtime discovery.
   9b. **Ontology-name budget is monotonically decreasing.** Every change must
   reduce, not increase, the number of ontology-specific identifiers (domain
   names, prefixes, predicate names, class names, full IRIs of any specific
   ontology) in production code paths. Tests may name real properties to assert
   behavior, but the compiler, policy, and other production layers must not.
   When a fix tempts you to add a new literal like `'envited-x:hasFoo'` or
   `'gaia-x4plcaad'`, prefer SHACL discovery / `VALUES` / full-IRI alternatives
   even if they take more lines.
10. **One discovery path for ontology sources.** `findWorkspaceRoot` /
    `getArtifactRoots` / shape-file discovery lives in
    `@ontology-search/ontology/sources` and nowhere else.

### Code health

11. **No `any`, `@ts-ignore`, or `@ts-expect-error`** without a justifying
    comment that names a specific external boundary. ESLint enforces.
12. **No `console.*` outside the structured logger.** Logger calls include the
    active `requestId` and component name.
13. **Silent `catch {}` is forbidden.** Either log via the structured logger,
    rethrow as a typed error, or annotate with `// intentional: <reason>`
    and add a unit test of the fallback path.
14. **Typed error hierarchy at boundaries.** Library code throws
    `CompileError` / `ShaclLoadError` / `StoreUnavailableError` (or a
    sibling) from `@ontology-search/core/errors`; the API layer maps them to
    status codes by `instanceof`, never by `err.message` matching.
15. **Functions > ~50 lines or files > ~400 lines require a comment**
    justifying the cohesion, or an open tracking issue.

### Concurrency & lifecycle

16. **Every long-running async accepts an `AbortSignal`** and threads it to
    downstream calls. HTTP routes pass `c.req.raw.signal` to the service layer.
17. **`requestId` is generated by HTTP middleware** and flows as a function
    argument through the service stack — never re-generated downstream.
18. **No global mutable state** without an explicit `reset()` for tests AND a
    clear single-tenant disclaimer. Prefer DI via `SearchDependencies`.
19. **Caches are bounded.** Every `Map`-backed cache uses the LRU primitive
    from `@ontology-search/core/cache` (or `sparql/cache`) or declares why
    unboundedness is safe.

### Testing

20. **Every public export in `packages/*/src/index.ts` has at least one
    assertion-bearing test.**
21. **Critical invariants have dedicated regression tests.** Specifically:
    (a) compiler determinism (snapshot suite),
    (b) agent boundary rejects non-tool-call LLM output,
    (c) SPARQL policy rejects FROM/LOAD/SERVICE/comment-injection.
22. **No test mocks the unit it is testing.** Compiler tests use a real
    schema graph; route tests parse a real SSE body; service tests drive a
    real (or in-memory) store.
23. **No `process.env` mutation in tests without `try/finally` restore.**
24. **React components have Testing Library tests** for state transitions;
    Playwright covers user journeys, not UI logic.

### Security

25. **All user-supplied strings entering SPARQL pass through
    `escapeSparqlLiteral`** from `@ontology-search/sparql/escape`, which
    covers `\\`, `"`, `'`, `\n`, `\r`, `\t`, and ` -`. IRIs are
    validated by a full RFC 3987 / W3C IRI regex, not a prefix check.
26. **API exposes CORS allowlist, rate limit, request-body cap, and optional
    API-key auth** loaded from config. The Zod config loader
    (`packages/core/src/config`) fails fast at startup when production is
    mis-set: wildcard CORS is rejected, and an unauthenticated start requires
    an explicit `API_ALLOW_UNAUTHENTICATED=true` opt-out (otherwise `API_KEY`
    must be set).
27. **Credentials files are stat-checked for permissions** before being read.

### Process

28. **Conventional commits, signed (`-s -S`)**, no AI co-author attribution.
29. **`pnpm run validate` is green** before push (it runs `check:layers`,
    typecheck, all tests, script tests, lint, and format). CI mirrors these as
    separate steps and adds `test:e2e`. Before cutting a release or changing
    HTTP/SSE routes, UI flows, or startup/shutdown lifecycles, also run
    Playwright E2E locally (`pnpm run build` then `pnpm run test:e2e`, or with
    `API_PORT=3099 WEB_PORT=5199 pnpm --filter @ontology-search/e2e test:e2e`
    when default ports are occupied; run `pnpm --filter @ontology-search/e2e test:docs`
    for doc/slide changes).
30. **Each refactor PR carries a regression test that would have failed
    before the fix.** No test = no fix.

### Standards compliance

31. **Every interface conforms to a documented standard, cited in code.** Wire
    schemas, SPARQL/GraphQL output, the SSE stream, JSON / JSON-LD payloads, and
    ontology constructs each map to a normative specification stored in full
    under `docs/specs/references/` (see its `README.md`). When you add or change
    an interface: read the governing spec, keep the change conformant, and cite
    it inline with a `[TAG] §x` comment (see `slot-wire-schema.ts`,
    `compiler.ts`, `graphql-serializer.ts`). The slot IR is **not** a standard
    of its own — it is held to **JSON Schema 2020-12** (the LLM tool-call
    contract). If an interface's standard is not yet in `docs/specs/references/`,
    add it (attribution header + README row with its tag) before relying on it.
    `scripts/check-citations.mjs` (run by `pnpm run test:scripts`) fails a
    citation whose tag is unregistered, whose section the stored text does not
    have, or whose section is not the one defining the term or anchor written
    next to it. Rationale and the full interface inventory:
    [Standards Audit](apps/docs/standards-audit.md).

### Commit Conventions

Use [Conventional Commits](https://www.conventionalcommits.org/):

```
feat: add SPARQL query validation
fix: handle empty results from Oxigraph
docs: update ontology integration guide
test: add E2E tests for search flow
chore: update dependencies
refactor: extract SPARQL parsing utility
ci: add caching to CI workflow
```

Always sign commits: `git commit -s -S`

Conventional commits also feed release notes (see Releases below).

### Releases

Releases are cut manually from `main` via the **Release** GitHub Actions
workflow (`.github/workflows/cd-release.yml`): run it with a version tag
(e.g. `v0.2.0`, or `v0.2.0-rc.1` for a prerelease), or push a matching
`v*.*.*` tag. The workflow generates the changelog from the Conventional
Commit history with [git-cliff](https://git-cliff.org) (`cliff.toml`) and
publishes a GitHub Release. It does not deploy the app — hosting is external.

## Monorepo Architecture

The project is a **pnpm monorepo** with Turborepo orchestration. Each package has a single responsibility and clear dependency direction.

```
apps/
├── api/                    # Hono SSE streaming API server (port 3003)
│   ├── src/
│   │   ├── routes/search.ts    # POST /search/stream, POST /search/refine
│   │   ├── routes/stats.ts     # GET /stats
│   │   ├── middleware/         # Error handler, request ID
│   │   ├── warmup.ts           # Startup initialization
│   │   └── app.ts              # Hono app setup
├── web/                    # Vite + React 19 frontend
│   ├── src/
│   │   ├── routes/             # TanStack Router file-based routes
│   │   ├── components/         # React UI components
│   │   └── main.tsx
├── docs/                   # VitePress documentation site
│   └── *.md                    # Architecture, query flow, ontology, etc.
├── e2e/                    # Playwright E2E tests
│   └── tests/search.spec.ts
packages/
├── core/                   # Shared foundation (zero internal deps)
│   ├── config/                 # Zod-validated environment config
│   ├── logging/                # Structured JSON logger with correlation IDs
│   └── errors/                 # Shared error types
├── sparql/                 # SPARQL store abstraction
│   ├── oxigraph-store.ts       # In-memory Oxigraph WASM (dev)
│   ├── remote-store.ts         # HTTP client for remote endpoints (prod)
│   ├── cached-store.ts         # LRU query cache decorator
│   ├── cache.ts                # LRU cache implementation
│   ├── policy.ts               # Query validation policies
│   └── types.ts                # SparqlStore interface
├── ontology/               # Ontology source management
│   ├── paths.ts                # Project root resolution
│   ├── warmup.ts               # Loads instance TTL data at startup
│   ├── domain-registry.ts      # Domain lookups
│   └── vocabulary-index.ts     # Vocabulary indexing
├── search/                 # Search pipeline core (graph-driven compiler)
│   ├── schema-loader.ts        # Loads OWL+SHACL files into schema graph
│   ├── schema-queries.ts       # SPARQL helpers for asset domains, references, shape groups
│   ├── vocabulary-extractor.ts # SPARQL-based extraction of sh:in enums
│   ├── compiler.ts             # SearchSlots → deterministic SPARQL via CompilerVocab
│   ├── service.ts              # Orchestrates init → interpret → compile → execute
│   ├── factory.ts              # Service factory and dependency wiring
│   ├── slots.ts                # SearchSlots type definitions
│   ├── data-loader.ts          # Loads sample data (prefers JSON-LD, falls back to TTL) — 358 dev/test assets
│   ├── init.ts                 # Initialization sequence
│   └── types.ts                # Shared types
├── llm/                    # LLM integration
│   ├── prompt-builder.ts       # Auto-generates LLM system prompt from raw SHACL
│   ├── slot-validator.ts       # Post-LLM validation: fuzzy match, multi-domain set-based correction
│   ├── provider.ts             # AI provider configuration
│   ├── agent/index.ts          # Vercel AI SDK agent (OpenAI/Ollama)
│   ├── agent/copilot-agent.ts  # GitHub Copilot SDK agent
│   └── agent/tools.ts          # submit_slots tool definition
├── testing/                # Shared test helpers and fixtures
│   └── helpers/index.ts        # Mock logger, test utilities
├── eslint-config/          # Shared ESLint configuration
└── typescript-config/      # Shared TypeScript configuration
```

### Dependency Rules

- **`core`** has zero internal workspace dependencies — it is the foundation
- **`sparql`** depends only on `core`
- **`ontology`** depends only on `core`
- **`search`** depends on `core`, `sparql`, `ontology`, and `api-types`
- **`llm`** depends on `core`, `ontology`, and `search`
- **Apps** (`api`, `web`) depend on packages — packages never depend on apps
- **`testing`** provides shared test utilities — not used in production code

## Available Scripts

| Script                  | Description                      |
| ----------------------- | -------------------------------- |
| `pnpm dev`              | Start API + web dev servers      |
| `pnpm run build`        | Production build (all packages)  |
| `pnpm run lint`         | Run ESLint                       |
| `pnpm run format`       | Format all files                 |
| `pnpm run format:check` | Check formatting                 |
| `pnpm run check-types`  | TypeScript type checking         |
| `pnpm test`             | Run unit tests (Vitest)          |
| `pnpm run test:e2e`     | Run E2E tests (Playwright)       |
| `pnpm run validate`     | Full quality gate (CI runs this) |

## Pull Request Checklist

- [ ] `pnpm run validate` passes locally
- [ ] New code has tests (unit and/or E2E as appropriate)
- [ ] Commit messages follow Conventional Commits
- [ ] No `console.log` statements (use `console.warn`/`console.error` if needed)
- [ ] No hardcoded secrets or API keys
- [ ] Documentation updated if behavior changed

## Environment Configuration

Copy `.env.example` to `.env.local` and configure:

- `SPARQL_MODE`: `memory` (dev) or `remote` (production)
- `AI_PROVIDER`: one of `openai` (schema default), `ollama`, `anthropic`, `claude-cli`, `claude-code` (your own Claude Code, headless), `vibe-cli` (Mistral), `copilot` — `.env.example` ships `ollama` for zero-config local use
- `AI_MODEL`: Model identifier (e.g., `qwen3:8b`, `gpt-4o`)
- `OPENAI_API_KEY`: Your API key (for OpenAI provider)
- `OLLAMA_BASE_URL`: Ollama server URL (default: `http://localhost:11434/v1`)
