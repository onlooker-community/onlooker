import { describe, expect, it } from "vitest";
import type { MachineVersions } from "../api/pluginsApi";
import { versionsNote } from "../lib/pluginVersions";

function machine(id: string, ...versions: string[]): MachineVersions {
	return {
		machine_id: id,
		machine_name: id,
		inventory_at: "2026-12-09T12:00:00Z",
		scopes: versions.map((version) => ({
			scope: "user",
			version,
			git_commit_sha: null,
			installed_at: null,
			last_updated: null,
			enabled: true,
		})),
	};
}

describe("versionsNote", () => {
	it("is null when every machine runs one version", () => {
		expect(
			versionsNote([machine("a", "0.7.1"), machine("b", "0.7.1")]),
		).toBeNull();
		expect(versionsNote([])).toBeNull();
	});

	it("counts machines per version, most machines first", () => {
		expect(
			versionsNote([
				machine("a", "0.7.1"),
				machine("b", "0.7.1"),
				machine("c", "0.7.1"),
				machine("d", "0.6.4"),
			]),
		).toBe("3 machines on 0.7.1, 1 on 0.6.4.");
	});

	// A machine with the plugin at two versions in two scopes runs both.
	it("counts a machine once per version it has", () => {
		expect(versionsNote([machine("a", "0.7.1", "0.6.4")])).toBe(
			"1 machine on 0.7.1, 1 on 0.6.4.",
		);
	});
});
