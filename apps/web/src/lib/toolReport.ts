import type { ToolsReport } from "../api/toolsApi";
import { formatRatio, judge, type Stat } from "./efficiency";
import { plural } from "./sessionRollup";
import { toolLabel } from "./sessionTools";
import { formatShare } from "./spend";

// The By tool view's tables and stats (ONL-377). The API sends sums; rates,
// order and words are made here. See
// docs/superpowers/specs/2026-12-18-derived-metrics-design.md.

/** Below this many calls a tool's failures are counts, not a rate. */
export const MIN_CALLS = 20;

/** The CLI's per-session bucket, and the report's, for tools past a cap. */
const OTHER = "(other)";

export interface ToolRow {
	tool: string;
	label: string;
	calls: number;
	failed: number;
	/** Null below MIN_CALLS. */
	rate: number | null;
	text: string;
}

/** Most failures first, then most calls; "Other tools" always last. */
export function toolRows(report: ToolsReport): ToolRow[] {
	return report.tools
		.map((t) => {
			const rate = t.calls >= MIN_CALLS ? t.failed / t.calls : null;
			return {
				tool: t.tool,
				label: t.tool === OTHER ? "Other tools" : toolLabel(t.tool, null),
				calls: t.calls,
				failed: t.failed,
				rate,
				text:
					rate === null
						? `${t.failed.toLocaleString()} of ${t.calls.toLocaleString()}, too few calls for a rate`
						: formatShare(rate),
			};
		})
		.sort(
			(a, b) =>
				Number(a.tool === OTHER) - Number(b.tool === OTHER) ||
				b.failed - a.failed ||
				b.calls - a.calls ||
				a.label.localeCompare(b.label),
		);
}

export interface ProgramRow {
	label: string;
	failures: number;
	sessions: number;
	/** Of every failed Bash call; null when none is on record. */
	share: number | null;
}

/** Bash failures by program, in the API's order: most first. */
export function programRows(report: ToolsReport): ProgramRow[] {
	const { failures, bash_failed } = report.programs;
	return failures.map((p) => ({
		label: p.program ?? "Programs not on the list",
		failures: p.failures,
		sessions: p.sessions,
		share: bash_failed > 0 ? p.failures / bash_failed : null,
	}));
}

/** Said when the CLI capped some session's marks, so counts run low. */
export function programNote(report: ToolsReport): string | null {
	const capped = report.programs.capped_sessions;
	return capped > 0
		? `In ${plural(capped, "session")} the CLI kept only its first 100 marks, so these counts run low.`
		: null;
}

/**
 * Steering load: tool calls per prompt (prompts per call, turned over to read
 * as a count), and prompts per commit.
 */
export function steeringStats(report: ToolsReport): [Stat, Stat] {
	const { per_call, per_commit } = report.steering;
	const sessions = (n: number) => plural(n, "session");

	const call = "tool calls per prompt";
	let perCall: Stat;
	switch (judge(per_call.sessions, per_call.calls)) {
		case "figure":
			perCall = {
				value: formatRatio(per_call.calls / per_call.prompts),
				label: `${call}, over ${sessions(per_call.sessions)}`,
			};
			break;
		case "thin":
			perCall = {
				value: "–",
				label: `${call}: ${sessions(per_call.sessions)}, too few to say`,
			};
			break;
		case "none":
			perCall = {
				value: "–",
				label: `${call}: no tool calls from ${sessions(per_call.sessions)}`,
			};
			break;
		default:
			perCall = { value: "–", label: `${call}: nothing on record` };
	}

	const commit = "prompts per commit";
	let perCommit: Stat;
	switch (judge(per_commit.sessions, per_commit.commits)) {
		case "figure":
			perCommit = {
				value: formatRatio(per_commit.prompts / per_commit.commits),
				label: `${commit}, over ${sessions(per_commit.sessions)}`,
			};
			break;
		case "thin":
			perCommit = {
				value: "–",
				label: `${commit}: ${sessions(per_commit.sessions)}, too few to say`,
			};
			break;
		case "none":
			perCommit = {
				value: "–",
				label: `${commit}: no commits from ${sessions(per_commit.sessions)}`,
			};
			break;
		default:
			perCommit = { value: "–", label: `${commit}: nothing on record` };
	}
	return [perCall, perCommit];
}
