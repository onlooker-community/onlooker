import { describe, expect, it } from "vitest";
import { EMITTERS, installedOnlookerPlugins } from "./installed";

const scope = (enabled: boolean | null) => ({ enabled });

describe("installedOnlookerPlugins", () => {
	it("names Onlooker plugins on in some scope, by bare name, sorted", () => {
		expect(
			installedOnlookerPlugins([
				{
					plugins: [
						{ id: "lineage@onlooker-community", scopes: [scope(true)] },
						{
							id: "curator@onlooker-community",
							scopes: [scope(false), scope(true)],
						},
					],
				},
			]),
		).toEqual(["curator", "lineage"]);
	});

	// The CLI could not tell; dropping it would hide a plugin that may be on.
	it("counts enabled: null as installed", () => {
		expect(
			installedOnlookerPlugins([
				{
					plugins: [
						{ id: "customs@onlooker-community", scopes: [scope(null)] },
					],
				},
			]),
		).toEqual(["customs"]);
	});

	it("leaves out a plugin disabled in every scope, and other marketplaces", () => {
		expect(
			installedOnlookerPlugins([
				{
					plugins: [
						{ id: "warden@onlooker-community", scopes: [scope(false)] },
						{ id: "superpowers@superpowers-dev", scopes: [scope(true)] },
						{ id: "no-marketplace", scopes: [scope(true)] },
					],
				},
			]),
		).toEqual([]);
	});

	it("names a plugin once across machines", () => {
		const inventory = {
			plugins: [{ id: "lineage@onlooker-community", scopes: [scope(true)] }],
		};
		expect(installedOnlookerPlugins([inventory, inventory])).toEqual([
			"lineage",
		]);
	});
});

describe("EMITTERS", () => {
	it("holds plugins that emit under their own name, and not the harness", () => {
		expect(EMITTERS.has("historian")).toBe(true);
		expect(EMITTERS.has("tool")).toBe(false);
		expect(EMITTERS.has("ecosystem")).toBe(false);
	});
});
