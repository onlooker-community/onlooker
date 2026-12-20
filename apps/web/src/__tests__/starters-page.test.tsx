// Pinned as the By time page tests are: weeks start at local midnight on a
// Monday, so which week a timestamp lands in depends on the runner's zone.
// starter-rollup.test.ts covers a zone off UTC.
process.env.TZ = "UTC";

import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { labelIdentity } from "../api/labelsApi";
import type { SessionSummary } from "../api/sessionsApi";
import { SessionViewTabs } from "../components/ViewTabs";
import SessionsStartersPage from "../pages/SessionsStartersPage";

vi.mock("../auth", () => ({
	auth: {
		useAuth: () => ({
			user: { id: "u1", email: "someone@example.com", name: "Someone" },
			loading: false,
			logout: vi.fn(),
			refresh: vi.fn(),
			sessionExpiresAt: null,
			sessionExpiringSoon: false,
		}),
		RequireAuth: ({ children }: { children: React.ReactNode }) => children,
	},
}));

const mocks = vi.hoisted(() => ({
	listSessions: vi.fn(),
	listMachines: vi.fn(),
	listLabels: vi.fn(),
}));

vi.mock("../api/sessionsApi", () => ({
	SESSION_ENDPOINTS: { sessions: "/api/sessions" },
	listSessions: mocks.listSessions,
}));

vi.mock("../api/machinesApi", async (importOriginal) => ({
	...(await importOriginal<typeof import("../api/machinesApi")>()),
	listMachines: mocks.listMachines,
}));

vi.mock("../api/labelsApi", async (importOriginal) => ({
	...(await importOriginal<typeof import("../api/labelsApi")>()),
	listLabels: mocks.listLabels,
}));

function machine(id: string, name: string) {
	return {
		id,
		name,
		created_at: "2026-08-01T00:00:00Z",
		last_used_at: "2026-12-09T00:00:00Z",
		revoked_at: null,
		inventory_at: null,
	};
}

let next = 0;
function session(overrides: Partial<SessionSummary>): SessionSummary {
	next += 1;
	return {
		session_id: `s${next}`,
		machine_id: "m1",
		started_at: "2026-12-09T09:00:00Z",
		ended_at: "2026-12-09T10:00:00Z",
		event_count: 10,
		counts_by_prefix: {},
		counts_by_type: {},
		counts_by_project: {},
		plugins: [],
		prompts: 1,
		compactions: 0,
		subordinate: false,
		title: null,
		usage: null,
		cost: null,
		...overrides,
	};
}

/** `hours` long, from `start` on `day` (both UTC). */
function at(day: string, start: number, hours: number) {
	const from = new Date(`${day}T00:00:00Z`).getTime() + start * 3_600_000;
	return {
		started_at: new Date(from).toISOString(),
		ended_at: new Date(from + hours * 3_600_000).toISOString(),
	};
}

const API = { aaaaaaaaaaaa: { basis: "remote" as const, event_count: 4 } };
const OTHER = { bbbbbbbbbbbb: { basis: "remote" as const, event_count: 4 } };

function page(sessions: SessionSummary[], cursor: string | null = null) {
	return { sessions, cursor, has_more: cursor !== null };
}

// You: 7 hours over 2 sessions. An agent or script: 3 hours over 3. One
// session's starter is unknown. All in the week of 7 December.
function month() {
	return [
		session({ ...at("2026-12-09", 9, 4), counts_by_project: API }),
		session({ ...at("2026-12-08", 10, 3) }),
		session({
			...at("2026-12-09", 14, 1),
			subordinate: true,
			counts_by_project: API,
		}),
		session({
			...at("2026-12-08", 14, 1),
			subordinate: true,
			machine_id: "m2",
			counts_by_project: API,
		}),
		session({
			...at("2026-12-07", 14, 1),
			subordinate: true,
			machine_id: "m2",
		}),
		session({ ...at("2026-12-09", 16, 1), subordinate: null }),
	];
}

function renderPage(path = "/sessions/starters") {
	return render(
		<MemoryRouter initialEntries={[path]}>
			<SessionViewTabs />
			<SessionsStartersPage />
		</MemoryRouter>,
	);
}

beforeEach(() => {
	// Only Date: promises and waitFor keep running on real timers.
	vi.useFakeTimers({ toFake: ["Date"] });
	// Wednesday 9 December, 8 pm UTC. Thirty days back is Tuesday 10 November.
	vi.setSystemTime(new Date("2026-12-09T20:00:00Z"));
	mocks.listSessions.mockReset();
	mocks.listMachines.mockReset();
	mocks.listLabels.mockReset();
	mocks.listMachines.mockResolvedValue({
		machines: [machine("m1", "work laptop"), machine("m2", "studio")],
	});
	mocks.listLabels.mockResolvedValue(
		new Map([[labelIdentity("aaaaaaaaaaaa", null), "api-server"]]),
	);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("SessionsStartersPage: the lead", () => {
	it("says the agent share of time, with counts and durations for both", async () => {
		mocks.listSessions.mockResolvedValue(page(month()));
		renderPage();

		const lead = await screen.findByTestId("starters-headline");
		expect(lead.textContent).toBe(
			"In the last 30 days, 30% of your session time was agents starting " +
				"agents: 3 sessions and 3h 0m. You started 2 sessions yourself, 7h 0m.",
		);
		expect(screen.getByTestId("starters-caveat").textContent).toBe(
			"Started by an agent means another session or a script started it. " +
				"Onlooker records that it happened, not which session or script. " +
				"Sessions can run at the same time, so these times can add up to " +
				"more than the hours on the clock.",
		);
	});

	it("says less than 1% rather than rounding a small share to nothing", async () => {
		mocks.listSessions.mockResolvedValue(
			page([
				session({ ...at("2026-12-09", 0, 10) }),
				session({ ...at("2026-12-09", 11, 0.05), subordinate: true }),
			]),
		);
		renderPage();

		const lead = await screen.findByTestId("starters-headline");
		expect(lead.textContent).toContain(
			"less than 1% of your session time was agents starting agents",
		);
	});

	it("says so when no session was started by an agent or script", async () => {
		mocks.listSessions.mockResolvedValue(
			page([session({ ...at("2026-12-09", 9, 1.5) })]),
		);
		renderPage();

		const lead = await screen.findByTestId("starters-headline");
		expect(lead.textContent).toBe(
			"No sessions were started by an agent or script in the last 30 days. " +
				"You started 1 session yourself, 1h 30m.",
		);
		expect(lead.textContent).not.toContain("0%");
	});

	it("says the CLIs were too old to tell when no starter is known", async () => {
		mocks.listSessions.mockResolvedValue(
			page([
				session({ subordinate: null }),
				session({ ...at("2026-12-08", 9, 1), subordinate: null }),
			]),
		);
		renderPage();

		const lead = await screen.findByTestId("starters-headline");
		expect(lead.textContent).toBe(
			"None of the 2 sessions in the last 30 days says who started it. " +
				"The CLIs that synced them are too old to tell.",
		);
		expect(within(lead).queryByRole("link")).toBeNull();
		// No share to draw, so no bar, and no percentage anywhere.
		expect(screen.queryByTestId("starters-split")).toBeNull();
		expect(document.body.textContent).not.toMatch(/\d+%/);
	});

	it("says it of one session in the singular", async () => {
		mocks.listSessions.mockResolvedValue(
			page([session({ subordinate: null })]),
		);
		renderPage();

		const lead = await screen.findByTestId("starters-headline");
		expect(lead.textContent).toBe(
			"The 1 session in the last 30 days doesn't say who started it. " +
				"The CLI that synced it is too old to tell.",
		);
	});

	it("says there's nothing when the period is empty", async () => {
		mocks.listSessions.mockResolvedValue(page([]));
		renderPage();

		expect(
			await screen.findByText("No sessions in the last 30 days"),
		).toBeTruthy();
	});
});

describe("SessionsStartersPage: the numbers", () => {
	it("keeps a session with no known starter out of every number but its own", async () => {
		mocks.listSessions.mockResolvedValue(page(month()));
		renderPage();

		const stats = within(await screen.findByTestId("stat-band"));
		expect(stats.getByText("7h 0m")).toBeTruthy();
		expect(stats.getByText("started by you")).toBeTruthy();
		expect(stats.getByText("3h 0m")).toBeTruthy();
		expect(stats.getByText("started by an agent or script")).toBeTruthy();
		expect(stats.getByText("30%")).toBeTruthy();
		expect(stats.getByText("1")).toBeTruthy();
		expect(stats.getByText("session not counted")).toBeTruthy();

		const split = screen.getByTestId("starters-split");
		expect(within(split).getByRole("img").getAttribute("aria-label")).toBe(
			"Started by you: 2 sessions, 7 hours. " +
				"Started by an agent or script: 3 sessions, 3 hours.",
		);
		expect(split.textContent).toContain(
			"1 session came from a CLI too old to say who started it. It is not in this bar.",
		);
	});

	it("lists every week in the text alternative, and states no trend with one week of data", async () => {
		mocks.listSessions.mockResolvedValue(page(month()));
		renderPage();

		const weeks = await screen.findByTestId("starters-weeks");
		const label = within(weeks).getByRole("img").getAttribute("aria-label");
		expect(label).toBe(
			"Agent share of session time by week: " +
				"week of November 10, no sessions with a known starter; " +
				"week of November 16, no sessions with a known starter; " +
				"week of November 23, no sessions with a known starter; " +
				"week of November 30, no sessions with a known starter; " +
				"week of December 7, 30 percent.",
		);
		expect(weeks.textContent).not.toContain("has grown");
		expect(weeks.textContent).not.toContain(" over ");
	});

	it.each([
		// 20%, 25% and 40% a week: up 20 points.
		[
			[4, 3, 3],
			[1, 1, 2],
			"The agent share has grown, from 20% to 40% of session time over 3 weeks.",
		],
		// 20%, 22% and 24%: four points is no growth.
		[
			[4, 3.9, 3.8],
			[1, 1.1, 1.2],
			"The agent share held about level, from 20% to 24% of session time over 3 weeks.",
		],
	])("states the first and last share across three weeks (you %j, agent %j)", async (you, agent, sentence) => {
		const days = ["2026-11-17", "2026-11-24", "2026-12-01"];
		mocks.listSessions.mockResolvedValue(
			page(
				days.flatMap((day, i) => [
					session({ ...at(day, 0, you[i]) }),
					session({ ...at(day, 12, agent[i]), subordinate: true }),
				]),
			),
		);
		renderPage();

		const weeks = await screen.findByTestId("starters-weeks");
		expect(weeks.textContent).toContain(sentence);
	});

	it("draws repositories as a table, linked by name, with no repository unlinked", async () => {
		mocks.listSessions.mockResolvedValue(page(month()));
		renderPage();

		const section = await screen.findByTestId("starters-repositories");
		const table = within(section).getByRole("table", {
			name: "Who started sessions, by repository",
		});
		expect(
			within(table)
				.getAllByRole("columnheader")
				.map((th) => th.textContent),
		).toEqual([
			"Repository",
			"Started by you",
			"Started by an agent",
			"Agent share of time",
		]);
		const rows = within(table).getAllByRole("row").slice(1);
		expect(rows.map((row) => row.textContent)).toEqual([
			"api-server4h 0m2h 0m33%",
			"No repository3h 0m1h 0m25%",
		]);
		expect(
			within(rows[0])
				.getByRole("link", { name: "api-server" })
				.getAttribute("href"),
		).toBe("/projects/aaaaaaaaaaaa");
		expect(within(rows[1]).queryByRole("link")).toBeNull();
		// Three sessions: too few to name.
		expect(section.textContent).not.toContain("has the highest share");
	});

	it("names a repository in the caption only with five sessions or more", async () => {
		mocks.listSessions.mockResolvedValue(
			page([
				...[0, 2, 4].map((h) =>
					session({ ...at("2026-12-08", h, 1), counts_by_project: API }),
				),
				...[6, 8].map((h) =>
					session({
						...at("2026-12-08", h, 1),
						counts_by_project: API,
						subordinate: true,
					}),
				),
				// A higher share, but four sessions.
				session({ ...at("2026-12-09", 0, 1), counts_by_project: OTHER }),
				...[2, 4, 6].map((h) =>
					session({
						...at("2026-12-09", h, 1),
						counts_by_project: OTHER,
						subordinate: true,
					}),
				),
			]),
		);
		renderPage();

		const section = await screen.findByTestId("starters-repositories");
		// The highest share, and said as a share: the row named is not the one
		// with the most agent time.
		expect(section.textContent).toContain(
			"api-server has the highest share, at 40% of its session time.",
		);
		expect(section.textContent).not.toContain("bbbbbbbbbbbb has the highest");
		expect(section.textContent).not.toContain("most work");

		// All nine sessions ran on one machine: 5 of 9 hours agent-started.
		const machines = screen.getByTestId("starters-machines");
		expect(machines.textContent).toContain(
			"work laptop has the highest share, at 56% of its session time.",
		);
		expect(machines.textContent).not.toContain("most agent-started work");
	});

	it("draws machines as a table by name", async () => {
		mocks.listSessions.mockResolvedValue(page(month()));
		renderPage();

		const section = await screen.findByTestId("starters-machines");
		const table = within(section).getByRole("table", {
			name: "Who started sessions, by machine",
		});
		const rows = within(table).getAllByRole("row").slice(1);
		expect(rows.map((row) => row.textContent)).toEqual([
			"work laptop7h 0m1h 0m13%",
			"studio0m2h 0m100%",
		]);
		expect(
			within(rows[0])
				.getByRole("link", { name: "work laptop" })
				.getAttribute("href"),
		).toBe("/machines/m1");
	});
});

describe("SessionsStartersPage: loading", () => {
	it("says it is loading, then what it found", async () => {
		mocks.listSessions.mockResolvedValue(page(month()));
		renderPage();

		expect(screen.getByRole("status").textContent).toBe(
			"Loading your sessions…",
		);
		expect(await screen.findByTestId("starters-headline")).toBeTruthy();
	});

	it("says so when the first page fails", async () => {
		mocks.listSessions.mockRejectedValue(new Error("boom"));
		renderPage();

		expect(
			await screen.findByText("Could not load your sessions"),
		).toBeTruthy();
	});

	it("says the figures are from the sessions loaded so far when older ones fail", async () => {
		mocks.listSessions
			.mockResolvedValueOnce(page(month(), "c1"))
			.mockRejectedValueOnce(new Error("boom"));
		renderPage();

		const lead = await screen.findByTestId("starters-headline");
		expect(lead.textContent).toMatch(
			/^From the sessions loaded so far, in the last 30 days, 30% of your session time/,
		);
		expect(screen.getByTestId("starters-partial").textContent).toContain(
			"These figures are from the sessions loaded so far.",
		);
	});

	it("narrows to one machine without loading again", async () => {
		mocks.listSessions.mockResolvedValue(page(month()));
		renderPage();

		await screen.findByTestId("starters-headline");
		fireEvent.change(screen.getByLabelText("Machine"), {
			target: { value: "m2" },
		});
		expect(screen.getByTestId("starters-headline").textContent).toBe(
			"In the last 30 days on studio, 100% of your session time was agents " +
				"starting agents: 2 sessions and 2h 0m. You started no sessions yourself.",
		);
		expect(mocks.listSessions).toHaveBeenCalledTimes(1);
	});

	it("narrows to one repository", async () => {
		mocks.listSessions.mockResolvedValue(page(month()));
		renderPage();

		await screen.findByTestId("starters-headline");
		fireEvent.change(screen.getByLabelText("Repository"), {
			target: { value: "api-server" },
		});
		expect(screen.getByTestId("starters-headline").textContent).toBe(
			"In the last 30 days in api-server, 33% of your session time was " +
				"agents starting agents: 2 sessions and 2h 0m. You started 1 session " +
				"yourself, 4h 0m.",
		);
	});

	it("loads again for a longer period", async () => {
		mocks.listSessions.mockResolvedValue(page(month()));
		renderPage();

		await screen.findByTestId("starters-headline");
		fireEvent.change(screen.getByLabelText("Period"), {
			target: { value: "180" },
		});
		await waitFor(() => expect(mocks.listSessions).toHaveBeenCalledTimes(2));
		expect(
			(await screen.findByTestId("starters-headline")).textContent,
		).toMatch(/^In the last 180 days/);
	});
});

describe("SessionViewTabs, with By starter, By tool and By context", () => {
	it.each([
		["/sessions", "List"],
		["/sessions/time", "By time"],
		["/sessions/starters", "By starter"],
		["/sessions/tools", "By tool"],
		["/sessions/context", "By context"],
	])("at %s marks only %s as the current view", (path, current) => {
		render(
			<MemoryRouter initialEntries={[path]}>
				<SessionViewTabs />
			</MemoryRouter>,
		);
		const nav = screen.getByRole("navigation", { name: "Session views" });
		const links = within(nav).getAllByRole("link");
		expect(links.map((link) => link.textContent)).toEqual([
			"List",
			"By time",
			"By starter",
			"By tool",
			"By context",
		]);
		expect(
			links
				.filter((link) => link.getAttribute("aria-current") === "page")
				.map((link) => link.textContent),
		).toEqual([current]);
	});
});
