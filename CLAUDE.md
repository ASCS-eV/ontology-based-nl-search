# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Ontology-agnostic natural-language search over OWL + SHACL knowledge graphs (demonstrated on ENVITED-X simulation assets) plus natural-language scenario authoring (`NL → OpenSCENARIO .xosc`) with a live in-browser esmini preview. In search, an LLM fills structured `SearchSlots` (never writes SPARQL); a deterministic compiler generates SPARQL from those slots; Oxigraph executes the query. In authoring, an LLM fills a typed `AuthoringIR` (never writes `.xosc` XML); semantic, structural (WASM), and residual gates validate and lower it deterministically. The ontology (OWL + SHACL) is the single source of truth for prompt retrieval, slot validation, and query/scene compilation.

## Commands

```bash
pnpm install                        # Install all dependencies
pnpm dev                            # Start API (:3003) + web (:5174) + docs (:5173)
pnpm run validate                   # Full quality gate: typecheck + lint + format + tests
pnpm test                           # Unit tests (Vitest, all packages)
pnpm run test:e2e                   # E2E tests (Playwright)
pnpm run check-types                # TypeScript type checking only
pnpm run lint                       # ESLint only
pnpm run format:check               # Prettier check only
pnpm run build                      # Production build (all packages)
```

### Running a single package or test

```bash
pnpm --filter @ontology-search/search test          # Tests for one package
pnpm --filter @ontology-search/api dev:clean         # Dev server for one app
npx vitest run packages/search/src/__tests__/compiler.test.ts  # Single test file
```

### Ontology + submodules

Ontology files come from [ontology-management-base](https://github.com/ASCS-eV/ontology-management-base)
(OMB), pinned by version + sha256 in `ontology-package.json` and materialized
into the gitignored `.ontology/` cache. `pnpm install` does it; if ontology data
is missing:

```bash
pnpm run fetch:ontology     # download + verify + extract (idempotent)
pnpm run check:setup        # strict: fails if the pin or the shapes are missing
```

Bumping the ontology = edit `version` + `sdist.sha256` in `ontology-package.json`,
re-run the fetch, review the behaviour diff. The other submodules
(`openscenario-api`, `esmini`, `asam-openx-assets`) are unaffected and still need
`git submodule update --init`.

## Architecture

**pnpm monorepo** with Turborepo. Strict layered dependencies — no cycles allowed:

```
core (zero deps) <-- sparql, ontology <-- search <-- llm <-- api (app)
                                                              web (app, frontend only)
```

### Key pipeline (search flow)

1. **Schema loading** (startup) — `schema-loader.ts` loads the pinned OWL + SHACL files into the `<urn:graph:schema>` named graph and indexes them into the schema-only `TermIndex`
2. **Prompt composition** — `prompt-composer.ts` pairs a byte-stable static core with per-query retrieved SHACL fragments (`TermIndex` hybrid retrieval)
3. **LLM interpretation** — Agent calls `submit_slots` (plus up to 4 optional read-only schema-lookup tools) producing `SearchSlots` (domains, filters, ranges, references, gaps)
4. **Slot validation** — `slot-validator.ts` fuzzy-matches filter values against `sh:in` vocabulary, validates against SHACL, and corrects domains via property→domain map
5. **SPARQL compilation** — `compiler.ts` generates deterministic SPARQL using `CompilerVocab` from `schema-queries.ts` and `property-paths.ts`
6. **Execution** — Oxigraph WASM worker (dev) or Fuseki (prod) runs the query
7. **SSE streaming** — Results and validated slots stream as Server-Sent Events to the React UI

### Critical invariant

The LLM never writes SPARQL (and in authoring never writes `.xosc` XML). It fills structured IR slots via a forced tool call. The compiler and lowering are deterministic — same IR always produces the same output. This is the security model: no prompt injection can produce arbitrary queries or artifacts.

### Package workspace names

| Directory                       | Workspace name                          | Role                                                                |
| ------------------------------- | --------------------------------------- | ------------------------------------------------------------------- |
| `packages/core`                 | `@ontology-search/core`                 | Config (Zod), logging, errors, RDF/SSE/HTTP primitives              |
| `packages/slots`                | `@ontology-search/slots`                | SearchSlots IR types, Zod wire schema (JSON Schema 2020-12)         |
| `packages/authoring-ir`         | `@ontology-search/authoring-ir`         | AuthoringIR types, value paths, Zod wire schema                     |
| `packages/api-types`            | `@ontology-search/api-types`            | Browser-safe HTTP/SSE contract types                                |
| `packages/graphql-ir`           | `@ontology-search/graphql-ir`           | Discovered GraphQL schema, slot ↔ GraphQL serializer/parser         |
| `packages/sparql`               | `@ontology-search/sparql`               | Oxigraph WASM worker + remote store + LRU cache + SPARQL policy     |
| `packages/ontology`             | `@ontology-search/ontology`             | Source resolution, OASIS catalog, domain registry, SHACL validator  |
| `packages/search`               | `@ontology-search/search`               | Schema queries, `TermIndex` retrieval, compiler, traceability, APIs |
| `packages/road-catalog`         | `@ontology-search/road-catalog`         | Vendored OpenDRIVE road bytes + discovered lane topology            |
| `packages/authoring-wasm`       | `@ontology-search/authoring-wasm`       | In-process ASAM OpenSCENARIO 1.3 C++/WASM engine                    |
| `packages/authoring`            | `@ontology-search/authoring`            | AuthoringBackend seam + deterministic IR → `.xosc` lowering         |
| `packages/authoring-gate`       | `@ontology-search/authoring-gate`       | Semantic, residual, and ASAM QC-framework authoring gates           |
| `packages/scenario-viewer-wasm` | `@ontology-search/scenario-viewer-wasm` | In-browser esmini WASM scenario playback facade                     |
| `packages/llm`                  | `@ontology-search/llm`                  | Prompt composer, slot/scene agents (Vercel, Copilot, Claude Code)   |
| `packages/design-system`        | `@ontology-search/design-system`        | UI primitives and theme tokens                                      |
| `packages/testing`              | `@ontology-search/testing`              | Shared test helpers, retrieval/authoring/model eval harnesses       |
| `packages/eslint-config`        | `@ontology-search/eslint-config`        | Shared ESLint flat configuration                                    |
| `packages/typescript-config`    | `@ontology-search/typescript-config`    | Shared TypeScript configurations                                    |
| `apps/api`                      | `@ontology-search/api`                  | Hono SSE API server (search + authoring + traceability)             |
| `apps/web`                      | `@ontology-search/web`                  | Vite + React 19 + TanStack Router frontend                          |
| `apps/lsp-server`               | `@ontology-search/lsp-server`           | Standalone ontology GraphQL Language Server                         |
| `apps/e2e`                      | `@ontology-search/e2e`                  | Playwright E2E tests (app + docs)                                   |
| `apps/docs`                     | `@ontology-search/docs`                 | VitePress documentation & presentation slides                       |

## Conventions

- **Commits**: Conventional Commits format, signed (`git commit -s -S`). Enforced by commitlint hook. Never add AI co-author attribution.
- **Pre-commit hook**: runs `lint-staged` (ESLint fix + Prettier on staged files). Does NOT run tests or type-checking — run `pnpm run validate` before pushing.
- **TypeScript**: strict mode, `noUncheckedIndexedAccess` enabled, target ES2022, module NodeNext.
- **Imports**: sorted by `eslint-plugin-simple-import-sort` (auto-fixed on commit).
- **No `console.log`**: use `console.warn`/`console.error`, or the structured logger from `@ontology-search/core`.
- **No `any`**: `@typescript-eslint/no-explicit-any` is a warning.
- **Environment**: Node >= 22. Config via `.env.local` (copied from `.env.example`). Validated by Zod at startup.
- **Schema metadata is graph-driven**: `schema-queries.ts` discovers domains, properties, and shape groups from SHACL at runtime — do not hardcode domain metadata.
- **Ontology-name budget is monotonically decreasing**: every change must **reduce, not increase**, the number of ontology-specific identifiers (domain names, prefixes, predicate names, class names, full IRIs of any specific ontology) in production source files. Tests may name real properties to assert behavior, but production code paths and policy gates must not. When a fix tempts you to add a new literal like `'envited-x:hasFoo'` or `'gaia-x4plcaad'`, prefer SHACL discovery / `VALUES` / full-IRI alternatives even if they take more lines.

## Token Efficiency Policy

Canonical version: `AGENTS.md` (repo root) — mirrored here so this applies
even if only `CLAUDE.md` is loaded. Keep both copies in sync.

- **Model tiering** — use the smallest model capable of the task: lightweight/
  fast models for exploration, mechanical edits, and running tests/lint/build;
  escalate to a higher-capability model only for cross-package architecture
  work, ontology/standards-compliance reasoning, or changes touching the
  invariants documented above (module layering, the ontology-name budget, the
  deterministic-compiler guarantee).
- **Parallel, batched tool calls** — batch independent reads/searches/edits
  into one round instead of issuing them sequentially.
- **Targeted reads** — read only the relevant line ranges of large files;
  don't dump whole files into context when a section will do.
- **Scoped validation** — run tests/lint/typecheck scoped to the affected
  package(s) (`pnpm --filter <pkg>`) while iterating; run the full
  `pnpm run validate` once per work cycle before finishing, not after every
  edit.
- **Sub-agent delegation** — delegate exploratory, repetitive, or read-only
  work to lightweight sub-agents/background tasks so the primary context
  stays focused on decision-relevant material.
- **Cached reference data** — reuse the pinned `.ontology/` cache instead of
  re-fetching ontology data per session.
- **Minimal blast radius** — keep changes scoped to the packages required by
  the task, respecting the module layering above; don't touch unrelated
  layers speculatively.

This applies identically to GitHub Copilot CLI, Claude Code, Codex, and any
other AI coding agent operating in this repository.

## End-to-End Verification (Playwright)

Mirrored from `AGENTS.md`. Run Playwright E2E tests before cutting a release
and whenever changes touch HTTP/SSE routes, the web UI, routing, or
startup/shutdown lifecycles:

1. **Build workspace packages first** (`pnpm run build`) — the API and web dev
   servers import workspace libraries through their built `dist` output.
2. **Ensure Chromium is installed** (one-time per machine):
   `pnpm --filter @ontology-search/e2e exec playwright install chromium`
3. **Run the app E2E suite:**
   - Default ports (`3003` / `5174`): `pnpm run test:e2e`
   - Isolated ports (when `3003` or `5174` is already in use by another dev
     server): set `API_PORT` and `WEB_PORT`, e.g.
     `API_PORT=3099 WEB_PORT=5199 pnpm --filter @ontology-search/e2e test:e2e`
4. **Run the docs E2E suite** when docs or slides change:
   `pnpm --filter @ontology-search/e2e test:docs`

## Code Quality Criteria

This repository has 31 reviewable quality criteria (constants, architecture,
code health, concurrency, testing, security, process, standards compliance).
They live in
**[`CONTRIBUTING.md` § Code Quality Criteria](./CONTRIBUTING.md#code-quality-criteria)**
and are the canonical contract for any code change.

When generating or modifying code, read those criteria first and uphold them
strictly. Several have static CI gates (`check:layers`, `repo-policy.test.ts`,
`check-citations.mjs`); the rest are review-checklist rules.

- **Never introduce a new violation** of a criterion in unrelated code. If
  you spot one and cannot fix it within the current task's scope, surface it
  rather than bundling.
- **Every fix carries a regression test** that would have failed before the
  fix (criterion #30). No test = no fix.
- **Adhere to and reference each interface's standard** (criterion #31). The
  full normative specs are in `docs/specs/references/`; cite them inline with a
  `[TAG] §x` comment when you add or change a function/parameter schema,
  API/wire field, query, data, or ontology interface. The slot IR is held to
  JSON Schema 2020-12. See `apps/docs/standards-audit.md`.

## Working with local scratch

`.playground/` (gitignored) is a per-developer scratch area for transient
working state — audits, refactor plans, exploration notes. The user may
maintain a refactor plan there and ask you to "continue the refactor" or
"pick up the next task." If a `.playground/` directory exists in the working
tree, follow its conventions (typically: one task per file, lowest-numbered
unblocked task next, one task per branch/PR, do not auto-chain). The plan is
intentionally not tracked: it shrinks as tasks land in main, and only the
resulting code change is part of repo history.
