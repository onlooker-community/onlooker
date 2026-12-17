import { describe, expect, it } from "vitest";
import {
	headerSectionFor,
	SECTIONS,
	sectionFor,
	TAB_GROUPS,
} from "../components/sections";

// Pure path logic, no render: this is the rule AppShell uses to pick the h1
// and titles.ts uses to pick the document title, so it is worth pinning on
// its own rather than only through whatever a page happens to render.
describe("sectionFor", () => {
	it("matches a section exactly", () => {
		expect(sectionFor("/lessons")?.label).toBe("Lessons");
	});

	// The reason /lessons/:id shows "Lessons" rather than no heading at all.
	it("matches a child of a section", () => {
		expect(sectionFor("/lessons/01J8Z4K2M3N4P5Q6R7S8T9V0W1")?.label).toBe(
			"Lessons",
		);
	});

	// The slash in the prefix is load-bearing and this is what proves it.
	// Without it a future /lessons-archive would render under the Lessons
	// heading and mark the Lessons nav link as the current page.
	it("does not match a sibling that merely shares a prefix", () => {
		expect(sectionFor("/lessons-archive")).toBeUndefined();
	});

	it("returns undefined for a path in no section", () => {
		expect(sectionFor("/login")).toBeUndefined();
	});
});

// ONL-372. Gates and Spend left the header for tabs on Plugins and Projects,
// so the header link that is current on them is their group's, not their own.
describe("headerSectionFor", () => {
	it("lights up the group for a page reached by its tabs", () => {
		expect(headerSectionFor("/gates")?.label).toBe("Plugins");
		expect(headerSectionFor("/spend")?.label).toBe("Projects");
	});

	it("keeps a section's own children under it", () => {
		expect(headerSectionFor("/plugins/compass")?.label).toBe("Plugins");
		expect(headerSectionFor("/sessions/time")?.label).toBe("Sessions");
	});

	it("returns undefined for a path in no section", () => {
		expect(headerSectionFor("/login")).toBeUndefined();
	});

	// A typo here would take a page out of the header with nothing to reach it.
	it("groups only paths that are sections", () => {
		const paths = SECTIONS.map((s) => s.to as string);
		for (const [to, members] of Object.entries(TAB_GROUPS)) {
			expect(members[0]).toBe(to);
			for (const member of members) expect(paths).toContain(member);
		}
	});
});
