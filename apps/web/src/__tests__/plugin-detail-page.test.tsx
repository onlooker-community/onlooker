import { AuthApiError } from "@onlooker/auth-react";
import { BUCKETS, bucketOf } from "@onlooker/plugin-health";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getPlugin: vi.fn(), listLabels: vi.fn() }));
vi.mock("../api/pluginsApi", () => ({ getPlugin: mocks.getPlugin }));
vi.mock("../api/labelsApi", async () => {
	const actual =
		await vi.importActual<typeof import("../api/labelsApi")>(
			"../api/labelsApi",
		);
	return { ...actual, listLabels: mocks.listLabels };
});

const { default: PluginDetailPage } = await import("../pages/PluginDetailPage");

const SCOPE = {
	scope: "user",
	git_commit_sha: null,
	installed_at: null,
	last_updated: null,
	enabled: true,
};

function detail(overrides: Record<string, unknown> = {}) {
	return {
		name: "librarian",
		window: { start: "2026-09-14", weeks: 12 },
		weeks: Array.from({ length: 12 }, (_, i) => ({
			week_start: `2026-09-${14 + i}`,
			sessions: i < 4 ? 0 : 10,
			failed_sessions: i < 8 ? 0 : 3,
		})),
		failed_sessions: [
			{
				machine_id: "m1",
				session_id: "s1",
				started_at: "2026-12-08T15:00:00Z",
				failed: 2,
				machine_name: "work laptop",
				projects: [{ key: "aaaaaaaaaaaa", basis: "remote" }],
				versions: ["0.7.1"],
			},
		],
		versions: [
			{
				version: "0.7.1",
				sessions: 10,
				failed: 6,
				first_seen: "2026-11-20T10:00:00Z",
				last_seen: "2026-12-08T15:00:00Z",
			},
			{
				version: "0.6.4",
				sessions: 20,
				failed: 2,
				first_seen: "2026-09-20T10:00:00Z",
				last_seen: "2026-11-19T10:00:00Z",
			},
			{
				version: null,
				sessions: 3,
				failed: 0,
				first_seen: "2026-09-15T10:00:00Z",
				last_seen: "2026-10-01T10:00:00Z",
			},
		],
		machines: [
			{
				machine_id: "m1",
				machine_name: "work laptop",
				inventory_at: "2026-12-09T12:00:00Z",
				scopes: [{ ...SCOPE, version: "0.7.1" }],
			},
			{
				machine_id: "m2",
				machine_name: "desk",
				inventory_at: "2026-12-09T12:00:00Z",
				scopes: [{ ...SCOPE, version: "0.6.4" }],
			},
		],
		reporting_machines: 2,
		...overrides,
	};
}

function renderAt(path = "/plugins/librarian") {
	return render(
		<MemoryRouter initialEntries={[path]}>
			<Routes>
				<Route path="/plugins/:name" element={<PluginDetailPage />} />
			</Routes>
		</MemoryRouter>,
	);
}

// Braces, not an arrow expression: vitest runs a function a beforeEach returns
// as that test's cleanup, and mockReset returns the mock itself.
beforeEach(() => {
	mocks.getPlugin.mockReset();
	mocks.listLabels.mockReset();
	mocks.listLabels.mockResolvedValue(new Map());
});

describe("PluginDetailPage", () => {
	it("leads with the finding and links the docs for an Onlooker plugin", async () => {
		mocks.getPlugin.mockResolvedValue(detail());
		renderAt();

		expect(await screen.findByTestId("plugin-finding")).toHaveTextContent(
			"Failed in 12 of 40 sessions over the last 4 weeks, up from 0 of 40.",
		);
		expect(screen.getByRole("link", { name: /Docs/ })).toHaveAttribute(
			"href",
			"https://onlooker.dev/plugins/librarian",
		);
		expect(mocks.getPlugin).toHaveBeenCalledWith(
			"librarian",
			Intl.DateTimeFormat().resolvedOptions().timeZone,
		);
	});

	// futureplugin emits nothing the schema knows, so onlooker.dev has no
	// page for it, and a link would 404.
	it("links no docs for a plugin the schema doesn't know", async () => {
		mocks.getPlugin.mockResolvedValue(detail({ name: "futureplugin" }));
		renderAt("/plugins/futureplugin");
		await screen.findByTestId("plugin-finding");
		expect(
			screen.queryByRole("link", { name: /Docs/ }),
		).not.toBeInTheDocument();
	});

	it("links each failed session to its own page", async () => {
		mocks.getPlugin.mockResolvedValue(detail());
		renderAt();
		const list = await screen.findByTestId("failed-sessions");
		const link = within(list).getAllByRole("link")[0];
		expect(link).toHaveAttribute("href", "/sessions/m1/s1");
		expect(list).toHaveTextContent("work laptop");
		expect(list).toHaveTextContent("Failed 2×");
	});

	it("puts the version panel right after the weekly chart", async () => {
		mocks.getPlugin.mockResolvedValue(detail());
		renderAt();
		await screen.findByTestId("version-finding");
		const titles = screen
			.getAllByRole("heading")
			.map((h) => h.textContent ?? "");
		const week = titles.findIndex((t) => t.includes("Failure rate by week"));
		expect(titles[week + 1]).toContain("Failure rate by version");
	});

	it("compares the newest version with the one before", async () => {
		mocks.getPlugin.mockResolvedValue(detail());
		renderAt();
		expect(await screen.findByTestId("version-finding")).toHaveTextContent(
			"0.7.1 failed in 60% of its sessions, up from 10% on 0.6.4.",
		);
	});

	it("lists each version's rate, and names the unknown one", async () => {
		mocks.getPlugin.mockResolvedValue(detail());
		renderAt();
		const table = await screen.findByTestId("version-table");
		const rows = within(table).getAllByRole("row").slice(1);
		expect(rows.map((r) => r.textContent)).toEqual([
			expect.stringContaining("60%"),
			expect.stringContaining("10%"),
			expect.stringContaining("too few to call"),
		]);
		expect(rows[2]).toHaveTextContent("unknown");
	});

	it.each([
		["no version entries", []],
		[
			"only unknown ones",
			[
				{
					version: null,
					sessions: 30,
					failed: 3,
					first_seen: "2026-09-15T10:00:00Z",
					last_seen: "2026-12-08T10:00:00Z",
				},
			],
		],
	])("says why there are no versions when it has %s", async (_label, versions) => {
		mocks.getPlugin.mockResolvedValue(detail({ versions }));
		renderAt();
		expect(
			await screen.findByText(
				"No versions recorded yet. Sessions record plugin versions once the plugins and the onlooker CLI are upgraded.",
			),
		).toBeInTheDocument();
		expect(screen.queryByTestId("version-table")).not.toBeInTheDocument();
	});

	it("shows each failed session's version", async () => {
		mocks.getPlugin.mockResolvedValue(detail());
		renderAt();
		const list = await screen.findByTestId("failed-sessions");
		expect(list).toHaveTextContent("0.7.1");
	});

	it("says when machines disagree about the version", async () => {
		mocks.getPlugin.mockResolvedValue(detail());
		renderAt();
		expect(
			await screen.findByText("1 machine on 0.7.1, 1 on 0.6.4."),
		).toBeInTheDocument();
	});

	it("tells unreported apart from not installed", async () => {
		mocks.getPlugin.mockResolvedValue(
			detail({ machines: [], reporting_machines: 0 }),
		);
		const { unmount } = renderAt();
		expect(
			await screen.findByText("No machine has reported its installed plugins."),
		).toBeInTheDocument();
		unmount();

		mocks.getPlugin.mockResolvedValue(
			detail({ machines: [], reporting_machines: 3 }),
		);
		renderAt();
		expect(
			await screen.findByText(
				"Not installed on any machine that reports its plugins.",
			),
		).toBeInTheDocument();
	});

	it("says no session failed rather than showing an empty list", async () => {
		mocks.getPlugin.mockResolvedValue(detail({ failed_sessions: [] }));
		renderAt();
		expect(
			await screen.findByText("No session failed in the last 12 weeks."),
		).toBeInTheDocument();
	});

	it("renders not-found for an unknown plugin", async () => {
		mocks.getPlugin.mockRejectedValue(
			new AuthApiError(404, "not_found", "No such plugin"),
		);
		renderAt("/plugins/nobody");
		expect(
			await screen.findByText("No plugin by that name has reported anything."),
		).toBeInTheDocument();
	});

	it("shows the error when the read fails", async () => {
		mocks.getPlugin.mockRejectedValue(new Error("boom"));
		renderAt();
		expect(await screen.findByRole("alert")).toBeInTheDocument();
	});
});

/** One week of `runs` runs at `ms` each, or none. */
function timedWeek(i: number, ms: number | null, runs = 12) {
	const buckets = Array.from({ length: BUCKETS }, () => 0);
	if (ms !== null) buckets[bucketOf(ms)] = runs;
	return {
		week_start: `2026-09-${String(14 + i).padStart(2, "0")}`,
		runs: ms === null ? 0 : runs,
		sum_ms: ms === null ? 0 : ms * runs,
		min_ms: ms ?? 0,
		max_ms: ms ?? 0,
		buckets,
	};
}

function timing(before: number, now: number, runs = 12) {
	return {
		weeks: Array.from({ length: 12 }, (_, i) =>
			timedWeek(i, i < 4 ? null : i < 8 ? before : now, runs),
		),
		machines: [
			{
				...timedWeek(0, now, 30),
				machine_id: "m1",
				machine_name: "work laptop",
				versions: ["0.7.1"],
			},
			{
				...timedWeek(0, 11_800, 18),
				machine_id: "m2",
				machine_name: "desk",
				versions: ["0.6.4"],
			},
		],
		slowest: [
			{
				machine_id: "m1",
				session_id: "s9",
				started_at: "2026-12-08T15:00:00Z",
				machine_name: "work laptop",
				projects: [],
				max_ms: 84_000,
			},
		],
	};
}

/** No failures at all, so only speed can move the lead. */
const steady = Array.from({ length: 12 }, (_, i) => ({
	week_start: `2026-09-${14 + i}`,
	sessions: i < 4 ? 0 : 10,
	failed_sessions: 0,
}));

describe("PluginDetailPage run times", () => {
	it("leads with slower, not failing, and shows the numbers behind it", async () => {
		mocks.getPlugin.mockResolvedValue(
			detail({ name: "historian", weeks: steady, timing: timing(3100, 6400) }),
		);
		renderAt("/plugins/historian");

		expect(await screen.findByTestId("plugin-finding")).toHaveTextContent(
			"historian is getting slower, not failing. Its typical run went from 3.1s to 6.4s over the last 4 weeks, and it failed in none of 40 sessions.",
		);
		const band = screen.getByTestId("stat-band");
		expect(band).toHaveTextContent("6.4s");
		expect(band).toHaveTextContent("typical run");
		expect(band).toHaveTextContent("slowest typical");
		expect(band).toHaveTextContent("48runs");
		expect(band).toHaveTextContent("0%of sessions failed");
		expect(
			screen.getByText(/A run is one time historian did its work/),
		).toBeInTheDocument();
	});

	it("gives the chart a text alternative that names every week", async () => {
		mocks.getPlugin.mockResolvedValue(
			detail({ name: "historian", weeks: steady, timing: timing(3100, 6400) }),
		);
		renderAt("/plugins/historian");

		const chart = await screen.findByRole("img", {
			name: /Typical run by week/,
		});
		const alt = chart.getAttribute("aria-label") ?? "";
		expect(alt.split(";")).toHaveLength(12);
		expect(alt).toContain("no runs");
		expect(alt).toContain("6.4s, slowest typical 6.4s");
		expect(within(chart).queryAllByTestId("run-bar")).toHaveLength(8);
	});

	it("shows the bands, the machines and the slowest sessions", async () => {
		mocks.getPlugin.mockResolvedValue(
			detail({ name: "historian", weeks: steady, timing: timing(3100, 6400) }),
		);
		renderAt("/plugins/historian");

		const bands = await screen.findByTestId("run-bands");
		const rows = within(bands).getAllByRole("row");
		expect(rows[2]).toHaveTextContent("1 to 5 seconds480");
		expect(rows[3]).toHaveTextContent("5 to 15 seconds048");
		expect(
			screen.getByText(/Runs over 15 seconds: 0 of 48/),
		).toBeInTheDocument();

		const machines = screen.getByTestId("run-machines");
		expect(within(machines).getAllByRole("row")[2]).toHaveTextContent(
			"desk0.6.41812s",
		);
		expect(
			screen.getByText(/so version and machine can't be told apart/),
		).toBeInTheDocument();

		const slowest = screen.getByTestId("slowest-runs");
		expect(slowest).toHaveTextContent("1m 24s");
		expect(within(slowest).getByRole("link")).toHaveAttribute(
			"href",
			expect.stringContaining("s9"),
		);
	});

	it("keeps the failure sections as they were", async () => {
		mocks.getPlugin.mockResolvedValue(
			detail({ name: "historian", timing: timing(3100, 6400) }),
		);
		renderAt("/plugins/historian");

		expect(await screen.findByTestId("plugin-finding")).toHaveTextContent(
			"historian is getting slower and failing more.",
		);
		expect(
			screen.getByRole("heading", { name: "Failure rate by week" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("heading", { name: "Sessions that failed" }),
		).toBeInTheDocument();
	});

	it("says timing needs turning on, and hides the run-time sections, with no data", async () => {
		mocks.getPlugin.mockResolvedValue(detail({ timing: null }));
		renderAt();

		expect(await screen.findByTestId("timing-off")).toHaveTextContent(
			"Run times need timing turned on. Use onlooker plugin-timing on.",
		);
		expect(screen.queryByTestId("stat-band")).not.toBeInTheDocument();
		expect(screen.queryByText("Twelve weeks")).not.toBeInTheDocument();
		expect(screen.queryByTestId("run-bands")).not.toBeInTheDocument();
	});

	it("says a plugin that reports no durations has none, without asking to turn timing on", async () => {
		mocks.getPlugin.mockResolvedValue(detail({ name: "scribe", timing: null }));
		renderAt("/plugins/scribe");

		expect(await screen.findByTestId("timing-off")).toHaveTextContent(
			"scribe doesn't report how long its runs take, so there are no run times to show.",
		);
	});

	it("says too few runs, and shows dashes, never 0s", async () => {
		mocks.getPlugin.mockResolvedValue(
			detail({
				name: "historian",
				weeks: steady,
				timing: timing(3100, 6400, 2),
			}),
		);
		renderAt("/plugins/historian");

		expect(await screen.findByTestId("plugin-finding")).toHaveTextContent(
			"Too few runs to say whether it got slower.",
		);
		const band = screen.getByTestId("stat-band");
		expect(band).toHaveTextContent("—typical run");
		expect(band).not.toHaveTextContent("0s");
	});
});

/** Twelve weeks of quality counts, oldest first, with these in the given weeks. */
function quality(byWeek: Record<number, Record<string, number>>) {
	return {
		weeks: Array.from({ length: 12 }, (_, i) => ({
			week_start: `2026-09-${String(14 + i).padStart(2, "0")}`,
			sessions: byWeek[i] ? 1 : 0,
			counts: byWeek[i] ?? {},
		})),
	};
}

const TRIBUNAL_QUALITY = quality({
	10: {
		"tribunal.run.accepted": 9,
		"tribunal.run.rejected": 2,
		"tribunal.run.exhausted_iterations": 1,
		"tribunal.score.b6": 3,
		"tribunal.score.b8": 9,
		"tribunal.threshold.min": 750,
		"tribunal.threshold.max": 750,
		"tribunal.blocked.low_score": 2,
	},
});

const ASSAYER_QUALITY = quality({
	11: {
		"assayer.audit.clean": 4,
		"assayer.audit.contradictions_found": 1,
		"assayer.claims.total": 14,
		"assayer.claims.corroborated": 9,
		"assayer.claims.contradicted": 1,
		"assayer.claims.unverified": 3,
	},
});

const headings = () =>
	screen.getAllByRole("heading").map((h) => h.textContent ?? "");

describe("PluginDetailPage how it judged (ONL-374)", () => {
	it("shows nothing about judging for a plugin outside the category", async () => {
		mocks.getPlugin.mockResolvedValue(detail());
		renderAt();
		await screen.findByTestId("plugin-finding");
		expect(
			screen.queryByRole("heading", { name: "How it judged" }),
		).not.toBeInTheDocument();
		expect(screen.queryByTestId("quality-off")).not.toBeInTheDocument();
	});

	// null is both "switch off" and "on, nothing judged"; the copy says both.
	it("says quality needs turning on, or that nothing was judged, when it's null", async () => {
		mocks.getPlugin.mockResolvedValue(
			detail({ name: "tribunal", quality: null }),
		);
		renderAt("/plugins/tribunal");

		expect(
			await screen.findByRole("heading", { name: "How it judged" }),
		).toBeInTheDocument();
		expect(screen.getByTestId("quality-off")).toHaveTextContent(
			"How it judged needs quality turned on. Use onlooker quality on. If it's on, tribunal hasn't judged a run in the last 12 weeks.",
		);
		expect(
			screen.queryByRole("table", { name: "tribunal's runs by week" }),
		).not.toBeInTheDocument();
	});

	// An API older than ONL-374 sends no field, which reads as null.
	it("treats an absent field on a quality plugin as null", async () => {
		mocks.getPlugin.mockResolvedValue(detail({ name: "assayer" }));
		renderAt("/plugins/assayer");
		expect(await screen.findByTestId("quality-off")).toHaveTextContent(
			"If it's on, assayer hasn't finished an audit in the last 12 weeks.",
		);
	});

	it("charts tribunal's outcomes and scores, with its lead and counts", async () => {
		mocks.getPlugin.mockResolvedValue(
			detail({ name: "tribunal", quality: TRIBUNAL_QUALITY }),
		);
		renderAt("/plugins/tribunal");

		expect(await screen.findByTestId("quality-lead")).toHaveTextContent(
			"tribunal accepted 9 of 12 runs in the last 4 weeks. Their median final score was about 0.85, against a threshold of 0.75.",
		);
		expect(screen.getByTestId("quality-counts")).toHaveTextContent(
			"Accepted 9 of 12 runs · 2 rejected · 1 ran out of iterations",
		);
		expect(
			screen.getByText(
				/in the last 4 weeks\. Sent back 2 stops: 2 for a low score\.$/,
			),
		).toBeInTheDocument();
		expect(
			screen.getByRole("table", { name: "tribunal's runs by week" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("table", { name: /tribunal's final score by week/ }),
		).toBeInTheDocument();
		expect(screen.queryByTestId("quality-off")).not.toBeInTheDocument();
		expect(
			screen.queryByRole("table", { name: "assayer's claims by week" }),
		).not.toBeInTheDocument();
	});

	it("charts assayer's claims, and not tribunal's charts", async () => {
		mocks.getPlugin.mockResolvedValue(
			detail({ name: "assayer", quality: ASSAYER_QUALITY }),
		);
		renderAt("/plugins/assayer");

		expect(await screen.findByTestId("quality-lead")).toHaveTextContent(
			"assayer corroborated 9 of 14 claims in the last 4 weeks. 1 was contradicted, 3 stayed unverified and 1 wasn't checked.",
		);
		expect(screen.getByTestId("quality-counts")).toHaveTextContent(
			"9 of 14 claims corroborated · 1 contradicted · 3 unverified · 1 not checked",
		);
		expect(
			screen.getByRole("table", { name: "assayer's claims by week" }),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("table", { name: /tribunal's/ }),
		).not.toBeInTheDocument();
	});

	it("sits after the run times and before the failure sections", async () => {
		mocks.getPlugin.mockResolvedValue(
			detail({
				name: "assayer",
				weeks: steady,
				timing: timing(3100, 6400),
				quality: ASSAYER_QUALITY,
			}),
		);
		renderAt("/plugins/assayer");
		await screen.findByTestId("quality-lead");

		const titles = headings();
		const judged = titles.indexOf("How it judged");
		expect(judged).toBeGreaterThan(titles.indexOf("Slowest runs"));
		expect(judged).toBeLessThan(titles.indexOf("Failure rate by week"));
	});

	it("sits before the failure sections when quality is off too", async () => {
		mocks.getPlugin.mockResolvedValue(
			detail({ name: "tribunal", quality: null }),
		);
		renderAt("/plugins/tribunal");
		await screen.findByTestId("quality-off");

		const titles = headings();
		expect(titles.indexOf("How it judged")).toBeGreaterThan(-1);
		expect(titles.indexOf("How it judged")).toBeLessThan(
			titles.indexOf("Failure rate by week"),
		);
	});

	it("says what the CLI dropped, only when it dropped something", async () => {
		mocks.getPlugin.mockResolvedValue(
			detail({
				name: "tribunal",
				quality: quality({
					11: { "tribunal.run.accepted": 1, "tribunal.dropped": 2 },
				}),
			}),
		);
		renderAt("/plugins/tribunal");
		expect(
			await screen.findByText(
				"2 values from tribunal failed a check on the machine and weren't counted.",
			),
		).toBeInTheDocument();
	});
});
