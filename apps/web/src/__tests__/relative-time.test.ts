import { describe, expect, it } from "vitest";
import { relativeTime } from "../lib/relativeTime";

const now = new Date("2026-12-11T12:00:00Z");
const before = (ms: number) => new Date(now.getTime() - ms).toISOString();

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("relativeTime", () => {
	it.each([
		[0, "just now"],
		[59_000, "just now"],
		[MINUTE, "1 minute ago"],
		[45 * MINUTE, "45 minutes ago"],
		[HOUR, "1 hour ago"],
		[2 * HOUR + 40 * MINUTE, "2 hours ago"],
		[DAY, "yesterday"],
		[3 * DAY, "3 days ago"],
		[29 * DAY, "29 days ago"],
		[45 * DAY, "1 month ago"],
		[200 * DAY, "6 months ago"],
		// Twelve 30-day months come before 365 days do.
		[362 * DAY, "1 year ago"],
		[400 * DAY, "1 year ago"],
		[800 * DAY, "2 years ago"],
	])("%i ms before now reads %s", (ms, expected) => {
		expect(relativeTime(before(ms), now)).toBe(expected);
	});

	// A machine clock a little ahead of the reader's is the likeliest cause,
	// and "in 2 minutes" for something that already happened is nonsense.
	it("reads a time slightly in the future as just now", () => {
		expect(relativeTime(before(-5 * MINUTE), now)).toBe("just now");
	});

	it("returns an empty string for an unreadable time", () => {
		expect(relativeTime("not a date", now)).toBe("");
	});
});
