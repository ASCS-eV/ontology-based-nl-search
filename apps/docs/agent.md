# Agent Design

Constrained slot-filling agent. The LLM **never writes SPARQL** — it fills structured
slots via a single forced **submission** tool, and may first call a few **read-only
lookup** tools when the retrieved context doesn't cover a term. A deterministic compiler
turns the submitted slots into SPARQL.

See the **[Agent Tools](/agent-tools)** catalog for the full tool contract (arguments,
purpose, and how each tool is defined once and wrapped for both SDKs).

## Tool Architecture

The agent exposes **one submission tool** (`submit_slots`) plus **four read-only lookup
tools** (`find_terms`, `describe_shape`, `list_values`, `probe_data`). `submit_slots` is the
**only** path that produces a search — lookups are optional, bounded by `LLM_MAX_AGENT_STEPS`,
and never emit a query themselves. The typical query is answered in **one round-trip**: the
LLM receives the retrieved SHACL context in its prompt and calls `submit_slots` directly.

```mermaid
sequenceDiagram
    participant U as User
    participant L as LLM Agent
    participant LK as lookup tools (read-only, optional)
    participant SS as submit_slots (forced submission)
    participant V as Validator + Compiler

    U->>L: Query + system prompt (retrieved SHACL)
    opt term not covered by context
        L->>LK: find_terms / describe_shape / list_values / probe_data
        LK-->>L: compact schema/data facts
    end
    L->>SS: submit_slots({ slots, interpretation, gaps })
    SS-->>V: Validated SearchSlots →<br/>SPARQL → Results
```

### submit_slots Schema

```typescript
submit_slots({
  slots: {
    domains: string[],                                       // Asset types to search
    filters: Record<string, string | string[]>,              // Enum filters (any sh:in property,
                                                              //   including country / region /
                                                              //   license — all keyed by the
                                                              //   property key, no special-case
                                                              //   `location` or `license` slots)
    ranges: Record<string, { min?: number; max?: number }>,  // Numeric ranges
    references?: Reference | Reference[]                     // Cross-domain JOIN(s) to other
                                                              //   asset classes (SHACL-discovered).
                                                              //   An array is AND-combined; each
                                                              //   Reference may nest its own
                                                              //   `references` to express a chain.
  },
  interpretation: string,                                    // Human-readable summary
  gaps: [{ term, reason, suggestions? }]                     // Unresolvable terms; suggestions
                                                              //   come from tokenised match
                                                              //   against the real vocabulary
})

// A cross-domain reference, recursive so it can express a chain.
type Reference = { domain: string; label?: string; references?: Reference[] }
```

Slot shape: there are no top-level `location` or `license` objects — both flow through `filters` keyed by the property key — the SHACL leaf local name (e.g. `country`, `region`, `license`), or a qualified key (`dataRate__value`) where a domain reaches one local name through several paths ([ADR 0009](https://github.com/ASCS-eV/ontology-based-nl-search/blob/main/docs/adr/0009-per-path-property-keys.md)). The `references` slot is a **list** of cross-domain JOINs whose targets are SHACL-discovered asset classes; entries are **AND-combined** (the asset must reference all of them). Each entry may **nest** its own `references` to express a chain — "scenarios derived from traces with maps" → `[{ domain: 'ositrace', references: [{ domain: 'hdmap' }] }]` (scenario → trace → map), as opposed to flat siblings `[{ ositrace }, { hdmap }]` (scenario → trace AND scenario → map). A single object is still accepted and normalized to a one-element list.

### Forced tool choice

The agent runs with `toolChoice: 'required'` (Vercel AI SDK) — every step **must** be a
tool call, so prose-only turns are impossible — and stops the moment a `submit_slots` call
is accepted (`stopWhen: [isStepCount(maxSteps), hasAcceptedSubmission('submit_slots')]`).
A call whose arguments the schema rejects does not stop the loop: the SDK returns the
validation error to the model as that call's result, and the model corrects it on the
next step. The final step of the budget offers `submit_slots` alone, so a model that keeps
exploring still ends in a submission. The scene-authoring agent stops on an accepted
`submit_scene` the same way. The Copilot SDK adapter mirrors the tool set via
`availableTools` (`[...lookupTools, 'submit_slots']`). Both adapters read this constraint
from the shared `AgentPolicy` module, so they can never diverge. A step budget spent
without an accepted `submit_slots` call degrades to a deterministic fallback.

## Architecture: SDK Adapter Pattern

Both tool-calling adapters share a single policy and context layer (the Claude Code
adapter reads the same policy for its model and retrieval budgets; see Provider Flexibility):

```
┌─────────────────────────────────┐
│  agent-policy.ts                │  ← Single source of truth
│  (forcedTool, temperature,      │     (tool choice, reasoning, steps)
│   thinking, reasoningEffort,    │
│   maxSteps, model)              │
├─────────────────────────────────┤
│  agent-context.ts               │  ← Shared caching
│  (system prompt, vocabulary,    │     (deduplicated across adapters)
│   SparqlStore)                  │
├────────────────┬────────────────┤
│ Vercel Adapter │ Copilot Adapter│  ← SDK-specific transport only
│ (index.ts)     │ (copilot-      │
│                │  agent.ts)     │
├────────────────┴────────────────┤
│  run-slot-pipeline.ts           │  ← Shared post-LLM pipeline
│  (validation + SPARQL compile)  │
└─────────────────────────────────┘
```

A contract test (`agent-policy-contract.test.ts`) pins that both adapters:

- Register **exactly** the policy tool set — the lookup tools plus `submit_slots`, and
  nothing else (`[...policy.lookupTools, policy.forcedTool]`)
- Expose `submit_slots` as the **only** submission tool (exactly one)
- Use the policy's temperature, model, and forced tool choice

## Context Engineering

The prompt composer pairs a **byte-stable static core** (cacheable across queries) with **per-query retrieved SHACL fragments** from the schema-only `TermIndex`. The LLM reads minimal native Turtle fragments directly:

```mermaid
graph TD
    SHACL["Schema Graph<br/>(all domains)"] --> TI["TermIndex<br/>(hybrid retrieval)"]
    TI --> PC["Prompt Composer"]
    PC --> S1["Static Core (cached)"]
    PC --> S2["Retrieved SHACL Fragments"]
    PC --> S3["Slot & Reference Rules"]

    style SHACL fill:#dcfce7,stroke:#22c55e
    style TI fill:#fef3c7,stroke:#f59e0b
    style PC fill:#dbeafe,stroke:#3b82f6
```

### Why raw SHACL in the prompt

The LLM natively understands SHACL constraint vocabulary:

- **`sh:in (...)`** — allowed values → synonym resolution
- **`sh:pattern`** — format constraints (ISO codes, etc.)
- **`sh:datatype xsd:integer`** → range queries
- **`sh:description`** — semantic context for disambiguation

## Post-LLM Validation

Three corrections run after the LLM submits slots:

```mermaid
graph TD
    RAW["LLM Output"] --> FC["Filter Correction<br/>(fuzzy match)"]
    FC --> DC["Domain Correction<br/>(property→domain map)"]
    DC --> CC["Confidence Recompute"]
    CC --> OUT["Validated Slots"]

    style FC fill:#dcfce7,stroke:#22c55e
    style DC fill:#fef3c7,stroke:#f59e0b
    style CC fill:#dbeafe,stroke:#3b82f6
```

| Correction     | Logic                                                          | Example                                 |
| -------------- | -------------------------------------------------------------- | --------------------------------------- |
| **Filter**     | Exact → case-insensitive → substring → edit-distance ≤ 4 → gap | `"motoway"` → `"motorway"`              |
| **Domain**     | Property→domain map; add missing, keep valid                   | `scenario` + `roadTypes` → adds `hdmap` |
| **Confidence** | Recompute from match quality, not LLM self-assessment          | Exact = high, fuzzy = medium            |

The shapes' Turtle is part of the prompt, so the model often echoes an IRI-valued enum member as a prefixed name (`openlabel:RoadTypeMotorway`). Such a value is resolved through the prefixes the loaded ontology declares ([TURTLE] §2.4): the prefix selects the vocabulary, so two vocabularies that share a local name are never confused. A value is resolved only when exactly one member qualifies: a prefix that two loaded vocabularies bind to namespaces that both hold the local name, or an undeclared prefix whose local name several members carry, resolves to nothing. A prefixed name that does not resolve is never edit-distance-matched against another vocabulary's local name.

## Provider Flexibility

| Provider           | SDK                       | Use Case                                                   |
| ------------------ | ------------------------- | ---------------------------------------------------------- |
| **GitHub Copilot** | `@github/copilot-sdk`     | Enterprise, GitHub-integrated                              |
| **OpenAI**         | Vercel AI SDK             | Cloud, highest quality                                     |
| **Anthropic**      | `@ai-sdk/anthropic`       | Direct Claude API access                                   |
| **claude-cli**     | `@ai-sdk/anthropic` + CLI | Reuses the local `claude` CLI's OAuth session (no API key) |
| **claude-code**    | headless `claude` binary  | Your own Claude Code and Claude subscription — Sonnet/Opus |
| **vibe-cli**       | `@ai-sdk/openai`-compat   | Routes through the local `vibe` CLI (Mistral models)       |
| **Ollama**         | Vercel AI SDK             | Local, privacy-first                                       |

All providers share the same validation pipeline. Selected via the `AI_PROVIDER` env var; the model is selected by `AI_MODEL`.

### Claude Code: your subscription, through Claude Code itself

`AI_PROVIDER=claude-code` runs the user's own, unmodified `claude` binary headless for every
request (`src/claude-code-cli.ts`). The app holds no credential: Claude Code signs itself in,
so any model the user's Claude plan includes works — Sonnet and Opus included, which the
Anthropic API refuses to the bare subscription token outside Claude Code. This follows
Anthropic's rule for subscription sign-in: it is meant for Claude Code itself, and apps may not
"collect, store, or intermediate Claude.ai credentials or session tokens"
([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)). It is meant for
individual local use; a shared or hosted deployment should use `AI_PROVIDER=anthropic` with an
API key.

A query is untrusted input, so the session it runs in has nothing to act with:
`--safe-mode` (no CLAUDE.md, hooks, plugins or MCP servers), `--tools ""` (no built-in tools),
`--strict-mcp-config`, `--permission-prompts none`, `--no-session-persistence`, in a fresh empty
directory. The app's own credentials are withheld from the child; `ANTHROPIC_API_KEY` in
particular would switch it from the subscription to API billing. The model's only output is
the `--json-schema` structured output, which the adapter validates against the same
`slotSubmissionSchema` (or `sceneSubmissionSchema`) before the shared pipeline sees it.

Trade-offs: one turn and **no lookup tools** — the CLI offers extra tools only through an MCP
server, and bridging it to the in-process store is separate work; the retrieved schema context
in the prompt carries the query. Each request starts a process (~0.4 s with
`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, which the runner sets) and a larger model, so a
search takes ~10–20 s. Startup verification runs `claude auth status` — no model call.

### Tuning knobs

| Env var               | Default | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LLM_TEMPERATURE`     | unset   | Opt-in override; no sampling parameter is sent by default. Anthropic removed `temperature` in the Claude 4.7 generation, so later models — including the default `claude-sonnet-5` — reject it ([`/v1/messages` § Request](https://platform.claude.com/docs/en/api/messages)). Determinism comes from the single-tool submission and the deterministic compiler, not from greedy decoding. Set it only for a provider/model that still accepts sampling parameters. |
| `LLM_THINKING`        | `off`   | Anthropic reasoning mode: `off`, `adaptive`, or a positive token budget. The two on-modes are not interchangeable and the wrong one is a hard 400: `adaptive` needs Claude 4.6+, while a fixed budget was removed in the 4.7 generation and works only on older models. claude-cli/anthropic only; Copilot reasons via `AUTHORING_REASONING_EFFORT`.                                                                                                                |
| `LLM_MAX_AGENT_STEPS` | `3`     | Hard cap on tool-call rounds. With `toolChoice` forcing `submit_slots`, the typical query needs 1 step.                                                                                                                                                                                                                                                                                                                                                             |

Reasoning mode by provider: Mistral uses the `magistral-*` family, OpenAI uses the `o`-series model names (`o1`, `o4-mini`), Anthropic exposes a typed `thinking` block — `LLM_THINKING` is the only var that surfaces it explicitly. Model-id spelling is provider-specific and is passed through verbatim: Copilot uses dots (`claude-haiku-4.5`), the Anthropic Messages API uses hyphens (`claude-haiku-4-5`) and returns a 400 naming the model for the dotted form.

### Copilot reasoning is minimised for slot-filling

Slot-filling is deterministic extraction (validated downstream by the SHACL gate), so the
Copilot SDK adapter asks for the **least reasoning** the model offers — for **every** Copilot
model, not an allowlist. What it sends is decided from what the runtime _advertises_ for the
model (`listModels()` → `supportedReasoningEfforts`), never from the model id: `'none'` where
advertised, otherwise the model's weakest advertised level (`'low'`), nothing for a model
without the capability, and no `'none'` at all when the listing is unavailable. See
`reasoning-effort.ts` and the _Copilot SDK compatibility_ section of `packages/llm/README.md`.

Why not simply send `'none'`, or leave the knob unset:

- **`'none'` is not accepted everywhere.** On the SDK-bundled runtime (1.0.85) it is a provider
  400 for `claude-sonnet-5.5`, `claude-opus-5.5`, `grok-4.6`, `mai-code-1.1-flash` and
  `gpt-5-mini`, and accepted for `claude-sonnet-5`. From runtime 1.0.91 on the runtime rejects it
  locally for every model that does not advertise it — including `claude-sonnet-5` — while the
  wire protocol version stays the same.
- **Unset is not "off".** Measured through the real search path on 30 high-risk gold cases
  (`claude-sonnet-5`, one run each): unset averaged 14.9 s (worst 44 s, 14.7k reasoning
  tokens); `'none'` 7.3–7.4 s (worst 12.6–13.6 s, two runs); `'low'` 8.1–8.2 s (worst 12.4–21.8 s,
  two runs).
- **Quality.** `'low'` and `'none'` are indistinguishable at this sample size: 10–12 vs 13–14 of
  30 exact, while two identical runs of the same setting flip 3–4 cases. Leaving reasoning on
  recovered a few more cases (recall about 0.80 vs 0.70–0.75, one run) at twice the latency; that
  trade-off is the maintainers' call and the policy still favours latency.

The slot scorer used is `packages/testing/src/model-eval/scoring.ts` against the committed gold
corpus. One case (`env-081`) intermittently expands a broad concept into ~60 values for any
setting; it dominates precision when it happens and is unrelated to the effort level.
