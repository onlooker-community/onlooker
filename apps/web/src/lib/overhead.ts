import type { SpendOverhead } from "../api/spendApi";
import { plural } from "./sessionRollup";

// Plugins' own model calls on the Spend page (ONL-376). Each is a nested
// claude -p a plugin makes for itself, with hooks off, so no session's
// transcript includes it and the session estimate never counts it. The page
// shows the two apart; nothing here adds one to the other.

/** Where the CLI counts a plugin or purpose outside its fixed lists. */
const OTHER = "(other)";

/**
 * What each purpose is for, in words, keyed by the schema's enum (the same
 * list as OVERHEAD_PURPOSES in @onlooker/plugin-health; a test holds them
 * together).
 */
export const PURPOSE_LABELS: Record<string, string> = {
	transcript_extract: "Pulling decisions out of a transcript",
	claim_extract: "Finding claims to check",
	contradiction_scan: "Looking for contradicting instructions",
	stale_ref_scan: "Looking for stale references",
	scope_collision_scan: "Looking for instructions that collide",
	intent_eval: "Checking a write against intent",
	brief_synthesis: "Writing the weekly brief",
	memory_classify: "Sorting a memory",
	lesson_transform: "Turning a memory into a lesson",
	lesson_judge: "Judging a lesson",
	intent_document: "Writing down what a session set out to do",
	stop_judge: "Judging work before a session stops",
	injection_eval: "Checking for prompt injection",
	judge_spread_measure: "Measuring how judges spread",
	pairwise_measure: "Measuring pairwise judging",
	[OTHER]: "Other calls",
};

/** A purpose in words; one this page doesn't know is shown as itself. */
export function purposeName(purpose: string): string {
	return PURPOSE_LABELS[purpose] ?? purpose;
}

/** A plugin's name, with the CLI's bucket for the rest in words. */
export function pluginName(plugin: string): string {
	return plugin === OTHER ? "Other plugins" : plugin;
}

/**
 * Overhead's share of everything the paired sessions cost: their own estimate
 * plus their plugins' calls. Null with no session carrying both, where a
 * share would read as all overhead or none.
 */
export function overheadShare(overhead: SpendOverhead): number | null {
	const { sessions, session_usd, overhead_usd } = overhead.paired;
	const total = session_usd + overhead_usd;
	if (sessions === 0 || total === 0) return null;
	return overhead_usd / total;
}

/**
 * The sentences under the lead, each only when it has something to say: calls
 * that failed (and still cost), calls with no counts (so the total runs low),
 * and models with no list price.
 */
export function overheadNotes(overhead: SpendOverhead): string[] {
	const notes: string[] = [];
	const { failed, timed_out, unmeasured } = overhead.calls;
	const failing = failed + timed_out;
	if (failing > 0) {
		notes.push(
			`${plural(failing, "call")} failed or timed out. A failed call still used tokens, and they are counted.`,
		);
	}
	if (unmeasured > 0) {
		notes.push(
			`${plural(unmeasured, "call")} reported no token counts, most of them timed out, so this total runs low.`,
		);
	}
	if (overhead.unpriced_models.length > 0) {
		notes.push(
			`Some calls used a model with no list price here (${overhead.unpriced_models.join(", ")}). Their tokens are counted, and left out of every dollar figure.`,
		);
	}
	return notes;
}
