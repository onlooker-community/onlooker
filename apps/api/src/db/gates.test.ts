import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { RECENT_HOLDS_LIMIT, readGatesOverview } from "./gates.js";
import { putMachineInventory } from "./machine-inventory.js";
import { createMachineToken } from "./machine-tokens.js";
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
	userId = (await createUser(db(), "g@example.com", "hash", "Ada")).id;
	machineId = (await createMachineToken(db(), userId, "laptop")).id;
});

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

function inventory(machine: string, ids: string[]) {
	return putMachineInventory(
		db(),
		machine,
		JSON.stringify({
			schema_version: 1,
			collected_at: "2026-12-09T12:00:00Z",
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
		"2026-12-09T12:00:00Z",
	);
}

const gate = (
	overview: Awaited<ReturnType<typeof readGatesOverview>>,
	name: string,
) => overview.gates.find((g) => g.name === name);

describe("readGatesOverview", () => {
	it("is all five gates, twelve weeks of zeros each, for a fresh user", async () => {
		const overview = await readGatesOverview(db(), userId, AT);

		expect(overview.window).toEqual({ start: "2026-09-21", weeks: 12 });
		expect(overview.gates.map((g) => g.name)).toEqual([
			"compass",
			"warden",
			"customs",
			"tribunal",
			"governor",
		]);
		for (const g of overview.gates) {
			expect(g.weeks).toHaveLength(12);
			expect(g.weeks.every((w) => w.sessions === 0 && w.blocked === 0)).toBe(
				true,
			);
			expect(g.installed_machines).toBe(0);
		}
		expect(overview.reporting_machines).toBe(0);
		expect(overview.recent_holds).toEqual([]);
	});

	it("sums each gate's decisions into the session's week", async () => {
		await report("a", "2026-12-08T15:00:00Z", {
			"compass.check.passed": 10,
			"compass.check.failed": 2,
			"compass.check.overridden": 1,
			"compass.check.errored": 3,
			"governor.gate.checked": 7,
			"warden.threat.detected": 4,
		});
		await report("b", "2026-12-08T16:00:00Z", {
			"compass.check.passed": 5,
		});

		const overview = await readGatesOverview(db(), userId, AT);

		expect(gate(overview, "compass")?.weeks.at(-1)).toEqual({
			week_start: "2026-12-07",
			sessions: 2,
			blocked: 2,
			flagged: 0,
			passed: 15,
			skipped: 1,
			overridden: 1,
			errored: 3,
			checked: 0,
		});
		expect(gate(overview, "governor")?.weeks.at(-1)?.checked).toBe(7);
		// A threat finding isn't a decision, so warden has no session this week.
		expect(gate(overview, "warden")?.weeks.at(-1)?.sessions).toBe(0);
	});

	it("places a session in its week in the reader's zone", async () => {
		// Monday 7 December 02:00 UTC is still Sunday 6 December in New York.
		await report("a", "2026-12-07T02:00:00Z", { "tribunal.gate.blocked": 1 });

		const overview = await readGatesOverview(db(), userId, AT);
		const weeks = gate(overview, "tribunal")?.weeks ?? [];

		expect(weeks.at(-1)?.blocked).toBe(0);
		expect(weeks.at(-2)).toMatchObject({
			week_start: "2026-11-30",
			blocked: 1,
		});
	});

	it("never reads another user's sessions or machines", async () => {
		const other = (await createUser(db(), "o@example.com", "hash", "Bo")).id;
		const theirs = (await createMachineToken(db(), other, "desk")).id;
		await report(
			"x",
			"2026-12-08T15:00:00Z",
			{ "warden.gate.blocked": 3 },
			{ machine: theirs, user: other },
		);
		await inventory(theirs, ["warden@onlooker-community"]);

		const overview = await readGatesOverview(db(), userId, AT);

		expect(gate(overview, "warden")?.weeks.at(-1)?.blocked).toBe(0);
		expect(gate(overview, "warden")?.installed_machines).toBe(0);
		expect(overview.reporting_machines).toBe(0);
		expect(overview.recent_holds).toEqual([]);
	});

	it("counts the reporting machines that have each gate enabled", async () => {
		await inventory(machineId, [
			"compass@onlooker-community",
			"customs@onlooker-community",
		]);

		const overview = await readGatesOverview(db(), userId, AT);

		expect(overview.reporting_machines).toBe(1);
		expect(gate(overview, "compass")?.installed_machines).toBe(1);
		expect(gate(overview, "customs")?.installed_machines).toBe(1);
		expect(gate(overview, "warden")?.installed_machines).toBe(0);
	});
});

describe("recent holds", () => {
	it("lists sessions where a gate blocked or flagged, newest first", async () => {
		await report("old", "2026-12-01T15:00:00Z", { "warden.gate.blocked": 1 });
		await report("new", "2026-12-08T15:00:00Z", {
			"customs.destructive.flagged": 2,
			"tribunal.gate.blocked": 1,
			"compass.check.passed": 9,
		});
		await report("quiet", "2026-12-08T16:00:00Z", {
			"compass.check.passed": 9,
			"compass.check.errored": 1,
		});

		const { recent_holds } = await readGatesOverview(db(), userId, AT);

		expect(recent_holds.map((h) => h.session_id)).toEqual(["new", "old"]);
		expect(recent_holds[0]).toEqual({
			machine_id: machineId,
			session_id: "new",
			started_at: "2026-12-08T15:00:00Z",
			machine_name: "laptop",
			projects: [{ key: "aaaaaaaaaaaa", basis: "remote" }],
			// In the page's gate order, gates that held nothing left out.
			holds: [
				{ gate: "customs", blocked: 0, flagged: 2 },
				{ gate: "tribunal", blocked: 1, flagged: 0 },
			],
		});
	});

	it(`stops at ${RECENT_HOLDS_LIMIT}`, async () => {
		for (let i = 0; i < RECENT_HOLDS_LIMIT + 3; i++) {
			const minute = String(i).padStart(2, "0");
			await report(`s${minute}`, `2026-12-08T15:${minute}:00Z`, {
				"compass.check.failed": 1,
			});
		}

		const { recent_holds } = await readGatesOverview(db(), userId, AT);

		expect(recent_holds).toHaveLength(RECENT_HOLDS_LIMIT);
		expect(recent_holds[0].session_id).toBe(
			`s${String(RECENT_HOLDS_LIMIT + 2).padStart(2, "0")}`,
		);
	});
});

describe("malformed stored data", () => {
	it("skips a session whose counts_by_type is not JSON", async () => {
		await report("bad", "2026-12-08T15:00:00Z", { "compass.check.failed": 1 });
		await report("good", "2026-12-08T16:00:00Z", { "compass.check.failed": 1 });
		await db()
			.prepare(
				"UPDATE session_summaries SET counts_by_type = 'not json' WHERE session_id = ?",
			)
			.bind("bad")
			.run();

		const overview = await readGatesOverview(db(), userId, AT);

		expect(gate(overview, "compass")?.weeks.at(-1)?.blocked).toBe(1);
		expect(overview.recent_holds.map((h) => h.session_id)).toEqual(["good"]);
	});

	// A CLI older than 2.12.0 sends no per-type counts: it understates.
	it("counts nothing for a session without per-type counts", async () => {
		await report("old-cli", "2026-12-08T15:00:00Z", undefined);

		const overview = await readGatesOverview(db(), userId, AT);

		expect(overview.gates.every((g) => g.weeks.at(-1)?.sessions === 0)).toBe(
			true,
		);
	});
});
