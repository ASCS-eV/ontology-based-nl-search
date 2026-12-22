# Roadmap

Status as of **v2.0.0** (December 2026). Open items are tracked as GitHub issues.

## Shipped (through v2.0.0) ✅

| Feature                                      | Description                                                                                                                                                       |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **NL → SPARQL search pipeline**              | Ontology-agnostic slot filling (`submit_slots` + 4 read-only lookups), SHACL validation, deterministic SPARQL compilation, SSE streaming, and IR-based refine     |
| **Per-query SHACL retrieval (`TermIndex`)**  | Static cacheable prompt core paired with bounded per-query SHACL fragment retrieval                                                                               |
| **Per-path slot keys & domain scopes**       | Disambiguated multi-route property keys (ADR 0009), explicit domain selection and vocabulary-content search (ADR 0010), array `@context`, live reference probing  |
| **GraphQL IR & standalone LSP server**       | Discovered GraphQL schema, bidirectional slot ↔ GraphQL translation, in-browser CodeMirror autocomplete, and `@ontology-search/lsp-server`                        |
| **SHACL-derived traceability & facets**      | Reference signatures derived from SHACL shapes, per-row predicate-chain breadcrumbs, multi-hop `/traceability` lineage, `/metadata/{asset,aggregate}` facets      |
| **NL → OpenSCENARIO `.xosc` authoring**      | Structured `AuthoringIR`, semantic + WASM structural (OpenSCENARIO 1.3) + residual gates, ASAM QC-framework (`.xqar`/bundle UIDs), provenance & lowering defaults |
| **Live in-browser scenario preview**         | `@ontology-search/scenario-viewer-wasm` (esmini WASM) rendering the authored `.xosc` and bound OpenDRIVE `.xodr` road directly in the web UI                      |
| **Multi-provider LLM backends**              | 5 providers via Vercel AI SDK (OpenAI, Anthropic, `claude-cli`, `vibe-cli`, Ollama), GitHub Copilot SDK, and headless `claude-code`                               |
| **Pinned ontology distribution (OMB 0.5.0)** | Checksummed `.ontology/` cache via `ontology-package.json`, external ontology support, and `ontology-sources.json` domain whitelist/blacklist                     |
| **Evaluation & quality gates**               | Retrieval, authoring, and local model eval harnesses; per-package coverage floors; layer-boundary, repo-policy, and normative citation gates; Playwright E2E      |
| **Operations & graceful lifecycle**          | Optional `API_KEY` auth, outbound HTTP proxy support, opt-in gap log, bounded HTTP/SSE + LLM + dev-tree shutdown, manual `Release` workflow (`git-cliff`)         |

## Planned / Open Issues 📋

| Feature                                               | Tracking                                                                                                                                       |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **SHACL `sh:and` traversal in path discovery**        | [#281](https://github.com/ASCS-eV/ontology-based-nl-search/issues/281)                                                                         |
| **Authoring road-requirement verification & catalog** | [#231](https://github.com/ASCS-eV/ontology-based-nl-search/issues/231), [#236](https://github.com/ASCS-eV/ontology-based-nl-search/issues/236) |
| **Headless esmini simulation-only residual checks**   | [#235](https://github.com/ASCS-eV/ontology-based-nl-search/issues/235)                                                                         |
| **Conversational scene editing & IR diffs**           | [#237](https://github.com/ASCS-eV/ontology-based-nl-search/issues/237)                                                                         |
| **Validated scene-IR exemplar retrieval**             | [#238](https://github.com/ASCS-eV/ontology-based-nl-search/issues/238)                                                                         |
| **Scenario variation (`ParameterValueDistribution`)** | [#239](https://github.com/ASCS-eV/ontology-based-nl-search/issues/239)                                                                         |
| **Speech input (transcribed before the model)**       | [#240](https://github.com/ASCS-eV/ontology-based-nl-search/issues/240)                                                                         |
| **Ontology-derived rules in C++ `IScenarioChecker`**  | [#182](https://github.com/ASCS-eV/ontology-based-nl-search/issues/182)                                                                         |

## Architecture Decisions

| Decision                                     | Rationale                                                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Direct OWL + SHACL discovery                 | Eliminates manual vocabulary maintenance; schema changes propagate automatically                              |
| Forced `submit_slots` / `submit_scene` tools | Constrains the LLM to structured IR output — never writes SPARQL or `.xosc` XML                               |
| Deterministic compilers & lowering           | Guarantees identical output for identical IR and prevents prompt injection from reaching queries or artifacts |
| Post-LLM SHACL & WASM gates                  | Defense-in-depth — catches hallucinations and reports honest rule-attributed gaps                             |
| Oxigraph worker in-process                   | Zero-infrastructure local development; swap to remote SPARQL 1.1 endpoint in production                       |
| Per-query SHACL retrieval                    | Scales to large multi-domain ontologies without overflowing LLM context windows                               |

---

<div style="text-align: center; margin-top: 3rem;">
  <a href="https://github.com/ASCS-eV/ontology-based-nl-search#quick-start" style="display: inline-block; padding: 0.75rem 2rem; background: #2563eb; color: white; border-radius: 0.5rem; text-decoration: none; font-weight: 600;">Run Search App →</a>
  <span style="margin: 0 1rem; color: #9ca3af;">or</span>
  <a href="https://github.com/ASCS-eV/ontology-based-nl-search" style="color: #2563eb; text-decoration: none; font-weight: 500;">View on GitHub</a>
</div>
