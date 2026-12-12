import { describe, expect, it } from "vitest";
import { matchParts } from "../lib/titleMatch";

const marked = (title: string, query: string | null) =>
	matchParts(title, query)
		.map(({ text, match }) => (match ? `[${text}]` : text))
		.join("");

describe("matchParts", () => {
	it("marks every occurrence, keeping the title's own case", () => {
		expect(marked("Pool the pool, then POOL", "pool")).toBe(
			"[Pool] the [pool], then [POOL]",
		);
	});

	it("is the whole title, unmarked, with no query", () => {
		expect(matchParts("Fix the pool", null)).toEqual([
			{ text: "Fix the pool", match: false },
		]);
		expect(marked("Fix the pool", "   ")).toBe("Fix the pool");
	});

	it("trims the query, the way the API does", () => {
		expect(marked("Fix the pool test", "  pool ")).toBe("Fix the [pool] test");
	});

	// What the API matched literally, the highlight matches literally.
	it("treats LIKE wildcards and regex characters as text", () => {
		expect(marked("Ship 100% of it", "100%")).toBe("Ship [100%] of it");
		expect(marked("snake_case and snakeXcase", "e_c")).toBe(
			"snak[e_c]ase and snakeXcase",
		);
		expect(marked("Why (a+b)*?", "(a+b)*")).toBe("Why [(a+b)*]?");
	});

	// SQLite's LIKE folds ASCII letters only. Folding more here would mark a
	// match the server never made.
	it("folds ASCII case only, as SQLite's LIKE does", () => {
		expect(marked("Ärger mit dem Pool", "ärger")).toBe("Ärger mit dem Pool");
		expect(marked("Ärger mit dem Pool", "Ärger")).toBe("[Ärger] mit dem Pool");
	});

	it("never overlaps matches", () => {
		expect(marked("aaaa", "aa")).toBe("[aa][aa]");
	});
});
