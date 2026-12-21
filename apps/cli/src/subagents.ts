/**
 * Which kinds of subagent a session ran, how long they took and what they
 * used, folded from each subagent's meta file and transcript (ONL-382).
 *
 * Not from the event log: `tool.agent.complete` carries no cost, and its
 * `duration_ms` is a background agent's launch time, not its run.
 *
 * Pure: transcripts.ts reads the files and hands each run here as a
 * `SubagentRun`, already narrowed by `metaOf` to the meta file's `agentType`
 * and `finished`, and by `agentLineOf` to a line's timestamp and usage
 * numbers. A run's description, prompt and replies never reach this module.
 *
 * These tokens are already in the session's usage, which folds subagent
 * transcripts in; this is a breakdown of it, never an addition.
 *
 * See docs/superpowers/specs/2026-12-20-local-data-categories-design.md.
 */

import { BUCKET_UPPER_MS, type Bucketed } from "./plugin-timing";
import {
	foldUsage,
	MAX_TOKENS,
	type SessionUsage,
	USAGE_CATEGORIES,
	type UsageCounts,
	type UsageRecord,
} from "./usage";

/**
 * The API's vocabulary and limits; scripts/source-guards.test.sh keeps each
 * equal to its copy in packages/plugin-health/src/subagents.ts.
 */
export const OTHER_AGENT = "(other)";
export const SUBAGENT_AGENTS = [
	"general-purpose",
	"Explore",
	"Plan",
	"claude-code-guide",
	"statusline-setup",
	"web-fetch",
	"fork",
	"tribunal:tribunal-actor",
	"tribunal:tribunal-judge-adversarial",
	"tribunal:tribunal-judge-security",
	"tribunal:tribunal-judge-standard",
	"tribunal:tribunal-meta-judge",
] as const;
export const MAX_SUBAGENT_KEYS = 8;
export const MAX_SUBAGENT_RUNS = 1_000_000;
export const MAX_SUBAGENT_MS = 86_400_000;

const AGENTS: ReadonlySet<string> = new Set(SUBAGENT_AGENTS);

/** What a meta file may contribute: its agent type and whether it finished. */
export interface SubagentMeta {
	agentType: unknown;
	finished: unknown;
}

/** One line of an agent's transcript: its time, and its usage if any. */
export interface AgentLine {
	at: number | null;
	usage: UsageRecord | null;
}

/** One run: its meta file, null when there was none, and its lines. */
export interface SubagentRun {
	meta: SubagentMeta | null;
	lines: Iterable<AgentLine>;
}

export interface SubagentCounts {
	runs: number;
	finished: number;
	unfinished: number;
	duration: Bucketed | null;
	usage: SessionUsage | null;
}

export type SessionSubagents = Record<string, SubagentCounts>;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Only `agentType` and `finished` of a parsed meta file, or null. */
export function metaOf(parsed: unknown): SubagentMeta | null {
	if (!isRecord(parsed)) return null;
	return { agentType: parsed.agentType, finished: parsed.finished };
}

/** An agent type on the list, or OTHER_AGENT for any other name. */
export function agentOf(agentType: unknown): string {
	return typeof agentType === "string" && AGENTS.has(agentType)
		? agentType
		: OTHER_AGENT;
}

/**
 * A line's top-level `timestamp` as milliseconds, and its usage through
 * transcripts.ts's `narrow`, passed in so this module never sees a line.
 */
export function agentLineOf(
	parsed: unknown,
	narrow: (record: unknown) => UsageRecord | null,
): AgentLine {
	const stamp = isRecord(parsed) ? parsed.timestamp : undefined;
	const ms = typeof stamp === "string" ? Date.parse(stamp) : Number.NaN;
	return { at: Number.isFinite(ms) ? ms : null, usage: narrow(parsed) };
}

function bucketOf(ms: number): number {
	const i = BUCKET_UPPER_MS.findIndex((upper) => ms < upper);
	return i === -1 ? BUCKET_UPPER_MS.length : i;
}

const capped = (n: number) => Math.min(MAX_SUBAGENT_RUNS, n);

function tokensOf(counts: UsageCounts): number {
	return USAGE_CATEGORIES.reduce((sum, category) => sum + counts[category], 0);
}

/**
 * At most MAX_SUBAGENT_KEYS keys, the smallest merged into `unknown@other`
 * past it, as usage.ts caps a session's.
 */
function capKeys(usage: SessionUsage): SessionUsage {
	const entries = Object.entries(usage);
	if (entries.length <= MAX_SUBAGENT_KEYS) return usage;
	const rest: UsageCounts = { ...(usage["unknown@other"] ?? zero()) };
	const sorted = entries
		.filter(([key]) => key !== "unknown@other")
		.sort(([, a], [, b]) => tokensOf(b) - tokensOf(a));
	for (const [, counts] of sorted.slice(MAX_SUBAGENT_KEYS - 1)) {
		for (const category of USAGE_CATEGORIES) {
			rest[category] = Math.min(MAX_TOKENS, rest[category] + counts[category]);
		}
	}
	return Object.fromEntries([
		...sorted.slice(0, MAX_SUBAGENT_KEYS - 1),
		["unknown@other", rest],
	]);
}

function zero(): UsageCounts {
	return {
		input: 0,
		cache_write_5m: 0,
		cache_write_1h: 0,
		cache_read: 0,
		output: 0,
	};
}

interface Tally {
	runs: number;
	finished: number;
	unfinished: number;
	duration: Bucketed;
	usage: UsageRecord[];
}

/**
 * One session's subagents, by agent. A run with no meta file is counted as
 * OTHER_AGENT and as neither finished nor unfinished. Only a finished run
 * whose first and last lines are 1 ms to MAX_SUBAGENT_MS apart has a time.
 *
 * Null when the session ran no agent, so "no subagents" never reads as an
 * empty breakdown.
 */
export function foldSubagents(
	runs: Iterable<SubagentRun>,
): SessionSubagents | null {
	const tallies = new Map<string, Tally>();
	for (const run of runs) {
		const agent = run.meta === null ? OTHER_AGENT : agentOf(run.meta.agentType);
		const tally = tallies.get(agent) ?? {
			runs: 0,
			finished: 0,
			unfinished: 0,
			duration: {
				runs: 0,
				sum_ms: 0,
				min_ms: 0,
				max_ms: 0,
				buckets: Array.from({ length: BUCKET_UPPER_MS.length + 1 }, () => 0),
			},
			usage: [],
		};
		tallies.set(agent, tally);
		tally.runs = capped(tally.runs + 1);

		let first: number | null = null;
		let last: number | null = null;
		for (const line of run.lines) {
			if (line.at !== null) {
				first = first === null ? line.at : Math.min(first, line.at);
				last = last === null ? line.at : Math.max(last, line.at);
			}
			if (line.usage !== null) tally.usage.push(line.usage);
		}

		const finished = run.meta?.finished;
		if (finished === true) tally.finished = capped(tally.finished + 1);
		else if (finished === false)
			tally.unfinished = capped(tally.unfinished + 1);
		if (finished !== true || first === null || last === null) continue;

		const ms = Math.round(last - first);
		if (ms < 1 || ms > MAX_SUBAGENT_MS) continue;
		const d = tally.duration;
		if (d.runs >= tally.finished) continue;
		d.min_ms = d.runs === 0 ? ms : Math.min(d.min_ms, ms);
		d.max_ms = Math.max(d.max_ms, ms);
		d.sum_ms += ms;
		d.runs += 1;
		d.buckets[bucketOf(ms)] += 1;
	}
	if (tallies.size === 0) return null;

	return Object.fromEntries(
		[...tallies].map(([agent, t]) => {
			const usage = foldUsage(t.usage);
			return [
				agent,
				{
					runs: t.runs,
					finished: t.finished,
					unfinished: t.unfinished,
					duration: t.duration.runs > 0 ? t.duration : null,
					usage: usage === null ? null : capKeys(usage),
				},
			];
		}),
	);
}
