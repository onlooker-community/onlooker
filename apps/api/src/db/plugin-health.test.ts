import { env } from "cloudflare:workers";
import { BUCKETS, bucketOf, type QualityCounts } from "@onlooker/plugin-health";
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
import type { BucketedInput, SessionTimingInput } from "./session-timing.js";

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
	{
		machine = machineId,
		user = userId,
		plugin_versions,
		timing,
		quality,
	}: {
		machine?: string;
		user?: string;
		plugin_versions?: Record<string, string[]>;
		timing?: SessionTimingInput | null;
		quality?: QualityCounts | null;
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
			timing,
			quality,
		},
	]);
}

function inventory(
	machine: string,
	plugins: [string, string, boolean | null][],
) {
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

// Rows and inventories come from a machine's CLI, so one malformed one must
// cost its own session or entry, never the whole page.
describe("malformed stored data", () => {
	it("skips a session whose counts_by_type is not JSON", async () => {
		await report("bad", "2026-12-08T15:00:00Z", {
			"lineage.change.recorded": 1,
		});
		await report("good", "2026-12-08T16:00:00Z", {
			"lineage.change.recorded": 1,
		});
		await db()
			.prepare(
				"UPDATE session_summaries SET counts_by_type = 'not json' WHERE session_id = ?",
			)
			.bind("bad")
			.run();

		const overview = await readPluginsOverview(db(), userId, AT);
		const detail = await readPluginDetail(db(), userId, "lineage", AT);

		expect(overview.plugins[0].weeks.at(-1)?.sessions).toBe(1);
		expect(detail?.weeks.at(-1)?.sessions).toBe(1);
	});

	it("leaves out a project whose count is null but lists the session", async () => {
		await report("a", "2026-12-08T15:00:00Z", {
			"librarian.classifier.errored": 1,
		});
		await db()
			.prepare(
				"UPDATE session_summaries SET counts_by_project = ? WHERE session_id = ?",
			)
			.bind('{"aaaaaaaaaaaa":null,"bbbbbbbbbbbb":{"basis":"root"}}', "a")
			.run();

		const detail = await readPluginDetail(db(), userId, "librarian", AT);

		expect(detail?.failed_sessions).toHaveLength(1);
		expect(detail?.failed_sessions[0].projects).toEqual([
			{ key: "bbbbbbbbbbbb", basis: "root" },
		]);
	});

	it("ignores malformed inventory entries and keeps the rest", async () => {
		const scope = {
			scope: "user",
			version: "1.0.0",
			git_commit_sha: null,
			installed_at: null,
			last_updated: null,
			enabled: true,
		};
		await report("a", "2026-12-08T15:00:00Z", { "lineage.change.recorded": 1 });
		await putMachineInventory(
			db(),
			machineId,
			JSON.stringify({
				schema_version: 1,
				collected_at: "2026-12-09T12:00:00Z",
				project: null,
				plugins: [
					null,
					{ id: 7 },
					{ id: "x@onlooker-community" },
					{ id: "y@onlooker-community", scopes: [null] },
					{ id: "lineage@onlooker-community", scopes: [scope] },
				],
			}),
			"2026-12-09T12:00:00Z",
		);

		const overview = await readPluginsOverview(db(), userId, AT);
		const detail = await readPluginDetail(db(), userId, "lineage", AT);

		expect(overview.plugins[0].installed_machines).toBe(1);
		expect(detail?.machines).toHaveLength(1);
		expect(await readPluginDetail(db(), userId, "x", AT)).toBeNull();
	});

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
});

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

describe("timing (ONL-368)", () => {
	const KIND = "historian.retrieval.complete";

	/** `runs` runs all at `ms`, as the CLI folds them. */
	function at(ms: number, runs = 1): BucketedInput {
		const buckets = Array.from({ length: BUCKETS }, () => 0);
		buckets[bucketOf(ms)] = runs;
		return { runs, sum_ms: ms * runs, min_ms: ms, max_ms: ms, buckets };
	}

	const historian = { "historian.retrieval.surfaced": 1 };

	it("is null for a plugin no session carried a timed run of", async () => {
		await report("a", "2026-12-08T15:00:00Z", historian);

		const overview = await readPluginsOverview(db(), userId, AT);
		const detail = await readPluginDetail(db(), userId, "historian", AT);

		expect(
			overview.plugins.find((p) => p.name === "historian")?.timing,
		).toBeNull();
		expect(detail?.timing).toBeNull();
	});

	// A session synced before this change has no timing rows at all, which
	// must read as no timing, not as weeks of zero-second runs.
	it("reads a session reported before timing existed as no timing", async () => {
		await report("old", "2026-12-08T15:00:00Z", historian);
		await report("new", "2026-12-08T16:00:00Z", historian, {
			timing: { [KIND]: { ok: at(640) } },
		});

		const weeks = (await readPluginsOverview(db(), userId, AT)).plugins.find(
			(p) => p.name === "historian",
		)?.timing;

		expect(weeks?.at(-1)?.runs).toBe(1);
	});

	it("places runs by the reader's week and sums a plugin's kinds", async () => {
		await report("a", "2026-12-08T15:00:00Z", historian, {
			timing: {
				[KIND]: { ok: at(640, 2) },
				"historian.indexing.complete": { ok: at(3000) },
			},
		});
		await report("b", "2026-11-02T04:30:00Z", historian, {
			timing: { [KIND]: { ok: at(200) } },
		});

		const weeks = (await readPluginsOverview(db(), userId, AT)).plugins.find(
			(p) => p.name === "historian",
		)?.timing;

		expect(weeks).toHaveLength(12);
		expect(weeks?.at(-1)).toMatchObject({
			week_start: "2026-12-07",
			runs: 3,
			sum_ms: 4280,
			min_ms: 640,
			max_ms: 3000,
		});
		// 23:30 on Sunday 1 November in New York: the week before, not UTC's.
		expect(weeks?.find((w) => w.week_start === "2026-10-26")?.runs).toBe(1);
		expect(weeks?.[0]).toMatchObject({ week_start: "2026-09-21", runs: 0 });
	});

	it("leaves failed, skipped and dropped rows out of the runs", async () => {
		await report("a", "2026-12-08T15:00:00Z", historian, {
			timing: {
				[KIND]: { ok: at(640), failed: at(60, 5), skipped: 9, dropped: 3 },
			},
		});

		const weeks = (await readPluginsOverview(db(), userId, AT)).plugins.find(
			(p) => p.name === "historian",
		)?.timing;

		expect(weeks?.at(-1)).toMatchObject({ runs: 1, min_ms: 640 });
	});

	it("never reads another user's runs", async () => {
		const other = (await createUser(db(), "q@example.com", "hash", "Bo")).id;
		const theirs = (await createMachineToken(db(), other, "theirs")).id;
		await report("x", "2026-12-08T15:00:00Z", historian, {
			machine: theirs,
			user: other,
			timing: { [KIND]: { ok: at(9000) } },
		});
		await report("a", "2026-12-08T15:00:00Z", historian);

		const overview = await readPluginsOverview(db(), userId, AT);
		const detail = await readPluginDetail(db(), userId, "historian", AT);

		expect(
			overview.plugins.find((p) => p.name === "historian")?.timing,
		).toBeNull();
		expect(detail?.timing).toBeNull();
	});

	it("gives each machine its recent runs and versions, most runs first", async () => {
		const desktop = (await createMachineToken(db(), userId, "desktop")).id;
		await report("a", "2026-12-08T15:00:00Z", historian, {
			plugin_versions: { historian: ["0.13.10"] },
			timing: { [KIND]: { ok: at(600, 3) } },
		});
		await report("b", "2026-12-01T15:00:00Z", historian, {
			machine: desktop,
			plugin_versions: { historian: ["0.12.0"] },
			timing: { [KIND]: { ok: at(9000) } },
		});
		// Before the last four weeks: in the chart, not in the machines.
		await report("c", "2026-10-01T15:00:00Z", historian, {
			machine: desktop,
			timing: { [KIND]: { ok: at(100, 40) } },
		});

		const detail = await readPluginDetail(db(), userId, "historian", AT);

		expect(
			detail?.timing?.machines.map((m) => [m.machine_name, m.runs, m.versions]),
		).toEqual([
			["laptop", 3, ["0.13.10"]],
			["desktop", 1, ["0.12.0"]],
		]);
	});

	it("lists the sessions with the longest single run, capped", async () => {
		// s0 to s4, one run each of 1 to 5 seconds.
		for (const i of [0, 1, 2, 3, 4]) {
			await report(`s${i}`, `2026-12-0${i + 1}T15:00:00Z`, historian, {
				timing: { [KIND]: { ok: at(1000 * (i + 1)) } },
			});
		}

		const slowest = (await readPluginDetail(db(), userId, "historian", AT))
			?.timing?.slowest;

		expect(slowest?.map((s) => [s.session_id, s.max_ms])).toEqual([
			["s4", 5000],
			["s3", 4000],
			["s2", 3000],
			["s1", 2000],
		]);
		expect(slowest?.[0]).toMatchObject({
			machine_name: "laptop",
			projects: [{ key: "aaaaaaaaaaaa", basis: "remote" }],
		});
	});
});

describe("quality (ONL-374)", () => {
	const tribunal = { "tribunal.session.complete": 1 };
	const assayer = { "assayer.audit.complete": 1 };

	it("is absent, not null, for a plugin the category doesn't cover", async () => {
		await report("a", "2026-12-08T15:00:00Z", {
			"historian.retrieval.surfaced": 1,
		});

		const detail = await readPluginDetail(db(), userId, "historian", AT);

		expect(detail).not.toBeNull();
		expect(detail).not.toHaveProperty("quality");
	});

	// Null is what the page reads as "quality needs turning on", so no rows
	// in the window must never come back as twelve weeks of zeros.
	it("is null for a covered plugin with no rows in the window", async () => {
		await report("a", "2026-12-08T15:00:00Z", tribunal);
		// Before the window's first Monday, 21 September.
		await report("old", "2026-09-01T15:00:00Z", tribunal, {
			quality: { "tribunal.run.accepted": 1 },
		});

		const detail = await readPluginDetail(db(), userId, "tribunal", AT);

		expect(detail?.quality).toBeNull();
	});

	it("sums each metric by week, except the maxima and minima", async () => {
		await report("a", "2026-12-08T15:00:00Z", tribunal, {
			quality: {
				"tribunal.run.accepted": 2,
				"tribunal.score.b8": 2,
				"tribunal.iterations.sum": 3,
				"tribunal.iterations.max": 2,
				"tribunal.threshold.min": 700,
				"tribunal.threshold.max": 750,
				"tribunal.blocked.low_score": 1,
			},
		});
		await report("b", "2026-12-09T13:00:00Z", tribunal, {
			quality: {
				"tribunal.run.rejected": 1,
				"tribunal.score.b5": 1,
				"tribunal.iterations.sum": 4,
				"tribunal.iterations.max": 4,
				"tribunal.threshold.min": 750,
				"tribunal.threshold.max": 800,
			},
		});

		const weeks = (await readPluginDetail(db(), userId, "tribunal", AT))
			?.quality?.weeks;

		expect(weeks?.at(-1)).toEqual({
			week_start: "2026-12-07",
			sessions: 2,
			counts: {
				"tribunal.run.accepted": 2,
				"tribunal.run.rejected": 1,
				"tribunal.score.b5": 1,
				"tribunal.score.b8": 2,
				"tribunal.iterations.sum": 7,
				// The longest run of either session, not 2 + 4.
				"tribunal.iterations.max": 4,
				// The lowest and highest line any run used.
				"tribunal.threshold.min": 700,
				"tribunal.threshold.max": 800,
				"tribunal.blocked.low_score": 1,
			},
		});
	});

	it("counts only this plugin's metrics and the sessions that carried them", async () => {
		await report("t", "2026-12-08T15:00:00Z", tribunal, {
			quality: { "tribunal.run.accepted": 1 },
		});
		await report("x", "2026-12-08T16:00:00Z", assayer, {
			quality: {
				"assayer.audit.clean": 1,
				"assayer.claims.total": 5,
				"assayer.claims.corroborated": 3,
			},
		});
		await report("y", "2026-12-08T17:00:00Z", assayer, {
			quality: { "assayer.audit.nothing_to_verify": 1 },
		});

		const tribunalWeek = (
			await readPluginDetail(db(), userId, "tribunal", AT)
		)?.quality?.weeks.at(-1);
		const assayerWeek = (
			await readPluginDetail(db(), userId, "assayer", AT)
		)?.quality?.weeks.at(-1);

		expect(tribunalWeek).toEqual({
			week_start: "2026-12-07",
			sessions: 1,
			counts: { "tribunal.run.accepted": 1 },
		});
		expect(assayerWeek).toEqual({
			week_start: "2026-12-07",
			sessions: 2,
			counts: {
				"assayer.audit.clean": 1,
				"assayer.audit.nothing_to_verify": 1,
				"assayer.claims.total": 5,
				"assayer.claims.corroborated": 3,
			},
		});
	});

	it("gives every week oldest first, placed by the reader's week", async () => {
		// 23:30 on Sunday 1 November in New York: the week of 26 October, not
		// UTC's week of 2 November.
		await report("late", "2026-11-02T04:30:00Z", tribunal, {
			quality: { "tribunal.run.aborted": 1 },
		});

		const weeks = (await readPluginDetail(db(), userId, "tribunal", AT))
			?.quality?.weeks;

		expect(weeks?.map((w) => w.week_start)).toEqual([
			"2026-09-21",
			"2026-09-28",
			"2026-10-05",
			"2026-10-12",
			"2026-10-19",
			"2026-10-26",
			"2026-11-02",
			"2026-11-09",
			"2026-11-16",
			"2026-11-23",
			"2026-11-30",
			"2026-12-07",
		]);
		expect(weeks?.find((w) => w.week_start === "2026-10-26")).toEqual({
			week_start: "2026-10-26",
			sessions: 1,
			counts: { "tribunal.run.aborted": 1 },
		});
		expect(weeks?.find((w) => w.week_start === "2026-11-02")).toEqual({
			week_start: "2026-11-02",
			sessions: 0,
			counts: {},
		});
	});

	it("never reads another user's rows", async () => {
		const other = (await createUser(db(), "q@example.com", "hash", "Bo")).id;
		const theirs = (await createMachineToken(db(), other, "theirs")).id;
		await report("x", "2026-12-08T15:00:00Z", tribunal, {
			machine: theirs,
			user: other,
			quality: { "tribunal.run.accepted": 9 },
		});
		await report("a", "2026-12-08T15:00:00Z", tribunal);

		const detail = await readPluginDetail(db(), userId, "tribunal", AT);

		expect(detail?.quality).toBeNull();
	});
});
