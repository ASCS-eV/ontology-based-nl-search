# System Architecture

## Pipeline Overview

The system converts natural language into deterministic, ontology-grounded outputs across two symmetric paths: **NL → SPARQL search** (`SearchSlots`) and **NL → OpenSCENARIO `.xosc` authoring** (`AuthoringIR`). Both follow one core invariant: **the LLM fills structured IR slots — it never writes SPARQL or `.xosc` XML**. Compiler metadata is derived from the schema graph via `schema-queries.ts` and `property-paths.ts`, which build a `CompilerVocab` with property/domain mappings, shape groups, per-path keys, and Range2D properties.

Alongside compilation, `reference-index.ts` walks the SHACL shapes graph at warmup to derive declared `(sourceClass, predicatePath, targetClass)` reference signatures (never pre-scanning instance data; candidate edges are probed live when needed), and `metadata-index.ts` snapshots per-asset shape-group facets and per-domain aggregates. Together they back per-row predicate-chain breadcrumbs, the multi-hop `/traceability` lineage endpoint, and the `/metadata/{asset,aggregate}` facet endpoints.

```mermaid
graph TD
    Q["🗣️ User Query<br/>(any language)"] --> PC["Prompt Composer<br/>(static core + retrieved SHACL)"]
    PC --> LLM["LLM Agent<br/>(submit_slots + 4 lookups)"]
    LLM -.->|"lookup"| SG
    LLM --> SV["Slot Validator"]
    SV --> SC["SPARQL Compiler"]
    SC --> OX["Oxigraph Store"]
    OX --> RES["📊 Results + Meta"]

    subgraph "Schema Layer"
      SG["Schema Graph<br/>‹urn:graph:schema›"] --> SQ["Schema Queries + TermIndex"]
      SQ --> PC
      SQ --> SV
      SQ --> SC
    end

    style Q fill:#f0f9ff,stroke:#3b82f6
    style LLM fill:#848ab7,stroke:#5a6f9f,color:#fff
    style SV fill:#fef3c7,stroke:#f59e0b
    style SC fill:#dcfce7,stroke:#22c55e
    style OX fill:#dbeafe,stroke:#3b82f6
    style SG fill:#dbeafe,stroke:#3b82f6
```

## Module Boundaries

The application is a **pnpm monorepo** with Turborepo orchestration and a CI-enforced acyclic layer graph (`pnpm run check:layers`). Each package has a single responsibility and strictly downward dependencies:

```mermaid
graph TD
    subgraph "Apps"
      API["api<br/>(Hono SSE)"]
      WEB["web<br/>(Vite + React 19)"]
      LSP["lsp-server<br/>(GraphQL LSP)"]
      DOCS["docs<br/>(VitePress)"]
    end

    subgraph "Packages"
      LLM["llm<br/>(Search + Authoring Agents)"]
      SEARCH["search<br/>(TermIndex + Compiler + Lineage)"]
      AUTH["authoring + authoring-gate<br/>+ authoring-wasm + road-catalog"]
      IR["slots + authoring-ir<br/>+ graphql-ir + api-types"]
      SPARQL["sparql<br/>(Oxigraph Worker + Remote)"]
      ONT["ontology<br/>(Sources + Registry + SHACL)"]
      CORE["core<br/>(Config + Logging + RDF/SSE)"]
    end

    API --> LLM
    API --> SEARCH
    API --> AUTH
    LLM --> SEARCH
    LLM --> AUTH
    SEARCH --> SPARQL
    SEARCH --> ONT
    AUTH --> SPARQL
    AUTH --> ONT
    LSP --> IR
    WEB --> IR
    SPARQL --> CORE
    ONT --> CORE

    style API fill:#dbeafe,stroke:#3b82f6
    style WEB fill:#dbeafe,stroke:#3b82f6
    style LLM fill:#848ab7,stroke:#5a6f9f,color:#fff
    style SEARCH fill:#dcfce7,stroke:#22c55e
    style AUTH fill:#fef3c7,stroke:#f59e0b
    style CORE fill:#f3f4f6,stroke:#d1d5db
```

### Package Responsibilities

| Workspace                               | Role                                                                                             |
| --------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `@ontology-search/core`                 | Zod-validated config, structured JSON logger, typed errors, RDF/SSE/HTTP primitives, LRU cache   |
| `@ontology-search/slots`                | `SearchSlots` IR types and JSON Schema 2020-12 wire schema                                       |
| `@ontology-search/authoring-ir`         | `AuthoringIR` types, value-path grammar (`irValueAt`), assumptions, and Zod wire schema          |
| `@ontology-search/api-types`            | Browser-safe HTTP/SSE wire contracts shared by `api` and `web`                                   |
| `@ontology-search/graphql-ir`           | Discovered GraphQL schema builder and slot ↔ GraphQL serializer/parser                           |
| `@ontology-search/sparql`               | Oxigraph WASM worker (`WorkerOxigraphStore`), remote SPARQL client, LRU cache, SPARQL policy     |
| `@ontology-search/ontology`             | Ontology source resolution (`sources.ts`), OASIS XML catalog, domain registry, SHACL validator   |
| `@ontology-search/search`               | Schema loader, `TermIndex` hybrid retrieval, `property-paths.ts`, compiler, traceability, facets |
| `@ontology-search/road-catalog`         | Vendored OpenDRIVE road bytes and discovered lane topology                                       |
| `@ontology-search/authoring-wasm`       | In-process ASAM OpenSCENARIO 1.3 C++/WASM validation & writer engine                             |
| `@ontology-search/authoring`            | `AuthoringBackend` seam and deterministic `AuthoringIR` → `.xosc` lowering (`loweringDefaults`)  |
| `@ontology-search/authoring-gate`       | Semantic, residual, and ASAM QC-framework (`.xqar` / bundle UID) authoring gates                 |
| `@ontology-search/scenario-viewer-wasm` | In-browser esmini WASM scenario playback facade                                                  |
| `@ontology-search/llm`                  | Prompt composer, slot validator, search & authoring agents (Vercel, Copilot, Claude Code)        |
| `@ontology-search/design-system`        | UI primitives and theme tokens                                                                   |
| `@ontology-search/testing`              | Shared test helpers plus retrieval, authoring, and local model evaluation harnesses              |
| `@ontology-search/api`                  | Hono SSE server (`/search/*`, `/author/*`, `/traceability`, `/metadata/*`, `/vocabulary`, etc.)  |
| `@ontology-search/web`                  | Vite + React 19 + TanStack Router frontend (search, GraphQL refine, lineage, authoring, esmini)  |
| `@ontology-search/lsp-server`           | Standalone ontology GraphQL Language Server                                                      |
| `@ontology-search/e2e`                  | Playwright end-to-end tests (live app smoke, mocked search/authoring UI, docs/slides)            |
| `@ontology-search/docs`                 | VitePress documentation and presentation decks                                                   |

### Dependency Rules

Packages follow a strict layered dependency direction — no circular dependencies allowed:

```mermaid
graph BT
    CORE["core<br/>(zero deps)"]
    SPARQL["sparql"] --> CORE
    ONT["ontology"] --> CORE
    SEARCH["search"] --> CORE
    SEARCH --> SPARQL
    SEARCH --> ONT
    LLM["llm"] --> CORE
    LLM --> ONT
    LLM --> SEARCH

    style CORE fill:#f3f4f6,stroke:#d1d5db
    style SPARQL fill:#dbeafe,stroke:#3b82f6
    style ONT fill:#dcfce7,stroke:#22c55e
    style SEARCH fill:#dcfce7,stroke:#22c55e
    style LLM fill:#848ab7,stroke:#5a6f9f,color:#fff
```

- **`core`** has zero workspace dependencies — it is the shared foundation
- **`sparql`** and **`ontology`** depend only on `core`
- **`search`** depends on `core`, `sparql`, and `ontology`
- **`llm`** depends on `core`, `ontology`, and `search`
- **Apps** (`api`, `web`) compose packages — packages never depend on apps
- **`testing`** provides shared test utilities — not used in production code

## Ontology-Agnostic Design

The system is designed to work with **any set of OWL + SHACL ontologies** — no hardcoded domain names, predicates, or class IRIs exist in production code. All structure is discovered at runtime from the schema graph.

### Graph-Driven Discovery

| Component           | What It Discovers                  | Source                               |
| ------------------- | ---------------------------------- | ------------------------------------ |
| **Domain Registry** | Asset types (hdmap, scenario, ...) | `rdfs:subClassOf` + `sh:targetClass` |
| **Property Paths**  | Predicate chains (asset → leaf)    | `sh:property` / `sh:node` traversal  |
| **Schema Queries**  | Shape groups, cross-domain refs    | SPARQL against `<urn:graph:schema>`  |

### Retrieved Schema Context + Bounded Lookup Tools

Each query pairs a byte-stable static prompt core with the SHACL fragments retrieved from the schema-only `TermIndex` for that query. The agent commits via `submit_slots` and may invoke up to four optional read-only lookup tools (`find_terms`, `describe_shape`, `list_values`, `probe_data`) when a term falls outside the retrieved fragment budget.

See: [Generic Design](/generic-design) and [Agent Tools](/agent-tools) for details.

## Data Flow (Swim Lane)

### Request Phase

```mermaid
sequenceDiagram
    participant U as User
    participant R as API (SSE)
    participant S as SearchService
    participant PB as Prompt Builder
    participant L as LLM Agent

    U->>R: POST /api/search/stream
    R->>S: searchNl(query)
    R-->>U: event: status (interpreting)

    S->>PB: buildSystemPrompt(vocabulary)
    PB-->>S: system prompt (auto-generated)
    S->>L: generateStructuredSearch(query, prompt)
    L->>L: LLM calls submit_slots tool
    L-->>S: { interpretation, gaps, slots }
```

### Execution Phase

```mermaid
sequenceDiagram
    participant U as User
    participant R as API (SSE)
    participant S as SearchService
    participant V as Slot Validator
    participant C as Compiler
    participant DB as Oxigraph

    S->>V: correctFilters(filters, vocabulary)
    V-->>S: corrected filters
    S->>V: correctDomains(domains, filters, ranges, vocabulary)
    V-->>S: corrected domains
    R-->>U: event: interpretation

    S->>C: compileSlots(validatedSlots)
    C-->>S: SPARQL query
    R-->>U: event: sparql

    S->>DB: store.query(sparql)
    DB-->>S: bindings[]
    R-->>U: event: results

    S->>V: validateSlots(response, vocabulary)
    V-->>S: validated response (recomputed confidence)
    R-->>U: event: gaps + meta + done
```

## Security Model

The system is designed with defense-in-depth — no single layer failure can produce arbitrary queries:

::: info LLM Never Writes SPARQL
The agent fills structured slots via a single tool (`submit_slots`). The compiler generates SPARQL deterministically. No prompt injection can produce arbitrary queries.
:::

::: warning Slot Validation
Every filter value is validated against `sh:in` vocabulary from the ontology. Unknown values are rejected or fuzzy-matched to the nearest valid term. Domain mismatches are corrected automatically.
:::

::: tip Zod Validation
All API inputs are validated with Zod schemas. Configuration is validated at startup. No untyped data flows through the system.
:::

::: warning HTTP Boundary & Auth
The API enforces a CORS allowlist (wildcard `*` is rejected in production), a request-body / query-length cap, and an optional token-bucket rate limiter. Authentication is an optional API key (`API_KEY`) on every route except `/health`; in production the server refuses to start unless a key is set **or** `API_ALLOW_UNAUTHENTICATED=true` is set explicitly (e.g. behind a gateway that authenticates upstream). See [`SECURITY.md`](https://github.com/ASCS-eV/ontology-based-nl-search/blob/main/SECURITY.md).
:::
