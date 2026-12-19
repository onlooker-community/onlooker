import type { SpendRatio, UsageCounts } from "../api/spendApi";
import { formatUsd } from "./money";
import { plural } from "./sessionRollup";

// What Spend's sessions bought (ONL-377): cost per commit and per prompt, and
// what the cache did. The API sends sums over the sessions with both sides on
// record; every division and sentence is made here, as pluginTrend does.
// See docs/superpowers/specs/2026-12-18-derived-metrics-design.md.

/** Below this many sessions in a ratio's basis, no figure is claimed. */
export const MIN_SESSIONS = 5;

/** What a ratio can say from its basis and its denominator. */
export type Judgment = "unknown" | "thin" | "none" | "figure";

export function judge(sessions: number, count: number): Judgment {
	if (sessions === 0) return "unknown";
	if (sessions < MIN_SESSIONS) return "thin";
	return count === 0 ? "none" : "figure";
}

export interface Stat {
	value: string;
	label: string;
}

/** "$3.75 per commit, over 12 sessions", or why there is no figure. */
export function ratioStat(ratio: SpendRatio, noun: string): Stat {
	switch (judge(ratio.sessions, ratio.count)) {
		case "unknown":
			return { value: "–", label: `per ${noun}: nothing on record` };
		case "thin":
			return {
				value: "–",
				label: `per ${noun}: ${plural(ratio.sessions, "session")}, too few to say`,
			};
		case "none":
			return {
				value: "–",
				label: `per ${noun}: no ${noun}s from ${plural(ratio.sessions, "session")} that cost ${formatUsd(ratio.usd)}`,
			};
		case "figure":
			return {
				value: formatUsd(ratio.usd / ratio.count),
				label: `per ${noun}, over ${plural(ratio.sessions, "session")}`,
			};
	}
}

/** Each reason a session is left out of a ratio, as the end of "9 …". */
const REASONS: Record<string, string> = {
	no_usage: "without token counts",
	partly_priced: "with usage that has no list price",
	spawned: "started by another session or a script",
	no_git: "without git context",
	commits_unknown: "whose commits couldn't be told apart",
	other_repository: "that committed in another repository",
	no_prompts: "with no prompt on record",
	no_tools: "without tool data",
};

/**
 * "Leaves out 14 sessions: 9 without token counts and 5 without git context."
 * The two largest reasons by name, the rest together. Null with none left out.
 */
export function leftOutNote(leftOut: Record<string, number>): string | null {
	const reasons = Object.entries(leftOut)
		.filter(([, n]) => n > 0)
		.sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
	const total = reasons.reduce((sum, [, n]) => sum + n, 0);
	if (total === 0) return null;
	const named = reasons
		.slice(0, 2)
		.map(([reason, n]) => `${n.toLocaleString()} ${REASONS[reason] ?? reason}`);
	const rest = reasons.slice(2).reduce((sum, [, n]) => sum + n, 0);
	if (rest > 0) named.push(`${rest.toLocaleString()} for other reasons`);
	const list =
		named.length === 1
			? named[0]
			: `${named.slice(0, -1).join(", ")} and ${named[named.length - 1]}`;
	return `Leaves out ${plural(total, "session")}: ${list}.`;
}

/** What reading from and writing to the cache came to. Null when neither. */
export function cacheSaving(cache: {
	saved_usd: number;
	premium_usd: number;
}): string | null {
	const { saved_usd: saved, premium_usd: premium } = cache;
	if (saved <= 0 && premium <= 0) return null;
	const read = `Reading from the cache saved about ${formatUsd(saved)} at list prices.`;
	if (premium <= 0) return read;
	const net = saved - premium;
	return `${read} Writing to it cost ${formatUsd(premium)} more than plain input, so the cache came out ${formatUsd(Math.abs(net))} ${net >= 0 ? "ahead" : "behind"}.`;
}

/** Tokens read from the cache for each one written to it; null with none written. */
export function readsPerWrite(tokens: UsageCounts): number | null {
	const written = tokens.cache_write_5m + tokens.cache_write_1h;
	return written === 0 ? null : tokens.cache_read / written;
}

/** "23" from ten up, "2.3" below. */
export function formatRatio(n: number): string {
	return n >= 10
		? Math.round(n).toLocaleString()
		: (Math.round(n * 10) / 10).toLocaleString();
}
