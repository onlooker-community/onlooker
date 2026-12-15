/**
 * Who started the sessions, for the Sessions page's "By starter" view
 * (ONL-364): time a person started against time another session or a script
 * started, in total, by week, by repository and by machine.
 *
 * Only what `subordinate` says. It is a boolean with no parent id, so nothing
 * here knows which session started which, or how deep a chain went. A null
 * starter, from a CLI too old to say, is counted as unknown and kept out of
 * every total, share and row: unknown is not "started by you".
 *
 * Pure, like timeRollup.ts, and clipped to the period the same way: see
 * periodSpan.ts. Sessions can run at once, so the times here can add up to
 * more than the clock.
 */

import type { LabelMap } from "../api/labelsApi";
import type { SessionSummary } from "../api/sessionsApi";
import { periodStart, spanInPeriod } from "./periodSpan";
import { projectName } from "./projectEntries";

export interface StarterSide {
	sessions: number;
	ms: number;
}

export interface StarterTotals {
	you: StarterSide;
	agent: StarterSide;
	/** Sessions in the period whose starter is unknown. In no total. */
	unknown: number;
}

export interface StarterWeek {
	/** Local midnight on a Monday, or the period's own start for the first. */
	start: Date;
	you: StarterSide;
	agent: StarterSide;
}

export interface StarterRow {
	/** The repository's name or the machine's id: what the row is grouped by. */
	key: string;
	/** The repository's name, or null for sessions in no repository. */
	name: string | null;
	/** Where the repository's page is, or null with no repository. */
	link: { key: string; machineId: string | null } | null;
	you: StarterSide;
	agent: StarterSide;
}

export interface StarterRollup extends StarterTotals {
	weeks: StarterWeek[];
	/** Most time first; sessions in no repository last. */
	repositories: StarterRow[];
	/** Most time first. */
	machines: StarterRow[];
}

/** Which side `subordinate` puts a session on, or null when it doesn't say. */
function sideOf(session: SessionSummary): "you" | "agent" | null {
	if (session.subordinate === true) return "agent";
	if (session.subordinate === false) return "you";
	return null;
}

const empty = (): StarterSide => ({ sessions: 0, ms: 0 });

/**
 * Sessions by who started them, over the part of each inside [from, to]. The
 * By time view's "Who started them" reads this too.
 */
export function starterTotals(
	sessions: SessionSummary[],
	from: number,
	to: number,
): StarterTotals {
	const totals: StarterTotals = { you: empty(), agent: empty(), unknown: 0 };
	for (const session of sessions) {
		const inside = spanInPeriod(session, from, to);
		if (!inside) continue;
		const side = sideOf(session);
		if (side === null) {
			totals.unknown += 1;
			continue;
		}
		totals[side].sessions += 1;
		totals[side].ms += inside[1] - inside[0];
	}
	return totals;
}

/**
 * Agent time over agent and your time, 0 to 1. Null when no time's starter
 * is known: there is no share to state, and 0 would claim one.
 */
export function agentShare(split: {
	you: StarterSide;
	agent: StarterSide;
}): number | null {
	const total = split.you.ms + split.agent.ms;
	return total > 0 ? split.agent.ms / total : null;
}

/**
 * "30%", rounded to a whole number. A share that rounds to an end without
 * being there says so, "less than 1%" or "more than 99%", rather than 0% or
 * 100% when some time is on the other side.
 */
export function shareLabel(fraction: number): string {
	if (fraction <= 0) return "0%";
	if (fraction >= 1) return "100%";
	if (fraction < 0.01) return "less than 1%";
	if (fraction > 0.99) return "more than 99%";
	return `${Math.round(fraction * 100)}%`;
}

/** Local midnight on the Monday after `day`. */
function nextMonday(day: Date): Date {
	// getDay() is 0 for Sunday: Sunday is one day from Monday, Monday seven.
	const ahead = (8 - day.getDay()) % 7 || 7;
	return new Date(day.getFullYear(), day.getMonth(), day.getDate() + ahead);
}

/**
 * The repository a session counts under: the one holding most of its
 * events, so each session lands in exactly one row and the rows add up to
 * the totals. Ties go to the lower key, so the answer doesn't depend on the
 * order the API sent them in. Null with no repository at all.
 */
function primaryRepository(
	session: SessionSummary,
): { key: string; machineId: string | null } | null {
	let best: { key: string; count: number; machineId: string | null } | null =
		null;
	for (const [key, { basis, event_count }] of Object.entries(
		session.counts_by_project,
	)) {
		if (
			!best ||
			event_count > best.count ||
			(event_count === best.count && key < best.key)
		) {
			best = {
				key,
				count: event_count,
				machineId: basis === "root" ? session.machine_id : null,
			};
		}
	}
	return best ? { key: best.key, machineId: best.machineId } : null;
}

interface Group {
	row: StarterRow;
	/** Time per repository key, so the link goes to the one most in the row. */
	links: Map<string, { link: NonNullable<StarterRow["link"]>; ms: number }>;
}

function byTime(a: StarterRow, b: StarterRow): number {
	const diff = b.you.ms + b.agent.ms - (a.you.ms + a.agent.ms);
	return diff !== 0 ? diff : a.key.localeCompare(b.key);
}

export function rollupStarters(
	sessions: SessionSummary[],
	now: Date,
	days: number,
	labels: LabelMap,
): StarterRollup {
	const start = periodStart(now, days);
	const from = start.getTime();
	const to = now.getTime();

	const weeks: StarterWeek[] = [];
	for (let at = start; at.getTime() < to; at = nextMonday(at)) {
		weeks.push({ start: at, you: empty(), agent: empty() });
	}
	const weekEnd = (i: number) =>
		i + 1 < weeks.length ? weeks[i + 1].start.getTime() : to;

	const totals = starterTotals(sessions, from, to);
	const repositories = new Map<string, Group>();
	const machines = new Map<string, Group>();

	const add = (
		groups: Map<string, Group>,
		key: string,
		name: string | null,
		side: "you" | "agent",
		ms: number,
		link: StarterRow["link"],
	) => {
		let group = groups.get(key);
		if (!group) {
			group = {
				row: { key, name, link: null, you: empty(), agent: empty() },
				links: new Map(),
			};
			groups.set(key, group);
		}
		group.row[side].sessions += 1;
		group.row[side].ms += ms;
		if (link) {
			const id = `${link.machineId ?? ""}:${link.key}`;
			const seen = group.links.get(id) ?? { link, ms: 0 };
			seen.ms += ms;
			group.links.set(id, seen);
		}
	};

	for (const session of sessions) {
		const inside = spanInPeriod(session, from, to);
		const side = sideOf(session);
		if (!inside || side === null) continue;
		const ms = inside[1] - inside[0];

		weeks.forEach((week, i) => {
			const overlap =
				Math.min(inside[1], weekEnd(i)) -
				Math.max(inside[0], week.start.getTime());
			if (overlap <= 0) return;
			week[side].sessions += 1;
			week[side].ms += overlap;
		});

		const repository = primaryRepository(session);
		if (repository) {
			const name = projectName(repository.key, repository.machineId, labels);
			add(repositories, name, name, side, ms, repository);
		} else {
			// Not a name a repository could have, so it can't merge with one.
			add(repositories, "\0none", null, side, ms, null);
		}
		add(machines, session.machine_id, session.machine_id, side, ms, null);
	}

	const rows = (groups: Map<string, Group>) =>
		[...groups.values()].map(({ row, links }) => {
			let best: { link: NonNullable<StarterRow["link"]>; ms: number } | null =
				null;
			for (const seen of links.values()) {
				if (!best || seen.ms > best.ms) best = seen;
			}
			return { ...row, link: best?.link ?? null };
		});

	const repositoryRows = rows(repositories).sort(byTime);
	return {
		...totals,
		weeks,
		repositories: [
			...repositoryRows.filter((row) => row.name !== null),
			...repositoryRows.filter((row) => row.name === null),
		],
		machines: rows(machines).sort(byTime),
	};
}

/** Below this many sessions a row's share is too thin to name in a caption. */
export const NAMED_ROW_MIN_SESSIONS = 5;

/**
 * The row a caption may name: the highest agent share among rows with at
 * least five sessions and some agent time. Sessions in no repository are
 * never named. Null when no row qualifies.
 */
export function topRow(rows: StarterRow[]): StarterRow | null {
	let best: { row: StarterRow; share: number } | null = null;
	for (const row of rows) {
		if (row.name === null) continue;
		if (row.you.sessions + row.agent.sessions < NAMED_ROW_MIN_SESSIONS) {
			continue;
		}
		const share = agentShare(row);
		if (share === null || row.agent.ms === 0) continue;
		if (
			!best ||
			share > best.share ||
			(share === best.share && byTime(row, best.row) < 0)
		) {
			best = { row, share };
		}
	}
	return best?.row ?? null;
}

export interface WeekTrend {
	/** The agent share in the first and last weeks that had any known time. */
	first: number;
	last: number;
	/** How many weeks had any known time. */
	weeks: number;
	/**
	 * By whole percentage points as shown: five or more up is grown, five or
	 * more down is fallen, anything closer held.
	 */
	change: "grown" | "fallen" | "held";
}

/** Below this many weeks with data, no trend is stated. */
export const TREND_MIN_WEEKS = 3;

/** The first and last weekly share, or null with fewer than three weeks. */
export function weekTrend(weeks: StarterWeek[]): WeekTrend | null {
	const shares = weeks
		.map((week) => agentShare(week))
		.filter((share): share is number => share !== null);
	if (shares.length < TREND_MIN_WEEKS) return null;
	const first = shares[0];
	const last = shares[shares.length - 1];
	const points = Math.round(last * 100) - Math.round(first * 100);
	return {
		first,
		last,
		weeks: shares.length,
		change: points >= 5 ? "grown" : points <= -5 ? "fallen" : "held",
	};
}
