import { describe, expect, it } from "vitest";
import type { InventoryPlugin, InventoryScope } from "../api/machinesApi";
import {
	comparedWithLabel,
	comparePlugins,
	isDisabled,
	newestVersion,
	type OtherInventory,
	wellFormedPlugins,
} from "../lib/inventoryDrift";

describe("wellFormedPlugins", () => {
	// PUT /machine/inventory checks only that `plugins` is an array, so an old
	// or buggy CLI can store anything inside it.
	it("drops entries and scopes it cannot read, keeping the rest", () => {
		const good = {
			id: "echo@x",
			scopes: [
				{
					scope: "user",
					version: "1.0.0",
					git_commit_sha: null,
					installed_at: null,
					last_updated: null,
					enabled: true,
				},
				{ scope: "user", version: 3 },
			],
		};
		expect(
			wellFormedPlugins([
				good,
				null,
				"echo",
				{ id: "no-scopes@x" },
				{ id: 7, scopes: [] },
				{ id: "empty@x", scopes: [{ version: null }] },
			]),
		).toEqual([{ id: "echo@x", scopes: [good.scopes[0]] }]);
	});

	it("reads an unknown enabled value as unknown", () => {
		const [plugin] = wellFormedPlugins([
			{
				id: "a@x",
				scopes: [{ scope: "user", version: "1.0.0", enabled: "yes" }],
			},
		]);
		expect(plugin.scopes[0]).toMatchObject({
			scope: "user",
			version: "1.0.0",
			enabled: null,
			git_commit_sha: null,
		});
	});

	it("is empty for anything but an array", () => {
		expect(wellFormedPlugins(undefined)).toEqual([]);
		expect(wellFormedPlugins({ plugins: [] })).toEqual([]);
	});
});

function scope(overrides: Partial<InventoryScope> = {}): InventoryScope {
	return {
		scope: "user",
		version: "1.0.0",
		git_commit_sha: null,
		installed_at: null,
		last_updated: null,
		enabled: true,
		...overrides,
	};
}

function plugin(id: string, ...versions: string[]): InventoryPlugin {
	return {
		id,
		scopes: versions.map((version, i) =>
			scope({ version, scope: i === 0 ? "user" : `~/src/p${i}` }),
		),
	};
}

function other(name: string, ...plugins: InventoryPlugin[]): OtherInventory {
	return { machine: { id: `id-${name}`, name }, plugins };
}

describe("newestVersion", () => {
	it("compares by number, not by string", () => {
		expect(newestVersion(plugin("a", "0.9.2", "0.10.0"))).toBe("0.10.0");
	});

	it("is null for a plugin with no scopes", () => {
		expect(newestVersion({ id: "a", scopes: [] })).toBeNull();
	});
});

describe("comparePlugins", () => {
	it("says a plugin is the same version as another machine's", () => {
		const [row] = comparePlugins(
			[plugin("echo@x", "0.13.8")],
			[other("desktop", plugin("echo@x", "0.13.8"))],
		);
		expect(row.comparison).toEqual({ kind: "same" });
	});

	it("names the newer version and the machine it is on when behind", () => {
		const [row] = comparePlugins(
			[plugin("echo@x", "0.13.6")],
			[other("desktop", plugin("echo@x", "0.13.8"))],
		);
		expect(row.comparison).toEqual({
			kind: "behind",
			version: "0.13.8",
			machine: "desktop",
		});
	});

	it("says ahead when this machine is newer than every other", () => {
		const [row] = comparePlugins(
			[plugin("echo@x", "0.14.0")],
			[other("desktop", plugin("echo@x", "0.13.8"))],
		);
		expect(row.comparison).toEqual({ kind: "ahead" });
	});

	it("says only here when no other machine has it", () => {
		const [row] = comparePlugins(
			[plugin("echo@x", "1.0.0")],
			[other("desktop", plugin("other@x", "1.0.0"))],
		);
		expect(row.comparison).toEqual({ kind: "only-here" });
	});

	it("compares the newest of several scopes on each side", () => {
		const [row] = comparePlugins(
			[plugin("echo@x", "0.13.6", "0.13.8")],
			[other("desktop", plugin("echo@x", "0.13.8", "0.12.0"))],
		);
		expect(row.comparison).toEqual({ kind: "same" });
		expect(row.versions).toEqual(["0.13.6", "0.13.8"]);
	});

	it("compares against the newest copy across several other machines", () => {
		const [row] = comparePlugins(
			[plugin("echo@x", "0.13.6")],
			[
				other("desktop", plugin("echo@x", "0.13.7")),
				other("server", plugin("echo@x", "0.13.9")),
			],
		);
		expect(row.comparison).toEqual({
			kind: "behind",
			version: "0.13.9",
			machine: "server",
		});
	});

	it("has nothing to compare with when this is the only machine", () => {
		const [row] = comparePlugins([plugin("echo@x", "1.0.0")], []);
		expect(row.comparison).toEqual({ kind: "none" });
	});

	it("is empty when this machine has no inventory", () => {
		expect(
			comparePlugins([], [other("desktop", plugin("echo@x", "1.0.0"))]),
		).toEqual([]);
	});

	it("lists plugins that are behind first, then by name", () => {
		const rows = comparePlugins(
			[plugin("b@x", "1.0.0"), plugin("c@x", "1.0.0"), plugin("a@x", "1.0.0")],
			[other("desktop", plugin("c@x", "2.0.0"))],
		);
		expect(rows.map((r) => r.plugin.id)).toEqual(["c@x", "a@x", "b@x"]);
	});
});

describe("isDisabled", () => {
	it("is true when a scope is switched off and none is on", () => {
		expect(
			isDisabled({
				id: "a",
				scopes: [scope({ enabled: false }), scope({ enabled: null })],
			}),
		).toBe(true);
	});

	it("is false when any scope is on", () => {
		expect(
			isDisabled({
				id: "a",
				scopes: [scope({ enabled: false }), scope({ enabled: true })],
			}),
		).toBe(false);
	});

	// Unknown is not off: the machine could not read that project's settings.
	it("is false when every scope is unknown", () => {
		expect(isDisabled({ id: "a", scopes: [scope({ enabled: null })] })).toBe(
			false,
		);
	});
});

describe("comparedWithLabel", () => {
	it("names the one other machine", () => {
		expect(comparedWithLabel([other("desktop")])).toBe("desktop");
	});

	it("says your other machines when there are several", () => {
		expect(comparedWithLabel([other("desktop"), other("server")])).toBe(
			"your other machines",
		);
	});

	it("is null with nothing to compare", () => {
		expect(comparedWithLabel([])).toBeNull();
	});
});
