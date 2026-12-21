/**
 * What the local dev seed creates (ONL-300), as plain data.
 *
 * Everything dated is built from `now`, so a seed run today and one next week
 * both show "the last 7 days". Nothing here touches a database or the network;
 * sql.ts and seed.ts turn it into rows and requests.
 *
 * The cases are chosen for the states the web app has to render, not to look
 * like a real account: each one is here because some view has a branch for it.
 */

import {
	BUCKETS,
	bucketOf,
	CONTEXT_BUCKETS,
	type Compaction,
	contextBucketOf,
	type OverheadCounts,
	type QualityCounts,
	type SessionContext,
	type SessionOverhead,
	type SessionSubagents,
	type SubagentCounts,
} from "@onlooker/plugin-health";
import type { TLesson } from "@onlooker-community/lesson-contract";
import type { SessionGitInput } from "../../src/db/session-git";
import type {
	BucketedInput,
	SessionTimingInput,
} from "../../src/db/session-timing";
import type { SessionToolsInput } from "../../src/db/session-tools";

/** One passphrase for every seed account. Local only; printed by the runner. */
export const SEED_PASSPHRASE = "onlooker-dev-seed";

/** The reset deletes every account on this domain, so nothing else may use it. */
export const SEED_DOMAIN = "onlooker.test";

export const ORG = { id: "seed-org", name: "Onlooker Dev" } as const;

export type UserKey = "dev" | "ada" | "sam";

export const USERS: Record<
	UserKey,
	{ id: string; email: string; name: string }
> = {
	// The account you log in as.
	dev: { id: "seed-user-dev", email: `dev@${SEED_DOMAIN}`, name: "Dev" },
	// In the org: the author of org lessons other than yours.
	ada: { id: "seed-user-ada", email: `ada@${SEED_DOMAIN}`, name: "Ada" },
	// Not in the org: the author of public lessons from outside it, and the
	// recipient of the pending invite.
	sam: { id: "seed-user-sam", email: `sam@${SEED_DOMAIN}`, name: "Sam" },
};

export const MEMBERSHIPS: {
	id: string;
	user: UserKey;
	role: "owner" | "member";
}[] = [
	{ id: "seed-membership-dev", user: "dev", role: "owner" },
	{ id: "seed-membership-ada", user: "ada", role: "member" },
];

/** An ISO time `days` (and `hours`) before `now`. Negative days are ahead. */
export function daysAgo(now: Date, days: number, hours = 0): string {
	return new Date(
		now.getTime() - (days * 24 + hours) * 3_600_000,
	).toISOString();
}

export interface SeedInvite {
	id: string;
	email: string;
	/** Hashed into the invite's token by seed.ts, so the link is the same every run. */
	tokenSeed: string;
	expiresAt: string;
}

export function invites(now: Date): SeedInvite[] {
	return [
		// Log in as sam and open the printed link to accept it.
		{
			id: "seed-invite-pending",
			email: USERS.sam.email,
			tokenSeed: "seed-invite-pending",
			expiresAt: daysAgo(now, -1),
		},
		{
			id: "seed-invite-expired",
			email: `former@${SEED_DOMAIN}`,
			tokenSeed: "seed-invite-expired",
			expiresAt: daysAgo(now, 2),
		},
	];
}

/** The CLI's inventory document, as PUT /machine/inventory stores it. */
export interface InventoryScope {
	scope: string;
	version: string;
	git_commit_sha: string | null;
	installed_at: string | null;
	last_updated: string | null;
	/** null: the CLI could not tell. */
	enabled: boolean | null;
}

export interface Inventory {
	schema_version: 1;
	collected_at: string;
	project: string | null;
	plugins: { id: string; scopes: InventoryScope[] }[];
}

function plugin(
	id: string,
	enabled: (boolean | null)[] = [true],
	version = "1.0.0",
): Inventory["plugins"][number] {
	return {
		id,
		scopes: enabled.map((on, index) => ({
			scope: index === 0 ? "user" : "~/src/onlooker",
			version,
			git_commit_sha: null,
			installed_at: null,
			last_updated: null,
			enabled: on,
		})),
	};
}

function inventory(now: Date, plugins: Inventory["plugins"]): Inventory {
	return {
		schema_version: 1,
		collected_at: daysAgo(now, 0, 2),
		project: null,
		plugins,
	};
}

export type MachineState = "live" | "never-used" | "revoked" | "removed";

export interface SeedMachine {
	id: string;
	owner: UserKey;
	name: string;
	/** Set for a token that pushes to the org: org lessons need one. */
	orgId: string | null;
	state: MachineState;
	createdDaysAgo: number;
	/** null for a machine that never pushed anything. */
	lastUsedHoursAgo: number | null;
	/** When a revoked or removed machine was retired. */
	retiredDaysAgo: number | null;
	inventory: Inventory | null;
}

export function machines(now: Date): SeedMachine[] {
	return [
		{
			id: "seed-desktop",
			owner: "dev",
			name: "seed desktop",
			orgId: null,
			state: "live",
			createdDaysAgo: 60,
			lastUsedHoursAgo: 1,
			retiredDaysAgo: null,
			inventory: inventory(now, [
				// Heard this week.
				plugin("historian@onlooker-community"),
				plugin("lineage@onlooker-community"),
				plugin("bursar@onlooker-community"),
				plugin("curator@onlooker-community"),
				plugin("tribunal@onlooker-community"),
				plugin("governor@onlooker-community"),
				plugin("inspector@onlooker-community"),
				plugin("librarian@onlooker-community"),
				plugin("archivist@onlooker-community"),
				// Installed, no events: listed as silent.
				plugin("counsel@onlooker-community"),
				// Enabled unknowably: still counts as installed, and silent.
				plugin("customs@onlooker-community", [null]),
				// Disabled in every scope: not installed.
				plugin("warden@onlooker-community", [false, false]),
				// Emits nothing under its own name: never listed.
				plugin("ecosystem@onlooker-community"),
				// Another marketplace: never an Onlooker plugin.
				plugin("superpowers@superpowers-dev"),
			]),
		},
		{
			id: "seed-laptop",
			owner: "dev",
			name: "seed laptop",
			orgId: ORG.id,
			state: "live",
			createdDaysAgo: 30,
			lastUsedHoursAgo: 3,
			retiredDaysAgo: null,
			inventory: inventory(now, [
				// One version behind the desktop, for the plugin page's
				// versions note.
				plugin("historian@onlooker-community", [true], "0.9.2"),
				plugin("lineage@onlooker-community"),
				plugin("counsel@onlooker-community"),
				plugin("ecosystem@onlooker-community"),
			]),
		},
		{
			id: "seed-spare",
			owner: "dev",
			name: "seed spare",
			orgId: null,
			state: "never-used",
			createdDaysAgo: 5,
			lastUsedHoursAgo: null,
			retiredDaysAgo: null,
			inventory: null,
		},
		{
			id: "seed-old-laptop",
			owner: "dev",
			name: "seed old laptop",
			orgId: null,
			state: "revoked",
			createdDaysAgo: 90,
			lastUsedHoursAgo: 20 * 24,
			retiredDaysAgo: 19,
			inventory: null,
		},
		{
			id: "seed-old-desktop",
			owner: "dev",
			name: "seed old desktop",
			orgId: null,
			state: "removed",
			createdDaysAgo: 120,
			lastUsedHoursAgo: 45 * 24,
			retiredDaysAgo: 40,
			inventory: null,
		},
		{
			id: "seed-ada-machine",
			owner: "ada",
			name: "ada's laptop",
			orgId: ORG.id,
			state: "live",
			createdDaysAgo: 30,
			lastUsedHoursAgo: 5,
			retiredDaysAgo: null,
			inventory: null,
		},
		{
			id: "seed-sam-machine",
			owner: "sam",
			name: "sam's desktop",
			orgId: null,
			state: "live",
			createdDaysAgo: 30,
			lastUsedHoursAgo: 8,
			retiredDaysAgo: null,
			inventory: null,
		},
	];
}

/** Project keys, 12 hex as the CLI derives them. Carried over from #254's seed. */
export const PROJECTS = {
	onlookerHttps: "a1b2c3d4e5f6",
	onlookerSsh: "b2c3d4e5f6a1",
	unnamed: "c3d4e5f6a1b2",
	scratch: "d4e5f6a1b2c3",
	retired: "e5f6a1b2c3d4",
	pastRetention: "f6a1b2c3d4e5",
} as const;

export interface SeedLabel {
	projectKey: string;
	/** "" for a remote key; the machine id for a root key. */
	machineId: string;
	label: string;
}

/** dev's own names for projects (`source = 'user'`). */
export const LABELS: SeedLabel[] = [
	// An https and an ssh clone of one repository: two keys, one name.
	{ projectKey: PROJECTS.onlookerHttps, machineId: "", label: "onlooker" },
	{ projectKey: PROJECTS.onlookerSsh, machineId: "", label: "onlooker" },
	// One root key on two machines: two projects, each with its own name.
	{
		projectKey: PROJECTS.scratch,
		machineId: "seed-desktop",
		label: "scratch on the desktop",
	},
	{
		projectKey: PROJECTS.scratch,
		machineId: "seed-laptop",
		label: "scratch on the laptop",
	},
	{
		projectKey: PROJECTS.retired,
		machineId: "seed-old-desktop",
		label: "retired experiment",
	},
	// Named, with no sessions at all: listed with no activity.
	{
		projectKey: PROJECTS.pastRetention,
		machineId: "",
		label: "archived project",
	},
];

/** One element of POST /machine/sessions' `sessions` array. */
export interface SessionBody {
	session_id: string;
	started_at: string;
	ended_at: string | null;
	event_count: number;
	counts_by_prefix: Record<string, number>;
	/** Absent for a CLI older than 2.12.0. */
	counts_by_type?: Record<string, number>;
	counts_by_project: Record<
		string,
		{ basis: "remote" | "root"; event_count: number }
	>;
	plugins: string[];
	prompts: number;
	compactions: number;
	/** True when another session or a script started this one (ONL-221). */
	subordinate?: boolean;
	/** Plugin -> the versions that ran (ONL-331). Absent for an older CLI. */
	plugin_versions?: Record<string, string[]>;
	/** From the first prompt (ONL-340). Absent when titles are off. */
	title?: string | null;
	/** Token counts by model (ONL-343). Absent when usage is off. */
	usage?: Record<
		string,
		{
			input: number;
			cache_write_5m: number;
			cache_write_1h: number;
			cache_read: number;
			output: number;
		}
	>;
	/** Tool calls and marks (ONL-355). Absent when tool usage is off. */
	tools?: SessionToolsInput;
	/** Plugin run times (ONL-368). Absent when timing is off. */
	timing?: SessionTimingInput;
	/** How tribunal and assayer judged work (ONL-374). Absent when off. */
	quality?: QualityCounts;
	/** Plugins' own model calls (ONL-376). Absent when overhead is off. */
	overhead?: SessionOverhead;
	/** How full the context got (ONL-380). Absent when context is off. */
	context?: SessionContext;
	/** Which kinds of subagent ran (ONL-382). Absent when subagents is off. */
	subagents?: SessionSubagents | null;
	/** Branch and commit counts (ONL-360). Absent when git context is off. */
	git?: SessionGitInput;
}

/** The laptop session that carries tool usage, by index in `sessions`. */
export const TOOLS_SESSION_INDEX = 3;

/**
 * Tool usage for one laptop session, so Session detail's tool sections render
 * locally. Every state the page draws is here: a Bash · pnpm loop of three
 * that passed, a WebFetch run of two that was never tried again, single
 * failures with and without a pass after, and an MCP tool's name to split.
 * Marks fall inside the session's 120 minutes; failures in `by_tool` equal
 * the failed marks, so the list is whole.
 */
function toolsOf(started: string): SessionToolsInput {
	const at = (minute: number) =>
		new Date(new Date(started).getTime() + minute * 60_000).toISOString();
	const mark = (
		minute: number,
		tool: string,
		fingerprint: string,
		failed: boolean,
		program?: string,
	) => ({
		at: at(minute),
		tool,
		fingerprint,
		failed,
		...(program ? { program } : {}),
	});
	return {
		by_tool: {
			Bash: { calls: 38, failed: 4 },
			Read: { calls: 27, failed: 1 },
			Edit: { calls: 14, failed: 1 },
			Grep: { calls: 9, failed: 0 },
			Glob: { calls: 6, failed: 0 },
			mcp__curator__save_note: { calls: 5, failed: 1 },
			Write: { calls: 4, failed: 0 },
			WebFetch: { calls: 3, failed: 2 },
		},
		marks: [
			mark(6, "Bash", "1a2b3c4d5e6f7081", true, "git"),
			mark(12, "Bash", "9f8e7d6c5b4a3921", true, "pnpm"),
			mark(14, "Bash", "9f8e7d6c5b4a3921", true, "pnpm"),
			mark(16, "Bash", "9f8e7d6c5b4a3921", true, "pnpm"),
			mark(21, "Bash", "9f8e7d6c5b4a3921", false, "pnpm"),
			mark(30, "Read", "0c1d2e3f40516273", true),
			mark(44, "WebFetch", "a0b1c2d3e4f50617", true),
			mark(46, "WebFetch", "a0b1c2d3e4f50617", true),
			mark(58, "Edit", "5566778899aabbcc", true),
			mark(59, "Edit", "5566778899aabbcc", false),
			mark(75, "mcp__curator__save_note", "deadbeef01234567", true),
		],
	};
}

/** The loop trend's session whose marks hit the CLI's cap, by days ago. */
export const CUT_LOOP_DAY = 13;

/**
 * Tool usage for the laptop's every-other-day sessions (ONL-377), so the By
 * tool view's loop trend has twelve weeks to draw. Loops are more common in
 * the last four weeks than before, so the trend reads worse: every other
 * session recently, one in five before. Every fourth loop passes in the end.
 * The session CUT_LOOP_DAY days ago carries the CLI's full 100 marks and
 * ends in an open loop, which counts as looped but never as unrecovered.
 */
function loopToolsOf(started: string, days: number): SessionToolsInput {
	const n = (days - 7) / 2;
	const at = (second: number) =>
		new Date(new Date(started).getTime() + second * 1000).toISOString();
	const print = (i: number) => (days * 1000 + i).toString(16).padStart(16, "0");
	const program = n % 2 === 0 ? "pnpm" : "git";
	const fail = (second: number, i: number) => ({
		at: at(second),
		tool: "Bash",
		program,
		fingerprint: print(i),
		failed: true,
	});
	const pass = (second: number, i: number) => ({
		...fail(second, i),
		failed: false,
	});

	let marks: SessionToolsInput["marks"];
	if (days === CUT_LOOP_DAY) {
		// 48 failures that passed, one that didn't, then a loop of three the
		// list ends inside: 100 marks, ten seconds apart.
		marks = [];
		for (let i = 0; i < 48; i++) {
			marks.push(fail(marks.length * 10, i), pass(marks.length * 10 + 10, i));
		}
		marks.push(fail(marks.length * 10, 48));
		for (let k = 0; k < 3; k++) marks.push(fail(marks.length * 10, 49));
	} else {
		const looped = days < 28 ? n % 2 === 0 : n % 5 === 0;
		marks = looped
			? [fail(60, 0), fail(120, 0), fail(180, 0)]
			: [fail(60, 0), pass(120, 0)];
		if (looped && n % 4 === 0) marks.push(pass(240, 0));
	}
	const failed = marks.filter((m) => m.failed).length;
	return {
		by_tool: {
			Bash: { calls: failed + 40, failed },
			Read: { calls: 25, failed: 0 },
			Edit: { calls: 12, failed: 0 },
		},
		marks,
	};
}

/**
 * Git context for every laptop session (ONL-377), so Spend's cost per commit
 * and the steering figures have a basis. A spawned session's commits are
 * null, as the CLI sends them, and so is one in six otherwise. The
 * TOOLS_SESSION_INDEX session touched two repositories and committed in its
 * second, so a filter on its first leaves it out as another repository's.
 */
function gitOf(
	index: number,
	projects: [string, "remote" | "root", number][],
	spawned: boolean,
): SessionGitInput {
	const [first, second] = projects;
	return {
		project:
			index === TOOLS_SESSION_INDEX && second ? second[0] : (first?.[0] ?? ""),
		branch: `seed/branch-${index % 4}`,
		commits_during: spawned || index % 6 === 5 ? null : index % 3,
		ahead_of_default: index % 3,
		head: (index + 1).toString(16).padStart(12, "0"),
	};
}

/**
 * Usage for the laptop, the machine with `usage on`; the desktop has it off,
 * so Spend shows a period only partly counted. Shaped like a real session's:
 * cache reads dominate, mostly Opus with a little Haiku, scaled per session
 * so days and repositories differ. One session also used a model with no
 * list price, so the page has an unpriced one to name.
 */
function usageOf(index: number): NonNullable<SessionBody["usage"]> {
	const scale = 1 + ((index * 7) % 11);
	const usage: NonNullable<SessionBody["usage"]> = {
		"claude-opus-5-5": {
			input: 400 * scale,
			cache_write_5m: 20_000 * scale,
			cache_write_1h: 60_000 * scale,
			cache_read: 1_500_000 * scale,
			output: 15_000 * scale,
		},
		"claude-haiku-4-5-20251001": {
			input: 30 * scale,
			cache_write_5m: 0,
			cache_write_1h: 4_000 * scale,
			cache_read: 16_000 * scale,
			output: 100 * scale,
		},
	};
	if (index === 3) {
		usage["claude-mystery-1"] = {
			input: 1_000,
			cache_write_5m: 0,
			cache_write_1h: 0,
			cache_read: 0,
			output: 500,
		};
	}
	return usage;
}

/** One overhead row: calls by outcome, then tokens per measured call. */
function calls(
	ok: number,
	tokens: { cache_write_1h: number; cache_read: number; output: number },
	more: Partial<OverheadCounts> = {},
): OverheadCounts {
	const measured = ok + (more.failed ?? 0);
	return {
		ok,
		failed: 0,
		timed_out: 0,
		skipped: 0,
		unmeasured: 0,
		input: 3 * measured,
		cache_write_5m: 0,
		cache_write_1h: tokens.cache_write_1h * measured,
		cache_read: tokens.cache_read * measured,
		output: tokens.output * measured,
		...more,
	};
}

/** A Haiku 4.5 call's shape, as measured in ONL-375: ~20k of fixed context. */
const HAIKU_CALL = { cache_write_1h: 3_700, cache_read: 15_800, output: 300 };

/**
 * Overhead for the laptop, which has `overhead on` beside `usage on`, so
 * Spend's panel and its share both draw. compass checks every session, with
 * one call timing out on some; cartographer scans now and then; tribunal's
 * Opus judge runs on a few; and one librarian jury reports a mixed model, so
 * the panel has an unpriced one to name.
 */
/**
 * Context for the laptop, which has `context on`. Every request grows the
 * context by a step until a compaction drops it back, as a real session's
 * does. Every fourth session compacts, on a 1M model, so the peaks reach the
 * buckets past 200k; one compaction is manual, and one has no size before,
 * so the page's trigger split and "no ratio" note both draw.
 */
function contextOf(index: number, compactions: number): SessionContext {
	const compacts = compactions > 0;
	const requests = 30 + (index % 5) * 12;
	const step = compacts
		? 18_000 + (index % 3) * 4_000
		: 1_500 + (index % 7) * 300;
	const buckets = Array.from({ length: CONTEXT_BUCKETS }, () => 0);
	const list: Compaction[] = [];
	let context = 22_000;
	let peak = 0;
	let before: number | null = null;
	for (let r = 0; r < requests; r += 1) {
		buckets[contextBucketOf(context)] += 1;
		peak = Math.max(peak, context);
		context += step;
		if (compacts && context > 520_000 + (index % 3) * 60_000) {
			// About one prompt every three requests.
			before ??= Math.floor(r / 3);
			list.push({
				trigger: index === 8 && list.length === 0 ? "manual" : "auto",
				pre_tokens: index === 12 && list.length === 0 ? null : context,
				post_tokens: 3_200 + (index % 4) * 600,
				duration_ms: 41_000 + (index % 5) * 6_500,
			});
			context = 30_000;
		}
	}
	return {
		requests,
		dropped: 0,
		peak_tokens: peak,
		buckets,
		prompts_before_first_compaction: before,
		compactions: list,
		compactions_total: list.length,
	};
}

/** Finished runs of `ms` each, as timing's buckets count them. */
function agentRuns(
	runs: number,
	ms: number[],
	usage: SubagentCounts["usage"],
	unfinished = 0,
): SubagentCounts {
	const buckets = Array.from({ length: BUCKETS }, () => 0);
	for (const m of ms) buckets[bucketOf(m)] += 1;
	return {
		runs,
		finished: runs - unfinished,
		unfinished,
		duration:
			ms.length === 0
				? null
				: {
						runs: ms.length,
						sum_ms: ms.reduce((a, b) => a + b, 0),
						min_ms: Math.min(...ms),
						max_ms: Math.max(...ms),
						buckets,
					},
		usage,
	};
}

/**
 * Subagents for the laptop, which has `subagents on` beside `usage on`, so
 * Spend's panel and its share both draw. Each one's tokens are a slice of
 * the session's own usageOf, as a real subagent's are of its session's.
 * Most sessions run a general-purpose agent or two; every third also runs
 * Explore; tribunal's jury runs on some; a few sessions' private agent comes
 * through as (other), unfinished and untimed; and every seventh runs none,
 * which sends null.
 */
function subagentsOf(index: number): SessionSubagents | null {
	if (index % 7 === 6) return null;
	const scale = 1 + ((index * 7) % 11);
	const opus = (share: number) => ({
		"claude-opus-5-5": {
			input: Math.round(80 * scale * share),
			cache_write_5m: Math.round(4_000 * scale * share),
			cache_write_1h: Math.round(12_000 * scale * share),
			cache_read: Math.round(300_000 * scale * share),
			output: Math.round(3_000 * scale * share),
		},
	});
	const out: SessionSubagents = {
		"general-purpose": agentRuns(
			1 + (index % 3),
			Array.from({ length: 1 + (index % 3) }, (_, i) => 35_000 + i * 22_000),
			opus(0.5),
		),
	};
	if (index % 3 === 0) {
		out.Explore = agentRuns(2, [18_000, 41_000], opus(0.2));
	}
	if (index % 5 === 1) {
		out["tribunal:tribunal-judge-standard"] = agentRuns(
			3,
			[62_000, 75_000, 90_000],
			opus(0.15),
		);
	}
	if (index % 8 === 4) out["(other)"] = agentRuns(1, [], null, 1);
	return out;
}

function overheadOf(index: number): SessionOverhead {
	const haiku = "claude-haiku-4-5-20251001";
	const overhead: SessionOverhead = {
		compass: {
			intent_eval: {
				[haiku]: calls(
					5 * (1 + (index % 3)),
					HAIKU_CALL,
					index % 4 === 1 ? { timed_out: 1, unmeasured: 1 } : {},
				),
			},
		},
	};
	if (index % 3 === 0) {
		overhead.cartographer = {
			contradiction_scan: { [haiku]: calls(1, HAIKU_CALL, { failed: 1 }) },
			scope_collision_scan: { [haiku]: calls(1, HAIKU_CALL) },
		};
	}
	if (index % 5 === 0) {
		overhead.tribunal = {
			stop_judge: {
				"claude-opus-4-7": calls(2, {
					cache_write_1h: 9_000,
					cache_read: 18_000,
					output: 900,
				}),
			},
		};
	}
	if (index === 3) {
		overhead.librarian = {
			lesson_judge: { mixed: calls(2, HAIKU_CALL) },
		};
	}
	return overhead;
}

/**
 * Titles for the laptop, the machine with `session-titles on`; the desktop
 * has them off. Cycled by session, and shaped like what `deriveTitle` makes:
 * one sentence, under 80 characters, and several with "pool" in them so a
 * search has more than one match.
 */
const TITLES = [
	"Move the connection pool to the async driver",
	"Fix the flaky pool test",
	"Add retries to the nightly sync",
	"Why does the session list skip a day at midnight?",
	"Write the migration for session titles",
	"Pool exhaustion in the staging database",
	"Tidy the docs sidebar order",
	"Refactor the lesson pool so every filter reads from one hook and the notice…",
];

export interface SeedSession {
	machine: string;
	body: SessionBody;
}

/**
 * Plugin mixes, one per kind of row the web draws. `tool.*` and `session.*`
 * are the harness (observed), so they count toward a session's events and
 * never toward a plugin.
 */
const PROFILES: Record<
	string,
	{
		types?: Record<string, number>;
		prefixes?: Record<string, number>;
		plugins: string[];
	}
> = {
	produced: {
		types: {
			"historian.retrieval.started": 3,
			"historian.retrieval.complete": 3,
			"historian.retrieval.surfaced": 2,
			"lineage.change.recorded": 14,
			"bursar.session.recorded": 1,
			"tool.file.read": 30,
			"session.start": 1,
		},
		plugins: ["historian", "lineage", "bursar"],
	},
	failedBesideOutput: {
		types: {
			"historian.retrieval.surfaced": 1,
			"historian.embedder.failed": 2,
			"lineage.change.recorded": 6,
			"tool.file.read": 18,
		},
		plugins: ["historian", "lineage"],
	},
	failedOnly: {
		types: { "governor.ledger.write_failed": 1, "tool.file.read": 9 },
		plugins: ["governor"],
	},
	foundNothing: {
		types: {
			"curator.scan.started": 1,
			"curator.scan.complete": 1,
			"tool.file.read": 12,
		},
		plugins: ["curator"],
	},
	skipped: {
		types: { "tribunal.gate.skipped": 3, "tool.file.read": 7 },
		plugins: ["tribunal"],
	},
	unclassified: {
		types: { "futureplugin.signal.raised": 2, "tool.file.read": 5 },
		plugins: ["futureplugin"],
	},
	// archivist's output goes out under another plugin's prefix, so the
	// envelope's `plugins` is the only place it is heard.
	archivist: {
		types: { "onlooker.artifact.ready": 2, "tool.file.read": 11 },
		plugins: ["archivist"],
	},
	librarian: {
		types: {
			"librarian.scan.complete": 6,
			"librarian.candidate.proposed": 2,
			"librarian.lesson.promoted": 1,
			"tool.file.read": 20,
		},
		plugins: ["librarian"],
	},
	// ONL-327's trends. librarian and curator fail in their own ways;
	// historian's steady rate is the flat line.
	librarianFailed: {
		types: {
			"librarian.scan.complete": 6,
			"librarian.classifier.errored": 1,
			"librarian.candidate.proposed": 1,
			"tool.file.read": 14,
		},
		plugins: ["librarian"],
	},
	curatorFailed: {
		types: {
			"curator.scan.started": 1,
			"curator.scan.errored": 1,
			"tool.file.read": 10,
		},
		plugins: ["curator"],
	},
	historianFailed: {
		types: {
			"historian.retrieval.started": 1,
			"historian.embedder.failed": 1,
			"tool.file.read": 12,
		},
		plugins: ["historian"],
	},
	// tribunal ran only a handful of times: too few to call.
	tribunalRan: {
		types: { "tribunal.gate.errored": 1, "tool.file.read": 6 },
		plugins: ["tribunal"],
	},
	// ONL-374's quality sections: tribunal judging two runs a session, once
	// sending one back, and assayer auditing two final messages. qualityOf
	// below gives each the counts these events would fold to.
	tribunalJudged: {
		types: {
			"tribunal.session.start": 2,
			"tribunal.session.complete": 2,
			"tool.file.read": 8,
		},
		plugins: ["tribunal"],
	},
	tribunalSentBack: {
		types: {
			"tribunal.session.start": 2,
			"tribunal.session.complete": 2,
			"tribunal.gate.blocked": 1,
			"tool.file.read": 8,
		},
		plugins: ["tribunal"],
	},
	assayerAudited: {
		types: { "assayer.audit.complete": 2, "tool.file.read": 5 },
		plugins: ["assayer"],
	},
	// ONL-371's Gates page: compass passing, holding (and once overridden), and
	// unable to decide. compass rather than customs, which the inventory keeps
	// silent for the Plugins page's silent line.
	compassPassed: {
		types: {
			"compass.check.passed": 12,
			"compass.check.skipped": 4,
			"tool.file.read": 20,
		},
		plugins: ["compass"],
	},
	compassHeld: {
		types: {
			"compass.check.passed": 9,
			"compass.check.failed": 2,
			"compass.check.overridden": 1,
			"tool.file.read": 18,
		},
		plugins: ["compass"],
	},
	compassErrored: {
		types: {
			"compass.check.passed": 5,
			"compass.check.errored": 3,
			"tool.file.read": 10,
		},
		plugins: ["compass"],
	},
	// ONL-368: never fails, only gets slower.
	cartographer: {
		types: { "cartographer.audit.complete": 2, "tool.file.read": 8 },
		plugins: ["cartographer"],
	},
	// A CLI older than 2.12.0: prefixes only, no per-type counts.
	oldCli: {
		prefixes: { inspector: 4, tool: 16 },
		plugins: ["inspector"],
	},
};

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

const P = PROJECTS;
const SESSION_ROWS: SessionRow[] = [
	[
		"seed-laptop",
		0,
		1,
		null,
		"failedBesideOutput",
		[[P.onlookerHttps, "remote", 318]],
	],
	["seed-desktop", 0, 4, 95, "produced", [[P.onlookerHttps, "remote", 1240]]],
	["seed-desktop", 0, 7, 40, "archivist", [[P.scratch, "root", 64]]],
	[
		"seed-laptop",
		1,
		2,
		120,
		"produced",
		[
			[P.onlookerSsh, "remote", 96],
			[P.unnamed, "remote", 41],
		],
	],
	[
		"seed-desktop",
		1,
		5,
		30,
		"foundNothing",
		[[P.onlookerHttps, "remote", 210]],
	],
	["seed-desktop", 1, 9, 15, "skipped", [[P.unnamed, "remote", 27]], true],
	["seed-desktop", 2, 1, 10, "produced", [[P.onlookerHttps, "remote", 60]]],
	["seed-desktop", 2, 3, 200, "produced", [[P.onlookerHttps, "remote", 800]]],
	["seed-laptop", 2, 6, 45, "failedOnly", [[P.scratch, "root", 12]]],
	["seed-laptop", 2, 9, 60, "librarian", [[P.onlookerSsh, "remote", 140]]],
	// Nothing 3 days ago: a quiet day draws an empty bar.
	["seed-desktop", 4, 2, 75, "produced", [[P.onlookerHttps, "remote", 400]]],
	["seed-desktop", 4, 5, 20, "unclassified", [[P.unnamed, "remote", 18]]],
	[
		"seed-laptop",
		4,
		8,
		90,
		"failedBesideOutput",
		[[P.onlookerHttps, "remote", 260]],
	],
	["seed-laptop", 5, 2, 110, "produced", [[P.onlookerSsh, "remote", 300]]],
	["seed-desktop", 5, 5, 35, "oldCli", [[P.scratch, "root", 30]]],
	["seed-desktop", 5, 9, 25, "foundNothing", [[P.onlookerHttps, "remote", 90]]],
	["seed-laptop", 6, 1, 30, "produced", [[P.onlookerSsh, "remote", 70]]],
	["seed-desktop", 6, 3, 150, "produced", [[P.onlookerHttps, "remote", 520]]],
	["seed-laptop", 6, 6, 50, "skipped", [[P.unnamed, "remote", 33]]],
	["seed-desktop", 6, 9, 65, "librarian", [[P.onlookerHttps, "remote", 150]]],
	// Older than the week.
	["seed-laptop", 9, 2, 80, "produced", [[P.scratch, "root", 12]]],
	[
		"seed-old-laptop",
		20,
		3,
		60,
		"produced",
		[[P.onlookerHttps, "remote", 200]],
	],
	["seed-old-desktop", 45, 5, 120, "produced", [[P.retired, "root", 503]]],
];

/**
 * Twelve weeks of plugin history for the Plugins pages (ONL-327), all older
 * than the home page's week so its counts don't move. Every other day, from
 * day 7 to day 83:
 * - librarian fails more often in the last four weeks (worse),
 *   on 1.0.0, the version seed-desktop lists, against 0.9.0 before (ONL-331),
 * - curator fails less often (better),
 * - historian fails one session in seven throughout (flat),
 * - tribunal adds three runs here, on top of the week's two skipped ones, so
 *   no four-week period holds five (too few to call).
 */
function trendRows(): SessionRow[] {
	const rows: SessionRow[] = [];
	for (let day = 7; day <= 83; day += 2) {
		const recent = day < 28;
		const n = (day - 7) / 2;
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
		// curator: fails 1 run in 6 recently, 2 in 3 before.
		rows.push([
			"seed-desktop",
			day,
			3,
			20,
			(recent ? n % 6 === 0 : n % 3 !== 0) ? "curatorFailed" : "foundNothing",
			[[P.onlookerHttps, "remote", 60]],
		]);
		// historian: one in seven, whatever the week. The existing week's
		// failedBesideOutput rows land in the current period, so the density
		// and phase were chosen by scanning every weekday in UTC, New York and
		// Tokyo: the change stays under 5 points in all of them. A one-in-five
		// rate read "worse" on a Sunday.
		rows.push([
			"seed-laptop",
			day,
			5,
			45,
			(n + 1) % 7 === 0 ? "historianFailed" : "produced",
			[[P.onlookerSsh, "remote", 120]],
		]);
	}
	for (const day of [15, 44, 71]) {
		rows.push([
			"seed-desktop",
			day,
			7,
			10,
			"tribunalRan",
			[[P.unnamed, "remote", 20]],
		]);
	}
	// compass, for the Gates page (ONL-371): passes every fourth day, a hold
	// one time in three, and errors in the last four weeks only, so the lead
	// has a "couldn't decide" to put first.
	for (let day = 9; day <= 81; day += 4) {
		const n = (day - 9) / 4;
		rows.push([
			"seed-laptop",
			day,
			10,
			15,
			day < 28 && n % 2 === 1
				? "compassErrored"
				: n % 3 === 0
					? "compassHeld"
					: "compassPassed",
			[[P.onlookerSsh, "remote", 30]],
		]);
	}
	// tribunal and assayer, for ONL-374's quality sections. tribunal has to
	// stay thin in the period before the recent one (roughly days 28-62), so
	// the Plugins page keeps its "too few to say" case: three judged sessions
	// recently, none in that period, and one every third day before it. Two
	// of the three recent ones send a run back, so the outcome chart and score
	// dots move in the last four weeks.
	for (const day of [9, 16, 23]) {
		rows.push([
			"seed-laptop",
			day,
			11,
			25,
			day === 16 ? "tribunalJudged" : "tribunalSentBack",
			[[P.onlookerSsh, "remote", 40]],
		]);
	}
	for (let day = 64; day <= 82; day += 3) {
		rows.push([
			"seed-laptop",
			day,
			11,
			25,
			"tribunalJudged",
			[[P.onlookerSsh, "remote", 40]],
		]);
	}
	// assayer: two audits a session, every third day.
	for (let day = 8; day <= 83; day += 3) {
		rows.push([
			"seed-laptop",
			day,
			13,
			20,
			"assayerAudited",
			[[P.onlookerSsh, "remote", 30]],
		]);
	}
	// cartographer: two audits a session, every other day, for timing alone.
	for (let day = 7; day <= 83; day += 2) {
		rows.push([
			"seed-laptop",
			day,
			8,
			25,
			"cartographer",
			[[P.onlookerSsh, "remote", 40]],
		]);
	}
	return rows;
}

/** Runs of one kind as the CLI folds them: counts per bucket, never a list. */
function bucketed(durations: number[]): BucketedInput {
	const buckets = new Array<number>(BUCKETS).fill(0);
	for (const ms of durations) buckets[bucketOf(ms)] += 1;
	return {
		runs: durations.length,
		sum_ms: durations.reduce((a, b) => a + b, 0),
		min_ms: Math.min(...durations),
		max_ms: Math.max(...durations),
		buckets,
	};
}

/**
 * Plugin run times (ONL-368), on every machine so the per-machine table has
 * rows to compare. One plugin per verdict the Plugins page draws:
 * - librarian scans take longer in the last four weeks as well as failing
 *   more (both), and most of its completions are skips,
 * - cartographer audits take longer, with no failures (slower),
 * - historian's retrievals hold steady (fine),
 * - curator mostly reports 0, which is dropped, so too few runs are left to
 *   judge (thin).
 * Runs match the profile's completion counts; durations vary by session so
 * the bands spread.
 */
function timingOf(
	profile: keyof typeof PROFILES,
	index: number,
	days: number,
): SessionTimingInput | undefined {
	const recent = days < 28;
	const jitter = (index * 37) % 100;
	switch (profile) {
		case "produced":
			return {
				"historian.retrieval.complete": {
					ok: bucketed([600 + jitter * 5, 850 + jitter * 3, 1100 + jitter * 4]),
				},
			};
		case "librarian":
		case "librarianFailed": {
			const base = recent ? 28_000 : 11_000;
			return {
				"librarian.scan.complete": {
					ok: bucketed([
						base + jitter * 60,
						Math.round(base * 0.8) + jitter * 40,
						Math.round(base * 1.1) + jitter * 20,
						Math.round(base * 0.9) + jitter * 50,
					]),
					skipped: 2,
				},
			};
		}
		case "foundNothing":
			return {
				"curator.scan.complete":
					index % 4 === 0 ? { ok: bucketed([250 + jitter]) } : { dropped: 1 },
			};
		case "cartographer": {
			const base = recent ? 240_000 : 60_000;
			return {
				"cartographer.audit.complete": {
					ok: bucketed([base + jitter * 300, base + 20_000 + jitter * 200]),
				},
			};
		}
		default:
			return undefined;
	}
}

/**
 * The quality counts (ONL-374) each judging profile's events fold to. Every
 * fifth tribunal session ran one rubric at the default 0.75 and one at 0.8,
 * so a week's threshold band shows; assayer contradicts a claim in one
 * session in four.
 */
function qualityOf(
	profile: keyof typeof PROFILES,
	index: number,
): QualityCounts | undefined {
	const banded = index % 5 === 0;
	switch (profile) {
		case "tribunalJudged":
			return {
				"tribunal.run.accepted": 2,
				...(index % 2 === 0
					? { "tribunal.score.b8": 2 }
					: { "tribunal.score.b8": 1, "tribunal.score.b9": 1 }),
				"tribunal.iterations.sum": 2,
				"tribunal.iterations.max": 1,
				"tribunal.threshold.min": 750,
				"tribunal.threshold.max": banded ? 800 : 750,
			};
		case "tribunalSentBack":
			return {
				"tribunal.run.accepted": 1,
				"tribunal.run.rejected": 1,
				"tribunal.score.b5": 1,
				"tribunal.score.b8": 1,
				"tribunal.iterations.sum": 2,
				"tribunal.iterations.max": 1,
				"tribunal.threshold.min": 750,
				"tribunal.threshold.max": banded ? 800 : 750,
				"tribunal.blocked.low_score": 1,
			};
		case "assayerAudited": {
			const contradicted = index % 4 === 0 ? 1 : 0;
			return {
				...(contradicted
					? {
							"assayer.audit.contradictions_found": 1,
							"assayer.audit.clean": 1,
							"assayer.claims.contradicted": 1,
						}
					: { "assayer.audit.clean": 2 }),
				"assayer.claims.total": 9,
				"assayer.claims.corroborated": 6 - contradicted,
				"assayer.claims.unverified": 2,
			};
		}
		default:
			return undefined;
	}
}

function prefixesOf(types: Record<string, number>): Record<string, number> {
	const prefixes: Record<string, number> = {};
	for (const [type, count] of Object.entries(types)) {
		const prefix = type.slice(0, type.indexOf("."));
		prefixes[prefix] = (prefixes[prefix] ?? 0) + count;
	}
	return prefixes;
}

export function sessions(now: Date): SeedSession[] {
	return [...SESSION_ROWS, ...trendRows()].map(
		(
			[machine, days, hours, minutes, profileName, projects, spawned, versions],
			index,
		) => {
			const profile = PROFILES[profileName];
			const counts_by_prefix = profile.types
				? prefixesOf(profile.types)
				: (profile.prefixes ?? {});
			const started = daysAgo(now, days, hours);
			const body: SessionBody = {
				session_id: `seed-session-${String(index + 1).padStart(2, "0")}`,
				started_at: started,
				ended_at:
					minutes === null
						? null
						: new Date(
								new Date(started).getTime() + minutes * 60_000,
							).toISOString(),
				event_count: Object.values(counts_by_prefix).reduce((a, b) => a + b, 0),
				counts_by_prefix,
				counts_by_project: Object.fromEntries(
					projects.map(([key, basis, event_count]) => [
						key,
						{ basis, event_count },
					]),
				),
				plugins: profile.plugins,
				prompts: 2 + (index % 5),
				compactions: index % 4 === 0 ? 1 : 0,
			};
			if (profile.types) body.counts_by_type = profile.types;
			if (spawned) body.subordinate = true;
			if (versions) body.plugin_versions = versions;
			if (machine === "seed-laptop") body.title = TITLES[index % TITLES.length];
			if (machine === "seed-laptop") body.usage = usageOf(index);
			if (machine === "seed-laptop") body.overhead = overheadOf(index);
			if (machine === "seed-laptop") {
				body.context = contextOf(index, body.compactions);
				body.subagents = subagentsOf(index);
			}
			if (index === TOOLS_SESSION_INDEX) body.tools = toolsOf(started);
			if (machine === "seed-laptop" && profileName === "cartographer") {
				body.tools = loopToolsOf(started, days);
			}
			if (machine === "seed-laptop") {
				body.git = gitOf(index, projects, spawned === true);
			}
			const timing = timingOf(profileName, index, days);
			if (timing) body.timing = timing;
			const quality = qualityOf(profileName, index);
			if (quality) body.quality = quality;
			return { machine, body };
		},
	);
}

export type SeedLessonBody = TLesson;

export type LessonEvent =
	| { at: string; kind: "push"; machine: string; lesson: SeedLessonBody }
	| {
			at: string;
			kind: "status";
			machine: string;
			lessonId: string;
			status: "refuted" | "superseded" | "retracted";
			supersededBy: string | null;
	  };

/** Fixed per author, 32 hex as the contract requires. */
const AUTHOR_KEYS: Record<UserKey, string> = {
	dev: "d".repeat(32),
	ada: "a".repeat(32),
	sam: "5".repeat(32),
};

/** A ULID-shaped id: "01JSEED", a digit per author, then a counter. */
function ulid(digit: number, n: number): string {
	return `01JSEED${digit}${String(n).padStart(18, "0")}`;
}

const AUTHOR_DIGIT: Record<UserKey, number> = { dev: 1, ada: 2, sam: 3 };

interface LessonSpec {
	author: UserKey;
	n: number;
	machine: string;
	claim: string;
	rationale: string;
	stack: string[];
	// Every fixture names a tool, so it never takes the no_stack scope, which
	// is legal only beside an empty stack.
	scope: Exclude<TLesson["applies_to"]["scope"], { kind: "no_stack" }>;
	visibility: TLesson["visibility"];
	projectKey: string;
	/** Days, then hours, before now. */
	promoted: [number, number];
	jury: [number, number];
}

function lessonFrom(now: Date, spec: LessonSpec): SeedLessonBody {
	const promotedAt = daysAgo(now, spec.promoted[0], spec.promoted[1]);
	return {
		id: ulid(AUTHOR_DIGIT[spec.author], spec.n),
		schema_version: 2,
		claim: spec.claim,
		rationale: spec.rationale,
		evidence: {
			artifact_ids: [ulid(9, AUTHOR_DIGIT[spec.author] * 100 + spec.n)],
			session_ids: [`seed-session-${String(spec.n).padStart(2, "0")}`],
			project_key: spec.projectKey,
			observed_at: daysAgo(now, spec.promoted[0], spec.promoted[1] + 2),
			resolution: "Confirmed on the next run.",
		},
		applies_to: {
			stack: spec.stack,
			scope: spec.scope,
			file_patterns: [],
			task_kinds: [],
		},
		visibility: spec.visibility,
		consensus: {
			judges: spec.jury[0],
			agreed: spec.jury[1],
			decided_at: promotedAt,
		},
		status: "active",
		superseded_by: null,
		source: spec.visibility === "private" ? "local" : spec.visibility,
		author_key: AUTHOR_KEYS[spec.author],
		promoted_at: promotedAt,
	};
}

const anyVersion = (justification: string) =>
	({ kind: "version_independent", justification }) as const;

export function lessonTimeline(now: Date): LessonEvent[] {
	const spec = (s: LessonSpec) => lessonFrom(now, s);
	const lessons: { machine: string; lesson: SeedLessonBody }[] = [
		{
			machine: "seed-desktop",
			lesson: spec({
				author: "dev",
				n: 1,
				machine: "seed-desktop",
				claim: "Pin rollup when vite is below 6",
				rationale:
					"Vite 5 bundles a rollup range that drifts between installs.",
				stack: ["vite", "rollup"],
				scope: { kind: "versioned", versions: { vite: "<6" } },
				visibility: "private",
				projectKey: PROJECTS.onlookerHttps,
				promoted: [13, 0],
				jury: [3, 2],
			}),
		},
		{
			machine: "seed-desktop",
			lesson: spec({
				author: "dev",
				n: 2,
				machine: "seed-desktop",
				claim: "Run migrations before the worker deploys",
				rationale:
					"A worker that reads a column before it exists fails every request.",
				stack: ["wrangler", "d1"],
				scope: anyVersion("Ordering holds for any wrangler version."),
				visibility: "private",
				projectKey: PROJECTS.onlookerHttps,
				promoted: [12, 0],
				jury: [3, 2],
			}),
		},
		{
			machine: "seed-desktop",
			lesson: spec({
				author: "dev",
				n: 3,
				machine: "seed-desktop",
				claim: "Seed local data with wrangler d1 execute",
				rationale: "Raw SQL is the fastest way to fill a local database.",
				stack: ["wrangler", "d1"],
				scope: anyVersion("Applies to any local D1."),
				visibility: "private",
				projectKey: PROJECTS.scratch,
				promoted: [11, 0],
				jury: [3, 3],
			}),
		},
		{
			machine: "seed-desktop",
			lesson: spec({
				author: "dev",
				n: 5,
				machine: "seed-desktop",
				claim: "Cache bcrypt hashes between test runs",
				rationale: "Hashing at cost 10 dominates the suite's setup time.",
				stack: ["bcryptjs"],
				scope: anyVersion("Any bcryptjs."),
				visibility: "private",
				projectKey: PROJECTS.onlookerHttps,
				promoted: [9, 0],
				jury: [3, 2],
			}),
		},
		{
			machine: "seed-laptop",
			lesson: spec({
				author: "dev",
				n: 6,
				machine: "seed-laptop",
				claim: "Bind a machine token to the org before pushing org lessons",
				rationale:
					"Ingest stamps org lessons with the token's org and nothing else.",
				stack: ["onlooker-cli"],
				scope: anyVersion("A rule of the API, not of a version."),
				visibility: "org",
				projectKey: PROJECTS.scratch,
				promoted: [8, 0],
				jury: [3, 3],
			}),
		},
		{
			machine: "seed-desktop",
			lesson: spec({
				author: "dev",
				n: 8,
				machine: "seed-desktop",
				claim: "Write timestamps as ISO strings with a trailing Z",
				rationale:
					"Lexical order then matches time order, which cursors rely on.",
				stack: ["typescript"],
				scope: anyVersion("Any runtime."),
				visibility: "public",
				projectKey: PROJECTS.unnamed,
				promoted: [6, 0],
				jury: [3, 3],
			}),
		},
		{
			machine: "seed-laptop",
			lesson: spec({
				author: "dev",
				n: 7,
				machine: "seed-laptop",
				claim: "Org lessons reach only members of the org",
				rationale:
					"The pool reads org lessons through the reader's memberships.",
				stack: ["drizzle-orm"],
				scope: { kind: "versioned", versions: { "drizzle-orm": "<1" } },
				visibility: "org",
				projectKey: PROJECTS.onlookerSsh,
				promoted: [4, 0],
				jury: [2, 2],
			}),
		},
		{
			machine: "seed-desktop",
			lesson: spec({
				author: "dev",
				n: 4,
				machine: "seed-desktop",
				claim: "Push seed data through the API's ingest routes",
				rationale:
					"Ingest validates lessons and builds the derived tables; raw SQL skips both.",
				stack: ["wrangler", "d1"],
				scope: anyVersion("Applies to any local D1."),
				visibility: "private",
				projectKey: PROJECTS.scratch,
				promoted: [2, 3],
				jury: [3, 3],
			}),
		},
		{
			machine: "seed-desktop",
			lesson: spec({
				author: "dev",
				n: 9,
				machine: "seed-desktop",
				claim: "Pin workerd's compatibility date in tests",
				rationale:
					"Unpinned, the test runner asks for today's date and breaks at midnight.",
				stack: ["cloudflare-workers"],
				scope: anyVersion("Any workerd."),
				visibility: "public",
				projectKey: PROJECTS.onlookerHttps,
				promoted: [0, 3],
				jury: [2, 2],
			}),
		},
		{
			machine: "seed-ada-machine",
			lesson: spec({
				author: "ada",
				n: 1,
				machine: "seed-ada-machine",
				claim: "Name the org in every invite email",
				rationale: "An invite that only names a person reads as spam.",
				stack: ["email"],
				scope: anyVersion("Any mail provider."),
				visibility: "org",
				projectKey: PROJECTS.onlookerHttps,
				promoted: [10, 0],
				jury: [3, 3],
			}),
		},
		{
			machine: "seed-ada-machine",
			lesson: spec({
				author: "ada",
				n: 2,
				machine: "seed-ada-machine",
				claim: "Keep invite windows short in development",
				rationale:
					"A one-day window surfaces expiry handling in a single session.",
				stack: ["wrangler"],
				scope: anyVersion("A development setting."),
				visibility: "org",
				projectKey: PROJECTS.onlookerSsh,
				promoted: [3, 0],
				jury: [2, 2],
			}),
		},
		{
			machine: "seed-sam-machine",
			lesson: spec({
				author: "sam",
				n: 1,
				machine: "seed-sam-machine",
				claim: "Lowercase emails before comparing them",
				rationale: "Mixed-case signups otherwise fail invite matching.",
				stack: ["typescript"],
				scope: anyVersion("Any runtime."),
				visibility: "public",
				projectKey: PROJECTS.unnamed,
				promoted: [7, 0],
				jury: [3, 3],
			}),
		},
		{
			machine: "seed-sam-machine",
			lesson: spec({
				author: "sam",
				n: 2,
				machine: "seed-sam-machine",
				claim: "Cap request bodies by bytes, not array length",
				rationale: "A short array of huge items passes a length cap.",
				stack: ["cloudflare-workers"],
				scope: anyVersion("Any worker."),
				visibility: "public",
				projectKey: PROJECTS.onlookerHttps,
				promoted: [1, 0],
				jury: [3, 3],
			}),
		},
	];

	const pushes: LessonEvent[] = lessons.map(({ machine, lesson }) => ({
		at: lesson.promoted_at,
		kind: "push",
		machine,
		lesson,
	}));
	const changes: LessonEvent[] = [
		{
			at: daysAgo(now, 5),
			kind: "status",
			machine: "seed-desktop",
			lessonId: ulid(1, 2),
			status: "refuted",
			supersededBy: null,
		},
		{
			at: daysAgo(now, 2),
			kind: "status",
			machine: "seed-desktop",
			lessonId: ulid(1, 3),
			status: "superseded",
			supersededBy: ulid(1, 4),
		},
		{
			at: daysAgo(now, 1),
			kind: "status",
			machine: "seed-desktop",
			lessonId: ulid(1, 5),
			status: "retracted",
			supersededBy: null,
		},
	];
	return [...pushes, ...changes].sort((a, b) => a.at.localeCompare(b.at));
}
