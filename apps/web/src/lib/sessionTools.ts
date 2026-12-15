import type {
	SessionToolsView,
	ToolMarkView,
	ToolRepeat,
} from "../api/sessionsApi";
import { times } from "./sessionDetail";
import { plural } from "./sessionRollup";

// The words and positions on a session's tool sections (ONL-355), kept apart
// from the page so each can be tested without rendering it. Names and counts
// only: nothing here ever sees what was passed to a tool.

/** A run this long or longer is a loop, not a retry. */
const LOOP = 3;

/**
 * How a tool reads on the page. Bash carries its program ("Bash · pnpm"); an
 * MCP name `mcp__<server>__<tool>` reads "<server> · <tool>", split on the
 * first and the last separator since a server's name can hold one too. Any
 * other name is shown as it came.
 */
export function toolLabel(tool: string, program: string | null): string {
	let name = tool;
	if (tool.startsWith("mcp__")) {
		const rest = tool.slice("mcp__".length);
		const last = rest.lastIndexOf("__");
		if (last > 0 && last + 2 < rest.length) {
			name = `${rest.slice(0, last)} · ${rest.slice(last + 2)}`;
		}
	}
	return program ? `${name} · ${program}` : name;
}

/** A clock time in `tz`, in the form the page's header uses. */
export function clockTime(iso: string, tz: string): string {
	return new Date(iso).toLocaleTimeString(undefined, {
		hour: "numeric",
		minute: "2-digit",
		timeZone: tz,
	});
}

export interface LeadLoop {
	label: string;
	failures: number;
	recovered: boolean;
}

/**
 * The lead's figures. `failed` is null when nothing failed. `loop` is the
 * longest run of three or more that passed in the end, or failing that the
 * longest that didn't; the earlier one wins a tie. A cut run is neither, so
 * it is never the loop.
 */
export function toolLead(view: SessionToolsView): {
	calls: string;
	failed: string | null;
	loop: LeadLoop | null;
} {
	const longest = (recovered: boolean) =>
		view.repeats
			.filter(
				(r) =>
					!r.cut &&
					r.failures >= LOOP &&
					(r.recovered_at !== null) === recovered,
			)
			.reduce<ToolRepeat | null>(
				(best, r) => (best === null || r.failures > best.failures ? r : best),
				null,
			);
	const pick = longest(true) ?? longest(false);
	return {
		calls: plural(view.calls, "tool call"),
		failed: view.failed > 0 ? view.failed.toLocaleString() : null,
		loop: pick
			? {
					label: toolLabel(pick.tool, pick.program),
					failures: pick.failures,
					recovered: pick.recovered_at !== null,
				}
			: null,
	};
}

/** Whole minutes from first failure to pass, never under one. */
function minutesCost(r: ToolRepeat): number {
	const ms =
		new Date(r.recovered_at ?? r.last_at).getTime() -
		new Date(r.first_at).getTime();
	return Math.max(1, Math.round(ms / 60_000));
}

/**
 * "Worth a look" lines, at most three: loops first in the order they began,
 * then runs of two that were never tried again. A run of two that passed is a
 * retry that worked, and not worth a look. A cut run is left out: whether it
 * passed is not known, so neither "did not pass" nor "not tried again" holds.
 */
export function toolFindings(view: SessionToolsView, tz: string): string[] {
	const known = view.repeats.filter((r) => !r.cut);
	const loops = known.filter((r) => r.failures >= LOOP);
	const stalls = known.filter(
		(r) => r.failures === 2 && r.recovered_at === null,
	);
	return [...loops, ...stalls].slice(0, 3).map((r) => {
		const label = toolLabel(r.tool, r.program);
		const t1 = clockTime(r.first_at, tz);
		const t2 = clockTime(r.last_at, tz);
		if (r.failures < LOOP) {
			return `${label} failed twice, at ${t1} and ${t2}, and was not tried again.`;
		}
		const head = `A ${label} call failed ${times(r.failures)} in a row from ${t1} to ${t2}`;
		return r.recovered_at === null
			? `${head}, and did not pass.`
			: `${head}, then passed at ${clockTime(r.recovered_at, tz)}. It cost about ${plural(minutesCost(r), "minute")}.`;
	});
}

/**
 * The strip's span in epoch ms: the session's start to its end, or to the
 * last mark while it runs, or a minute when there's nothing else to go on.
 * It widens to take in every mark. The recorded start can be later than the
 * transcript's first call, and a clamped mark would sit at the edge.
 */
function timelineSpan(
	view: SessionToolsView,
	startedAt: string,
	endedAt: string | null,
): { start: number; end: number } {
	const times = view.marks.map((mark) => new Date(mark.at).getTime());
	const recorded = new Date(startedAt).getTime();
	const start = Math.min(recorded, ...times);
	const end = Math.max(
		endedAt
			? new Date(endedAt).getTime()
			: times.length > 0
				? recorded
				: recorded + 60_000,
		...times,
	);
	return { start, end };
}

function pctAt(ms: number, span: { start: number; end: number }): number {
	const width = span.end - span.start;
	if (!(width > 0)) return 0;
	return Math.min(100, Math.max(0, ((ms - span.start) / width) * 100));
}

/** Each mark's place along the strip, 0 to 100. */
export function timelinePlacement(
	view: SessionToolsView,
	startedAt: string,
	endedAt: string | null,
): { pct: number; mark: ToolMarkView }[] {
	const span = timelineSpan(view, startedAt, endedAt);
	return view.marks.map((mark) => ({
		pct: pctAt(new Date(mark.at).getTime(), span),
		mark,
	}));
}

export interface TimelineTick {
	pct: number;
	label: string;
	/** The ends sit inside the strip; the rest center on their time. */
	align: "start" | "center" | "end";
	/** Kept on a narrow screen, where five labels would collide. */
	narrow: boolean;
}

/**
 * Five clock times, evenly spaced along the strip. A narrow screen keeps
 * only the start, the middle and the end.
 */
export function timelineTicks(
	view: SessionToolsView,
	startedAt: string,
	endedAt: string | null,
	tz: string,
): TimelineTick[] {
	const { start, end } = timelineSpan(view, startedAt, endedAt);
	return [0, 1, 2, 3, 4].map((i) => ({
		pct: i * 25,
		label: clockTime(
			new Date(start + ((end - start) * i) / 4).toISOString(),
			tz,
		),
		align: i === 0 ? "start" : i === 4 ? "end" : "center",
		narrow: i % 2 === 0,
	}));
}

/** What one mark in the list was. */
export function markStatus(mark: ToolMarkView): string {
	if (mark.failed) {
		return mark.run
			? `Failed, ${mark.run.index} of ${mark.run.of}`
			: "Failed once";
	}
	return mark.after
		? `Passed, after ${plural(mark.after, "failure")}`
		: "Passed";
}

/** The strip's text alternative: every mark, in order. */
export function timelineLabel(view: SessionToolsView, tz: string): string {
	return view.marks
		.map((mark) => {
			const what = mark.failed
				? "failed"
				: mark.after
					? `passed after ${plural(mark.after, "failure")}`
					: "passed";
			return `${clockTime(mark.at, tz)}, ${toolLabel(mark.tool, mark.program)} ${what}`;
		})
		.join("; ");
}

/**
 * Said when the CLI capped the marks, so the list isn't taken as whole. It
 * names failures when some were dropped; when every failure was kept, only
 * later passes can be missing, so it names the marks.
 */
export function cappedNote(view: SessionToolsView): string | null {
	if (view.failure_marks < view.failed) {
		return `Showing the first ${view.failure_marks.toLocaleString()} failures of ${view.failed.toLocaleString()}.`;
	}
	return view.capped
		? `Showing the first ${view.marks.length.toLocaleString()} marks; later ones were not kept.`
		: null;
}

/** A "Repeated failures" row's badge: what it says and how it is colored. */
export function repeatBadge(r: ToolRepeat): {
	text: string;
	tone: "ok" | "danger" | "neutral";
} {
	if (r.cut) return { text: "Not known: the list was cut", tone: "neutral" };
	return r.recovered_at === null
		? { text: "Did not recover", tone: "danger" }
		: { text: "Recovered", tone: "ok" };
}

/** One "Repeated failures" row's sentence. */
export function repeatSentence(r: ToolRepeat, tz: string): string {
	return `The same call failed ${r.failures.toLocaleString()} times in a row, from ${clockTime(r.first_at, tz)} to ${clockTime(r.last_at, tz)}.`;
}

export interface ShareRow {
	tool: string;
	label: string;
	calls: number;
	failed: number;
	/** Of every call in the session, 0 to 100. */
	sharePct: number;
}

/** "Tools used" rows, in the API's order: most calls first. */
export function shareRows(view: SessionToolsView): ShareRow[] {
	return view.tools.map((t) => ({
		tool: t.tool,
		label: toolLabel(t.tool, null),
		calls: t.calls,
		failed: t.failed,
		sharePct: view.calls > 0 ? (t.calls / view.calls) * 100 : 0,
	}));
}
