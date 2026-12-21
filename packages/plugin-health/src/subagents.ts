/**
 * Which kinds of subagent a session ran, how long they took and what they
 * used (ONL-382): the closed vocabulary, limits and rules of the opt-in
 * subagents category.
 *
 * Read from each subagent's meta file and transcript, never the event log:
 * `tool.agent.complete` carries no cost, its `duration_ms` is the launch time
 * of a background agent, and its `success` is true 785 times in 787.
 *
 * The tokens here are already in session_usage, which folds subagent
 * transcripts into their session. This is a breakdown of a session's spend,
 * never an addition to it.
 *
 * Shared by apps/api, which validates and stores a session's subagents, and
 * apps/web. The CLI keeps its own copies of SUBAGENT_AGENTS and the limits in
 * apps/cli/src/subagents.ts; scripts/source-guards.test.sh keeps them equal.
 *
 * See docs/superpowers/specs/2026-12-20-local-data-categories-design.md.
 */

import { BUCKETS, type Bucketed, bucketOf } from "./timing";

/** Where an agent outside SUBAGENT_AGENTS is counted. */
export const OTHER_AGENT = "(other)";

/**
 * Claude Code's built-in agent types, and the agents onlooker-community
 * plugins ship. Anyone's own agent names are free-form and could say what
 * the work was about, so every other name is counted as OTHER_AGENT.
 */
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

/** Usage keys one agent may carry; the CLI merges past it into `unknown@other`. */
export const MAX_SUBAGENT_KEYS = 8;

/** The most runs one agent may count in one session. */
export const MAX_SUBAGENT_RUNS = 1_000_000;

/**
 * The longest run kept, a day; a longer one is counted without a time.
 * Longer than timing's hour because a background agent was measured at 3
 * hours 12 minutes.
 */
export const MAX_SUBAGENT_MS = 86_400_000;

/**
 * One agent's runs in one session. `finished` and `unfinished` are what the
 * meta file said; a run with no meta file is in neither. Only a finished run
 * with two timestamps has a time, so `duration.runs` is at most `finished`.
 * `usage` is a session_usage-shaped map, null when no run made a request.
 */
export interface SubagentCounts {
	runs: number;
	finished: number;
	unfinished: number;
	duration: Bucketed | null;
	usage: Record<string, Record<string, number>> | null;
}

/** Agent name -> its runs. */
export type SessionSubagents = Record<string, SubagentCounts>;

const AGENTS: ReadonlySet<string> = new Set([...SUBAGENT_AGENTS, OTHER_AGENT]);

const FIELDS = ["runs", "finished", "unfinished", "duration", "usage"] as const;

const DURATION_FIELDS = [
	"runs",
	"sum_ms",
	"min_ms",
	"max_ms",
	"buckets",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown, cap: number, min = 0): value is number {
	return (
		Number.isSafeInteger(value) &&
		(value as number) >= min &&
		(value as number) <= cap
	);
}

function hasExactly(value: Record<string, unknown>, fields: readonly string[]) {
	const keys = Object.keys(value);
	return keys.length === fields.length && fields.every((f) => f in value);
}

/**
 * Timed runs that can be true: the buckets sum to `runs`, the shortest and
 * longest sit in the first and last buckets that have any, and the total
 * lies between `runs` of each. timing's isValidBucketed, at a day's cap.
 */
function isValidDuration(value: unknown, finished: number): boolean {
	if (!isRecord(value) || !hasExactly(value, DURATION_FIELDS)) return false;
	const { runs, sum_ms, min_ms, max_ms, buckets } = value;
	if (!isCount(runs, finished, 1)) return false;
	if (!isCount(min_ms, MAX_SUBAGENT_MS, 1)) return false;
	if (!isCount(max_ms, MAX_SUBAGENT_MS, 1) || min_ms > max_ms) return false;
	if (!Number.isSafeInteger(sum_ms)) return false;
	if ((sum_ms as number) < runs * min_ms) return false;
	if ((sum_ms as number) > runs * max_ms) return false;
	if (!Array.isArray(buckets) || buckets.length !== BUCKETS) return false;
	if (!buckets.every((n) => isCount(n, MAX_SUBAGENT_RUNS))) return false;
	if (buckets.reduce((sum: number, n: number) => sum + n, 0) !== runs) {
		return false;
	}
	const filled = buckets.flatMap((n: number, i: number) => (n > 0 ? [i] : []));
	return (
		filled[0] === bucketOf(min_ms) &&
		filled[filled.length - 1] === bucketOf(max_ms)
	);
}

function isValidAgent(value: unknown): boolean {
	if (!isRecord(value) || !hasExactly(value, FIELDS)) return false;
	const { runs, finished, unfinished, duration, usage } = value;
	if (!isCount(runs, MAX_SUBAGENT_RUNS, 1)) return false;
	if (!isCount(finished, runs) || !isCount(unfinished, runs)) return false;
	if (finished + unfinished > runs) return false;
	if (duration !== null && !isValidDuration(duration, finished)) return false;
	if (usage === null) return true;
	// Each key and its counts are session_usage's, which apps/api checks with
	// its own isValidUsage; here, only that there are some and not too many.
	if (!isRecord(usage)) return false;
	const keys = Object.values(usage);
	return (
		keys.length > 0 && keys.length <= MAX_SUBAGENT_KEYS && keys.every(isRecord)
	);
}

/**
 * Whether `value` is one session's subagents: known agent names, each with
 * exactly the five fields, its counts agreeing and its run times possible. A
 * session that ran no agent sends null, so an empty object is refused.
 */
export function isValidSubagentsShape(
	value: unknown,
): value is SessionSubagents {
	if (!isRecord(value)) return false;
	const agents = Object.entries(value);
	if (agents.length === 0) return false;
	return agents.every(
		([agent, counts]) => AGENTS.has(agent) && isValidAgent(counts),
	);
}
