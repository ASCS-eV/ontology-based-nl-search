---
layout: home
hero:
  name: Ontology-Based NL Search
  text: Search any OWL + SHACL ontology
  tagline: Translating natural language into precise, ontology-grounded SPARQL queries — with full transparency about what the AI understood and what it couldn't. Demonstrated on the ENVITED-X simulation-asset Data Space.
  actions:
    - theme: brand
      text: View Presentation →
      link: /slides/
    - theme: alt
      text: Architecture
      link: /architecture
features:
  - title: 🗣️ Natural Language Input
    details: Users describe what they need in plain language — in any language. No SPARQL or ontology knowledge required.
  - title: 🧠 Ontology-Grounded AI
    details: OWL + SHACL ontologies are loaded at startup into a schema-only TermIndex; per-query SHACL retrieval grounds the LLM while graph-driven schema queries feed the compiler.
  - title: ✅ Post-LLM Validation
    details: A slot validator corrects filter values, validates against SHACL, applies multi-domain-aware domain correction, and recomputes confidence against the real ontology.
  - title: 🎯 Deterministic SPARQL & Authoring
    details: The LLM fills structured slots (SearchSlots or AuthoringIR) — deterministic compilers emit verified SPARQL or ASAM OpenSCENARIO .xosc with live esmini playback. No hallucinated queries or XML, ever.
  - title: 🌐 Graph-Driven Multi-Domain Search
    details: Shared properties such as `roadTypes` can span HD maps, OSI traces, scenarios, environment models, and surface models without hardcoded domain tables.
  - title: 🧭 Traceability + Lineage
    details: Every result row carries a per-row predicate-chain breadcrumb back to source; the "Explore lineage" panel walks outgoing references multi-hop across asset classes.
  - title: ⚡ Progressive Streaming
    details: Results stream via SSE as each pipeline phase completes. Users see the AI interpretation immediately while execution runs.
  - title: 🔌 Multi-Provider
    details: 5 providers via Vercel AI SDK (OpenAI, Anthropic, claude-cli, vibe-cli/Mistral, Ollama), GitHub Copilot SDK, and headless Claude Code. Same validation pipeline, different LLM backends.
---
