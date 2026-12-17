import type { D1Database } from "@cloudflare/workers-types";
import {
	BUCKETS,
	type Bucketed,
	compareVersions,
	EMITTERS,
	emptyBucketed,
	installedOnlookerPlugins,
	isQualityMetric,
	merge,
	ONLOOKER_MARKETPLACE,
	PERIOD_WEEKS,
	PLUGIN_VERSION_PATTERN,
	type PluginTally,
	pluginTallies,
	QUALITY_PLUGINS,
	type QualityCounts,
	type QualityMetric,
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
 * The detail read also counts sessions per plugin version (ONL-331), from the
 * versions the CLI recorded for each session. A session with none recorded
 * counts as an unknown version rather than being left out.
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

/**
 * One week's successful runs of a plugin, every kind summed (ONL-368). Counts
 * only: the web estimates the typical run from the buckets with
 * @onlooker/plugin-health, so a rule change needs no API deploy.
 */
export interface TimingWeek extends Bucketed {
	week_start: string;
}

export interface PluginHealth {
	name: string;
	weeks: PluginWeek[];
	/** Live, reporting machines with the plugin enabled in some scope. */
	installed_machines: number;
	/**
	 * The twelve weeks' run times, oldest first. Null when no session in the
	 * window carried a timed run of the plugin: it reports no durations, or
	 * timing is off on every machine. Never weeks of zeros in its place.
	 */
	timing: TimingWeek[] | null;
}

/** One machine's runs of a plugin in the last PERIOD_WEEKS weeks. */
export interface MachineTiming extends Bucketed {
	machine_id: string;
	machine_name: string;
	/** The plugin's versions in those sessions, newest first. */
	versions: string[];
}

/** A session's longest single run of a plugin. */
export interface SlowRun {
	machine_id: string;
	session_id: string;
	started_at: string;
	machine_name: string;
	projects: { key: string; basis: "remote" | "root" }[];
	max_ms: number;
}

export interface PluginTimingDetail {
	weeks: TimingWeek[];
	/** Most runs first. */
	machines: MachineTiming[];
	/** The SLOWEST_RUNS sessions with the longest single run, longest first. */
	slowest: SlowRun[];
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
	/**
	 * The plugin's versions in this session, from plugin_versions (ONL-331).
	 * Null when unknown: a CLI or emitter older than the field, or a stored
	 * value that doesn't parse.
	 */
	versions: string[] | null;
}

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
	/**
	 * Every version seen in the window, newest first, unknown last. A session
	 * with two versions counts under both.
	 */
	versions: VersionCount[];
	machines: MachineVersions[];
	/**
	 * Live machines with any inventory reported. Zero means "no machine has
	 * said what it runs", which the page words differently from "not
	 * installed anywhere".
	 */
	reporting_machines: number;
	/** Null on the same terms as PluginHealth's `timing`. */
	timing: PluginTimingDetail | null;
	/**
	 * How the plugin judged work (ONL-374), only for a plugin in
	 * QUALITY_PLUGINS: absent for every other, so the page can tell "this
	 * plugin isn't covered" from "quality is off". Null when no session in the
	 * window carried a row of it, which the page reads as needing `onlooker
	 * quality on`. Never weeks of zeros in its place.
	 */
	quality?: PluginQuality | null;
}

/**
 * One week's quality counts for one plugin (ONL-374). Counts only, like
 * TimingWeek: the web reads medians and rates from them with
 * @onlooker/plugin-health, so a wording or rule change needs no API deploy.
 */
export interface QualityWeek {
	week_start: string;
	/** Sessions in the week with at least one of this plugin's rows. */
	sessions: number;
	/**
	 * Each metric over those sessions: summed, except the three in
	 * QUALITY_EXTREMES. Zero counts are left out, so a week with no sessions
	 * is `{}`.
	 */
	counts: QualityCounts;
}

export interface PluginQuality {
	/** The window's twelve weeks, oldest first, every one present. */
	weeks: QualityWeek[];
}

/**
 * The metrics a week takes the extreme of rather than the sum. A week's
 * longest run is the longest of its sessions', not their total, and its
 * threshold band runs from the lowest line any run used to the highest.
 * Every other metric is a count, and counts add.
 */
export const QUALITY_EXTREMES: Partial<Record<QualityMetric, "max" | "min">> = {
	"tribunal.iterations.max": "max",
	"tribunal.threshold.min": "min",
	"tribunal.threshold.max": "max",
};

/** How many of the slowest sessions the detail read lists. */
export const SLOWEST_RUNS = 4;

/**
 * Each session's successful runs per plugin, summed across run kinds in SQL.
 * Driven from session_summaries, whose (user_id, started_at) index finds the
 * window, so the timing rows are reached by their session index. Exported for
 * the query-plan test, as WINDOW_SQL is.
 */
export const TIMING_SQL = `SELECT t.machine_id, t.session_id,
	substr(t.kind, 1, instr(t.kind, '.') - 1) AS plugin,
	SUM(t.runs) AS runs, SUM(t.sum_ms) AS sum_ms,
	MIN(t.min_ms) AS min_ms, MAX(t.max_ms) AS max_ms,
	${Array.from({ length: BUCKETS }, (_, i) => `SUM(t.b${i}) AS b${i}`).join(", ")}
	FROM session_summaries s
	JOIN session_plugin_timing t
	  ON t.machine_id = s.machine_id AND t.session_id = s.session_id
	WHERE s.user_id = ? AND s.started_at >= ?
	  AND t.user_id = ? AND t.outcome = 'ok'
	GROUP BY t.machine_id, t.session_id, plugin`;

/**
 * Each session's quality rows for one plugin (ONL-374), its metrics being the
 * ones named `${plugin}.…`. Driven from session_summaries for the reason
 * TIMING_SQL is, so the rows are reached by session_quality_session_idx and
 * scoped by user twice over. Weeks are placed in the reader's zone by place(),
 * as the failure and timing weeks are, so this returns rows, not sums.
 * Exported for the query-plan test.
 */
export const QUALITY_SQL = `SELECT q.machine_id, q.session_id, q.metric, q.value
	FROM session_summaries s
	JOIN session_quality q
	  ON q.machine_id = s.machine_id AND q.session_id = s.session_id
	WHERE s.user_id = ? AND s.started_at >= ?
	  AND q.user_id = ?
	  AND substr(q.metric, 1, instr(q.metric, '.') - 1) = ?`;

interface QualityRow {
	machine_id: string;
	session_id: string;
	metric: string;
	value: number;
}

interface TimingRow {
	machine_id: string;
	session_id: string;
	plugin: string;
	runs: number;
	sum_ms: number;
	min_ms: number | null;
	max_ms: number | null;
	[bucket: `b${number}`]: number;
}

/**
 * Exported for the query-plan test, which explains this read rather than a
 * retyped copy of it.
 */
export const WINDOW_SQL = `SELECT machine_id, session_id, started_at,
	counts_by_prefix, counts_by_type, counts_by_project, plugins, plugin_versions
	FROM session_summaries
	WHERE user_id = ? AND started_at >= ?
	ORDER BY started_at DESC`;

/**
 * The window's reads and row handling are shared with the Gates page
 * (db/gates.ts), so both pages count the same twelve weeks and skip the same
 * bad rows.
 */
export interface WindowRow {
	machine_id: string;
	session_id: string;
	started_at: string;
	counts_by_prefix: string;
	counts_by_type: string | null;
	counts_by_project: string | null;
	plugins: string;
	plugin_versions: string | null;
}

export interface MachineRow {
	id: string;
	name: string;
	revoked_at: string | null;
	removed_at: string | null;
	inventory: string | null;
	inventory_at: string | null;
}

/**
 * What is read from a stored document. Not `InventoryLike & {...}`: an
 * intersection would type each scope as both shapes' fields at once, and the
 * narrower one is what installedOnlookerPlugins needs. This is assignable to it.
 */
interface StoredInventory {
	plugins: { id: string; scopes: StoredScope[] }[];
}

export interface Reporting {
	id: string;
	name: string;
	inventory_at: string;
	inventory: StoredInventory;
}

/** One session in the window, classified once for every plugin. */
export interface Placed {
	week: string;
	row: WindowRow;
	/** counts_by_type, parsed; empty for a CLI older than 2.12.0. */
	byType: Record<string, number>;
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

export async function readWindow(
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

export async function readMachines(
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
export function reporting(rows: MachineRow[]): Reporting[] {
	return rows.flatMap((row) => {
		if (row.revoked_at !== null || row.removed_at !== null) return [];
		if (!row.inventory || !row.inventory_at) return [];
		try {
			const parsed = JSON.parse(row.inventory) as Partial<StoredInventory>;
			if (!Array.isArray(parsed.plugins)) return [];
			// PUT /machine/inventory validates nothing inside the entries, so keep
			// the well-formed ones and drop the rest, not the whole machine.
			const plugins = (parsed.plugins as unknown[]).filter(
				(entry): entry is StoredInventory["plugins"][number] => {
					const p = entry as { id?: unknown; scopes?: unknown } | null;
					return (
						typeof p?.id === "string" &&
						Array.isArray(p.scopes) &&
						p.scopes.every((s) => typeof s === "object" && s !== null)
					);
				},
			);
			return [
				{
					id: row.id,
					name: row.name,
					inventory_at: row.inventory_at,
					inventory: { plugins },
				},
			];
		} catch {
			return [];
		}
	});
}

export function place(
	rows: WindowRow[],
	weeks: string[],
	tz: string,
): Placed[] {
	const inWindow = new Set(weeks);
	return rows.flatMap((row) => {
		// A row a machine's CLI wrote badly skips itself, the same understate-
		// don't-invent rule as reporting(): one bad session must not take down
		// every page the user has. Only the parsing is guarded; a bug in
		// weekOf or pluginTallies should surface as a 500, not an empty page.
		let started: Date;
		let prefixes: object;
		let plugins: string[];
		let byType: Record<string, number>;
		try {
			started = new Date(row.started_at);
			if (Number.isNaN(started.getTime())) return [];
			prefixes = JSON.parse(row.counts_by_prefix) as object;
			plugins = JSON.parse(row.plugins) as string[];
			byType = JSON.parse(row.counts_by_type ?? "{}") as Record<string, number>;
		} catch {
			return [];
		}
		const week = weekOf(started, tz);
		// readFrom reads up to fourteen hours early, and a clock ahead of the
		// server's can report a session after this week.
		if (!inWindow.has(week)) return [];
		const heard = new Set<string>([...Object.keys(prefixes), ...plugins]);
		const tallies = pluginTallies(byType);
		for (const name of tallies.keys()) heard.add(name);
		return [{ week, row, byType, tallies, heard }];
	});
}

/**
 * A session's projects for the failed-sessions list. An entry that isn't an
 * object with a known basis is left out rather than thrown on: the session is
 * still worth listing without it.
 */
export function projectsOf(stored: string | null): FailedSession["projects"] {
	try {
		const parsed = JSON.parse(stored ?? "{}") as Record<string, unknown>;
		return Object.entries(parsed).flatMap(([key, value]) => {
			const basis = (value as { basis?: unknown } | null)?.basis;
			return basis === "remote" || basis === "root" ? [{ key, basis }] : [];
		});
	} catch {
		return [];
	}
}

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
		if (
			typeof parsed !== "object" ||
			parsed === null ||
			Array.isArray(parsed)
		) {
			return null;
		}
		if (!Object.hasOwn(parsed, name)) return null;
		const entry = (parsed as Record<string, unknown>)[name];
		if (!Array.isArray(entry)) return null;
		const versions = entry.filter(
			(v): v is string =>
				typeof v === "string" && PLUGIN_VERSION_PATTERN.test(v),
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

function weeksFor(
	name: string,
	placed: Placed[],
	weeks: string[],
): PluginWeek[] {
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

async function readTiming(
	db: D1Database,
	userId: string,
	weeks: string[],
): Promise<TimingRow[]> {
	const { results } = await db
		.prepare(TIMING_SQL)
		.bind(userId, readFrom(weeks[0]), userId)
		.all<TimingRow>();
	return results ?? [];
}

const sessionKey = (machineId: string, sessionId: string) =>
	`${machineId}\n${sessionId}`;

/**
 * A row's runs, or null for one that can't be read as runs. Upload checked
 * every value; a stored row is checked again because it is whatever the
 * table holds, and one bad row costs its session, not the page.
 */
function bucketedOf(row: TimingRow): Bucketed | null {
	const buckets = Array.from({ length: BUCKETS }, (_, i) => row[`b${i}`] ?? 0);
	const runs = buckets.reduce((sum, n) => sum + n, 0);
	if (runs <= 0 || runs !== row.runs) return null;
	if (row.min_ms === null || row.max_ms === null) return null;
	return {
		runs,
		sum_ms: row.sum_ms,
		min_ms: row.min_ms,
		max_ms: row.max_ms,
		buckets,
	};
}

/** One plugin's timed sessions in the window, each with its place. */
interface TimedSession {
	placed: Placed;
	runs: Bucketed;
}

/**
 * Every plugin's timed sessions. A row whose session isn't placed (outside
 * the window, or a summary that didn't parse) is left out, by the rule
 * place() applies to the failure counts.
 */
function timedByPlugin(
	rows: TimingRow[],
	placed: Placed[],
): Map<string, TimedSession[]> {
	const bySession = new Map(
		placed.map((p) => [sessionKey(p.row.machine_id, p.row.session_id), p]),
	);
	const out = new Map<string, TimedSession[]>();
	for (const row of rows) {
		const session = bySession.get(sessionKey(row.machine_id, row.session_id));
		const runs = bucketedOf(row);
		if (!session || !runs) continue;
		const list = out.get(row.plugin) ?? [];
		list.push({ placed: session, runs });
		out.set(row.plugin, list);
	}
	return out;
}

/** The twelve weeks' runs, oldest first, or null with no timed session. */
function timingWeeks(
	timed: TimedSession[] | undefined,
	weeks: string[],
): TimingWeek[] | null {
	if (!timed || timed.length === 0) return null;
	const byWeek = new Map(weeks.map((week) => [week, emptyBucketed()]));
	for (const { placed, runs } of timed) {
		const week = byWeek.get(placed.week);
		if (week) byWeek.set(placed.week, merge(week, runs));
	}
	return weeks.map((week_start) => ({
		week_start,
		...(byWeek.get(week_start) ?? emptyBucketed()),
	}));
}

function timingDetail(
	name: string,
	timed: TimedSession[] | undefined,
	weeks: string[],
	names: Map<string, string>,
): PluginTimingDetail | null {
	const byWeek = timingWeeks(timed, weeks);
	if (!timed || !byWeek) return null;
	const recent = new Set(weeks.slice(-PERIOD_WEEKS));
	const current = timed.filter((t) => recent.has(t.placed.week));

	const machines = new Map<string, MachineTiming>();
	for (const { placed, runs } of current) {
		const id = placed.row.machine_id;
		const was = machines.get(id);
		const merged = merge(was ?? emptyBucketed(), runs);
		const versions = new Set([
			...(was?.versions ?? []),
			...(versionsOf(placed.row.plugin_versions, name) ?? []),
		]);
		machines.set(id, {
			...merged,
			machine_id: id,
			machine_name: names.get(id) ?? id,
			versions: [...versions].sort((a, b) => compareVersions(b, a)),
		});
	}

	const slowest = [...current]
		.sort(
			(a, b) =>
				b.runs.max_ms - a.runs.max_ms ||
				b.placed.row.started_at.localeCompare(a.placed.row.started_at),
		)
		.slice(0, SLOWEST_RUNS)
		.map(({ placed: { row }, runs }) => ({
			machine_id: row.machine_id,
			session_id: row.session_id,
			started_at: row.started_at,
			machine_name: names.get(row.machine_id) ?? row.machine_id,
			projects: projectsOf(row.counts_by_project),
			max_ms: runs.max_ms,
		}));

	return {
		weeks: byWeek,
		machines: [...machines.values()].sort(
			(a, b) => b.runs - a.runs || byName(a.machine_name, b.machine_name),
		),
		slowest,
	};
}

async function readQuality(
	db: D1Database,
	userId: string,
	name: string,
	weeks: string[],
): Promise<QualityRow[]> {
	const { results } = await db
		.prepare(QUALITY_SQL)
		.bind(userId, readFrom(weeks[0]), userId, name)
		.all<QualityRow>();
	return results ?? [];
}

/**
 * One plugin's quality by week, or null when no placed session carried a
 * row of it. A row whose session isn't placed (outside the window, or a
 * summary that didn't parse) is left out, by the rule timedByPlugin applies.
 * A row that isn't a known metric with a positive integer count is left out
 * too: upload checked it, and it is checked again because a stored row is
 * whatever the table holds, and one bad row must not cost the page.
 */
function qualityWeeks(
	rows: QualityRow[],
	placed: Placed[],
	weeks: string[],
): PluginQuality | null {
	const bySession = new Map(
		placed.map((p) => [sessionKey(p.row.machine_id, p.row.session_id), p]),
	);
	const byWeek = new Map(
		weeks.map((week_start) => [
			week_start,
			{ sessions: new Set<string>(), counts: {} as QualityCounts },
		]),
	);
	let any = false;
	for (const row of rows) {
		const key = sessionKey(row.machine_id, row.session_id);
		const week = byWeek.get(bySession.get(key)?.week ?? "");
		if (!week || !isQualityMetric(row.metric)) continue;
		if (!Number.isSafeInteger(row.value) || row.value < 1) continue;
		any = true;
		week.sessions.add(key);
		const was = week.counts[row.metric];
		const rule = QUALITY_EXTREMES[row.metric];
		week.counts[row.metric] =
			was === undefined
				? row.value
				: rule === "max"
					? Math.max(was, row.value)
					: rule === "min"
						? Math.min(was, row.value)
						: was + row.value;
	}
	if (!any) return null;
	return {
		weeks: weeks.map((week_start) => {
			const week = byWeek.get(week_start);
			return {
				week_start,
				sessions: week?.sessions.size ?? 0,
				counts: week?.counts ?? {},
			};
		}),
	};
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
	const [rows, machineRows, timingRows] = await Promise.all([
		readWindow(db, userId, weeks),
		readMachines(db, userId),
		readTiming(db, userId, weeks),
	]);
	const placed = place(rows, weeks, at.tz);
	const timed = timedByPlugin(timingRows, placed);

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
				timing: timingWeeks(timed.get(name), weeks),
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
	// Quality is read only for the plugins it covers (ONL-374): any other
	// name has no rows to find, and its detail carries no `quality` at all.
	const covered = QUALITY_PLUGINS.has(name);
	const [rows, machineRows, timingRows, qualityRows] = await Promise.all([
		readWindow(db, userId, weeks),
		readMachines(db, userId),
		readTiming(db, userId, weeks),
		covered ? readQuality(db, userId, name, weeks) : [],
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
			projects: projectsOf(row.counts_by_project),
			versions: versionsOf(row.plugin_versions, name),
		}));

	return {
		name,
		window: { start: weeks[0], weeks: weeks.length },
		weeks: weeksFor(name, placed, weeks),
		failed_sessions,
		versions: versionCounts(name, placed),
		machines,
		reporting_machines: live.length,
		timing: timingDetail(
			name,
			timedByPlugin(timingRows, placed).get(name),
			weeks,
			names,
		),
		...(covered ? { quality: qualityWeeks(qualityRows, placed, weeks) } : {}),
	};
}
