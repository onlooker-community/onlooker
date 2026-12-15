import { describe, expect, it } from "vitest";
import type { SessionToolsView, ToolRepeat } from "../api/sessionsApi";
import {
	cappedNote,
	clockTime,
	markStatus,
	repeatBadge,
	repeatSentence,
	shareRows,
	timelineLabel,
	timelinePlacement,
	timelineTicks,
	toolFindings,
	toolLabel,
	toolLead,
} from "../lib/sessionTools";

const TZ = "UTC";
const at = (hhmm: string) => `2026-11-19T${hhmm}:00.000Z`;
const t = (hhmm: string) => clockTime(at(hhmm), TZ);

function view(overrides: Partial<SessionToolsView> = {}): SessionToolsView {
	return {
		tools: [
			{ tool: "Bash", calls: 38, failed: 5 },
			{ tool: "Read", calls: 27, failed: 0 },
			{ tool: "mcp__plugin_curator__save_note", calls: 5, failed: 2 },
		],
		calls: 70,
		failed: 7,
		marks: [],
		failure_marks: 7,
		capped: false,
		repeats: [],
		...overrides,
	};
}

function repeat(overrides: Partial<ToolRepeat> = {}): ToolRepeat {
	return {
		tool: "Bash",
		program: "pnpm",
		failures: 3,
		first_at: at("14:12"),
		last_at: at("14:16"),
		recovered_at: at("14:21"),
		cut: false,
		...overrides,
	};
}

/** A run still open when the capped list of marks ended. */
const cut = (overrides: Partial<ToolRepeat> = {}) =>
	repeat({ recovered_at: null, cut: true, ...overrides });

describe("toolLabel", () => {
	it("joins Bash and its program", () => {
		expect(toolLabel("Bash", "pnpm")).toBe("Bash · pnpm");
	});

	it("is the bare name without a program", () => {
		expect(toolLabel("Bash", null)).toBe("Bash");
		expect(toolLabel("Read", null)).toBe("Read");
	});

	it("splits an MCP name on its first and last separator", () => {
		expect(toolLabel("mcp__plugin_design_linear__save_issue", null)).toBe(
			"plugin_design_linear · save_issue",
		);
		expect(toolLabel("mcp__curator__save_note", null)).toBe(
			"curator · save_note",
		);
	});

	it("leaves a name it can't split as it is", () => {
		expect(toolLabel("mcp__lonely", null)).toBe("mcp__lonely");
		expect(toolLabel("(other)", null)).toBe("(other)");
	});
});

describe("clockTime", () => {
	it("is a clock time in the zone it is given", () => {
		expect(clockTime(at("14:09"), TZ)).toMatch(/2:09/);
		expect(clockTime(at("14:09"), "Asia/Tokyo")).toMatch(/11:09/);
	});
});

describe("toolLead", () => {
	it("counts calls and failures, with the longest recovered loop", () => {
		expect(
			toolLead(
				view({
					repeats: [
						repeat({ failures: 2, recovered_at: null }),
						repeat({ failures: 3 }),
						repeat({ tool: "Edit", program: null, failures: 4 }),
					],
				}),
			),
		).toEqual({
			calls: "70 tool calls",
			failed: "7",
			loop: { label: "Edit", failures: 4, recovered: true },
		});
	});

	it("prefers a recovered loop over a longer one that didn't pass", () => {
		expect(
			toolLead(
				view({
					repeats: [
						repeat({ failures: 6, recovered_at: null }),
						repeat({ failures: 3 }),
					],
				}),
			).loop,
		).toEqual({ label: "Bash · pnpm", failures: 3, recovered: true });
	});

	it("falls back to a loop that never passed", () => {
		expect(
			toolLead(view({ repeats: [repeat({ failures: 5, recovered_at: null })] }))
				.loop,
		).toEqual({ label: "Bash · pnpm", failures: 5, recovered: false });
	});

	it("has no loop for runs of two", () => {
		expect(
			toolLead(view({ repeats: [repeat({ failures: 2 })] })).loop,
		).toBeNull();
	});

	it("leaves out a cut run, whose ending is not known", () => {
		expect(
			toolLead(
				view({
					capped: true,
					repeats: [
						cut({ failures: 6 }),
						repeat({ failures: 4, recovered_at: null }),
					],
				}),
			).loop,
		).toEqual({ label: "Bash · pnpm", failures: 4, recovered: false });
		expect(
			toolLead(view({ capped: true, repeats: [cut({ failures: 6 })] })).loop,
		).toBeNull();
	});

	it("has no failure figure when nothing failed", () => {
		expect(toolLead(view({ calls: 1, failed: 0 }))).toEqual({
			calls: "1 tool call",
			failed: null,
			loop: null,
		});
	});
});

describe("toolFindings", () => {
	it("says what each kind of run cost", () => {
		expect(
			toolFindings(
				view({
					repeats: [
						repeat(),
						repeat({
							tool: "WebFetch",
							program: null,
							failures: 4,
							first_at: at("14:24"),
							last_at: at("14:28"),
							recovered_at: null,
						}),
						repeat({
							tool: "mcp__curator__save_note",
							program: null,
							failures: 2,
							first_at: at("14:33"),
							last_at: at("14:34"),
							recovered_at: null,
						}),
					],
				}),
				TZ,
			),
		).toEqual([
			`A Bash · pnpm call failed 3 times in a row from ${t("14:12")} to ${t("14:16")}, then passed at ${t("14:21")}. It cost about 9 minutes.`,
			`A WebFetch call failed 4 times in a row from ${t("14:24")} to ${t("14:28")}, and did not pass.`,
			`curator · save_note failed twice, at ${t("14:33")} and ${t("14:34")}, and was not tried again.`,
		]);
	});

	it("caps at 3, loops first, and skips a run of two that recovered", () => {
		const findings = toolFindings(
			view({
				repeats: [
					repeat({
						tool: "Edit",
						program: null,
						failures: 2,
						first_at: at("14:01"),
						last_at: at("14:02"),
						recovered_at: null,
					}),
					repeat({ failures: 2, first_at: at("14:03"), last_at: at("14:04") }),
					repeat({ first_at: at("14:05"), last_at: at("14:06") }),
					repeat({
						tool: "Grep",
						program: null,
						failures: 5,
						first_at: at("14:07"),
						last_at: at("14:08"),
						recovered_at: null,
					}),
					repeat({
						tool: "Write",
						program: null,
						first_at: at("14:09"),
						last_at: at("14:10"),
						recovered_at: at("14:10"),
					}),
				],
			}),
			TZ,
		);
		expect(findings).toHaveLength(3);
		expect(findings[0]).toMatch(/^A Bash · pnpm call failed 3 times/);
		expect(findings[1]).toMatch(/^A Grep call failed 5 times/);
		expect(findings[2]).toMatch(/^A Write call failed 3 times/);
	});

	it("puts an unrecovered run of two after the loops", () => {
		const findings = toolFindings(
			view({
				repeats: [
					repeat({
						tool: "Edit",
						program: null,
						failures: 2,
						first_at: at("14:01"),
						last_at: at("14:02"),
						recovered_at: null,
					}),
					repeat({ first_at: at("14:05"), last_at: at("14:06") }),
				],
			}),
			TZ,
		);
		expect(findings[0]).toMatch(/^A Bash · pnpm call/);
		expect(findings[1]).toMatch(/^Edit failed twice/);
	});

	it("never says a loop cost less than a minute", () => {
		const [finding] = toolFindings(
			view({
				repeats: [
					repeat({
						first_at: "2026-11-19T14:12:00.000Z",
						recovered_at: "2026-11-19T14:12:10.000Z",
					}),
				],
			}),
			TZ,
		);
		expect(finding).toMatch(/It cost about 1 minute\.$/);
	});

	it("is empty with no repeats", () => {
		expect(toolFindings(view(), TZ)).toEqual([]);
	});

	it("says nothing of a cut run, of any length", () => {
		expect(
			toolFindings(
				view({
					capped: true,
					repeats: [cut({ failures: 5 }), cut({ failures: 2 })],
				}),
				TZ,
			),
		).toEqual([]);
	});
});

describe("repeatBadge", () => {
	it("says recovered, did not recover, or not known when cut", () => {
		expect(repeatBadge(repeat())).toEqual({ text: "Recovered", tone: "ok" });
		expect(repeatBadge(repeat({ recovered_at: null }))).toEqual({
			text: "Did not recover",
			tone: "danger",
		});
		expect(repeatBadge(cut())).toEqual({
			text: "Not known: the list was cut",
			tone: "neutral",
		});
	});
});

describe("timelinePlacement", () => {
	const marks = [
		{
			at: at("14:10"),
			tool: "Bash",
			program: "git",
			failed: true,
			run: null,
			after: null,
		},
		{
			at: at("14:30"),
			tool: "Edit",
			program: null,
			failed: true,
			run: null,
			after: null,
		},
	];

	it("places each mark along the session, start to end", () => {
		expect(
			timelinePlacement(view({ marks }), at("14:00"), at("14:40")).map(
				(p) => p.pct,
			),
		).toEqual([25, 75]);
	});

	it("runs to the last mark while the session is still going", () => {
		expect(
			timelinePlacement(view({ marks }), at("13:50"), null).map((p) => p.pct),
		).toEqual([50, 100]);
	});

	// The recorded start can be later than the transcript's first call, so a
	// mark can fall outside the session. Clamped, those piled up at the edge.
	it("widens the strip to a mark before the session's start", () => {
		expect(
			timelinePlacement(view({ marks }), at("14:20"), at("14:50")).map(
				(p) => p.pct,
			),
		).toEqual([0, 50]);
	});

	it("widens the strip to a mark after the session's end", () => {
		expect(
			timelinePlacement(view({ marks }), at("14:00"), at("14:20")).map(
				(p) => p.pct,
			),
		).toEqual([(10 / 30) * 100, 100]);
	});

	it("ticks the widened strip", () => {
		const ticks = timelineTicks(view({ marks }), at("14:20"), at("14:50"), TZ);
		expect([ticks[0].label, ticks[4].label]).toEqual([t("14:10"), t("14:50")]);
	});

	it("has five evenly spaced clock ticks", () => {
		expect(
			timelineTicks(view({ marks }), at("14:00"), at("14:40"), TZ),
		).toEqual([
			{ pct: 0, label: t("14:00"), align: "start", narrow: true },
			{ pct: 25, label: t("14:10"), align: "center", narrow: false },
			{ pct: 50, label: t("14:20"), align: "center", narrow: true },
			{ pct: 75, label: t("14:30"), align: "center", narrow: false },
			{ pct: 100, label: t("14:40"), align: "end", narrow: true },
		]);
	});

	it("keeps start, middle and end on a narrow screen, pinned to the edges", () => {
		const ticks = timelineTicks(view({ marks }), at("14:00"), at("14:40"), TZ);
		const narrow = ticks.filter((tick) => tick.narrow);
		expect(narrow.map((tick) => [tick.pct, tick.align])).toEqual([
			[0, "start"],
			[50, "center"],
			[100, "end"],
		]);
	});
});

describe("the timeline's text alternative", () => {
	it("names every mark, in order", () => {
		const marks = [
			{
				at: at("14:09"),
				tool: "Bash",
				program: "git",
				failed: true,
				run: null,
				after: null,
			},
			{
				at: at("14:12"),
				tool: "Bash",
				program: "pnpm",
				failed: true,
				run: { index: 1, of: 2 },
				after: null,
			},
			{
				at: at("14:21"),
				tool: "Bash",
				program: "pnpm",
				failed: false,
				run: null,
				after: 3,
			},
		];
		expect(timelineLabel(view({ marks }), TZ)).toBe(
			[
				`${t("14:09")}, Bash · git failed`,
				`${t("14:12")}, Bash · pnpm failed`,
				`${t("14:21")}, Bash · pnpm passed after 3 failures`,
			].join("; "),
		);
	});

	it("says what each mark in the list was", () => {
		const base = {
			at: at("14:09"),
			tool: "Bash",
			program: null,
		};
		expect(markStatus({ ...base, failed: true, run: null, after: null })).toBe(
			"Failed once",
		);
		expect(
			markStatus({
				...base,
				failed: true,
				run: { index: 2, of: 3 },
				after: null,
			}),
		).toBe("Failed, 2 of 3");
		expect(markStatus({ ...base, failed: false, run: null, after: 3 })).toBe(
			"Passed, after 3 failures",
		);
	});
});

describe("cappedNote", () => {
	it("appears only when the marks stop short of the failures", () => {
		expect(cappedNote(view({ failed: 140, failure_marks: 98 }))).toBe(
			"Showing the first 98 failures of 140.",
		);
		expect(cappedNote(view({ failed: 7, failure_marks: 7 }))).toBeNull();
	});

	it("names failures when some were dropped, and marks when only passes were", () => {
		expect(
			cappedNote(view({ capped: true, failed: 140, failure_marks: 98 })),
		).toBe("Showing the first 98 failures of 140.");
		const marks = Array.from({ length: 100 }, () => ({
			at: at("14:09"),
			tool: "Bash",
			program: null,
			failed: false,
			run: null,
			after: 1,
		}));
		expect(
			cappedNote(view({ capped: true, failed: 7, failure_marks: 7, marks })),
		).toBe("Showing the first 100 marks; later ones were not kept.");
	});
});

describe("repeatSentence", () => {
	it("says how many times and when", () => {
		expect(repeatSentence(repeat(), TZ)).toBe(
			`The same call failed 3 times in a row, from ${t("14:12")} to ${t("14:16")}.`,
		);
	});
});

describe("shareRows", () => {
	it("gives each tool its share of every call", () => {
		expect(
			shareRows(
				view({
					tools: [
						{ tool: "Bash", calls: 30, failed: 3 },
						{ tool: "Read", calls: 15, failed: 0 },
						{ tool: "mcp__curator__save_note", calls: 5, failed: 2 },
					],
					calls: 50,
				}),
			),
		).toEqual([
			{ tool: "Bash", label: "Bash", calls: 30, failed: 3, sharePct: 60 },
			{ tool: "Read", label: "Read", calls: 15, failed: 0, sharePct: 30 },
			{
				tool: "mcp__curator__save_note",
				label: "curator · save_note",
				calls: 5,
				failed: 2,
				sharePct: 10,
			},
		]);
	});

	it("has no share to give when nothing was called", () => {
		expect(
			shareRows(
				view({ tools: [{ tool: "Bash", calls: 0, failed: 0 }], calls: 0 }),
			)[0].sharePct,
		).toBe(0);
	});
});
