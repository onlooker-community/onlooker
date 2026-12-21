import {
	emptyBucketed,
	estimate,
	merge,
	OTHER_AGENT,
	type SessionSubagents,
} from "@onlooker/plugin-health";
import type { SpendSubagents } from "../api/spendApi";
import { formatUsd } from "./money";
import { formatDuration } from "./pluginSpeed";
import { plural } from "./sessionRollup";
import { formatShare } from "./spend";

// Reading which kinds of subagent a session ran (ONL-382): the sentences for
// the Spend page and the session page. Their tokens are already in the
// session's usage, so every figure here is part of a total, never added to
// one. See docs/superpowers/specs/2026-12-20-local-data-categories-design.md.

/** An agent's name, with the CLI's bucket for the rest in words. */
export function agentName(agent: string): string {
	return agent === OTHER_AGENT ? "Other agents" : agent;
}

/**
 * Subagents' share of the estimate of the sessions with both on record. Null
 * with none, where a share would read as all subagents or none.
 */
export function subagentShare(subagents: SpendSubagents): number | null {
	const { sessions, session_usd, subagent_usd } = subagents.paired;
	if (sessions === 0 || session_usd === 0) return null;
	return Math.min(1, subagent_usd / session_usd);
}

/**
 * The Spend panel's lead, e.g. "Subagents used about $4.10 of the $16.40
 * these 3 sessions cost, 25% of it."
 */
export function subagentsLead(subagents: SpendSubagents): string {
	const share = subagentShare(subagents);
	if (share === null) {
		return `Subagents ran ${plural(subagents.runs, "time")} across ${plural(subagents.sessions_with_subagents, "session")}, for about ${formatUsd(subagents.usd)}.`;
	}
	const { sessions, session_usd, subagent_usd } = subagents.paired;
	const these = sessions === 1 ? "this session" : `these ${sessions} sessions`;
	return `Subagents used about ${formatUsd(subagent_usd)} of the ${formatUsd(session_usd)} ${these} cost, ${formatShare(share)} of it.`;
}

/**
 * The session page's sentence, e.g. "Ran 9 subagents (8 finished), mostly
 * general-purpose, about 50s each."
 */
export function sessionSubagentsLine(subagents: SessionSubagents): string {
	const agents = Object.entries(subagents);
	const runs = agents.reduce((sum, [, a]) => sum + a.runs, 0);
	const finished = agents.reduce((sum, [, a]) => sum + a.finished, 0);
	const ran = `Ran ${plural(runs, "subagent")}`;
	const done =
		finished === runs ? "" : ` (${finished.toLocaleString()} finished)`;
	const [top] = [...agents].sort(([, a], [, b]) => b.runs - a.runs);
	// Unlisted agents are no one kind, so they are never named as one.
	const kind =
		top[0] === OTHER_AGENT
			? ""
			: agents.length === 1
				? `, all ${top[0]}`
				: top[1].runs * 2 > runs
					? `, mostly ${top[0]}`
					: "";
	const timed = agents.reduce(
		(sum, [, a]) => (a.duration === null ? sum : merge(sum, a.duration)),
		emptyBucketed(),
	);
	const typical = estimate(timed, 0.5);
	const each =
		typical === null ? "" : `, about ${formatDuration(typical)} each`;
	return `${ran}${done}${kind}${each}.`;
}
