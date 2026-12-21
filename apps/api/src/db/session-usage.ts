import type { D1Database } from "@cloudflare/workers-types";
import { session_usage } from "@onlooker/db";
import { and, eq } from "drizzle-orm";
import {
	type Cost,
	costOf,
	modelOf,
	type SessionUsage,
	USAGE_CATEGORIES,
	type UsageCounts,
} from "../pricing.js";
import { dayOf } from "../utils/weeks.js";
import type { client } from "./client.js";
import { gitColumn, parseGit } from "./session-git.js";
import {
	type OverheadRow,
	overheadColumn,
	parseOverhead,
	type SpendOverhead,
	spendOverhead,
} from "./session-overhead.js";
import {
	parseSubagents,
	type SpendSubagents,
	spendSubagents,
	subagentsColumn,
	subagentUsageColumn,
} from "./session-subagents.js";
import {
	type ProjectCount,
	type ProjectFilter,
	projectFilterClause,
} from "./session-summaries.js";
import {
	type EfficiencyRow,
	type SpendEfficiency,
	spendEfficiency,
} from "./spend-efficiency.js";

/**
 * A session's token counts (ONL-343): stored, validated, cleared, and summed
 * for the Spend page and the Projects page. Prices are applied by
 * ../pricing.ts on the way out; nothing here stores a dollar.
 *
 * See docs/superpowers/specs/2026-12-12-estimated-spend-design.md.
 */

/** Keys one session may carry. The CLI's own cap; more came from elsewhere. */
export const MAX_USAGE_KEYS = 32;

/** The largest count one category may hold for one session. */
export const MAX_TOKENS = 1_000_000_000_000;

/**
 * A model id as transcripts name it, optionally with a variant: sorted,
 * distinct flags joined by `+`. `unknown` is the CLI's key for a request
 * that named no model.
 */
const USAGE_KEY_PATTERN =
	/^[a-z0-9][a-z0-9._-]{0,63}(?:@(?:fast|long|other|us)(?:\+(?:fast|long|other|us))*)?$/;

/** Split a usage key into the two columns it is stored in. */
export function splitUsageKey(key: string): { model: string; variant: string } {
	const at = key.indexOf("@");
	return at === -1
		? { model: key, variant: "" }
		: { model: key.slice(0, at), variant: key.slice(at + 1) };
}

function isCanonicalKey(key: string): boolean {
	if (!USAGE_KEY_PATTERN.test(key)) return false;
	const { variant } = splitUsageKey(key);
	if (variant === "") return true;
	// Sorted and distinct, so one request's variant has one spelling and
	// can't land in two rows under the primary key.
	const flags = variant.split("+");
	return flags.every((flag, i) => i === 0 || flags[i - 1] < flag);
}

function isCount(value: unknown): boolean {
	return (
		Number.isSafeInteger(value) &&
		(value as number) >= 0 &&
		(value as number) <= MAX_TOKENS
	);
}

/**
 * Whether `usage` is absent, null, or a map of at most MAX_USAGE_KEYS
 * canonical keys to exactly the five categories, each a whole number from 0
 * to MAX_TOKENS. Absent keeps what's stored; null clears it.
 */
export function isValidUsage(value: unknown): boolean {
	if (value === undefined || value === null) return true;
	if (typeof value !== "object" || Array.isArray(value)) return false;
	const entries = Object.entries(value as Record<string, unknown>);
	return (
		entries.length <= MAX_USAGE_KEYS &&
		entries.every(([key, counts]) => {
			if (!isCanonicalKey(key)) return false;
			if (typeof counts !== "object" || counts === null) return false;
			const fields = Object.keys(counts);
			return (
				fields.length === USAGE_CATEGORIES.length &&
				USAGE_CATEGORIES.every((category) =>
					isCount((counts as Record<string, unknown>)[category]),
				)
			);
		})
	);
}

/**
 * The statements that make one session's stored usage `usage`: every row
 * removed, then one insert per key. Replaced whole, like session_projects,
 * because a key can drop out between reports. Empty for absent, which keeps
 * what's stored.
 */
export function usageStatements(
	drizzle: ReturnType<typeof client>,
	userId: string,
	machineId: string,
	sessionId: string,
	usage: SessionUsage | null | undefined,
) {
	if (usage === undefined) return [];
	const clear = drizzle
		.delete(session_usage)
		.where(
			and(
				eq(session_usage.machine_id, machineId),
				eq(session_usage.session_id, sessionId),
			),
		);
	// One insert per key: ten parameters a row would cross D1's 100 at ten
	// keys in one statement.
	const inserts = Object.entries(usage ?? {}).map(([key, counts]) =>
		drizzle.insert(session_usage).values({
			user_id: userId,
			machine_id: machineId,
			session_id: sessionId,
			...splitUsageKey(key),
			...pick(counts),
		}),
	);
	return [clear, ...inserts];
}

function pick(counts: UsageCounts): UsageCounts {
	return Object.fromEntries(
		USAGE_CATEGORIES.map((category) => [category, counts[category]]),
	) as UsageCounts;
}

/**
 * Clear every count one machine sent, and say how many sessions had some.
 *
 * What `onlooker usage off` asks for. A null on a summary reaches only the
 * sessions a sync resends, the last 7 days, and counts are kept as long as
 * their session, 180 days; this reaches every one.
 */
export async function clearSessionUsage(
	db: D1Database,
	userId: string,
	machineId: string,
): Promise<number> {
	const [counted] = await db.batch<{ sessions: number }>([
		db
			.prepare(
				`SELECT COUNT(DISTINCT session_id) AS sessions FROM session_usage
				 WHERE user_id = ? AND machine_id = ?`,
			)
			.bind(userId, machineId),
		db
			.prepare("DELETE FROM session_usage WHERE user_id = ? AND machine_id = ?")
			.bind(userId, machineId),
	]);
	return counted.results?.[0]?.sessions ?? 0;
}

/**
 * A column expression for a session's usage as one JSON object, for a query
 * over session_summaries aliased `alias`. A correlated read through
 * session_usage_session_idx, so a page of sessions costs one index lookup
 * each and no bound parameters.
 */
export function usageColumn(alias: string): string {
	return `(SELECT json_group_object(
			CASE u.variant WHEN '' THEN u.model ELSE u.model || '@' || u.variant END,
			json_object('input', u.input, 'cache_write_5m', u.cache_write_5m,
			            'cache_write_1h', u.cache_write_1h, 'cache_read', u.cache_read,
			            'output', u.output))
		FROM session_usage u
		WHERE u.machine_id = ${alias}.machine_id AND u.session_id = ${alias}.session_id)`;
}

/**
 * A session's usage as the browser reads it, from usageColumn's text: null
 * when it has none on record, which is not the same as zero.
 */
export function parseUsage(
	text: string | null | undefined,
): SessionUsage | null {
	if (!text) return null;
	const usage = JSON.parse(text) as SessionUsage;
	return Object.keys(usage).length === 0 ? null : usage;
}

/** Usage and its estimated cost, or both null when there is no usage. */
export function withCost(usage: SessionUsage | null): {
	usage: SessionUsage | null;
	cost: Cost | null;
} {
	return { usage, cost: usage === null ? null : costOf(usage) };
}

// ---------------------------------------------------------------------------
// The Spend page
// ---------------------------------------------------------------------------

/** The periods the Spend page offers. */
export const SPEND_PERIODS = [7, 30, 180] as const;
export type SpendPeriod = (typeof SPEND_PERIODS)[number];

/** How many of the costliest sessions the page lists. */
export const TOP_SESSIONS = 5;

const DAY_MS = 24 * 60 * 60 * 1000;

function zero(): UsageCounts {
	return {
		input: 0,
		cache_write_5m: 0,
		cache_write_1h: 0,
		cache_read: 0,
		output: 0,
	};
}

function add(into: UsageCounts, counts: UsageCounts, share = 1): void {
	for (const category of USAGE_CATEGORIES) {
		into[category] += counts[category] * share;
	}
}

function totalTokens(counts: UsageCounts): number {
	return USAGE_CATEGORIES.reduce((sum, category) => sum + counts[category], 0);
}

function rounded(counts: UsageCounts): UsageCounts {
	return Object.fromEntries(
		USAGE_CATEGORIES.map((category) => [
			category,
			Math.round(counts[category]),
		]),
	) as UsageCounts;
}

/** A session's usage, scaled by `share`. */
function scaled(usage: SessionUsage, share: number): SessionUsage {
	return Object.fromEntries(
		Object.entries(usage).map(([key, counts]) => {
			const part = zero();
			add(part, counts, share);
			return [key, part];
		}),
	);
}

export interface SpendDay {
	/** The local calendar date, "2026-12-09". */
	date: string;
	usd: number;
	sessions: number;
}

export interface SpendRepository {
	/** Null for the share of sessions no repository was attributable to. */
	project_key: string | null;
	basis: "remote" | "root" | null;
	/** The machine a root key belongs to; null otherwise. */
	machine_id: string | null;
	sessions: number;
	tokens: number;
	usd: number;
}

export interface SpendModel {
	model: string;
	tokens: number;
	/** Null when some of this model's tokens have no price. */
	usd: number | null;
	/** Tokens of this model with no price, and so out of every total. */
	unpriced_tokens: number;
}

export interface SpendSession {
	machine_id: string;
	session_id: string;
	started_at: string;
	title: string | null;
	tokens: number;
	usd: number;
}

export interface Spend {
	days: SpendPeriod;
	/** The first and last local dates of the period, inclusive. */
	from: string;
	to: string;
	prices_as_of: string;
	/** Sessions started in the period, under the filters. */
	sessions_in_period: number;
	/** Of those, the ones with usage on record. */
	sessions_with_usage: number;
	/** Of those, the ones with any tokens of a model that has no price. */
	sessions_with_unpriced: number;
	/** Priced usage only. */
	usd: number;
	/** Every token with usage on record, priced or not, by category. */
	tokens: UsageCounts;
	/** Every date in the period, oldest first, including empty ones. */
	by_day: SpendDay[];
	by_repository: SpendRepository[];
	by_model: SpendModel[];
	top_sessions: SpendSession[];
	unpriced_models: string[];
	/**
	 * What the same sessions' plugins spent on their own model calls
	 * (ONL-376), apart from everything above: no figure above includes it.
	 */
	overhead: SpendOverhead;
	/** Sums for cost per commit and per prompt, and the cache (ONL-377). */
	efficiency: SpendEfficiency;
	/**
	 * What the same sessions' subagents used (ONL-382). Already inside every
	 * figure above: a breakdown of it, never added to it.
	 */
	subagents: SpendSubagents;
}

interface SpendSessionRow {
	machine_id: string;
	session_id: string;
	started_at: string;
	title: string | null;
	event_count: number;
	counts_by_project: string | null;
	usage: string | null;
	overhead: string | null;
	prompts: number;
	subordinate: number | null;
	git: string | null;
	subagents: string | null;
	subagent_usage: string | null;
}

/**
 * What a user's sessions in one period would cost at list prices, broken down
 * the ways the Spend page shows it.
 *
 * One query reads the period's sessions with their usage folded per session
 * by usageColumn, through session_summaries_user_started_idx and then
 * session_usage_session_idx: one account's rows, never another's, and never
 * every session paged into the browser. The rest is arithmetic on those rows
 * here, because a day is the reader's local day, a repository's share is a
 * ratio of event counts, and a price comes from ../pricing.ts.
 *
 * The period is the `days` local dates ending today, in `tz`. Its lower
 * bound is read 14 hours early, as readFrom does for weeks, and anything
 * before the first date is dropped.
 */
export async function readSpend(
	db: D1Database,
	userId: string,
	opts: {
		days: SpendPeriod;
		tz: string;
		now?: Date;
		machineId?: string | null;
		projects?: ProjectFilter[];
	},
): Promise<Omit<Spend, "prices_as_of">> {
	const now = opts.now ?? new Date();
	const to = dayOf(now, opts.tz);
	const toMs = Date.parse(`${to}T00:00:00Z`);
	const dates = Array.from({ length: opts.days }, (_, i) =>
		new Date(toMs - (opts.days - 1 - i) * DAY_MS).toISOString().slice(0, 10),
	);
	const from = dates[0];
	const readFrom = new Date(
		Date.parse(`${from}T00:00:00Z`) - 14 * 3_600_000,
	).toISOString();

	const binds: unknown[] = [userId, readFrom];
	let where = "s.user_id = ? AND s.started_at >= ?";
	if (opts.machineId) {
		where += " AND s.machine_id = ?";
		binds.push(opts.machineId);
	}
	if (opts.projects && opts.projects.length > 0) {
		// The clause's own columns are unqualified; with one table in FROM
		// they are s's, and inside its subquery session_projects'.
		const clause = projectFilterClause(userId, opts.projects);
		where += ` AND ${clause.sql}`;
		binds.push(...clause.binds);
	}

	const { results } = await db
		.prepare(
			`SELECT s.machine_id, s.session_id, s.started_at, s.title,
			        s.event_count, s.counts_by_project, ${usageColumn("s")} AS usage,
			        ${overheadColumn("s")} AS overhead,
			        s.prompts, s.subordinate, ${gitColumn("s")} AS git,
			        ${subagentsColumn("s")} AS subagents,
			        ${subagentUsageColumn("s")} AS subagent_usage
			   FROM session_summaries s
			  WHERE ${where}`,
		)
		.bind(...binds)
		.all<SpendSessionRow>();

	const inPeriod = (results ?? []).filter(
		(row) => dayOf(new Date(row.started_at), opts.tz) >= from,
	);

	const byDate = new Map(
		dates.map((date) => [date, { date, usd: 0, sessions: 0 }]),
	);
	const repos = new Map<string, SpendRepository>();
	const models = new Map<string, { usage: SessionUsage }>();
	const tokens = zero();
	const all: SessionUsage = {};
	const sessions: SpendSession[] = [];
	let withUnpriced = 0;
	// ONL-376. Every session's overhead, with or without usage: a machine
	// may send either alone. Summed apart, and never into the figures here.
	const overheads: { usage: SessionUsage | null; overhead: OverheadRow[] }[] =
		[];
	// ONL-377. Every session in the period: one without usage is counted as
	// left out, never as $0.
	const efficiencyRows: EfficiencyRow[] = [];
	// ONL-382. Every session's subagents, with or without usage, for the
	// paired share, as for overhead.
	const subagentRows: {
		usage: SessionUsage | null;
		subagents: ReturnType<typeof parseSubagents>;
	}[] = [];

	for (const row of inPeriod) {
		const usage = parseUsage(row.usage);
		overheads.push({ usage, overhead: parseOverhead(row.overhead) });
		subagentRows.push({
			usage,
			subagents: parseSubagents(row.subagents, row.subagent_usage),
		});
		const git = parseGit(row.git, row.machine_id);
		efficiencyRows.push({
			machine_id: row.machine_id,
			usage,
			prompts: row.prompts,
			subordinate: row.subordinate,
			has_git: git !== null,
			git_project: git?.project_key ?? null,
			commits_during: git?.commits_during ?? null,
		});
		if (usage === null) continue;
		const cost = costOf(usage);
		const sessionTokens = Object.values(usage).reduce(
			(sum, counts) => sum + totalTokens(counts),
			0,
		);
		if (cost.unpriced.length > 0) withUnpriced += 1;

		for (const [key, counts] of Object.entries(usage)) {
			add(tokens, counts);
			all[key] ??= zero();
			add(all[key], counts);
			const model = modelOf(key);
			const entry = models.get(model) ?? { usage: {} };
			entry.usage[key] ??= zero();
			add(entry.usage[key], counts);
			models.set(model, entry);
		}

		const day = byDate.get(dayOf(new Date(row.started_at), opts.tz));
		if (day) {
			day.usd += cost.usd;
			day.sessions += 1;
		}

		for (const share of attribute(row)) {
			const id = `${share.machine_id ?? ""}\n${share.project_key ?? ""}`;
			const repo = repos.get(id) ?? {
				project_key: share.project_key,
				basis: share.basis,
				machine_id: share.machine_id,
				sessions: 0,
				tokens: 0,
				usd: 0,
			};
			repo.sessions += 1;
			repo.tokens += sessionTokens * share.share;
			repo.usd += costOf(scaled(usage, share.share)).usd;
			repos.set(id, repo);
		}

		sessions.push({
			machine_id: row.machine_id,
			session_id: row.session_id,
			started_at: row.started_at,
			title: row.title,
			tokens: sessionTokens,
			usd: cost.usd,
		});
	}

	const total = costOf(all);
	return {
		days: opts.days,
		from,
		to,
		sessions_in_period: inPeriod.length,
		sessions_with_usage: sessions.length,
		sessions_with_unpriced: withUnpriced,
		usd: total.usd,
		tokens: rounded(tokens),
		by_day: [...byDate.values()],
		by_repository: [...repos.values()]
			.map((repo) => ({ ...repo, tokens: Math.round(repo.tokens) }))
			.sort((a, b) => b.usd - a.usd || b.tokens - a.tokens),
		by_model: [...models.entries()]
			.map(([model, { usage }]) => {
				const cost = costOf(usage);
				const unpricedTokens = cost.unpriced.reduce(
					(sum, key) => sum + totalTokens(usage[key]),
					0,
				);
				return {
					model,
					tokens: Object.values(usage).reduce(
						(sum, counts) => sum + totalTokens(counts),
						0,
					),
					usd: unpricedTokens > 0 ? null : cost.usd,
					unpriced_tokens: unpricedTokens,
				};
			})
			.sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1) || b.tokens - a.tokens),
		top_sessions: sessions
			.filter((session) => session.usd > 0)
			.sort((a, b) => b.usd - a.usd)
			.slice(0, TOP_SESSIONS),
		unpriced_models: total.unpriced,
		overhead: spendOverhead(overheads),
		efficiency: spendEfficiency(efficiencyRows, opts.projects),
		subagents: spendSubagents(subagentRows),
	};
}

/**
 * How one session's cost is split across repositories: each one's share of
 * the session's events, and the rest - events no repository was attributable
 * to, or a session that touched none - to "No repository". The shares sum to
 * one, so the per-repository figures add up to the total.
 */
export function attribute(row: {
	machine_id: string;
	event_count: number;
	counts_by_project: string | null;
}): Array<{
	project_key: string | null;
	basis: "remote" | "root" | null;
	machine_id: string | null;
	share: number;
}> {
	const projects = Object.entries(
		JSON.parse(row.counts_by_project ?? "{}") as Record<string, ProjectCount>,
	);
	const total = Math.max(
		row.event_count,
		projects.reduce((sum, [, count]) => sum + count.event_count, 0),
	);
	if (total === 0 || projects.length === 0) {
		return [{ project_key: null, basis: null, machine_id: null, share: 1 }];
	}
	const shares = projects.map(([key, count]) => ({
		project_key: key,
		basis: count.basis,
		// A root key hashes a local path, so it names a repository only on its
		// own machine; a remote key is the same repository everywhere.
		machine_id: count.basis === "root" ? row.machine_id : null,
		share: count.event_count / total,
	}));
	const rest = 1 - shares.reduce((sum, s) => sum + s.share, 0);
	// Below a rounding error is no share at all.
	return rest > 1e-9
		? [
				...shares,
				{ project_key: null, basis: null, machine_id: null, share: rest },
			]
		: shares;
}

// ---------------------------------------------------------------------------
// The Projects page
// ---------------------------------------------------------------------------

export interface ProjectCost {
	/** Sessions in this project with usage on record. */
	sessions_with_usage: number;
	/** Priced usage only, split by event share. */
	usd: number;
	/** Whether any of its usage has no price, and so is left out of `usd`. */
	has_unpriced: boolean;
}

/**
 * Each project's estimated cost over every session on record, split by event
 * share exactly as readSpend splits it. Summed in the database: the counts are
 * weighted by each project's share of its session's events and grouped by
 * (project, model, variant), so only that handful of rows comes back to be
 * priced.
 *
 * Keyed like listProjects' rows: `${machine_id ?? ""}\n${project_key}`.
 */
export async function readProjectCosts(
	db: D1Database,
	userId: string,
): Promise<Map<string, ProjectCost>> {
	const share = `(p.event_count * 1.0 / MAX(s.event_count, 1))`;
	const { results } = await db
		.prepare(
			`SELECT p.project_key,
			        CASE p.basis WHEN 'root' THEN p.machine_id END AS machine_id,
			        u.model, u.variant,
			        SUM(u.input * ${share}) AS input,
			        SUM(u.cache_write_5m * ${share}) AS cache_write_5m,
			        SUM(u.cache_write_1h * ${share}) AS cache_write_1h,
			        SUM(u.cache_read * ${share}) AS cache_read,
			        SUM(u.output * ${share}) AS output
			   FROM session_projects p
			   JOIN session_summaries s
			     ON s.machine_id = p.machine_id AND s.session_id = p.session_id
			   JOIN session_usage u
			     ON u.machine_id = p.machine_id AND u.session_id = p.session_id
			  WHERE p.user_id = ?
			  GROUP BY p.project_key, CASE p.basis WHEN 'root' THEN p.machine_id END,
			           u.model, u.variant`,
		)
		.bind(userId)
		.all<
			UsageCounts & {
				project_key: string;
				machine_id: string | null;
				model: string;
				variant: string;
			}
		>();

	const usageBy = new Map<string, SessionUsage>();
	for (const row of results ?? []) {
		const id = `${row.machine_id ?? ""}\n${row.project_key}`;
		const usage = usageBy.get(id) ?? {};
		const key = row.variant === "" ? row.model : `${row.model}@${row.variant}`;
		usage[key] = pick(row);
		usageBy.set(id, usage);
	}

	// Counted apart: the sums above are grouped by (model, variant) too, so
	// no one row of them knows how many sessions its project had.
	const sessionsBy = new Map<string, number>();
	const { results: counted } = await db
		.prepare(
			`SELECT p.project_key,
			        CASE p.basis WHEN 'root' THEN p.machine_id END AS machine_id,
			        COUNT(*) AS sessions
			   FROM session_projects p
			  WHERE p.user_id = ?
			    AND EXISTS (SELECT 1 FROM session_usage u
			                 WHERE u.machine_id = p.machine_id
			                   AND u.session_id = p.session_id)
			  GROUP BY p.project_key, CASE p.basis WHEN 'root' THEN p.machine_id END`,
		)
		.bind(userId)
		.all<{
			project_key: string;
			machine_id: string | null;
			sessions: number;
		}>();
	for (const row of counted ?? []) {
		sessionsBy.set(`${row.machine_id ?? ""}\n${row.project_key}`, row.sessions);
	}

	const costs = new Map<string, ProjectCost>();
	for (const [id, usage] of usageBy) {
		const cost = costOf(usage);
		costs.set(id, {
			sessions_with_usage: sessionsBy.get(id) ?? 0,
			usd: cost.usd,
			has_unpriced: cost.unpriced.length > 0,
		});
	}
	return costs;
}
