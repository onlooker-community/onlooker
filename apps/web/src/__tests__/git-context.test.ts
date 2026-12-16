import { describe, expect, it } from "vitest";
import type { TimelineBranch } from "../api/projectsApi";
import {
	badgeText,
	countsSentence,
	dayLabel,
	isStale,
	STATUS_MARKS,
	weekHeading,
} from "../lib/gitContext";

function branch(overrides: Partial<TimelineBranch> = {}): TimelineBranch {
	return {
		branch: "feat/x",
		state: "open",
		merged_at: null,
		checked_at: null,
		first_at: "2026-12-01T00:00:00.000Z",
		last_at: "2026-12-05T00:00:00.000Z",
		session_count: 1,
		minutes: 10,
		commits: null,
		sessions: [],
		...overrides,
	};
}

describe("git context wording", () => {
	it("heads a week with its Monday's date", () => {
		expect(weekHeading("2026-11-16")).toBe("Week of 16 November");
	});

	it("names a day in the reader's zone, not UTC", () => {
		// 20:00 UTC on Sunday is Monday morning in Tokyo.
		expect(dayLabel("2026-12-13T20:00:00.000Z", "UTC")).toBe("Sun 13 Dec");
		expect(dayLabel("2026-12-13T20:00:00.000Z", "Asia/Tokyo")).toBe(
			"Mon 14 Dec",
		);
	});

	it("leaves an unknown commit count out of the sentence", () => {
		expect(countsSentence(5, 12, 200)).toBe(
			"5 sessions, 12 commits, 3h 20m with an agent.",
		);
		expect(countsSentence(1, null, 40)).toBe("1 session, 40m with an agent.");
		expect(countsSentence(2, 0, 40)).toBe(
			"2 sessions, 0 commits, 40m with an agent.",
		);
	});

	it("dates a merge, and words every other state", () => {
		expect(
			badgeText(
				{
					state: "merged",
					merged_at: "2026-11-20T12:00:00.000Z",
					checked_at: null,
				},
				"UTC",
			),
		).toBe("Merged Fri 20 Nov");
		expect(
			badgeText({ state: "deleted", merged_at: null, checked_at: null }, "UTC"),
		).toBe("Deleted, not found on main");
	});

	it("gives every state its own glyph, and unknown no fill", () => {
		const glyphs = Object.values(STATUS_MARKS).map((m) => m.glyph);
		expect(new Set(glyphs).size).toBe(glyphs.length);
		expect(STATUS_MARKS.unknown.fill).toBeNull();
	});

	it("calls an open branch stale from ten days without a session", () => {
		const now = new Date("2026-12-15T00:00:00.000Z");
		expect(isStale(branch(), now)).toBe(true);
		expect(isStale(branch({ last_at: "2026-12-05T00:00:01.000Z" }), now)).toBe(
			false,
		);
		expect(isStale(branch({ state: "merged" }), now)).toBe(false);
		expect(isStale(branch({ state: "unknown" }), now)).toBe(false);
	});
});
