# ontology-based-nl-search

Natural-language search over **any** OWL + SHACL ontology, plus natural-language scenario authoring (`NL → OpenSCENARIO .xosc`) with an in-browser esmini preview. The ontology is the single source of truth — it drives per-query prompt retrieval, slot validation, and deterministic query/scene compilation — so the same search engine answers plain-language questions over a knowledge graph in any domain, with no code changes when you swap ontologies.

This repository ships a working reference deployment built on the **ENVITED-X** simulation-asset ontologies from ASCS e.V.'s [Ontology Management Base](https://github.com/ASCS-eV/ontology-management-base) (OMB). In the demo, the indexed assets are [EVES-003](https://github.com/ASCS-eV/EVES/) Simulation Asset packages described by `ENVITED-X:SimulationAsset` metadata and produced with [sl-5-8-asset-tools](https://github.com/openMSL/sl-5-8-asset-tools). Point the engine at a different OWL + SHACL ontology and natural-language search works the same way.

Concretely: a user types a query like _"show me all German highways with 3 lanes"_; an LLM uses the ontology as a translation reference to fill structured search slots (it never writes SPARQL); the slots are validated against the SHACL vocabulary; a deterministic compiler queries the SHACL schema graph to generate verified SPARQL; the query executes against the asset-metadata graph. Because the compiler is deterministic and graph-driven, no prompt injection can produce an arbitrary query.

## Tech Stack

| Layer                   | Technology                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Frontend**            | Vite, React 19, TanStack Router, Tailwind 4                                                                       |
| **API**                 | Hono (SSE streaming)                                                                                              |
| **LLM Integration**     | Vercel AI SDK (OpenAI, Ollama, Anthropic, Claude CLI, vibe-cli/Mistral), GitHub Copilot SDK, headless Claude Code |
| **SPARQL Store (dev)**  | Oxigraph WASM (in-memory, zero setup)                                                                             |
| **SPARQL Store (prod)** | Apache Jena Fuseki (remote endpoint)                                                                              |
| **Ontology Source**     | ontology-management-base, pinned by version + sha256, cached in `.ontology/`                                      |
| **Testing**             | Vitest (unit/integration), Playwright (E2E)                                                                       |
| **Monorepo**            | pnpm workspaces, Turborepo                                                                                        |
| **Quality**             | ESLint, Prettier, Husky, lint-staged, GitHub Actions CI                                                           |

## Quick Start

### 1. Install dependencies

The ontology (OWL + SHACL) is the single source of truth for the whole pipeline.
It is **pinned by version and checksum** in
[`ontology-package.json`](./ontology-package.json) and materialized into a local
`.ontology/` cache on install. Without it the API starts degraded and every
search returns empty results.

```bash
git clone <repo-url>

# `postinstall` checks the Node version, fetches the pinned ontology, and runs
# preflights that report anything missing. All are re-runnable any time:
pnpm install
pnpm run fetch:ontology   # download + verify + extract (idempotent)
pnpm run check:setup      # strict: Node version, ontology, and .env.local
```

Prerequisites are Node (the version in `.nvmrc` / `engines.node`) and the pnpm
version pinned by `packageManager`. The install fails fast and names both
versions if the Node one does not match; if `pnpm` cannot run `node` at all
(standalone pnpm with no Node on `PATH`), install one with
`pnpm env use --global 22` first.

The upstream ontology is [ontology-management-base](https://github.com/ASCS-eV/ontology-management-base),
published on PyPI; its sdist carries the `artifacts/` and `imports/` trees. Only
those are extracted — 11 MB of data instead of a submodule that brings ~900 MB of
upstream history and nested submodules with it. To move to a new ontology
release, edit `version` + `sdist` in the pin and re-run `pnpm run fetch:ontology`.

> **Ontology artifacts vs. asset examples.** The app consumes only the OWL +
> SHACL + JSON-LD context **artifacts** from `ontology-management-base` (the
> pinned ontology package). The sample simulation-asset data under `packages/search/data/`
> is committed fixture data (with OpenLABEL nodes maintained by
> `scripts/generate-openlabel-sample-data.mjs`); equivalent ENVITED-X
> assets are produced from real inputs by the
> [sl-5-8-asset-tools](https://github.com/openMSL/sl-5-8-asset-tools) pipeline,
> and [hd-map-asset-example](https://github.com/ASCS-eV/hd-map-asset-example) is
> one such example asset repository. Those tooling/example repos are **not**
> vendored as submodules — only the ontology definitions are pinned.

### 2. Configure environment

```bash
# Copy the example config
cp .env.example .env.local

# Edit .env.local and set AI_PROVIDER to one of:
# - "ollama"     (default, free local) - requires: ollama pull qwen3:8b
# - "openai"     (requires OPENAI_API_KEY)
# - "anthropic"  (requires ANTHROPIC_API_KEY)
# - "claude-cli" (uses ~/.claude/.credentials.json; run `claude` once to log in)
# - "vibe-cli"   (Mistral; reuses the key the Mistral `vibe` CLI stored)
# - "copilot"    (requires Copilot access; use `copilot login` or a token)
# - "claude-code" (your own `claude`, run headless: your Claude subscription,
#                 Sonnet/Opus included; run `claude` once to sign in)
```

### 3. Start development servers

```bash
# Start all services (API + web + docs)
pnpm dev
```

This command automatically:

- ✅ **Cleans ports** (kills any zombie processes on 3003, 5173, 5174)
- ✅ Starts the API server (port 3003)
- ✅ Starts the web frontend (port 5174)
- ✅ Starts the documentation (port 5173)

**Services will be available at:**

- **API:** http://localhost:3003
- **Web UI:** http://localhost:5174
- **Docs:** http://localhost:5173/docs/

> **First launch?** The web page may show white initially. Press **Ctrl+Shift+R** (hard refresh) to clear the cache.

### Alternative: Start services individually

If you prefer to run services separately or troubleshoot issues:

```bash
# Terminal 1: API only — builds the workspace packages first, which a fresh
# clone needs (the packages resolve to their built output).
pnpm run dev:api

# Terminal 2: web frontend only
pnpm run dev:web

# Terminal 3 (optional): docs
pnpm run --filter @ontology-search/docs dev
```

**Manual port cleanup** if ports are still blocked:

```bash
pnpm run clean:ports                    # Clean every dev-service port
node scripts/clean-ports.mjs --api      # Clean the API's configured port
node scripts/clean-ports.mjs 3003 5174  # Clean specific ports
```

## Architecture

```
User Query ("German highways with 3 lanes")
    │
    ▼
┌─────────────────────────────┐
│  Hono API (SSE)             │
│  POST /api/search/stream    │
└─────────────┬───────────────┘
              │
    ┌─────────▼─────────┐
    │  Prompt Composer   │◄── Static core + per-query SHACL retrieval (TermIndex)
    └─────────┬─────────┘
              │
    ┌─────────▼─────────┐
    │  LLM Agent         │◄── Configurable provider (OpenAI, Ollama, Anthropic, Claude CLI, Claude Code, vibe-cli, Copilot)
    │  NL → SearchSlots  │    Fills structured slots (+ 4 read-only lookups), never writes SPARQL
    └─────────┬─────────┘
              │
    ┌─────────▼─────────┐
    │  Slot Validator    │◄── Fuzzy matching, domain correction, confidence
    └─────────┬─────────┘
              │
    ┌─────────▼─────────┐
    │  SPARQL Compiler   │◄── Graph-driven via schema-queries.ts
    └─────────┬─────────┘
              │
    ┌─────────▼─────────┐
    │  SPARQL Store      │◄── Oxigraph WASM (dev) or Fuseki (prod)
    │  Execute Query     │
    └─────────┬─────────┘
              │
              ▼
     SSE Stream → React UI
```

Schema metadata is discovered from the ontology graph at runtime. `packages/search/src/schema-queries.ts` replaces hardcoded domain metadata by deriving asset domains, cross-domain references, property shape groups, and `CompilerVocab` entries directly from SHACL.

The default sample dataset loads **358 assets** across **5 populated domains**: **165 HD maps**, **70 environment models**, **53 OSI traces**, **50 scenarios**, and **20 surface models**. The ontology registry discovers **~20 domains** overall (most ship shapes without sample instances). Exact counts track the sample TTL files and may shift as they evolve.

## Monorepo Structure

```
apps/
├── api/                  # Hono SSE streaming API (search + authoring + traceability, port 3003)
├── web/                  # Vite + React 19 + TanStack Router frontend (port 5174)
├── lsp-server/           # Standalone ontology GraphQL Language Server
├── docs/                 # VitePress documentation & presentation slides (port 5173)
└── e2e/                  # Playwright E2E tests (app + docs)
packages/
├── core/                 # Config (Zod), logging, errors, RDF/SSE/HTTP primitives
├── slots/                # SearchSlots IR types + JSON Schema 2020-12 wire schema
├── authoring-ir/         # AuthoringIR types, value paths, and wire schema
├── api-types/            # Browser-safe HTTP/SSE contract types
├── graphql-ir/           # Discovered GraphQL schema, slot ↔ GraphQL serializer/parser
├── sparql/               # Oxigraph WASM worker, remote, cached store + SPARQL policy
├── ontology/             # Source resolution, OASIS catalog, domain registry, SHACL validator
├── search/               # Schema queries, TermIndex retrieval, compiler, traceability, service
├── road-catalog/         # Vendored OpenDRIVE road bytes + discovered lane topology
├── authoring-wasm/       # In-process ASAM OpenSCENARIO 1.3 C++/WASM engine
├── authoring/            # AuthoringBackend seam + deterministic IR → .xosc lowering
├── authoring-gate/       # Semantic, residual, and ASAM QC-framework authoring gates
├── scenario-viewer-wasm/ # In-browser esmini WASM scenario playback facade
├── llm/                  # Prompt composer, slot validator, search & authoring LLM agents
├── design-system/        # UI primitives and theme tokens
├── testing/              # Shared test helpers + retrieval/authoring/model eval harnesses
├── eslint-config/        # Shared ESLint flat configuration
└── typescript-config/    # Shared TypeScript configurations
```

## Development

```bash
pnpm dev              # Start all dev servers (API + web + docs)
pnpm run validate     # Full quality gate (typecheck + lint + format + test)
pnpm test             # Unit tests (Vitest)
pnpm run test:e2e     # E2E tests (Playwright)
```

### Troubleshooting

**Build fails with `TS2307: Cannot find module '@ontology-search/…'`?**

- Check that the importing package links it: `packages/<pkg>/node_modules/@ontology-search/<dep>` must exist. If it is missing, run `pnpm install`: it checks `node_modules` against the lockfile and recreates the link. `pnpm run build` alone does not.

**White page in browser?**

- Press **Ctrl+Shift+R** (hard refresh) to clear cache
- Check browser console (F12) for errors
- Verify API is running: `curl http://localhost:3003/health`

**API not starting?**

- Check `.env.local` exists in project root
- For Ollama: ensure `ollama pull qwen3:8b` completed
- For OpenAI: verify `OPENAI_API_KEY` is set
- For Anthropic: verify `ANTHROPIC_API_KEY` is set
- For Claude CLI: run `claude` once to authenticate (token written to `~/.claude/.credentials.json`)
- Check logs for port conflicts (3003, 5174, 5173)

**Search returns no results?**

- Verify SPARQL store loaded: `curl http://localhost:3003/stats` (should show a few hundred assets across 5 populated domains)
- Verify the pinned ontology cache is materialized: run `pnpm run check:setup` (or `pnpm run fetch:ontology` to download and extract `.ontology/`)

See [CONTRIBUTING.md](./CONTRIBUTING.md) for detailed guidelines.

## Configuration

| Variable                    | Description                                                                                                                 | Default                                  |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `SPARQL_MODE`               | `memory` (Oxigraph WASM) or `remote` (Fuseki)                                                                               | `memory`                                 |
| `SPARQL_ENDPOINT`           | Remote SPARQL endpoint URL                                                                                                  | —                                        |
| `AI_PROVIDER`               | LLM provider: `openai`, `ollama`, `anthropic`, `claude-cli`, `claude-code`, `vibe-cli`, `copilot`                           | `openai` (`.env.example` ships `ollama`) |
| `AI_MODEL`                  | Model identifier (see `.env.example` for per-provider model lists)                                                          | `qwen3:8b`                               |
| `OPENAI_API_KEY`            | OpenAI API key (when `AI_PROVIDER=openai`)                                                                                  | —                                        |
| `ANTHROPIC_API_KEY`         | Anthropic API key (when `AI_PROVIDER=anthropic`; `claude-cli` uses OAuth instead)                                           | —                                        |
| `OLLAMA_BASE_URL`           | Ollama server URL                                                                                                           | `http://localhost:11434/v1`              |
| `CLAUDE_CODE_EXECUTABLE`    | Claude Code binary the `claude-code` provider runs (a bare name is resolved on `PATH`)                                      | `claude`                                 |
| `API_KEY`                   | Optional API key; when set, every route except `/health` must present it                                                    | — (open)                                 |
| `API_ALLOW_UNAUTHENTICATED` | Explicit opt-out to run open in production (e.g. behind an authenticating gateway); otherwise production requires `API_KEY` | `false`                                  |
| `CORS_ALLOWED_ORIGINS`      | Comma-separated allowed origins; wildcard `*` is rejected in production                                                     | `*`                                      |
| `RATE_LIMIT_RPS`            | Token-bucket rate limit (requests/sec); `0` disables                                                                        | `0`                                      |
| `ONTOLOGY_ARTIFACTS_PATH`   | Directory of ontology artifacts, overriding the pinned `.ontology/` cache                                                   | — (uses the pin)                         |
| `ONTOLOGY_SOURCES_FILE`     | Sources manifest to use instead of `./ontology-sources.json` (see [Using your own ontology](apps/docs/ontology.md))         | `ontology-sources.json`                  |

### Selecting ontologies

To load and search only some ontologies, copy `ontology-sources.example.json`
to `ontology-sources.json` (gitignored) and add a selection to the source. Use
`domains` to whitelist and `excludeDomains` to blacklist. For example, this
searches OpenLABEL V1-0-0 only:

```json
{
  "sources": [{ "name": "omb-artifacts", "path": ".ontology/artifacts", "domains": ["openlabel"] }]
}
```

Ontologies left out are not loaded into the schema graph, the LLM prompt or
the results. Restart the API to apply a change. See
[Selecting ontologies](./apps/docs/ontology.md#selecting-ontologies) for the
details.

## License

Licensed under the Apache License 2.0 — see [LICENSE](./LICENSE).
