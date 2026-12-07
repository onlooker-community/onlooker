/**
 * Which Onlooker plugins are installed, and which of them were silent, for
 * the home page's Plugins panel (ONL-298).
 */

import { EMITTERS } from "@onlooker/plugin-health";
import type { Machine } from "../api/machinesApi";
import type { SessionSummary } from "../api/sessionsApi";

// Moved to packages/plugin-health so the API's plugin pages use the same rule
// (ONL-327). Re-exported so HomePage's imports don't change.
export { EMITTERS, installedOnlookerPlugins } from "@onlooker/plugin-health";

/** Machines whose inventory can say what is installed: live, and reported. */
export function reportingMachines(machines: Machine[]): Machine[] {
	return machines.filter(
		(machine) =>
			machine.revoked_at === null &&
			machine.removed_at === null &&
			machine.inventory_at !== null,
	);
}

/**
 * Installed plugins no session in `sessions` carried an event from. Heard is
 * read from counts_by_prefix and plugins, which every CLI version sends,
 * rather than counts_by_type, which older ones do not.
 */
export function silentPlugins(
	installed: string[],
	sessions: SessionSummary[],
): string[] {
	const heard = new Set<string>();
	for (const session of sessions) {
		for (const prefix of Object.keys(session.counts_by_prefix))
			heard.add(prefix);
		for (const plugin of session.plugins) heard.add(plugin);
	}
	return installed.filter((name) => EMITTERS.has(name) && !heard.has(name));
}
