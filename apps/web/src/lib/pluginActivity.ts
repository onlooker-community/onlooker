/**
 * What each plugin did in one session, from its per-type counts (ONL-190).
 *
 * The row's old evidence line counted events per prefix - "19 memory · 8
 * historian" - which says how often something fired and nothing about whether
 * it did its job. Historian firing eight times could be eight results surfaced
 * or eight empty retrievals. The schema's role map (@onlooker-community/schema
 * 3.3, ONL-191) is what tells those apart from the type alone, which is all a
 * session summary keeps.
 */

import { pluginTallies } from "@onlooker/plugin-health";
import { type Shape, type ShapeStyle, topShape } from "./sessionRollup";

// Re-exported so lib/pluginRollup.ts and lib/installedPlugins.ts keep their
// imports. The definitions moved to packages/plugin-health (ONL-327).
export {
	type PluginTally,
	pluginOf,
	pluginTallies,
} from "@onlooker/plugin-health";

export interface PluginActivity {
	/** Output events per plugin - the row's leading line. */
	produced: Shape;
	/** Plugins that only started and completed: they ran and found nothing. */
	idle: string[];
	/** Plugins that skipped and produced nothing. */
	skipped: string[];
	/** Failures per plugin, largest first, whatever else the plugin did. */
	failed: { plugin: string; count: number }[];
	/**
	 * Plugins whose every type is unknown to the schema this app was built
	 * with - a plugin newer than the web app. Named so a session that ran one
	 * does not read as having run nothing.
	 */
	unclassified: string[];
}

const byName = (a: string, b: string) => a.localeCompare(b);

/**
 * Null when the session carried no per-type counts - a CLI older than 2.12.0 -
 * so the row can fall back to prefixes instead of claiming nothing ran.
 */
export function pluginActivity(
	countsByType: Record<string, number>,
	limit: number,
	style: ShapeStyle = "count-first",
): PluginActivity | null {
	if (Object.keys(countsByType).length === 0) return null;

	const all = [...pluginTallies(countsByType).entries()];
	// Output is the stronger statement, so a plugin that produced is named
	// there and nowhere else on the line - except for failures, which are
	// worth saying beside output.
	const quiet = all.filter(([, t]) => t.output === 0);

	return {
		produced: topShape(
			Object.fromEntries(
				all.filter(([, t]) => t.output > 0).map(([p, t]) => [p, t.output]),
			),
			limit,
			style,
		),
		skipped: quiet
			.filter(([, t]) => t.skipped > 0)
			.map(([p]) => p)
			.sort(byName),
		idle: quiet
			.filter(([, t]) => t.skipped === 0 && t.lifecycle > 0)
			.map(([p]) => p)
			.sort(byName),
		failed: all
			.filter(([, t]) => t.failed > 0)
			.map(([plugin, t]) => ({ plugin, count: t.failed }))
			.sort((a, b) => b.count - a.count || byName(a.plugin, b.plugin)),
		unclassified: quiet
			.filter(
				([, t]) =>
					t.unknown > 0 &&
					t.skipped === 0 &&
					t.lifecycle === 0 &&
					t.failed === 0,
			)
			.map(([p]) => p)
			.sort(byName),
	};
}
