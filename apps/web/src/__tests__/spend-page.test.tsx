import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Spend } from "../api/spendApi";

// ONL-343. The four reads are the seams; labelIdentity stays real, as on the
// Projects page's test, so the page and this file agree on a name's key.
const mocks = vi.hoisted(() => ({
	getSpend: vi.fn(),
	listProjects: vi.fn(),
	listLabels: vi.fn(),
	listMachines: vi.fn(),
}));

vi.mock("../api/spendApi", async () => {
	const actual =
		await vi.importActual<typeof import("../api/spendApi")>("../api/spendApi");
	return { ...actual, getSpend: mocks.getSpend };
});

vi.mock("../api/projectsApi", () => ({
	PROJECT_ENDPOINTS: { projects: "/api/projects" },
	listProjects: mocks.listProjects,
}));

vi.mock("../api/labelsApi", async () => {
	const actual =
		await vi.importActual<typeof import("../api/labelsApi")>(
			"../api/labelsApi",
		);
	return { ...actual, listLabels: mocks.listLabels };
});

vi.mock("../api/machinesApi", () => ({
	MACHINE_ENDPOINTS: { machines: "/api/machines" },
	listMachines: mocks.listMachines,
}));

const { default: SpendPage } = await import("../pages/SpendPage");
const { labelIdentity } = await import("../api/labelsApi");

const KEY_A = "a1b2c3d4e5f6";

const counts = (partial = {}) => ({
	input: 0,
	cache_write_5m: 0,
	cache_write_1h: 0,
	cache_read: 0,
	output: 0,
	...partial,
});

/** 30 dates ending 2026-12-11, $0 each unless set. */
function days(usd: Record<string, number> = {}) {
	return Array.from({ length: 30 }, (_, i) => {
		const date = new Date(Date.UTC(2026, 10, 12 + i))
			.toISOString()
			.slice(0, 10);
		return { date, usd: usd[date] ?? 0, sessions: usd[date] ? 1 : 0 };
	});
}

function spend(over: Partial<Spend> = {}): Spend {
	return {
		days: 30,
		from: "2026-11-12",
		to: "2026-12-11",
		prices_as_of: "2026-12-12",
		sessions_in_period: 4,
		sessions_with_usage: 4,
		sessions_with_unpriced: 0,
		usd: 48.2,
		tokens: counts({
			input: 1_000_000,
			cache_write_5m: 500_000,
			cache_write_1h: 500_000,
			cache_read: 6_000_000,
			output: 2_000_000,
		}),
		by_day: days({ "2026-12-07": 5.1, "2026-12-10": 2.3 }),
		by_repository: [
			{
				project_key: KEY_A,
				basis: "remote",
				machine_id: null,
				sessions: 3,
				tokens: 6_000_000,
				usd: 29.4,
			},
			{
				project_key: null,
				basis: null,
				machine_id: null,
				sessions: 1,
				tokens: 4_000_000,
				usd: 18.8,
			},
		],
		by_model: [
			{
				model: "claude-opus-5-5",
				tokens: 9_000_000,
				usd: 48.2,
				unpriced_tokens: 0,
			},
		],
		top_sessions: [
			{
				machine_id: "m1",
				session_id: "s1",
				started_at: "2026-12-07T15:00:00.000Z",
				title: "Rework the plugin loader",
				tokens: 3_000_000,
				usd: 4.62,
			},
		],
		unpriced_models: [],
		...over,
	};
}

function renderPage() {
	return render(
		<MemoryRouter>
			<SpendPage />
		</MemoryRouter>,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.getSpend.mockResolvedValue(spend());
	mocks.listProjects.mockResolvedValue({
		projects: [
			{
				project_key: KEY_A,
				basis: "remote",
				machine_id: null,
				sessions: 3,
				events: 30,
				last_seen_at: null,
				sessions_with_usage: 3,
				cost: 29.4,
				cost_has_unpriced: false,
			},
		],
	});
	mocks.listLabels.mockResolvedValue(
		new Map([[labelIdentity(KEY_A, null), "api-server"]]),
	);
	mocks.listMachines.mockResolvedValue({
		machines: [
			{
				id: "m1",
				name: "work laptop",
				created_at: "2026-08-01T10:00:00.000Z",
				last_used_at: null,
				revoked_at: null,
				removed_at: null,
			},
		],
	});
});

describe("SpendPage", () => {
	it("leads with the estimate, the sessions and the repository that took most", async () => {
		renderPage();
		const lead = await screen.findByTestId("spend-headline");
		await waitFor(() => expect(lead.textContent).toContain("api-server"));
		expect(lead.textContent).toBe(
			"You spent about $48.20 in the last 30 days across 4 sessions. api-server took 61% of it.",
		);
	});

	// Never "charged" or "billed" as a claim: an estimate at list prices.
	it("says it is an estimate, at prices of a given date", async () => {
		renderPage();
		const caveat = await screen.findByTestId("spend-caveat");
		expect(caveat.textContent).toContain(
			"An estimate at Anthropic’s API list prices as of 12 December 2026.",
		);
		expect(caveat.textContent).toContain("not what you were charged");
		expect(document.body.textContent).not.toMatch(/billed|you were charged \$/);
	});

	it("asks for token counts, and shows no dollars, with none on record", async () => {
		mocks.getSpend.mockResolvedValue(
			spend({
				sessions_with_usage: 0,
				usd: 0,
				by_repository: [],
				by_model: [],
			}),
		);
		renderPage();
		expect((await screen.findByTestId("spend-off")).textContent).toBe(
			"Spend needs token counts. Turn them on with onlooker usage on.",
		);
		expect(document.body.textContent).not.toContain("$");
		// The period can still be changed from here.
		expect(screen.getByLabelText("Period")).toBeTruthy();
	});

	it("says how many sessions used a model with no price", async () => {
		mocks.getSpend.mockResolvedValue(
			spend({
				sessions_with_unpriced: 2,
				unpriced_models: ["claude-mystery-1"],
			}),
		);
		renderPage();
		expect((await screen.findByTestId("spend-unpriced")).textContent).toMatch(
			/^2 sessions used a model with no list price here \(claude-mystery-1\)\. Its tokens are counted, and left out of every dollar figure\.$/,
		);
	});

	it("says when some of the period's sessions have no counts", async () => {
		mocks.getSpend.mockResolvedValue(
			spend({ sessions_in_period: 10, sessions_with_usage: 4 }),
		);
		renderPage();
		expect((await screen.findByTestId("spend-partial")).textContent).toMatch(
			/^6 sessions in this period have no token counts/,
		);
	});

	it("puts the period in numbers", async () => {
		renderPage();
		const band = await screen.findByTestId("stat-band");
		expect(band.textContent).toContain("$48.20estimated spend");
		expect(band.textContent).toContain("10Mtokens");
		expect(band.textContent).toContain("$12.05per session, on average");
		// 6M read of 8M input.
		expect(band.textContent).toContain("75%of input read from cache");
	});

	it("draws the last 14 days with the peak in gold, and says it in words", async () => {
		renderPage();
		const chart = await screen.findByRole("img", {
			name: /^Estimated spend per day/,
		});
		expect(chart.children).toHaveLength(14);
		expect(chart.getAttribute("aria-label")).toContain(
			"Saturday 28 November to Friday 11 December",
		);
		expect(chart.getAttribute("aria-label")).toContain("$5.10");
		const peak = chart.querySelectorAll("[data-peak]");
		expect(peak).toHaveLength(1);
		expect((peak[0] as HTMLElement).style.background).toBe("var(--gold)");
		expect(document.body.textContent).toContain(
			"The last 14 days came to $7.40. Your most expensive day was Monday 7 December, at $5.10.",
		);
	});

	it("lists repositories in a table, linked, with the rest together", async () => {
		renderPage();
		const table = await screen.findByRole("table", {
			name: "Spend by repository",
		});
		await waitFor(() =>
			expect(
				within(table).getByRole("link", { name: "api-server" }),
			).toBeTruthy(),
		);
		expect(
			within(table)
				.getByRole("link", { name: "api-server" })
				.getAttribute("href"),
		).toBe(`/projects/${KEY_A}`);
		const rows = within(table).getAllByRole("row").slice(1);
		expect(rows.map((row) => row.textContent)).toEqual([
			"api-server36M$29.4061%",
			"No repository14M$18.8039%",
		]);
		expect(
			within(table).queryByRole("link", { name: "No repository" }),
		).toBeNull();
	});

	it("says which machine a root key's checkout is on", async () => {
		mocks.getSpend.mockResolvedValue(
			spend({
				by_repository: [
					{
						project_key: KEY_A,
						basis: "root",
						machine_id: "m1",
						sessions: 1,
						tokens: 10,
						usd: 48.2,
					},
				],
			}),
		);
		renderPage();
		const table = await screen.findByRole("table", {
			name: "Spend by repository",
		});
		await waitFor(() =>
			expect(within(table).getAllByRole("row")[1].textContent).toContain(
				" on work laptop",
			),
		);
	});

	it("names each model and links the costliest sessions", async () => {
		renderPage();
		expect(await screen.findByText("Opus 5.5")).toBeTruthy();
		const link = screen.getByRole("link", { name: "Rework the plugin loader" });
		expect(link.getAttribute("href")).toBe("/sessions/m1/s1");
	});

	it("says only counts leave the machine", async () => {
		renderPage();
		await screen.findByTestId("spend-headline");
		expect(document.body.textContent).toContain(
			"Only counts leave your machine, never prompts or replies.",
		);
	});

	it("asks again for the period, machine and repository chosen", async () => {
		renderPage();
		await screen.findByTestId("spend-headline");
		await waitFor(() =>
			expect(
				screen.getAllByRole("option", { name: "work laptop" }),
			).toHaveLength(1),
		);

		fireEvent.change(screen.getByLabelText("Period"), {
			target: { value: "7" },
		});
		fireEvent.change(screen.getByLabelText("Machine"), {
			target: { value: "m1" },
		});
		fireEvent.change(screen.getByLabelText("Repository"), {
			target: { value: KEY_A },
		});

		await waitFor(() =>
			expect(mocks.getSpend).toHaveBeenLastCalledWith(
				expect.objectContaining({ days: 7, machine: "m1", project: KEY_A }),
			),
		);
		expect(mocks.getSpend.mock.calls[0][0]).toMatchObject({
			days: 30,
			tz: expect.any(String),
		});
	});

	it("says so when the read fails", async () => {
		mocks.getSpend.mockRejectedValue(new Error("boom"));
		renderPage();
		expect(await screen.findByText("Could not load your spend")).toBeTruthy();
	});
});

// ONL-376. Plugins' own model calls, in their own panel and never in the
// session estimate, across the four ways the two switches can be set.
describe("SpendPage with plugin overhead", () => {
	const call = (plugin: string, purpose: string, usd: number) => ({
		plugin,
		purpose,
		calls: 10,
		tokens: 200_000,
		usd,
		unpriced_tokens: 0,
	});

	function overhead(over: Partial<NonNullable<Spend["overhead"]>> = {}) {
		return {
			sessions_with_overhead: 3,
			usd: 2.5,
			tokens: counts({ cache_read: 500_000 }),
			calls: { ok: 28, failed: 1, timed_out: 1, skipped: 0, unmeasured: 1 },
			paired: { sessions: 3, session_usd: 7.5, overhead_usd: 2.5 },
			by_plugin: [
				{ ...call("tribunal", "stop_judge", 2), purpose: undefined },
				{ ...call("compass", "intent_eval", 0.5), purpose: undefined },
			],
			by_purpose: [
				call("tribunal", "stop_judge", 2),
				call("compass", "intent_eval", 0.5),
			],
			unpriced_models: [],
			...over,
		};
	}

	it("with both on, shows overhead as a share and leaves the estimate alone", async () => {
		mocks.getSpend.mockResolvedValue(spend({ overhead: overhead() }));
		renderPage();
		const lead = await screen.findByTestId("spend-overhead-lead");
		expect(lead.textContent).toBe(
			"Plugins’ own model calls added about $2.50, or 25% of the $10.00 that the 3 sessions with both counts cost in all.",
		);
		expect(screen.getByTestId("spend-headline").textContent).toContain(
			"You spent about $48.20",
		);
		const table = screen.getByRole("table", {
			name: "Plugins’ own model calls by plugin and purpose",
		});
		const rows = within(table).getAllByRole("row");
		expect(rows.map((row) => row.textContent)).toEqual([
			expect.stringContaining("Plugin, then what for"),
			expect.stringMatching(/^tribunal10200K\$2\.0080%$/),
			expect.stringMatching(
				/^Judging work before a session stops10200K\$2\.00$/,
			),
			expect.stringMatching(/^compass10200K\$0\.5020%$/),
			expect.stringMatching(/^Checking a write against intent10200K\$0\.50$/),
		]);
		expect(screen.queryByTestId("spend-overhead-off")).toBeNull();
	});

	// Seen in the browser against the seed: librarian's jury, all `mixed`,
	// read $0.00 on its plugin row.
	it("says no list price, never $0.00, for a plugin with none priced", async () => {
		const unpriced = {
			...call("librarian", "lesson_judge", 0),
			unpriced_tokens: 200_000,
		};
		mocks.getSpend.mockResolvedValue(
			spend({
				overhead: overhead({
					by_plugin: [{ ...unpriced, purpose: undefined }],
					by_purpose: [unpriced],
				}),
			}),
		);
		renderPage();
		const table = await screen.findByRole("table", {
			name: "Plugins’ own model calls by plugin and purpose",
		});
		const rows = within(table).getAllByRole("row").slice(1);
		for (const row of rows) {
			expect(row.textContent).toContain("No list price");
			expect(row.textContent).not.toContain("$0.00");
		}
	});

	it("says failed and unmeasured calls count, and what runs low", async () => {
		mocks.getSpend.mockResolvedValue(spend({ overhead: overhead() }));
		renderPage();
		const notes = await screen.findAllByTestId("spend-overhead-note");
		expect(notes.map((n) => n.textContent)).toEqual([
			"2 calls failed or timed out. A failed call still used tokens, and they are counted.",
			"1 call reported no token counts, most of them timed out, so this total runs low.",
		]);
	});

	it("with usage on and overhead off, names the switch and draws no panel", async () => {
		renderPage();
		expect(
			(await screen.findByTestId("spend-overhead-off")).textContent,
		).toContain("onlooker overhead on");
		expect(screen.queryByTestId("spend-overhead-lead")).toBeNull();
	});

	it("with usage off and overhead on, shows the panel with no share", async () => {
		mocks.getSpend.mockResolvedValue(
			spend({
				sessions_with_usage: 0,
				usd: 0,
				by_repository: [],
				by_model: [],
				overhead: overhead({
					paired: { sessions: 0, session_usd: 0, overhead_usd: 0 },
				}),
			}),
		);
		renderPage();
		expect(await screen.findByTestId("spend-off")).toBeTruthy();
		expect((await screen.findByTestId("spend-overhead-lead")).textContent).toBe(
			"Plugins’ own model calls cost about $2.50 across 3 sessions.",
		);
		expect(screen.queryByTestId("spend-overhead-off")).toBeNull();
	});

	it("with both off, asks for both switches", async () => {
		mocks.getSpend.mockResolvedValue(
			spend({
				sessions_with_usage: 0,
				usd: 0,
				by_repository: [],
				by_model: [],
			}),
		);
		renderPage();
		expect(await screen.findByTestId("spend-off")).toBeTruthy();
		expect(screen.getByTestId("spend-overhead-off").textContent).toContain(
			"onlooker overhead on",
		);
		expect(screen.queryByTestId("spend-overhead-lead")).toBeNull();
	});
});

describe("SpendPage, what it bought (ONL-377)", () => {
	function efficiency(
		over: Partial<NonNullable<Spend["efficiency"]>> = {},
	): NonNullable<Spend["efficiency"]> {
		return {
			per_commit: {
				sessions: 6,
				usd: 30,
				count: 8,
				left_out: {
					no_usage: 0,
					partly_priced: 0,
					spawned: 2,
					no_git: 5,
					commits_unknown: 0,
					other_repository: 0,
				},
			},
			per_prompt: {
				sessions: 12,
				usd: 48,
				count: 96,
				left_out: { no_usage: 0, partly_priced: 0, spawned: 1, no_prompts: 0 },
			},
			cache: { saved_usd: 40, premium_usd: 12.5 },
			...over,
		};
	}

	const band = () =>
		screen.findByRole("region", { name: "What the spend bought" });

	it("states cost per commit and per prompt, and what each leaves out", async () => {
		mocks.getSpend.mockResolvedValue(spend({ efficiency: efficiency() }));
		renderPage();
		const stats = await band();
		expect(stats.textContent).toContain("$3.75");
		expect(stats.textContent).toContain("per commit, over 6 sessions");
		expect(stats.textContent).toContain("$0.50");
		// 6,000,000 read over 1,000,000 written.
		expect(stats.textContent).toContain("6tokens read from cache");
		const notes = screen.getByTestId("spend-efficiency-notes").textContent;
		expect(notes).toContain(
			"Per commit. Leaves out 7 sessions: 5 without git context and 2 started by another session or a script.",
		);
		expect(notes).toContain("came out $27.50 ahead");
	});

	it("says too few sessions rather than a figure, and names the git switch", async () => {
		mocks.getSpend.mockResolvedValue(
			spend({
				efficiency: efficiency({
					per_commit: {
						...efficiency().per_commit,
						sessions: 0,
						usd: 0,
						count: 0,
					},
					per_prompt: { ...efficiency().per_prompt, sessions: 3 },
				}),
			}),
		);
		renderPage();
		const stats = await band();
		expect(stats.textContent).toContain("per commit: nothing on record");
		expect(stats.textContent).toContain(
			"per prompt: 3 sessions, too few to say",
		);
		expect(screen.getByTestId("spend-git-off").textContent).toContain(
			"onlooker git-context on",
		);
	});

	it("draws nothing from an older API, or with neither ratio on record", async () => {
		renderPage();
		await screen.findByTestId("spend-overhead-off");
		expect(
			screen.queryByRole("region", { name: "What the spend bought" }),
		).toBeNull();

		const none = efficiency();
		mocks.getSpend.mockResolvedValue(
			spend({
				efficiency: {
					...none,
					per_commit: { ...none.per_commit, sessions: 0, count: 0 },
					per_prompt: { ...none.per_prompt, sessions: 0, count: 0 },
				},
			}),
		);
		renderPage();
		await screen.findAllByTestId("spend-overhead-off");
		expect(
			screen.queryByRole("region", { name: "What the spend bought" }),
		).toBeNull();
	});
});

// ONL-382. What subagents used, as part of the estimate and never added to
// it. The lead comes from lib/subagents.ts, which its own tests pin.
describe("SpendPage with subagents", () => {
	const agent = (name: string, usd: number, over = {}) => ({
		agent: name,
		runs: 4,
		finished: 4,
		unfinished: 0,
		median_ms: 50_000,
		tokens: 2_000_000,
		usd,
		unpriced_tokens: 0,
		...over,
	});

	const subagents = {
		sessions_with_subagents: 3,
		runs: 9,
		usd: 4,
		paired: { sessions: 3, session_usd: 16, subagent_usd: 4 },
		by_agent: [
			agent("general-purpose", 3, { runs: 5, unfinished: 1 }),
			agent("(other)", 1, { median_ms: null }),
		],
		unpriced_models: [],
	};

	it("shows each kind's runs, typical run and share, and leaves the estimate alone", async () => {
		mocks.getSpend.mockResolvedValue(spend({ subagents }));
		renderPage();
		expect(
			(await screen.findByTestId("spend-subagents-lead")).textContent,
		).toBe(
			"Subagents used about $4.00 of the $16.00 these 3 sessions cost, 25% of it.",
		);
		expect(screen.getByTestId("spend-headline").textContent).toContain(
			"You spent about $48.20",
		);
		const table = screen.getByRole("table", {
			name: "What subagents used, by kind",
		});
		const rows = within(table)
			.getAllByRole("row")
			.slice(1)
			.map((row) => row.textContent);
		expect(rows).toEqual([
			"general-purpose5 (1 unfinished)50s$3.0075%",
			"Other agents4—$1.0025%",
		]);
		expect(screen.queryByTestId("spend-subagents-off")).toBeNull();
	});

	it("names the switch and draws no panel when none is on record", async () => {
		renderPage();
		expect(
			(await screen.findByTestId("spend-subagents-off")).textContent,
		).toContain("onlooker subagents on");
		expect(screen.queryByTestId("spend-subagents-lead")).toBeNull();
	});
});
