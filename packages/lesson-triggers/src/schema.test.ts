import { describe, expect, it } from "vitest";
import { commandToRegexSource, globToRegexSource } from "./compile.js";
import { isUlid, validatePattern, ZTrigger, ZTriggerRecord } from "./schema.js";

const REFUSED: Array<["file" | "command", string]> = [
	["file", "x".repeat(201)],
	["file", ""],
	["file", "   "],
	["file", "/etc/passwd"],
	["file", "./src/a.ts"],
	["command", "pnpm 'x'"],
	["command", 'pnpm "x"'],
	["command", "pnpm a; rm"],
	["command", "pnpm a & b"],
	["command", "pnpm a | b"],
	["command", "pnpm a < b"],
	["command", "pnpm a > b"],
	["command", "pnpm $HOME"],
	["command", "pnpm `x`"],
	["command", "a b c d e f g h i"],
];

describe("validatePattern", () => {
	it("trims and accepts a 200-character pattern, refuses 201", () => {
		const ok = validatePattern("file", `  ${"x".repeat(200)}  `);
		expect(ok).toEqual({ ok: true, pattern: "x".repeat(200) });
		expect(validatePattern("file", "x".repeat(201)).ok).toBe(false);
	});

	it("refuses empty and whitespace-only", () => {
		expect(validatePattern("file", "").ok).toBe(false);
		expect(validatePattern("command", "   ").ok).toBe(false);
	});

	it('refuses a leading "/" or "./" for files', () => {
		expect(validatePattern("file", "/a.ts").ok).toBe(false);
		expect(validatePattern("file", "./a.ts").ok).toBe(false);
		expect(validatePattern("file", "a/b.ts").ok).toBe(true);
	});

	it("refuses shell syntax and more than 8 words for commands", () => {
		for (const raw of [
			"pnpm 'x'",
			'pnpm "x"',
			"a;b",
			"a&b",
			"a|b",
			"a<b",
			"a>b",
			"a$b",
			"a`b`",
			"a b c d e f g h i",
		]) {
			expect(validatePattern("command", raw).ok, raw).toBe(false);
		}
		expect(validatePattern("command", "a b c d e f g h").ok).toBe(true);
	});

	it("refuses more than 3 wildcard runs, and a run of 3 stars in a file pattern", () => {
		expect(validatePattern("file", "*a*a*a*a").ok).toBe(false);
		expect(validatePattern("file", "*a*a*a").ok).toBe(true);
		expect(validatePattern("file", "**/a/**/b/**/c").ok).toBe(true);
		expect(validatePattern("file", "a***b").ok).toBe(false);
		expect(validatePattern("command", "x*a*a*a*a").ok).toBe(false);
		expect(validatePattern("command", "x*a*a*a").ok).toBe(true);
	});

	it("the worst accepted pattern of each kind stays fast on a long miss", () => {
		const input = `${"a".repeat(199)}!`;
		const worst = {
			file: { pattern: "*a*a*a", source: globToRegexSource },
			command: { pattern: "x*a*a*a", source: commandToRegexSource },
		} as const;
		for (const [kind, { pattern, source }] of Object.entries(worst)) {
			expect(validatePattern(kind as "file" | "command", pattern).ok).toBe(
				true,
			);
			const re = new RegExp(source(pattern));
			// A warm-up keeps the regex's first compile out of the timing. The
			// limit is for catastrophic backtracking, not speed: these take 5-14 ms
			// locally and about 60 ms on a CI runner, one more wildcard run took
			// 267-653 ms locally, and the uncapped 60-star pattern took 49 s.
			re.test("warm");
			const start = performance.now();
			re.test(input);
			re.test(`x${input}`);
			expect(performance.now() - start).toBeLessThan(250);
		}
	});

	it("no reason string contains the pattern it refused", () => {
		for (const [kind, raw] of REFUSED) {
			const result = validatePattern(kind, raw);
			expect(result.ok).toBe(false);
			if (!result.ok && raw.trim()) {
				expect(result.reason.includes(raw.trim())).toBe(false);
			}
		}
	});
});

describe("ZTrigger", () => {
	const valid = {
		id: "01HZX3K9Q2M4N5P6R7S8T9V0WX",
		lesson_id: "01HZX3K9Q2M4N5P6R7S8T9V0WY",
		kind: "file",
		pattern: "**/schema.ts",
		timing: "after",
		revision: 1,
		status: "active",
		author: "person",
		created_at: "2026-12-13T00:00:00.000Z",
		updated_at: "2026-12-13T00:00:00.000Z",
	};

	it("accepts a well-formed trigger", () => {
		expect(ZTrigger.safeParse(valid).success).toBe(true);
	});

	it('refuses an unknown key, a revision of 0, and status "deleted"', () => {
		expect(ZTrigger.safeParse({ ...valid, extra: 1 }).success).toBe(false);
		expect(ZTrigger.safeParse({ ...valid, revision: 0 }).success).toBe(false);
		expect(ZTrigger.safeParse({ ...valid, status: "deleted" }).success).toBe(
			false,
		);
	});
});

describe("ZTriggerRecord", () => {
	const valid = {
		id: "01HZX3K9Q2M4N5P6R7S8T9V0WX",
		lesson_id: "01HZX3K9Q2M4N5P6R7S8T9V0WY",
		kind: "file",
		pattern: "**/schema.ts",
		timing: "after",
		revision: 1,
		status: "active",
		author: "person",
		created_at: "2026-12-13T00:00:00.000Z",
		updated_at: "2026-12-13T00:00:00.000Z",
	};

	it("keeps a trigger with a key this version does not know, dropping the key", () => {
		const result = ZTriggerRecord.safeParse({ ...valid, owner: "someone" });
		expect(result.success).toBe(true);
		expect(result.data).toEqual(valid);
	});

	it("still refuses a value it does know to be wrong", () => {
		expect(ZTriggerRecord.safeParse({ ...valid, revision: 0 }).success).toBe(
			false,
		);
	});
});

describe("isUlid", () => {
	it("accepts a ULID and refuses anything else", () => {
		expect(isUlid("01HZX3K9Q2M4N5P6R7S8T9V0WX")).toBe(true);
		expect(isUlid("01hzx3k9q2m4n5p6r7s8t9v0wx")).toBe(false);
		expect(isUlid("not-a-ulid")).toBe(false);
		expect(isUlid(42)).toBe(false);
	});
});
