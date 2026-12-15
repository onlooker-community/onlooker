// Pinned for the same reason sessions-page.test.tsx pins it: the page splits
// time at local hour boundaries, so which hour a timestamp lands in depends on
// the runner's zone. time-rollup.test.ts covers a zone with daylight saving.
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
import type { SessionSummary } from "../api/sessionsApi";
import SessionViewTabs from "../components/SessionViewTabs";
import SessionsTimePage from "../pages/SessionsTimePage";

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
}));

vi.mock("../api/sessionsApi", () => ({
	SESSION_ENDPOINTS: { sessions: "/api/sessions" },
	listSessions: mocks.listSessions,
}));

vi.mock("../api/machinesApi", async (importOriginal) => ({
	...(await importOriginal<typeof import("../api/machinesApi")>()),
	listMachines: mocks.listMachines,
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

function session(overrides: Partial<SessionSummary>): SessionSummary {
	return {
		session_id: "s1",
		machine_id: "m1",
		started_at: "2026-12-09T09:40:00Z",
		ended_at: "2026-12-09T11:10:00Z",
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

function page(sessions: SessionSummary[], cursor: string | null = null) {
	return { sessions, cursor, has_more: cursor !== null };
}

const WEEK = [
	session({ session_id: "a", compactions: 1 }),
	session({
		session_id: "b",
		subordinate: true,
		started_at: "2026-12-08T14:00:00Z",
		ended_at: "2026-12-08T14:30:00Z",
	}),
];

function renderPage() {
	return render(
		<MemoryRouter>
			<SessionsTimePage />
		</MemoryRouter>,
	);
}

beforeEach(() => {
	// Only Date: promises and waitFor keep running on real timers.
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date("2026-12-09T20:00:00Z"));
	mocks.listSessions.mockReset();
	mocks.listMachines.mockReset();
	mocks.listMachines.mockResolvedValue({
		machines: [machine("m1", "work laptop"), machine("m2", "studio")],
	});
});

afterEach(() => {
	vi.useRealTimers();
});

describe("SessionsTimePage", () => {
	it("says how much time the week held, and when", async () => {
		mocks.listSessions.mockResolvedValue(page(WEEK));
		renderPage();

		const headline = await screen.findByTestId("time-headline");
		expect(headline.textContent).toBe(
			"In the last 7 days you had 1 session, 1h 30m of session time. " +
				"Wednesday was your longest day, and your busiest three hours were " +
				"between 9 am and noon. 1 more was started by another session or a " +
				"script and isn't counted.",
		);

		const stats = within(screen.getByTestId("stat-band"));
		// The total, and the one session is also the longest.
		expect(stats.getAllByText("1h 30m")).toHaveLength(2);
		expect(stats.getByText("of session time")).toBeTruthy();
		expect(stats.getByText("longest session")).toBeTruthy();
		expect(stats.getByText("compaction")).toBeTruthy();
	});

	it("draws the week as a table of days by hours", async () => {
		mocks.listSessions.mockResolvedValue(page(WEEK));
		renderPage();

		const table = await screen.findByTestId("time-heatmap");
		const headers = within(table).getAllByRole("columnheader");
		// The day column, then 7 am to 8 pm.
		expect(headers).toHaveLength(15);
		expect(headers[1].textContent).toBe("7a");
		expect(headers[14].textContent).toBe("8p");

		const rows = within(table).getAllByRole("row").slice(1);
		expect(
			rows.map((row) => within(row).getByRole("rowheader").textContent),
		).toEqual(["Thu 3", "Fri 4", "Sat 5", "Sun 6", "Mon 7", "Tue 8", "Wed 9"]);
		const today = within(rows[6]).getAllByRole("cell");
		// 9, 10 and 11 am are the third, fourth and fifth drawn hours.
		expect(today[2].textContent).toBe("20");
		expect(today[2].getAttribute("data-level")).toBe("2");
		expect(today[3].textContent).toBe("60");
		expect(today[3].getAttribute("data-level")).toBe("4");
		expect(today[4].textContent).toBe("10");
		expect(today[4].getAttribute("data-level")).toBe("1");
		expect(today[0].textContent).toBe("");
		expect(today[0].getAttribute("data-level")).toBe("0");
	});

	it("says who started the sessions, spawned ones included", async () => {
		mocks.listSessions.mockResolvedValue(
			page([...WEEK, session({ session_id: "c", subordinate: null })]),
		);
		renderPage();

		const starters = await screen.findByTestId("time-starters");
		expect(starters.textContent).toContain("Started by you1 session · 1h 30m");
		expect(starters.textContent).toContain(
			"Started by an agent or script1 session · 30m",
		);
		expect(starters.textContent).toContain(
			"1 session synced by a CLI too old to say isn't in these numbers.",
		);
	});

	it("sends the split by week, repository and machine to the By starter view", async () => {
		mocks.listSessions.mockResolvedValue(page(WEEK));
		renderPage();

		const link = await screen.findByTestId("time-starters-link");
		expect(link.textContent).toBe(
			"See the split by week, repository and machine",
		);
		expect(link.getAttribute("href")).toBe("/sessions/starters");
		// The bar itself lives there now.
		expect(
			within(screen.getByTestId("time-starters")).queryByRole("img"),
		).toBeNull();
	});

	it("gives no duration beside a starter with no sessions", async () => {
		mocks.listSessions.mockResolvedValue(
			page([session({ session_id: "a", subordinate: true })]),
		);
		renderPage();

		const starters = await screen.findByTestId("time-starters");
		expect(starters.textContent).toContain("Started by you0 sessions");
		expect(starters.textContent).toContain(
			"Started by an agent or script1 session · 1h 30m",
		);
		expect(starters.textContent).not.toContain("<1m");
	});

	it("buckets sessions by length with their compactions", async () => {
		mocks.listSessions.mockResolvedValue(page(WEEK));
		renderPage();

		const panel = await screen.findByTestId("time-compactions");
		expect(panel.textContent).toContain("Sessions past an hour had the most.");
		expect(panel.textContent).toContain("Over an hour1 session1 compaction");
	});

	it("pages back until a session started before the period", async () => {
		mocks.listSessions
			.mockResolvedValueOnce(
				page(
					[
						session({
							session_id: "new",
							started_at: "2026-12-05T09:00:00Z",
							ended_at: "2026-12-05T10:00:00Z",
						}),
					],
					"c1",
				),
			)
			.mockResolvedValueOnce(
				page(
					[
						session({
							session_id: "old",
							started_at: "2026-11-30T09:00:00Z",
							ended_at: "2026-11-30T10:00:00Z",
						}),
					],
					"c2",
				),
			);
		renderPage();

		const headline = await screen.findByTestId("time-headline");
		expect(mocks.listSessions).toHaveBeenCalledTimes(2);
		expect(mocks.listSessions).toHaveBeenNthCalledWith(1, { limit: 200 });
		expect(mocks.listSessions).toHaveBeenNthCalledWith(2, {
			limit: 200,
			cursor: "c1",
		});
		// The old session is outside the week, so it isn't counted.
		expect(headline.textContent).toContain(
			"In the last 7 days you had 1 session, 1h 0m",
		);
	});

	it("says 'the most recent' when it stops before the period's start", async () => {
		mocks.listSessions.mockImplementation(async () =>
			page([session({ session_id: String(Math.random()) })], "more"),
		);
		renderPage();

		const headline = await screen.findByTestId("time-headline");
		expect(mocks.listSessions).toHaveBeenCalledTimes(10);
		expect(headline.textContent).toMatch(
			/^Across the most recent 10 sessions in the last 7 days, you had /,
		);
	});

	it("keeps what loaded when an older page fails, and says so", async () => {
		mocks.listSessions
			.mockResolvedValueOnce(page(WEEK, "c1"))
			.mockRejectedValueOnce(new Error("boom"));
		renderPage();

		const partial = await screen.findByTestId("time-partial");
		expect(partial.getAttribute("role")).toBe("alert");
		expect(partial.textContent).toContain(
			"These figures cover the sessions that loaded.",
		);
		expect(screen.getByTestId("time-headline").textContent).toMatch(
			/^Across the most recent 1 session/,
		);
	});

	it("says so when the first page fails", async () => {
		mocks.listSessions.mockRejectedValue(new Error("boom"));
		renderPage();

		expect(
			await screen.findByText("Could not load your sessions"),
		).toBeTruthy();
		// The filters stay, so the reader can try another period.
		expect(screen.getByLabelText("Period")).toBeTruthy();
	});

	it("narrows to one machine without loading again", async () => {
		mocks.listSessions.mockResolvedValue(
			page([
				session({ session_id: "a", machine_id: "m1" }),
				session({
					session_id: "b",
					machine_id: "m2",
					started_at: "2026-12-08T14:00:00Z",
					ended_at: "2026-12-08T14:30:00Z",
				}),
			]),
		);
		renderPage();

		await screen.findByTestId("time-headline");
		const select = screen.getByLabelText("Machine") as HTMLSelectElement;
		await waitFor(() =>
			expect(
				within(select).getByRole("option", { name: "studio" }),
			).toBeTruthy(),
		);
		fireEvent.change(select, { target: { value: "m2" } });

		expect(screen.getByTestId("time-headline").textContent).toContain(
			"you had 1 session, 30m of session time",
		);
		expect(mocks.listSessions).toHaveBeenCalledTimes(1);
	});

	it("loads again for a longer period", async () => {
		mocks.listSessions.mockResolvedValue(page(WEEK));
		renderPage();

		await screen.findByTestId("time-headline");
		fireEvent.change(screen.getByLabelText("Period"), {
			target: { value: "30" },
		});

		await waitFor(() =>
			expect(screen.getByTestId("time-headline").textContent).toMatch(
				/^In the last 30 days/,
			),
		);
		expect(mocks.listSessions).toHaveBeenCalledTimes(2);
		// Past a week the rows are weekdays and the bars are weeks.
		const table = screen.getByTestId("time-heatmap");
		expect(within(table).getAllByRole("rowheader")[0].textContent).toBe("Mon");
		expect(screen.getByTestId("time-by-day").textContent).toContain(
			"Time by week",
		);
	});

	it("says there's nothing when the period is empty", async () => {
		mocks.listSessions.mockResolvedValue(page([]));
		renderPage();

		expect(
			await screen.findByText("No sessions in the last 7 days"),
		).toBeTruthy();
	});
});

describe("SessionViewTabs", () => {
	it.each([
		["/sessions", "List", "By time"],
		["/sessions/time", "By time", "List"],
	])("at %s marks %s as the current view", (path, current, other) => {
		render(
			<MemoryRouter initialEntries={[path]}>
				<SessionViewTabs />
			</MemoryRouter>,
		);
		const nav = screen.getByRole("navigation", { name: "Session views" });
		expect(
			within(nav)
				.getByRole("link", { name: current })
				.getAttribute("aria-current"),
		).toBe("page");
		expect(
			within(nav)
				.getByRole("link", { name: other })
				.getAttribute("aria-current"),
		).toBeNull();
	});
});
