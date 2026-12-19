import { describe, expect, it } from "vitest";
import {
	LOOP_FAILURES,
	loopsOf,
	MAX_TOOL_MARKS,
	runsOf,
	type StoredMark,
	type StoredTool,
	viewOf,
} from "./session-tools.js";

const FP_A = "aaaaaaaaaaaaaaaa";
const FP_B = "bbbbbbbbbbbbbbbb";

function at(minute: number): string {
	return `2026-12-14T10:${String(minute).padStart(2, "0")}:00.000Z`;
}

/** Marks in the order given: seq follows the position, `at` the minute. */
function marks(
	...rows: {
		minute: number;
		tool?: string;
		program?: string | null;
		fingerprint?: string;
		failed: boolean;
	}[]
): StoredMark[] {
	return rows.map((row, seq) => ({
		seq,
		at: at(row.minute),
		tool: row.tool ?? "Bash",
		program: row.program === undefined ? null : row.program,
		fingerprint: row.fingerprint ?? FP_A,
		failed: row.failed ? 1 : 0,
	}));
}

const TOOLS: StoredTool[] = [
	{ tool: "Read", calls: 5, failed: 0 },
	{ tool: "Bash", calls: 5, failed: 4 },
	{ tool: "Edit", calls: 9, failed: 1 },
];

function view(stored: StoredMark[]) {
	const result = viewOf(TOOLS, stored);
	if (!result) throw new Error("expected a view");
	return result;
}

describe("viewOf", () => {
	it("is null when the session has no tool rows", () => {
		expect(viewOf([], marks({ minute: 1, failed: true }))).toBeNull();
	});

	it("sorts tools by calls, then name, and sums the totals", () => {
		const result = view([]);
		expect(result.tools.map((t) => t.tool)).toEqual(["Edit", "Bash", "Read"]);
		expect(result.calls).toBe(19);
		expect(result.failed).toBe(5);
		expect(result.marks).toEqual([]);
		expect(result.repeats).toEqual([]);
	});

	it("a single failure is no run", () => {
		const result = view(marks({ minute: 1, failed: true }));
		expect(result.marks).toEqual([
			{
				at: at(1),
				tool: "Bash",
				program: null,
				failed: true,
				run: null,
				after: null,
			},
		]);
		expect(result.repeats).toEqual([]);
	});

	it("two failures in a row are a run of 2", () => {
		const result = view(
			marks(
				{ minute: 1, failed: true, program: "git" },
				{ minute: 2, failed: true, program: "git" },
			),
		);
		expect(result.marks.map((m) => m.run)).toEqual([
			{ index: 1, of: 2 },
			{ index: 2, of: 2 },
		]);
		expect(result.repeats).toEqual([
			{
				tool: "Bash",
				program: "git",
				failures: 2,
				first_at: at(1),
				last_at: at(2),
				recovered_at: null,
				cut: false,
			},
		]);
		expect(result.capped).toBe(false);
	});

	it("three is a run of 3", () => {
		const result = view(
			marks(
				{ minute: 1, failed: true },
				{ minute: 2, failed: true },
				{ minute: 3, failed: true },
			),
		);
		expect(result.marks.map((m) => m.run)).toEqual([
			{ index: 1, of: 3 },
			{ index: 2, of: 3 },
			{ index: 3, of: 3 },
		]);
		expect(result.repeats[0]?.failures).toBe(3);
	});

	it("four is a run of 4", () => {
		const result = view(
			marks(
				{ minute: 1, failed: true },
				{ minute: 2, failed: true },
				{ minute: 3, failed: true },
				{ minute: 4, failed: true },
			),
		);
		expect(result.marks.map((m) => m.run)).toEqual([
			{ index: 1, of: 4 },
			{ index: 2, of: 4 },
			{ index: 3, of: 4 },
			{ index: 4, of: 4 },
		]);
		expect(result.repeats[0]).toMatchObject({
			failures: 4,
			first_at: at(1),
			last_at: at(4),
		});
	});

	it("a later pass of the same fingerprint recovers the run, and its mark carries after", () => {
		const result = view(
			marks(
				{ minute: 1, failed: true },
				{ minute: 2, failed: true },
				{ minute: 3, failed: false },
			),
		);
		expect(result.marks[2]).toEqual({
			at: at(3),
			tool: "Bash",
			program: null,
			failed: false,
			run: null,
			after: 2,
		});
		expect(result.repeats[0]?.recovered_at).toBe(at(3));
		expect(result.failure_marks).toBe(2);
	});

	it("a pass after a single failure carries after 1 and recovers no repeat", () => {
		const result = view(
			marks({ minute: 1, failed: true }, { minute: 2, failed: false }),
		);
		expect(result.marks[1]?.after).toBe(1);
		expect(result.repeats).toEqual([]);
	});

	it("a pass in between breaks the run into two", () => {
		const result = view(
			marks(
				{ minute: 1, failed: true },
				{ minute: 2, failed: true },
				{ minute: 3, failed: false },
				{ minute: 4, failed: true },
				{ minute: 5, failed: true },
			),
		);
		expect(result.repeats).toEqual([
			{
				tool: "Bash",
				program: null,
				failures: 2,
				first_at: at(1),
				last_at: at(2),
				recovered_at: at(3),
				cut: false,
			},
			{
				tool: "Bash",
				program: null,
				failures: 2,
				first_at: at(4),
				last_at: at(5),
				recovered_at: null,
				cut: false,
			},
		]);
		expect(result.marks.map((m) => m.run?.index ?? null)).toEqual([
			1,
			2,
			null,
			1,
			2,
		]);
	});

	it("a different fingerprint never joins a run, even for the same tool", () => {
		const result = view(
			marks(
				{ minute: 1, failed: true, fingerprint: FP_A },
				{ minute: 2, failed: true, fingerprint: FP_B },
				{ minute: 3, failed: true, fingerprint: FP_A },
			),
		);
		expect(result.marks.map((m) => m.run)).toEqual([
			{ index: 1, of: 2 },
			null,
			{ index: 2, of: 2 },
		]);
		expect(result.repeats).toHaveLength(1);
		expect(result.repeats[0]?.first_at).toBe(at(1));
	});

	it("a pass does not end another fingerprint's run", () => {
		const result = view(
			marks(
				{ minute: 1, failed: true, fingerprint: FP_A },
				{ minute: 2, failed: false, fingerprint: FP_B },
				{ minute: 3, failed: true, fingerprint: FP_A },
			),
		);
		expect(result.repeats[0]?.recovered_at).toBeNull();
		expect(result.marks[1]?.after).toBeNull();
	});

	it("a run with no pass did not recover", () => {
		const result = view(
			marks({ minute: 1, failed: true }, { minute: 2, failed: true }),
		);
		expect(result.repeats[0]?.recovered_at).toBeNull();
	});

	it("orders repeats by first_at and takes program from the first failure", () => {
		const result = view(
			marks(
				{ minute: 1, failed: true, fingerprint: FP_A, program: "git" },
				{ minute: 2, failed: true, fingerprint: FP_B, tool: "Edit" },
				{ minute: 3, failed: true, fingerprint: FP_B, tool: "Edit" },
				{ minute: 4, failed: true, fingerprint: FP_A, program: "npm" },
			),
		);
		expect(result.repeats.map((r) => [r.tool, r.program, r.first_at])).toEqual([
			["Bash", "git", at(1)],
			["Edit", null, at(2)],
		]);
	});

	it("the view never carries a fingerprint or a seq", () => {
		const result = view(
			marks({ minute: 1, failed: true }, { minute: 2, failed: true }),
		);
		const text = JSON.stringify(result);
		expect(text).not.toContain(FP_A);
		expect(text).not.toContain("fingerprint");
		expect(text).not.toContain("seq");
	});

	it("failure_marks below failed means the marks were capped", () => {
		const result = view(marks({ minute: 1, failed: true }));
		expect(result.failure_marks).toBe(1);
		expect(result.failure_marks).toBeLessThan(result.failed);
	});

	describe("at MAX_TOOL_MARKS", () => {
		/** A full list: `head` first, then single passes of their own input. */
		function full(...head: Parameters<typeof marks>) {
			const filler = Array.from(
				{ length: MAX_TOOL_MARKS - head.length },
				(_, i) => ({
					minute: 50,
					tool: "Read",
					fingerprint: i.toString(16).padStart(16, "c"),
					failed: false,
				}),
			);
			return marks(...head, ...filler);
		}

		it("is capped, and a run still open at the end is cut, not unrecovered", () => {
			const result = view(
				full(
					{ minute: 1, failed: true, fingerprint: FP_A },
					{ minute: 2, failed: true, fingerprint: FP_A },
					{ minute: 3, failed: true, fingerprint: FP_B },
					{ minute: 4, failed: true, fingerprint: FP_B },
					{ minute: 5, failed: false, fingerprint: FP_B },
				),
			);
			expect(result.capped).toBe(true);
			expect(
				result.repeats.map((r) => [r.first_at, r.cut, r.recovered_at]),
			).toEqual([
				[at(1), true, null],
				[at(3), false, at(5)],
			]);
		});

		it("one mark short is not capped, and an open run is not cut", () => {
			const stored = full(
				{ minute: 1, failed: true },
				{ minute: 2, failed: true },
			).slice(0, MAX_TOOL_MARKS - 1);
			const result = view(stored);
			expect(result.capped).toBe(false);
			expect(result.repeats[0]).toMatchObject({
				cut: false,
				recovered_at: null,
			});
		});
	});
});

// ONL-377. viewOf and the loop trend both read runs from runsOf, so the
// session page and the weekly chart cannot disagree on what a run is.
describe("runsOf", () => {
	it("returns every run, singles included, with the pass that ended it", () => {
		const runs = runsOf(
			marks(
				{ minute: 1, failed: true },
				{ minute: 2, failed: true, fingerprint: FP_B },
				{ minute: 3, failed: false },
			),
			false,
		);
		expect(runs).toEqual([
			{ members: [0], program: null, pass: 2, cut: false },
			{ members: [1], program: null, pass: null, cut: false },
		]);
	});

	it("a run open at the end is cut only when the list was capped", () => {
		const open = marks(
			{ minute: 1, failed: true },
			{ minute: 2, failed: true },
		);
		expect(runsOf(open, true)[0]?.cut).toBe(true);
		expect(runsOf(open, false)[0]?.cut).toBe(false);
	});

	it("passes with no run before them make no run", () => {
		expect(runsOf(marks({ minute: 1, failed: false }), false)).toEqual([]);
	});
});

describe("loopsOf", () => {
	const failing = (n: number, fingerprint = FP_A) =>
		Array.from({ length: n }, (_, i) => ({
			minute: i,
			failed: true,
			fingerprint,
		}));

	it("is a run of LOOP_FAILURES or more, the session page's threshold", () => {
		expect(LOOP_FAILURES).toBe(3);
		expect(loopsOf(marks(...failing(2)))).toEqual({
			looped: false,
			unrecovered: false,
		});
		expect(loopsOf(marks(...failing(3)))).toEqual({
			looped: true,
			unrecovered: true,
		});
	});

	it("a loop that passed in the end is looped but not unrecovered", () => {
		expect(loopsOf(marks(...failing(3), { minute: 9, failed: false }))).toEqual(
			{ looped: true, unrecovered: false },
		);
	});

	it("a cut loop still looped, but is never called unrecovered", () => {
		const filler = Array.from({ length: MAX_TOOL_MARKS - 3 }, (_, i) => ({
			minute: 50,
			tool: "Read",
			fingerprint: i.toString(16).padStart(16, "c"),
			failed: false,
		}));
		// The loop opens after the filler, so it is still open when the list ends.
		expect(loopsOf(marks(...filler, ...failing(3)))).toEqual({
			looped: true,
			unrecovered: false,
		});
	});

	it("agrees with viewOf's repeats on every fixture above", () => {
		const fixtures = [
			marks(...failing(4), { minute: 9, failed: false }),
			marks(...failing(3, FP_A), ...failing(2, FP_B)),
			marks(
				{ minute: 1, failed: true },
				{ minute: 2, failed: false },
				{ minute: 3, failed: true },
				{ minute: 4, failed: true },
			),
		];
		for (const stored of fixtures) {
			const repeats = view(stored).repeats;
			const loops = repeats.filter((r) => r.failures >= LOOP_FAILURES);
			expect(loopsOf(stored)).toEqual({
				looped: loops.length > 0,
				unrecovered: loops.some((r) => !r.cut && r.recovered_at === null),
			});
		}
	});
});
