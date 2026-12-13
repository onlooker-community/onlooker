process.env.TZ = "UTC";

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import SessionsSummary from "../components/SessionsSummary";
import type { Rollup } from "../lib/sessionRollup";

function rollup(over: Partial<Rollup> = {}): Rollup {
	return {
		sessions: 41,
		subordinate: 0,
		durationMs: 66_000_000,
		days: [
			{ day: "Wednesday, September 24", sessions: 7, durationMs: 31_200_000 },
			{ day: "Tuesday, September 23", sessions: 2, durationMs: 3_900_000 },
		],
		range: "Sep 3 – Sep 24",
		longest: null,
		longestMs: null,
		complete: true,
		...over,
	};
}

describe("SessionsSummary", () => {
	it("states a total when the rollup is complete", () => {
		render(<SessionsSummary rollup={rollup()} />);
		expect(screen.getByText(/^41 sessions/)).toBeTruthy();
		expect(screen.queryByText(/most recent/)).toBeNull();
		expect(screen.getByText(/18h 20m/)).toBeTruthy();
		expect(screen.getByText(/Sep 3 – Sep 24/)).toBeTruthy();
	});

	// The whole reason this component takes `complete`. With more pages
	// unread, "41 sessions" is a count of what was fetched being read as a
	// count of what exists.
	it("says what it loaded, not a total, when incomplete", () => {
		render(<SessionsSummary rollup={rollup({ complete: false })} />);
		expect(screen.getByTestId("sessions-headline").textContent).toMatch(
			/^The most recent 41 sessions your machines reported/,
		);
	});

	it("renders nothing at all when there are no sessions", () => {
		const { container } = render(
			<SessionsSummary
				rollup={rollup({ sessions: 0, days: [], range: "", durationMs: 0 })}
			/>,
		);
		expect(container.firstChild).toBeNull();
	});

	it("uses singular form when there is one session", () => {
		render(
			<SessionsSummary
				rollup={rollup({
					sessions: 1,
					durationMs: 1_800_000,
					days: [
						{
							day: "Wednesday, September 24",
							sessions: 1,
							durationMs: 1_800_000,
						},
					],
					longest: {
						session_id: "s1",
						machine_id: "m1",
						started_at: "2026-09-24T10:00:00Z",
						ended_at: "2026-09-24T10:30:00Z",
						event_count: 10,
						counts_by_prefix: { tool: 10 },
						counts_by_type: {},
						counts_by_project: {},
						plugins: [],
						prompts: 1,
						compactions: 1,
						subordinate: null,
						title: null,
						usage: null,
						cost: null,
					},
					longestMs: 1_800_000,
				})}
			/>,
		);
		expect(screen.queryByText(/1 sessions/)).toBeNull();
		expect(screen.queryAllByText(/1 session/)).not.toHaveLength(0);
	});

	it("says in how many sessions plugins failed", () => {
		render(<SessionsSummary rollup={rollup()} failedSessions={2} />);
		expect(screen.getByTestId("sessions-headline").textContent).toMatch(
			/Plugins failed in 2 of them\.$/,
		);
	});

	// ONL-340. A search narrows the count to the titles that matched, and the
	// lead says so in the sentence rather than reading as the whole history.
	it("says how many titles matched, and the time they ran, when searching", () => {
		render(<SessionsSummary rollup={rollup({ sessions: 3 })} query="pool" />);
		const lead = screen.getByTestId("sessions-headline");
		expect(lead.textContent).toBe(
			"3 sessions from Sep 3 – Sep 24 have pool in their title, 18h 20m in all.",
		);
		// The count and the query carry the emphasis.
		const values = Array.from(lead.querySelectorAll("strong")).map(
			(el) => el.textContent,
		);
		expect(values).toEqual(["3 sessions", "pool", "18h 20m"]);
	});

	it("says the most recent matches, not a total, when more are unread", () => {
		render(
			<SessionsSummary
				rollup={rollup({ sessions: 3, complete: false })}
				query="pool"
			/>,
		);
		expect(screen.getByTestId("sessions-headline").textContent).toBe(
			"The most recent 3 sessions with pool in their title, 18h 20m in all, from Sep 3 – Sep 24.",
		);
	});

	it("says nothing about failures when none failed", () => {
		render(<SessionsSummary rollup={rollup()} />);
		expect(screen.getByTestId("sessions-headline").textContent).not.toMatch(
			/failed/i,
		);
	});

	// The list below shows every loaded session. Without this sentence, a
	// headline of 40 over 41 rows reads as a miscount.
	it("says how many spawned sessions it left out", () => {
		render(<SessionsSummary rollup={rollup({ subordinate: 3 })} />);
		expect(screen.getByTestId("sessions-headline").textContent).toMatch(
			/3 more were started by another session or a script and aren't counted\.$/,
		);
	});

	it("says nothing about spawned sessions when there were none", () => {
		render(<SessionsSummary rollup={rollup({ subordinate: 0 })} />);
		expect(screen.getByTestId("sessions-headline").textContent).not.toMatch(
			/started by another session/,
		);
	});

	const allSpawned = (over: Partial<Rollup> = {}) =>
		rollup({
			sessions: 0,
			durationMs: 0,
			days: [],
			range: "",
			subordinate: 3,
			...over,
		});

	it("says every session was spawned, in one sentence", () => {
		render(<SessionsSummary rollup={allSpawned()} failedSessions={2} />);
		expect(screen.getByTestId("sessions-headline").textContent).toBe(
			"Your machines reported 3 sessions, all started by another session or a script, so none are counted.",
		);
	});

	it("says it in the singular for one spawned session", () => {
		render(<SessionsSummary rollup={allSpawned({ subordinate: 1 })} />);
		expect(screen.getByTestId("sessions-headline").textContent).toBe(
			"Your machines reported 1 session, started by another session or a script, so it isn't counted.",
		);
	});

	it("says it as the most recent when every spawned session was capped", () => {
		render(<SessionsSummary rollup={allSpawned({ complete: false })} />);
		expect(screen.getByTestId("sessions-headline").textContent).toBe(
			"The most recent 3 sessions your machines reported were all started by another session or a script, so none are counted.",
		);
	});

	it("says it as the most recent in the singular when capped", () => {
		render(
			<SessionsSummary
				rollup={allSpawned({ complete: false, subordinate: 1 })}
			/>,
		);
		expect(screen.getByTestId("sessions-headline").textContent).toBe(
			"The most recent session your machines reported was started by another session or a script, so it isn't counted.",
		);
	});

	it("keeps the failure and spawned sentences apart when some counted", () => {
		render(
			<SessionsSummary
				rollup={rollup({ subordinate: 3 })}
				failedSessions={2}
			/>,
		);
		expect(screen.getByTestId("sessions-headline").textContent).toBe(
			"Your machines reported 41 sessions, 18h 20m in all, across Sep 3 – Sep 24. Plugins failed in 2 of them. 3 more were started by another session or a script and aren't counted.",
		);
	});
});
