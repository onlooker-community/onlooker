import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { commandToRegexSource, globToRegexSource } from "./compile.js";

type FileCase = {
	name: string;
	kind: "file";
	pattern: string;
	regex: string;
	path: string;
	matches: boolean;
};

type CommandCase = {
	name: string;
	kind: "command";
	pattern: string;
	regex: string;
	command: string;
	segments: string[];
	matches: boolean;
};

type VectorFile = {
	version: number;
	about: string;
	cases: (FileCase | CommandCase)[];
};

const vectors = JSON.parse(
	readFileSync(
		new URL("../vectors/trigger-match.json", import.meta.url),
		"utf8",
	),
) as VectorFile;

describe("trigger-match vectors", () => {
	it("case names are unique", () => {
		const names = vectors.cases.map((c) => c.name);
		expect(new Set(names).size).toBe(names.length);
	});

	for (const c of vectors.cases) {
		describe(c.name, () => {
			it("regex is what the compiler produces", () => {
				expect(c.regex).toBe(
					c.kind === "file"
						? globToRegexSource(c.pattern)
						: commandToRegexSource(c.pattern),
				);
			});

			it("JS agrees with the expected match", () => {
				const re = new RegExp(c.regex);
				const actual =
					c.kind === "file"
						? re.test(c.path)
						: c.segments.some((s) => re.test(s));
				expect(actual).toBe(c.matches);
			});

			it("every regex stays in the jq-compatible subset", () => {
				expect(c.regex).not.toContain("(?<");
			});
		});
	}
});
