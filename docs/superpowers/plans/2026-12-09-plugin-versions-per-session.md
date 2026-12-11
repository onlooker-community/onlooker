# Plugin Versions Per Session Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record which version of each plugin ran in a session, and show each version's failure rate on the plugin page, so "did 0.9.2 break it?" has an answer.

**Architecture:**
- The version travels as an optional `plugin_version` envelope field. The schema allows it, and ecosystem's shared emitter stamps it from the hook's own `plugin.json`.
- The onlooker CLI folds it into a per-session `plugin_versions` map, reading envelopes only, as today.
- The API stores the map in a new nullable column. `GET /api/plugins/:name` counts sessions and failures per version.
- The web page leads that panel with one sentence.

**Tech Stack:**
- schema repo: JSON Schema 2020-12, ajv, vitest 1, npm, release-please
- ecosystem repo: Node ESM with no runtime deps, `node --test`, bats, npm, release-please
- onlooker: pnpm + turbo, Cloudflare Workers + D1 with drizzle (`apps/api`), Node CLI (`apps/cli`), React 18 (`apps/web`), vitest 4

Spec: `docs/superpowers/specs/2026-12-09-plugin-versions-per-session-design.md`. Linear: ONL-331.

## Global Constraints

- **Version shape:** 1 to 64 characters of `[0-9A-Za-z.+-]`. As a JS regex, `/^(?=.{1,64}$)[0-9A-Za-z.+-]+$/`; in JSON Schema, `minLength: 1`, `maxLength: 64`, `pattern: "^[0-9A-Za-z.+-]+$"`.
- **Plugin name shape:** `/^[a-z][a-z0-9_-]{0,63}$/`, ONL-327's rule.
- **Caps:** at most 64 plugins (`MAX_VERSIONED_PLUGINS = 64`) and 8 versions per plugin (`MAX_VERSIONS_PER_PLUGIN = 8`) in one session's map.
- **Field names:** `plugin_version` on the event envelope. `plugin_versions: Record<string, string[]>` on a session summary, and the `plugin_versions` TEXT column. `versions` on the plugin detail response and on each failed session.
- **"Ran" and "failed"** are ONL-327's definitions. A plugin ran in a session when `pluginTallies(counts_by_type)` has an entry for it, and failed when that entry's `failed > 0`.
- **Thresholds** come from `apps/web/src/lib/pluginTrend.ts`: `MIN_SESSIONS = 5`, `FLAT_POINTS = 5`, with the same six-place rounding `trendOf` uses.
- **Copy, exactly:**
  - `"<new> failed in <p>% of its sessions, up from <q>% on <old>."`, with "down" for a drop
  - `"<new> fails about as often as <old>."`
  - `"Not enough sessions on two versions to compare yet."`
  - `"too few to call"` and `"unknown"`
  - `"No versions recorded yet. Sessions record plugin versions once the plugins and the onlooker CLI are upgraded."`
- **Malformed stored data** costs its own session's version (counted as unknown), never the row or the page.
- **Editing files:** edit tracked files with Edit/Write, never `sed -i` or heredocs (onlooker's CLAUDE.md). No step runs `biome check --write`, `lint:fix` or `format:fix`. Fix lint findings by hand with Edit. The only generators allowed are `drizzle-kit generate` (via `generate:migrations`) and `npm install` for a lockfile.
- **Running one test file in onlooker:** the filter goes straight after `test`, with **no `--`**, e.g. `pnpm --filter @onlooker/api test plugin-health`.
- **Commits** go through `/git-workflow:commit`: conventional commit, mood emoji, American English, a body that ends with `Refs ONL-331`.
- **Code style:** match the surrounding code. These repos explain *why* in comments; new code should too.
- **Concurrent sessions share these repos.** Before starting in schema or ecosystem, `git fetch` and look at the branches and worktrees already there. Work in a new worktree off `origin/main`, never in the main checkout.

## File Structure

**schema repo** (worktree `~/src/github.com/onlooker-community/schema-onl-331`, branch `meagan/onl-331-plugin-version`)
- Modify `schemas/event.v1.json`: the `plugin_version` property
- Modify `src/types.ts`: `OnlookerEvent.plugin_version?: string`
- Modify `README.md`: the envelope block
- Modify `src/validate.test.ts`: accept and reject cases

**onlooker repo** (branch `meagan/onl-331-plugin-versions-per-session`)
- `packages/plugin-health/src/versions.ts` (new): the patterns, caps and `compareVersions`
- `packages/plugin-health/src/versions.test.ts` (new)
- Modify `packages/plugin-health/src/index.ts`: export them
- Modify `apps/api/src/routes/plugins.ts`: import `PLUGIN_NAME_PATTERN` instead of its own copy
- Modify `packages/db/src/schema.ts`, `src/expected-schema.ts` and `src/__tests__/schema.test.ts`: the column
- Generate `packages/db/migrations/0025_*.sql`, `meta/0025_snapshot.json` and `meta/_journal.json`
- Modify `apps/api/src/routes/sessions.ts` and `sessions.test.ts`: upload validation
- Modify `apps/api/src/db/session-summaries.ts`: storage
- Modify `apps/cli/src/sessions.ts`, `src/eventlog.ts` and `package.json`, plus tests `src/__tests__/{sessions,eventlog,api}.test.ts`
- Modify `scripts/source-guards.test.sh`: the CLI and plugin-health copies agree
- Modify `apps/api/src/db/plugin-health.ts` and `plugin-health.test.ts`, and `apps/api/src/routes/plugins.test.ts`
- Modify `apps/web/src/api/pluginsApi.ts`: the mirrored types
- `apps/web/src/lib/pluginVersionRates.ts` (new) and `src/__tests__/plugin-version-rates.test.ts` (new)
- Modify `apps/web/src/pages/PluginDetailPage.tsx`, `src/lib/pluginVersions.ts` (docstring) and `src/__tests__/plugin-detail-page.test.tsx`
- Modify `apps/api/scripts/seed-dev/fixtures.ts` and `fixtures.test.ts`

**ecosystem repo** (worktree `~/src/github.com/onlooker-community/ecosystem-onl-331`, branch `meagan/onl-331-plugin-version`)
- Modify `scripts/lib/onlooker-event.mjs`: stamp the version
- `test/node/plugin-version.test.mjs` (new)
- Modify `package.json` and `package-lock.json`: the schema devDependency

**Order.**
1. Task 1 (schema) goes first. Its PR and the release-please PR need the user's merges.
2. Tasks 2–8 (onlooker) don't depend on the schema release, so do them while it's pending.
3. Task 9 (ecosystem) needs the release published to npm.

---

### Task 1: schema accepts `plugin_version`

**Files:**
- Modify: `schemas/event.v1.json` (after `project_basis`)
- Modify: `src/types.ts` (`OnlookerEvent`, after `project_basis`)
- Modify: `README.md` (the "Event envelope" block)
- Test: `src/validate.test.ts` (the `describe("validate")` block)

**Interfaces:**
- Produces: the published schema allows `plugin_version` on any event. Task 9 bumps ecosystem's devDependency to the release this produces.

- [ ] **Step 1: Make the worktree**

```bash
cd ~/src/github.com/onlooker-community/schema
git fetch origin
git worktree list
git worktree add ../schema-onl-331 -b meagan/onl-331-plugin-version origin/main
cd ../schema-onl-331
npm ci
```

All later steps in this task run in `~/src/github.com/onlooker-community/schema-onl-331`.

- [ ] **Step 2: Write the failing tests**

In `src/validate.test.ts`, inside `describe("validate", ...)`, directly after the `it("accepts optional fields", ...)` test:

```ts
	// ONL-331. The version of the plugin that sent the event, read from its
	// own plugin.json by the emitter. Optional: every event from an emitter
	// older than this field has none.
	it("accepts a plugin_version", () => {
		const result = validate({
			...baseValid(),
			plugin_version: "0.10.2+build.7",
		});
		expect(result.valid).toBe(true);
	});

	it("accepts a plugin_version of exactly 64 characters", () => {
		const result = validate({ ...baseValid(), plugin_version: "1".repeat(64) });
		expect(result.valid).toBe(true);
	});

	it.each([
		["empty", ""],
		["65 characters", "1".repeat(65)],
		["holding a space", "1.0 beta"],
		["holding a slash", "1.0/2"],
		["a number", 1],
	])("rejects a plugin_version that is %s", (_label, plugin_version) => {
		const result = validate({ ...baseValid(), plugin_version });
		expect(result.valid).toBe(false);
	});
```

- [ ] **Step 3: Run them to verify they fail**

Run: `npx vitest run src/validate.test.ts -t plugin_version`
Expected: FAIL. The two "accepts" tests fail, because `additionalProperties: false` rejects the unknown field. The "rejects" tests pass already, for the same reason.

- [ ] **Step 4: Add the property**

In `schemas/event.v1.json`, after the `project_basis` property's closing `},` and before `"timestamp"`:

```json
		"plugin_version": {
			"type": "string",
			"minLength": 1,
			"maxLength": 64,
			"pattern": "^[0-9A-Za-z.+-]+$",
			"description": "Optional version of the plugin that emitted the event, read from that plugin's own .claude-plugin/plugin.json by the emitter. Absent when the emitter could not read one, or is older than this field."
		},
```

In `src/types.ts`, in `OnlookerEvent`, after `project_basis?: "remote" | "root";`:

```ts
	/**
	 * Version of the plugin that emitted the event, from its own
	 * `.claude-plugin/plugin.json`. Absent when the emitter could not read
	 * one, or predates the field.
	 */
	plugin_version?: string;
```

In `README.md`'s envelope block, after `redacted?: boolean;`:

```ts
  plugin_version?: string;     // the emitting plugin's version, 1–64 of [0-9A-Za-z.+-]
```

- [ ] **Step 5: Run the tests and checks**

Run: `npx vitest run src/validate.test.ts`
Expected: PASS

Run: `npm run typecheck && npm run validate-schemas && npm run lint`
Expected: all pass. Fix any lint finding by hand.

- [ ] **Step 6: Commit**

Use `/git-workflow:commit` with: "Commit schemas/event.v1.json, src/types.ts, README.md and src/validate.test.ts. feat(events): the envelope may carry the emitting plugin's version, so the hosted pages can tie failures to the version that ran. Refs ONL-331."

A `feat` commit makes release-please cut a minor release.

- [ ] **Step 7: Open the PR**

Use `/git-workflow:pr` for branch `meagan/onl-331-plugin-version` against `main`. Then tell the user both merges are theirs: this PR, and the release-please PR that follows it. Publishing that release deploys schema.onlooker.dev and publishes to npm. Record the released version, expected `3.14.0`, in the ledger; Task 9 needs it.

---

### Task 2: version rules and ordering in `packages/plugin-health`

**Files:**
- Create: `packages/plugin-health/src/versions.ts`
- Create: `packages/plugin-health/src/versions.test.ts`
- Modify: `packages/plugin-health/src/index.ts`
- Modify: `apps/api/src/routes/plugins.ts` (drop its own `PLUGIN_NAME`)

**Interfaces:**
- Produces (from `@onlooker/plugin-health`):
  - `PLUGIN_NAME_PATTERN: RegExp`, which is `/^[a-z][a-z0-9_-]{0,63}$/`
  - `PLUGIN_VERSION_PATTERN: RegExp`, which is `/^(?=.{1,64}$)[0-9A-Za-z.+-]+$/`
  - `MAX_VERSIONED_PLUGINS = 64`
  - `MAX_VERSIONS_PER_PLUGIN = 8`
  - `compareVersions(a: string, b: string): number`: negative when `a` is older, positive when newer, 0 only for identical strings

- [ ] **Step 1: Write the failing tests**

`packages/plugin-health/src/versions.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
	compareVersions,
	PLUGIN_NAME_PATTERN,
	PLUGIN_VERSION_PATTERN,
} from "./versions";

const newestFirst = (versions: string[]) =>
	[...versions].sort((a, b) => compareVersions(b, a));

describe("compareVersions", () => {
	it("compares each dotted part as a number", () => {
		expect(newestFirst(["0.9.2", "0.10.0", "0.9.10"])).toEqual([
			"0.10.0",
			"0.9.10",
			"0.9.2",
		]);
	});

	// "10-beta" has the prefix 10, which is more than 9.
	it("compares a suffixed part by its leading digits first", () => {
		expect(newestFirst(["1.0.9", "1.0.10-beta"])).toEqual([
			"1.0.10-beta",
			"1.0.9",
		]);
	});

	// 0.10.2+build.7 splits on "." into 0, 10, "2+build", 7.
	it("orders build metadata by the version it follows", () => {
		expect(newestFirst(["0.10.1", "0.10.2+build.7"])).toEqual([
			"0.10.2+build.7",
			"0.10.1",
		]);
	});

	it("puts a release ahead of its prereleases", () => {
		expect(newestFirst(["1.0.0-alpha", "1.0.0", "1.0.0-beta"])).toEqual([
			"1.0.0",
			"1.0.0-beta",
			"1.0.0-alpha",
		]);
	});

	it("keeps a total order when a part is empty", () => {
		expect(compareVersions("1..2", "1.0.2")).not.toBe(0);
		expect(compareVersions("1.0.2", "1..2")).not.toBe(0);
		expect(compareVersions("1..2", "1..2")).toBe(0);
	});

	it("compares two non-numeric parts as strings", () => {
		expect(newestFirst(["1.0.0-alpha", "1.0.0-beta"])).toEqual([
			"1.0.0-beta",
			"1.0.0-alpha",
		]);
	});

	it("calls a shorter version older", () => {
		expect(compareVersions("1.0", "1.0.0")).toBeLessThan(0);
		expect(compareVersions("1.0.0", "1.0")).toBeGreaterThan(0);
	});

	// A sort needs a total order: two different strings never tie, or their
	// order would depend on where they started.
	it("is zero only for the same string", () => {
		expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
		expect(compareVersions("1.01", "1.1")).not.toBe(0);
	});
});

describe("PLUGIN_VERSION_PATTERN", () => {
	it.each(["0.8.7", "0.10.2+build.7", "1.0.0-beta", "1".repeat(64)])(
		"accepts %s",
		(version) => {
			expect(PLUGIN_VERSION_PATTERN.test(version)).toBe(true);
		},
	);

	it.each(["", "1".repeat(65), "1.0 beta", "1.0/2", "v1_0"])(
		"rejects %j",
		(version) => {
			expect(PLUGIN_VERSION_PATTERN.test(version)).toBe(false);
		},
	);
});

describe("PLUGIN_NAME_PATTERN", () => {
	it("accepts an underscore after the first letter", () => {
		expect(PLUGIN_NAME_PATTERN.test("prompt_rule")).toBe(true);
	});

	it.each(["Curator", "__proto__", "1plugin", ""])("rejects %j", (name) => {
		expect(PLUGIN_NAME_PATTERN.test(name)).toBe(false);
	});
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm --filter @onlooker/plugin-health test versions`
Expected: FAIL. `./versions` doesn't exist.

- [ ] **Step 3: Write `versions.ts`**

`packages/plugin-health/src/versions.ts`:

```ts
/**
 * Which plugin versions ran in a session (ONL-331), as the API checks and
 * orders them.
 *
 * The CLI holds the same patterns and caps in apps/cli/src/sessions.ts. It is
 * published on its own and can't depend on this package, so
 * scripts/source-guards.test.sh keeps the two copies identical: a narrower
 * copy here would refuse whole chunks of a machine's sessions.
 */

/**
 * The plugin segment of what ingest accepts as an event type (EVENT_TYPE_PATTERN
 * in apps/api/src/routes/sessions.ts), so every listed name has a page.
 */
export const PLUGIN_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;

/** The schema's `plugin_version`: 1 to 64 letters, digits, `.`, `+` or `-`. */
export const PLUGIN_VERSION_PATTERN = /^(?=.{1,64}$)[0-9A-Za-z.+-]+$/;

/** Plugins with versions in one session. The CLI drops any past this. */
export const MAX_VERSIONED_PLUGINS = 64;

/** One plugin's versions in one session. An upgrade mid-session makes two. */
export const MAX_VERSIONS_PER_PLUGIN = 8;

const PART = /^(\d*)([\s\S]*)$/;

/**
 * Negative when `a` is the older version. Each dotted part is a leading run of
 * digits and an optional suffix. The digits compare as numbers, so 0.10.0 is
 * newer than 0.9.2, which a string sort gets backwards, and so is 1.0.10-beta
 * than 1.0.9 and 0.10.2+build.7 than 0.10.1 (the "+build" rides on the 2). A
 * part with digits is newer than one without. With equal digits, a part with no
 * suffix is newer than one with, so a release beats its prerelease; two
 * suffixes compare as strings. A version that runs out of parts first is older.
 *
 * Zero only for identical strings: "1.01" and "1.1" are equal part by part, and
 * the final string comparison still orders them, so a sort is stable whatever
 * order its input arrived in.
 */
export function compareVersions(a: string, b: string): number {
	const as = a.split(".");
	const bs = b.split(".");
	for (let i = 0; i < Math.max(as.length, bs.length); i++) {
		const x = as[i];
		const y = bs[i];
		if (x === y) continue;
		if (x === undefined) return -1;
		if (y === undefined) return 1;
		const [, xDigits = "", xSuffix = ""] = PART.exec(x) ?? [];
		const [, yDigits = "", ySuffix = ""] = PART.exec(y) ?? [];
		if ((xDigits === "") !== (yDigits === "")) return xDigits === "" ? -1 : 1;
		if (xDigits !== "") {
			const difference = Number(xDigits) - Number(yDigits);
			if (difference !== 0) return difference < 0 ? -1 : 1;
		}
		if (xSuffix === ySuffix) continue;
		if (xSuffix === "") return 1;
		if (ySuffix === "") return -1;
		return xSuffix < ySuffix ? -1 : 1;
	}
	return a < b ? -1 : a > b ? 1 : 0;
}
```

In `packages/plugin-health/src/index.ts`, after the `./tallies` export:

```ts
export {
	compareVersions,
	MAX_VERSIONED_PLUGINS,
	MAX_VERSIONS_PER_PLUGIN,
	PLUGIN_NAME_PATTERN,
	PLUGIN_VERSION_PATTERN,
} from "./versions";
```

- [ ] **Step 4: Point the plugins route at the shared name pattern**

In `apps/api/src/routes/plugins.ts`, delete the `PLUGIN_NAME` constant and the docstring above it. Then add the import, keeping biome's import order:

```ts
import { PLUGIN_NAME_PATTERN } from "@onlooker/plugin-health";
```

and change `PLUGIN_NAME.test(name)` to `PLUGIN_NAME_PATTERN.test(name)`.

- [ ] **Step 5: Run the tests and checks**

Run: `pnpm --filter @onlooker/plugin-health test`
Expected: PASS

Run: `pnpm --filter @onlooker/api test plugins`
Expected: PASS, including "serves a plugin whose name has an underscore" and the 404 cases.

Run: `pnpm --filter @onlooker/plugin-health lint && pnpm --filter @onlooker/plugin-health typecheck && pnpm --filter @onlooker/api typecheck`
Expected: PASS. Fix any import-order finding by hand.

- [ ] **Step 6: Commit**

Use `/git-workflow:commit` with: "Commit packages/plugin-health/src/{versions.ts,versions.test.ts,index.ts} and apps/api/src/routes/plugins.ts. feat(plugin-health): one place that says what a plugin version looks like and which is newer. Refs ONL-331."

---

### Task 3: the API stores a session's plugin versions

**Files:**
- Modify: `packages/db/src/schema.ts` (`session_summaries`, after `subordinate`)
- Modify: `packages/db/src/expected-schema.ts` (`session_summaries` columns, after `subordinate`)
- Modify: `packages/db/src/__tests__/schema.test.ts` (the column list)
- Generate: `packages/db/migrations/0025_*.sql`, `meta/0025_snapshot.json`, `meta/_journal.json`
- Modify: `apps/api/src/routes/sessions.ts` (`isValidPluginVersions`, `isValidSummary`)
- Modify: `apps/api/src/db/session-summaries.ts` (`SessionSummaryInput`, `putSessionSummaries`)
- Test: `apps/api/src/routes/sessions.test.ts` (new `describe("plugin_versions")` at the end)

**Interfaces:**
- Consumes: `PLUGIN_NAME_PATTERN`, `PLUGIN_VERSION_PATTERN`, `MAX_VERSIONED_PLUGINS`, `MAX_VERSIONS_PER_PLUGIN` from `@onlooker/plugin-health` (Task 2)
- Produces:
  - `session_summaries.plugin_versions`: TEXT, nullable. JSON `Record<string, string[]>`, or NULL when the CLI sent none.
  - `SessionSummaryInput.plugin_versions?: Record<string, string[]>`

- [ ] **Step 1: Write the failing schema test**

In `packages/db/src/__tests__/schema.test.ts`, in "declares exactly the columns a session's feed row needs", put `"plugin_versions"` between `"machine_id"` and `"plugins"`. The list is sorted by code unit, and `_` sorts before `s`:

```ts
			"machine_id",
			"plugin_versions",
			"plugins",
```

- [ ] **Step 2: Write the failing upload tests**

At the end of `apps/api/src/routes/sessions.test.ts`:

```ts
describe("plugin_versions", () => {
	async function stored(machineId: string): Promise<string | null> {
		const row = await db()
			.prepare(
				"SELECT plugin_versions FROM session_summaries WHERE machine_id = ?",
			)
			.bind(machineId)
			.first<{ plugin_versions: string | null }>();
		return row?.plugin_versions ?? null;
	}

	it.each([
		["a map", { curator: ["0.8.7"], lineage: ["0.9.2", "0.10.0"] }],
		["an empty map", {}],
	])("stores %s as JSON", async (label, plugin_versions) => {
		const access = await signup(`pv-${label.replace(/ /g, "-")}@example.com`);
		const machine = await mint(access, "laptop");

		const posted = await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ plugin_versions })],
		});

		expect(posted.status).toBe(200);
		expect(JSON.parse((await stored(machine.id)) ?? "null")).toEqual(
			plugin_versions,
		);
	});

	// Every CLI before this field posts none. Nothing was recorded, which is
	// not the same as "recorded, and there were none", so it is stored as null.
	it("stores an absent map as null", async () => {
		const access = await signup("pv-absent@example.com");
		const machine = await mint(access, "laptop");

		const posted = await post(machine.token, {
			schema_version: 1,
			sessions: [summary()],
		});

		expect(posted.status).toBe(200);
		expect(await stored(machine.id)).toBeNull();
	});

	// The subordinate rule (ONL-303): a report without the field didn't see
	// it, so it keeps what's stored.
	it("keeps a stored map when a re-report has none", async () => {
		const access = await signup("pv-keep@example.com");
		const machine = await mint(access, "laptop");

		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ plugin_versions: { curator: ["0.8.7"] } })],
		});
		await post(machine.token, { schema_version: 1, sessions: [summary()] });

		expect(JSON.parse((await stored(machine.id)) ?? "null")).toEqual({
			curator: ["0.8.7"],
		});
	});

	it("lets a map replace a map", async () => {
		const access = await signup("pv-replace@example.com");
		const machine = await mint(access, "laptop");

		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ plugin_versions: { curator: ["0.8.7"] } })],
		});
		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ plugin_versions: { curator: ["0.8.7", "0.8.8"] } })],
		});

		expect(JSON.parse((await stored(machine.id)) ?? "null")).toEqual({
			curator: ["0.8.7", "0.8.8"],
		});
	});

	it.each([
		["null", null],
		["an array", [["curator", ["0.8.7"]]]],
		["a name the pattern refuses", { Curator: ["0.8.7"] }],
		["a version that is not a list", { curator: "0.8.7" }],
		["an empty version list", { curator: [] }],
		["a version the pattern refuses", { curator: ["0.8 beta"] }],
		["a version that is not a string", { curator: [87] }],
		[
			"more than 8 versions",
			{ curator: Array.from({ length: 9 }, (_, i) => `0.${i}.0`) },
		],
		[
			"more than 64 plugins",
			Object.fromEntries(
				Array.from({ length: 65 }, (_, i) => [`p${i}`, ["1.0.0"]]),
			),
		],
	])("refuses %s", async (label, plugin_versions) => {
		const access = await signup(`pv-bad-${label.replace(/ /g, "-")}@example.com`);
		const machine = await mint(access, "laptop");

		const response = await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ plugin_versions })],
		});

		expect(response.status).toBe(400);
	});
});
```

- [ ] **Step 3: Run them to verify they fail**

Run: `pnpm --filter @onlooker/db test schema`
Expected: FAIL. The column list is missing `plugin_versions`.

Run: `pnpm --filter @onlooker/api test sessions`
Expected: FAIL. The column doesn't exist yet, and the "refuses" cases return 200.

- [ ] **Step 4: Declare the column**

In `packages/db/src/schema.ts`, in `session_summaries`, directly after `subordinate: integer("subordinate"),`:

```ts
		/**
		 * JSON object: plugin -> the versions of it that sent events in this
		 * session, sorted (ONL-331). Usually one; two when it was upgraded
		 * mid-session.
		 *
		 * Nullable rather than defaulted to "{}", the same call as `subordinate`:
		 * a CLI older than this column recorded nothing, which is not "recorded,
		 * and there were none". The plugin pages count a null row's sessions as
		 * an unknown version.
		 */
		plugin_versions: text("plugin_versions"),
```

In `packages/db/src/expected-schema.ts`, in `session_summaries`'s `columns`, directly after the `subordinate` entry:

```ts
			{
				name: "plugin_versions",
				type: "TEXT",
				notnull: 0,
				pk: 0,
			},
```

- [ ] **Step 5: Generate the migration**

Run: `pnpm --filter @onlooker/db generate:migrations`
Expected: a new `packages/db/migrations/0025_<name>.sql` whose whole content is:

```sql
ALTER TABLE `session_summaries` ADD `plugin_versions` text;
```

plus `meta/0025_snapshot.json` and a new `meta/_journal.json` entry. If it generates anything else, stop: the schema has drifted from the snapshots, and that is a separate problem.

Run: `pnpm --filter @onlooker/db test`
Expected: PASS, including `expected-schema.test.ts`'s "matches a freshly generated snapshot". If that one fails, the entry from Step 4 doesn't match drizzle. Fix the entry by hand to match; don't regenerate the file.

- [ ] **Step 6: Validate the upload**

In `apps/api/src/routes/sessions.ts`, add the import, keeping biome's order:

```ts
import {
	MAX_VERSIONED_PLUGINS,
	MAX_VERSIONS_PER_PLUGIN,
	PLUGIN_NAME_PATTERN,
	PLUGIN_VERSION_PATTERN,
} from "@onlooker/plugin-health";
```

After `isValidSubordinate`:

```ts
/**
 * Whether `plugin_versions` is absent, or a map of plugin -> 1 to 8 versions
 * (ONL-331). Absent is valid for the reason it is for `subordinate`: every CLI
 * older than this field posts none.
 *
 * Present but wrong fails the summary, as a bad `counts_by_type` does. The
 * CLI keeps only names and versions matching these patterns, within these
 * caps, so anything else came from something other than the CLI.
 */
function isValidPluginVersions(value: unknown): boolean {
	if (value === undefined) return true;
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return false;
	}
	const entries = Object.entries(value as Record<string, unknown>);
	return (
		entries.length <= MAX_VERSIONED_PLUGINS &&
		entries.every(
			([plugin, versions]) =>
				PLUGIN_NAME_PATTERN.test(plugin) &&
				Array.isArray(versions) &&
				versions.length >= 1 &&
				versions.length <= MAX_VERSIONS_PER_PLUGIN &&
				versions.every(
					(version) =>
						typeof version === "string" && PLUGIN_VERSION_PATTERN.test(version),
				),
		)
	);
}
```

In `isValidSummary`, change the last condition from `isValidSubordinate(candidate.subordinate)` to:

```ts
		isValidSubordinate(candidate.subordinate) &&
		isValidPluginVersions(candidate.plugin_versions)
```

- [ ] **Step 7: Store it**

In `apps/api/src/db/session-summaries.ts`:

1. In `SessionSummaryInput`, after `subordinate?: boolean | null;`:

```ts
	/**
	 * Plugin -> the versions of it that ran in this session (ONL-331). Absent
	 * from every CLI older than the field, and stored as null then; `{}` means
	 * the CLI looked and no event carried a version.
	 */
	plugin_versions?: Record<string, string[]>;
```

2. In `putSessionSummaries`'s `row`, after `subordinate`:

```ts
			// null for absent, never "{}": see SessionSummaryInput.
			plugin_versions:
				summary.plugin_versions === undefined
					? null
					: JSON.stringify(summary.plugin_versions),
```

3. In the upsert's `set`, after the `subordinate` line:

```ts
					// Same rule as subordinate: a report with no map keeps the
					// stored one, and a map replaces it.
					plugin_versions: sql`COALESCE(excluded.plugin_versions, ${session_summaries.plugin_versions})`,
```

- [ ] **Step 8: Run the tests and checks**

Run: `pnpm --filter @onlooker/api test sessions`
Expected: PASS

Run: `pnpm --filter @onlooker/api typecheck && pnpm --filter @onlooker/api lint && pnpm --filter @onlooker/db lint`
Expected: PASS

- [ ] **Step 9: Commit**

Use `/git-workflow:commit` with: "Commit packages/db/src/{schema.ts,expected-schema.ts,__tests__/schema.test.ts}, packages/db/migrations/0025_* and meta/, apps/api/src/routes/sessions.ts, apps/api/src/routes/sessions.test.ts and apps/api/src/db/session-summaries.ts. feat(api): keep which plugin versions ran in each reported session. Refs ONL-331."

---

### Task 4: the CLI records each session's plugin versions

**Files:**
- Modify: `apps/cli/src/sessions.ts` (`EventEnvelope`, `SessionSummary`, constants, `Accumulator`, `summarizeSessions`)
- Modify: `apps/cli/src/eventlog.ts` (`streamEnvelopes`'s projection and its docstring)
- Modify: `apps/cli/package.json` (`"version": "2.20.1"` → `"2.21.0"`)
- Modify: `scripts/source-guards.test.sh`
- Test: `apps/cli/src/__tests__/sessions.test.ts`, `eventlog.test.ts`, `api.test.ts`

**Interfaces:**
- Consumes: Task 3's upload contract, and the literals of Task 2's patterns and caps, which must match character for character
- Produces:
  - `EventEnvelope.plugin_version?: string`
  - `SessionSummary.plugin_versions: Record<string, string[]>`, never null
  - exported `PLUGIN_NAME_PATTERN`, `PLUGIN_VERSION_PATTERN`, `MAX_VERSIONED_PLUGINS`, `MAX_VERSIONS_PER_PLUGIN`

- [ ] **Step 1: Write the failing fold tests**

In `apps/cli/src/__tests__/sessions.test.ts`, add `MAX_VERSIONED_PLUGINS` and `MAX_VERSIONS_PER_PLUGIN` to the import from `"../sessions"`, keeping biome's order. Then append:

```ts
describe("summarizeSessions / plugin_versions", () => {
	/** One event per entry from `plugin`, each carrying that version. */
	function versioned(
		plugin: string,
		versions: (string | undefined)[],
		startMinute = 0,
	): EventEnvelope[] {
		return versions.map((plugin_version, i) => ({
			event_type: `${plugin}.scan.complete`,
			session_id: "s1",
			machine_id: "m1",
			plugin,
			plugin_version,
			timestamp: new Date(
				Date.UTC(2026, 8, 17, 12, startMinute + i),
			).toISOString(),
		}));
	}

	// Enough unversioned harness events to clear the threshold on their own.
	const padding = () => run("s1", filler(DEFAULT_THRESHOLD), 100);

	it("records the one version a plugin ran", async () => {
		const [summary] = await summarizeSessions([
			...padding(),
			...versioned("curator", ["0.8.7", "0.8.7"]),
		]);
		expect(summary.plugin_versions).toEqual({ curator: ["0.8.7"] });
	});

	it("records both sides of an upgrade mid-session, sorted", async () => {
		const [summary] = await summarizeSessions([
			...padding(),
			...versioned("lineage", ["0.9.2", "0.10.0"]),
		]);
		// A plain string sort: the CLI orders for a stable body, not for
		// reading. The API orders versions by number.
		expect(summary.plugin_versions).toEqual({ lineage: ["0.10.0", "0.9.2"] });
	});

	it("drops a version of the wrong shape but still counts the event", async () => {
		const [summary] = await summarizeSessions([
			...padding(),
			...versioned("curator", ["0.8 beta", "0.8.7"]),
		]);
		expect(summary.plugin_versions).toEqual({ curator: ["0.8.7"] });
		expect(summary.event_count).toBe(DEFAULT_THRESHOLD + 2);
		expect(summary.counts_by_type["curator.scan.complete"]).toBe(2);
	});

	it("drops a version whose plugin name is not one", async () => {
		const [summary] = await summarizeSessions([
			...padding(),
			...versioned("Curator", ["0.8.7"]),
		]);
		expect(summary.plugin_versions).toEqual({});
	});

	it("gives a session with no versioned events an empty map", async () => {
		const [summary] = await summarizeSessions([
			...padding(),
			...versioned("curator", [undefined]),
		]);
		expect(summary.plugin_versions).toEqual({});
	});

	it("keeps at most MAX_VERSIONED_PLUGINS plugins, first seen first", async () => {
		const events = Array.from({ length: MAX_VERSIONED_PLUGINS + 1 }, (_, i) =>
			versioned(`p${i}`, ["1.0.0"], i),
		).flat();
		const [summary] = await summarizeSessions([...padding(), ...events]);
		const plugins = Object.keys(summary.plugin_versions);
		expect(plugins).toHaveLength(MAX_VERSIONED_PLUGINS);
		expect(plugins).not.toContain(`p${MAX_VERSIONED_PLUGINS}`);
	});

	it("keeps at most MAX_VERSIONS_PER_PLUGIN versions of one plugin", async () => {
		const versions = Array.from(
			{ length: MAX_VERSIONS_PER_PLUGIN + 1 },
			(_, i) => `0.${i}.0`,
		);
		const [summary] = await summarizeSessions([
			...padding(),
			...versioned("curator", [...versions, "0.0.0"]),
		]);
		expect(summary.plugin_versions.curator).toHaveLength(
			MAX_VERSIONS_PER_PLUGIN,
		);
		expect(summary.plugin_versions.curator).not.toContain(
			`0.${MAX_VERSIONS_PER_PLUGIN}.0`,
		);
	});
});
```

- [ ] **Step 2: Write the failing read test**

In `apps/cli/src/__tests__/eventlog.test.ts`, directly after the `it("carries a root-derived basis verbatim", ...)` test:

```ts
	// The same hop as project above: the fold's tests build envelopes as
	// literals, so only a read over a real line proves the version survives.
	it("carries plugin_version off the line", async () => {
		const env = withEvents([
			{
				...event("curator.scan.complete", "2026-09-01T00:00:00Z"),
				plugin: "curator",
				plugin_version: "0.8.7",
			},
		]);
		const { envelopes } = await readEventEnvelopes(env);

		const [envelope] = await collect(envelopes);
		expect(envelope.plugin_version).toBe("0.8.7");
	});

	it("drops a plugin_version that is not a string", async () => {
		const env = withEvents([
			{
				...event("curator.scan.complete", "2026-09-01T00:00:00Z"),
				plugin_version: 87,
			},
		]);
		const { envelopes } = await readEventEnvelopes(env);

		const [envelope] = await collect(envelopes);
		expect(envelope.plugin_version).toBeUndefined();
	});
```

If `withEvents` is typed to refuse an extra key or a number there, widen its parameter type as the existing `project` tests need, rather than casting in the test.

- [ ] **Step 3: Run them to verify they fail**

Run: `pnpm --filter @onlooker/cli test sessions`
Expected: FAIL. `plugin_versions` is undefined, and the constants aren't exported.

Run: `pnpm --filter @onlooker/cli test eventlog`
Expected: FAIL. `plugin_version` is undefined.

- [ ] **Step 4: Fold the versions**

In `apps/cli/src/sessions.ts`:

1. In `EventEnvelope`, after `project_basis`:

```ts
	/**
	 * The version of `plugin` that sent this event, from that plugin's own
	 * plugin.json (ONL-331). Absent from every emitter older than ecosystem's
	 * change, and whenever the emitter could not read one.
	 *
	 * Still envelope, not payload - the safety story above is unchanged.
	 */
	plugin_version?: string;
```

2. In `SessionSummary`, after `subordinate`:

```ts
	/**
	 * Plugin -> the versions of it that sent events in this session, sorted
	 * (ONL-331). One version usually, two when the plugin was upgraded
	 * mid-session.
	 *
	 * Envelope only: the emitter stamps the version on the event, so this
	 * reads no payload. An event counts only when its plugin and version both
	 * match the patterns below. A bad version is dropped and the event still
	 * counts everywhere else, the way an odd type is left out of
	 * `counts_by_type`. Empty, never null, when no event carried one.
	 */
	plugin_versions: Record<string, string[]>;
```

3. After `MAX_TYPES_PER_SESSION`:

```ts
/**
 * A plugin name: the plugin segment of EVENT_TYPE_PATTERN (ONL-327).
 *
 * This and the three below are copies of packages/plugin-health's, which the
 * API checks uploads against. The CLI is published on its own and can't
 * depend on that package, so scripts/source-guards.test.sh keeps the copies
 * identical: if the API's were narrower, it would refuse whole chunks of
 * this machine's sessions.
 */
export const PLUGIN_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;

/** The schema's `plugin_version`: 1 to 64 letters, digits, `.`, `+` or `-`. */
export const PLUGIN_VERSION_PATTERN = /^(?=.{1,64}$)[0-9A-Za-z.+-]+$/;

/** Plugins with versions in one session; any past this are dropped. */
export const MAX_VERSIONED_PLUGINS = 64;

/**
 * One plugin's versions in one session. An upgrade makes two, so eight
 * bounds a writer that mints a version per event rather than a real session.
 */
export const MAX_VERSIONS_PER_PLUGIN = 8;
```

4. In `Accumulator`, after `compactions: number;`:

```ts
	/** A Map, not an object: a name is what the log said. See counts_by_prefix. */
	plugin_versions: Map<string, Set<string>>;
```

5. In the new-accumulator literal, after `compactions: 0,`:

```ts
				plugin_versions: new Map(),
```

6. In the loop, directly after `if (event.plugin) acc.plugins.add(event.plugin);`:

```ts
		if (
			event.plugin &&
			event.plugin_version &&
			PLUGIN_NAME_PATTERN.test(event.plugin) &&
			PLUGIN_VERSION_PATTERN.test(event.plugin_version)
		) {
			let seen = acc.plugin_versions.get(event.plugin);
			if (!seen && acc.plugin_versions.size < MAX_VERSIONED_PLUGINS) {
				seen = new Set();
				acc.plugin_versions.set(event.plugin, seen);
			}
			// A version already kept is a no-op; a new one waits for room.
			if (seen && seen.size < MAX_VERSIONS_PER_PLUGIN) {
				seen.add(event.plugin_version);
			}
		}
```

7. In the `summaries.push({...})` literal, after `subordinate: ...,`:

```ts
			plugin_versions: Object.fromEntries(
				[...acc.plugin_versions].map(([plugin, versions]) => [
					plugin,
					[...versions].sort(),
				]),
			),
```

- [ ] **Step 5: Carry the field off the line**

In `apps/cli/src/eventlog.ts`'s `streamEnvelopes`, in the `yield {...}`, after `project_basis: basis,`:

```ts
				plugin_version:
					typeof record.plugin_version === "string"
						? record.plugin_version
						: undefined,
```

In the docstring above `streamEnvelopes`, change "Only `event_type`, `session_id`, `timestamp`, `machine_id`, `plugin`, `project` and `project_basis` are pulled off each parsed line" to "Only `event_type`, `session_id`, `timestamp`, `machine_id`, `plugin`, `plugin_version`, `project` and `project_basis` are pulled off each parsed line". Re-wrap the comment to its column width with Edit.

- [ ] **Step 6: Fix the summary fixtures**

In `apps/cli/src/__tests__/api.test.ts`'s `summary` helper, after `subordinate: null,` add `plugin_versions: {},`.

Run: `pnpm --filter @onlooker/cli typecheck`
Expected: PASS. If another `SessionSummary` literal fails to typecheck, add `plugin_versions: {}` to it the same way.

- [ ] **Step 7: Run the CLI tests**

Run: `pnpm --filter @onlooker/cli test`
Expected: PASS

- [ ] **Step 8: Guard the copies**

In `scripts/source-guards.test.sh`, insert directly after the `fi` that closes the `MAX_TYPES_PER_SESSION` comparison, before the blank `echo` that starts "every TypeScript workspace is typechecked":

```bash

echo
echo "source-guards: the CLI and API agree on what a plugin version looks like"

# ONL-331. The CLI keeps a session's versions only for names and versions that
# match these patterns, within these caps, and the API refuses a body holding
# anything else. If the API's copy (packages/plugin-health, which the CLI
# can't depend on) is ever narrower, whole chunks of a machine's sessions are
# refused; if wider, it stops being a check. So both must stay identical.
plugin_versions_ts="${ROOT}/packages/plugin-health/src/versions.ts"
for name in PLUGIN_NAME_PATTERN PLUGIN_VERSION_PATTERN; do
	cli="$(regex_literal "${name}" "${cli_sessions}")"
	api="$(regex_literal "${name}" "${plugin_versions_ts}")"
	if [[ -z "${cli}" || -z "${api}" ]]; then
		fail "both ${name}s are still one-line regex literals" \
			"CLI '${cli:-none}', plugin-health '${api:-none}'"
	elif [[ "${cli}" == "${api}" ]]; then
		pass "the CLI and API hold ${name} to the same literal"
	else
		fail "the CLI and API hold ${name} to the same literal" \
			"CLI ${cli}, plugin-health ${api}"
	fi
done
for name in MAX_VERSIONED_PLUGINS MAX_VERSIONS_PER_PLUGIN; do
	cli="$(const_expr "${name}" "${cli_sessions}")"
	api="$(const_expr "${name}" "${plugin_versions_ts}")"
	if [[ -z "${cli}" || -z "${api}" ]]; then
		fail "both ${name}s are still plain integer constants" \
			"CLI '${cli:-none}', plugin-health '${api:-none}'"
	elif (( cli == api )); then
		pass "the CLI and API cap ${name} at the same $(( cli ))"
	else
		fail "the CLI and API cap ${name} at the same number" \
			"CLI $(( cli )), plugin-health $(( api ))"
	fi
done
```

Run: `bash scripts/source-guards.test.sh`
Expected: exit 0, with four new `pass` lines.

- [ ] **Step 9: Prove the guard by ablation**

Use Edit to change the CLI's `MAX_VERSIONS_PER_PLUGIN = 8` to `9`. Run `bash scripts/source-guards.test.sh` and expect a non-zero exit naming `MAX_VERSIONS_PER_PLUGIN`. Revert with Edit.

Then change one character in the CLI's `PLUGIN_VERSION_PATTERN` (e.g. `{1,64}` → `{1,65}`). Expect a failure naming it, then revert. Run the script once more and expect exit 0.

- [ ] **Step 10: Bump the CLI version**

In `apps/cli/package.json`, `"version": "2.20.1"` → `"version": "2.21.0"`. This tag releases the CLI; per the rollout, the API deploys first.

- [ ] **Step 11: Lint**

Run: `pnpm --filter @onlooker/cli lint`
Expected: PASS. Fix findings by hand.

- [ ] **Step 12: Commit**

Use `/git-workflow:commit` with: "Commit apps/cli/src/{sessions.ts,eventlog.ts}, apps/cli/src/__tests__/{sessions,eventlog,api}.test.ts, apps/cli/package.json and scripts/source-guards.test.sh. feat(cli): report which plugin versions ran in each session. Refs ONL-331."

---

### Task 5: the plugin page's API counts sessions per version

**Files:**
- Modify: `apps/api/src/db/plugin-health.ts`
- Test: `apps/api/src/db/plugin-health.test.ts`, `apps/api/src/routes/plugins.test.ts`

**Interfaces:**
- Consumes: `session_summaries.plugin_versions` (Task 3); `compareVersions`, `PLUGIN_VERSION_PATTERN` (Task 2)
- Produces (in the `GET /api/plugins/:name` body):
  - `PluginDetail.versions: VersionCount[]`, newest first, `null` last
  - `interface VersionCount { version: string | null; sessions: number; failed: number; first_seen: string; last_seen: string }`
  - `FailedSession.versions: string[] | null`

- [ ] **Step 1: Let the test helper record versions**

In `apps/api/src/db/plugin-health.test.ts`, change `report`'s options and body:

```ts
/** One session for `machine` with these per-type counts. */
function report(
	session_id: string,
	started_at: string,
	counts_by_type: Record<string, number> | undefined,
	{
		machine = machineId,
		user = userId,
		plugin_versions,
	}: {
		machine?: string;
		user?: string;
		plugin_versions?: Record<string, string[]>;
	} = {},
) {
	return putSessionSummaries(db(), user, machine, [
		{
			session_id,
			started_at,
			ended_at: null,
			event_count: 10,
			counts_by_prefix: { tool: 10 },
			counts_by_type,
			counts_by_project: { aaaaaaaaaaaa: { basis: "remote", event_count: 10 } },
			plugins: [],
			prompts: 1,
			compactions: 0,
			plugin_versions,
		},
	]);
}
```

- [ ] **Step 2: Write the failing aggregation tests**

Append to `apps/api/src/db/plugin-health.test.ts`:

```ts
describe("readPluginDetail / versions", () => {
	it("counts sessions and failures per version, newest first, unknown last", async () => {
		await report(
			"a",
			"2026-12-08T15:00:00Z",
			{ "curator.scan.errored": 1 },
			{ plugin_versions: { curator: ["0.9.2"] } },
		);
		await report(
			"b",
			"2026-12-07T15:00:00Z",
			{ "curator.scan.complete": 1 },
			{ plugin_versions: { curator: ["0.10.0"] } },
		);
		await report(
			"c",
			"2026-12-01T15:00:00Z",
			{ "curator.scan.errored": 1 },
			{ plugin_versions: { curator: ["0.10.0"] } },
		);
		await report("d", "2026-12-02T15:00:00Z", { "curator.scan.complete": 1 });

		const detail = await readPluginDetail(db(), userId, "curator", AT);

		expect(detail?.versions).toEqual([
			{
				version: "0.10.0",
				sessions: 2,
				failed: 1,
				first_seen: "2026-12-01T15:00:00Z",
				last_seen: "2026-12-07T15:00:00Z",
			},
			{
				version: "0.9.2",
				sessions: 1,
				failed: 1,
				first_seen: "2026-12-08T15:00:00Z",
				last_seen: "2026-12-08T15:00:00Z",
			},
			{
				version: null,
				sessions: 1,
				failed: 0,
				first_seen: "2026-12-02T15:00:00Z",
				last_seen: "2026-12-02T15:00:00Z",
			},
		]);
	});

	// An upgrade mid-session: which version failed can't be told apart, and
	// splitting the session between them would be guessing.
	it("counts a session with two versions under both", async () => {
		await report(
			"a",
			"2026-12-08T15:00:00Z",
			{ "curator.scan.errored": 1 },
			{ plugin_versions: { curator: ["0.8.7", "0.8.8"] } },
		);

		const detail = await readPluginDetail(db(), userId, "curator", AT);

		expect(
			detail?.versions.map((v) => [v.version, v.sessions, v.failed]),
		).toEqual([
			["0.8.8", 1, 1],
			["0.8.7", 1, 1],
		]);
	});

	it("counts a session whose map has no entry for this plugin as unknown", async () => {
		await report(
			"a",
			"2026-12-08T15:00:00Z",
			{ "curator.scan.complete": 1 },
			{ plugin_versions: { lineage: ["1.0.0"] } },
		);

		const detail = await readPluginDetail(db(), userId, "curator", AT);

		expect(detail?.versions.map((v) => v.version)).toEqual([null]);
	});

	// The weekly counts' definition of "ran": a version map alone doesn't
	// make a session count for a plugin that had no event in it.
	it("leaves out a session the plugin didn't run in", async () => {
		await report(
			"a",
			"2026-12-08T15:00:00Z",
			{ "lineage.change.recorded": 1 },
			{ plugin_versions: { curator: ["0.8.7"] } },
		);
		await report("b", "2026-12-08T16:00:00Z", { "curator.scan.complete": 1 });

		const detail = await readPluginDetail(db(), userId, "curator", AT);

		expect(detail?.versions).toHaveLength(1);
		expect(detail?.versions[0]).toMatchObject({ version: null, sessions: 1 });
	});

	it("gives each failed session its versions, or null when unknown", async () => {
		await report(
			"a",
			"2026-12-08T15:00:00Z",
			{ "curator.scan.errored": 1 },
			{ plugin_versions: { curator: ["0.8.7"] } },
		);
		await report("b", "2026-12-07T15:00:00Z", { "curator.scan.errored": 1 });

		const detail = await readPluginDetail(db(), userId, "curator", AT);

		expect(detail?.failed_sessions.map((s) => s.versions)).toEqual([
			["0.8.7"],
			null,
		]);
	});

	it("is an empty list for a plugin installed but never heard from", async () => {
		await inventory(machineId, [["curator@onlooker-community", "0.8.7", true]]);

		const detail = await readPluginDetail(db(), userId, "curator", AT);

		expect(detail?.versions).toEqual([]);
	});
});
```

In the existing `describe("malformed stored data", ...)`, add:

```ts
	it.each([
		["not JSON", "not json"],
		["a list where a map belongs", '["0.8.7"]'],
		["a string where a list belongs", '{"curator":"0.8.7"}'],
	])("counts a session whose versions are %s as unknown", async (_label, stored) => {
		await report("a", "2026-12-08T15:00:00Z", { "curator.scan.errored": 1 });
		await db()
			.prepare(
				"UPDATE session_summaries SET plugin_versions = ? WHERE session_id = ?",
			)
			.bind(stored, "a")
			.run();

		const detail = await readPluginDetail(db(), userId, "curator", AT);

		expect(detail?.weeks.at(-1)?.sessions).toBe(1);
		expect(detail?.versions.map((v) => v.version)).toEqual([null]);
		expect(detail?.failed_sessions[0].versions).toBeNull();
	});

	it("keeps the well-formed versions of a list that holds bad ones", async () => {
		await report("a", "2026-12-08T15:00:00Z", { "curator.scan.errored": 1 });
		await db()
			.prepare(
				"UPDATE session_summaries SET plugin_versions = ? WHERE session_id = ?",
			)
			.bind('{"curator":["0.8.7",7,"bad one"]}', "a")
			.run();

		const detail = await readPluginDetail(db(), userId, "curator", AT);

		expect(detail?.failed_sessions[0].versions).toEqual(["0.8.7"]);
	});
```

- [ ] **Step 3: Write the failing route test**

In `apps/api/src/routes/plugins.test.ts`, give `pushSession` a fourth parameter, `extra: Record<string, unknown> = {}`, spread last into the session object (after `compactions: 0,` add `...extra,`). Then in `describe("GET /api/plugins/:name", ...)`:

```ts
	// End to end: a version posted through the upload route comes back on
	// the plugin's page.
	it("returns the versions a machine reported", async () => {
		const access = await signup("v@example.com");
		const machine = await mint(access, "laptop");
		await pushSession(machine.token, { "curator.scan.errored": 1 }, "curator", {
			plugin_versions: { curator: ["0.8.7"] },
		});

		const response = await get(access, `/api/plugins/curator?tz=${TZ}`);

		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			versions: { version: string | null; sessions: number; failed: number }[];
			failed_sessions: { versions: string[] | null }[];
		};
		expect(body.versions).toMatchObject([
			{ version: "0.8.7", sessions: 1, failed: 1 },
		]);
		expect(body.failed_sessions[0].versions).toEqual(["0.8.7"]);
	});
```

- [ ] **Step 4: Run them to verify they fail**

Run: `pnpm --filter @onlooker/api test plugin-health`
Expected: FAIL. `versions` is undefined.

Run: `pnpm --filter @onlooker/api test plugins`
Expected: FAIL. `body.versions` is undefined.

- [ ] **Step 5: Implement**

In `apps/api/src/db/plugin-health.ts`:

1. Add `compareVersions` and `PLUGIN_VERSION_PATTERN` to the `@onlooker/plugin-health` import, keeping its order.

2. In `FailedSession`, after `projects`:

```ts
	/**
	 * The plugin's versions in this session, from plugin_versions (ONL-331).
	 * Null when unknown: a CLI or emitter older than the field, or a stored
	 * value that doesn't parse.
	 */
	versions: string[] | null;
```

3. After `FailedSession`:

```ts
/** One version's sessions in the window (ONL-331). */
export interface VersionCount {
	/** Null for sessions whose version wasn't recorded. */
	version: string | null;
	/** Sessions the plugin ran in, by the weekly counts' definition. */
	sessions: number;
	/** Of those, the ones with at least one failure from it. */
	failed: number;
	/** started_at of the earliest and latest of those sessions. */
	first_seen: string;
	last_seen: string;
}
```

4. In `PluginDetail`, after `failed_sessions`:

```ts
	/**
	 * Every version seen in the window, newest first, unknown last. A session
	 * with two versions counts under both.
	 */
	versions: VersionCount[];
```

5. In `WINDOW_SQL`, change the column list's second line to `counts_by_prefix, counts_by_type, counts_by_project, plugins, plugin_versions`. In `WindowRow`, after `plugins: string;`, add `plugin_versions: string | null;`.

6. After `projectsOf`:

```ts
/**
 * This plugin's versions in one session, or null when unknown. Its own guard
 * rather than place()'s, for the reason projectsOf has one: a value that
 * doesn't parse costs this session its version, not its place in the counts.
 * Upload checked every version; they're checked again because a stored value
 * is whatever the row holds.
 */
function versionsOf(stored: string | null, name: string): string[] | null {
	if (stored === null) return null;
	try {
		const parsed: unknown = JSON.parse(stored);
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
			return null;
		}
		if (!Object.hasOwn(parsed, name)) return null;
		const entry = (parsed as Record<string, unknown>)[name];
		if (!Array.isArray(entry)) return null;
		const versions = entry.filter(
			(v): v is string => typeof v === "string" && PLUGIN_VERSION_PATTERN.test(v),
		);
		return versions.length > 0 ? [...new Set(versions)] : null;
	} catch {
		return null;
	}
}

/** Newest first by compareVersions, the unknown bucket last. */
function byVersion(a: VersionCount, b: VersionCount): number {
	if (a.version === null) return b.version === null ? 0 : 1;
	if (b.version === null) return -1;
	return compareVersions(b.version, a.version);
}

function versionCounts(name: string, placed: Placed[]): VersionCount[] {
	const counts = new Map<string | null, VersionCount>();
	for (const { row, tallies } of placed) {
		// The weekly counts' "ran": weeksFor skips the same sessions.
		const tally = tallies.get(name);
		if (!tally) continue;
		for (const version of versionsOf(row.plugin_versions, name) ?? [null]) {
			const count = counts.get(version) ?? {
				version,
				sessions: 0,
				failed: 0,
				first_seen: row.started_at,
				last_seen: row.started_at,
			};
			count.sessions += 1;
			if (tally.failed > 0) count.failed += 1;
			if (row.started_at < count.first_seen) count.first_seen = row.started_at;
			if (row.started_at > count.last_seen) count.last_seen = row.started_at;
			counts.set(version, count);
		}
	}
	return [...counts.values()].sort(byVersion);
}
```

7. In `readPluginDetail`'s `failed_sessions` map, after `projects: projectsOf(row.counts_by_project),`, add `versions: versionsOf(row.plugin_versions, name),`. In the returned object, after `failed_sessions,`, add `versions: versionCounts(name, placed),`.

8. In the module docstring at the top, after the paragraph that ends "compared with one that fires once a session.", add:

```ts
 *
 * The detail read also counts sessions per plugin version (ONL-331), from the
 * versions the CLI recorded for each session. A session with none recorded
 * counts as an unknown version rather than being left out.
```

- [ ] **Step 6: Run the tests and checks**

Run: `pnpm --filter @onlooker/api test plugin`
Expected: PASS for `plugin-health.test.ts`, `plugin-health-query-plan.test.ts` and `plugins.test.ts`. The query-plan test explains `WINDOW_SQL` itself, so it covers the new column.

Run: `pnpm --filter @onlooker/api typecheck && pnpm --filter @onlooker/api lint`
Expected: PASS

- [ ] **Step 7: Commit**

Use `/git-workflow:commit` with: "Commit apps/api/src/db/plugin-health.ts, apps/api/src/db/plugin-health.test.ts and apps/api/src/routes/plugins.test.ts. feat(api): count a plugin's sessions and failures per version. Refs ONL-331."

---

### Task 6: the web types and the version sentence

**Files:**
- Modify: `apps/web/src/api/pluginsApi.ts`
- Create: `apps/web/src/lib/pluginVersionRates.ts`
- Test: `apps/web/src/__tests__/plugin-version-rates.test.ts` (new)

**Interfaces:**
- Consumes: the response fields from Task 5; `MIN_SESSIONS`, `FLAT_POINTS`, `percent` from `apps/web/src/lib/pluginTrend.ts`
- Produces:
  - `interface VersionCount` in `pluginsApi.ts`, the same shape as the API's
  - `PluginDetail.versions: VersionCount[]` and `FailedSession.versions: string[] | null`
  - `hasKnownVersions(versions: VersionCount[]): boolean`
  - `versionFinding(versions: VersionCount[]): string`
  - `versionRateLabel(version: VersionCount): string`

- [ ] **Step 1: Mirror the types**

In `apps/web/src/api/pluginsApi.ts`, in `FailedSession`, after `projects`:

```ts
	/** Null when the session's version wasn't recorded. */
	versions: string[] | null;
```

After `FailedSession`:

```ts
/** One version's sessions in the window (ONL-331). */
export interface VersionCount {
	/** Null for the sessions whose version wasn't recorded. */
	version: string | null;
	sessions: number;
	failed: number;
	first_seen: string;
	last_seen: string;
}
```

In `PluginDetail`, after `failed_sessions`:

```ts
	/** Newest first, unknown last: the API's order, which the page keeps. */
	versions: VersionCount[];
```

- [ ] **Step 2: Write the failing tests**

`apps/web/src/__tests__/plugin-version-rates.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import type { VersionCount } from "../api/pluginsApi";
import {
	hasKnownVersions,
	versionFinding,
	versionRateLabel,
} from "../lib/pluginVersionRates";

function v(
	version: string | null,
	sessions: number,
	failed: number,
): VersionCount {
	return {
		version,
		sessions,
		failed,
		first_seen: "2026-11-01T10:00:00Z",
		last_seen: "2026-12-01T10:00:00Z",
	};
}

describe("versionFinding", () => {
	it("says the newest version fails more than the one before", () => {
		expect(versionFinding([v("0.9.2", 10, 4), v("0.9.1", 20, 2)])).toBe(
			"0.9.2 failed in 40% of its sessions, up from 10% on 0.9.1.",
		);
	});

	it("says the newest version fails less", () => {
		expect(versionFinding([v("0.9.2", 10, 1), v("0.9.1", 10, 4)])).toBe(
			"0.9.2 failed in 10% of its sessions, down from 40% on 0.9.1.",
		);
	});

	// 15% against 10% is 4.999… points in floating point; trendOf's rounding
	// makes it the five it is.
	it("calls exactly five points a change", () => {
		expect(versionFinding([v("0.9.2", 20, 3), v("0.9.1", 20, 2)])).toBe(
			"0.9.2 failed in 15% of its sessions, up from 10% on 0.9.1.",
		);
	});

	it("says about the same under five points", () => {
		expect(versionFinding([v("0.9.2", 10, 1), v("0.9.1", 20, 2)])).toBe(
			"0.9.2 fails about as often as 0.9.1.",
		);
	});

	it.each([
		["the newest has too few sessions", [v("0.9.2", 4, 4), v("0.9.1", 20, 2)]],
		["the one before has too few", [v("0.9.2", 20, 4), v("0.9.1", 4, 0)]],
		["only one version is known", [v("0.9.2", 20, 4), v(null, 40, 2)]],
		["nothing is known", [v(null, 40, 2)]],
		["nothing ran", []],
	])("declines when %s", (_label, versions) => {
		expect(versionFinding(versions)).toBe(
			"Not enough sessions on two versions to compare yet.",
		);
	});
});

describe("versionRateLabel", () => {
	it("gives the rate at five sessions or more", () => {
		expect(versionRateLabel(v("0.9.2", 5, 2))).toBe("40%");
	});

	it("won't call a rate under five sessions", () => {
		expect(versionRateLabel(v("0.9.2", 4, 2))).toBe("too few to call");
	});
});

describe("hasKnownVersions", () => {
	it("is false when every entry is unknown, or there are none", () => {
		expect(hasKnownVersions([v(null, 10, 1)])).toBe(false);
		expect(hasKnownVersions([])).toBe(false);
	});

	it("is true with one known version", () => {
		expect(hasKnownVersions([v("0.9.2", 1, 0), v(null, 10, 1)])).toBe(true);
	});
});
```

- [ ] **Step 3: Run them to verify they fail**

Run: `pnpm --filter @onlooker/web test plugin-version-rates`
Expected: FAIL. The module doesn't exist.

- [ ] **Step 4: Write the module**

`apps/web/src/lib/pluginVersionRates.ts`:

```ts
/**
 * Did a version break it (ONL-331)? The API counts sessions per version; the
 * sentence and the labels the plugin page shows are made here, with the same
 * thresholds and rounding as the weekly trend in pluginTrend.ts.
 *
 * Takes the versions in the API's order, newest first and unknown last, and
 * doesn't sort them again: compareVersions lives in packages/plugin-health
 * and the API has already applied it.
 */

import type { VersionCount } from "../api/pluginsApi";
import { FLAT_POINTS, MIN_SESSIONS, percent } from "./pluginTrend";

const DECLINE = "Not enough sessions on two versions to compare yet.";

/** Whether any session recorded a version. If none did, the page says why. */
export function hasKnownVersions(versions: VersionCount[]): boolean {
	return versions.some((v) => v.version !== null);
}

/**
 * The newest known version against the next one down. Both need
 * MIN_SESSIONS, and a change under FLAT_POINTS reads as "about as often".
 */
export function versionFinding(versions: VersionCount[]): string {
	const [newest, previous] = versions.filter((v) => v.version !== null);
	if (
		!newest ||
		!previous ||
		newest.sessions < MIN_SESSIONS ||
		previous.sessions < MIN_SESSIONS
	) {
		return DECLINE;
	}
	const now = newest.failed / newest.sessions;
	const was = previous.failed / previous.sessions;
	// trendOf's rounding: 0.15 - 0.10 is 4.999999999999999 points otherwise.
	const points = Math.round((now - was) * 1e8) / 1e6;
	if (Math.abs(points) < FLAT_POINTS) {
		return `${newest.version} fails about as often as ${previous.version}.`;
	}
	return `${newest.version} failed in ${percent(now)} of its sessions, ${points > 0 ? "up" : "down"} from ${percent(was)} on ${previous.version}.`;
}

/** A version's rate, or "too few to call" under MIN_SESSIONS. */
export function versionRateLabel(version: VersionCount): string {
	return version.sessions < MIN_SESSIONS
		? "too few to call"
		: percent(version.failed / version.sessions);
}
```

- [ ] **Step 5: Run the tests and checks**

Run: `pnpm --filter @onlooker/web test plugin-version-rates`
Expected: PASS

Run: `pnpm --filter @onlooker/web lint`
Expected: PASS. Skip typecheck here: `plugin-detail-page.test.tsx`'s fixtures are untyped, so it passes either way, and Task 7 runs it.

- [ ] **Step 6: Commit**

Use `/git-workflow:commit` with: "Commit apps/web/src/api/pluginsApi.ts, apps/web/src/lib/pluginVersionRates.ts and apps/web/src/__tests__/plugin-version-rates.test.ts. feat(web): say whether a plugin's newest version fails more than the last. Refs ONL-331."

---

### Task 7: the "Failure rate by version" panel

**Files:**
- Modify: `apps/web/src/pages/PluginDetailPage.tsx`
- Modify: `apps/web/src/lib/pluginVersions.ts` (docstring only)
- Test: `apps/web/src/__tests__/plugin-detail-page.test.tsx`

**Interfaces:**
- Consumes: `hasKnownVersions`, `versionFinding`, `versionRateLabel` (Task 6); `PluginDetail.versions` and `FailedSession.versions`

- [ ] **Step 1: Give the fixture versions**

In `apps/web/src/__tests__/plugin-detail-page.test.tsx`'s `detail()`, add `versions: ["0.7.1"],` to the failed session after `projects`, and add after `failed_sessions`:

```ts
		versions: [
			{
				version: "0.7.1",
				sessions: 10,
				failed: 6,
				first_seen: "2026-11-20T10:00:00Z",
				last_seen: "2026-12-08T15:00:00Z",
			},
			{
				version: "0.6.4",
				sessions: 20,
				failed: 2,
				first_seen: "2026-09-20T10:00:00Z",
				last_seen: "2026-11-19T10:00:00Z",
			},
			{
				version: null,
				sessions: 3,
				failed: 0,
				first_seen: "2026-09-15T10:00:00Z",
				last_seen: "2026-10-01T10:00:00Z",
			},
		],
```

- [ ] **Step 2: Write the failing tests**

Inside `describe("PluginDetailPage", ...)`:

```ts
	it("puts the version panel right after the weekly chart", async () => {
		mocks.getPlugin.mockResolvedValue(detail());
		renderAt();
		await screen.findByTestId("version-finding");
		const titles = screen
			.getAllByRole("heading")
			.map((h) => h.textContent ?? "");
		const week = titles.findIndex((t) => t.includes("Failure rate by week"));
		expect(titles[week + 1]).toContain("Failure rate by version");
	});

	it("compares the newest version with the one before", async () => {
		mocks.getPlugin.mockResolvedValue(detail());
		renderAt();
		expect(await screen.findByTestId("version-finding")).toHaveTextContent(
			"0.7.1 failed in 60% of its sessions, up from 10% on 0.6.4.",
		);
	});

	it("lists each version's rate, and names the unknown one", async () => {
		mocks.getPlugin.mockResolvedValue(detail());
		renderAt();
		const table = await screen.findByTestId("version-table");
		const rows = within(table).getAllByRole("row").slice(1);
		expect(rows.map((r) => r.textContent)).toEqual([
			expect.stringContaining("60%"),
			expect.stringContaining("10%"),
			expect.stringContaining("too few to call"),
		]);
		expect(rows[2]).toHaveTextContent("unknown");
	});

	it.each([
		["no version entries", []],
		[
			"only unknown ones",
			[
				{
					version: null,
					sessions: 30,
					failed: 3,
					first_seen: "2026-09-15T10:00:00Z",
					last_seen: "2026-12-08T10:00:00Z",
				},
			],
		],
	])("says why there are no versions when it has %s", async (_label, versions) => {
		mocks.getPlugin.mockResolvedValue(detail({ versions }));
		renderAt();
		expect(
			await screen.findByText(
				"No versions recorded yet. Sessions record plugin versions once the plugins and the onlooker CLI are upgraded.",
			),
		).toBeInTheDocument();
		expect(screen.queryByTestId("version-table")).not.toBeInTheDocument();
	});

	it("shows each failed session's version", async () => {
		mocks.getPlugin.mockResolvedValue(detail());
		renderAt();
		const list = await screen.findByTestId("failed-sessions");
		expect(list).toHaveTextContent("0.7.1");
	});
```

- [ ] **Step 3: Run them to verify they fail**

Run: `pnpm --filter @onlooker/web test plugin-detail-page`
Expected: FAIL. The new tests can't find the panel; the existing tests still pass.

- [ ] **Step 4: Render the panel**

In `apps/web/src/pages/PluginDetailPage.tsx`:

1. Add the import, keeping biome's order:

```ts
import {
	hasKnownVersions,
	versionFinding,
	versionRateLabel,
} from "../lib/pluginVersionRates";
```

2. Replace the header comment's last two sentences ("Versions come from each machine's current inventory; which version ran in a past session isn't recorded yet.") with: "Which version ran in each session comes from the CLI (ONL-331); which version each machine runs today comes from its inventory."

3. After `when`:

```ts
function day(iso: string): string {
	return new Date(iso).toLocaleDateString(undefined, {
		month: "short",
		day: "numeric",
	});
}
```

4. Directly after the `</Panel>` that closes "Failure rate by week":

```tsx
			<Panel title="Failure rate by version">
				{hasKnownVersions(detail.versions) ? (
					<>
						<p
							data-testid="version-finding"
							style={{ margin: "0 0 var(--space-2)" }}
						>
							{versionFinding(detail.versions)}
						</p>
						<table
							data-testid="version-table"
							style={{ borderCollapse: "collapse", width: "100%" }}
						>
							<thead>
								<tr style={muted}>
									<th scope="col" style={{ textAlign: "left" }}>
										Version
									</th>
									<th scope="col" style={{ textAlign: "left" }}>
										Sessions
									</th>
									<th scope="col" style={{ textAlign: "left" }}>
										% failed
									</th>
									<th scope="col" style={{ textAlign: "left" }}>
										First seen
									</th>
									<th scope="col" style={{ textAlign: "left" }}>
										Last seen
									</th>
								</tr>
							</thead>
							<tbody>
								{detail.versions.map((v) => (
									<tr key={v.version ?? "unknown"}>
										<td style={{ fontFamily: "var(--font-data)" }}>
											{v.version ?? "unknown"}
										</td>
										<td>{v.sessions}</td>
										<td>{versionRateLabel(v)}</td>
										<td style={muted}>{day(v.first_seen)}</td>
										<td style={muted}>{day(v.last_seen)}</td>
									</tr>
								))}
							</tbody>
						</table>
					</>
				) : (
					<p style={{ margin: 0, color: PALETTE.muted }}>
						No versions recorded yet. Sessions record plugin versions once the
						plugins and the onlooker CLI are upgraded.
					</p>
				)}
			</Panel>
```

5. In the failed-session row, directly after `<span>{s.machine_name}</span>`:

```tsx
								{s.versions ? (
									<span style={{ fontFamily: "var(--font-data)" }}>
										{s.versions.join(", ")}
									</span>
								) : null}
```

6. In `apps/web/src/lib/pluginVersions.ts`, change the docstring's "From each machine's current inventory only: which version ran in a past session isn't recorded yet (ONL-327's follow-ups)." to "From each machine's current inventory: what is installed now. Which version ran in a past session is the version panel's (ONL-331)."

- [ ] **Step 5: Run the tests and checks**

Run: `pnpm --filter @onlooker/web test plugin`
Expected: PASS for every plugin test file.

Run: `pnpm --filter @onlooker/web typecheck && pnpm --filter @onlooker/web lint`
Expected: PASS

- [ ] **Step 6: Commit**

Use `/git-workflow:commit` with: "Commit apps/web/src/pages/PluginDetailPage.tsx, apps/web/src/lib/pluginVersions.ts and apps/web/src/__tests__/plugin-detail-page.test.tsx. feat(web): show each plugin version's failure rate on its page. Refs ONL-331."

---

### Task 8: seed librarian's two versions

**Files:**
- Modify: `apps/api/scripts/seed-dev/fixtures.ts` (`SessionBody`, `SessionRow`, `trendRows`, `sessions`)
- Test: `apps/api/scripts/seed-dev/fixtures.test.ts` (`describe("seed sessions")`)

**Interfaces:**
- Consumes: the upload contract from Task 3. The seed posts through the route, so a bad map fails the seed.

- [ ] **Step 1: Write the failing test**

In `apps/api/scripts/seed-dev/fixtures.test.ts`, inside `describe("seed sessions", ...)`, after "runs two versions of historian across dev's machines":

```ts
	// ONL-331: the version panel needs two versions with enough sessions each
	// and a clear gap. librarian is the plugin whose trend reads worse, so its
	// versions explain it: the newer one, which seed-desktop's inventory
	// lists, fails far more often.
	it("gives librarian two versions that fail at clearly different rates", () => {
		const byVersion = new Map<string, { ran: number; failed: number }>();
		for (const s of all) {
			const versions = s.body.plugin_versions?.librarian;
			if (!versions) continue;
			const roles = Object.keys(s.body.counts_by_type ?? {})
				.filter((t) => t.startsWith("librarian."))
				.map(roleOf);
			for (const version of versions) {
				const count = byVersion.get(version) ?? { ran: 0, failed: 0 };
				count.ran += 1;
				if (roles.includes("failed")) count.failed += 1;
				byVersion.set(version, count);
			}
		}

		expect([...byVersion.keys()].sort()).toEqual(["0.9.0", "1.0.0"]);
		const newer = byVersion.get("1.0.0") ?? { ran: 0, failed: 0 };
		const older = byVersion.get("0.9.0") ?? { ran: 0, failed: 0 };
		expect(newer.ran).toBeGreaterThanOrEqual(5);
		expect(older.ran).toBeGreaterThanOrEqual(5);
		expect(
			(newer.failed / newer.ran - older.failed / older.ran) * 100,
		).toBeGreaterThanOrEqual(5);
	});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `pnpm --filter @onlooker/api test fixtures`
Expected: FAIL. `plugin_versions` doesn't exist on `SessionBody`, and no session has one.

- [ ] **Step 3: Seed the versions**

In `apps/api/scripts/seed-dev/fixtures.ts`:

1. In `SessionBody`, after `subordinate?: boolean;`:

```ts
	/** Plugin -> the versions that ran (ONL-331). Absent for an older CLI. */
	plugin_versions?: Record<string, string[]>;
```

2. Change `SessionRow`'s doc comment and type:

```ts
/** [machine, days ago, hours back, minutes long (null: running), profile, projects, spawned?, versions?] */
type SessionRow = [
	string,
	number,
	number,
	number | null,
	keyof typeof PROFILES,
	[string, "remote" | "root", number][],
	spawned?: true,
	versions?: Record<string, string[]>,
];
```

3. In `trendRows`' doc comment, after the librarian bullet ("- librarian fails more often in the last four weeks (worse),"), add a line:

```ts
 *   on 1.0.0, the version seed-desktop lists, against 0.9.0 before (ONL-331),
```

4. In `trendRows`, change the librarian `rows.push` to pass the version:

```ts
		// librarian: fails 2 runs in 3 recently, 1 in 6 before. The recent
		// runs are 1.0.0 and the earlier ones 0.9.0, so the version panel
		// says what the trend does.
		rows.push([
			"seed-desktop",
			day,
			1,
			30,
			(recent ? n % 3 !== 0 : n % 6 === 0) ? "librarianFailed" : "librarian",
			[[P.onlookerHttps, "remote", 80]],
			undefined,
			{ librarian: [recent ? "1.0.0" : "0.9.0"] },
		]);
```

(This replaces the existing `// librarian: fails 2 runs in 3 recently, 1 in 6 before.` comment and push.)

5. In `sessions`, destructure the new element and set it:

```ts
			(
				[machine, days, hours, minutes, profileName, projects, spawned, versions],
				index,
			) => {
```

and after `if (spawned) body.subordinate = true;`:

```ts
				if (versions) body.plugin_versions = versions;
```

- [ ] **Step 4: Run the seed tests**

Run: `pnpm --filter @onlooker/api test fixtures`
Expected: PASS, including every "reads the four trends in …" case. Versions change no counts.

Run: `pnpm --filter @onlooker/api test seed`
Expected: PASS

- [ ] **Step 5: See it locally**

Follow `apps/api/DEV.md` to start the API and web against a freshly migrated local D1, then `pnpm seed:dev`. Open `/plugins/librarian` and check:
- "Failure rate by version" sits right after the weekly chart.
- The sentence reads "1.0.0 failed in N% of its sessions, up from M% on 0.9.0.", with N around 64 and M around 18; the exact numbers move with the weekday.
- The table has 1.0.0, 0.9.0 and unknown. Unknown is the week's two librarian sessions, shown as "too few to call".
- `/plugins/curator` shows the empty-state sentence.
- At 375px wide, the page doesn't scroll sideways. Check as ONL-327 did, with a 390px iframe if the window won't resize.

Report what you saw. Don't claim the page works without having seen it.

- [ ] **Step 6: Commit**

Use `/git-workflow:commit` with: "Commit apps/api/scripts/seed-dev/fixtures.ts and fixtures.test.ts. chore(api): seed librarian on two versions so the version panel has a story. Refs ONL-331."

- [ ] **Step 7: Whole-repo gate**

Run: `pnpm test && pnpm typecheck && pnpm lint && bash scripts/source-guards.test.sh`
Expected: all pass. Report the failing output if anything fails.

---

### Task 9: ecosystem stamps the version on every event

**Precondition:** Task 1's release is published to npm. Run `npm view @onlooker-community/schema version` and confirm it is the version recorded in Task 1's ledger entry. `curl -s https://schema.onlooker.dev/schemas/event.v1.json | grep -c plugin_version` must print `1`. If either fails, stop and report: the release isn't out.

**Files:**
- Modify: `scripts/lib/onlooker-event.mjs` (new helpers above `buildCanonicalEvent`, and one line in it)
- Create: `test/node/plugin-version.test.mjs`
- Modify: `package.json` (`@onlooker-community/schema` devDependency), `package-lock.json` (via `npm install`)

**Interfaces:**
- Consumes: the released schema (Task 1)
- Produces: events whose `plugin` matches the hook plugin's manifest `name` carry `plugin_version`

- [ ] **Step 1: Make the worktree and bump the schema**

```bash
cd ~/src/github.com/onlooker-community/ecosystem
git fetch origin
git worktree list
git worktree add ../ecosystem-onl-331 -b meagan/onl-331-plugin-version origin/main
cd ../ecosystem-onl-331
```

In `package.json`, with Edit, change `"@onlooker-community/schema": "^3.13.0"` to `"^<released version>"`, e.g. `"^3.14.0"`. Then run `npm install` to refresh `package-lock.json`.

Every later step in this task runs in `~/src/github.com/onlooker-community/ecosystem-onl-331`.

- [ ] **Step 2: Write the failing tests**

`test/node/plugin-version.test.mjs`:

```js
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { validate } from '@onlooker-community/schema';
import { buildCanonicalEvent } from '../../scripts/lib/onlooker-event.mjs';

// ONL-331. The emitter stamps plugin_version from the hook's own plugin root.
// Each test points at a fresh root: the emitter caches a manifest per root for
// the life of the process, which is the behavior under test, not a hazard.

const roots = [];

/** A plugin root holding `manifest` as its plugin.json; a string is written as-is. */
function pluginRoot(manifest) {
  const root = mkdtempSync(join(tmpdir(), 'onlooker-plugin-root-'));
  roots.push(root);
  if (manifest !== undefined) {
    mkdirSync(join(root, '.claude-plugin'));
    writeManifest(root, manifest);
  }
  return root;
}

function writeManifest(root, manifest) {
  writeFileSync(
    join(root, '.claude-plugin', 'plugin.json'),
    typeof manifest === 'string' ? manifest : JSON.stringify(manifest),
  );
}

/** Builds one event as `plugin` with CLAUDE_PLUGIN_ROOT set to `root`, then restores it. */
function emitAs(plugin, root) {
  const before = process.env.CLAUDE_PLUGIN_ROOT;
  if (root === undefined) delete process.env.CLAUDE_PLUGIN_ROOT;
  else process.env.CLAUDE_PLUGIN_ROOT = root;
  const onlookerDir = mkdtempSync(join(tmpdir(), 'onlooker-version-dir-'));
  roots.push(onlookerDir);
  try {
    return buildCanonicalEvent({
      onlookerDir,
      plugin,
      session_id: 'plugin-version-test',
      event_type: 'tool.file.read',
      payload: { path: '/a' },
    });
  } finally {
    if (before === undefined) delete process.env.CLAUDE_PLUGIN_ROOT;
    else process.env.CLAUDE_PLUGIN_ROOT = before;
  }
}

after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

test('stamps the version from the hook plugin manifest, and the schema accepts it', () => {
  const event = emitAs('curator', pluginRoot({ name: 'curator', version: '0.8.7' }));
  assert.equal(event.plugin_version, '0.8.7');
  assert.equal(validate(event).valid, true);
});

test('leaves it out when CLAUDE_PLUGIN_ROOT is unset', () => {
  assert.equal('plugin_version' in emitAs('curator', undefined), false);
});

for (const [label, manifest] of [
  ['the manifest is missing', undefined],
  ['the manifest is not JSON', '{'],
  ['the version is not a string', { name: 'curator', version: 87 }],
  ['the version has the wrong shape', { name: 'curator', version: '0.8 beta' }],
  ['the version is empty', { name: 'curator', version: '' }],
  // The emitter file is shared: ecosystem's own hooks emit as "onlooker" from
  // a root named "ecosystem", and must not claim ecosystem's version.
  ['the manifest names another plugin', { name: 'ecosystem', version: '0.89.5' }],
]) {
  test(`leaves it out when ${label}, and still builds the event`, () => {
    const event = emitAs('curator', pluginRoot(manifest));
    assert.equal('plugin_version' in event, false);
    assert.equal(event.event_type, 'tool.file.read');
  });
}

test('reads a root\'s manifest once per process', () => {
  const root = pluginRoot({ name: 'curator', version: '0.8.7' });
  assert.equal(emitAs('curator', root).plugin_version, '0.8.7');
  writeManifest(root, { name: 'curator', version: '0.8.8' });
  assert.equal(emitAs('curator', root).plugin_version, '0.8.7');
});
```

- [ ] **Step 3: Run them to verify they fail**

Run: `ONLOOKER_VALIDATE=1 node --test test/node/plugin-version.test.mjs`
Expected: FAIL on the "stamps" and "reads … once" tests. `plugin_version` is undefined. The "leaves it out" tests pass already.

- [ ] **Step 4: Stamp the version**

In `scripts/lib/onlooker-event.mjs`, directly above `export function buildCanonicalEvent(`:

```js
// The schema's plugin_version (event.v1.json): 1 to 64 letters, digits, '.',
// '+' or '-'. Inlined for the same zero-dependency reason as the constants
// above.
const PLUGIN_VERSION = /^(?=.{1,64}$)[0-9A-Za-z.+-]+$/;

// Manifests read so far, by plugin root. A hook process emits for one plugin,
// so in practice this is one read per process; keyed by root rather than held
// as one value so tests can point at several roots in one run. A failed read
// is cached as null, so a broken manifest costs one read, not one per event.
const manifests = new Map();

function manifestAt(root) {
  if (!manifests.has(root)) {
    let manifest = null;
    try {
      const parsed = JSON.parse(readFileSync(join(root, '.claude-plugin', 'plugin.json'), 'utf8'));
      if (typeof parsed?.name === 'string' && typeof parsed.version === 'string' && PLUGIN_VERSION.test(parsed.version)) {
        manifest = { name: parsed.name, version: parsed.version };
      }
    } catch {
      // Missing or unreadable: no version, and the event goes out anyway.
    }
    manifests.set(root, manifest);
  }
  return manifests.get(root);
}

/**
 * The version of `plugin` that is running, or undefined (ONL-331).
 *
 * Read from CLAUDE_PLUGIN_ROOT, not from this file's own location: plugins
 * run the newest cached ecosystem's copy of this emitter (see
 * curator-emit.sh), so where this file sits says nothing about who called it.
 * Claude Code sets CLAUDE_PLUGIN_ROOT to the hook's own plugin, and a child
 * process inherits it.
 *
 * Only when the manifest's name is the event's plugin. Ecosystem's own hooks
 * emit as "onlooker" from a root named "ecosystem"; stamping ecosystem's
 * version on those would attribute it to a plugin that never had one.
 */
function pluginVersionFor(plugin) {
  const root = process.env.CLAUDE_PLUGIN_ROOT;
  if (!root) return undefined;
  const manifest = manifestAt(root);
  return manifest?.name === plugin ? manifest.version : undefined;
}
```

In `buildCanonicalEvent`, directly after `if (token_count !== undefined) event.token_count = token_count;`:

```js
  const plugin_version = pluginVersionFor(plugin);
  if (plugin_version !== undefined) event.plugin_version = plugin_version;
```

- [ ] **Step 5: Run the tests**

Run: `ONLOOKER_VALIDATE=1 node --test test/node/plugin-version.test.mjs`
Expected: PASS

Run: `npm run test:schema`
Expected: PASS. That includes `schema-published.test.mjs` against the live schema, and `emitter-validation-gate.test.mjs`.

Run: `npm run test:bats`
Expected: PASS. If a bats suite sets `CLAUDE_PLUGIN_ROOT` to a real plugin and checks an exact event, that event now carries `plugin_version`. Add the field to that expectation. Don't unset the variable.

Run: `npx @biomejs/biome lint scripts/lib/onlooker-event.mjs test/node/plugin-version.test.mjs` if the repo lints JS (check `package.json`'s scripts), and fix findings by hand.

- [ ] **Step 6: Commit**

Use `/git-workflow:commit` with: "Commit scripts/lib/onlooker-event.mjs, test/node/plugin-version.test.mjs, package.json and package-lock.json. feat: stamp each event with the version of the plugin that sent it, so the hosted plugin pages can tie failures to a version. Refs ONL-331." Match the scope ecosystem's recent `git log` uses for emitter changes.

- [ ] **Step 7: Open the PR**

Use `/git-workflow:pr` for branch `meagan/onl-331-plugin-version` against `main`. The merge, and the release-please PR after it, are the user's.

---

## Rollout

After the onlooker PR merges (the user's call):

1. **Schema** is released (Task 1). Check `npm view @onlooker-community/schema version`, and that schema.onlooker.dev serves `plugin_version`.
2. **Ecosystem** is released (Task 9).
3. **Deploy the API**, which runs migration 0025, before the CLI's 2.21.0 tag publishes. An old API ignores the field, so the order costs nothing if reversed. It only means the first synced sessions lose their versions.
4. **On this machine:**
   - Update the ecosystem plugin and restart Claude Code. A merged release isn't installed code.
   - Install CLI 2.21.0.
   - In a new session, check the real log:

     ```bash
     tail -n 5000 ~/.onlooker/logs/onlooker-events.jsonl | jq -r 'select(.plugin_version) | "\(.plugin) \(.plugin_version)"' | sort | uniq -c
     ```

     - Expected: lines such as `curator 0.8.7`, matching each plugin's `plugin.json`.
     - The same query filtered to `.plugin == "onlooker"` prints nothing.
     - If every line is missing, `CLAUDE_PLUGIN_ROOT` isn't reaching the emitter the way the design assumes. Stop and debug that before anything else.
5. Run `onlooker sync`. Open `/plugins/curator` in production: its version panel lists the version that just ran.
