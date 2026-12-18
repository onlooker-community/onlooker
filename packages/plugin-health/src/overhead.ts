/**
 * What plugins spend on their own model calls (ONL-376): the closed
 * vocabulary of the opt-in overhead category, and the rules every stored row
 * obeys.
 *
 * Each call is one onlooker.llm.* event from ecosystem's shared claude -p
 * wrapper. The nested session runs with hooks off, so it never reaches the
 * event log and its transcript is never read for session_usage; this is the
 * only place its tokens are counted.
 *
 * Shared by apps/api, which validates and prices these rows, and apps/web.
 * The CLI keeps its own copies of OVERHEAD_PLUGINS, OVERHEAD_PURPOSES and
 * MAX_OVERHEAD_ROWS in apps/cli/src/overhead.ts; scripts/source-guards.test.sh
 * keeps them equal, and the purposes equal to the schema's enum.
 *
 * See docs/superpowers/specs/2026-12-18-plugin-overhead-design.md.
 */

/** Where a plugin or purpose outside the lists below is counted. */
export const OTHER = "(other)";

/**
 * The plugins that call the wrapper with an emitter. echo calls it with
 * none (it has had no emitter since ONL-103), so it records nothing and is
 * left out. Any other plugin is counted as OTHER.
 */
export const OVERHEAD_PLUGINS = [
	"archivist",
	"assayer",
	"cartographer",
	"compass",
	"counsel",
	"librarian",
	"scribe",
	"tribunal",
	"warden",
] as const;

/** The schema's `purpose` enum on the three onlooker.llm.* types. */
export const OVERHEAD_PURPOSES = [
	"transcript_extract",
	"claim_extract",
	"contradiction_scan",
	"stale_ref_scan",
	"scope_collision_scan",
	"intent_eval",
	"brief_synthesis",
	"memory_classify",
	"lesson_transform",
	"lesson_judge",
	"intent_document",
	"stop_judge",
	"injection_eval",
	"judge_spread_measure",
	"pairwise_measure",
] as const;

/** Calls by outcome, how many had no token counts, and the tokens. */
export const OVERHEAD_FIELDS = [
	"ok",
	"failed",
	"timed_out",
	"skipped",
	"unmeasured",
	"input",
	"cache_write_5m",
	"cache_write_1h",
	"cache_read",
	"output",
] as const;

export type OverheadField = (typeof OVERHEAD_FIELDS)[number];
export type OverheadCounts = Record<OverheadField, number>;

/** plugin -> purpose -> usage key -> counts. */
export type SessionOverhead = Record<
	string,
	Record<string, Record<string, OverheadCounts>>
>;

/** Rows (plugin, purpose, key) one session may carry; the CLI merges past it. */
export const MAX_OVERHEAD_ROWS = 32;

/** The most calls of one outcome one row may hold. */
export const MAX_OVERHEAD_CALLS = 1_000_000;

/** session_usage's MAX_TOKENS: the most one category may hold. */
export const MAX_OVERHEAD_TOKENS = 1_000_000_000_000;

/**
 * A usage key as the CLI makes one for a call: a model id, `mixed` or
 * `unknown`, with `@long` for a prompt over 100,000 tokens a turn, or
 * `@other` for the rows merged past MAX_OVERHEAD_ROWS. No fast or US flag:
 * a nested call inherits neither. Priced by apps/api/src/pricing.ts as a
 * session_usage key is.
 */
export const OVERHEAD_KEY_PATTERN =
	/^[a-z0-9][a-z0-9._-]{0,63}(?:@(?:long|other))?$/;

const PLUGINS: ReadonlySet<string> = new Set([...OVERHEAD_PLUGINS, OTHER]);
const PURPOSES: ReadonlySet<string> = new Set([...OVERHEAD_PURPOSES, OTHER]);

const CALLS: readonly OverheadField[] = [
	"ok",
	"failed",
	"timed_out",
	"skipped",
];
const TOKENS: readonly OverheadField[] = [
	"input",
	"cache_write_5m",
	"cache_write_1h",
	"cache_read",
	"output",
];

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown, cap: number): boolean {
	return (
		Number.isSafeInteger(value) &&
		(value as number) >= 0 &&
		(value as number) <= cap
	);
}

/** Whether one row's counts are exactly the ten fields and add up. */
function isValidRow(value: unknown): boolean {
	if (!isRecord(value)) return false;
	const keys = Object.keys(value);
	if (keys.length !== OVERHEAD_FIELDS.length) return false;
	for (const field of OVERHEAD_FIELDS) {
		const cap = TOKENS.includes(field)
			? MAX_OVERHEAD_TOKENS
			: MAX_OVERHEAD_CALLS;
		if (!isCount(value[field], cap)) return false;
	}
	const counts = value as OverheadCounts;
	const calls = CALLS.reduce((sum, field) => sum + counts[field], 0);
	if (calls === 0) return false;
	// A skipped call never started, so only the others can lack counts.
	const ran = counts.ok + counts.failed + counts.timed_out;
	if (counts.unmeasured > ran) return false;
	const tokens = TOKENS.reduce((sum, field) => sum + counts[field], 0);
	if (tokens > 0 && counts.unmeasured === ran) return false;
	return true;
}

/**
 * Whether `value` is one session's overhead: known plugins and purposes,
 * canonical keys, at most MAX_OVERHEAD_ROWS rows, and every row valid. An
 * empty object at any level is refused; a session with no call sends null.
 */
export function isValidOverhead(value: unknown): value is SessionOverhead {
	if (!isRecord(value)) return false;
	const plugins = Object.entries(value);
	if (plugins.length === 0) return false;
	let rows = 0;
	for (const [plugin, purposes] of plugins) {
		if (!PLUGINS.has(plugin) || !isRecord(purposes)) return false;
		const entries = Object.entries(purposes);
		if (entries.length === 0) return false;
		for (const [purpose, keys] of entries) {
			if (!PURPOSES.has(purpose) || !isRecord(keys)) return false;
			const models = Object.entries(keys);
			if (models.length === 0) return false;
			for (const [key, row] of models) {
				if (!OVERHEAD_KEY_PATTERN.test(key) || !isValidRow(row)) return false;
				rows += 1;
				if (rows > MAX_OVERHEAD_ROWS) return false;
			}
		}
	}
	return true;
}
