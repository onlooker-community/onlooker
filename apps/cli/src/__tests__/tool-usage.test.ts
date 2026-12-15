import { describe, expect, it } from "vitest";
import {
	fingerprint,
	foldTools,
	MAX_TOOL_MARKS,
	MAX_TOOLS_PER_SESSION,
	OTHER_TOOL,
	PROGRAMS,
	programOf,
	TOOL_FINGERPRINT_PATTERN,
	TOOL_NAME_PATTERN,
	TOOL_PROGRAM_PATTERN,
	type ToolRecord,
} from "../tool-usage";

const OPTS = { sessionId: "s1", secret: "secret" };

let clock = 0;
/** A strictly increasing ISO timestamp. */
function tick(): string {
	clock += 1;
	return new Date(Date.UTC(2026, 11, 14, 0, 0, clock)).toISOString();
}

function call(
	id: string,
	name: string,
	input: unknown = {},
	at = tick(),
): ToolRecord {
	return { kind: "call", id, name, input, at };
}

function result(
	id: string,
	isError = false,
	denied = false,
	at = tick(),
): ToolRecord {
	return { kind: "result", id, isError, denied, at };
}

/** A paired call and result, as two records. */
function pair(
	id: string,
	name: string,
	input: unknown,
	isError: boolean,
	at?: string,
): ToolRecord[] {
	return [call(id, name, input), result(id, isError, false, at)];
}

describe("foldTools", () => {
	it("ignores a record whose time isn't ISO", () => {
		const out = foldTools(
			[
				...pair("bad", "Bash", { command: "ls" }, false, "x 1/2/2026"),
				call("badcall", "Read", {}, "Jan 1 2026 (hi)"),
				result("badcall"),
				...pair("ok", "Read", { path: "a" }, false),
			],
			OPTS,
		);
		expect(out?.by_tool).toEqual({ Read: { calls: 1, failed: 0 } });
	});

	it("counts a paired call once, however often its lines repeat", () => {
		const c = call("a", "Bash", { command: "ls" });
		const r = result("a");
		const out = foldTools([c, c, r, r], OPTS);
		expect(out?.by_tool.Bash).toEqual({ calls: 1, failed: 0 });
	});

	it("counts a failure only from is_error, never a denial", () => {
		const denied = foldTools(
			[
				call("a", "Bash"),
				result("a", true, true),
				...pair("b", "Read", {}, false),
			],
			OPTS,
		);
		expect(denied?.by_tool.Bash).toBeUndefined();
		const failed = foldTools(
			[call("a", "Bash"), result("a", true, false)],
			OPTS,
		);
		expect(failed?.by_tool.Bash).toEqual({ calls: 1, failed: 1 });
	});

	it("leaves out a call with no result, and a result with no call", () => {
		const out = foldTools(
			[call("a", "Bash"), result("zzz", true), ...pair("b", "Read", {}, false)],
			OPTS,
		);
		expect(Object.keys(out?.by_tool ?? {})).toEqual(["Read"]);
	});

	it("is null when no call was paired", () => {
		expect(foldTools([], OPTS)).toBeNull();
		expect(foldTools([call("a", "Bash")], OPTS)).toBeNull();
		expect(foldTools([result("a")], OPTS)).toBeNull();
	});

	it("marks every failure, and the first pass after each failing run of a fingerprint", () => {
		const a = { command: "a" };
		const b = { command: "b" };
		const out = foldTools(
			[
				...pair("1", "Bash", a, true),
				...pair("2", "Bash", a, true),
				...pair("3", "Bash", a, false),
				...pair("4", "Bash", a, false),
				...pair("5", "Bash", b, true),
			],
			OPTS,
		);
		expect(out?.marks.map((m) => m.failed)).toEqual([true, true, false, true]);
		expect(out?.marks).toHaveLength(4);

		const again = foldTools(
			[
				...pair("1", "Bash", a, true),
				...pair("2", "Bash", a, false),
				...pair("3", "Bash", a, true),
				...pair("4", "Bash", a, false),
			],
			OPTS,
		);
		expect(again?.marks.map((m) => m.failed)).toEqual([
			true,
			false,
			true,
			false,
		]);
	});

	it("orders paired calls by result time, not call order", () => {
		const a = { command: "a" };
		const t1 = "2026-12-14T00:00:01.000Z";
		const t2 = "2026-12-14T00:00:02.000Z";
		const out = foldTools(
			[
				call("late", "Bash", a, t1),
				call("early", "Bash", a, t1),
				result("late", false, false, t2),
				result("early", true, false, t1),
			],
			OPTS,
		);
		expect(out?.marks.map((m) => [m.at, m.failed])).toEqual([
			[t1, true],
			[t2, false],
		]);
	});

	it("orders by time, not by string, when one time has milliseconds", () => {
		const a = { command: "a" };
		const whole = "2026-12-14T00:00:00Z";
		const half = "2026-12-14T00:00:00.500Z";
		const out = foldTools(
			[
				call("pass", "Bash", a, whole),
				call("fail", "Bash", a, whole),
				result("pass", false, false, half),
				result("fail", true, false, whole),
			],
			OPTS,
		);
		expect(out?.marks.map((m) => [m.at, m.failed])).toEqual([
			[whole, true],
			[half, false],
		]);
	});

	it("ignores a time that has the ISO shape but is not a date", () => {
		const out = foldTools(
			[
				...pair("bad", "Bash", { command: "ls" }, true, "2026-13-45T99:99:99Z"),
				...pair("ok", "Read", { path: "a" }, false),
			],
			OPTS,
		);
		expect(out?.by_tool).toEqual({ Read: { calls: 1, failed: 0 } });
		expect(out?.marks).toEqual([]);
	});

	it("marks a pass only after a failure of the same tool and input", () => {
		const input = { path: "same" };
		const out = foldTools(
			[
				...pair("1", "Read", input, true),
				...pair("2", "Grep", input, false),
				...pair("3", "Read", input, false),
			],
			OPTS,
		);
		expect(out?.marks.map((m) => [m.tool, m.failed])).toEqual([
			["Read", true],
			["Read", false],
		]);
	});

	it("keys the pass mark on the tool as sent, after the (other) merge", () => {
		const records: ToolRecord[] = [];
		// MAX_TOOLS_PER_SESSION - 1 tools with two calls each survive the merge.
		for (let i = 0; i < MAX_TOOLS_PER_SESSION - 1; i++) {
			records.push(...pair(`k${i}a`, `Kept${i}`, { i }, false));
			records.push(...pair(`k${i}b`, `Kept${i}`, { i, b: 1 }, false));
		}
		// Two one-call tools both become (other); the API sees one tool.
		const input = { path: "same" };
		records.push(...pair("x", "RareA", input, true));
		records.push(...pair("y", "RareB", input, false));
		const out = foldTools(records, OPTS);
		expect(out?.marks.map((m) => [m.tool, m.failed])).toEqual([
			[OTHER_TOOL, true],
			[OTHER_TOOL, false],
		]);
	});

	it("stops marking at MAX_TOOL_MARKS but keeps counting", () => {
		const records: ToolRecord[] = [];
		for (let i = 0; i < 150; i++) {
			records.push(...pair(`id${i}`, "Bash", { command: `c${i}` }, true));
		}
		const out = foldTools(records, OPTS);
		expect(out?.marks).toHaveLength(MAX_TOOL_MARKS);
		expect(out?.by_tool.Bash).toEqual({ calls: 150, failed: 150 });
	});

	it("merges tools past MAX_TOOLS_PER_SESSION into (other), most calls kept", () => {
		const records: ToolRecord[] = [];
		// 70 tools; tool00 has 2 calls, so it must survive.
		for (let i = 0; i < 70; i++) {
			const name = `tool${String(i).padStart(2, "0")}`;
			records.push(...pair(`a${i}`, name, { i }, false));
		}
		records.push(...pair("extra", "tool69", { x: 1 }, true));
		const out = foldTools(records, OPTS);
		const keys = Object.keys(out?.by_tool ?? {});
		expect(keys).toHaveLength(MAX_TOOLS_PER_SESSION);
		expect(OTHER_TOOL).toBe("(other)");
		expect(out?.by_tool.tool69).toEqual({ calls: 2, failed: 1 });
		// 63 kept: tool69 plus tool00..tool61; tool62..tool68 merge, 7 calls.
		expect(out?.by_tool.tool61).toBeDefined();
		expect(out?.by_tool.tool62).toBeUndefined();
		expect(out?.by_tool[OTHER_TOOL]).toEqual({ calls: 7, failed: 0 });
	});

	it("gives a mark (other) as its tool when its tool did not survive", () => {
		const records: ToolRecord[] = [];
		for (let i = 0; i < 70; i++) {
			const name = `tool${String(i).padStart(2, "0")}`;
			records.push(...pair(`a${i}`, name, { i }, i === 68));
		}
		const out = foldTools(records, OPTS);
		expect(out?.marks.map((m) => m.tool)).toEqual([OTHER_TOOL]);
	});

	it("drops a tool name outside TOOL_NAME_PATTERN", () => {
		expect(TOOL_NAME_PATTERN.test("mcp__x:y.z-1")).toBe(true);
		const out = foldTools(
			[...pair("a", "bad name!", {}, true), ...pair("b", "Read", {}, false)],
			OPTS,
		);
		expect(Object.keys(out?.by_tool ?? {})).toEqual(["Read"]);
		expect(out?.marks).toEqual([]);
	});

	it("fingerprints the same input the same way regardless of key order, and ignores description", () => {
		const one = fingerprint({ command: "x", description: "a" }, "s", "k");
		const two = fingerprint({ description: "b", command: "x" }, "s", "k");
		expect(one).toBe(two);
		expect(one).toMatch(TOOL_FINGERPRINT_PATTERN);
		expect(fingerprint({ a: { b: 1, c: 2 } }, "s", "k")).toBe(
			fingerprint({ a: { c: 2, b: 1 } }, "s", "k"),
		);
		expect(fingerprint({ command: "x " }, "s", "k")).not.toBe(
			fingerprint({ command: "x" }, "s", "k"),
		);
	});

	it("fingerprints differently in another session, or with another secret", () => {
		const base = fingerprint({ command: "x" }, "s1", "k");
		expect(fingerprint({ command: "x" }, "s2", "k")).not.toBe(base);
		expect(fingerprint({ command: "x" }, "s1", "k2")).not.toBe(base);
	});

	it("puts a program only on Bash marks, and omits the key otherwise", () => {
		const out = foldTools(
			[
				...pair("1", "Bash", { command: "git status" }, true),
				...pair("2", "Bash", { command: "./run.sh" }, true),
				...pair("3", "Read", { command: "git status" }, true),
			],
			OPTS,
		);
		const marks = out?.marks ?? [];
		expect(marks[0]?.program).toBe("git");
		expect("program" in (marks[1] ?? {})).toBe(false);
		expect("program" in (marks[2] ?? {})).toBe(false);
		expect(JSON.stringify(marks[1])).not.toContain("program");
		expect(marks[0]?.program).toMatch(TOOL_PROGRAM_PATTERN);
	});

	it("never carries input text", () => {
		const out = foldTools(
			[
				...pair(
					"1",
					"Bash",
					{ command: "SECRET-INPUT", description: "SECRET-INPUT" },
					true,
				),
				...pair("2", "Edit", { file_path: "/SECRET-INPUT" }, true),
			],
			OPTS,
		);
		expect(JSON.stringify(out)).not.toContain("SECRET-INPUT");
	});
});

describe("programOf", () => {
	it("takes the program after env assignments and a path, from the list only", () => {
		expect(programOf("FOO=1 /usr/local/bin/pnpm test")).toBe("pnpm");
		expect(programOf("A=1 B=2 git status")).toBe("git");
		expect(programOf("./run.sh")).toBeUndefined();
		expect(programOf("rm-secret-tool x")).toBeUndefined();
		expect(programOf(42)).toBeUndefined();
		expect(programOf(undefined)).toBeUndefined();
		expect(programOf("")).toBeUndefined();
		expect(programOf("FOO=1")).toBeUndefined();
	});

	it("lists only names the API would accept", () => {
		for (const name of PROGRAMS) expect(name).toMatch(TOOL_PROGRAM_PATTERN);
		expect(PROGRAMS.has("git")).toBe(true);
	});
});
