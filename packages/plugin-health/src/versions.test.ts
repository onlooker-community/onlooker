import { describe, expect, it } from "vitest";
import {
	compareVersions,
	PLUGIN_NAME_PATTERN,
	PLUGIN_VERSION_PATTERN,
} from "./versions";

const newestFirst = (versions: string[]) =>
	[...versions].sort((a, b) => compareVersions(b, a));

describe("compareVersions", () => {
	it("compares each dotted part as a number", () => {
		expect(newestFirst(["0.9.2", "0.10.0", "0.9.10"])).toEqual([
			"0.10.0",
			"0.9.10",
			"0.9.2",
		]);
	});

	// 1.0.0-beta splits into "1", "0", "0-beta": the last part isn't numeric,
	// and a release is newer than its prerelease.
	it("puts a numeric part ahead of one that isn't", () => {
		expect(newestFirst(["1.0.0-beta", "1.0.0"])).toEqual([
			"1.0.0",
			"1.0.0-beta",
		]);
	});

	// "10-beta" has the prefix 10, which is more than 9.
	it("compares a suffixed part by its leading digits first", () => {
		expect(newestFirst(["1.0.9", "1.0.10-beta"])).toEqual([
			"1.0.10-beta",
			"1.0.9",
		]);
	});

	// 0.10.2+build.7 splits on "." into 0, 10, "2+build", 7.
	it("orders build metadata by the version it follows", () => {
		expect(newestFirst(["0.10.1", "0.10.2+build.7"])).toEqual([
			"0.10.2+build.7",
			"0.10.1",
		]);
	});

	it("puts a release ahead of its prereleases", () => {
		expect(newestFirst(["1.0.0-alpha", "1.0.0", "1.0.0-beta"])).toEqual([
			"1.0.0",
			"1.0.0-beta",
			"1.0.0-alpha",
		]);
	});

	it("keeps a total order when a part is empty", () => {
		expect(compareVersions("1..2", "1.0.2")).not.toBe(0);
		expect(compareVersions("1.0.2", "1..2")).not.toBe(0);
		expect(compareVersions("1..2", "1..2")).toBe(0);
	});

	it("compares two non-numeric parts as strings", () => {
		expect(newestFirst(["1.0.0-alpha", "1.0.0-beta"])).toEqual([
			"1.0.0-beta",
			"1.0.0-alpha",
		]);
	});

	it("calls a shorter version older", () => {
		expect(compareVersions("1.0", "1.0.0")).toBeLessThan(0);
		expect(compareVersions("1.0.0", "1.0")).toBeGreaterThan(0);
	});

	// A sort needs a total order: two different strings never tie, or their
	// order would depend on where they started.
	it("is zero only for the same string", () => {
		expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
		expect(compareVersions("1.01", "1.1")).not.toBe(0);
	});
});

describe("PLUGIN_VERSION_PATTERN", () => {
	it.each([
		"0.8.7",
		"0.10.2+build.7",
		"1.0.0-beta",
		"1".repeat(64),
	])("accepts %s", (version) => {
		expect(PLUGIN_VERSION_PATTERN.test(version)).toBe(true);
	});

	it.each([
		"",
		"1".repeat(65),
		"1.0 beta",
		"1.0/2",
		"v1_0",
	])("rejects %j", (version) => {
		expect(PLUGIN_VERSION_PATTERN.test(version)).toBe(false);
	});
});

describe("PLUGIN_NAME_PATTERN", () => {
	it("accepts an underscore after the first letter", () => {
		expect(PLUGIN_NAME_PATTERN.test("prompt_rule")).toBe(true);
	});

	it.each(["Curator", "__proto__", "1plugin", ""])("rejects %j", (name) => {
		expect(PLUGIN_NAME_PATTERN.test(name)).toBe(false);
	});
});
