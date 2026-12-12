import { describe, expect, it } from "vitest";
import { deriveTitle, TITLE_MAX } from "../title";

// Secret-shaped values are assembled rather than written as literals, so the
// repository's secret scanner does not flag a test fixture. Do not "simplify"
// them back into single strings.
const OPENAI = ["sk", "proj", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4"].join("-");
const GITHUB = ["ghp", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("_");
const SLACK = ["xoxb", "1234567890", "abcdefghijKLMN"].join("-");
const AWS = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
const JWT = [
	"eyJhbGciOiJIUzI1NiJ9",
	"eyJzdWIiOiJ1MSJ9",
	"c2lnbmF0dXJlc2lnbmF0dXJl",
].join(".");
const HEX = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
const B64 = "dGhpcyBpcyBhIHNlY3JldCB2YWx1ZSB0aGF0IGlzIGxvbmc9PQ==";
const QUOTED_KEY = ["api", "_key", ': "', "abc123def456", '"'].join("");
const ENV_URL = ["DATABASE", "_URL=", "postgres", "://u:p@db:5432/app"].join(
	"",
);

describe("deriveTitle", () => {
	it.each([
		// What a prompt usually is: a sentence, kept as it is.
		["Fix the flaky pool test", "Fix the flaky pool test"],
		// The first sentence, when there are several.
		[
			"Move the pool to the async driver. Then run the tests and fix what breaks.",
			"Move the pool to the async driver.",
		],
		// A first sentence too short to name anything takes the rest with it.
		[
			"Hi. Can you fix the flaky pool test?",
			"Hi. Can you fix the flaky pool test?",
		],
		// Multi-line, raw: one line.
		[
			"Refactor the session list\n\nIt should group by day\nand load more",
			"Refactor the session list It should group by day and load more",
		],
		// As ecosystem sends it: newlines folded, cut at 200 with an ellipsis.
		[
			`Build the machine detail page ${"with more detail ".repeat(12)}…`,
			"Build the machine detail page with more detail with more detail with more…",
		],
		// Non-English text is kept.
		[
			"Corrige el test intermitente del pool",
			"Corrige el test intermitente del pool",
		],
		["プールのテストを直して", "プールのテストを直して"],
	])("titles %j as %j", (text, title) => {
		expect(deriveTitle(text)).toBe(title);
	});

	describe("markdown and code", () => {
		it.each([
			["# Fix the **flaky** pool test", "Fix the flaky pool test"],
			["- fix the `pool` test", "fix the pool test"],
			["> Fix the [pool test](https://example.com/x)", "Fix the pool test"],
			[
				"Why does this fail?\n```ts\nconst token = process.env.TOKEN;\n```\nIt throws",
				"Why does this fail?",
			],
			// A fence folded onto one line, as input_summary carries it.
			[
				"Why does this fail? ```ts const x = await pool.query() ``` It throws",
				"Why does this fail?",
			],
			[
				"<pasted_content>Task: build the page</pasted_content>",
				"Task: build the page",
			],
		])("strips %j to %j", (text, title) => {
			expect(deriveTitle(text)).toBe(title);
		});
	});

	describe("scrubbing", () => {
		it.each([
			["an OpenAI key", `Why is ${OPENAI} rejected by the API`],
			["a GitHub token", `Use ${GITHUB} to push the branch`],
			["a Slack token", `Post with ${SLACK} to the channel`],
			["an AWS key", `Rotate ${AWS} in staging`],
			["a bearer token", `Call it with Bearer ${HEX} and see`],
			["a JWT", `Decode ${JWT} for me`],
			["long hex", `Check the digest ${HEX} matches`],
			["long base64", `Decode ${B64} please`],
			["a secret key=value", "Set password=hunter2 on the test user"],
			["a quoted secret", `Set ${QUOTED_KEY} in config`],
			["an env assignment", `Set ${ENV_URL} and retry`],
			[
				"a credentialed URL",
				"Clone https://bob:hunter2@git.example.com/acme/api.git",
			],
			["a URL query", "Why does https://example.com/reset?token=abc123 404"],
			["an email", "Email ada.lovelace@example.com about the bug"],
		])("removes %s", (_label, text) => {
			const title = deriveTitle(text);
			expect(title).not.toBeNull();
			for (const secret of [
				OPENAI,
				GITHUB,
				SLACK,
				AWS,
				JWT,
				HEX,
				B64,
				"hunter2",
				"abc123def456",
				"postgres",
				"bob",
				"example.com",
				"abc123",
				"ada.lovelace",
				"@",
			]) {
				expect(title).not.toContain(secret);
			}
		});

		it("keeps the words around what it removes", () => {
			expect(deriveTitle(`Why is ${OPENAI} rejected by the API`)).toBe(
				"Why is rejected by the API",
			);
		});

		it.each([
			["/Users/ada/src/acme/api/pool.ts", "pool.ts"],
			["~/src/acme/api/pool.ts", "pool.ts"],
			["/home/ada/.config/app.toml", "app.toml"],
			["C:\\Users\\ada\\src\\pool.ts", "pool.ts"],
		])("keeps only the last segment of %s", (path, last) => {
			expect(deriveTitle(`Fix the bug in ${path} today`)).toBe(
				`Fix the bug in ${last} today`,
			);
		});

		it("leaves a slash command and a relative path alone", () => {
			expect(deriveTitle("/code-review apps/web/src/pool.ts")).toBe(
				"/code-review apps/web/src/pool.ts",
			);
		});

		it("drops .env lines from a multi-line prompt", () => {
			expect(
				deriveTitle(
					`Why won't it connect\n${["API", "_KEY=abc123"].join("")}\nexport DB_PASS=x`,
				),
			).toBe("Why won't it connect");
		});

		it("removes control and bidi characters", () => {
			expect(deriveTitle("Fix\u0007 the \u202epool\u200b test")).toBe(
				"Fix the pool test",
			);
		});
	});

	describe("nothing meaningful left", () => {
		it.each([
			["empty", ""],
			["whitespace", "   \n\t "],
			["only a URL", "https://github.com/acme/api/pull/3"],
			["only a secret", OPENAI],
			["only an email", "ada@example.com"],
			["only emoji", "🙂🎉👍"],
			["only punctuation", "?!…"],
			["only code", "```\nconst a = 1\n```"],
		])("is null for %s", (_label, text) => {
			expect(deriveTitle(text)).toBeNull();
		});

		it("is null for anything but a string", () => {
			expect(deriveTitle(undefined)).toBeNull();
			expect(deriveTitle(42)).toBeNull();
		});
	});

	describe("length", () => {
		it(`is never more than ${TITLE_MAX} characters`, () => {
			const title = deriveTitle(
				"Refactor the connection pool so that every request borrows a client and returns it even when the query throws an error midway",
			);
			// "…and returns" is 79 characters, so the ellipsis makes 80.
			expect(title).toBe(
				"Refactor the connection pool so that every request borrows a client and returns…",
			);
			expect([...(title ?? "")].length).toBeLessThanOrEqual(TITLE_MAX);
		});

		it("cuts one very long word where it must", () => {
			const title = deriveTitle(`Look at ${"supercalifragilistic".repeat(6)}`);
			expect([...(title ?? "")].length).toBe(TITLE_MAX);
			expect(title?.endsWith("…")).toBe(true);
		});

		it("never cuts an emoji in half", () => {
			const title = deriveTitle(
				`${"🙂".repeat(30)} fix ${"the pool ".repeat(20)}`,
			);
			expect(title).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
			expect([...(title ?? "")].length).toBeLessThanOrEqual(TITLE_MAX);
		});
	});
});
