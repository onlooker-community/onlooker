import { describe, expect, it } from "vitest";
import { commandToRegexSource, globToRegexSource } from "./compile.js";

const glob = (pattern: string, file: string) =>
	new RegExp(globToRegexSource(pattern)).test(file);
const command = (pattern: string, segment: string) =>
	new RegExp(commandToRegexSource(pattern)).test(segment);

describe("globToRegexSource", () => {
	it('"**/schema.ts" matches "schema.ts" and "packages/db/src/schema.ts", not "schema.tsx"', () => {
		expect(glob("**/schema.ts", "schema.ts")).toBe(true);
		expect(glob("**/schema.ts", "packages/db/src/schema.ts")).toBe(true);
		expect(glob("**/schema.ts", "schema.tsx")).toBe(false);
	});

	it('"*" stays inside one segment', () => {
		expect(glob("src/*.ts", "src/a.ts")).toBe(true);
		expect(glob("src/*.ts", "src/a/b.ts")).toBe(false);
	});

	it("metacharacters are literal", () => {
		expect(glob("app/(auth)/[id]/page.tsx", "app/(auth)/[id]/page.tsx")).toBe(
			true,
		);
		expect(glob("app/(auth)/[id]/page.tsx", "app/auth/i/page.tsx")).toBe(false);
		expect(glob("a+b.ts", "aab.ts")).toBe(false);
	});
});

describe("commandToRegexSource", () => {
	it('"pnpm generate:migrations" matches itself and the same with arguments', () => {
		expect(
			command("pnpm generate:migrations", "pnpm generate:migrations"),
		).toBe(true);
		expect(
			command("pnpm generate:migrations", "pnpm generate:migrations --name x"),
		).toBe(true);
	});

	it("leading assignments are skipped", () => {
		expect(
			command(
				"pnpm generate:migrations",
				"FOO=1 BAR=x pnpm generate:migrations",
			),
		).toBe(true);
	});

	it("a word must match whole", () => {
		expect(command("pnpm gen", "pnpm generate:migrations")).toBe(false);
		expect(command("pnpm gen*", "pnpm generate:migrations")).toBe(true);
	});

	it("a run of stars compiles to one wildcard", () => {
		expect(commandToRegexSource("pnpm a***b")).toBe(
			commandToRegexSource("pnpm a*b"),
		);
	});

	it("extra whitespace in the segment is fine", () => {
		expect(
			command("pnpm   generate:migrations", "pnpm generate:migrations"),
		).toBe(true);
		expect(
			command("pnpm generate:migrations", "pnpm   generate:migrations"),
		).toBe(true);
	});

	it("does not match mid-segment", () => {
		expect(
			command("pnpm generate:migrations", "echo pnpm generate:migrations"),
		).toBe(false);
	});
});
