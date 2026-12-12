/**
 * How one machine's plugins compare with the same plugins on the account's
 * other machines, for the machine's own page.
 *
 * Pure: the page hands it inventories it already read. Versions compare with
 * the API's own compareVersions, so 0.10.0 is newer than 0.9.2 here exactly as
 * it is in the plugin pages' version panel. A plugin installed in several
 * scopes is compared by its newest copy on each side: the question is whether
 * this machine could run what the others run, and one up-to-date scope says
 * it can.
 */

import { compareVersions } from "@onlooker/plugin-health";
import type { InventoryPlugin, InventoryScope } from "../api/machinesApi";

const stringOrNull = (value: unknown): string | null =>
	typeof value === "string" ? value : null;

function wellFormedScope(value: unknown): InventoryScope | null {
	if (typeof value !== "object" || value === null) return null;
	const s = value as Record<string, unknown>;
	if (typeof s.scope !== "string" || typeof s.version !== "string") {
		return null;
	}
	return {
		scope: s.scope,
		version: s.version,
		git_commit_sha: stringOrNull(s.git_commit_sha),
		installed_at: stringOrNull(s.installed_at),
		last_updated: stringOrNull(s.last_updated),
		enabled: typeof s.enabled === "boolean" ? s.enabled : null,
	};
}

/**
 * The entries of a stored inventory this page can read. PUT /machine/inventory
 * checks only that `plugins` is an array, so an old or buggy CLI can store
 * anything inside it, and the comparison runs during render: one bad entry on
 * any machine would otherwise take down every machine's page. A scope missing
 * its name or version is dropped, and so is a plugin left with none.
 */
export function wellFormedPlugins(plugins: unknown): InventoryPlugin[] {
	if (!Array.isArray(plugins)) return [];
	return plugins.flatMap((value) => {
		if (typeof value !== "object" || value === null) return [];
		const p = value as Record<string, unknown>;
		if (typeof p.id !== "string" || !Array.isArray(p.scopes)) return [];
		const scopes = p.scopes.flatMap((s) => wellFormedScope(s) ?? []);
		return scopes.length > 0 ? [{ id: p.id, scopes }] : [];
	});
}

/** Another machine's reported plugins, with enough of it to name it. */
export interface OtherInventory {
	machine: { id: string; name: string };
	plugins: InventoryPlugin[];
}

export type Comparison =
	| { kind: "same" }
	| { kind: "ahead" }
	/** `version` is the newest elsewhere, and `machine` names where. */
	| { kind: "behind"; version: string; machine: string }
	/** Other machines reported, and none of them has this plugin. */
	| { kind: "only-here" }
	/** No other machine has reported anything to compare with. */
	| { kind: "none" };

export interface PluginRow {
	plugin: InventoryPlugin;
	/** Every scope's version, in the order the inventory lists them. */
	versions: string[];
	comparison: Comparison;
}

/** The newest version among a plugin's scopes, or null with no scopes. */
export function newestVersion(plugin: InventoryPlugin): string | null {
	let newest: string | null = null;
	for (const { version } of plugin.scopes) {
		if (newest === null || compareVersions(version, newest) > 0) {
			newest = version;
		}
	}
	return newest;
}

/** The newest copy of a plugin on any other machine, and which one has it. */
function newestElsewhere(
	id: string,
	others: OtherInventory[],
): { version: string; machine: string } | null {
	let best: { version: string; machine: string } | null = null;
	for (const { machine, plugins } of others) {
		const match = plugins.find((p) => p.id === id);
		const version = match ? newestVersion(match) : null;
		if (version === null) continue;
		if (best === null || compareVersions(version, best.version) > 0) {
			best = { version, machine: machine.name };
		}
	}
	return best;
}

function compare(
	plugin: InventoryPlugin,
	others: OtherInventory[],
): Comparison {
	if (others.length === 0) return { kind: "none" };
	const here = newestVersion(plugin);
	const there = newestElsewhere(plugin.id, others);
	if (here === null || there === null) return { kind: "only-here" };
	const order = compareVersions(here, there.version);
	if (order < 0) return { kind: "behind", ...there };
	if (order > 0) return { kind: "ahead" };
	return { kind: "same" };
}

/** This machine's plugins, each compared; behind first, then by name. */
export function comparePlugins(
	plugins: InventoryPlugin[],
	others: OtherInventory[],
): PluginRow[] {
	return plugins
		.map((plugin) => ({
			plugin,
			versions: plugin.scopes.map((s) => s.version),
			comparison: compare(plugin, others),
		}))
		.sort(
			(a, b) =>
				Number(b.comparison.kind === "behind") -
					Number(a.comparison.kind === "behind") ||
				a.plugin.id.localeCompare(b.plugin.id),
		);
}

/**
 * Installed but switched off everywhere it is known. `enabled: null` is a
 * project the machine could not read, not a plugin switched off, so a plugin
 * known nowhere is not called disabled.
 */
export function isDisabled(plugin: InventoryPlugin): boolean {
	const known = plugin.scopes.filter((s) => s.enabled !== null);
	return known.length > 0 && known.every((s) => s.enabled === false);
}

/** "desktop" for one other machine, "your other machines" for several. */
export function comparedWithLabel(others: OtherInventory[]): string | null {
	if (others.length === 0) return null;
	return others.length === 1 ? others[0].machine.name : "your other machines";
}
