/**
 * Which Onlooker plugins an inventory says are installed, shared by the home
 * panel and the plugin pages (ONL-298, ONL-327).
 */

import { EVENT_TYPE_ROLES } from "@onlooker-community/schema/event-roles";
import { pluginOf } from "./tallies";

/** Plugins from any other marketplace never emit Onlooker events. */
export const ONLOOKER_MARKETPLACE = "onlooker-community";

/**
 * Plugins the schema names an event of their own for. A plugin outside this
 * set, like ecosystem, never emits under its own name, so "no events this
 * week" would be true of it every week.
 */
export const EMITTERS: ReadonlySet<string> = new Set(
	Object.entries(EVENT_TYPE_ROLES)
		.filter(([, role]) => role !== "observed")
		.map(([type]) => pluginOf(type)),
);

/**
 * As much of the CLI's inventory document as this reads. Structural, so web's
 * Inventory and the API's parsed document both fit without a shared type.
 */
export interface InventoryLike {
	plugins: { id: string; scopes: { enabled: boolean | null }[] }[];
}

/**
 * Onlooker plugins on in some scope of some machine, by bare name. `enabled`
 * null counts: the CLI could not tell, and dropping it would hide a plugin
 * that may be on.
 */
export function installedOnlookerPlugins(
	inventories: InventoryLike[],
): string[] {
	const names = new Set<string>();
	for (const inventory of inventories) {
		for (const plugin of inventory.plugins) {
			const at = plugin.id.lastIndexOf("@");
			if (at === -1 || plugin.id.slice(at + 1) !== ONLOOKER_MARKETPLACE)
				continue;
			if (plugin.scopes.some((scope) => scope.enabled !== false))
				names.add(plugin.id.slice(0, at));
		}
	}
	return [...names].sort((a, b) => a.localeCompare(b));
}
