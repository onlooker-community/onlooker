import { describe, expect, it } from "vitest";
import {
	isTimeZone,
	readFrom,
	WINDOW_WEEKS,
	weekOf,
	windowWeeks,
} from "./weeks.js";

const NY = "America/New_York";

describe("isTimeZone", () => {
	it("accepts an IANA zone", () => {
		expect(isTimeZone(NY)).toBe(true);
		expect(isTimeZone("Asia/Tokyo")).toBe(true);
	});

	it("refuses anything else", () => {
		expect(isTimeZone("Mars/Olympus_Mons")).toBe(false);
		expect(isTimeZone("")).toBe(false);
	});
});

describe("weekOf", () => {
	it("is the Monday that starts the week, in the zone given", () => {
		// Wednesday 9 December, 10:00 in New York.
		expect(weekOf(new Date("2026-12-09T15:00:00Z"), NY)).toBe("2026-12-07");
	});

	// One instant, two zones, two weeks: Monday 01:00 in Tokyo is still
	// Sunday 11:00 in New York.
	it("places the same instant by each zone's own calendar", () => {
		const instant = new Date("2026-12-06T16:00:00Z");
		expect(weekOf(instant, "Asia/Tokyo")).toBe("2026-12-07");
		expect(weekOf(instant, NY)).toBe("2026-11-30");
	});

	// New York fell back at 02:00 on Sunday 1 November 2026. An hour-offset
	// calculation that assumed the summer offset would put this Sunday-night
	// session into the next week.
	it("keeps a Sunday-night session in its own week across a DST change", () => {
		expect(weekOf(new Date("2026-11-02T04:30:00Z"), NY)).toBe("2026-10-26");
		expect(weekOf(new Date("2026-11-02T05:30:00Z"), NY)).toBe("2026-11-02");
	});
});

describe("windowWeeks", () => {
	it("is twelve Mondays, oldest first, ending with this week", () => {
		const weeks = windowWeeks(new Date("2026-12-09T15:00:00Z"), NY);

		expect(weeks).toHaveLength(WINDOW_WEEKS);
		expect(weeks.at(-1)).toBe("2026-12-07");
		expect(weeks[0]).toBe("2026-09-21");
		for (let i = 1; i < weeks.length; i++) {
			const gap = Date.parse(weeks[i]) - Date.parse(weeks[i - 1]);
			expect(gap).toBe(7 * 24 * 3_600_000);
		}
	});
});

describe("readFrom", () => {
	// UTC+14 is the furthest ahead any zone runs.
	it("is fourteen hours before UTC midnight on the week's Monday", () => {
		expect(readFrom("2026-09-14")).toBe("2026-09-13T10:00:00.000Z");
	});
});
