/**
 * Each plugin's events by role, from one session's per-type counts.
 *
 * Shared by apps/api (the plugin pages' weekly counts, ONL-327) and apps/web
 * (session rows, the home panel) so the two can't disagree about what a
 * failure is. Moved here from apps/web/src/lib/pluginActivity.ts.
 *
 * Imported from the schema's `event-roles` subpath, never its root: the root
 * re-exports the validator, which loads node:fs and cannot run in a browser
 * or a Worker.
 */

import { roleOf } from "@onlooker-community/schema/event-roles";

export interface PluginTally {
	output: number;
	skipped: number;
	failed: number;
	lifecycle: number;
	unknown: number;
}

/** "curator.scan.complete" -> "curator"; the same split counts_by_prefix uses. */
export function pluginOf(type: string): string {
	const dot = type.indexOf(".");
	return dot === -1 ? type : type.slice(0, dot);
}

/**
 * Each plugin's events by role, from one session's per-type counts. Observed
 * events are the harness rather than a plugin, so they are left out.
 *
 * Exported for the home page's week (lib/pluginRollup.ts), which sums these
 * across sessions: the strings pluginActivity formats cannot be added up.
 */
export function pluginTallies(
	countsByType: Record<string, number>,
): Map<string, PluginTally> {
	// A Map rather than an object literal: the plugin segment is whatever the
	// event log carried, and "__proto__" or "constructor" would read through
	// Object.prototype on a plain object.
	const tallies = new Map<string, PluginTally>();
	for (const [type, count] of Object.entries(countsByType)) {
		const role = roleOf(type);
		// The harness rather than a plugin - see the role's definition in the
		// schema.
		if (role === "observed") continue;

		const plugin = pluginOf(type);
		const tally = tallies.get(plugin) ?? {
			output: 0,
			skipped: 0,
			failed: 0,
			lifecycle: 0,
			unknown: 0,
		};
		tally[role ?? "unknown"] += count;
		tallies.set(plugin, tally);
	}
	return tallies;
}
