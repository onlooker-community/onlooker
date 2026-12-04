import { describe, expect, it } from "vitest";
import { ZLesson } from "./lesson.js";

const valid = {
	id: "01KZ8FMKAM734ZS7JK24D2DK0R",
	schema_version: 2,
	claim: "Pin vitest and vite to compatible majors; vitest >=4 needs vite >=6.",
	rationale:
		"vitest 4 imports vite/module-runner, a subpath vite 5 does not export.",
	evidence: {
		artifact_ids: ["01KZ45MKAM734ZS7JK24D2DK0R"],
		session_ids: ["e967f5f9-1234-4321-8888-abcdefabcdef"],
		project_key: "6a7678979e31",
		observed_at: "2026-08-03T15:59:48Z",
		resolution: "Upgraded vite 5.4.11 to 8.0.16; 267 tests pass.",
	},
	applies_to: {
		stack: ["vitest", "vite"],
		scope: { kind: "versioned", versions: { vite: "<6", vitest: ">=4" } },
		file_patterns: ["**/vite.config.*"],
		task_kinds: ["test-setup", "ci"],
	},
	visibility: "public",
	consensus: { judges: 3, agreed: 3, decided_at: "2026-08-06T12:00:00Z" },
	status: "active",
	superseded_by: null,
	source: "local",
	author_key: "b3f1c2d4e5a67890b3f1c2d4e5a67890",
	promoted_at: "2026-08-06T12:00:01Z",
};

describe("ZLesson", () => {
	it("accepts a complete lesson", () => {
		expect(ZLesson.parse(valid)).toEqual(valid);
	});

	it("accepts every lifecycle state including retracted", () => {
		for (const status of ["active", "refuted", "superseded", "retracted"]) {
			expect(ZLesson.safeParse({ ...valid, status }).success).toBe(true);
		}
	});

	it("rejects expired as a status, because expiry is not a state", () => {
		expect(ZLesson.safeParse({ ...valid, status: "expired" }).success).toBe(
			false,
		);
	});

	it("accepts a superseded_by pointer", () => {
		expect(
			ZLesson.safeParse({
				...valid,
				status: "superseded",
				superseded_by: "01KZ9AMKAM734ZS7JK24D2DK0R",
			}).success,
		).toBe(true);
	});

	// A private lesson runs no jury, so librarian records 0 judges. Which
	// tiers may do that is a cross-field rule, enforced at ingest.
	it("accepts a lesson no jury judged", () => {
		expect(
			ZLesson.safeParse({
				...valid,
				visibility: "private",
				consensus: { judges: 0, agreed: 0, decided_at: "2026-08-06T12:00:00Z" },
			}).success,
		).toBe(true);
	});

	it("rejects a negative jury", () => {
		expect(
			ZLesson.safeParse({
				...valid,
				consensus: {
					judges: -1,
					agreed: 0,
					decided_at: "2026-08-06T12:00:00Z",
				},
			}).success,
		).toBe(false);
	});

	it("rejects an unknown visibility tier", () => {
		expect(ZLesson.safeParse({ ...valid, visibility: "team" }).success).toBe(
			false,
		);
	});

	it("rejects any schema_version other than 2", () => {
		for (const schema_version of [1, 3]) {
			expect(ZLesson.safeParse({ ...valid, schema_version }).success).toBe(
				false,
			);
		}
	});

	it("rejects unknown top-level fields", () => {
		expect(ZLesson.safeParse({ ...valid, injected: true }).success).toBe(false);
	});

	it("rejects an email address as an author_key", () => {
		expect(
			ZLesson.safeParse({
				...valid,
				author_key: "meagan@example.com",
			}).success,
		).toBe(false);
	});

	it("rejects the old 12-hex author_key width", () => {
		expect(
			ZLesson.safeParse({ ...valid, author_key: "b3f1c2d4e5a6" }).success,
		).toBe(false);
	});
});
