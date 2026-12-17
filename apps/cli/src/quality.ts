/**
 * How tribunal and assayer judged a session's work, folded from the event log
 * (ONL-374).
 *
 * Pure: eventlog.ts reads each quality event and hands `qualityOf`'s result
 * here. What leaves the machine is one flat map of fixed names to counts:
 * runs by outcome, final scores in tenths, iterations, the threshold in
 * thousandths, blocks by reason, and assayer's claims. Never a task id, a
 * criterion, feedback, a cost or a duration, and never a string from a
 * payload: a value outside its enum is counted as `other`, and one that fails
 * its check is counted as dropped.
 *
 * Payload validation is off on users' machines (it runs only under
 * ONLOOKER_VALIDATE=1), tribunal's Stop gate passes the judge model's raw
 * score, and the /tribunal skill's payloads are written by a model. So every
 * value is checked here, and again by the API.
 *
 * echo is left out: nothing has emitted echo.suite.complete since its stop
 * gate was retired (ecosystem ADR-005). Reviving it means adding its event
 * and names here and in packages/plugin-health, not a migration.
 *
 * See docs/superpowers/specs/2026-12-17-quality-category-design.md.
 */

/**
 * The events whose payloads this category reads. A new one is added here,
 * deliberately: reading a payload is decided per event type, never by
 * default.
 */
export const QUALITY_EVENTS: ReadonlySet<string> = new Set([
	"assayer.audit.complete",
	"tribunal.gate.blocked",
	"tribunal.session.complete",
]);

/**
 * Read only for `score_threshold`, keyed by `task_id`, so a completed run can
 * be matched to the threshold it ran against: neither completion event
 * carries it. A start adds nothing on its own, and the task id is used for
 * that join alone and never leaves the fold.
 */
export const THRESHOLD_EVENT = "tribunal.session.start";

/**
 * The API's vocabulary. A literal list, in the same order and spelling as
 * packages/plugin-health/src/quality.ts's, so scripts/source-guards.test.sh
 * can compare the two as text: a name the API would refuse can't ship.
 */
export const QUALITY_METRICS = [
	"tribunal.run.accepted",
	"tribunal.run.rejected",
	"tribunal.run.exhausted_iterations",
	"tribunal.run.aborted",
	"tribunal.run.other",
	"tribunal.score.b0",
	"tribunal.score.b1",
	"tribunal.score.b2",
	"tribunal.score.b3",
	"tribunal.score.b4",
	"tribunal.score.b5",
	"tribunal.score.b6",
	"tribunal.score.b7",
	"tribunal.score.b8",
	"tribunal.score.b9",
	"tribunal.iterations.sum",
	"tribunal.iterations.max",
	"tribunal.threshold.min",
	"tribunal.threshold.max",
	"tribunal.blocked.low_score",
	"tribunal.blocked.meta_override",
	"tribunal.blocked.bias_detected",
	"tribunal.blocked.dissent_unresolved",
	"tribunal.blocked.criterion_floor",
	"tribunal.blocked.other",
	"tribunal.dropped",
	"assayer.audit.clean",
	"assayer.audit.contradictions_found",
	"assayer.audit.nothing_to_verify",
	"assayer.audit.other",
	"assayer.claims.total",
	"assayer.claims.corroborated",
	"assayer.claims.contradicted",
	"assayer.claims.unverified",
	"assayer.dropped",
] as const;

export type QualityMetric = (typeof QUALITY_METRICS)[number];

/** The largest count kept, as the API's MAX_QUALITY_COUNT. */
export const MAX_QUALITY_COUNT = 1_000_000;

/** tribunal.session.complete's outcomes, across both of its emitters. */
const OUTCOMES = [
	"accepted",
	"rejected",
	"exhausted_iterations",
	"aborted",
] as const;

/** tribunal.gate.blocked's reasons, as tribunal-gate.sh prints them. */
const REASONS = [
	"low_score",
	"meta_override",
	"bias_detected",
	"dissent_unresolved",
	"criterion_floor",
] as const;

/** assayer.audit.complete's verdicts. `clean` includes "only unverified". */
const VERDICTS = [
	"clean",
	"contradictions_found",
	"nothing_to_verify",
] as const;

/** iterations_used's range; the skill's max_iterations is far below it. */
const MAX_ITERATIONS = 100;

/** The most claims one audit may report, and each of its counts. */
const MAX_CLAIMS = 1000;

/** One session's counts, by metric. Zero counts are left out. */
export type SessionQuality = Partial<Record<QualityMetric, number>>;

/**
 * What one event's payload gave the fold. Each value is as the payload held
 * it, checked in the fold, except `task`, which is kept only if it is a
 * string, for the threshold join.
 */
export type QualityRecord =
	| { kind: "tribunal.session.start"; task?: string; threshold: unknown }
	| {
			kind: "tribunal.session.complete";
			task?: string;
			outcome: unknown;
			score: unknown;
			iterations: unknown;
	  }
	| { kind: "tribunal.gate.blocked"; reason: unknown }
	| {
			kind: "assayer.audit.complete";
			claims: unknown;
			corroborated: unknown;
			contradicted: unknown;
			unverified: unknown;
			verdict: unknown;
	  };

/**
 * The fields this category reads from one event's payload, or null for an
 * event it doesn't read or a payload that isn't an object.
 *
 * The allowlist, per event: `task_id` and `score_threshold` on a start;
 * `task_id`, `outcome`, `final_score` and `iterations_used` on a completion;
 * `reason` on a block; `claim_count`, `corroborated`, `contradicted`,
 * `unverified` and `verdict` on an audit. Nothing else of a payload can reach
 * the fold: `failed_criterion`, `iteration_id`, `audit_id`, `total_cost_usd`
 * and the durations are never read.
 */
export function qualityOf(
	eventType: string,
	payload: unknown,
): QualityRecord | null {
	if (typeof payload !== "object" || payload === null) return null;
	if (Array.isArray(payload)) return null;
	const p = payload as Record<string, unknown>;
	const task = typeof p.task_id === "string" ? p.task_id : undefined;
	switch (eventType) {
		case THRESHOLD_EVENT:
			return { kind: THRESHOLD_EVENT, task, threshold: p.score_threshold };
		case "tribunal.session.complete":
			return {
				kind: eventType,
				task,
				outcome: p.outcome,
				score: p.final_score,
				iterations: p.iterations_used,
			};
		case "tribunal.gate.blocked":
			return { kind: eventType, reason: p.reason };
		case "assayer.audit.complete":
			return {
				kind: eventType,
				claims: p.claim_count,
				corroborated: p.corroborated,
				contradicted: p.contradicted,
				unverified: p.unverified,
				verdict: p.verdict,
			};
		default:
			return null;
	}
}

/** `value` if it is one of `allowed`, else `other`: never the raw string. */
function oneOf<T extends string>(
	allowed: readonly T[],
	value: unknown,
): T | "other" {
	return (allowed as readonly unknown[]).includes(value)
		? (value as T)
		: "other";
}

/** The tenth a final score counts in, or null outside 0..1. 1.0 is in b9. */
function scoreBucket(score: unknown): QualityMetric | null {
	if (typeof score !== "number" || !Number.isFinite(score)) return null;
	if (score < 0 || score > 1) return null;
	return `tribunal.score.b${Math.min(9, Math.floor(score * 10))}` as QualityMetric;
}

/**
 * A threshold in thousandths, or null. One that rounds to 0 is null too: the
 * API stores thresholds from 1 to 1000, and a threshold of 0 passes every
 * score, which no rubric sets.
 */
function thousandths(threshold: unknown): number | null {
	if (typeof threshold !== "number" || !Number.isFinite(threshold)) {
		return null;
	}
	if (threshold < 0 || threshold > 1) return null;
	const t = Math.round(threshold * 1000);
	return t >= 1 ? t : null;
}

const whole = (n: unknown, low: number, high: number): n is number =>
	Number.isInteger(n) && (n as number) >= low && (n as number) <= high;

/**
 * One session's records as the flat map the API stores. Null when the
 * session had no quality event at all, so no quality never reads as zero; a
 * tribunal.session.start alone is not one.
 */
export function foldQuality(
	records: Iterable<QualityRecord>,
): SessionQuality | null {
	const list = [...records];

	// The join, first, so a start logged after its completion still counts.
	// A Map, as in foldTiming: the key is log input.
	const thresholds = new Map<string, unknown>();
	for (const r of list) {
		if (r.kind === THRESHOLD_EVENT && r.task !== undefined) {
			thresholds.set(r.task, r.threshold);
		}
	}

	const counts = new Map<QualityMetric, number>();
	const add = (metric: QualityMetric, n = 1) =>
		counts.set(
			metric,
			Math.min(MAX_QUALITY_COUNT, (counts.get(metric) ?? 0) + n),
		);
	let seen = false;
	let runs = 0;
	let lowest: number | null = null;
	let highest: number | null = null;

	for (const r of list) {
		if (r.kind === "tribunal.session.complete") {
			seen = true;
			// Past the count cap a run is no longer added anywhere, so the
			// score buckets never outnumber the runs.
			if (runs >= MAX_QUALITY_COUNT) continue;
			runs += 1;
			add(`tribunal.run.${oneOf(OUTCOMES, r.outcome)}`);

			const bucket = scoreBucket(r.score);
			add(bucket ?? "tribunal.dropped");

			if (whole(r.iterations, 1, MAX_ITERATIONS)) {
				add("tribunal.iterations.sum", r.iterations);
				counts.set(
					"tribunal.iterations.max",
					Math.max(counts.get("tribunal.iterations.max") ?? 0, r.iterations),
				);
			} else {
				add("tribunal.dropped");
			}

			// A run with no start, or no task id, ran against a threshold this
			// log doesn't hold: it gets none, and isn't a dropped value.
			if (r.task !== undefined && thresholds.has(r.task)) {
				const t = thousandths(thresholds.get(r.task));
				if (t === null) {
					add("tribunal.dropped");
				} else {
					lowest = Math.min(lowest ?? t, t);
					highest = Math.max(highest ?? t, t);
				}
			}
		} else if (r.kind === "tribunal.gate.blocked") {
			seen = true;
			add(`tribunal.blocked.${oneOf(REASONS, r.reason)}`);
		} else if (r.kind === "assayer.audit.complete") {
			seen = true;
			const { claims, corroborated, contradicted, unverified } = r;
			if (
				!whole(claims, 0, MAX_CLAIMS) ||
				!whole(corroborated, 0, MAX_CLAIMS) ||
				!whole(contradicted, 0, MAX_CLAIMS) ||
				!whole(unverified, 0, MAX_CLAIMS) ||
				corroborated + contradicted + unverified > claims
			) {
				add("assayer.dropped");
				continue;
			}
			// Past the cap an audit's claims are no longer added anywhere, so
			// the three never outnumber the total.
			if (
				(counts.get("assayer.claims.total") ?? 0) + claims >
				MAX_QUALITY_COUNT
			) {
				continue;
			}
			add(`assayer.audit.${oneOf(VERDICTS, r.verdict)}`);
			add("assayer.claims.total", claims);
			add("assayer.claims.corroborated", corroborated);
			add("assayer.claims.contradicted", contradicted);
			add("assayer.claims.unverified", unverified);
		}
	}

	if (!seen) return null;
	if (lowest !== null && highest !== null) {
		counts.set("tribunal.threshold.min", lowest);
		counts.set("tribunal.threshold.max", highest);
	}
	// In the vocabulary's order, and without the zeros: `{}` is never sent.
	const out: SessionQuality = {};
	for (const metric of QUALITY_METRICS) {
		const n = counts.get(metric) ?? 0;
		if (n > 0) out[metric] = n;
	}
	return out;
}
