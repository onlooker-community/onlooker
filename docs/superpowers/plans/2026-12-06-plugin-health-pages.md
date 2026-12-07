# Plugin Health Pages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `/plugins` and `/plugins/:name` to the web app. Together they answer "is this plugin getting better or worse?" with a 12-week failure rate, the sessions that failed, and which machine runs which version.

**Architecture:** A new `packages/plugin-health` holds the event classification that both the API and the web app use. Two session-authenticated API routes read 12 weeks of `session_summaries` plus the user's machine inventories in one pass, and return weekly counts. The web app turns those counts into rates, trends and sentences, then renders them.

**Tech Stack:**
- pnpm workspaces + turbo
- Cloudflare Workers + D1 (`apps/api`, vitest with `@cloudflare/vitest-pool-workers`)
- React 18 + react-router 6 (`apps/web`, vitest + Testing Library)
- `@onlooker-community/schema@3.8.0` (`event-roles` subpath)

Spec: `docs/superpowers/specs/2026-12-06-plugin-health-pages-design.md`. Linear: ONL-327.

## Global Constraints

- **Failure rate** = sessions where the plugin had ≥1 `failed`-role event ÷ sessions where it had any non-observed event. A session counts once, however many failures it had.
- **Window** = 12 weeks (`WINDOW_WEEKS = 12`). Weeks start Monday at local midnight in the IANA `tz` the browser sends. Week keys are `"YYYY-MM-DD"`.
- **Trend:** the last 4 weeks (`PERIOD_WEEKS = 4`) against the 4 before them. **Flat** when the change is under 5 percentage points (`FLAT_POINTS = 5`). **Thin** (flat, worded as "too few sessions to call") when either period has fewer than 5 sessions (`MIN_SESSIONS = 5`).
- **Failed sessions** on the detail page are capped at 25 (`FAILED_SESSIONS_LIMIT = 25`), newest first.
- **Validation:** `tz` is required. Invalid → 400 `invalid_timezone`; there's no UTC fallback. Names that don't match `^[a-z][a-z0-9_-]{0,63}$` (the plugin segment of what ingest accepts as an event type, so every listed name has a page) → 404 `not_found`.
- **The Onlooker marketplace id** is `onlooker-community`. A plugin's inventory id is `<name>@onlooker-community`.
- **The schema** is imported only from `@onlooker-community/schema/event-roles`, never from the package root, because the root loads `node:fs`. Its version is pinned exactly at `3.8.0` everywhere.
- **The docs link** is `https://onlooker.dev/plugins/<name>`, shown only for plugins in `EMITTERS`.
- **Editing files:** edit tracked files with Edit/Write, never `sed -i` or heredocs (project CLAUDE.md). No step runs `biome check --write` or `lint:fix`. Fix lint findings by hand with Edit.
- **Running one test file:** put the filter straight after `test`, with **no `--`**, e.g. `pnpm --filter @onlooker/api test plugin-health`. Adding `--` runs the whole suite.
- **Commits** go through `/git-workflow:commit`: conventional commit, mood emoji, American English, body ends with `Refs ONL-327`.
- **Code style:** match the surrounding code's comment density. This codebase explains *why* in comments, and new code should too.

## File Structure

**New package `packages/plugin-health/`**
- `package.json`, `tsconfig.json`, `biome.json`, `vitest.config.ts`: copied from `packages/api-contract`
- `src/index.ts`: public exports
- `src/tallies.ts`: `pluginOf`, `pluginTallies`, `PluginTally` (moved from web)
- `src/tallies.test.ts`
- `src/installed.ts`: `ONLOOKER_MARKETPLACE`, `EMITTERS`, `InventoryLike`, `installedOnlookerPlugins` (moved from web)
- `src/installed.test.ts`

**API (`apps/api/`)**
- `src/utils/weeks.ts` + `src/utils/weeks.test.ts`: timezone week math
- `src/db/plugin-health.ts` + `src/db/plugin-health.test.ts`: the reads and aggregation
- `src/db/plugin-health-query-plan.test.ts`: proves the window read uses the index
- `src/routes/plugins.ts` + `src/routes/plugins.test.ts`: the two handlers
- Modify `src/router.ts`: two routes
- Modify `package.json`: dependencies
- Modify `scripts/seed-dev/fixtures.ts` and `fixtures.test.ts`: 12 weeks of trend data

**Contract (`packages/api-contract/src/index.ts`):** cases for both routes

**Web (`apps/web/`)**
- `src/api/pluginsApi.ts`: client and mirrored types
- Modify `src/api/mockApi.ts`: empty list, 404, 400
- Modify `src/api/config.ts`: `WEBSITE_ORIGIN`
- `src/lib/pluginPath.ts`, `src/lib/pluginTrend.ts`, `src/lib/pluginVersions.ts`: pure helpers
- `src/components/Sparkline.tsx`, `src/components/FailureRateChart.tsx`
- `src/pages/PluginsPage.tsx`, `src/pages/PluginDetailPage.tsx`
- Modify `src/lib/pluginActivity.ts`, `src/lib/installedPlugins.ts`: re-export from the package
- Modify `src/components/sections.ts`, `src/App.tsx`, `src/monitoring.provider.ts`, `src/components/HomePluginsPanel.tsx`
- Tests: `src/__tests__/{plugin-trend,plugin-versions,failure-rate-chart,plugins-page,plugin-detail-page}.test.ts(x)`. `shell-headings.test.tsx` and `home-plugins-panel.test.tsx` are modified.

---

### Task 1: `packages/plugin-health`, with classification moved out of web

This task changes no behavior. The functions move, and web re-exports them so every existing import keeps working.

**Files:**
- Create: `packages/plugin-health/{package.json,tsconfig.json,biome.json,vitest.config.ts}`
- Create: `packages/plugin-health/src/{index.ts,tallies.ts,tallies.test.ts,installed.ts,installed.test.ts}`
- Modify: `apps/web/src/lib/pluginActivity.ts` (remove `PluginTally`, `pluginOf`, `pluginTallies`; re-export)
- Modify: `apps/web/src/lib/installedPlugins.ts` (remove `ONLOOKER_MARKETPLACE`, `EMITTERS`, `installedOnlookerPlugins`; re-export)
- Modify: `apps/web/src/__tests__/plugin-activity.test.ts` (the `pluginTallies` describe block moves out)
- Modify: `apps/web/package.json`, `apps/api/package.json` (add the dependency)

**Interfaces:**
- Produces (from `@onlooker/plugin-health`):
  - `pluginOf(type: string): string`
  - `pluginTallies(countsByType: Record<string, number>): Map<string, PluginTally>`
  - `interface PluginTally { output; skipped; failed; lifecycle; unknown: number }`
  - `ONLOOKER_MARKETPLACE = "onlooker-community"`
  - `EMITTERS: ReadonlySet<string>`
  - `interface InventoryLike { plugins: { id: string; scopes: { enabled: boolean | null }[] }[] }`
  - `installedOnlookerPlugins(inventories: InventoryLike[]): string[]`

- [ ] **Step 1: Scaffold the package**

`packages/plugin-health/package.json`:
```json
{
	"name": "@onlooker/plugin-health",
	"private": true,
	"description": "How a plugin's events are classified and when a plugin counts as installed, shared by apps/api and apps/web so the two can't count a failure differently",
	"type": "module",
	"exports": {
		".": "./src/index.ts"
	},
	"sideEffects": false,
	"scripts": {
		"lint": "biome check src",
		"lint:fix": "biome check --write src",
		"test": "vitest run",
		"typecheck": "tsc --noEmit",
		"clean": "rimraf node_modules .turbo"
	},
	"dependencies": {
		"@onlooker-community/schema": "3.8.0"
	},
	"devDependencies": {
		"@onlooker/config-biome": "workspace:*",
		"@onlooker/config-typescript": "workspace:*",
		"typescript": "^5.6.3",
		"vitest": "^4.1.9"
	}
}
```

Copy `tsconfig.json`, `biome.json` and `vitest.config.ts` from `packages/api-contract/` unchanged. Read each one first and Write it to the new path.

Add `"@onlooker/plugin-health": "workspace:*"` to `dependencies` in `apps/web/package.json` and `apps/api/package.json`, in alphabetical position. Also add `"@onlooker-community/schema": "3.8.0"` to `apps/api/package.json` `dependencies`. The API imports the package source, which imports the schema, so the API declares it rather than relying on hoisting.

Run: `pnpm install`
Expected: completes, and the lockfile gains the new workspace package.

- [ ] **Step 2: Write the failing tests**

`packages/plugin-health/src/tallies.test.ts`: the `pluginTallies` block moves here from `apps/web/src/__tests__/plugin-activity.test.ts` (lines 182–212), plus two new cases:
```ts
import { describe, expect, it } from "vitest";
import { pluginOf, pluginTallies } from "./tallies";

describe("pluginOf", () => {
	it("is the type's first segment", () => {
		expect(pluginOf("curator.scan.complete")).toBe("curator");
	});

	it("is the whole type when there is no dot", () => {
		expect(pluginOf("orphan")).toBe("orphan");
	});
});

describe("pluginTallies", () => {
	// The week's rollup sums these across sessions, so they must be the raw
	// counts per role, not the per-session strings pluginActivity formats.
	it("counts each plugin's events by role, leaving observed out", () => {
		const tallies = pluginTallies({
			"historian.retrieval.surfaced": 3,
			"historian.retrieval.started": 5,
			"historian.embedder.failed": 2,
			"tribunal.gate.skipped": 4,
			"tool.file.read": 40,
			"someplugin.new.thing": 1,
		});

		expect(Object.fromEntries(tallies)).toEqual({
			historian: { output: 3, skipped: 0, failed: 2, lifecycle: 5, unknown: 0 },
			tribunal: { output: 0, skipped: 4, failed: 0, lifecycle: 0, unknown: 0 },
			someplugin: {
				output: 0,
				skipped: 0,
				failed: 0,
				lifecycle: 0,
				unknown: 1,
			},
		});
	});

	it("is empty for a session with no per-type counts", () => {
		expect(pluginTallies({}).size).toBe(0);
	});

	// The plugin segment is whatever the event log carried. A plain object
	// would read "__proto__" through Object.prototype and corrupt the tally.
	it("keeps a plugin named like an inherited key as its own entry", () => {
		const tallies = pluginTallies({ "__proto__.thing": 2 });

		expect(tallies.get("__proto__")).toEqual({
			output: 0,
			skipped: 0,
			failed: 0,
			lifecycle: 0,
			unknown: 2,
		});
	});
});
```

`packages/plugin-health/src/installed.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { EMITTERS, installedOnlookerPlugins } from "./installed";

const scope = (enabled: boolean | null) => ({ enabled });

describe("installedOnlookerPlugins", () => {
	it("names Onlooker plugins on in some scope, by bare name, sorted", () => {
		expect(
			installedOnlookerPlugins([
				{
					plugins: [
						{ id: "lineage@onlooker-community", scopes: [scope(true)] },
						{ id: "curator@onlooker-community", scopes: [scope(false), scope(true)] },
					],
				},
			]),
		).toEqual(["curator", "lineage"]);
	});

	// The CLI could not tell; dropping it would hide a plugin that may be on.
	it("counts enabled: null as installed", () => {
		expect(
			installedOnlookerPlugins([
				{ plugins: [{ id: "customs@onlooker-community", scopes: [scope(null)] }] },
			]),
		).toEqual(["customs"]);
	});

	it("leaves out a plugin disabled in every scope, and other marketplaces", () => {
		expect(
			installedOnlookerPlugins([
				{
					plugins: [
						{ id: "warden@onlooker-community", scopes: [scope(false)] },
						{ id: "superpowers@superpowers-dev", scopes: [scope(true)] },
						{ id: "no-marketplace", scopes: [scope(true)] },
					],
				},
			]),
		).toEqual([]);
	});

	it("names a plugin once across machines", () => {
		const inventory = {
			plugins: [{ id: "lineage@onlooker-community", scopes: [scope(true)] }],
		};
		expect(installedOnlookerPlugins([inventory, inventory])).toEqual(["lineage"]);
	});
});

describe("EMITTERS", () => {
	it("holds plugins that emit under their own name, and not the harness", () => {
		expect(EMITTERS.has("historian")).toBe(true);
		expect(EMITTERS.has("tool")).toBe(false);
		expect(EMITTERS.has("ecosystem")).toBe(false);
	});
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `pnpm --filter @onlooker/plugin-health test`
Expected: FAIL. Both files report a failed import of `./tallies` / `./installed`.

- [ ] **Step 4: Move the code**

`packages/plugin-health/src/tallies.ts`: move `PluginTally`, `pluginOf` and `pluginTallies` out of `apps/web/src/lib/pluginActivity.ts`. Keep their bodies and comments exactly as they are; only the file-level comment is new:
```ts
/**
 * Each plugin's events by role, from one session's per-type counts.
 *
 * Shared by apps/api (the plugin pages' weekly counts, ONL-327) and apps/web
 * (session rows, the home panel) so the two can't disagree about what a
 * failure is. Moved here from apps/web/src/lib/pluginActivity.ts.
 *
 * Imported from the schema's `event-roles` subpath, never its root: the root
 * re-exports the validator, which loads node:fs and cannot run in a browser
 * or a Worker.
 */

import { roleOf } from "@onlooker-community/schema/event-roles";

// ...PluginTally, pluginOf and pluginTallies, moved verbatim with their comments
```

`packages/plugin-health/src/installed.ts`: move `ONLOOKER_MARKETPLACE`, `EMITTERS` and `installedOnlookerPlugins` out of `apps/web/src/lib/installedPlugins.ts`, with their comments. Export all three, and widen the parameter to a structural type:
```ts
/**
 * Which Onlooker plugins an inventory says are installed, shared by the home
 * panel and the plugin pages (ONL-298, ONL-327).
 */

import { EVENT_TYPE_ROLES } from "@onlooker-community/schema/event-roles";
import { pluginOf } from "./tallies";

/** Plugins from any other marketplace never emit Onlooker events. */
export const ONLOOKER_MARKETPLACE = "onlooker-community";

/**
 * Plugins the schema names an event of their own for. A plugin outside this
 * set, like ecosystem, never emits under its own name, so "no events this
 * week" would be true of it every week.
 */
export const EMITTERS: ReadonlySet<string> = new Set(
	Object.entries(EVENT_TYPE_ROLES)
		.filter(([, role]) => role !== "observed")
		.map(([type]) => pluginOf(type)),
);

/**
 * As much of the CLI's inventory document as this reads. Structural, so web's
 * Inventory and the API's parsed document both fit without a shared type.
 */
export interface InventoryLike {
	plugins: { id: string; scopes: { enabled: boolean | null }[] }[];
}

// ...installedOnlookerPlugins, moved verbatim with its comment, with its
// parameter typed `inventories: InventoryLike[]`
```

`packages/plugin-health/src/index.ts`:
```ts
export {
	EMITTERS,
	type InventoryLike,
	installedOnlookerPlugins,
	ONLOOKER_MARKETPLACE,
} from "./installed";
export { type PluginTally, pluginOf, pluginTallies } from "./tallies";
```

- [ ] **Step 5: Point web at the package**

In `apps/web/src/lib/pluginActivity.ts`:
- Delete the moved definitions and the `roleOf` import. Keep the file comment's first two paragraphs and drop the "Imported from the package's `event-roles` subpath" paragraph; it now lives in the package.
- Add:
```ts
import { type PluginTally, pluginTallies } from "@onlooker/plugin-health";

// Re-exported so lib/pluginRollup.ts and lib/installedPlugins.ts keep their
// imports. The definitions moved to packages/plugin-health (ONL-327).
export { type PluginTally, pluginOf, pluginTallies } from "@onlooker/plugin-health";
```

In `apps/web/src/lib/installedPlugins.ts`:
- Delete `ONLOOKER_MARKETPLACE`, `EMITTERS`, `installedOnlookerPlugins`, and the now-unused `EVENT_TYPE_ROLES` and `pluginOf` imports.
- Add:
```ts
import { EMITTERS } from "@onlooker/plugin-health";

// Moved to packages/plugin-health so the API's plugin pages use the same rule
// (ONL-327). Re-exported so HomePage's imports don't change.
export { EMITTERS, installedOnlookerPlugins } from "@onlooker/plugin-health";
```
`silentPlugins` stays and keeps using `EMITTERS`.

In `apps/web/src/__tests__/plugin-activity.test.ts`, delete the `describe("pluginTallies", ...)` block and remove `pluginTallies` from the import.

- [ ] **Step 6: Run everything that touches the move**

Run: `pnpm --filter @onlooker/plugin-health test`
Expected: PASS, 10 tests.

Run: `pnpm --filter @onlooker/plugin-health typecheck`
Expected: no errors. If `event-roles` fails to resolve under `node16.json` resolution, read how `apps/web/tsconfig.json` sets `moduleResolution` and set the same value in this package's `tsconfig.json`.

Run: `pnpm --filter @onlooker/web test plugin installed home`
Expected: PASS. Every plugin-, installed- and home-related file passes unchanged.

Run: `pnpm --filter @onlooker/web typecheck`
Expected: no errors.

- [ ] **Step 7: Commit**

Through `/git-workflow:commit`, staging `packages/plugin-health/`, the two `package.json` files, `pnpm-lock.yaml`, and the three web files. Suggested subject: `refactor(plugin-health): share how a plugin's events are counted :handshake:`

---

### Task 2: Week math in the reader's timezone

**Files:**
- Create: `apps/api/src/utils/weeks.ts`
- Test: `apps/api/src/utils/weeks.test.ts`

**Interfaces:**
- Produces:
  - `WINDOW_WEEKS = 12`
  - `isTimeZone(tz: string): boolean`
  - `weekOf(instant: Date, tz: string): string` (the Monday, `"YYYY-MM-DD"`)
  - `windowWeeks(now: Date, tz: string): string[]` (12 keys, oldest first)
  - `readFrom(week: string): string` (ISO instant)

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { isTimeZone, readFrom, WINDOW_WEEKS, weekOf, windowWeeks } from "./weeks.js";

const NY = "America/New_York";

describe("isTimeZone", () => {
	it("accepts an IANA zone", () => {
		expect(isTimeZone(NY)).toBe(true);
		expect(isTimeZone("Asia/Tokyo")).toBe(true);
	});

	it("refuses anything else", () => {
		expect(isTimeZone("Mars/Olympus_Mons")).toBe(false);
		expect(isTimeZone("")).toBe(false);
	});
});

describe("weekOf", () => {
	it("is the Monday that starts the week, in the zone given", () => {
		// Wednesday 9 December, 10:00 in New York.
		expect(weekOf(new Date("2026-12-09T15:00:00Z"), NY)).toBe("2026-12-07");
	});

	// One instant, two zones, two weeks: Monday 01:00 in Tokyo is still
	// Sunday 11:00 in New York.
	it("places the same instant by each zone's own calendar", () => {
		const instant = new Date("2026-12-06T16:00:00Z");
		expect(weekOf(instant, "Asia/Tokyo")).toBe("2026-12-07");
		expect(weekOf(instant, NY)).toBe("2026-11-30");
	});

	// New York fell back at 02:00 on Sunday 1 November 2026. An hour-offset
	// calculation that assumed the summer offset would put this Sunday-night
	// session into the next week.
	it("keeps a Sunday-night session in its own week across a DST change", () => {
		expect(weekOf(new Date("2026-11-02T04:30:00Z"), NY)).toBe("2026-10-26");
		expect(weekOf(new Date("2026-11-02T05:30:00Z"), NY)).toBe("2026-11-02");
	});
});

describe("windowWeeks", () => {
	it("is twelve Mondays, oldest first, ending with this week", () => {
		const weeks = windowWeeks(new Date("2026-12-09T15:00:00Z"), NY);

		expect(weeks).toHaveLength(WINDOW_WEEKS);
		expect(weeks.at(-1)).toBe("2026-12-07");
		expect(weeks[0]).toBe("2026-09-21");
		for (let i = 1; i < weeks.length; i++) {
			const gap = Date.parse(weeks[i]) - Date.parse(weeks[i - 1]);
			expect(gap).toBe(7 * 24 * 3_600_000);
		}
	});
});

describe("readFrom", () => {
	// UTC+14 is the furthest ahead any zone runs.
	it("is fourteen hours before UTC midnight on the week's Monday", () => {
		expect(readFrom("2026-09-14")).toBe("2026-09-13T10:00:00.000Z");
	});
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm --filter @onlooker/api test weeks`
Expected: FAIL. Cannot find module `./weeks.js`.

- [ ] **Step 3: Implement**

```ts
/**
 * Weeks as the reader's calendar draws them, for the plugin pages (ONL-327).
 *
 * The browser sends its IANA zone, and a week starts at local midnight on
 * Monday there. That is the same rule apps/web's homeWindow uses for days, so
 * a week here and a day on the home page split at the same midnight. UTC
 * weeks would quietly disagree with every other page in the app.
 *
 * Worked in calendar dates rather than hour offsets: a zone's offset changes
 * at DST, and an offset taken from one instant misplaces sessions near the
 * change. Intl gives the local date directly.
 */

export const WINDOW_WEEKS = 12;

const DAY_MS = 24 * 3_600_000;

/** Days back from each weekday to its week's Monday. */
const BACK_TO_MONDAY: Record<string, number> = {
	Mon: 0,
	Tue: 1,
	Wed: 2,
	Thu: 3,
	Fri: 4,
	Sat: 5,
	Sun: 6,
};

export function isTimeZone(tz: string): boolean {
	if (!tz) return false;
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: tz });
		return true;
	} catch {
		return false;
	}
}

/** "2026-12-07": the Monday starting the week `instant` falls in, in `tz`. */
export function weekOf(instant: Date, tz: string): string {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: tz,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		weekday: "short",
	}).formatToParts(instant);
	const part = (type: Intl.DateTimeFormatPartTypes) =>
		parts.find((p) => p.type === type)?.value ?? "";

	// The local calendar date, held as a UTC midnight so arithmetic on it is
	// whole days with no offset in play.
	const day = Date.UTC(
		Number(part("year")),
		Number(part("month")) - 1,
		Number(part("day")),
	);
	const back = BACK_TO_MONDAY[part("weekday")] ?? 0;
	return new Date(day - back * DAY_MS).toISOString().slice(0, 10);
}

/** The window's weeks, oldest first, ending with the week `now` falls in. */
export function windowWeeks(now: Date, tz: string): string[] {
	const last = Date.parse(`${weekOf(now, tz)}T00:00:00Z`);
	return Array.from({ length: WINDOW_WEEKS }, (_, i) =>
		new Date(last - (WINDOW_WEEKS - 1 - i) * 7 * DAY_MS)
			.toISOString()
			.slice(0, 10),
	);
}

/**
 * An instant no later than local midnight on `week` in any zone, for the
 * query's lower bound. UTC+14 is the furthest ahead a zone runs. The caller
 * drops whatever weekOf places before the window, so reading a few hours
 * early costs rows, never correctness.
 */
export function readFrom(week: string): string {
	return new Date(
		Date.parse(`${week}T00:00:00Z`) - 14 * 3_600_000,
	).toISOString();
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm --filter @onlooker/api test weeks`
Expected: PASS, 7 tests. If the Tokyo or DST case fails because workerd lacks timezone data, stop and report. Don't swap in a fixed offset.

- [ ] **Step 5: Commit**

Through `/git-workflow:commit`. Suggested subject: `feat(api): count weeks by the reader's own calendar :calendar:`

---

### Task 3: The plugin health reads

**Files:**
- Create: `apps/api/src/db/plugin-health.ts`
- Test: `apps/api/src/db/plugin-health.test.ts`
- Test: `apps/api/src/db/plugin-health-query-plan.test.ts`

**Interfaces:**
- Consumes:
  - Task 1: `EMITTERS`, `installedOnlookerPlugins`, `InventoryLike`, `ONLOOKER_MARKETPLACE`, `pluginTallies`, `PluginTally`
  - Task 2: `readFrom`, `weekOf`, `windowWeeks`
- Produces:
  - `readPluginsOverview(db: D1Database, userId: string, at: { tz: string; now: Date }): Promise<PluginsOverview>`
  - `readPluginDetail(db: D1Database, userId: string, name: string, at: { tz: string; now: Date }): Promise<PluginDetail | null>`
  - `WINDOW_SQL: string`
  - `FAILED_SESSIONS_LIMIT = 25`
  - Types: `PluginWeek`, `PluginWindow`, `PluginHealth`, `PluginsOverview`, `FailedSession`, `MachineVersions`, `PluginDetail`. Their exact shapes are in Step 3.

- [ ] **Step 1: Write the failing tests**

`apps/api/src/db/plugin-health.test.ts`:
```ts
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { putMachineInventory } from "./machine-inventory.js";
import {
	createMachineToken,
	removeMachineToken,
	revokeMachineToken,
} from "./machine-tokens.js";
import {
	FAILED_SESSIONS_LIMIT,
	readPluginDetail,
	readPluginsOverview,
} from "./plugin-health.js";
import { createUser } from "./queries.js";
import { putSessionSummaries } from "./session-summaries.js";

const db = () => env.DB;
const TZ = "America/New_York";
// Wednesday 9 December 2026, 10:00 in New York: the window's last week starts
// Monday 7 December and its first Monday 21 September.
const NOW = new Date("2026-12-09T15:00:00Z");
const AT = { tz: TZ, now: NOW };

let userId: string;
let machineId: string;

beforeEach(async () => {
	await db().prepare("DELETE FROM session_projects").run();
	await db().prepare("DELETE FROM session_summaries").run();
	await db().prepare("DELETE FROM machine_tokens").run();
	await db().prepare("DELETE FROM users").run();
	userId = (await createUser(db(), "p@example.com", "hash", "Ada")).id;
	machineId = (await createMachineToken(db(), userId, "laptop")).id;
});

/** One session for `machine` with these per-type counts. */
function report(
	session_id: string,
	started_at: string,
	counts_by_type: Record<string, number> | undefined,
	{ machine = machineId, user = userId } = {},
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
		},
	]);
}

function inventory(machine: string, plugins: [string, string, boolean | null][]) {
	return putMachineInventory(
		db(),
		machine,
		JSON.stringify({
			schema_version: 1,
			collected_at: "2026-12-09T12:00:00Z",
			project: null,
			plugins: plugins.map(([id, version, enabled]) => ({
				id,
				scopes: [
					{
						scope: "user",
						version,
						git_commit_sha: null,
						installed_at: null,
						last_updated: null,
						enabled,
					},
				],
			})),
		}),
		"2026-12-09T12:00:00Z",
	);
}

describe("readPluginsOverview", () => {
	it("counts sessions run and sessions failed per week", async () => {
		await report("a", "2026-12-08T15:00:00Z", {
			"historian.retrieval.surfaced": 1,
		});
		await report("b", "2026-12-08T16:00:00Z", {
			"historian.embedder.failed": 40,
			"historian.retrieval.surfaced": 1,
		});

		const overview = await readPluginsOverview(db(), userId, AT);

		expect(overview.window).toEqual({ start: "2026-09-21", weeks: 12 });
		const historian = overview.plugins.find((p) => p.name === "historian");
		expect(historian?.weeks).toHaveLength(12);
		// Forty failures in one session count once.
		expect(historian?.weeks.at(-1)).toEqual({
			week_start: "2026-12-07",
			sessions: 2,
			failed_sessions: 1,
		});
		expect(historian?.weeks[0]).toEqual({
			week_start: "2026-09-21",
			sessions: 0,
			failed_sessions: 0,
		});
	});

	// 23:30 on Sunday 1 November in New York, just after the fall-back.
	it("places a session by the reader's week, not UTC's", async () => {
		await report("late", "2026-11-02T04:30:00Z", {
			"curator.scan.errored": 1,
		});

		const overview = await readPluginsOverview(db(), userId, AT);
		const weeks = overview.plugins.find((p) => p.name === "curator")?.weeks;

		expect(weeks?.find((w) => w.week_start === "2026-10-26")?.sessions).toBe(1);
		expect(weeks?.find((w) => w.week_start === "2026-11-02")?.sessions).toBe(0);
	});

	it("leaves out sessions before the window", async () => {
		await report("old", "2026-09-01T12:00:00Z", { "curator.scan.errored": 1 });

		const overview = await readPluginsOverview(db(), userId, AT);

		expect(overview.plugins).toEqual([]);
	});

	// A CLI older than 2.12.0 sent prefixes only: understated, not invented.
	it("skips sessions without per-type counts", async () => {
		await report("old-cli", "2026-12-08T15:00:00Z", undefined);

		const overview = await readPluginsOverview(db(), userId, AT);

		expect(overview.plugins).toEqual([]);
	});

	it("separates unclassified plugins and names silent installed ones", async () => {
		await report("a", "2026-12-08T15:00:00Z", {
			"futureplugin.signal.raised": 2,
			"lineage.change.recorded": 1,
		});
		await inventory(machineId, [
			["lineage@onlooker-community", "1.0.0", true],
			["counsel@onlooker-community", "1.0.0", true],
			["ecosystem@onlooker-community", "1.0.0", true],
		]);

		const overview = await readPluginsOverview(db(), userId, AT);

		expect(overview.plugins.map((p) => p.name)).toEqual(["lineage"]);
		expect(overview.unclassified).toEqual(["futureplugin"]);
		// ecosystem never emits under its own name, so it is never "silent".
		expect(overview.silent).toEqual(["counsel"]);
	});

	it("counts installed machines among live, reporting ones only", async () => {
		await report("a", "2026-12-08T15:00:00Z", { "lineage.change.recorded": 1 });
		const revoked = (await createMachineToken(db(), userId, "old")).id;
		const removed = (await createMachineToken(db(), userId, "gone")).id;
		for (const id of [machineId, revoked, removed]) {
			await inventory(id, [["lineage@onlooker-community", "1.0.0", true]]);
		}
		await revokeMachineToken(db(), userId, revoked);
		await revokeMachineToken(db(), userId, removed);
		await removeMachineToken(db(), userId, removed);

		const overview = await readPluginsOverview(db(), userId, AT);

		expect(overview.plugins[0].installed_machines).toBe(1);
	});

	it("never reads another user's sessions or machines", async () => {
		const other = (await createUser(db(), "q@example.com", "hash", "Bo")).id;
		const theirs = (await createMachineToken(db(), other, "theirs")).id;
		await report(
			"theirs",
			"2026-12-08T15:00:00Z",
			{ "lineage.change.recorded": 1 },
			{ machine: theirs, user: other },
		);
		await inventory(theirs, [["counsel@onlooker-community", "1.0.0", true]]);

		const overview = await readPluginsOverview(db(), userId, AT);

		expect(overview).toEqual({
			window: { start: "2026-09-21", weeks: 12 },
			plugins: [],
			unclassified: [],
			silent: [],
		});
	});
});

describe("readPluginDetail", () => {
	it("is null for a name nothing heard and nothing installed", async () => {
		expect(await readPluginDetail(db(), userId, "nobody", AT)).toBeNull();
	});

	it("is null for another user's plugin", async () => {
		const other = (await createUser(db(), "q@example.com", "hash", "Bo")).id;
		const theirs = (await createMachineToken(db(), other, "theirs")).id;
		await report(
			"theirs",
			"2026-12-08T15:00:00Z",
			{ "curator.scan.errored": 1 },
			{ machine: theirs, user: other },
		);
		await inventory(theirs, [["curator@onlooker-community", "1.0.0", true]]);

		expect(await readPluginDetail(db(), userId, "curator", AT)).toBeNull();
	});

	it("answers for a plugin installed but never heard from", async () => {
		await inventory(machineId, [["counsel@onlooker-community", "0.4.0", true]]);

		const detail = await readPluginDetail(db(), userId, "counsel", AT);

		expect(detail?.weeks.every((w) => w.sessions === 0)).toBe(true);
		expect(detail?.machines).toEqual([
			{
				machine_id: machineId,
				machine_name: "laptop",
				inventory_at: "2026-12-09T12:00:00Z",
				scopes: [
					{
						scope: "user",
						version: "0.4.0",
						git_commit_sha: null,
						installed_at: null,
						last_updated: null,
						enabled: true,
					},
				],
			},
		]);
		expect(detail?.reporting_machines).toBe(1);
	});

	it("lists failed sessions newest first, capped, with machine and projects", async () => {
		for (let i = 0; i < FAILED_SESSIONS_LIMIT + 2; i++) {
			const day = String(1 + (i % 28)).padStart(2, "0");
			const hour = String(i % 24).padStart(2, "0");
			await report(`s${i}`, `2026-11-${day}T${hour}:00:00Z`, {
				"librarian.classifier.errored": 2,
			});
		}

		const detail = await readPluginDetail(db(), userId, "librarian", AT);
		const failed = detail?.failed_sessions ?? [];

		expect(failed).toHaveLength(FAILED_SESSIONS_LIMIT);
		const times = failed.map((f) => f.started_at);
		expect(times).toEqual([...times].sort().reverse());
		expect(failed[0]).toMatchObject({
			machine_id: machineId,
			machine_name: "laptop",
			failed: 2,
			projects: [{ key: "aaaaaaaaaaaa", basis: "remote" }],
		});
	});

	it("counts reporting machines whether or not they have the plugin", async () => {
		await report("a", "2026-12-08T15:00:00Z", { "curator.scan.errored": 1 });
		const desk = (await createMachineToken(db(), userId, "desk")).id;
		await inventory(desk, [["lineage@onlooker-community", "1.0.0", true]]);

		const detail = await readPluginDetail(db(), userId, "curator", AT);

		expect(detail?.machines).toEqual([]);
		expect(detail?.reporting_machines).toBe(1);
	});
});
```

`apps/api/src/db/plugin-health-query-plan.test.ts`:
```ts
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { WINDOW_SQL } from "./plugin-health.js";

/**
 * How the plugin pages find their twelve weeks of sessions.
 *
 * Both pages read every session in the window, and a user's history grows by
 * hundreds of rows a week. Without session_summaries_user_started_idx the read
 * scans the whole table. A correctness test can't see that, so this one reads
 * the plan. The SQL is the module's own constant, never retyped.
 */
describe("the plugin window read", () => {
	it("uses session_summaries_user_started_idx", async () => {
		const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${WINDOW_SQL}`)
			.bind("u1", "2026-09-20T10:00:00.000Z")
			.all<{ detail: string }>();
		const plan = (results ?? []).map((row) => row.detail).join("\n");

		expect(plan).toContain("session_summaries_user_started_idx");
	});
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @onlooker/api test plugin-health`
Expected: FAIL. Cannot find module `./plugin-health.js`.

- [ ] **Step 3: Implement**

`apps/api/src/db/plugin-health.ts`:
```ts
import type { D1Database } from "@cloudflare/workers-types";
import {
	EMITTERS,
	type InventoryLike,
	installedOnlookerPlugins,
	ONLOOKER_MARKETPLACE,
	type PluginTally,
	pluginTallies,
} from "@onlooker/plugin-health";
import { readFrom, weekOf, windowWeeks } from "../utils/weeks.js";

/**
 * Is a plugin getting better or worse (ONL-327)?
 *
 * Both reads take twelve weeks of the user's sessions and their machines'
 * inventories, and return counts. Rates, trends and sentences are the web
 * app's: wording can change without an API deploy.
 *
 * A session "ran" a plugin when it carried any non-observed event of it, and
 * "failed" when one of those was a failure. A session that failed forty times
 * counts once, which is what lets a plugin that fires on every prompt be
 * compared with one that fires once a session.
 *
 * Sessions synced by a CLI older than 2.12.0 carry no per-type counts and add
 * nothing here. That understates rather than invents, the same rule
 * apps/web's homeFailures documents.
 */

export const FAILED_SESSIONS_LIMIT = 25;

export interface PluginWeek {
	/** The Monday the week starts on, in the reader's zone: "2026-09-14". */
	week_start: string;
	/** Sessions that carried any non-observed event of the plugin. */
	sessions: number;
	/** Of those, the ones with at least one failure from it. */
	failed_sessions: number;
}

export interface PluginWindow {
	start: string;
	weeks: number;
}

export interface PluginHealth {
	name: string;
	weeks: PluginWeek[];
	/** Live, reporting machines with the plugin enabled in some scope. */
	installed_machines: number;
}

export interface PluginsOverview {
	window: PluginWindow;
	/** Sorted by name. The web app sorts by trend, which it computes. */
	plugins: PluginHealth[];
	/** Plugins whose every event is a type the schema doesn't know. */
	unclassified: string[];
	/** Installed emitters nothing in the window heard from. */
	silent: string[];
}

export interface FailedSession {
	machine_id: string;
	session_id: string;
	started_at: string;
	/** This plugin's failure events in the session. */
	failed: number;
	machine_name: string;
	/** From counts_by_project, so a root key can be named with its machine. */
	projects: { key: string; basis: "remote" | "root" }[];
}

/** One scope of an inventory entry, as the machine reported it. */
export interface StoredScope {
	scope: string;
	version: string;
	git_commit_sha: string | null;
	installed_at: string | null;
	last_updated: string | null;
	enabled: boolean | null;
}

export interface MachineVersions {
	machine_id: string;
	machine_name: string;
	inventory_at: string;
	/** Every scope as reported, disabled ones included. */
	scopes: StoredScope[];
}

export interface PluginDetail {
	name: string;
	window: PluginWindow;
	weeks: PluginWeek[];
	failed_sessions: FailedSession[];
	machines: MachineVersions[];
	/**
	 * Live machines with any inventory reported. Zero means "no machine has
	 * said what it runs", which the page words differently from "not
	 * installed anywhere".
	 */
	reporting_machines: number;
}

/**
 * Exported for the query-plan test, which explains this read rather than a
 * retyped copy of it.
 */
export const WINDOW_SQL = `SELECT machine_id, session_id, started_at,
	counts_by_prefix, counts_by_type, counts_by_project, plugins
	FROM session_summaries
	WHERE user_id = ? AND started_at >= ?
	ORDER BY started_at DESC`;

interface WindowRow {
	machine_id: string;
	session_id: string;
	started_at: string;
	counts_by_prefix: string;
	counts_by_type: string | null;
	counts_by_project: string | null;
	plugins: string;
}

interface MachineRow {
	id: string;
	name: string;
	revoked_at: string | null;
	removed_at: string | null;
	inventory: string | null;
	inventory_at: string | null;
}

type StoredInventory = InventoryLike & {
	plugins: { id: string; scopes: StoredScope[] }[];
};

interface Reporting {
	id: string;
	name: string;
	inventory_at: string;
	inventory: StoredInventory;
}

/** One session in the window, classified once for every plugin. */
interface Placed {
	week: string;
	row: WindowRow;
	tallies: Map<string, PluginTally>;
	/**
	 * Every name the session carried in any form: types, prefixes, and the
	 * envelope's `plugins`. Heard is read this widely because every CLI version
	 * sends prefixes and plugins, and a plugin like archivist is heard only in
	 * the envelope - the same rule as apps/web's silentPlugins.
	 */
	heard: Set<string>;
}

const byName = (a: string, b: string) => a.localeCompare(b);

async function readWindow(
	db: D1Database,
	userId: string,
	weeks: string[],
): Promise<WindowRow[]> {
	const { results } = await db
		.prepare(WINDOW_SQL)
		.bind(userId, readFrom(weeks[0]))
		.all<WindowRow>();
	return results ?? [];
}

async function readMachines(
	db: D1Database,
	userId: string,
): Promise<MachineRow[]> {
	const { results } = await db
		.prepare(
			`SELECT id, name, revoked_at, removed_at, inventory, inventory_at
			 FROM machine_tokens WHERE user_id = ?`,
		)
		.bind(userId)
		.all<MachineRow>();
	return results ?? [];
}

/**
 * Live machines whose inventory can say what is installed. A document that
 * doesn't parse is still a report, but not one this can read, so it's left
 * out rather than counted as "nothing installed".
 */
function reporting(rows: MachineRow[]): Reporting[] {
	return rows.flatMap((row) => {
		if (row.revoked_at !== null || row.removed_at !== null) return [];
		if (!row.inventory || !row.inventory_at) return [];
		try {
			const parsed = JSON.parse(row.inventory) as Partial<StoredInventory>;
			if (!Array.isArray(parsed.plugins)) return [];
			return [
				{
					id: row.id,
					name: row.name,
					inventory_at: row.inventory_at,
					inventory: parsed as StoredInventory,
				},
			];
		} catch {
			return [];
		}
	});
}

function place(rows: WindowRow[], weeks: string[], tz: string): Placed[] {
	const inWindow = new Set(weeks);
	return rows.flatMap((row) => {
		const week = weekOf(new Date(row.started_at), tz);
		// readFrom reads up to fourteen hours early, and a clock ahead of the
		// server's can report a session after this week.
		if (!inWindow.has(week)) return [];
		const heard = new Set<string>([
			...Object.keys(JSON.parse(row.counts_by_prefix) as object),
			...(JSON.parse(row.plugins) as string[]),
		]);
		const tallies = pluginTallies(
			JSON.parse(row.counts_by_type ?? "{}") as Record<string, number>,
		);
		for (const name of tallies.keys()) heard.add(name);
		return [{ week, row, tallies, heard }];
	});
}

function weeksFor(name: string, placed: Placed[], weeks: string[]): PluginWeek[] {
	const byWeek = new Map(
		weeks.map((week_start) => [
			week_start,
			{ week_start, sessions: 0, failed_sessions: 0 },
		]),
	);
	for (const { week, tallies } of placed) {
		const tally = tallies.get(name);
		const bucket = byWeek.get(week);
		if (!tally || !bucket) continue;
		bucket.sessions += 1;
		if (tally.failed > 0) bucket.failed_sessions += 1;
	}
	return [...byWeek.values()];
}

/** The home panel's rule (lib/pluginRollup.ts): only types the schema can't place. */
function isUnclassified(t: PluginTally): boolean {
	return (
		t.unknown > 0 &&
		t.output === 0 &&
		t.skipped === 0 &&
		t.lifecycle === 0 &&
		t.failed === 0
	);
}

export async function readPluginsOverview(
	db: D1Database,
	userId: string,
	at: { tz: string; now: Date },
): Promise<PluginsOverview> {
	const weeks = windowWeeks(at.now, at.tz);
	const [rows, machineRows] = await Promise.all([
		readWindow(db, userId, weeks),
		readMachines(db, userId),
	]);
	const placed = place(rows, weeks, at.tz);

	const totals = new Map<string, PluginTally>();
	const heard = new Set<string>();
	for (const session of placed) {
		for (const name of session.heard) heard.add(name);
		for (const [name, t] of session.tallies) {
			const total = totals.get(name) ?? {
				output: 0,
				skipped: 0,
				failed: 0,
				lifecycle: 0,
				unknown: 0,
			};
			total.output += t.output;
			total.skipped += t.skipped;
			total.failed += t.failed;
			total.lifecycle += t.lifecycle;
			total.unknown += t.unknown;
			totals.set(name, total);
		}
	}

	const live = reporting(machineRows);
	const perMachine = live.map(
		(machine) => new Set(installedOnlookerPlugins([machine.inventory])),
	);
	const all = [...totals.entries()];

	return {
		window: { start: weeks[0], weeks: weeks.length },
		plugins: all
			.filter(([, t]) => !isUnclassified(t))
			.map(([name]) => ({
				name,
				weeks: weeksFor(name, placed, weeks),
				installed_machines: perMachine.filter((set) => set.has(name)).length,
			}))
			.sort((a, b) => byName(a.name, b.name)),
		unclassified: all
			.filter(([, t]) => isUnclassified(t))
			.map(([name]) => name)
			.sort(byName),
		silent: installedOnlookerPlugins(live.map((m) => m.inventory)).filter(
			(name) => EMITTERS.has(name) && !heard.has(name),
		),
	};
}

/**
 * One plugin's twelve weeks, or null when nothing in the window heard from it
 * and no live machine's inventory lists it. Another user's plugin is null too:
 * every read here is scoped to `userId`.
 */
export async function readPluginDetail(
	db: D1Database,
	userId: string,
	name: string,
	at: { tz: string; now: Date },
): Promise<PluginDetail | null> {
	const weeks = windowWeeks(at.now, at.tz);
	const [rows, machineRows] = await Promise.all([
		readWindow(db, userId, weeks),
		readMachines(db, userId),
	]);
	const placed = place(rows, weeks, at.tz);
	const live = reporting(machineRows);

	const id = `${name}@${ONLOOKER_MARKETPLACE}`;
	const machines = live.flatMap((machine) => {
		const entry = machine.inventory.plugins.find((p) => p.id === id);
		return entry
			? [
					{
						machine_id: machine.id,
						machine_name: machine.name,
						inventory_at: machine.inventory_at,
						scopes: entry.scopes,
					},
				]
			: [];
	});

	if (!placed.some((s) => s.heard.has(name)) && machines.length === 0) {
		return null;
	}

	// Every machine, revoked ones included: a session outlives the credential
	// that reported it, and its row still deserves the machine's name.
	const names = new Map(machineRows.map((m) => [m.id, m.name]));
	const failed_sessions = placed
		.filter((s) => (s.tallies.get(name)?.failed ?? 0) > 0)
		.sort((a, b) => b.row.started_at.localeCompare(a.row.started_at))
		.slice(0, FAILED_SESSIONS_LIMIT)
		.map(({ row, tallies }) => ({
			machine_id: row.machine_id,
			session_id: row.session_id,
			started_at: row.started_at,
			failed: tallies.get(name)?.failed ?? 0,
			machine_name: names.get(row.machine_id) ?? row.machine_id,
			projects: Object.entries(
				JSON.parse(row.counts_by_project ?? "{}") as Record<
					string,
					{ basis: "remote" | "root" }
				>,
			).map(([key, { basis }]) => ({ key, basis })),
		}));

	return {
		name,
		window: { start: weeks[0], weeks: weeks.length },
		weeks: weeksFor(name, placed, weeks),
		failed_sessions,
		machines,
		reporting_machines: live.length,
	};
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @onlooker/api test plugin-health`
Expected: PASS. Both files, 13 tests.

- [ ] **Step 5: Prove the scoping guards by ablation**

Make three temporary changes, one at a time:
1. Delete `WHERE user_id = ? AND` from `WINDOW_SQL` and drop `userId` from that `.bind`.
2. Delete `WHERE user_id = ?` from `readMachines` and drop its `.bind`.
3. Change `&& machines.length === 0` to `&& true` in `readPluginDetail`.

After each change, run `pnpm --filter @onlooker/api test plugin-health` and confirm the matching test fails:
- (1) and (2): "never reads another user's sessions or machines" and "is null for another user's plugin"
- (3): "answers for a plugin installed but never heard from"

Restore each change with Edit before making the next. A test that passes with its guard removed proves nothing (memory: prove a guard test by ablation). Record the three observed failures in the commit body.

- [ ] **Step 6: Commit**

Through `/git-workflow:commit`. Suggested subject: `feat(api): read twelve weeks of a plugin's failures in one pass :mag:`

---

### Task 4: The two API routes, with contract cases and the web mock

The contract table runs against both the API and the web mock, so all three change in this task. Otherwise one side fails.

**Files:**
- Create: `apps/api/src/routes/plugins.ts`
- Test: `apps/api/src/routes/plugins.test.ts`
- Modify: `apps/api/src/router.ts` (import + two route entries after `/api/sessions/:machine_id/:session_id`)
- Modify: `packages/api-contract/src/index.ts` (cases in `anonymousCases` and `authenticatedCases`)
- Modify: `apps/web/src/api/mockApi.ts` (handlers before the `/api/sessions/...` handler)

**Interfaces:**
- Consumes (Task 3): `readPluginsOverview`, `readPluginDetail`. Task 2: `isTimeZone`.
- Produces:
  - `GET /api/plugins?tz=` → `PluginsOverview`
  - `GET /api/plugins/:name?tz=` → `PluginDetail`
  - Errors: 400 `invalid_timezone`; 404 `not_found` with message "No such plugin"

- [ ] **Step 1: Write the failing route tests**

`apps/api/src/routes/plugins.test.ts`:
```ts
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

const db = () => env.DB;
const BASE = "https://api.onlooker.dev";
// Assembled rather than written as one literal so the repository's secret
// scanner does not flag a throwaway test fixture. Same value the sibling
// route suites use.
const PASSWORD = ["correct", "horse", "battery"].join("-");
const TZ = encodeURIComponent("America/New_York");

async function signup(email: string): Promise<string> {
	const response = await exports.default.fetch(`${BASE}/auth/signup`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ email, password: PASSWORD, name: "Ada" }),
	});
	return ((await response.json()) as { token: string }).token;
}

async function mint(access: string, name: string) {
	const response = await exports.default.fetch(`${BASE}/api/machines`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${access}`,
		},
		body: JSON.stringify({ name }),
	});
	return (await response.json()) as { id: string; token: string };
}

function pushSession(machineToken: string, counts_by_type: Record<string, number>) {
	return exports.default.fetch(`${BASE}/machine/sessions`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${machineToken}`,
		},
		body: JSON.stringify({
			schema_version: 1,
			sessions: [
				{
					session_id: "s1",
					// Now, so it lands in the window whatever day the suite runs.
					started_at: new Date().toISOString(),
					ended_at: null,
					event_count: 10,
					counts_by_prefix: { tool: 9, curator: 1 },
					counts_by_type,
					counts_by_project: {},
					plugins: ["curator"],
					prompts: 1,
					compactions: 0,
				},
			],
		}),
	});
}

function pushInventory(machineToken: string, ids: string[]) {
	return exports.default.fetch(`${BASE}/machine/inventory`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${machineToken}`,
		},
		body: JSON.stringify({
			schema_version: 1,
			collected_at: new Date().toISOString(),
			project: null,
			plugins: ids.map((id) => ({
				id,
				scopes: [
					{
						scope: "user",
						version: "1.0.0",
						git_commit_sha: null,
						installed_at: null,
						last_updated: null,
						enabled: true,
					},
				],
			})),
		}),
	});
}

function get(auth: string, path: string) {
	return exports.default.fetch(`${BASE}${path}`, {
		headers: { Authorization: `Bearer ${auth}` },
	});
}

beforeEach(async () => {
	await db().prepare("DELETE FROM session_summaries").run();
	await db().prepare("DELETE FROM machine_tokens").run();
	await db().prepare("DELETE FROM sessions").run();
	await db().prepare("DELETE FROM users").run();
});

describe("GET /api/plugins", () => {
	it("returns twelve weeks per plugin", async () => {
		const access = await signup("a@example.com");
		const machine = await mint(access, "laptop");
		await pushSession(machine.token, { "curator.scan.errored": 1 });

		const response = await get(access, `/api/plugins?tz=${TZ}`);

		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			plugins: { name: string; weeks: { failed_sessions: number }[] }[];
		};
		expect(body.plugins.map((p) => p.name)).toEqual(["curator"]);
		expect(body.plugins[0].weeks).toHaveLength(12);
		expect(body.plugins[0].weeks.at(-1)?.failed_sessions).toBe(1);
	});

	it("refuses a missing or unknown timezone", async () => {
		const access = await signup("a@example.com");

		for (const path of ["/api/plugins", "/api/plugins?tz=Mars%2FOlympus"]) {
			const response = await get(access, path);
			expect(response.status).toBe(400);
			expect(
				((await response.json()) as { error: { code: string } }).error.code,
			).toBe("invalid_timezone");
		}
	});

	// A machine credential names one machine and has no business reading a
	// person's history across all of them.
	it("refuses a machine token", async () => {
		const access = await signup("a@example.com");
		const machine = await mint(access, "laptop");

		const response = await get(machine.token, `/api/plugins?tz=${TZ}`);

		expect(response.status).toBe(401);
	});
});

describe("GET /api/plugins/:name", () => {
	it("returns one plugin's weeks, failed sessions and machines", async () => {
		const access = await signup("a@example.com");
		const machine = await mint(access, "laptop");
		await pushSession(machine.token, { "curator.scan.errored": 3 });
		await pushInventory(machine.token, ["curator@onlooker-community"]);

		const response = await get(access, `/api/plugins/curator?tz=${TZ}`);

		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			failed_sessions: { failed: number; machine_name: string }[];
			machines: { machine_name: string }[];
		};
		expect(body.failed_sessions[0]).toMatchObject({
			failed: 3,
			machine_name: "laptop",
		});
		expect(body.machines.map((m) => m.machine_name)).toEqual(["laptop"]);
	});

	it("is 200 with empty weeks for a plugin installed but silent", async () => {
		const access = await signup("a@example.com");
		const machine = await mint(access, "laptop");
		await pushInventory(machine.token, ["counsel@onlooker-community"]);

		const response = await get(access, `/api/plugins/counsel?tz=${TZ}`);

		expect(response.status).toBe(200);
	});

	it("is the same 404 for an unknown name, a malformed one, and someone else's", async () => {
		const mine = await signup("a@example.com");
		const theirs = await signup("b@example.com");
		const their = await mint(theirs, "theirs");
		await pushSession(their.token, { "curator.scan.errored": 1 });

		for (const path of [
			`/api/plugins/nobody?tz=${TZ}`,
			`/api/plugins/Not%20A%20Name?tz=${TZ}`,
			`/api/plugins/curator?tz=${TZ}`,
		]) {
			const response = await get(mine, path);
			expect(response.status).toBe(404);
			expect(
				((await response.json()) as { error: { code: string } }).error.code,
			).toBe("not_found");
		}
	});

	it("checks the timezone before the name", async () => {
		const access = await signup("a@example.com");

		const response = await get(access, "/api/plugins/nobody");

		expect(response.status).toBe(400);
	});
});
```

`/machine/sessions` requires `schema_version: 1` and a `sessions` array (`apps/api/src/routes/sessions.ts:180-199`). If it rejects the body anyway, for example because a prefix count disagrees with the type counts, match `post()` and `summary()` in `sessions.test.ts`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @onlooker/api test routes/plugins`
Expected: FAIL. The routes answer 404 for every path, because they aren't registered yet.

- [ ] **Step 3: Implement the handlers**

`apps/api/src/routes/plugins.ts`:
```ts
import type { Principal } from "../db/pool.js";
import { readPluginDetail, readPluginsOverview } from "../db/plugin-health.js";
import type { RouteParams, WorkerEnv } from "../types";
import { ApiError } from "../types";
import { isTimeZone } from "../utils/weeks.js";

/**
 * The plugin segment of what ingest accepts as an event type (sessions.ts
 * EVENT_TYPE_PATTERN), so every name the list shows has a page. Anything else
 * names nothing.
 */
const PLUGIN_NAME = /^[a-z][a-z0-9_-]{0,63}$/;

/**
 * Required, and never defaulted to UTC: UTC weeks would quietly disagree with
 * every other page in the app, which splits days in the reader's own zone.
 */
function readTimeZone(request: Request): string {
	const tz = new URL(request.url).searchParams.get("tz") ?? "";
	if (!isTimeZone(tz)) {
		throw new ApiError(
			400,
			"invalid_timezone",
			"Send the reader's IANA timezone as tz, e.g. America/New_York",
		);
	}
	return tz;
}

/**
 * GET /api/plugins
 *
 * Every plugin's last twelve weeks, for the Plugins page (ONL-327).
 * Browser-authenticated like /api/sessions; a machine token fails in
 * resolvePrincipal before this runs.
 */
export async function handleGetPlugins(
	request: Request,
	env: WorkerEnv,
	_params: RouteParams,
	principal: Principal | null,
): Promise<Response> {
	// Non-null: the route's auth: "session" throws rather than returning null.
	const { userId } = principal as Principal;
	const tz = readTimeZone(request);
	return Response.json(
		await readPluginsOverview(env.DB, userId, { tz, now: new Date() }),
	);
}

/**
 * GET /api/plugins/:name
 *
 * One plugin's twelve weeks, its failed sessions and the versions its machines
 * run. A malformed name, one nothing has heard of, and another user's plugin
 * all answer the same 404, so this never says why a name doesn't exist.
 */
export async function handleGetPlugin(
	request: Request,
	env: WorkerEnv,
	params: RouteParams,
	principal: Principal | null,
): Promise<Response> {
	const { userId } = principal as Principal;
	const tz = readTimeZone(request);
	const name = params.name ?? "";
	const detail = PLUGIN_NAME.test(name)
		? await readPluginDetail(env.DB, userId, name, { tz, now: new Date() })
		: null;
	if (!detail) throw new ApiError(404, "not_found", "No such plugin");
	return Response.json(detail);
}
```

Check that the router decodes `%20` before handing `params.name` over. If it doesn't, `Not%20A%20Name` still fails the regex because of `%`, so the test holds either way.

In `apps/api/src/router.ts`, import both handlers beside `handleGetSession`'s import. Then add the following after the `/api/sessions/:machine_id/:session_id` entry:
```ts
	// =========================================================================
	// Plugins (is a plugin getting better or worse - ONL-327)
	// =========================================================================
	{
		method: "GET",
		path: "/api/plugins",
		auth: "session",
		cors: "app",
		handler: handleGetPlugins,
	},
	{
		method: "GET",
		path: "/api/plugins/:name",
		auth: "session",
		cors: "app",
		handler: handleGetPlugin,
	},
```

- [ ] **Step 4: Run the route tests**

Run: `pnpm --filter @onlooker/api test routes/plugins`
Expected: PASS, 7 tests.

- [ ] **Step 5: Add the contract cases**

In `packages/api-contract/src/index.ts`, inside `anonymousCases`, after the `"session, no token"` case:
```ts
		{
			name: "plugins, no token",
			path: "/api/plugins?tz=America%2FNew_York",
			init: { method: "GET" },
			status: 401,
		},
		{
			name: "plugin, no token",
			path: "/api/plugins/curator?tz=America%2FNew_York",
			init: { method: "GET" },
			status: 401,
		},
```

Inside `authenticatedCases`, after the `"sessions, unusable project filter and cursor"` case:
```ts
		{
			name: "plugins, valid token",
			path: "/api/plugins?tz=America%2FNew_York",
			init: { method: "GET" },
			status: 200,
			// Arrays even for a fresh account: the page reads their lengths, and
			// a missing key throws.
			body: {
				window: expectObject,
				plugins: expectArray,
				unclassified: expectArray,
				silent: expectArray,
			},
			forbidden: NO_SECRETS,
		},
		{
			name: "plugins, no timezone",
			path: "/api/plugins",
			init: { method: "GET" },
			status: 400,
			body: { error: { code: "invalid_timezone" } },
			forbidden: NO_SECRETS,
		},
		{
			// A fresh account has no sessions and no machines, so every name is
			// unknown. The API answers someone else's plugin with this same 404.
			name: "plugin, unknown",
			path: "/api/plugins/curator?tz=America%2FNew_York",
			init: { method: "GET" },
			status: 404,
			body: { error: { code: "not_found" } },
			forbidden: NO_SECRETS,
		},
```

- [ ] **Step 6: Run the contract on the API side to see the mock gap**

Run: `pnpm --filter @onlooker/api test contract`
Expected: PASS.

Run: `pnpm --filter @onlooker/web test api-contract`
Expected: FAIL on the three new authenticated cases, because the mock doesn't know `/api/plugins` yet. The web runner is `apps/web/src/api/api-contract.test.ts`; the API's is `apps/api/src/contract.test.ts`.

- [ ] **Step 7: Teach the mock**

In `apps/web/src/api/mockApi.ts`, add these handlers immediately before the `// GET /api/sessions/:machine_id/:session_id` block:
```ts
	// GET /api/plugins and /api/plugins/:name (ONL-327). Both are computed
	// from sessions, and this mock holds none (see /api/sessions below), so
	// the list is permanently empty and every name is unknown - what apps/api
	// answers a fresh account. The tz check runs first on both, as the
	// route's does.
	if (
		/^\/api\/plugins(?:\/[^/]+)?$/.test(poolPath) &&
		(options.method ?? "GET") === "GET"
	) {
		requireAuth(options);
		const query = new URLSearchParams(path.split("?")[1] ?? "");
		const tz = query.get("tz") ?? "";
		let valid = tz !== "";
		try {
			if (valid) new Intl.DateTimeFormat("en-US", { timeZone: tz });
		} catch {
			valid = false;
		}
		if (!valid) {
			throw new AuthApiError(
				400,
				"invalid_timezone",
				"Send the reader's IANA timezone as tz, e.g. America/New_York",
			);
		}
		if (poolPath !== "/api/plugins") {
			throw new AuthApiError(404, "not_found", "No such plugin");
		}
		return json({
			window: { start: "", weeks: 12 },
			plugins: [],
			unclassified: [],
			silent: [],
		});
	}
```

First read how the `/api/sessions` handler gets `poolPath` and `path`, and match those names exactly.

- [ ] **Step 8: Run both sides of the contract**

Run: `pnpm --filter @onlooker/web test api-contract` and `pnpm --filter @onlooker/api test contract`
Expected: both PASS.

Run: `pnpm --filter @onlooker/api-contract test`
Expected: PASS.

- [ ] **Step 9: Commit**

Through `/git-workflow:commit`. Suggested subject: `feat(api): answer how each plugin has done for twelve weeks :chart_with_upwards_trend:`

---

### Task 5: Web client and the pure helpers

**Files:**
- Create: `apps/web/src/api/pluginsApi.ts`
- Create: `apps/web/src/lib/pluginPath.ts`, `apps/web/src/lib/pluginTrend.ts`, `apps/web/src/lib/pluginVersions.ts`
- Modify: `apps/web/src/api/config.ts` (add `WEBSITE_ORIGIN`)
- Test: `apps/web/src/__tests__/plugin-trend.test.ts`, `apps/web/src/__tests__/plugin-versions.test.ts`

**Interfaces:**
- Consumes: the API shapes from Task 3, mirrored here.
- Produces:
  - `listPlugins(tz: string): Promise<PluginsOverview>`, `getPlugin(name: string, tz: string): Promise<PluginDetail>`, `PLUGIN_ENDPOINTS`, and the mirrored types `PluginWeek`, `PluginHealth`, `PluginsOverview`, `FailedSession`, `MachineVersions`, `PluginDetail`
  - `pluginPath(name: string): string`
  - `readerTimeZone(): string`
  - `weeklyRates(weeks): (number | null)[]`
  - `trendOf(weeks): Trend`
  - `rankPlugins(plugins: PluginHealth[]): RankedPlugin[]`
  - `percent(rate: number): string`
  - `overviewFinding(ranked: RankedPlugin[]): string`
  - `detailFinding(trend: Trend): string`
  - `PERIOD_WEEKS`, `MIN_SESSIONS`, `FLAT_POINTS`
  - `interface Period { sessions: number; failed: number; rate: number | null }`
  - `interface Trend { current: Period; previous: Period; direction: "worse" | "better" | "flat"; thin: boolean }`
  - `interface RankedPlugin extends PluginHealth { trend: Trend }`
  - `versionsNote(machines: MachineVersions[]): string | null`
  - `WEBSITE_ORIGIN`

- [ ] **Step 1: Write the failing tests**

`apps/web/src/__tests__/plugin-trend.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import type { PluginWeek } from "../api/pluginsApi";
import {
	detailFinding,
	overviewFinding,
	rankPlugins,
	trendOf,
	weeklyRates,
} from "../lib/pluginTrend";

/** Twelve weeks: four quiet, four `before`, four `after`, as [sessions, failed]. */
function weeks(
	before: [number, number],
	after: [number, number],
): PluginWeek[] {
	return Array.from({ length: 12 }, (_, i) => {
		const [sessions, failed] = i < 4 ? [0, 0] : i < 8 ? before : after;
		return {
			week_start: `2026-09-${String(14 + i).padStart(2, "0")}`,
			sessions,
			failed_sessions: failed,
		};
	});
}

describe("weeklyRates", () => {
	// "Never ran" is a different claim from "never failed".
	it("is null for a week with no sessions, not zero", () => {
		expect(weeklyRates(weeks([4, 1], [4, 0])).slice(3, 5)).toEqual([null, 0.25]);
	});
});

describe("trendOf", () => {
	it("calls a rise of five points or more worse", () => {
		// 4/40 = 10% before, 12/40 = 30% after.
		const trend = trendOf(weeks([10, 1], [10, 3]));
		expect(trend.direction).toBe("worse");
		expect(trend.thin).toBe(false);
		expect(trend.current).toEqual({ sessions: 40, failed: 12, rate: 0.3 });
	});

	it("calls a fall of five points or more better", () => {
		expect(trendOf(weeks([10, 3], [10, 1])).direction).toBe("better");
	});

	it("calls a change under five points flat", () => {
		// 10% before, 12.5% after.
		expect(trendOf(weeks([10, 1], [8, 1])).direction).toBe("flat");
	});

	// Two sessions failing out of four is 50%; that's noise, not a trend.
	it("won't call a trend on fewer than five sessions either side", () => {
		const trend = trendOf(weeks([1, 0], [1, 1]));
		expect(trend.direction).toBe("flat");
		expect(trend.thin).toBe(true);
	});
});

describe("rankPlugins", () => {
	it("puts worse first, then flat, then better, highest rate first within each", () => {
		const ranked = rankPlugins([
			{ name: "better", weeks: weeks([10, 5], [10, 1]), installed_machines: 1 },
			{ name: "flat-low", weeks: weeks([10, 0], [10, 0]), installed_machines: 1 },
			{ name: "worse", weeks: weeks([10, 0], [10, 3]), installed_machines: 1 },
			{ name: "flat-high", weeks: weeks([10, 5], [10, 5]), installed_machines: 1 },
		]);
		expect(ranked.map((p) => p.name)).toEqual([
			"worse",
			"flat-high",
			"flat-low",
			"better",
		]);
	});
});

describe("overviewFinding", () => {
	it("names the worst plugin and how far it rose", () => {
		const ranked = rankPlugins([
			{ name: "librarian", weeks: weeks([10, 0], [10, 3]), installed_machines: 1 },
			{ name: "curator", weeks: weeks([10, 1], [10, 1]), installed_machines: 1 },
		]);
		expect(overviewFinding(ranked)).toBe(
			"librarian's failure rate rose from 0% to 30% over the last 4 weeks. Nothing else got worse.",
		);
	});

	it("counts the others that got worse too", () => {
		const ranked = rankPlugins([
			{ name: "a", weeks: weeks([10, 0], [10, 3]), installed_machines: 1 },
			{ name: "b", weeks: weeks([10, 0], [10, 2]), installed_machines: 1 },
		]);
		expect(overviewFinding(ranked)).toMatch(/1 more plugin got worse too\.$/);
	});

	it("says so when nothing got worse", () => {
		const ranked = rankPlugins([
			{ name: "a", weeks: weeks([10, 1], [10, 1]), installed_machines: 1 },
		]);
		expect(overviewFinding(ranked)).toBe(
			"No plugin's failure rate rose over the last 4 weeks.",
		);
	});

	it("says so when there's nothing at all", () => {
		expect(overviewFinding([])).toBe("No plugin events in the last 12 weeks.");
	});
});

describe("detailFinding", () => {
	it("says how often it failed and which way it moved", () => {
		expect(detailFinding(trendOf(weeks([10, 1], [10, 3])))).toBe(
			"Failed in 12 of 40 sessions over the last 4 weeks, up from 4 of 40.",
		);
		expect(detailFinding(trendOf(weeks([10, 3], [10, 1])))).toBe(
			"Failed in 4 of 40 sessions over the last 4 weeks, down from 12 of 40.",
		);
		expect(detailFinding(trendOf(weeks([10, 1], [10, 1])))).toBe(
			"Failed in 4 of 40 sessions over the last 4 weeks, about the same as the 4 of 40 before.",
		);
	});

	it("declines to call a trend on too few sessions", () => {
		expect(detailFinding(trendOf(weeks([1, 0], [1, 1])))).toBe(
			"Failed in 4 of 4 sessions over the last 4 weeks. Too few sessions to call a trend.",
		);
	});

	it("says when it hasn't run recently, or at all", () => {
		expect(detailFinding(trendOf(weeks([10, 1], [0, 0])))).toBe(
			"Hasn't run in the last 4 weeks.",
		);
		expect(detailFinding(trendOf(weeks([0, 0], [0, 0])))).toBe(
			"No session ran it in the last 8 weeks.",
		);
	});
});
```

`apps/web/src/__tests__/plugin-versions.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import type { MachineVersions } from "../api/pluginsApi";
import { versionsNote } from "../lib/pluginVersions";

function machine(id: string, ...versions: string[]): MachineVersions {
	return {
		machine_id: id,
		machine_name: id,
		inventory_at: "2026-12-09T12:00:00Z",
		scopes: versions.map((version) => ({
			scope: "user",
			version,
			git_commit_sha: null,
			installed_at: null,
			last_updated: null,
			enabled: true,
		})),
	};
}

describe("versionsNote", () => {
	it("is null when every machine runs one version", () => {
		expect(versionsNote([machine("a", "0.7.1"), machine("b", "0.7.1")])).toBeNull();
		expect(versionsNote([])).toBeNull();
	});

	it("counts machines per version, most machines first", () => {
		expect(
			versionsNote([
				machine("a", "0.7.1"),
				machine("b", "0.7.1"),
				machine("c", "0.7.1"),
				machine("d", "0.6.4"),
			]),
		).toBe("3 machines on 0.7.1, 1 on 0.6.4.");
	});

	// A machine with the plugin at two versions in two scopes runs both.
	it("counts a machine once per version it has", () => {
		expect(versionsNote([machine("a", "0.7.1", "0.6.4")])).toBe(
			"1 machine on 0.7.1, 1 on 0.6.4.",
		);
	});
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @onlooker/web test plugin-trend plugin-versions`
Expected: FAIL. The modules don't exist.

- [ ] **Step 3: Implement**

`apps/web/src/api/pluginsApi.ts`:
```ts
import { apiClient } from "./client";
import type { InventoryScope } from "./machinesApi";

// The plugin pages' reads (ONL-327). Mirrors the types in
// apps/api/src/db/plugin-health.ts, the way sessionsApi.ts mirrors
// session-summaries.ts: no contract package backs these shapes, only
// packages/api-contract's cases, which both sides run.

export const PLUGIN_ENDPOINTS = {
	plugins: "/api/plugins",
	plugin: (name: string) => `/api/plugins/${encodeURIComponent(name)}`,
} as const;

export interface PluginWeek {
	/** The Monday the week starts on, in the reader's zone: "2026-09-14". */
	week_start: string;
	sessions: number;
	failed_sessions: number;
}

export interface PluginWindow {
	start: string;
	weeks: number;
}

export interface PluginHealth {
	name: string;
	weeks: PluginWeek[];
	installed_machines: number;
}

export interface PluginsOverview {
	window: PluginWindow;
	plugins: PluginHealth[];
	unclassified: string[];
	silent: string[];
}

export interface FailedSession {
	machine_id: string;
	session_id: string;
	started_at: string;
	failed: number;
	machine_name: string;
	projects: { key: string; basis: "remote" | "root" }[];
}

export interface MachineVersions {
	machine_id: string;
	machine_name: string;
	inventory_at: string;
	scopes: InventoryScope[];
}

export interface PluginDetail {
	name: string;
	window: PluginWindow;
	weeks: PluginWeek[];
	failed_sessions: FailedSession[];
	machines: MachineVersions[];
	reporting_machines: number;
}

const withTz = (path: string, tz: string) =>
	`${path}?tz=${encodeURIComponent(tz)}`;

export function listPlugins(tz: string): Promise<PluginsOverview> {
	return apiClient.get<PluginsOverview>(withTz(PLUGIN_ENDPOINTS.plugins, tz));
}

/** An unknown plugin, or someone else's, rejects with AuthApiError status 404. */
export function getPlugin(name: string, tz: string): Promise<PluginDetail> {
	return apiClient.get<PluginDetail>(withTz(PLUGIN_ENDPOINTS.plugin(name), tz));
}
```

`apps/web/src/lib/pluginPath.ts`:
```ts
/** Where one plugin's page lives. Encoded for the same reason sessionPath is. */
export function pluginPath(name: string): string {
	return `/plugins/${encodeURIComponent(name)}`;
}
```

`apps/web/src/lib/pluginTrend.ts`:
```ts
/**
 * Is a plugin getting better or worse (ONL-327)? The API sends weekly counts;
 * every rate, direction and sentence the plugin pages show is made here.
 *
 * Pure, so the thresholds below are pinned by tests rather than by eye.
 */

import type { PluginHealth, PluginWeek } from "../api/pluginsApi";
import { plural } from "./sessionRollup";

/** The recent period, and the one it's compared with, in weeks. */
export const PERIOD_WEEKS = 4;
/** Below this many sessions in either period, no direction is claimed. */
export const MIN_SESSIONS = 5;
/** A change smaller than this, in percentage points, is flat. */
export const FLAT_POINTS = 5;

export interface Period {
	sessions: number;
	failed: number;
	rate: number | null;
}

export interface Trend {
	current: Period;
	previous: Period;
	direction: "worse" | "better" | "flat";
	/**
	 * Flat for want of evidence rather than because nothing changed. The page
	 * says "too few sessions to call" instead of "flat".
	 */
	thin: boolean;
}

export interface RankedPlugin extends PluginHealth {
	trend: Trend;
}

/** The browser's own zone, which the API buckets weeks in. */
export function readerTimeZone(): string {
	return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Null for a week the plugin didn't run: "never ran" isn't "never failed". */
export function weeklyRates(weeks: PluginWeek[]): (number | null)[] {
	return weeks.map((w) => (w.sessions === 0 ? null : w.failed_sessions / w.sessions));
}

/** Summed before dividing, so a one-session week can't swing the period. */
function period(weeks: PluginWeek[]): Period {
	const sessions = weeks.reduce((sum, w) => sum + w.sessions, 0);
	const failed = weeks.reduce((sum, w) => sum + w.failed_sessions, 0);
	return { sessions, failed, rate: sessions === 0 ? null : failed / sessions };
}

export function trendOf(weeks: PluginWeek[]): Trend {
	const current = period(weeks.slice(-PERIOD_WEEKS));
	const previous = period(weeks.slice(-2 * PERIOD_WEEKS, -PERIOD_WEEKS));
	if (
		current.rate === null ||
		previous.rate === null ||
		current.sessions < MIN_SESSIONS ||
		previous.sessions < MIN_SESSIONS
	) {
		return { current, previous, direction: "flat", thin: true };
	}
	const points = (current.rate - previous.rate) * 100;
	const direction =
		Math.abs(points) < FLAT_POINTS ? "flat" : points > 0 ? "worse" : "better";
	return { current, previous, direction, thin: false };
}

const ORDER: Record<Trend["direction"], number> = { worse: 0, flat: 1, better: 2 };

/** Worse first, then flat, then better; highest current rate first within each. */
export function rankPlugins(plugins: PluginHealth[]): RankedPlugin[] {
	return plugins
		.map((plugin) => ({ ...plugin, trend: trendOf(plugin.weeks) }))
		.sort(
			(a, b) =>
				ORDER[a.trend.direction] - ORDER[b.trend.direction] ||
				(b.trend.current.rate ?? -1) - (a.trend.current.rate ?? -1) ||
				a.name.localeCompare(b.name),
		);
}

export function percent(rate: number): string {
	return `${Math.round(rate * 100)}%`;
}

/** The Plugins page's opening line: what got worse, if anything. */
export function overviewFinding(ranked: RankedPlugin[]): string {
	if (ranked.length === 0) return "No plugin events in the last 12 weeks.";
	const worse = ranked.filter((p) => p.trend.direction === "worse");
	if (worse.length === 0) {
		return `No plugin's failure rate rose over the last ${PERIOD_WEEKS} weeks.`;
	}
	const [first, ...rest] = worse;
	// Not thin, so both rates are numbers.
	const lead = `${first.name}'s failure rate rose from ${percent(first.trend.previous.rate ?? 0)} to ${percent(first.trend.current.rate ?? 0)} over the last ${PERIOD_WEEKS} weeks.`;
	return rest.length === 0
		? `${lead} Nothing else got worse.`
		: `${lead} ${rest.length} more ${rest.length === 1 ? "plugin" : "plugins"} got worse too.`;
}

/** A plugin page's opening line, in counts rather than percentages. */
export function detailFinding(trend: Trend): string {
	const { current, previous } = trend;
	if (current.sessions === 0) {
		return previous.sessions === 0
			? `No session ran it in the last ${2 * PERIOD_WEEKS} weeks.`
			: `Hasn't run in the last ${PERIOD_WEEKS} weeks.`;
	}
	const now = `Failed in ${current.failed} of ${plural(current.sessions, "session")} over the last ${PERIOD_WEEKS} weeks`;
	if (trend.thin) return `${now}. Too few sessions to call a trend.`;
	const was = `${previous.failed} of ${previous.sessions}`;
	if (trend.direction === "worse") return `${now}, up from ${was}.`;
	if (trend.direction === "better") return `${now}, down from ${was}.`;
	return `${now}, about the same as the ${was} before.`;
}
```

`apps/web/src/lib/pluginVersions.ts`:
```ts
import type { MachineVersions } from "../api/pluginsApi";

/**
 * "3 machines on 0.7.1, 1 on 0.6.4." when the machines disagree, null when
 * they don't. From each machine's current inventory only: which version ran
 * in a past session isn't recorded yet (ONL-327's follow-ups).
 */
export function versionsNote(machines: MachineVersions[]): string | null {
	const counts = new Map<string, number>();
	for (const machine of machines) {
		for (const version of new Set(machine.scopes.map((s) => s.version))) {
			counts.set(version, (counts.get(version) ?? 0) + 1);
		}
	}
	if (counts.size < 2) return null;
	const [first, ...rest] = [...counts.entries()].sort(
		(a, b) => b[1] - a[1] || b[0].localeCompare(a[0], undefined, { numeric: true }),
	);
	const lead = `${first[1]} ${first[1] === 1 ? "machine" : "machines"} on ${first[0]}`;
	return `${[lead, ...rest.map(([v, n]) => `${n} on ${v}`)].join(", ")}.`;
}
```

In `apps/web/src/api/config.ts`, append:
```ts
/**
 * The marketing site, which holds each plugin's docs at /plugins/<name>.
 * Constant rather than env-driven: staging and local builds link to the same
 * public docs.
 */
export const WEBSITE_ORIGIN = "https://onlooker.dev";
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @onlooker/web test plugin-trend plugin-versions`
Expected: PASS, 16 tests.

- [ ] **Step 5: Commit**

Through `/git-workflow:commit`. Suggested subject: `feat(web): say which way a plugin is heading, in words :compass:`

---

### Task 6: The chart and the sparkline

**Files:**
- Create: `apps/web/src/components/FailureRateChart.tsx`, `apps/web/src/components/Sparkline.tsx`
- Test: `apps/web/src/__tests__/failure-rate-chart.test.tsx`

**Interfaces:**
- Consumes: `weeklyRates`, `PluginWeek`
- Produces:
  - `<FailureRateChart weeks={PluginWeek[]} />` (default export)
  - `<Sparkline weeks={PluginWeek[]} />` (default export)

- [ ] **Step 1: Write the failing test**

```tsx
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { PluginWeek } from "../api/pluginsApi";
import FailureRateChart from "../components/FailureRateChart";
import Sparkline from "../components/Sparkline";

const WEEKS: PluginWeek[] = [
	{ week_start: "2026-11-16", sessions: 0, failed_sessions: 0 },
	{ week_start: "2026-11-23", sessions: 8, failed_sessions: 0 },
	{ week_start: "2026-11-30", sessions: 4, failed_sessions: 1 },
];

describe("FailureRateChart", () => {
	// The bars are aria-hidden; this table is what a screen reader gets.
	it("gives every week a row with its sessions and rate", () => {
		render(<FailureRateChart weeks={WEEKS} />);
		const table = screen.getByRole("table", { name: "Failure rate by week" });
		const rows = within(table).getAllByRole("row").slice(1);

		expect(rows.map((r) => r.textContent)).toEqual([
			expect.stringContaining("No sessions"),
			expect.stringContaining("0 of 8"),
			expect.stringContaining("1 of 4 · 25%"),
		]);
	});

	// A gap, not a zero-height bar: "never ran" isn't "never failed".
	it("draws a bar for every week that ran and none for a week that didn't", () => {
		const { container } = render(<FailureRateChart weeks={WEEKS} />);
		expect(container.querySelectorAll("[data-testid=rate-bar]")).toHaveLength(2);
	});
});

describe("Sparkline", () => {
	it("is hidden from assistive tech, because the row says the rate", () => {
		const { container } = render(<Sparkline weeks={WEEKS} />);
		expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
	});
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm --filter @onlooker/web test failure-rate-chart`
Expected: FAIL. The modules don't exist.

- [ ] **Step 3: Implement**

`apps/web/src/components/FailureRateChart.tsx`:
```tsx
import type { PluginWeek } from "../api/pluginsApi";
import { percent, weeklyRates } from "../lib/pluginTrend";
import { PALETTE } from "./palette";

// One plugin's failure rate, one bar per week (ONL-327). Bar height is the
// share of sessions that failed. The session count sits under each bar, so a
// 100% week built on one session reads as thin rather than alarming.

const BAR = 32;
const GAP = 8;
const HEIGHT = 120;
/** So a week that ran without failing still shows a bar, distinct from a gap. */
const FLOOR = 2;

// The same visually-hidden recipe SessionsPage uses.
const HIDDEN = {
	position: "absolute",
	width: "1px",
	height: "1px",
	margin: "-1px",
	padding: 0,
	overflow: "hidden",
	clip: "rect(0, 0, 0, 0)",
	whiteSpace: "nowrap",
	border: 0,
} as const;

function weekLabel(weekStart: string): string {
	// A local date, not an instant: no "Z", so the reader's zone doesn't move it.
	return new Date(`${weekStart}T00:00:00`).toLocaleDateString(undefined, {
		month: "short",
		day: "numeric",
	});
}

export default function FailureRateChart({ weeks }: { weeks: PluginWeek[] }) {
	const rates = weeklyRates(weeks);
	const width = weeks.length * (BAR + GAP);

	return (
		<figure style={{ margin: 0 }}>
			<svg
				aria-hidden="true"
				viewBox={`0 0 ${width} ${HEIGHT + 24}`}
				width="100%"
				style={{ display: "block", maxWidth: "40rem" }}
			>
				{weeks.map((week, i) => {
					const rate = rates[i];
					const x = i * (BAR + GAP);
					const h = rate === null ? 0 : Math.max(FLOOR, rate * HEIGHT);
					return (
						<g key={week.week_start}>
							<line
								x1={x}
								x2={x + BAR}
								y1={HEIGHT}
								y2={HEIGHT}
								stroke={PALETTE.border}
								strokeWidth={2}
							/>
							{rate === null ? null : (
								<rect
									data-testid="rate-bar"
									x={x}
									y={HEIGHT - h}
									width={BAR}
									height={h}
									fill={rate > 0 ? PALETTE.danger : PALETTE.accent}
								/>
							)}
							<text
								x={x + BAR / 2}
								y={HEIGHT + 18}
								textAnchor="middle"
								fontSize="12"
								fill={PALETTE.muted}
							>
								{week.sessions}
							</text>
						</g>
					);
				})}
			</svg>
			<table style={HIDDEN}>
				<caption>Failure rate by week</caption>
				<thead>
					<tr>
						<th scope="col">Week of</th>
						<th scope="col">Failed sessions</th>
					</tr>
				</thead>
				<tbody>
					{weeks.map((week, i) => {
						const rate = rates[i];
						return (
							<tr key={week.week_start}>
								<th scope="row">{weekLabel(week.week_start)}</th>
								<td>
									{rate === null
										? "No sessions"
										: `${week.failed_sessions} of ${week.sessions} · ${percent(rate)}`}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
			<figcaption style={{ color: PALETTE.muted, fontSize: "0.85em" }}>
				Bar height is the share of sessions that failed. The number under each
				bar is how many sessions ran it.
			</figcaption>
		</figure>
	);
}
```

`apps/web/src/components/Sparkline.tsx`:
```tsx
import type { PluginWeek } from "../api/pluginsApi";
import { weeklyRates } from "../lib/pluginTrend";
import { PALETTE } from "./palette";

// FailureRateChart's marks at row size, for the Plugins list (ONL-327).
// aria-hidden: the row's text already states the rate and the direction.

const BAR = 6;
const GAP = 2;
const HEIGHT = 20;

export default function Sparkline({ weeks }: { weeks: PluginWeek[] }) {
	const rates = weeklyRates(weeks);
	return (
		<svg
			aria-hidden="true"
			width={weeks.length * (BAR + GAP)}
			height={HEIGHT}
			style={{ flex: "none" }}
		>
			{weeks.map((week, i) => {
				const rate = rates[i];
				if (rate === null) return null;
				const h = Math.max(1, rate * HEIGHT);
				return (
					<rect
						key={week.week_start}
						x={i * (BAR + GAP)}
						y={HEIGHT - h}
						width={BAR}
						height={h}
						fill={rate > 0 ? PALETTE.danger : PALETTE.accent}
					/>
				);
			})}
		</svg>
	);
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm --filter @onlooker/web test failure-rate-chart`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

Through `/git-workflow:commit`. Suggested subject: `feat(web): draw a plugin's failure rate week by week :bar_chart:`

---

### Task 7: The Plugins page, its route and its nav entry

**Files:**
- Create: `apps/web/src/pages/PluginsPage.tsx`
- Test: `apps/web/src/__tests__/plugins-page.test.tsx`
- Modify: `apps/web/src/components/sections.ts` (entry between Sessions and Projects)
- Modify: `apps/web/src/App.tsx` (import + `/plugins` route after `/sessions/:machineId/:sessionId`)
- Modify: `apps/web/src/__tests__/shell-headings.test.tsx` (stub `../api/pluginsApi`)

**Interfaces:**
- Consumes: `listPlugins`, `rankPlugins`, `overviewFinding`, `percent`, `readerTimeZone`, `PERIOD_WEEKS`, `pluginPath`, `Sparkline`, `plural`
- Produces: the default export `PluginsPage`

- [ ] **Step 1: Write the failing test**

`apps/web/src/__tests__/plugins-page.test.tsx`:
```tsx
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginWeek } from "../api/pluginsApi";

const mocks = vi.hoisted(() => ({ listPlugins: vi.fn() }));
vi.mock("../api/pluginsApi", () => ({ listPlugins: mocks.listPlugins }));

const { default: PluginsPage } = await import("../pages/PluginsPage");

function weeks(before: [number, number], after: [number, number]): PluginWeek[] {
	return Array.from({ length: 12 }, (_, i) => {
		const [sessions, failed] = i < 4 ? [0, 0] : i < 8 ? before : after;
		return { week_start: `2026-09-${14 + i}`, sessions, failed_sessions: failed };
	});
}

function renderPage() {
	return render(
		<MemoryRouter>
			<PluginsPage />
		</MemoryRouter>,
	);
}

beforeEach(() => mocks.listPlugins.mockReset());

describe("PluginsPage", () => {
	it("asks for the reader's own timezone", async () => {
		mocks.listPlugins.mockResolvedValue({
			window: { start: "2026-09-14", weeks: 12 },
			plugins: [],
			unclassified: [],
			silent: [],
		});
		renderPage();
		await screen.findByText("No plugin events in the last 12 weeks.");
		expect(mocks.listPlugins).toHaveBeenCalledWith(
			Intl.DateTimeFormat().resolvedOptions().timeZone,
		);
	});

	it("leads with what got worse and lists worst first, each linking to its page", async () => {
		mocks.listPlugins.mockResolvedValue({
			window: { start: "2026-09-14", weeks: 12 },
			plugins: [
				{ name: "curator", weeks: weeks([10, 1], [10, 1]), installed_machines: 2 },
				{ name: "librarian", weeks: weeks([10, 0], [10, 3]), installed_machines: 1 },
			],
			unclassified: ["futureplugin"],
			silent: ["counsel"],
		});
		renderPage();

		expect(await screen.findByTestId("plugins-finding")).toHaveTextContent(
			"librarian's failure rate rose from 0% to 30%",
		);
		const rows = within(screen.getByTestId("plugin-rows")).getAllByRole("listitem");
		expect(rows[0]).toHaveTextContent("librarian");
		expect(rows[0]).toHaveTextContent("Worse");
		expect(within(rows[0]).getByRole("link", { name: "librarian" })).toHaveAttribute(
			"href",
			"/plugins/librarian",
		);
		expect(rows[1]).toHaveTextContent("Flat");
		expect(screen.getByText(/Installed, no events in 12 weeks: counsel/)).toBeInTheDocument();
		expect(screen.getByText(/Unclassified: futureplugin/)).toBeInTheDocument();
	});

	it("says too few to call rather than flat on thin evidence", async () => {
		mocks.listPlugins.mockResolvedValue({
			window: { start: "2026-09-14", weeks: 12 },
			plugins: [{ name: "tribunal", weeks: weeks([1, 0], [1, 1]), installed_machines: 1 }],
			unclassified: [],
			silent: [],
		});
		renderPage();
		expect(await screen.findByText("Too few to call")).toBeInTheDocument();
	});

	// Never an empty list for a read that didn't succeed.
	it("shows the error, and no rates, when the read fails", async () => {
		mocks.listPlugins.mockRejectedValue(new Error("boom"));
		renderPage();
		expect(await screen.findByRole("alert")).toBeInTheDocument();
		expect(screen.queryByTestId("plugin-rows")).not.toBeInTheDocument();
	});
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm --filter @onlooker/web test plugins-page`
Expected: FAIL. The module doesn't exist.

- [ ] **Step 3: Implement the page**

`apps/web/src/pages/PluginsPage.tsx`:
```tsx
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { listPlugins, type PluginsOverview } from "../api/pluginsApi";
import { PALETTE } from "../components/palette";
import Sparkline from "../components/Sparkline";
import { Lead, Loading, Panel } from "../components/ui";
import { describeError } from "../lib/apiErrors";
import type { Load } from "../lib/load";
import { pluginPath } from "../lib/pluginPath";
import {
	overviewFinding,
	PERIOD_WEEKS,
	percent,
	type RankedPlugin,
	rankPlugins,
	readerTimeZone,
} from "../lib/pluginTrend";
import { plural } from "../lib/sessionRollup";

// Every plugin's last twelve weeks, worst trend first (ONL-327). The question
// is "is anything getting worse?", so the page answers it in a sentence before
// the rows.

const muted = { color: PALETTE.muted, fontSize: "0.85em" } as const;

const DIRECTION: Record<RankedPlugin["trend"]["direction"], { label: string; color: string }> = {
	worse: { label: "Worse", color: PALETTE.danger },
	better: { label: "Better", color: PALETTE.accent },
	flat: { label: "Flat", color: PALETTE.muted },
};

function Row({ plugin }: { plugin: RankedPlugin }) {
	const { trend } = plugin;
	const direction = trend.thin
		? { label: "Too few to call", color: PALETTE.muted }
		: DIRECTION[trend.direction];
	const total = plugin.weeks.reduce((sum, w) => sum + w.sessions, 0);
	return (
		<li
			style={{
				display: "flex",
				flexWrap: "wrap",
				alignItems: "center",
				gap: "var(--space-1) var(--space-4)",
				padding: "var(--space-3) 0",
				borderBottom: `2px solid ${PALETTE.border}`,
			}}
		>
			<Link to={pluginPath(plugin.name)} style={{ color: PALETTE.accent, fontWeight: 700 }}>
				{plugin.name}
			</Link>
			<Sparkline weeks={plugin.weeks} />
			<span style={{ fontVariantNumeric: "tabular-nums" }}>
				{trend.current.rate === null
					? `No sessions in the last ${PERIOD_WEEKS} weeks`
					: `${percent(trend.current.rate)} failed, last ${PERIOD_WEEKS} weeks`}
			</span>
			<span style={{ color: direction.color, fontWeight: 700 }}>{direction.label}</span>
			<span style={muted}>
				{plural(total, "session")} · installed on {plural(plugin.installed_machines, "machine")}
			</span>
		</li>
	);
}

export default function PluginsPage() {
	const [read, setRead] = useState<Load<PluginsOverview>>({ kind: "loading" });

	useEffect(() => {
		let active = true;
		listPlugins(readerTimeZone())
			.then((value) => {
				if (active) setRead({ kind: "loaded", value });
			})
			.catch((error: unknown) => {
				if (active)
					setRead({
						kind: "failed",
						message: describeError(error, "Plugin history could not be read."),
					});
			});
		return () => {
			active = false;
		};
	}, []);

	if (read.kind === "loading") return <Loading label="Reading plugin history…" />;
	if (read.kind === "failed") {
		return (
			<p role="alert" style={{ color: PALETTE.danger }}>
				{read.message}
			</p>
		);
	}

	const { silent, unclassified } = read.value;
	const ranked = rankPlugins(read.value.plugins);

	return (
		<div>
			<Lead testId="plugins-finding">{overviewFinding(ranked)}</Lead>
			{ranked.length > 0 ? (
				<Panel title="Last 12 weeks" icon="Plug">
					<ul data-testid="plugin-rows" style={{ margin: 0, padding: 0, listStyle: "none" }}>
						{ranked.map((plugin) => (
							<Row key={plugin.name} plugin={plugin} />
						))}
					</ul>
				</Panel>
			) : null}
			{silent.length > 0 ? (
				<p style={{ margin: "var(--space-3) 0 0", ...muted }}>
					Installed, no events in 12 weeks: {silent.join(", ")}.
				</p>
			) : null}
			{unclassified.length > 0 ? (
				<p style={{ margin: "var(--space-2) 0 0", ...muted }}>
					Unclassified: {unclassified.join(", ")}.
				</p>
			) : null}
		</div>
	);
}
```

- [ ] **Step 4: Run the page test**

Run: `pnpm --filter @onlooker/web test plugins-page`
Expected: PASS, 4 tests.

- [ ] **Step 5: Add the route and nav entry**

In `apps/web/src/components/sections.ts`, between the Sessions and Projects entries:
```ts
	// Plug, the icon the home page's Plugins panel already uses. It is in
	// packages/brand's UNPLATED_ICONS, so assets.test.ts already holds it to
	// the coverage floor on every moving ground (ONL-327).
	{ to: "/plugins", label: "Plugins", icon: "Plug" },
```

In `apps/web/src/App.tsx`, import `PluginsPage` in alphabetical position. Add this after the `/sessions/:machineId/:sessionId` route:
```tsx
						<Route
							path="/plugins"
							element={
								<Protected>
									<PluginsPage />
								</Protected>
							}
						/>
```

In `apps/web/src/__tests__/shell-headings.test.tsx`, after the `../api/projectsApi` mock:
```ts
// The it.each renders /plugins once it is in SECTIONS.
vi.mock("../api/pluginsApi", () => ({
	PLUGIN_ENDPOINTS: { plugins: "/api/plugins" },
	listPlugins: () =>
		Promise.resolve({
			window: { start: "", weeks: 12 },
			plugins: [],
			unclassified: [],
			silent: [],
		}),
	getPlugin: vi.fn(),
}));
```

- [ ] **Step 6: Run the whole web suite**

Run: `pnpm --filter @onlooker/web test`
Expected: PASS. If another test renders `App` or the nav and fails, fix it the same way:
- an unmocked `pluginsApi` fetch → add the stub above
- a hard-coded count of nav links → add one, with a comment naming ONL-327

Read each failing assertion before changing it. If anything fails for a reason other than those two, stop and report it.

Run: `pnpm --filter @onlooker/web typecheck`
Expected: no errors.

- [ ] **Step 7: Commit**

Through `/git-workflow:commit`. Suggested subject: `feat(web): list every plugin worst trend first :plug:`

---

### Task 8: The plugin detail page

**Files:**
- Create: `apps/web/src/pages/PluginDetailPage.tsx`
- Test: `apps/web/src/__tests__/plugin-detail-page.test.tsx`
- Modify: `apps/web/src/App.tsx` (`/plugins/:name` route)
- Modify: `apps/web/src/monitoring.provider.ts` (add `"/plugins/:name"` to `PARAMETERIZED_ROUTES`)
- Modify: `apps/web/src/__tests__/monitoring.provider.test.ts` (one case)

**Interfaces:**
- Consumes:
  - `getPlugin`, `PluginDetail`, `trendOf`, `detailFinding`, `readerTimeZone`, `versionsNote`, `WEBSITE_ORIGIN`
  - `EMITTERS` (from `../lib/installedPlugins`), `sessionPath`, `FailureRateChart`
  - `listLabels`, `labelIdentity`, `RepositoryName`, `projectPath`
- Produces: the default export `PluginDetailPage`

- [ ] **Step 1: Write the failing test**

`apps/web/src/__tests__/plugin-detail-page.test.tsx`:
```tsx
import { AuthApiError } from "@onlooker/auth-react";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getPlugin: vi.fn(), listLabels: vi.fn() }));
vi.mock("../api/pluginsApi", () => ({ getPlugin: mocks.getPlugin }));
vi.mock("../api/labelsApi", async () => {
	const actual =
		await vi.importActual<typeof import("../api/labelsApi")>("../api/labelsApi");
	return { ...actual, listLabels: mocks.listLabels };
});

const { default: PluginDetailPage } = await import("../pages/PluginDetailPage");

const SCOPE = {
	scope: "user",
	git_commit_sha: null,
	installed_at: null,
	last_updated: null,
	enabled: true,
};

function detail(overrides: Record<string, unknown> = {}) {
	return {
		name: "librarian",
		window: { start: "2026-09-14", weeks: 12 },
		weeks: Array.from({ length: 12 }, (_, i) => ({
			week_start: `2026-09-${14 + i}`,
			sessions: i < 4 ? 0 : 10,
			failed_sessions: i < 8 ? 0 : 3,
		})),
		failed_sessions: [
			{
				machine_id: "m1",
				session_id: "s1",
				started_at: "2026-12-08T15:00:00Z",
				failed: 2,
				machine_name: "work laptop",
				projects: [{ key: "aaaaaaaaaaaa", basis: "remote" }],
			},
		],
		machines: [
			{ machine_id: "m1", machine_name: "work laptop", inventory_at: "2026-12-09T12:00:00Z", scopes: [{ ...SCOPE, version: "0.7.1" }] },
			{ machine_id: "m2", machine_name: "desk", inventory_at: "2026-12-09T12:00:00Z", scopes: [{ ...SCOPE, version: "0.6.4" }] },
		],
		reporting_machines: 2,
		...overrides,
	};
}

function renderAt(path = "/plugins/librarian") {
	return render(
		<MemoryRouter initialEntries={[path]}>
			<Routes>
				<Route path="/plugins/:name" element={<PluginDetailPage />} />
			</Routes>
		</MemoryRouter>,
	);
}

beforeEach(() => {
	mocks.getPlugin.mockReset();
	mocks.listLabels.mockReset();
	mocks.listLabels.mockResolvedValue(new Map());
});

describe("PluginDetailPage", () => {
	it("leads with the finding and links the docs for an Onlooker plugin", async () => {
		mocks.getPlugin.mockResolvedValue(detail());
		renderAt();

		expect(await screen.findByTestId("plugin-finding")).toHaveTextContent(
			"Failed in 12 of 40 sessions over the last 4 weeks, up from 0 of 40.",
		);
		expect(screen.getByRole("link", { name: /Docs/ })).toHaveAttribute(
			"href",
			"https://onlooker.dev/plugins/librarian",
		);
		expect(mocks.getPlugin).toHaveBeenCalledWith(
			"librarian",
			Intl.DateTimeFormat().resolvedOptions().timeZone,
		);
	});

	// futureplugin emits nothing the schema knows, so onlooker.dev has no
	// page for it, and a link would 404.
	it("links no docs for a plugin the schema doesn't know", async () => {
		mocks.getPlugin.mockResolvedValue(detail({ name: "futureplugin" }));
		renderAt("/plugins/futureplugin");
		await screen.findByTestId("plugin-finding");
		expect(screen.queryByRole("link", { name: /Docs/ })).not.toBeInTheDocument();
	});

	it("links each failed session to its own page", async () => {
		mocks.getPlugin.mockResolvedValue(detail());
		renderAt();
		const list = await screen.findByTestId("failed-sessions");
		const link = within(list).getAllByRole("link")[0];
		expect(link).toHaveAttribute("href", "/sessions/m1/s1");
		expect(list).toHaveTextContent("work laptop");
		expect(list).toHaveTextContent("Failed 2×");
	});

	it("says when machines disagree about the version", async () => {
		mocks.getPlugin.mockResolvedValue(detail());
		renderAt();
		expect(await screen.findByText("1 machine on 0.7.1, 1 on 0.6.4.")).toBeInTheDocument();
	});

	it("tells unreported apart from not installed", async () => {
		mocks.getPlugin.mockResolvedValue(detail({ machines: [], reporting_machines: 0 }));
		const { unmount } = renderAt();
		expect(
			await screen.findByText("No machine has reported its installed plugins."),
		).toBeInTheDocument();
		unmount();

		mocks.getPlugin.mockResolvedValue(detail({ machines: [], reporting_machines: 3 }));
		renderAt();
		expect(
			await screen.findByText("Not installed on any machine that reports its plugins."),
		).toBeInTheDocument();
	});

	it("says no session failed rather than showing an empty list", async () => {
		mocks.getPlugin.mockResolvedValue(detail({ failed_sessions: [] }));
		renderAt();
		expect(
			await screen.findByText("No session failed in the last 12 weeks."),
		).toBeInTheDocument();
	});

	it("renders not-found for an unknown plugin", async () => {
		mocks.getPlugin.mockRejectedValue(new AuthApiError(404, "not_found", "No such plugin"));
		renderAt("/plugins/nobody");
		expect(
			await screen.findByText("No plugin by that name has reported anything."),
		).toBeInTheDocument();
	});

	it("shows the error when the read fails", async () => {
		mocks.getPlugin.mockRejectedValue(new Error("boom"));
		renderAt();
		expect(await screen.findByRole("alert")).toBeInTheDocument();
	});
});
```

Before running: check the `AuthApiError` constructor's argument order in `@onlooker/auth-react`, and match how `session-detail-page.test.tsx` builds its 404.

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm --filter @onlooker/web test plugin-detail-page`
Expected: FAIL. The module doesn't exist.

- [ ] **Step 3: Implement**

`apps/web/src/pages/PluginDetailPage.tsx`:
```tsx
import { AuthApiError } from "@onlooker/auth-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { WEBSITE_ORIGIN } from "../api/config";
import { type LabelMap, labelIdentity, listLabels } from "../api/labelsApi";
import { getPlugin, type PluginDetail } from "../api/pluginsApi";
import FailureRateChart from "../components/FailureRateChart";
import { RepositoryName } from "../components/ProjectName";
import { PALETTE } from "../components/palette";
import { EmptyState, Lead, Loading, Panel } from "../components/ui";
import { describeError } from "../lib/apiErrors";
import { EMITTERS } from "../lib/installedPlugins";
import { detailFinding, readerTimeZone, trendOf } from "../lib/pluginTrend";
import { versionsNote } from "../lib/pluginVersions";
import { projectPath } from "../lib/projectPath";
import { sessionPath } from "../lib/sessionPath";

// One plugin's twelve weeks (ONL-327): which way it's heading, the sessions
// it failed in, and the versions its machines run today. Versions come from
// each machine's current inventory; which version ran in a past session isn't
// recorded yet.

type Read =
	| { kind: "pending" }
	| { kind: "ready"; detail: PluginDetail }
	| { kind: "missing" }
	| { kind: "failed"; message: string };

const muted = { color: PALETTE.muted, fontSize: "0.85em" } as const;

const ROW = {
	display: "flex",
	flexWrap: "wrap",
	alignItems: "baseline",
	gap: "var(--space-1) var(--space-4)",
	padding: "var(--space-3) 0",
	borderBottom: `2px solid ${PALETTE.border}`,
} as const;

function when(iso: string): string {
	return new Date(iso).toLocaleString(undefined, {
		weekday: "short",
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
	});
}

export default function PluginDetailPage() {
	const { name = "" } = useParams();
	const navigate = useNavigate();
	const [read, setRead] = useState<Read>({ kind: "pending" });
	// Quiet on failure: a missing repository label costs a row a name, not the page.
	const [labels, setLabels] = useState<LabelMap>(new Map());

	useEffect(() => {
		let active = true;
		setRead({ kind: "pending" });
		getPlugin(name, readerTimeZone())
			.then((detail) => {
				if (active) setRead({ kind: "ready", detail });
			})
			.catch((error: unknown) => {
				if (!active) return;
				if (error instanceof AuthApiError && error.status === 404) {
					setRead({ kind: "missing" });
				} else {
					setRead({
						kind: "failed",
						message: describeError(error, "That plugin could not be read."),
					});
				}
			});
		return () => {
			active = false;
		};
	}, [name]);

	useEffect(() => {
		let active = true;
		listLabels()
			.then((loaded) => {
				if (active) setLabels(loaded);
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, []);

	return (
		<div>
			<p style={{ margin: "0 0 var(--space-4)" }}>
				<Link to="/plugins" style={{ color: PALETTE.accent }}>
					← All plugins
				</Link>
			</p>
			{read.kind === "pending" ? (
				<Loading label="Reading this plugin's history…" />
			) : read.kind === "missing" ? (
				<EmptyState
					title="No plugin by that name has reported anything."
					action={{ label: "Back to Plugins", onClick: () => navigate("/plugins") }}
				>
					Nothing in the last 12 weeks heard from it, and none of your machines
					lists it as installed.
				</EmptyState>
			) : read.kind === "failed" ? (
				<p role="alert" style={{ color: PALETTE.danger }}>
					{read.message}
				</p>
			) : (
				<Detail detail={read.detail} labels={labels} />
			)}
		</div>
	);
}

function Detail({ detail, labels }: { detail: PluginDetail; labels: LabelMap }) {
	const note = versionsNote(detail.machines);
	return (
		<>
			<h2 style={{ display: "flex", alignItems: "baseline", gap: "var(--space-4)", margin: "0 0 var(--space-4)" }}>
				{detail.name}
				{EMITTERS.has(detail.name) ? (
					<a
						href={`${WEBSITE_ORIGIN}/plugins/${encodeURIComponent(detail.name)}`}
						style={{ color: PALETTE.accent, fontSize: "0.6em", fontWeight: 400 }}
					>
						Docs
					</a>
				) : null}
			</h2>

			<Lead testId="plugin-finding">{detailFinding(trendOf(detail.weeks))}</Lead>

			<Panel title="Failure rate by week">
				<FailureRateChart weeks={detail.weeks} />
			</Panel>

			<Panel title="Sessions that failed">
				{detail.failed_sessions.length === 0 ? (
					<p style={{ margin: 0, color: PALETTE.muted }}>
						No session failed in the last 12 weeks.
					</p>
				) : (
					<ul data-testid="failed-sessions" style={{ margin: 0, padding: 0, listStyle: "none" }}>
						{detail.failed_sessions.map((s) => (
							<li key={`${s.machine_id}:${s.session_id}`} style={ROW}>
								<Link to={sessionPath(s.machine_id, s.session_id)} style={{ color: PALETTE.accent }}>
									{when(s.started_at)}
								</Link>
								<span>{s.machine_name}</span>
								{s.projects.map((p) => {
									// A root key names a path on one machine, so its label does too.
									const machineId = p.basis === "root" ? s.machine_id : null;
									return (
										<RepositoryName
											key={p.key}
											project={{ key: p.key, machineId }}
											name={labels.get(labelIdentity(p.key, machineId)) ?? null}
											href={projectPath(p.key, machineId)}
										/>
									);
								})}
								<span style={{ marginLeft: "auto", color: PALETTE.danger }}>
									<span aria-hidden="true">✕ </span>
									{`Failed ${s.failed}×`}
								</span>
							</li>
						))}
					</ul>
				)}
			</Panel>

			<Panel title="Machines and versions">
				{detail.reporting_machines === 0 ? (
					<p style={{ margin: 0, color: PALETTE.muted }}>
						No machine has reported its installed plugins.
					</p>
				) : detail.machines.length === 0 ? (
					<p style={{ margin: 0, color: PALETTE.muted }}>
						Not installed on any machine that reports its plugins.
					</p>
				) : (
					<>
						{note ? <p style={{ margin: "0 0 var(--space-2)" }}>{note}</p> : null}
						<table style={{ borderCollapse: "collapse", width: "100%" }}>
							<thead>
								<tr style={muted}>
									<th scope="col" style={{ textAlign: "left" }}>Machine</th>
									<th scope="col" style={{ textAlign: "left" }}>Scope</th>
									<th scope="col" style={{ textAlign: "left" }}>Version</th>
									<th scope="col" style={{ textAlign: "left" }}>Enabled</th>
									<th scope="col" style={{ textAlign: "left" }}>Reported</th>
								</tr>
							</thead>
							<tbody>
								{detail.machines.flatMap((m) =>
									m.scopes.map((scope) => (
										<tr key={`${m.machine_id}:${scope.scope}`}>
											<td>{m.machine_name}</td>
											<td style={{ fontFamily: "var(--font-data)" }}>{scope.scope}</td>
											<td style={{ fontFamily: "var(--font-data)" }}>{scope.version}</td>
											<td>{scope.enabled === null ? "Unknown" : scope.enabled ? "Yes" : "No"}</td>
											<td style={muted}>{when(m.inventory_at)}</td>
										</tr>
									)),
								)}
							</tbody>
						</table>
					</>
				)}
			</Panel>
		</>
	);
}
```

Check `RepositoryName` and `projectPath` signatures against `SessionDetailPage.tsx` lines 420–435, and adjust if `projectPath` takes different arguments.

In `apps/web/src/App.tsx`, import `PluginDetailPage` and add this after the `/plugins` route:
```tsx
						<Route
							path="/plugins/:name"
							element={
								<Protected>
									<PluginDetailPage />
								</Protected>
							}
						/>
```

In `apps/web/src/monitoring.provider.ts`, add `"/plugins/:name",` to `PARAMETERIZED_ROUTES`, so every plugin's page reports as one transaction rather than one per name. In `monitoring.provider.test.ts`, beside the existing `routeName` cases, add:
```ts
	it("names every plugin page as one route", () => {
		expect(routeName("/plugins/librarian")).toBe("/plugins/:name");
	});
```
If `routeName` isn't imported there, add it to the existing import from `../monitoring.provider`.

- [ ] **Step 4: Run the tests**

Run: `pnpm --filter @onlooker/web test plugin-detail-page monitoring.provider`
Expected: PASS.

Run: `pnpm --filter @onlooker/web test` and `pnpm --filter @onlooker/web typecheck`
Expected: PASS, no errors.

- [ ] **Step 5: Commit**

Through `/git-workflow:commit`. Suggested subject: `feat(web): give each plugin a page of its own :microscope:`

---

### Task 9: Link the home panel to the new pages

**Files:**
- Modify: `apps/web/src/components/HomePluginsPanel.tsx`
- Test: `apps/web/src/__tests__/home-plugins-panel.test.tsx`

- [ ] **Step 1: Write the failing test**

Add these to `home-plugins-panel.test.tsx`. Use its existing render helper and session fixtures; read the file first and match their names:
```tsx
	it("links each plugin's name to its page", () => {
		// Render with sessions where historian failed, as the existing failure
		// case does.
		expect(screen.getByRole("link", { name: "historian" })).toHaveAttribute(
			"href",
			"/plugins/historian",
		);
	});

	it("links to all plugins", () => {
		expect(screen.getByRole("link", { name: "All plugins" })).toHaveAttribute(
			"href",
			"/plugins",
		);
	});
```
If an existing test asserts the old "Plugin activity per session" link, change that assertion to the new one.

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm --filter @onlooker/web test home-plugins-panel`
Expected: FAIL. There's no link named "historian".

- [ ] **Step 3: Implement**

In `HomePluginsPanel.tsx`:
- Import `pluginPath` from `../lib/pluginPath`.
- Replace `<span>{week.plugin}</span>` with:
```tsx
<Link to={pluginPath(week.plugin)} style={{ color: PALETTE.accent }}>
	{week.plugin}
</Link>
```
- Replace the footer link with:
```tsx
<Link to="/plugins" style={{ color: PALETTE.accent }}>
	All plugins
</Link>
```
- Update the file comment to mention that rows link to `/plugins/:name` (ONL-327).

- [ ] **Step 4: Run the test**

Run: `pnpm --filter @onlooker/web test home`
Expected: PASS.

- [ ] **Step 5: Commit**

Through `/git-workflow:commit`. Suggested subject: `feat(web): lead the home panel's plugins to their pages :link:`

---

### Task 10: Seed twelve weeks of plugin history

**Files:**
- Modify: `apps/api/scripts/seed-dev/fixtures.ts`
- Test: `apps/api/scripts/seed-dev/fixtures.test.ts`

**Interfaces:**
- Consumes: the existing `SESSION_ROWS`, `PROFILES`, `sessions(now)`, `plugin()`, `machines(now)`
- Produces: the same exports. `sessions(now)` gains trend rows aged 7–83 days, so the home page's week is unchanged.

- [ ] **Step 1: Write the failing tests**

Add these to `fixtures.test.ts`, inside the sessions `describe`, using its existing `now` and `all`:
```ts
	// ONL-327: each trend the Plugins page draws needs history behind it. All
	// of it is older than the home page's week, so the week's tests hold.
	it("gives the plugin pages twelve weeks of trends", () => {
		const failedIn = (plugin: string, fromDay: number, toDay: number) =>
			all.filter((s) => {
				const age = (now.getTime() - Date.parse(s.body.started_at)) / 86_400_000;
				return (
					age >= fromDay &&
					age < toDay &&
					Object.keys(s.body.counts_by_type ?? {}).some(
						(t) =>
							t.startsWith(`${plugin}.`) &&
							/(errored|failed|unavailable)$/.test(t),
					)
				);
			}).length;

		// librarian worse: more failures in the last 4 weeks than the 4 before.
		expect(failedIn("librarian", 0, 28)).toBeGreaterThan(failedIn("librarian", 28, 56));
		// curator better: the reverse.
		expect(failedIn("curator", 28, 56)).toBeGreaterThan(failedIn("curator", 0, 28));
	});

	it("runs two versions of historian across dev's machines", () => {
		const versions = machines(now)
			.filter((m) => m.owner === "dev" && m.inventory)
			.flatMap((m) =>
				(m.inventory?.plugins ?? [])
					.filter((p) => p.id === "historian@onlooker-community")
					.flatMap((p) => p.scopes.map((s) => s.version)),
			);
		expect(new Set(versions).size).toBe(2);
	});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm --filter @onlooker/api test fixtures`
Expected: FAIL on both new cases.

- [ ] **Step 3: Implement**

In `fixtures.ts`:

1. Give `plugin()` a version parameter, defaulting to today's value:
```ts
function plugin(
	id: string,
	enabled: (boolean | null)[] = [true],
	version = "1.0.0",
): Inventory["plugins"][number] {
```
Use `version` in the scope instead of `"1.0.0"`. On `seed-laptop`, change historian to `plugin("historian@onlooker-community", [true], "0.9.2")`, with a comment saying it's one version behind the desktop for the plugin page's versions note.

2. Add these profiles to `PROFILES`:
```ts
	// ONL-327's trends. librarian and curator fail in their own ways;
	// historian's steady rate is the flat line.
	librarianFailed: {
		types: { "librarian.classifier.errored": 1, "librarian.candidate.proposed": 1, "tool.file.read": 14 },
		plugins: ["librarian"],
	},
	curatorFailed: {
		types: { "curator.scan.started": 1, "curator.scan.errored": 1, "tool.file.read": 10 },
		plugins: ["curator"],
	},
	historianFailed: {
		types: { "historian.retrieval.started": 1, "historian.embedder.failed": 1, "tool.file.read": 12 },
		plugins: ["historian"],
	},
	// tribunal ran only a handful of times: too few to call.
	tribunalRan: {
		types: { "tribunal.gate.errored": 1, "tool.file.read": 6 },
		plugins: ["tribunal"],
	},
```

3. After `SESSION_ROWS`, add a generated block and append it to the rows `sessions()` maps:
```ts
/**
 * Twelve weeks of plugin history for the Plugins pages (ONL-327), all older
 * than the home page's week so its counts don't move. Every other day, on the
 * desktop, from day 7 to day 83:
 * - librarian fails more often in the last four weeks (worse),
 * - curator fails less often (better),
 * - historian fails one session in five throughout (flat),
 * - tribunal runs three times in all (too few to call).
 */
function trendRows(): SessionRow[] {
	const rows: SessionRow[] = [];
	for (let day = 7; day <= 83; day += 2) {
		const recent = day < 28;
		const n = (day - 7) / 2;
		// librarian: fails 2 runs in 3 recently, 1 in 6 before.
		rows.push([
			"seed-desktop", day, 1, 30,
			(recent ? n % 3 !== 0 : n % 6 === 0) ? "librarianFailed" : "librarian",
			[[P.onlookerHttps, "remote", 80]],
		]);
		// curator: fails 1 run in 6 recently, 2 in 3 before.
		rows.push([
			"seed-desktop", day, 3, 20,
			(recent ? n % 6 === 0 : n % 3 !== 0) ? "curatorFailed" : "foundNothing",
			[[P.onlookerHttps, "remote", 60]],
		]);
		// historian: one in five, whatever the week.
		rows.push([
			"seed-laptop", day, 5, 45,
			n % 5 === 0 ? "historianFailed" : "produced",
			[[P.onlookerSsh, "remote", 120]],
		]);
	}
	for (const day of [15, 44, 71]) {
		rows.push(["seed-desktop", day, 7, 10, "tribunalRan", [[P.unnamed, "remote", 20]]]);
	}
	return rows;
}
```
In `sessions()`, change `SESSION_ROWS.map(` to `[...SESSION_ROWS, ...trendRows()].map(`. Session ids now reach three digits. `padStart(2, "0")` still gives unique ids, and the existing uniqueness test covers that.

Check the existing tests still describe the data:
- "puts about 20 sessions in the last 7 days" holds, because no trend row is younger than 7 days. Day 7, hour 1 is 7 days and 1 hour ago, outside a 7-day calendar window.
- "reaches back past the week" still holds.
- "leaves exactly one session running" holds, because every trend row has a duration.

- [ ] **Step 4: Run the tests**

Run: `pnpm --filter @onlooker/api test fixtures seed`
Expected: PASS.

- [ ] **Step 5: Look at it running**

Start the local stack as `docs/development.md` describes and run the seed. Sign in as the seed dev user and open `/plugins`. Check that:
- the finding names librarian
- curator reads "Better"
- tribunal reads "Too few to call"
- historian's page says "1 machine on 1.0.0, 1 on 0.9.2."

Record what you saw in the commit body. If the stack won't start, say so and don't claim it.

- [ ] **Step 6: Commit**

Through `/git-workflow:commit`. Suggested subject: `chore(api): seed twelve weeks of plugin ups and downs :seedling:`

---

### Task 11: Whole-repo gate

- [ ] **Step 1: Run every gate**

Run: `pnpm test`, then `pnpm typecheck`, then `pnpm lint`
Expected: all pass. Fix lint findings by hand with Edit. Never run `lint:fix`.

- [ ] **Step 2: Confirm the spec still matches what was built**

Reread `docs/superpowers/specs/2026-12-06-plugin-health-pages-design.md` against the diff (`git diff origin/main --stat`, then the files). Where implementation settled something differently, update the spec with Edit and commit it (`docs(web): ...`). The memory "review decisions must flow back into the plan" applies.

- [ ] **Step 3: Hand off**

Report the changed files, test, typecheck and lint results, and the Task 10 screenshot observations. Don't push or open a PR without being asked; `/git-workflow:pr` is the route when asked.
