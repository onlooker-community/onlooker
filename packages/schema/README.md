# @onlooker-community/schema

Canonical event schema for the Onlooker ecosystem. Every plugin, adapter, and the daemon itself depends on this package to agree on the shape of telemetry.

## Install

```bash
npm install @onlooker-community/schema
```

## Quick start

```ts
import {
  createEvent,
  validate,
  isEventOfType,
  TRIBUNAL_VERDICT,
} from "@onlooker-community/schema";

const event = createEvent({
  runtime: "claude-code",
  plugin: "tribunal",
  machine_id: "11111111-2222-3333-4444-555555555555",
  session_id: "session-abc",
  event_type: TRIBUNAL_VERDICT,
  payload: {
    task_id: "task-1",
    score: 0.92,
    passed: true,
    judge_type: "standard",
  },
});

const result = validate(event);
if (!result.valid) {
  for (const err of result.errors) console.error(`${err.path}: ${err.message}`);
  process.exit(1);
}

if (isEventOfType(result.event, TRIBUNAL_VERDICT)) {
  // result.event.payload is narrowed to TribunalVerdictPayload
  console.log(result.event.payload.judge_type);
}
```

## Event envelope

```ts
interface OnlookerEvent<T extends EventType = EventType> {
  id: string;                  // UUID
  schema_version: "1.0";
  runtime: RuntimeId;          // "claude-code" | "cursor" | "copilot" | "gemini" | "custom"
  adapter_id?: string;
  plugin: string;
  machine_id: string;          // UUID
  timestamp: string;           // ISO 8601 UTC
  session_id: string;
  sequence: number;            // monotonic, ≥ 0
  event_type: T;
  payload: PayloadFor<T>;
  cost_usd?: number;
  token_count?: number;
  redacted?: boolean;
  plugin_version?: string;     // the emitting plugin's version, 1–64 of [0-9A-Za-z.+-]
}
```

## Namespaces

| Namespace      | Events                                                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `session`      | `start`, `end`, `compact`, `prompt`                                                                                     |
| `task`         | `start`, `complete`, `fail`                                                                                             |
| `tool`         | `file.read`, `file.write`, `file.edit`, `shell.exec`, `web.fetch`, `agent.spawn`, `agent.complete`                      |
| `sentinel`     | `blocked`, `allowed`, `reviewed`                                                                                        |
| `tribunal`     | `session.start`, `session.complete`, `iteration.start`, `actor.start`, `actor.complete`, `judge.start`, `verdict`, `meta.start`, `meta.complete`, `jury.empaneled`, `consensus.reached`, `dissent.recorded`, `gate.passed`, `gate.blocked` |
| `warden`       | `threat.detected`, `threat.cleared`, `gate.blocked`                                                                     |
| `oracle`       | `calibration.requested`, `calibration.complete`                                                                         |
| `archivist`    | `extract.complete`, `inject.complete`                                                                                   |
| `relay`        | `handoff.captured`, `handoff.injected`                                                                                  |
| `scribe`       | `capture.complete`, `distill.complete`                                                                                  |
| `prompt_rule`  | `matched`, `applied`                                                                                                    |
| `cartographer` | `audit.complete`, `issue.found`                                                                                         |
| `governor`     | `budget.warning`, `budget.exceeded`, `session.complete`                                                                 |
| `echo`         | `suite.started`, `suite.complete`, `regression.detected`                                                                |
| `counsel`      | `brief.generated`                                                                                                       |
| `onlooker`     | `session.summary`                                                                                                       |
| `meridian`     | `hint.generated`, `hint.delivered`, `outcome.recorded`, `reliance.measured`, `lesson.curated`, `playbook.updated`       |

## API surface

### Values

- `createEvent(params)` — factory that fills in `id`, `timestamp`, `sequence`, `schema_version`, and `redacted: false`.
- `validate(raw)` — returns `{ valid: true, event } | { valid: false, errors }`.
- `validateOrThrow(raw)` — returns the typed event or throws with field paths in the message.
- `isEventOfType(event, type)` — type guard that narrows `payload` to the matching interface.
- `isEventType(value)` — runtime check that a string is a known event type.
- `ALL_EVENT_TYPES` — `readonly EventType[]` of every known type.
- One typed string constant per event (e.g. `SENTINEL_BLOCKED`, `MERIDIAN_HINT_GENERATED`).
- `_resetSequence()` — resets the module-level sequence counter. Tests only.

### Types

- `OnlookerEvent<T>`, `PayloadFor<T>`, `EventType`, `RuntimeId`.
- One payload interface per event type (`SentinelBlockedPayload`, `TribunalVerdictPayload`, …).
- `ValidationResult`, `ValidationErrorDetail`, `CreateEventParams<T>`.

## JSON Schema files

The raw JSON Schema (draft 2020-12) files are shipped alongside the JS for non-TypeScript consumers (Go, Python, Rust, …):

```ts
import envelope from "@onlooker-community/schema/schemas/event.v1.json" with { type: "json" };
import sessionPayloads from "@onlooker-community/schema/schemas/payload/session.json" with { type: "json" };
```

Or resolve paths with `node`'s package resolution:

```bash
node -p "require.resolve('@onlooker-community/schema/schemas/event.v1.json')"
```

## Versioning policy

- The `schema_version` field is locked at `"1.0"` for the entire `1.x` line of this package.
- Adding a new event type, adding an optional payload field, or relaxing an enum is a **minor** release.
- Removing an event type, making an optional field required, tightening an enum, or changing `additionalProperties` is a **major** release and bumps `schema_version`.
- Payload schemas for `task.start`, `task.complete`, and `task.fail` are intentionally minimal in `1.0.0` and will be filled in during the `1.x` line.

## Hosted JSON Schema URLs

Each schema file declares a canonical `$id` under `https://schema.onlooker.dev/schemas/…` (for example `https://schema.onlooker.dev/schemas/event.v1.json`). Those paths are served as static assets from a Cloudflare Worker.

Local preview:

```bash
pnpm --filter @onlooker-community/schema prepare:assets
cd packages/schema && pnpm exec wrangler dev
# e.g. http://localhost:8787/schemas/event.v1.json
```

The `deploy-schema` job in the monorepo's `.github/workflows/deploy.yml` deploys the `onlooker-schemas` Worker on a merge to `main` that changes `packages/schema/`, after publishing to npm, and then fetches every schema URL to check it serves this commit's file.

That job must be the only thing that deploys the Worker. Don't deploy it by hand, and leave Cloudflare Workers Builds (the dashboard's Git integration) disconnected: it deploys on every push to `main` without running `prepare:assets`, so it ships a `public/` with no schemas in it and every schema path returns 404. On 2026-12-11 it replaced a correct release deploy 17 seconds after CI finished.

## Development

This package lives in [onlooker-community/onlooker](https://github.com/onlooker-community/onlooker) at `packages/schema`. It moved there from [onlooker-community/schema](https://github.com/onlooker-community/schema) in December 2026, with its history; that repository is kept for its old pull requests and `v*` tags.

```bash
pnpm install
pnpm --filter @onlooker-community/schema build
pnpm --filter @onlooker-community/schema test       # validate-schemas, then vitest
pnpm --filter @onlooker-community/schema typecheck
pnpm --filter @onlooker-community/schema lint
```

## Releasing

Bump `version` in `package.json` and add a `## [x.y.z]` entry to `CHANGELOG.md` in the same pull request. CI's `schema-version` check fails a pull request that changes `schemas/` or `src/` without both, or that moves the version backward. On merge, `deploy-schema` publishes the version to npm through trusted publishing, tags it `schema-vx.y.z` with a GitHub Release written from the CHANGELOG entry, and deploys schema.onlooker.dev.
