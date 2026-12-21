import {
	gateTallies,
	isValidContext,
	isValidOverhead,
	isValidQuality,
	type QualityCounts,
} from "@onlooker/plugin-health";
import { ZLesson } from "@onlooker-community/lesson-contract";
import { roleOf } from "@onlooker-community/schema/event-roles";
import { describe, expect, it } from "vitest";
import { isValidGit } from "../../src/db/session-git";
import { isValidSubagents } from "../../src/db/session-subagents";
import { isValidTiming } from "../../src/db/session-timing";
import {
	isValidTools,
	loopsOf,
	MAX_TOOL_MARKS,
	viewOf,
} from "../../src/db/session-tools";
import { weekOf, windowWeeks } from "../../src/utils/weeks";
import {
	invites,
	LABELS,
	type LessonEvent,
	lessonTimeline,
	MEMBERSHIPS,
	machines,
	ORG,
	SEED_DOMAIN,
	sessions,
	TOOLS_SESSION_INDEX,
	USERS,
} from "./fixtures";

const NOW = new Date("2026-11-20T15:00:00.000Z");

describe("seed accounts", () => {
	it("keeps every account on the seed domain, lowercased", () => {
		for (const user of Object.values(USERS)) {
			expect(user.email.endsWith(`@${SEED_DOMAIN}`)).toBe(true);
			expect(user.email).toBe(user.email.toLowerCase());
			expect(user.id.startsWith("seed-")).toBe(true);
		}
	});

	it("gives the org an owner and one member, and leaves sam out", () => {
		expect(ORG.id.startsWith("seed-")).toBe(true);
		expect(MEMBERSHIPS.map((m) => [m.user, m.role])).toEqual([
			["dev", "owner"],
			["ada", "member"],
		]);
	});

	it("has one pending invite, to sam, and one expired invite", () => {
		const [pending, expired] = invites(NOW);
		expect(pending.email).toBe(USERS.sam.email);
		expect(new Date(pending.expiresAt) > NOW).toBe(true);
		expect(new Date(expired.expiresAt) < NOW).toBe(true);
	});
});

describe("seed machines", () => {
	const all = machines(NOW);
	const byId = new Map(all.map((m) => [m.id, m]));

	it("covers every machine state dev's Machines page shows", () => {
		const devStates = all.filter((m) => m.owner === "dev").map((m) => m.state);
		expect(new Set(devStates)).toEqual(
			new Set(["live", "never-used", "revoked", "removed"]),
		);
	});

	it("binds dev's laptop and ada's machine to the org, and nothing else", () => {
		expect(all.filter((m) => m.orgId === ORG.id).map((m) => m.id)).toEqual([
			"seed-laptop",
			"seed-ada-machine",
		]);
	});

	it("gives the never-used machine no inventory and no use", () => {
		const spare = byId.get("seed-spare");
		expect(spare?.inventory).toBeNull();
		expect(spare?.lastUsedHoursAgo).toBeNull();
	});

	// Every branch of Home's silent line: heard, silent, never-listed
	// ecosystem, disabled everywhere, enabled-unknowable, another marketplace.
	it("reports inventories that reach every branch of the silent line", () => {
		const ids = byId.get("seed-desktop")?.inventory?.plugins.map((p) => ({
			id: p.id,
			enabled: p.scopes.map((s) => s.enabled),
		}));
		expect(ids).toEqual(
			expect.arrayContaining([
				{ id: "counsel@onlooker-community", enabled: [true] },
				{ id: "customs@onlooker-community", enabled: [null] },
				{ id: "warden@onlooker-community", enabled: [false, false] },
				{ id: "ecosystem@onlooker-community", enabled: [true] },
				{ id: "superpowers@superpowers-dev", enabled: [true] },
			]),
		);
	});

	it("dates everything from now", () => {
		const later = new Date("2026-12-01T15:00:00.000Z");
		expect(invites(later)[0].expiresAt).not.toBe(invites(NOW)[0].expiresAt);
		expect(machines(later)[0].inventory?.collected_at).not.toBe(
			machines(NOW)[0].inventory?.collected_at,
		);
	});
});

describe("seed labels", () => {
	it("names one root key differently on each of two machines", () => {
		const scratch = LABELS.filter((l) => l.label.startsWith("scratch on"));
		expect(scratch.map((l) => l.machineId)).toEqual([
			"seed-desktop",
			"seed-laptop",
		]);
	});

	it("leaves remote keys unscoped", () => {
		const onlooker = LABELS.filter((l) => l.label === "onlooker");
		expect(onlooker.map((l) => l.machineId)).toEqual(["", ""]);
	});
});

describe("seed sessions", () => {
	const all = sessions(NOW);
	const week = all.filter(
		(s) =>
			new Date(s.body.started_at) > new Date(NOW.getTime() - 7 * 86_400_000),
	);

	it("puts about 20 sessions in the last 7 days, with one quiet day", () => {
		expect(week.length).toBeGreaterThanOrEqual(18);
		const days = new Set(week.map((s) => s.body.started_at.slice(0, 10)));
		expect(days.has("2026-11-17")).toBe(false);
	});

	it("reaches back past the week, to the removed machine's last session", () => {
		const removed = all.filter((s) => s.machine === "seed-old-desktop");
		expect(removed.map((s) => s.body.started_at.slice(0, 10))).toEqual([
			"2026-10-06",
		]);
	});

	// ONL-327's trend rows run to day 83, older than the removed machine's.
	it("reaches back twelve weeks for the plugin trends", () => {
		const oldest = all.map((s) => s.body.started_at).sort()[0];
		expect(oldest.slice(0, 10)).toBe("2026-08-29");
	});

	it("leaves exactly one session running", () => {
		expect(all.filter((s) => s.body.ended_at === null)).toHaveLength(1);
	});

	// So a spawned session's page and the Sessions row's tag are reachable in
	// local dev (ONL-317, ONL-305).
	it("marks exactly one session as spawned", () => {
		expect(all.filter((s) => s.body.subordinate === true)).toHaveLength(1);
	});

	// ONL-340: one machine with titles on and one with them off, so the
	// Sessions page shows titled and untitled rows, and search has something
	// to find.
	it("titles the laptop's sessions and not the desktop's", () => {
		const laptop = all.filter((s) => s.machine === "seed-laptop");
		const others = all.filter((s) => s.machine !== "seed-laptop");
		expect(laptop.length).toBeGreaterThan(0);
		expect(laptop.every((s) => typeof s.body.title === "string")).toBe(true);
		expect(others.every((s) => s.body.title === undefined)).toBe(true);
		for (const s of laptop) {
			expect([...(s.body.title ?? "")].length).toBeLessThanOrEqual(80);
		}
		// "pool" matches more than one, so a search has a list to show.
		expect(
			laptop.filter((s) => /pool/i.test(s.body.title ?? "")).length,
		).toBeGreaterThan(1);
	});

	// ONL-343: usage on the laptop only, so Spend shows a partly counted
	// period, and one unpriced model, so it has one to name.
	it("counts the laptop's tokens and not the desktop's", () => {
		const laptop = all.filter((s) => s.machine === "seed-laptop");
		const others = all.filter((s) => s.machine !== "seed-laptop");
		expect(laptop.every((s) => s.body.usage !== undefined)).toBe(true);
		expect(others.every((s) => s.body.usage === undefined)).toBe(true);
		expect(
			laptop.filter((s) => s.body.usage?.["claude-mystery-1"]),
		).toHaveLength(1);
	});

	// ONL-355: one laptop session carries tools the API accepts, and every
	// state Session detail's tool sections draw.
	it("gives one laptop session tool usage the API would store", () => {
		const one = all[TOOLS_SESSION_INDEX];
		expect(one?.machine).toBe("seed-laptop");
		expect(one?.body.session_id).toBe(
			`seed-session-${String(TOOLS_SESSION_INDEX + 1).padStart(2, "0")}`,
		);
		const tools = one?.body.tools;
		expect(isValidTools(tools)).toBe(true);
		if (!tools) throw new Error("expected tools");
		expect(Object.keys(tools.by_tool)).toEqual(
			expect.arrayContaining([
				"Bash",
				"Read",
				"Edit",
				"mcp__curator__save_note",
			]),
		);
		const failed = Object.values(tools.by_tool).reduce(
			(sum, t) => sum + t.failed,
			0,
		);
		expect(tools.marks.filter((m) => m.failed)).toHaveLength(failed);
		const start = Date.parse(one?.body.started_at ?? "");
		const end = Date.parse(one?.body.ended_at ?? "");
		expect(
			tools.marks.every((m) => {
				const t = Date.parse(m.at);
				return t >= start && t <= end;
			}),
		).toBe(true);

		const view = viewOf(
			Object.entries(tools.by_tool).map(([tool, c]) => ({ tool, ...c })),
			tools.marks.map((m, seq) => ({
				seq,
				at: m.at,
				tool: m.tool,
				program: m.program ?? null,
				fingerprint: m.fingerprint,
				failed: m.failed ? 1 : 0,
			})),
		);
		expect(
			view?.repeats.map((r) => [
				r.tool,
				r.program,
				r.failures,
				r.recovered_at !== null,
			]),
		).toEqual([
			["Bash", "pnpm", 3, true],
			["WebFetch", null, 2, false],
		]);
	});

	// Each kind of row Home's Plugins panel and the Sessions rows draw.
	it("covers every kind of plugin activity", () => {
		const types = week.flatMap((s) => Object.keys(s.body.counts_by_type ?? {}));
		expect(types).toEqual(
			expect.arrayContaining([
				"historian.retrieval.surfaced", // produced
				"historian.embedder.failed", // failed beside output
				"governor.ledger.write_failed", // failed only
				"curator.scan.complete", // found nothing
				"tribunal.gate.skipped", // skipped
				"futureplugin.signal.raised", // unclassified
				"onlooker.artifact.ready", // archivist, heard only through plugins
			]),
		);
		expect(week.some((s) => s.body.counts_by_type === undefined)).toBe(true);
		expect(week.some((s) => s.body.plugins.includes("archivist"))).toBe(true);
	});

	it("derives each session's prefixes and event count from its types", () => {
		for (const { body } of all) {
			if (!body.counts_by_type) continue;
			const sum = Object.values(body.counts_by_type).reduce((a, b) => a + b, 0);
			expect(body.event_count).toBe(sum);
			expect(
				Object.values(body.counts_by_prefix).reduce((a, b) => a + b, 0),
			).toBe(sum);
		}
	});

	it("keeps every event type in the shape ingest accepts", () => {
		const shape = /^(?=.{1,64}$)[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)+$/;
		for (const { body } of all)
			for (const type of Object.keys(body.counts_by_type ?? {}))
				expect(type).toMatch(shape);
	});

	it("spans two repositories in one session", () => {
		expect(
			all.some((s) => Object.keys(s.body.counts_by_project).length === 2),
		).toBe(true);
	});

	// ONL-327: each trend the Plugins page draws needs history behind it. All
	// of it is older than the home page's week, so the week's tests hold.
	it("gives the plugin pages twelve weeks of trends", () => {
		const failedIn = (plugin: string, fromDay: number, toDay: number) =>
			all.filter((s) => {
				const age =
					(NOW.getTime() - Date.parse(s.body.started_at)) / 86_400_000;
				return (
					age >= fromDay &&
					age < toDay &&
					Object.keys(s.body.counts_by_type ?? {}).some(
						(t) => t.startsWith(`${plugin}.`) && roleOf(t) === "failed",
					)
				);
			}).length;

		// librarian worse: more failures in the last 4 weeks than the 4 before.
		expect(failedIn("librarian", 0, 28)).toBeGreaterThan(
			failedIn("librarian", 28, 56),
		);
		// curator better: the reverse.
		expect(failedIn("curator", 28, 56)).toBeGreaterThan(
			failedIn("curator", 0, 28),
		);
	});

	// The pages bucket by the reader's Monday-start weeks, and the current
	// partial week counts, so the period boundary moves with the weekday and
	// zone the seed is read in. Read the four trends the way the pages do, on
	// every weekday in three zones, so none of them depends on the day the seed
	// happens to run. The 5-point and 5-session thresholds are the web's
	// FLAT_POINTS and MIN_SESSIONS, which the API can't import.
	describe("on every weekday in every zone", () => {
		const rate = (
			rows: typeof all,
			weeks: Set<string>,
			plugin: string,
			tz: string,
		) => {
			let ran = 0;
			let failed = 0;
			for (const s of rows) {
				if (!weeks.has(weekOf(new Date(s.body.started_at), tz))) continue;
				const roles = Object.keys(s.body.counts_by_type ?? {})
					.filter((t) => t.startsWith(`${plugin}.`))
					.map(roleOf);
				if (!roles.some((r) => r !== "observed")) continue;
				ran++;
				if (roles.includes("failed")) failed++;
			}
			return { ran, failed, pct: ran ? (failed / ran) * 100 : 0 };
		};

		for (const tz of ["UTC", "America/New_York", "Asia/Tokyo"]) {
			for (let shift = 0; shift < 7; shift++) {
				it(`reads the four trends in ${tz}, ${shift} days on`, () => {
					const now = new Date(NOW.getTime() + shift * 86_400_000);
					const rows = sessions(now);
					const weeks = windowWeeks(now, tz);
					const last = new Set(weeks.slice(8));
					const before = new Set(weeks.slice(4, 8));
					const read = (plugin: string) => ({
						last: rate(rows, last, plugin, tz),
						before: rate(rows, before, plugin, tz),
					});
					const change = (plugin: string) => {
						const r = read(plugin);
						return r.last.pct - r.before.pct;
					};

					expect(change("librarian")).toBeGreaterThanOrEqual(5);
					expect(change("curator")).toBeLessThanOrEqual(-5);
					expect(Math.abs(change("historian"))).toBeLessThan(5);
					const t = read("tribunal");
					expect(Math.min(t.last.ran, t.before.ran)).toBeLessThan(5);
				});
			}
		}
	});

	it("runs two versions of historian across dev's machines", () => {
		const versions = machines(NOW)
			.filter((m) => m.owner === "dev" && m.inventory)
			.flatMap((m) =>
				(m.inventory?.plugins ?? [])
					.filter((p) => p.id === "historian@onlooker-community")
					.flatMap((p) => p.scopes.map((s) => s.version)),
			);
		expect(new Set(versions).size).toBe(2);
	});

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

	// ONL-368: run times the API would store, never more runs than the
	// session logged completions, for each plugin the Plugins page judges.
	it("gives sessions run times the API would store", () => {
		const timed = all.filter((s) => s.body.timing !== undefined);
		expect(timed.length).toBeGreaterThan(0);
		const plugins = new Set<string>();
		for (const s of timed) {
			expect(isValidTiming(s.body.timing)).toBe(true);
			for (const [kind, t] of Object.entries(s.body.timing ?? {})) {
				plugins.add(kind.slice(0, kind.indexOf(".")));
				const counted = (t.ok?.runs ?? 0) + (t.skipped ?? 0) + (t.dropped ?? 0);
				expect(counted).toBe(s.body.counts_by_type?.[kind]);
			}
		}
		expect([...plugins].sort()).toEqual([
			"cartographer",
			"curator",
			"historian",
			"librarian",
		]);
	});

	// ONL-374: quality counts the API would store, agreeing with the events
	// the session logged, so both plugin pages chart something under pnpm dev.
	it("gives tribunal and assayer sessions quality the API would store", () => {
		const judged = all.filter((s) => s.body.quality !== undefined);
		const plugins = new Set<string>();
		const sumOf = (q: QualityCounts, prefix: string) =>
			Object.entries(q)
				.filter(([name]) => name.startsWith(prefix))
				.reduce((n, [, v]) => n + (v ?? 0), 0);
		for (const s of judged) {
			const q = s.body.quality as QualityCounts;
			expect(isValidQuality(q)).toBe(true);
			const types = s.body.counts_by_type ?? {};
			for (const name of Object.keys(q)) plugins.add(name.split(".")[0]);
			expect(sumOf(q, "tribunal.run.")).toBe(
				types["tribunal.session.complete"] ?? 0,
			);
			expect(sumOf(q, "tribunal.blocked.")).toBe(
				types["tribunal.gate.blocked"] ?? 0,
			);
			expect(sumOf(q, "assayer.audit.")).toBe(
				types["assayer.audit.complete"] ?? 0,
			);
		}
		expect([...plugins].sort()).toEqual(["assayer", "tribunal"]);
		// The threshold band is drawn only where a week's runs disagree.
		expect(
			judged.some(
				(s) =>
					s.body.quality?.["tribunal.threshold.min"] !==
					s.body.quality?.["tribunal.threshold.max"],
			),
		).toBe(true);
	});

	// ONL-376: overhead the API would store, on the machine that also sends
	// usage, so Spend's panel draws its share, an unmeasured call and an
	// unpriced model under pnpm dev.
	// ONL-380: context the API would store, with every branch Sessions ›
	// Context and the session page draw: a session that never compacted, an
	// auto and a manual compaction, and one with no size before it.
	it("gives the laptop's sessions context the API would store", () => {
		const sent = all.filter((s) => s.body.context !== undefined);
		expect(sent.length).toBeGreaterThan(0);
		const contexts = sent.map((s) => {
			expect(s.machine).toBe("seed-laptop");
			expect(isValidContext(s.body.context)).toBe(true);
			return s.body.context as NonNullable<typeof s.body.context>;
		});
		const compactions = contexts.flatMap((c) => c.compactions);
		expect(contexts.some((c) => c.compactions_total === 0)).toBe(true);
		expect(contexts.some((c) => c.peak_tokens > 200_000)).toBe(true);
		expect(compactions.some((c) => c.trigger === "auto")).toBe(true);
		expect(compactions.some((c) => c.trigger === "manual")).toBe(true);
		expect(compactions.some((c) => c.pre_tokens === null)).toBe(true);
	});

	// ONL-382: subagents the API would store, on the machine that also sends
	// usage, so Spend's panel draws its share, an unfinished (other) run and
	// a session that ran none.
	it("gives the laptop's sessions subagents the API would store", () => {
		const sent = all.filter((s) => s.body.subagents !== undefined);
		expect(sent.length).toBeGreaterThan(0);
		for (const s of sent) {
			expect(s.machine).toBe("seed-laptop");
			expect(s.body.usage).toBeDefined();
			expect(isValidSubagents(s.body.subagents)).toBe(true);
		}
		const agents = sent.flatMap((s) => Object.entries(s.body.subagents ?? {}));
		expect(sent.some((s) => s.body.subagents === null)).toBe(true);
		expect(agents.some(([, a]) => a.unfinished > 0)).toBe(true);
		expect(new Set(agents.map(([name]) => name))).toEqual(
			new Set([
				"general-purpose",
				"Explore",
				"tribunal:tribunal-judge-standard",
				"(other)",
			]),
		);
	});

	it("gives the laptop's sessions overhead the API would store", () => {
		const sent = all.filter((s) => s.body.overhead !== undefined);
		expect(sent.length).toBeGreaterThan(0);
		const rows = sent.flatMap((s) => {
			expect(isValidOverhead(s.body.overhead)).toBe(true);
			expect(s.machine).toBe("seed-laptop");
			expect(s.body.usage).toBeDefined();
			return Object.values(s.body.overhead ?? {}).flatMap((purposes) =>
				Object.values(purposes).flatMap((keys) => Object.entries(keys)),
			);
		});
		expect(rows.some(([, row]) => row.unmeasured > 0)).toBe(true);
		expect(rows.some(([, row]) => row.failed > 0)).toBe(true);
		expect(rows.some(([key]) => key === "mixed")).toBe(true);
	});

	it("gives every session a unique id", () => {
		const ids = all.map((s) => s.body.session_id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	// ONL-371: the Gates page's last four weeks need a hold, a pass and an
	// error, so its lead puts "couldn't decide" first and recent holds has rows.
	it("gives the Gates page holds, passes and errors in the last four weeks", () => {
		const recent = { blocked: 0, passed: 0, errored: 0 };
		for (const s of all) {
			const age = (NOW.getTime() - Date.parse(s.body.started_at)) / 86_400_000;
			if (age >= 28) continue;
			for (const tally of gateTallies(s.body.counts_by_type ?? {}).values()) {
				recent.blocked += tally.blocked;
				recent.passed += tally.passed;
				recent.errored += tally.errored;
			}
		}
		expect(recent.blocked).toBeGreaterThan(0);
		expect(recent.passed).toBeGreaterThan(0);
		expect(recent.errored).toBeGreaterThan(0);
	});

	// ONL-377: the By tool view's loop trend reads worse, on enough sessions
	// in both periods to call, and one session's list is cut inside a loop.
	it("gives the laptop twelve weeks of loops that got worse", () => {
		const tz = "America/New_York";
		const weeks = windowWeeks(NOW, tz);
		const recent = new Set(weeks.slice(-4));
		const earlier = new Set(weeks.slice(-8, -4));
		const tally = { recent: [0, 0], earlier: [0, 0] };
		let cut = 0;
		for (const [index, { machine, body }] of all.entries()) {
			if (!body.tools || index === TOOLS_SESSION_INDEX) continue;
			expect(machine).toBe("seed-laptop");
			expect(isValidTools(body.tools)).toBe(true);
			const marks = body.tools.marks.map((m) => ({
				tool: m.tool,
				fingerprint: m.fingerprint,
				program: m.program ?? null,
				failed: m.failed ? 1 : 0,
			}));
			const { looped, unrecovered } = loopsOf(marks);
			if (marks.length === MAX_TOOL_MARKS) {
				cut += 1;
				expect([looped, unrecovered]).toEqual([true, false]);
			}
			const week = weekOf(new Date(body.started_at), tz);
			const into = recent.has(week)
				? tally.recent
				: earlier.has(week)
					? tally.earlier
					: null;
			if (!into) continue;
			into[0] += 1;
			if (looped) into[1] += 1;
		}
		expect(cut).toBe(1);
		expect(tally.recent[0]).toBeGreaterThanOrEqual(5);
		expect(tally.earlier[0]).toBeGreaterThanOrEqual(5);
		expect(tally.recent[1] / tally.recent[0]).toBeGreaterThan(
			tally.earlier[1] / tally.earlier[0] + 0.05,
		);
	});

	it("gives every laptop session git context the API would store", () => {
		const laptop = all.filter((s) => s.machine === "seed-laptop");
		expect(laptop.every((s) => s.body.git !== undefined)).toBe(true);
		expect(
			laptop.every((s) => isValidGit(s.body.git, s.body.counts_by_project)),
		).toBe(true);
		const commits = laptop.map((s) => s.body.git?.commits_during);
		expect(commits).toContain(0);
		expect(commits).toContain(null);
		expect(commits.some((n) => typeof n === "number" && n > 0)).toBe(true);
		// The session that committed in its second repository, for the filter.
		const two = all[TOOLS_SESSION_INDEX]?.body;
		expect(two?.git?.project).toBe(
			Object.keys(two?.counts_by_project ?? {})[1],
		);
		expect(
			all
				.filter((s) => s.machine !== "seed-laptop")
				.every((s) => s.body.git === undefined),
		).toBe(true);
	});
});

describe("seed lessons", () => {
	const timeline = lessonTimeline(NOW);
	const pushes = timeline.flatMap((e) => (e.kind === "push" ? [e] : []));
	const changes = timeline.flatMap((e) => (e.kind === "status" ? [e] : []));
	const machineOwner = new Map(machines(NOW).map((m) => [m.id, m.owner]));

	it("pushes only lessons the contract accepts", () => {
		for (const { lesson } of pushes)
			expect(ZLesson.safeParse(lesson).success).toBe(true);
	});

	it("pushes every lesson active, and changes status only through the route", () => {
		for (const { lesson } of pushes) {
			expect(lesson.status).toBe("active");
			expect(lesson.superseded_by).toBeNull();
		}
	});

	it("ends with dev's lessons in every status and every visibility", () => {
		const finalStatus = new Map(pushes.map((p) => [p.lesson.id, "active"]));
		for (const c of changes) finalStatus.set(c.lessonId, c.status);
		const devs = pushes.filter((p) => machineOwner.get(p.machine) === "dev");
		expect(new Set(devs.map((p) => finalStatus.get(p.lesson.id)))).toEqual(
			new Set(["active", "refuted", "superseded", "retracted"]),
		);
		expect(new Set(devs.map((p) => p.lesson.visibility))).toEqual(
			new Set(["private", "org", "public"]),
		);
	});

	it("supersedes a lesson with one already pushed", () => {
		const superseded = changes.find((c) => c.status === "superseded");
		const ids = pushes.map((p) => p.lesson.id);
		expect(superseded?.supersededBy).not.toBeNull();
		const replacementPushed = timeline.findIndex(
			(e) => e.kind === "push" && e.lesson.id === superseded?.supersededBy,
		);
		expect(replacementPushed).toBeGreaterThanOrEqual(0);
		expect(replacementPushed).toBeLessThan(
			timeline.indexOf(superseded as LessonEvent),
		);
		expect(ids).toContain(superseded?.supersededBy);
	});

	it("pushes org lessons only from machines bound to the org", () => {
		const orgMachines = new Set(
			machines(NOW)
				.filter((m) => m.orgId)
				.map((m) => m.id),
		);
		for (const p of pushes)
			if (p.lesson.visibility === "org")
				expect(orgMachines.has(p.machine)).toBe(true);
	});

	it("gives every public lesson a unanimous jury", () => {
		for (const { lesson } of pushes)
			if (lesson.visibility === "public")
				expect(lesson.consensus.agreed).toBe(lesson.consensus.judges);
	});

	it("has lessons from all three authors", () => {
		expect(new Set(pushes.map((p) => machineOwner.get(p.machine)))).toEqual(
			new Set(["dev", "ada", "sam"]),
		);
	});

	it("runs in time order, over two weeks, with one status change per lesson at most", () => {
		const times = timeline.map((e) => e.at);
		expect([...times].sort()).toEqual(times);
		expect(new Date(times[0]) < new Date(NOW.getTime() - 12 * 86_400_000)).toBe(
			true,
		);
		const changed = changes.map((c) => c.lessonId);
		expect(new Set(changed).size).toBe(changed.length);
	});

	it("never changes a lesson before it is pushed", () => {
		for (const c of changes) {
			const pushedAt = pushes.find((p) => p.lesson.id === c.lessonId)?.at ?? "";
			expect(pushedAt < c.at).toBe(true);
		}
	});
});
