import { describe, expect, it } from "vitest";
import type { VersionCount } from "../api/pluginsApi";
import {
	hasKnownVersions,
	versionFinding,
	versionRateLabel,
} from "../lib/pluginVersionRates";

function v(
	version: string | null,
	sessions: number,
	failed: number,
): VersionCount {
	return {
		version,
		sessions,
		failed,
		first_seen: "2026-11-01T10:00:00Z",
		last_seen: "2026-12-01T10:00:00Z",
	};
}

describe("versionFinding", () => {
	it("says the newest version fails more than the one before", () => {
		expect(versionFinding([v("0.9.2", 10, 4), v("0.9.1", 20, 2)])).toBe(
			"0.9.2 failed in 40% of its sessions, up from 10% on 0.9.1.",
		);
	});

	it("says the newest version fails less", () => {
		expect(versionFinding([v("0.9.2", 10, 1), v("0.9.1", 10, 4)])).toBe(
			"0.9.2 failed in 10% of its sessions, down from 40% on 0.9.1.",
		);
	});

	// 15% against 10% is 4.999… points in floating point; trendOf's rounding
	// makes it the five it is.
	it("calls exactly five points a change", () => {
		expect(versionFinding([v("0.9.2", 20, 3), v("0.9.1", 20, 2)])).toBe(
			"0.9.2 failed in 15% of its sessions, up from 10% on 0.9.1.",
		);
	});

	it("says about the same under five points", () => {
		expect(versionFinding([v("0.9.2", 10, 1), v("0.9.1", 20, 2)])).toBe(
			"0.9.2 fails about as often as 0.9.1.",
		);
	});

	it.each([
		["the newest has too few sessions", [v("0.9.2", 4, 4), v("0.9.1", 20, 2)]],
		["the one before has too few", [v("0.9.2", 20, 4), v("0.9.1", 4, 0)]],
		["only one version is known", [v("0.9.2", 20, 4), v(null, 40, 2)]],
		["nothing is known", [v(null, 40, 2)]],
		["nothing ran", []],
	])("declines when %s", (_label, versions) => {
		expect(versionFinding(versions)).toBe(
			"Not enough sessions on two versions to compare yet.",
		);
	});
});

describe("versionRateLabel", () => {
	it("gives the rate at five sessions or more", () => {
		expect(versionRateLabel(v("0.9.2", 5, 2))).toBe("40%");
	});

	it("won't call a rate under five sessions", () => {
		expect(versionRateLabel(v("0.9.2", 4, 2))).toBe("too few to call");
	});
});

describe("hasKnownVersions", () => {
	it("is false when every entry is unknown, or there are none", () => {
		expect(hasKnownVersions([v(null, 10, 1)])).toBe(false);
		expect(hasKnownVersions([])).toBe(false);
	});

	it("is true with one known version", () => {
		expect(hasKnownVersions([v("0.9.2", 1, 0), v(null, 10, 1)])).toBe(true);
	});
});
