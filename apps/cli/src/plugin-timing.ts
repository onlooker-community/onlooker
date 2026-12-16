/**
 * How long a session's plugin runs took, folded from the event log (ONL-368).
 *
 * Pure: eventlog.ts reads each run event and hands `runOf`'s result here. A
 * run event's payload is read for three fields only, `duration_ms`, `outcome`
 * and `skip_reason`, and only the number and a skip flag come out of it.
 * What leaves the machine is counts per run kind: how many runs, their total,
 * shortest and longest, and how many fell in each bucket. Never a duration
 * list, a command, a path or an output.
 *
 * See docs/superpowers/specs/2026-12-15-plugin-timing-design.md.
 */

/**
 * The completions that report their own duration. Each is one whole run;
 * inspector's per-check events are steps inside one and are left out. A new
 * plugin that reports a duration is added here, deliberately: reading a
 * payload is decided per event type, never by default.
 */
export const RUN_EVENTS: ReadonlySet<string> = new Set([
	"assayer.audit.complete",
	"cartographer.audit.complete",
	"curator.scan.complete",
	"echo.suite.complete",
	"governor.session.complete",
	"historian.indexing.complete",
	"historian.retrieval.complete",
	"inspector.run.completed",
	"librarian.scan.complete",
]);

/**
 * The API's limits and buckets; scripts/source-guards.test.sh keeps each equal
 * to its copy in packages/plugin-health/src/timing.ts or
 * apps/api/src/db/session-timing.ts.
 */
export const BUCKET_UPPER_MS = [
	50, 100, 250, 500, 1000, 2500, 5000, 15_000, 30_000, 60_000, 120_000, 300_000,
	900_000,
] as const;
export const MAX_DURATION_MS = 3_600_000;
export const MAX_TIMING_KINDS = 32;
export const MAX_TIMING_COUNT = 1_000_000;

export interface Bucketed {
	runs: number;
	sum_ms: number;
	min_ms: number;
	max_ms: number;
	buckets: number[];
}

/**
 * One kind's runs in one session. `ok` is absent with no valid run; the
 * counts are absent at zero. There is no `failed` yet: no failed run reports
 * a duration (ONL-369).
 */
export interface KindTiming {
	ok?: Bucketed;
	skipped?: number;
	dropped?: number;
}

/** Keyed by run kind, the event type. */
export type SessionTiming = Record<string, KindTiming>;

export interface TimingRecord {
	kind: string;
	/** As the payload held it; checked in the fold, not here. */
	duration: unknown;
	skipped: boolean;
}

/**
 * The duration and skip flag of one run event's payload, or null when the
 * payload isn't an object. Reads `duration_ms`, `outcome` and `skip_reason`
 * and returns only the first and a boolean, so nothing else of a payload can
 * reach the fold.
 */
export function runOf(
	payload: unknown,
): { duration: unknown; skipped: boolean } | null {
	if (typeof payload !== "object" || payload === null) return null;
	if (Array.isArray(payload)) return null;
	const { duration_ms, outcome, skip_reason } = payload as Record<
		string,
		unknown
	>;
	return {
		duration: duration_ms,
		skipped:
			outcome === "skipped" ||
			(skip_reason !== undefined && skip_reason !== null),
	};
}

function bucketOf(ms: number): number {
	const i = BUCKET_UPPER_MS.findIndex((upper) => ms < upper);
	return i === -1 ? BUCKET_UPPER_MS.length : i;
}

/**
 * A valid duration in whole milliseconds, or null. 0 is not valid: the
 * plugins that send it send it for every run, so it means not measured.
 */
function validMs(duration: unknown): number | null {
	if (typeof duration !== "number" || !Number.isFinite(duration)) return null;
	const ms = Math.round(duration);
	return ms >= 1 && ms <= MAX_DURATION_MS ? ms : null;
}

const capped = (n: number) => Math.min(MAX_TIMING_COUNT, n);

/**
 * Each run kind's runs, skips and dropped values. Null when the session had
 * no run event at all, so no timing never reads as zero.
 */
export function foldTiming(
	records: Iterable<TimingRecord>,
): SessionTiming | null {
	// A Map, as in pluginTallies: the kind is checked against RUN_EVENTS, but
	// a plain object keyed by log input is the habit this module avoids.
	const kinds = new Map<string, KindTiming>();
	for (const r of records) {
		if (!RUN_EVENTS.has(r.kind)) continue;
		if (!kinds.has(r.kind) && kinds.size >= MAX_TIMING_KINDS) continue;
		const into = kinds.get(r.kind) ?? {};
		kinds.set(r.kind, into);
		if (r.skipped) {
			into.skipped = capped((into.skipped ?? 0) + 1);
			continue;
		}
		const ms = validMs(r.duration);
		if (ms === null) {
			into.dropped = capped((into.dropped ?? 0) + 1);
			continue;
		}
		const ok = into.ok ?? {
			runs: 0,
			sum_ms: 0,
			min_ms: ms,
			max_ms: ms,
			buckets: Array.from({ length: BUCKET_UPPER_MS.length + 1 }, () => 0),
		};
		// Past the count cap the run is no longer added anywhere, so the
		// buckets keep summing to `runs`.
		if (ok.runs < MAX_TIMING_COUNT) {
			ok.runs += 1;
			ok.sum_ms += ms;
			ok.min_ms = Math.min(ok.min_ms, ms);
			ok.max_ms = Math.max(ok.max_ms, ms);
			ok.buckets[bucketOf(ms)] = (ok.buckets[bucketOf(ms)] ?? 0) + 1;
		}
		into.ok = ok;
	}
	return kinds.size === 0 ? null : Object.fromEntries(kinds);
}
