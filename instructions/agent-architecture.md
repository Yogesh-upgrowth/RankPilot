# Agent architecture

- Each agent = a module in `src/modules/<agent>` exposing (a) a router, (b) pure/injectable services, (c) typed inputs/outputs.
- Agents communicate through **persisted, versioned artifacts** (MongoDB documents + JSON contract), not shared in-memory state or HTML.
- Orchestration (when multiple agents run in sequence) will be a separate layer; evaluate LangGraph or BullMQ flows *when Module 2+ needs it*. Nothing is installed for it today.
- Long-running work uses BullMQ jobs with progress stored on a job document (pattern: `CrawlJob`).
- Each agent must: declare which contract versions it reads, never mutate Module 1 collections, and return `available:false`/`not_evaluated` rather than guessing.
- Any agent that calls an LLM must make the call optional, budgeted and logged (tokens/cost), and keep deterministic checks separate from AI judgements.
