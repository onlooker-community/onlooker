import { describe, expect, it } from "vitest";
import { newUlid } from "./ulid.js";

describe("newUlid", () => {
	it("is 26 Crockford base32 characters", () => {
		expect(newUlid(new Date("2026-12-13T00:00:00.000Z"))).toMatch(
			/^[0-9A-HJKMNP-TV-Z]{26}$/,
		);
	});

	it("sorts an id from a later millisecond after an earlier one", () => {
		const earlier = newUlid(new Date("2026-12-13T00:00:00.000Z"));
		const later = newUlid(new Date("2026-12-13T00:00:00.001Z"));
		expect(later > earlier).toBe(true);
	});

	it("does not repeat within one millisecond", () => {
		const at = new Date("2026-12-13T00:00:00.000Z");
		expect(newUlid(at)).not.toBe(newUlid(at));
	});
});
