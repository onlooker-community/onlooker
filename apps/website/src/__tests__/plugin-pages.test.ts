import { describe, expect, it, vi } from "vitest";
import { allProse, joinPlugins } from "../data/plugins";
import marketplaceFixture from "../data/plugins/marketplace.fixture.json";

const fixture = marketplaceFixture.plugins;

// The fixture stands in for the marketplace because tests run offline. The
// production build makes the same join against live data, strictly, and
// joinPlugins throws there for any plugin the fixture lists, so a plugin
// cannot ship without a page. A plugin the fixture does not list yet is new
// since the last sync: it is left off with a warning, so an ecosystem release
// cannot fail a website deploy (ONL-354). These fixture checks are what catch
// a missing prose file, in the sync PR that adds the plugin to the fixture.
describe("plugin pages and the marketplace", () => {
	it("give every marketplace plugin a prose file", () => {
		const prose = new Set(allProse.map((p) => p.slug));
		expect(fixture.map((p) => p.name).filter((n) => !prose.has(n))).toEqual([]);
	});

	it("keep no prose file for a plugin the marketplace does not list", () => {
		const listed = new Set(fixture.map((p) => p.name));
		expect(allProse.map((p) => p.slug).filter((s) => !listed.has(s))).toEqual(
			[],
		);
	});

	const newcomer = {
		name: "newcomer",
		version: "0.1.0",
		description: "Just shipped.",
		readmeUrl:
			"https://github.com/onlooker-community/ecosystem/blob/main/plugins/newcomer/README.md",
	};

	it("refuse to build a plugin the fixture lists with no prose when strict", () => {
		const known = new Set([...fixture.map((p) => p.name), newcomer.name]);
		expect(() =>
			joinPlugins([...fixture, newcomer], {
				required: true,
				known,
				warn: vi.fn(),
			}),
		).toThrow(/newcomer/);
	});

	// cue reached ecosystem's main before the sync brought it into the fixture,
	// and every website deploy failed until its page landed (ONL-354).
	it("warn about and leave out a plugin newer than the fixture, even when strict", () => {
		const warn = vi.fn();
		const pages = joinPlugins([...fixture, newcomer], {
			required: true,
			warn,
		});
		expect(warn).toHaveBeenCalledOnce();
		expect(warn.mock.calls[0][0]).toMatch(/newcomer/);
		expect(pages.map((p) => p.slug)).toEqual(fixture.map((p) => p.name));
	});

	it("treat the committed fixture as the plugins that must have a page", () => {
		const [first] = fixture;
		const known = new Set([first.name]);
		const orphan = { ...first, name: "orphan" };
		expect(() =>
			joinPlugins([orphan], { required: true, known: new Set(["orphan"]) }),
		).toThrow(/orphan/);
		expect(
			joinPlugins([orphan], { required: true, known, warn: vi.fn() }),
		).toEqual([]);
	});

	it("warn about and leave out a plugin with no prose when not strict", () => {
		const warn = vi.fn();
		const pages = joinPlugins([...fixture, newcomer], {
			required: false,
			warn,
		});
		expect(warn).toHaveBeenCalledOnce();
		expect(warn.mock.calls[0][0]).toMatch(/newcomer/);
		expect(pages.map((p) => p.slug)).toEqual(fixture.map((p) => p.name));
	});

	it("take version and description from the marketplace, not the prose", () => {
		const [first] = joinPlugins(
			[{ ...fixture[1], version: "9.9.9", description: "Live." }],
			{ required: true },
		);
		expect(first.version).toBe("9.9.9");
		expect(first.description).toBe("Live.");
	});

	it("let the marketplace win even if a prose file carries stale fields", () => {
		// The types forbid version and description on prose, so a stale one can only
		// arrive by leftover data. Plant one and check the join still ignores it.
		const prose = allProse.find((p) => p.slug === fixture[1].name);
		if (!prose) throw new Error(`no prose for ${fixture[1].name}`);
		const loose = prose as unknown as Record<string, unknown>;
		Object.assign(loose, { version: "0.0.0", description: "Stale." });
		try {
			const [first] = joinPlugins(
				[{ ...fixture[1], version: "9.9.9", description: "Live." }],
				{ required: true },
			);
			expect(first.version).toBe("9.9.9");
			expect(first.description).toBe("Live.");
		} finally {
			delete loose.version;
			delete loose.description;
		}
	});

	it("keep two to four how-it-works lines per plugin", () => {
		for (const p of allProse) {
			expect(p.howItWorks.length, p.slug).toBeGreaterThanOrEqual(2);
			expect(p.howItWorks.length, p.slug).toBeLessThanOrEqual(4);
		}
	});
});
