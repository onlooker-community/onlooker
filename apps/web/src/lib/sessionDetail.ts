import type { ProjectCount, SessionSummary } from "../api/sessionsApi";
import { pluginTallies } from "./pluginActivity";
import { durationMsOf } from "./sessionRollup";

// The numbers on one session's page (ONL-317), kept apart from the page so
// each can be tested without rendering it. Plugin roles come from
// pluginTallies, the same source the Sessions row uses, so the page and the
// row can't disagree about what a plugin did.

/**
 * What a plugin did, said once. Output is the strongest statement, then a
 * skip, then a run that found nothing. `failed-only` is a plugin with nothing
 * to say but its failures, so the row says only that it failed. A plugin is
 * `unclassified` only when it also failed nothing, as pluginActivity has it.
 */
export type PluginState =
	| "produced"
	| "idle"
	| "skipped"
	| "unclassified"
	| "failed-only";

export interface PluginRow {
	plugin: string;
	state: PluginState;
	output: number;
	failed: number;
}

/**
 * One row per plugin, most output first, then most failures, then by name.
 * Null when the session carried no per-type counts - a CLI older than 2.12.0
 * (ONL-128) - so the page can say so rather than claim nothing ran.
 */
export function pluginRows(
	countsByType: Record<string, number>,
): PluginRow[] | null {
	if (Object.keys(countsByType).length === 0) return null;
	return [...pluginTallies(countsByType).entries()]
		.map(([plugin, t]) => {
			const state: PluginState =
				t.output > 0
					? "produced"
					: t.skipped > 0
						? "skipped"
						: t.lifecycle > 0
							? "idle"
							: t.unknown > 0 && t.failed === 0
								? "unclassified"
								: "failed-only";
			return { plugin, state, output: t.output, failed: t.failed };
		})
		.sort(
			(a, b) =>
				b.output - a.output ||
				b.failed - a.failed ||
				a.plugin.localeCompare(b.plugin),
		);
}

export interface Failure {
	plugin: string;
	count: number;
	/** Output the same plugin produced in this session, beside its failures. */
	output: number;
}

/** The plugins that failed, most failures first. */
export function failuresOf(rows: PluginRow[]): Failure[] {
	return rows
		.filter((row) => row.failed > 0)
		.map((row) => ({
			plugin: row.plugin,
			count: row.failed,
			output: row.output,
		}))
		.sort((a, b) => b.count - a.count || a.plugin.localeCompare(b.plugin));
}

export interface KindBar {
	kind: string;
	count: number;
	/** Relative to the largest kind, so the largest is always 100. */
	widthPct: number;
}

/** One bar per event-name prefix, largest first. */
export function kindBars(countsByPrefix: Record<string, number>): KindBar[] {
	const entries = Object.entries(countsByPrefix).filter(([, n]) => n > 0);
	const max = Math.max(0, ...entries.map(([, n]) => n));
	if (max === 0) return [];
	return entries
		.sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
		.map(([kind, count]) => ({
			kind,
			count,
			widthPct: Math.max(1, Math.round((count / max) * 100)),
		}));
}

export interface RepoShare {
	key: string;
	/** Null for a remote key; the session's machine for a root key. */
	machineId: string | null;
	events: number;
	/** Of the events this session attributed to any repository. */
	sharePct: number;
}

/**
 * Each repository's share, largest first. The denominator is the events the
 * session attributed to a repository, not every event, so the shares add up
 * to about 100 (rounding can leave 99 or 101). A root key hashes a local path, so it carries the session's machine
 * to find its project page, as projectPath expects.
 */
export function repoShares(
	countsByProject: Record<string, ProjectCount>,
	sessionMachineId: string,
): RepoShare[] {
	const entries = Object.entries(countsByProject);
	const total = entries.reduce((sum, [, c]) => sum + c.event_count, 0);
	if (total === 0) return [];
	return entries
		.sort(
			([a, x], [b, y]) => y.event_count - x.event_count || a.localeCompare(b),
		)
		.map(([key, count]) => ({
			key,
			machineId: count.basis === "root" ? sessionMachineId : null,
			events: count.event_count,
			sharePct: Math.round((count.event_count / total) * 100),
		}));
}

/** "once", "twice", "11 times". */
export function times(n: number): string {
	if (n === 1) return "once";
	if (n === 2) return "twice";
	return `${n.toLocaleString()} times`;
}

/**
 * How long the session ran, or has been running. Null when the timestamps
 * can't give an honest answer, the rule durationMsOf already follows.
 */
export function elapsedMs(
	session: Pick<SessionSummary, "started_at" | "ended_at">,
	now: Date,
): number | null {
	if (session.ended_at) return durationMsOf(session);
	const ms = now.getTime() - new Date(session.started_at).getTime();
	return Number.isFinite(ms) && ms >= 0 ? ms : null;
}
