// Pinned for the same reason activity-page.test.tsx pins it: SessionsPage
// groups rows by `toLocaleDateString`, so the day a timestamp falls on
// depends on the runner's zone. See that file's comment for the full case.
process.env.TZ = "UTC";

import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { labelIdentity } from "../api/labelsApi";
import SessionsPage from "../pages/SessionsPage";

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
	setLabel: vi.fn(),
	listProjects: vi.fn(),
}));

// importOriginal so labelIdentity stays real: the page and these tests must
// agree on how a label is keyed, and a stub would let them disagree silently.
vi.mock("../api/labelsApi", async (importOriginal) => ({
	...(await importOriginal<typeof import("../api/labelsApi")>()),
	listLabels: mocks.listLabels,
	setLabel: mocks.setLabel,
}));

vi.mock("../api/projectsApi", async (importOriginal) => ({
	...(await importOriginal<typeof import("../api/projectsApi")>()),
	listProjects: mocks.listProjects,
}));

vi.mock("../api/sessionsApi", () => ({
	SESSION_ENDPOINTS: { sessions: "/api/sessions" },
	listSessions: mocks.listSessions,
}));

// importOriginal rather than a bare factory: App's route table also pulls in
// MachinesPage, which imports createMachine and revokeMachine from this same
// module. A factory answering only listMachines would leave those bindings
// undefined at module evaluation, breaking a route this file never renders -
// the same reasoning lessons-page.test.tsx gives for lessonsApi.
vi.mock("../api/machinesApi", async (importOriginal) => ({
	...(await importOriginal<typeof import("../api/machinesApi")>()),
	listMachines: mocks.listMachines,
}));

const EMPTY = { sessions: [], cursor: null, has_more: false };
const NO_MACHINES = { machines: [] };

const ONE_MACHINE = {
	machines: [
		{
			id: "m1",
			name: "work laptop",
			created_at: "2026-08-01T00:00:00Z",
			last_used_at: "2026-09-01T00:00:00Z",
			revoked_at: null,
			inventory_at: null,
			plugin_count: null,
		},
	],
};

// A token minted but never presented by `sync` - `last_used_at` stays null
// until then (see machinesApi.ts's own doc comment on `Machine.last_used_at`)
// - not revoked, just never used. This is the case the old `machines.length
// > 0` predicate could not tell apart from `ONE_MACHINE`.
const NOT_YET_SYNCED = {
	machines: [
		{
			id: "m2",
			name: "new laptop",
			created_at: "2026-09-10T00:00:00Z",
			last_used_at: null,
			revoked_at: null,
			inventory_at: null,
			plugin_count: null,
		},
	],
};

// A machine that DID sync, never cleared the reporting threshold, and was
// revoked afterwards. Revoking a token stops it reporting anything new; it
// cannot un-send what it already reported. So this account has synced, and
// the empty state that asks about the past has to say so.
const REVOKED_AFTER_SYNC = {
	machines: [
		{
			id: "m3",
			name: "old laptop",
			created_at: "2026-08-01T00:00:00Z",
			last_used_at: "2026-09-01T00:00:00Z",
			revoked_at: "2026-09-05T00:00:00Z",
			inventory_at: null,
			plugin_count: null,
		},
	],
};

// The shape from the brief's step 2: 6,311 tool, 100 session, 81 skill.
const ONE_SESSION = {
	sessions: [
		{
			session_id: "s1",
			machine_id: "m1",
			started_at: "2026-09-16T10:00:00Z",
			ended_at: "2026-09-16T10:42:00Z",
			event_count: 6492,
			counts_by_prefix: { tool: 6311, session: 100, skill: 81 },
			counts_by_type: {},
			counts_by_project: {},
			plugins: ["lineage"],
			prompts: 5,
			compactions: 1,
		},
	],
	cursor: null,
	has_more: false,
};

// Two sessions on different days - the point is a heading-count assertion
// that can only stay at 2 if the grouping actually runs, matching how
// activity-page.test.tsx's own day-grouping fixture is built.
const TWO_DAYS = {
	sessions: [
		{
			session_id: "s2",
			machine_id: "m1",
			started_at: "2026-09-16T10:00:00Z",
			ended_at: "2026-09-16T10:42:00Z",
			event_count: 30,
			counts_by_prefix: { tool: 25, session: 5 },
			counts_by_type: {},
			counts_by_project: {},
			plugins: [],
			prompts: 1,
			compactions: 0,
		},
		{
			session_id: "s1",
			machine_id: "m1",
			started_at: "2026-09-15T09:00:00Z",
			ended_at: "2026-09-15T09:20:00Z",
			event_count: 25,
			counts_by_prefix: { tool: 20, session: 5 },
			counts_by_type: {},
			counts_by_project: {},
			plugins: [],
			prompts: 1,
			compactions: 0,
		},
	],
	cursor: null,
	has_more: false,
};

const KEY_A = "aaaaaaaaaaaa";
const KEY_B = "bbbbbbbbbbbb";
// Known to the server, but with no session left to show.
const KEY_C = "cccccccccccc";

function project(key: string, sessions: number) {
	return {
		project_key: key,
		basis: "remote",
		machine_id: null,
		sessions,
		events: sessions * 10,
		last_seen_at: null,
	};
}

beforeEach(() => {
	mocks.listSessions.mockReset().mockResolvedValue(ONE_SESSION);
	mocks.listMachines.mockReset().mockResolvedValue(ONE_MACHINE);
	mocks.listLabels.mockReset().mockResolvedValue(new Map());
	mocks.listProjects.mockReset().mockResolvedValue({
		projects: [project(KEY_A, 3), project(KEY_B, 2), project(KEY_C, 0)],
	});
	mocks.setLabel
		.mockReset()
		.mockImplementation(async (_key, _machine, label: string | null) =>
			label === null ? null : label.trim(),
		);
});

const { default: App } = await import("../App");

function renderAppAt(path: string) {
	return render(
		<MemoryRouter initialEntries={[path]}>
			<App />
		</MemoryRouter>,
	);
}

describe("/sessions", () => {
	it("renders inside the shell", () => {
		renderAppAt("/sessions");
		expect(
			screen.getByRole("link", { name: /lessons/i }).getAttribute("href"),
		).toBe("/lessons");
	});
});

// The two empty states are different facts and must not read alike. An empty
// pool that told someone to connect a machine when they had simply filtered
// to a status nothing held is the precedent - see LessonsPage.
describe("/sessions when nothing has synced", () => {
	it("says nothing has synced when no machine has reported", async () => {
		mocks.listSessions.mockResolvedValue(EMPTY);
		mocks.listMachines.mockResolvedValue(NO_MACHINES);
		renderAppAt("/sessions");

		expect(await screen.findByText(/no machine has synced/i)).toBeDefined();
		expect(
			screen
				.getByRole("link", { name: /connect a machine/i })
				.getAttribute("href"),
		).toBe("/machines");
	});

	// Both empty states are panels with a heading of their own, across the
	// page, like the empty pools on Lessons and Activity.
	it("gives the no-machine state a heading of its own", async () => {
		mocks.listSessions.mockResolvedValue(EMPTY);
		mocks.listMachines.mockResolvedValue(NO_MACHINES);
		renderAppAt("/sessions");
		expect(
			await screen.findByRole("heading", { name: /no machine has synced/i }),
		).toBeDefined();
	});

	it("gives the threshold state a heading of its own", async () => {
		mocks.listSessions.mockResolvedValue(EMPTY);
		mocks.listMachines.mockResolvedValue(ONE_MACHINE);
		renderAppAt("/sessions");
		expect(
			await screen.findByRole("heading", { name: /nothing has cleared/i }),
		).toBeDefined();
	});

	it("says nothing cleared the threshold when machines have synced", async () => {
		mocks.listSessions.mockResolvedValue(EMPTY);
		mocks.listMachines.mockResolvedValue(ONE_MACHINE);
		renderAppAt("/sessions");

		expect(await screen.findByText(/threshold/i)).toBeDefined();
		expect(
			screen.queryByRole("link", { name: /connect a machine/i }),
		).toBeNull();
	});

	// The race the mock harness otherwise cannot reproduce: `mockResolvedValue`
	// settles both reads in the same microtask flush, so nothing in the tests
	// above can tell "gated on the machines read" apart from "raced it." Here
	// the sessions read is real (mockResolvedValue) but the machines read is a
	// promise this test holds open by hand, so it is genuinely still pending
	// when the sessions read lands - not a timing accident.
	it("claims neither fact about machines while that read is still pending", async () => {
		mocks.listSessions.mockResolvedValue(EMPTY);
		let resolveMachines: (value: { machines: unknown[] }) => void = () => {};
		mocks.listMachines.mockImplementation(
			() =>
				new Promise((resolve) => {
					resolveMachines = resolve;
				}),
		);
		renderAppAt("/sessions");

		// A macrotask flush drains every microtask ahead of it, including the
		// sessions promise's `.then` and the state update it makes - which is
		// the only way to let that settle without asserting on an
		// implementation-only intermediate render.
		await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

		expect(screen.queryByText(/no machine has synced/i)).toBeNull();
		expect(screen.queryByText(/threshold/i)).toBeNull();

		await act(async () => {
			resolveMachines({ machines: [] });
		});

		expect(await screen.findByText(/no machine has synced/i)).toBeDefined();
		expect(screen.queryByText(/threshold/i)).toBeNull();
	});

	// The conflation the whole-branch review found: `hasMachines` used to ask
	// "has this account ever minted a token," not "has any machine ever
	// synced." A token minted but never presented by `sync` must read the
	// same as no machine at all - it is not the fact this page's threshold
	// copy claims either.
	it("says nothing has synced when a machine was minted but never used", async () => {
		mocks.listSessions.mockResolvedValue(EMPTY);
		mocks.listMachines.mockResolvedValue(NOT_YET_SYNCED);
		renderAppAt("/sessions");

		expect(await screen.findByText(/no machine has synced/i)).toBeDefined();
		expect(screen.queryByText(/threshold/i)).toBeNull();
	});

	// The failed-read state and its Retry - previously untested. Neither
	// empty state is safe to guess at when the read that would settle it
	// failed outright, so this asserts the third, honest state and that
	// Retry recovers through the exact same read rather than a dead end.
	it("offers a retry when the machines check fails, and recovers through it", async () => {
		mocks.listSessions.mockResolvedValue(EMPTY);
		mocks.listMachines.mockRejectedValueOnce(new Error("machines API is down"));
		renderAppAt("/sessions");

		expect(
			await screen.findByRole("heading", {
				name: /could not check your machines/i,
			}),
		).toBeDefined();
		expect(await screen.findByText(/machines API is down/i)).toBeDefined();

		mocks.listMachines.mockResolvedValue(NO_MACHINES);
		fireEvent.click(screen.getByRole("button", { name: /retry/i }));

		expect(await screen.findByText(/no machine has synced/i)).toBeDefined();
		expect(mocks.listMachines).toHaveBeenCalledTimes(2);
	});

	// The question this empty state asks is about the past - has anything
	// ever reported - and revoking a token does not reach backwards. A
	// machine that synced, stayed under the threshold, and was revoked later
	// is an account that HAS synced, so telling its owner to go connect a
	// machine is false and sends them somewhere that will not help.
	it("says nothing cleared the threshold when the only synced machine was later revoked", async () => {
		mocks.listSessions.mockResolvedValue(EMPTY);
		mocks.listMachines.mockResolvedValue(REVOKED_AFTER_SYNC);
		renderAppAt("/sessions");

		expect(await screen.findByText(/threshold/i)).toBeDefined();
		expect(screen.queryByText(/no machine has synced/i)).toBeNull();
	});
});

describe("/sessions with a session logged", () => {
	// Two machines reporting on the same day otherwise produce rows that look
	// identical. The id the API returns is a token id, not a name, so the
	// name has to come from the machines list the page already reads to tell
	// its two empty states apart.
	it("names the machine a session came from", async () => {
		mocks.listSessions.mockResolvedValue(ONE_SESSION);
		mocks.listMachines.mockResolvedValue(ONE_MACHINE);
		renderAppAt("/sessions");

		expect(await screen.findByText(/work laptop/i)).toBeDefined();
	});

	it("links each row's time to the session's page", async () => {
		mocks.listSessions.mockResolvedValue(ONE_SESSION);
		mocks.listMachines.mockResolvedValue(ONE_MACHINE);
		renderAppAt("/sessions");

		const [row] = await screen.findAllByTestId("session-row");
		const links = row.querySelectorAll("a");
		// One link, so the row's other text isn't swallowed into a link name.
		expect(links).toHaveLength(1);
		expect(links[0].getAttribute("href")).toBe("/sessions/m1/s1");
	});

	// A session outlives the machine that reported it - revoke or delete the
	// token and the history it already sent stays. The row still has to say
	// something, and echoing a raw token id would be worse than admitting the
	// name is gone.
	it("falls back when a session's machine is no longer listed", async () => {
		mocks.listSessions.mockResolvedValue(ONE_SESSION);
		mocks.listMachines.mockResolvedValue(NO_MACHINES);
		renderAppAt("/sessions");

		expect(await screen.findByText(/unknown machine/i)).toBeDefined();
	});

	// Deleting a machine hides it from the Machines page only. The session
	// history it sent stays, and so does the name that labels it.
	it("still names a machine that was deleted from the Machines page", async () => {
		mocks.listSessions.mockResolvedValue(ONE_SESSION);
		mocks.listMachines.mockResolvedValue({
			machines: [
				{
					...ONE_MACHINE.machines[0],
					revoked_at: "2026-09-05T00:00:00Z",
					removed_at: "2026-09-07T00:00:00.000Z",
				},
			],
		});
		renderAppAt("/sessions");

		expect(await screen.findByText(/work laptop/i)).toBeDefined();
	});

	it("renders a session's shape", async () => {
		renderAppAt("/sessions");

		expect(await screen.findByText(/6,311 tool/i)).toBeDefined();
		expect(screen.getByText(/100 session/i)).toBeDefined();
		expect(screen.getByText(/81 skill/i)).toBeDefined();
	});

	it("groups sessions by day", async () => {
		mocks.listSessions.mockResolvedValue(TWO_DAYS);
		renderAppAt("/sessions");

		// One level-2 heading per day, and nothing else at that level on this
		// fixture: the summary is a sentence now, not a panel with a heading.
		const dayHeadings = await screen.findAllByRole("heading", { level: 2 });
		expect(dayHeadings).toHaveLength(2);
	});
});

describe("/sessions day sections", () => {
	// The meta sits beside the heading, not inside it, so the heading's own
	// name stays the day alone.
	it("says what each day held beside its heading", async () => {
		mocks.listSessions.mockResolvedValue(TWO_DAYS);
		mocks.listMachines.mockResolvedValue(ONE_MACHINE);
		renderAppAt("/sessions");

		const heading = await screen.findByRole("heading", {
			level: 2,
			name: /^Wednesday, September 16$/,
		});
		expect(heading.nextElementSibling?.textContent).toBe("1 session · 42m");
	});

	// A running session has no duration yet. A day holding only that one has
	// no total to give, and "<1m" would claim one.
	it("gives no total for a day whose only session is still running", async () => {
		mocks.listSessions.mockResolvedValue({
			...TWO_DAYS,
			sessions: [{ ...TWO_DAYS.sessions[0], ended_at: null }],
		});
		renderAppAt("/sessions");

		const heading = await screen.findByRole("heading", {
			level: 2,
			name: /^Wednesday, September 16$/,
		});
		expect(heading.nextElementSibling?.textContent).toBe("1 session");
	});

	// ONL-305. A day counts the way the headline does, and says what it left
	// out, so the two can't disagree and the rows below still add up.
	it("leaves spawned sessions out of a day's count and says how many", async () => {
		mocks.listSessions.mockResolvedValue({
			...TWO_DAYS,
			sessions: [
				TWO_DAYS.sessions[0],
				{
					...TWO_DAYS.sessions[0],
					session_id: "s3",
					started_at: "2026-09-16T11:00:00Z",
					ended_at: "2026-09-16T11:30:00Z",
					subordinate: true,
				},
				TWO_DAYS.sessions[1],
			],
		});
		mocks.listMachines.mockResolvedValue(ONE_MACHINE);
		renderAppAt("/sessions");

		const heading = await screen.findByRole("heading", {
			level: 2,
			name: /^Wednesday, September 16$/,
		});
		expect(heading.nextElementSibling?.textContent).toBe(
			"1 session · 42m · 1 more spawned",
		);
	});

	it("says a day held only spawned sessions", async () => {
		mocks.listSessions.mockResolvedValue({
			...TWO_DAYS,
			sessions: [
				TWO_DAYS.sessions[0],
				{ ...TWO_DAYS.sessions[1], subordinate: true },
			],
		});
		mocks.listMachines.mockResolvedValue(ONE_MACHINE);
		renderAppAt("/sessions");

		const heading = await screen.findByRole("heading", {
			level: 2,
			name: /^Tuesday, September 15$/,
		});
		expect(heading.nextElementSibling?.textContent).toBe("1 spawned session");
	});

	it("tags each spawned row, and only those", async () => {
		mocks.listSessions.mockResolvedValue({
			...TWO_DAYS,
			sessions: [
				TWO_DAYS.sessions[0],
				{ ...TWO_DAYS.sessions[1], subordinate: true },
			],
		});
		mocks.listMachines.mockResolvedValue(ONE_MACHINE);
		renderAppAt("/sessions");

		const rows = await screen.findAllByTestId("session-row");
		expect(rows).toHaveLength(2);
		expect(within(rows[0]).queryByTestId("session-spawned")).toBeNull();
		const tag = within(rows[1]).getByTestId("session-spawned");
		expect(tag.textContent).toBe("Spawned");
		expect(tag.getAttribute("title")).toBe(
			"Started by another session or a script",
		);
	});

	it("says nothing about failures when no plugin failed", async () => {
		mocks.listSessions.mockResolvedValue(TWO_DAYS);
		mocks.listMachines.mockResolvedValue(ONE_MACHINE);
		renderAppAt("/sessions");
		const headline = await screen.findByTestId("sessions-headline");
		expect(headline.textContent).not.toMatch(/failed/i);
	});

	it("says in how many sessions plugins failed", async () => {
		mocks.listSessions.mockResolvedValue({
			...TWO_DAYS,
			sessions: [
				{
					...TWO_DAYS.sessions[0],
					counts_by_type: { "historian.embedder.failed": 2 },
				},
				TWO_DAYS.sessions[1],
			],
		});
		mocks.listMachines.mockResolvedValue(ONE_MACHINE);
		renderAppAt("/sessions");
		const headline = await screen.findByTestId("sessions-headline");
		expect(headline.textContent).toMatch(/Plugins failed in 1 of them\./);
	});

	// "of them" is the sessions the headline counted. A spawned session's
	// failure is not among them.
	it("does not count a spawned session's failure in the headline", async () => {
		mocks.listSessions.mockResolvedValue({
			...TWO_DAYS,
			sessions: [
				{
					...TWO_DAYS.sessions[0],
					subordinate: true,
					counts_by_type: { "historian.embedder.failed": 2 },
				},
				{ ...TWO_DAYS.sessions[1], subordinate: false },
			],
		});
		mocks.listMachines.mockResolvedValue(ONE_MACHINE);
		renderAppAt("/sessions");
		const headline = await screen.findByTestId("sessions-headline");
		expect(headline.textContent).toMatch(/reported 1 session,/);
		expect(headline.textContent).not.toMatch(/failed/i);
	});
});

describe("/sessions summary header", () => {
	it("asks for a full page so the header can cover the history", async () => {
		mocks.listSessions.mockResolvedValue(ONE_SESSION);
		mocks.listMachines.mockResolvedValue(ONE_MACHINE);
		await act(async () => {
			render(
				<MemoryRouter>
					<SessionsPage />
				</MemoryRouter>,
			);
		});
		expect(mocks.listSessions).toHaveBeenCalledWith({ limit: 200 });
	});

	// The load-bearing assertion. The header's numbers are derived, and the
	// failure this guards is a rollup that drifts from the rows beside it -
	// which looks authoritative and reads as fact. Compared against the rows
	// actually rendered in the DOM rather than a fixture constant, so a page
	// that silently dropped a row would show a headline that no longer
	// matches what's on screen instead of passing by coincidence.
	//
	// Scoped to the summary Panel's own headline (`sessions-headline`)
	// rather than an anchored page-wide regex: SessionsSummary also renders
	// one "N sessions" row per day, so an unanchored match - or even an
	// anchored one, if a fixture ever put every session on a single day -
	// can find more than one element.
	it("header totals match the rows rendered", async () => {
		mocks.listSessions.mockResolvedValue(TWO_DAYS);
		mocks.listMachines.mockResolvedValue(ONE_MACHINE);
		await act(async () => {
			render(
				<MemoryRouter>
					<SessionsPage />
				</MemoryRouter>,
			);
		});
		const renderedRows = screen.getAllByTestId("session-row");
		const headline = screen.getByTestId("sessions-headline");
		expect(headline.textContent).toMatch(
			new RegExp(`reported ${renderedRows.length} sessions`),
		);
	});

	it("says most recent rather than a total when more pages remain", async () => {
		mocks.listSessions.mockResolvedValue({
			...ONE_SESSION,
			cursor: "c1",
			has_more: true,
		});
		mocks.listMachines.mockResolvedValue(ONE_MACHINE);
		await act(async () => {
			render(
				<MemoryRouter>
					<SessionsPage />
				</MemoryRouter>,
			);
		});
		expect(screen.getByTestId("sessions-headline").textContent).toMatch(
			/most recent 1 session/,
		);
	});

	// Scoped to the row itself, not a page-wide getByText: SessionsSummary's
	// own "Longest" line restates this same session's prompts and
	// compactions count, so an unscoped query would find both. "6,311 tool"
	// only ever comes from shapeOf on this row, so its closest row div is an
	// unambiguous anchor for the row this test is actually about.
	it("shows prompts and compactions on a row", async () => {
		mocks.listSessions.mockResolvedValue(ONE_SESSION);
		mocks.listMachines.mockResolvedValue(ONE_MACHINE);
		await act(async () => {
			render(
				<MemoryRouter>
					<SessionsPage />
				</MemoryRouter>,
			);
		});
		// By testid rather than `getByText(/6,311 tool/).closest("div")`. The
		// old query inferred the row from one of its children, so it depended
		// on the breakdown and the metrics sharing a single element - and broke
		// the moment ONL-173 gave the row two lines, without anything being
		// wrong. The testid is what this assertion actually means by "a row".
		const row = screen.getByTestId("session-row");
		expect(within(row).getByText(/5 prompts/)).toBeTruthy();
		expect(within(row).getByText(/1 compaction/)).toBeTruthy();
		expect(within(row).getByText(/6,311 tool/i)).toBeTruthy();
	});

	it("renders no header when there are no sessions", async () => {
		mocks.listSessions.mockResolvedValue(EMPTY);
		mocks.listMachines.mockResolvedValue(ONE_MACHINE);
		await act(async () => {
			render(
				<MemoryRouter>
					<SessionsPage />
				</MemoryRouter>,
			);
		});
		// Not /sessions ·/: SessionsSummary only emits "·" when duration or
		// range is non-empty, so that regex would pass even if the header
		// leaked into this empty state with zeroed totals. Anchoring on the
		// Panel's own heading tests the fact this case is named for - that no
		// header renders at all - rather than a wording detail of one.
		expect(screen.queryByTestId("sessions-headline")).toBeNull();
	});

	// The design's central claim, exercised across a page boundary: nothing
	// else drove `loadMore` and re-checked the header. Every way `loadMore`
	// can go wrong leaves `hasMore` stale-true, which errs toward "most
	// recent" rather than silently overstating a total - but that bias was
	// never actually pinned by a test.
	it("switches from most recent to a total once loadMore exhausts the pages", async () => {
		const SECOND_PAGE_SESSION = {
			session_id: "s3",
			machine_id: "m1",
			started_at: "2026-09-17T10:00:00Z",
			ended_at: "2026-09-17T10:20:00Z",
			event_count: 20,
			counts_by_prefix: { tool: 20 },
			counts_by_type: {},
			counts_by_project: {},
			plugins: [],
			prompts: 1,
			compactions: 0,
		};
		mocks.listSessions
			.mockReset()
			.mockResolvedValueOnce({
				sessions: [ONE_SESSION.sessions[0]],
				cursor: "c1",
				has_more: true,
			})
			.mockResolvedValueOnce({
				sessions: [SECOND_PAGE_SESSION],
				cursor: null,
				has_more: false,
			});
		mocks.listMachines.mockResolvedValue(ONE_MACHINE);
		await act(async () => {
			render(
				<MemoryRouter>
					<SessionsPage />
				</MemoryRouter>,
			);
		});

		expect(
			(await screen.findByTestId("sessions-headline")).textContent,
		).toMatch(/^The most recent 1 session/);

		fireEvent.click(screen.getByRole("button", { name: /load more/i }));

		await waitFor(() => {
			expect(screen.getAllByTestId("session-row")).toHaveLength(2);
		});
		const headline = screen.getByTestId("sessions-headline");
		expect(headline.textContent).toMatch(/reported 2 sessions/);
		expect(headline.textContent).not.toMatch(/most recent/);
		expect(mocks.listSessions).toHaveBeenLastCalledWith({
			cursor: "c1",
			limit: 200,
		});
	});

	// ONL-173. Before this, every row printed the machine name, so a
	// single-machine account - the common case - rendered the same word down
	// the entire feed between the time and the metrics.
	describe("the machine name, repeated only where it informs", () => {
		const TWO_MACHINES = {
			machines: [
				...ONE_MACHINE.machines,
				{
					id: "m2",
					name: "desktop",
					created_at: "2026-08-01T00:00:00Z",
					last_used_at: "2026-09-01T00:00:00Z",
					revoked_at: null,
					inventory_at: null,
					plugin_count: null,
				},
			],
		};

		/** Three sessions on ONE day: same machine twice, then a different one. */
		const ONE_DAY_TWO_MACHINES = {
			sessions: [
				{
					session_id: "a",
					machine_id: "m1",
					started_at: "2026-09-16T12:00:00Z",
					ended_at: "2026-09-16T12:05:00Z",
					event_count: 10,
					counts_by_prefix: { tool: 10 },
					counts_by_type: {},
					counts_by_project: {},
					plugins: [],
					prompts: 1,
					compactions: 0,
				},
				{
					session_id: "b",
					machine_id: "m1",
					started_at: "2026-09-16T11:00:00Z",
					ended_at: "2026-09-16T11:05:00Z",
					event_count: 10,
					counts_by_prefix: { tool: 10 },
					counts_by_type: {},
					counts_by_project: {},
					plugins: [],
					prompts: 1,
					compactions: 0,
				},
				{
					session_id: "c",
					machine_id: "m2",
					started_at: "2026-09-16T10:00:00Z",
					ended_at: "2026-09-16T10:05:00Z",
					event_count: 10,
					counts_by_prefix: { tool: 10 },
					counts_by_type: {},
					counts_by_project: {},
					plugins: [],
					prompts: 1,
					compactions: 0,
				},
			],
			cursor: null,
			has_more: false,
		};

		it("names the machine on the first row, drops the repeat, and says it again when it changes", async () => {
			mocks.listSessions.mockResolvedValue(ONE_DAY_TWO_MACHINES);
			mocks.listMachines.mockResolvedValue(TWO_MACHINES);
			renderAppAt("/sessions");

			await screen.findByText(/12:00/);
			const rows = screen.getAllByTestId("session-row");
			expect(rows).toHaveLength(3);

			// Asserted per row rather than by counting occurrences across the
			// page: "work laptop appears once" would also pass if it appeared
			// on the wrong row.
			expect(within(rows[0]).queryByText("work laptop")).not.toBeNull();
			expect(within(rows[1]).queryByText("work laptop")).toBeNull();
			expect(within(rows[2]).queryByText("desktop")).not.toBeNull();
		});

		it("names it again on the next day, so no panel opens without one", async () => {
			// The comparison is within a day group, not across the feed. Were
			// it across, the second day's first row would inherit the previous
			// day's last machine and print nothing.
			mocks.listSessions.mockResolvedValue(TWO_DAYS);
			mocks.listMachines.mockResolvedValue(ONE_MACHINE);
			renderAppAt("/sessions");

			await screen.findByText(/10:00/);
			const rows = screen.getAllByTestId("session-row");
			expect(rows).toHaveLength(2);
			expect(within(rows[0]).queryByText("work laptop")).not.toBeNull();
			expect(within(rows[1]).queryByText("work laptop")).not.toBeNull();
		});
	});

	describe("the breakdown's hidden tail", () => {
		const NINE_PREFIXES = {
			sessions: [
				{
					session_id: "s1",
					machine_id: "m1",
					started_at: "2026-09-16T10:00:00Z",
					ended_at: "2026-09-16T10:42:00Z",
					event_count: 35,
					counts_by_prefix: {
						memory: 18,
						historian: 7,
						session: 3,
						bursar: 2,
						curator: 2,
						scribe: 1,
					},
					counts_by_type: {},
					counts_by_project: {},
					plugins: [],
					prompts: 1,
					compactions: 0,
				},
			],
			cursor: null,
			has_more: false,
		};

		it("shows the top three and keeps the rest in a title", async () => {
			mocks.listSessions.mockResolvedValue(NINE_PREFIXES);
			renderAppAt("/sessions");

			const row = await screen.findByTestId("session-row");
			expect(
				within(row).getByText(/18 memory · 7 historian · 3 session/),
			).toBeTruthy();

			// The tail is recoverable rather than discarded: these counts
			// appear nowhere else in the app, and the page used to show all of
			// them. Asserted on the title because that is the only place the
			// hidden ones survive.
			const more = within(row).getByText(/\+3 more/);
			expect(more.getAttribute("title")).toBe(
				"2 bursar · 2 curator · 1 scribe",
			);
		});

		it("says nothing about a tail when every count fits", async () => {
			mocks.listSessions.mockResolvedValue(ONE_SESSION);
			renderAppAt("/sessions");

			const row = await screen.findByTestId("session-row");
			expect(within(row).queryByText(/more$/)).toBeNull();
		});
	});
});

describe("/sessions per repository", () => {
	// Shaped after a real production session (0250bcb5, 2026-10-24): four
	// repositories in one session, one of them root-derived. Plus a second,
	// single-repository session, and one from before the CLI recorded any.
	const MULTI_REPO = {
		sessions: [
			{
				session_id: "s3",
				machine_id: "m1",
				started_at: "2026-09-16T12:00:00Z",
				ended_at: "2026-09-16T12:10:00Z",
				event_count: 41,
				counts_by_prefix: { memory: 41 },
				counts_by_type: {},
				counts_by_project: {
					"6a7678979e31": { basis: "remote", event_count: 41 },
				},
				plugins: [],
				prompts: 1,
				compactions: 0,
			},
			{
				session_id: "s2",
				machine_id: "m1",
				started_at: "2026-09-16T10:00:00Z",
				ended_at: "2026-09-16T10:42:00Z",
				event_count: 223,
				counts_by_prefix: { tool: 90, inspector: 53, memory: 80 },
				counts_by_type: {},
				counts_by_project: {
					ee2cfbe428c7: { basis: "remote", event_count: 181 },
					"54460a64b16d": { basis: "remote", event_count: 35 },
					"9701ec23092a": { basis: "remote", event_count: 2 },
					a2241956835d: { basis: "root", event_count: 1 },
				},
				plugins: [],
				prompts: 3,
				compactions: 0,
			},
			{
				session_id: "s1",
				machine_id: "m1",
				started_at: "2026-09-16T09:00:00Z",
				ended_at: "2026-09-16T09:20:00Z",
				event_count: 25,
				counts_by_prefix: { tool: 25 },
				counts_by_type: {},
				counts_by_project: {},
				plugins: [],
				prompts: 1,
				compactions: 0,
			},
		],
		cursor: null,
		has_more: false,
	};

	it("breaks a multi-repository session down on its row", async () => {
		mocks.listSessions.mockResolvedValue(MULTI_REPO);
		renderAppAt("/sessions");

		const rows = await screen.findAllByTestId("session-row");
		const repos = within(rows[1]).getByTestId("session-repos");
		// Labeled, so the line does not read as one more plugin count under
		// the plugin lines (ONL-196). Plural: the session touched four.
		expect(repos.textContent).toMatch(
			/^Repositories: ee2cfbe428c7 181, 54460a64b16d 35/,
		);

		// The tail survives in a title, as the event breakdown's does.
		const more = within(repos).getByText(/\+2 more/);
		expect(more.getAttribute("title")).toBe("9701ec23092a 2, a2241956835d 1");
	});

	it("labels a single repository in the singular", async () => {
		mocks.listSessions.mockResolvedValue(MULTI_REPO);
		renderAppAt("/sessions");

		const rows = await screen.findAllByTestId("session-row");
		expect(within(rows[0]).getByTestId("session-repos").textContent).toBe(
			"Repository: 6a7678979e31 41.",
		);
	});

	it("says nothing about repositories on a row that carried none", async () => {
		mocks.listSessions.mockResolvedValue(MULTI_REPO);
		renderAppAt("/sessions");

		const rows = await screen.findAllByTestId("session-row");
		expect(within(rows[2]).queryByTestId("session-repos")).toBeNull();
	});
});

describe("/sessions filtered by project (ONL-209)", () => {
	/** A one-session page, told apart from the others by its prompt count. */
	function pageOf(
		prompts: number,
		extra: { cursor?: string; keys?: string[] } = {},
	) {
		return {
			sessions: [
				{
					...ONE_SESSION.sessions[0],
					session_id: `p${prompts}`,
					prompts,
					compactions: 0,
					counts_by_project: Object.fromEntries(
						(extra.keys ?? []).map((key) => [
							key,
							{ basis: "remote", event_count: 5 },
						]),
					),
				},
			],
			cursor: extra.cursor ?? null,
			has_more: extra.cursor !== undefined,
		};
	}

	function deferred<T>() {
		let resolve: (value: T) => void = () => {};
		let reject: (reason: unknown) => void = () => {};
		const promise = new Promise<T>((res, rej) => {
			resolve = res;
			reject = rej;
		});
		return { promise, resolve, reject };
	}

	// Read off the rows: the summary above them restates the longest
	// session's prompts, so a page-wide text query finds it twice.
	function promptsShown(): number[] {
		return screen
			.queryAllByTestId("session-row")
			.map((row) => Number(/(\d+) prompts?/.exec(row.textContent ?? "")?.[1]));
	}

	async function showsPrompts(count: number) {
		await waitFor(() => expect(promptsShown()).toContain(count));
	}

	async function filterControl(): Promise<HTMLSelectElement> {
		return (await screen.findByLabelText("Repository")) as HTMLSelectElement;
	}

	function changeProject(name: string) {
		fireEvent.change(screen.getByLabelText("Repository"), {
			target: { value: name },
		});
	}

	it("offers all projects and an entry per name, leaving out one with no sessions", async () => {
		renderAppAt("/sessions");

		const select = await filterControl();
		expect(
			within(select)
				.getAllByRole("option")
				.map((option) => option.textContent),
		).toEqual(["All repositories", KEY_A, KEY_B]);
	});

	it("sends no project on the first load", async () => {
		renderAppAt("/sessions");

		await filterControl();
		expect(mocks.listSessions).toHaveBeenCalledTimes(1);
		expect(mocks.listSessions).toHaveBeenCalledWith({ limit: 200 });
	});

	it("asks the server for the chosen project and shows what came back", async () => {
		mocks.listSessions.mockImplementation(async (options) =>
			options.project ? pageOf(7) : ONE_SESSION,
		);
		renderAppAt("/sessions");
		await filterControl();

		changeProject(KEY_A);

		await waitFor(() =>
			expect(mocks.listSessions).toHaveBeenLastCalledWith({
				limit: 200,
				project: [KEY_A],
			}),
		);
		await showsPrompts(7);
		expect(promptsShown()).toEqual([7]);
	});

	it("sends every key that shares the chosen name", async () => {
		mocks.listLabels.mockResolvedValue(
			new Map([
				[labelIdentity(KEY_A, null), "onlooker"],
				[labelIdentity(KEY_B, null), "onlooker"],
			]),
		);
		renderAppAt("/sessions");
		await waitFor(async () =>
			expect(
				within(await filterControl())
					.getAllByRole("option")
					.map((option) => option.textContent),
			).toEqual(["All repositories", "onlooker"]),
		);

		changeProject("onlooker");

		await waitFor(() =>
			expect(mocks.listSessions).toHaveBeenLastCalledWith({
				limit: 200,
				project: [KEY_A, KEY_B],
			}),
		);
	});

	it("keeps the project when loading more", async () => {
		mocks.listSessions.mockImplementation(async (options) =>
			options.project ? pageOf(7, { cursor: "f1" }) : ONE_SESSION,
		);
		renderAppAt("/sessions");
		await filterControl();
		changeProject(KEY_A);
		await showsPrompts(7);

		fireEvent.click(screen.getByRole("button", { name: /load more/i }));

		await waitFor(() =>
			expect(mocks.listSessions).toHaveBeenLastCalledWith({
				cursor: "f1",
				limit: 200,
				project: [KEY_A],
			}),
		);
	});

	it("starts paging over when the choice changes", async () => {
		mocks.listSessions.mockImplementation(async (options) => {
			if (options.project?.[0] === KEY_A) return pageOf(7, { cursor: "fa" });
			if (options.project?.[0] === KEY_B) return pageOf(8, { cursor: "fb" });
			return ONE_SESSION;
		});
		renderAppAt("/sessions");
		await filterControl();
		changeProject(KEY_A);
		await showsPrompts(7);
		changeProject(KEY_B);
		await showsPrompts(8);

		fireEvent.click(screen.getByRole("button", { name: /load more/i }));

		await waitFor(() =>
			expect(mocks.listSessions).toHaveBeenLastCalledWith({
				cursor: "fb",
				limit: 200,
				project: [KEY_B],
			}),
		);
	});

	it("ignores a slow answer to a choice that has since changed", async () => {
		const slow = deferred<ReturnType<typeof pageOf>>();
		mocks.listSessions.mockImplementation((options) => {
			if (options.project?.[0] === KEY_A) return slow.promise;
			if (options.project?.[0] === KEY_B) return Promise.resolve(pageOf(8));
			return Promise.resolve(ONE_SESSION);
		});
		renderAppAt("/sessions");
		await filterControl();
		changeProject(KEY_A);
		changeProject(KEY_B);
		await showsPrompts(8);

		await act(async () => {
			slow.resolve(pageOf(7));
		});

		expect(promptsShown()).toEqual([8]);
	});

	it("does not append a slow Load more to a different choice", async () => {
		const slow = deferred<ReturnType<typeof pageOf>>();
		mocks.listSessions.mockImplementation((options) => {
			if (options.cursor) return slow.promise;
			if (options.project?.[0] === KEY_A) return Promise.resolve(pageOf(7));
			return Promise.resolve({ ...pageOf(5), cursor: "c1", has_more: true });
		});
		renderAppAt("/sessions");
		await filterControl();
		fireEvent.click(await screen.findByRole("button", { name: /load more/i }));
		changeProject(KEY_A);
		await showsPrompts(7);

		await act(async () => {
			slow.resolve(pageOf(9));
		});

		expect(promptsShown()).toEqual([7]);
	});

	it("says a project has no sessions without taking the page's empty states", async () => {
		mocks.listSessions.mockImplementation(async (options) =>
			options.project ? EMPTY : ONE_SESSION,
		);
		renderAppAt("/sessions");
		await filterControl();

		changeProject(KEY_A);

		expect(
			await screen.findByRole("heading", { name: `No sessions in ${KEY_A}` }),
		).toBeDefined();
		expect(((await filterControl()) as HTMLSelectElement).value).toBe(KEY_A);
		expect(screen.queryByText(/no machine has synced/i)).toBeNull();
		expect(screen.queryByText(/threshold/i)).toBeNull();
		expect(screen.queryByTestId("sessions-headline")).toBeNull();
	});

	it("reports a failed filtered load under the control, and recovers", async () => {
		mocks.listSessions.mockImplementation(async (options) => {
			if (options.project) throw new Error("sessions are down");
			return ONE_SESSION;
		});
		renderAppAt("/sessions");
		await filterControl();

		changeProject(KEY_A);

		expect((await screen.findByRole("alert")).textContent).toMatch(
			/sessions are down/,
		);
		expect(((await filterControl()) as HTMLSelectElement).value).toBe(KEY_A);

		changeProject("");

		await showsPrompts(5);
		expect(screen.queryByRole("alert")).toBeNull();
	});

	// Leaving a filter that held nothing: until the reload lands, the rows on
	// screen are still the empty ones, and they must not be read as an empty
	// account.
	describe("leaving a filter with no rows", () => {
		async function leaveFor(filtered: () => Promise<unknown>) {
			const reload = deferred<typeof ONE_SESSION>();
			let unfiltered = 0;
			mocks.listSessions.mockImplementation((options) => {
				if (options.project) return filtered();
				unfiltered += 1;
				return unfiltered === 1 ? Promise.resolve(ONE_SESSION) : reload.promise;
			});
			renderAppAt("/sessions");
			const select = await filterControl();

			changeProject(KEY_A);
			await waitFor(() => expect(mocks.listSessions).toHaveBeenCalledTimes(2));
			await act(async () => {});
			select.focus();

			changeProject("");
			await act(async () => {});
			return { select, reload };
		}

		function expectKeptTheControl(select: HTMLSelectElement) {
			expect(screen.queryByText(/threshold/i)).toBeNull();
			expect(screen.queryByText(/no machine has synced/i)).toBeNull();
			expect(screen.getByLabelText("Repository")).toBe(select);
			expect(document.activeElement).toBe(select);
		}

		it("from an empty one", async () => {
			const { select, reload } = await leaveFor(() => Promise.resolve(EMPTY));

			expectKeptTheControl(select);
			await act(async () => {
				reload.resolve(ONE_SESSION);
			});
			await showsPrompts(5);
		});

		it("from a failed one", async () => {
			const { select, reload } = await leaveFor(() =>
				Promise.reject(new Error("sessions are down")),
			);

			expectKeptTheControl(select);
			await act(async () => {
				reload.resolve(ONE_SESSION);
			});
			await showsPrompts(5);
		});
	});

	it("drops a stale Load more when the same choice comes back around", async () => {
		const slow = deferred<ReturnType<typeof pageOf>>();
		mocks.listSessions.mockImplementation((options) => {
			if (options.cursor) return slow.promise;
			if (options.project?.[0] === KEY_A) {
				return Promise.resolve(pageOf(7, { cursor: "fa" }));
			}
			if (options.project?.[0] === KEY_B) return Promise.resolve(pageOf(8));
			return Promise.resolve(ONE_SESSION);
		});
		renderAppAt("/sessions");
		await filterControl();
		changeProject(KEY_A);
		await showsPrompts(7);
		fireEvent.click(screen.getByRole("button", { name: /load more/i }));
		changeProject(KEY_B);
		await showsPrompts(8);
		changeProject(KEY_A);
		await showsPrompts(7);

		await act(async () => {
			slow.resolve(pageOf(9));
		});

		expect(promptsShown()).toEqual([7]);
	});

	it("loads more at once after a choice changes under a Load more still out", async () => {
		const slow = deferred<ReturnType<typeof pageOf>>();
		mocks.listSessions.mockImplementation((options) => {
			if (options.cursor === "c1") return slow.promise;
			if (options.cursor === "fa") return Promise.resolve(pageOf(10));
			if (options.project?.[0] === KEY_A) {
				return Promise.resolve(pageOf(7, { cursor: "fa" }));
			}
			return Promise.resolve(pageOf(5, { cursor: "c1" }));
		});
		renderAppAt("/sessions");
		await filterControl();
		await showsPrompts(5);
		fireEvent.click(screen.getByRole("button", { name: /load more/i }));
		changeProject(KEY_A);
		await showsPrompts(7);

		fireEvent.click(screen.getByRole("button", { name: /load more/i }));

		await waitFor(() =>
			expect(mocks.listSessions).toHaveBeenLastCalledWith({
				cursor: "fa",
				limit: 200,
				project: [KEY_A],
			}),
		);
	});

	it("offers no Load more while a new choice's first page is out", async () => {
		const reload = deferred<ReturnType<typeof pageOf>>();
		mocks.listSessions.mockImplementation((options) =>
			options.project
				? reload.promise
				: Promise.resolve(pageOf(5, { cursor: "c1" })),
		);
		renderAppAt("/sessions");
		await filterControl();
		await showsPrompts(5);

		changeProject(KEY_A);
		await act(async () => {});

		expect(screen.queryByRole("button", { name: /load more/i })).toBeNull();
		expect(mocks.listSessions).not.toHaveBeenCalledWith(
			expect.objectContaining({ cursor: "c1", project: expect.anything() }),
		);
	});

	// One region, mounted before there is anything to say: a screen reader
	// announces a change inside a region that is already there, and does not
	// reliably announce one that appears with its own text (see LessonsPage).
	describe("announcing the result", () => {
		function result() {
			return screen.getByTestId("sessions-result");
		}

		it("says the count once the answer to this choice has landed", async () => {
			const reload = deferred<ReturnType<typeof pageOf>>();
			mocks.listSessions.mockImplementation((options) =>
				options.project ? reload.promise : Promise.resolve(ONE_SESSION),
			);
			renderAppAt("/sessions");
			await filterControl();
			const region = result();
			expect(region.getAttribute("role")).toBe("status");
			expect(region.textContent).toBe("Showing 1 session");

			changeProject(KEY_A);
			await act(async () => {});
			expect(result()).toBe(region);
			expect(region.textContent).toBe("");

			await act(async () => {
				reload.resolve(pageOf(7));
			});
			expect(result()).toBe(region);
			expect(region.textContent).toBe("Showing 1 session");
		});

		it("names the project when it holds nothing", async () => {
			mocks.listSessions.mockImplementation(async (options) =>
				options.project ? EMPTY : ONE_SESSION,
			);
			renderAppAt("/sessions");
			await filterControl();
			const region = result();

			changeProject(KEY_A);

			await waitFor(() =>
				expect(region.textContent).toBe(`No sessions in ${KEY_A}`),
			);
			expect(result()).toBe(region);
		});
	});

	it("still lists every repository of a session when filtered to one", async () => {
		mocks.listSessions.mockImplementation(async (options) =>
			options.project ? pageOf(7, { keys: [KEY_A, KEY_B] }) : ONE_SESSION,
		);
		renderAppAt("/sessions");
		await filterControl();

		changeProject(KEY_A);

		await showsPrompts(7);
		const repos = screen.getByTestId("session-repos").textContent;
		expect(repos).toContain(KEY_A);
		expect(repos).toContain(KEY_B);
	});

	it("disables the filter and keeps the page working when projects cannot be read", async () => {
		mocks.listProjects.mockRejectedValue(new Error("offline"));
		renderAppAt("/sessions");

		await screen.findByTestId("session-row");
		await waitFor(() => expect(mocks.listProjects).toHaveBeenCalled());
		expect(
			(screen.getByLabelText("Repository") as HTMLSelectElement).disabled,
		).toBe(true);
	});
});

describe("/sessions per plugin", () => {
	// Shaped after a real session from the local event log: the substrate's
	// memory and tool events dwarf everything, historian surfaced results and
	// failed to embed, curator scanned and found nothing, scribe skipped.
	const PER_TYPE = {
		sessions: [
			{
				session_id: "s1",
				machine_id: "m1",
				started_at: "2026-09-16T10:00:00Z",
				ended_at: "2026-09-16T10:09:00Z",
				event_count: 95,
				counts_by_prefix: {
					memory: 19,
					tool: 40,
					historian: 13,
					curator: 4,
					session: 3,
					bursar: 2,
					onlooker: 1,
					scribe: 1,
				},
				counts_by_type: {
					"memory.recalled": 19,
					"tool.file.read": 40,
					"session.start": 1,
					"session.prompt": 1,
					"session.end": 1,
					"historian.retrieval.started": 4,
					"historian.retrieval.complete": 4,
					"historian.retrieval.surfaced": 3,
					"historian.embedder.failed": 2,
					"bursar.session.recorded": 2,
					"onlooker.artifact.ready": 1,
					"curator.scan.started": 2,
					"curator.scan.complete": 2,
					"scribe.distill.skipped": 1,
				},
				counts_by_project: {},
				plugins: [],
				prompts: 1,
				compactions: 0,
			},
		],
		cursor: null,
		has_more: false,
	};

	it("leads with what each plugin produced", async () => {
		mocks.listSessions.mockResolvedValue(PER_TYPE);
		renderAppAt("/sessions");

		const row = await screen.findByTestId("session-row");
		expect(within(row).getByTestId("session-produced").textContent).toBe(
			"Produced: historian 3, bursar 2, onlooker 1.",
		);
	});

	// The sentence the old line could not say: curator ran twice and found
	// nothing, which "4 curator" read as four things done.
	it("names the plugins that ran without producing", async () => {
		mocks.listSessions.mockResolvedValue(PER_TYPE);
		renderAppAt("/sessions");

		const row = await screen.findByTestId("session-row");
		expect(within(row).getByTestId("session-quiet").textContent).toBe(
			"Ran without output: curator. Skipped: scribe.",
		);
	});

	it("says which plugins failed, and how often", async () => {
		mocks.listSessions.mockResolvedValue(PER_TYPE);
		renderAppAt("/sessions");

		const row = await screen.findByTestId("session-row");
		expect(within(row).getByTestId("session-failed").textContent).toMatch(
			/Failed: historian 2×/,
		);
	});

	// The per-plugin view replaces the prefix line rather than sitting under
	// it: the prefix line's "19 memory · 40 tool" is the harness, and leading
	// with it is the problem this view exists to fix.
	it("drops the prefix counts once a session has per-type counts", async () => {
		mocks.listSessions.mockResolvedValue(PER_TYPE);
		renderAppAt("/sessions");

		const row = await screen.findByTestId("session-row");
		expect(within(row).queryByText(/40 tool/)).toBeNull();
		expect(within(row).queryByText(/19 memory/)).toBeNull();
	});

	// A CLI older than 2.12.0 sent prefixes only. Those rows keep the line
	// they had rather than going blank.
	it("keeps the prefix line for a session synced before per-type counts", async () => {
		mocks.listSessions.mockResolvedValue(ONE_SESSION);
		renderAppAt("/sessions");

		const row = await screen.findByTestId("session-row");
		expect(within(row).getByText(/6,311 tool/)).toBeTruthy();
		expect(within(row).queryByTestId("session-produced")).toBeNull();
		expect(within(row).queryByTestId("session-quiet")).toBeNull();
	});

	it("renders no plugin lines for a session in which no plugin ran", async () => {
		mocks.listSessions.mockResolvedValue({
			...PER_TYPE,
			sessions: [
				{
					...PER_TYPE.sessions[0],
					counts_by_type: { "session.start": 1, "tool.file.read": 4 },
				},
			],
		});
		renderAppAt("/sessions");

		const row = await screen.findByTestId("session-row");
		expect(within(row).queryByTestId("session-produced")).toBeNull();
		expect(within(row).queryByTestId("session-quiet")).toBeNull();
		expect(within(row).queryByTestId("session-failed")).toBeNull();
		// Not the prefix line either: the per-type counts are present, and
		// they say no plugin did anything - so the row says that, rather than
		// ending after line one as if something were missing (ONL-196).
		expect(within(row).queryByText(/tool/)).toBeNull();
		expect(within(row).getByTestId("session-no-plugins").textContent).toBe(
			"No plugin activity.",
		);
	});

	// Only per-type counts can say nothing ran. A session synced before them
	// has its prefix line, and no claim about plugins either way.
	it("does not claim no activity for a session synced before per-type counts", async () => {
		mocks.listSessions.mockResolvedValue(ONE_SESSION);
		renderAppAt("/sessions");

		const row = await screen.findByTestId("session-row");
		expect(within(row).queryByTestId("session-no-plugins")).toBeNull();
	});

	it("does not claim no activity when a plugin did something", async () => {
		mocks.listSessions.mockResolvedValue(PER_TYPE);
		renderAppAt("/sessions");

		const row = await screen.findByTestId("session-row");
		expect(within(row).queryByTestId("session-no-plugins")).toBeNull();
	});
});

describe("/sessions titles and title search (ONL-340)", () => {
	const base = { ...ONE_SESSION.sessions[0], subordinate: null };

	/** One session per title, an hour apart on one day, newest first. */
	function titled(
		titles: Array<string | null>,
		extra: { cursor?: string } = {},
	) {
		return {
			sessions: titles.map((title, i) => ({
				...base,
				session_id: `t${i}-${title ?? "none"}`,
				started_at: `2026-09-16T${String(20 - i).padStart(2, "0")}:00:00Z`,
				ended_at: `2026-09-16T${String(20 - i).padStart(2, "0")}:30:00Z`,
				title,
			})),
			cursor: extra.cursor ?? null,
			has_more: extra.cursor !== undefined,
		};
	}

	function deferred<T>() {
		let resolve: (value: T) => void = () => {};
		const promise = new Promise<T>((res) => {
			resolve = res;
		});
		return { promise, resolve };
	}

	const titlesShown = () =>
		screen.queryAllByTestId("session-title").map((el) => el.textContent);

	async function searchBox(): Promise<HTMLInputElement> {
		return (await screen.findByRole("searchbox", {
			name: "Search sessions",
		})) as HTMLInputElement;
	}

	async function search(text: string) {
		const box = await searchBox();
		fireEvent.change(box, { target: { value: text } });
		fireEvent.click(screen.getByRole("button", { name: "Search" }));
	}

	beforeEach(() => {
		mocks.listSessions.mockImplementation(async (options) =>
			options.q
				? titled(["Fix the flaky pool test", "Pool exhaustion in staging"])
				: titled(["Fix the flaky pool test", null, "Write the migration"]),
		);
	});

	it("shows a title as the row's first line, and nothing for a session without one", async () => {
		renderAppAt("/sessions");

		await waitFor(() =>
			expect(titlesShown()).toEqual([
				"Fix the flaky pool test",
				"Write the migration",
			]),
		);
		const rows = screen.getAllByTestId("session-row");
		expect(rows[0].firstElementChild?.getAttribute("data-testid")).toBe(
			"session-title",
		);
		expect(within(rows[1]).queryByTestId("session-title")).toBeNull();
		expect(screen.queryByText(/untitled/i)).toBeNull();
	});

	it("is a real search form, labeled, with a 44px field and a submit button", async () => {
		renderAppAt("/sessions");
		const box = await searchBox();

		const form = screen.getByRole("search");
		expect(form.tagName).toBe("FORM");
		expect(form.contains(box)).toBe(true);
		expect(box.getAttribute("placeholder")).toBe("Search by title");
		expect(box.style.minHeight).toBe("44px");
		expect(box.maxLength).toBe(100);
		const submit = within(form).getByRole("button", { name: "Search" });
		expect(submit.getAttribute("type")).toBe("submit");
		expect(submit.style.minHeight).toBe("44px");
		// No Clear until there is a query to clear.
		expect(within(form).queryByRole("button", { name: "Clear" })).toBeNull();
	});

	it("asks nothing while typing, and searches on submit", async () => {
		renderAppAt("/sessions");
		const box = await searchBox();
		fireEvent.change(box, { target: { value: "pool" } });
		await act(async () => {});
		expect(mocks.listSessions).toHaveBeenCalledTimes(1);

		fireEvent.submit(screen.getByRole("search"));

		await waitFor(() =>
			expect(mocks.listSessions).toHaveBeenLastCalledWith({
				limit: 200,
				q: "pool",
			}),
		);
	});

	it("says what matched: the lead, the status line, the marks and the end", async () => {
		renderAppAt("/sessions");
		await search("pool");

		await waitFor(() =>
			expect(screen.getByTestId("sessions-result").textContent).toBe(
				"2 sessions match “pool”. Searching titles only.",
			),
		);
		expect(screen.getByTestId("sessions-result").getAttribute("role")).toBe(
			"status",
		);
		expect(screen.getByTestId("sessions-headline").textContent).toMatch(
			/^2 sessions from Sep 16 have pool in their title, 1h 0m in all\.$/,
		);
		const marks = screen
			.getAllByTestId("session-title")
			.flatMap((title) =>
				Array.from(title.querySelectorAll("mark")).map((m) => m.textContent),
			);
		expect(marks).toEqual(["pool", "Pool"]);
		expect(
			screen.getByText("That is every match in the last 180 days of history."),
		).toBeTruthy();
		// The shorthand: jsdom doesn't split one holding var() into longhands.
		const box = await searchBox();
		expect(box.style.border).toBe("2px solid var(--teal)");
	});

	it("clears back to every session", async () => {
		renderAppAt("/sessions");
		await search("pool");
		const clear = await screen.findByRole("button", { name: "Clear" });
		expect(clear.style.minHeight).toBe("44px");

		fireEvent.click(clear);

		await waitFor(() =>
			expect(mocks.listSessions).toHaveBeenLastCalledWith({ limit: 200 }),
		);
		expect((await searchBox()).value).toBe("");
		await waitFor(() => expect(titlesShown()).toContain("Write the migration"));
		expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
		expect(screen.queryByText(/every match/)).toBeNull();
	});

	it("treats a blank search as no search", async () => {
		renderAppAt("/sessions");
		await search("   ");
		await act(async () => {});
		expect(mocks.listSessions).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
	});

	it("combines with the repository, and keeps both when loading more", async () => {
		mocks.listSessions.mockImplementation(async (options) =>
			options.q
				? titled(["Fix the flaky pool test"], {
						cursor: options.cursor ? undefined : "q1",
					})
				: titled(["Fix the flaky pool test"]),
		);
		renderAppAt("/sessions");
		await screen.findByLabelText("Repository");
		fireEvent.change(screen.getByLabelText("Repository"), {
			target: { value: KEY_A },
		});
		await search("pool");
		await waitFor(() =>
			expect(mocks.listSessions).toHaveBeenLastCalledWith({
				limit: 200,
				project: [KEY_A],
				q: "pool",
			}),
		);
		await waitFor(() =>
			expect(screen.getByTestId("sessions-result").textContent).toBe(
				"1 session matches “pool”, more to load. Searching titles only.",
			),
		);
		// Not every match yet, so the lead doesn't claim a total.
		expect(screen.getByTestId("sessions-headline").textContent).toMatch(
			/^The most recent 1 session with pool in their title/,
		);
		expect(screen.queryByText(/every match/)).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: /load more/i }));

		await waitFor(() =>
			expect(mocks.listSessions).toHaveBeenLastCalledWith({
				cursor: "q1",
				limit: 200,
				project: [KEY_A],
				q: "pool",
			}),
		);
	});

	it("starts paging over for a new query", async () => {
		mocks.listSessions.mockImplementation(async (options) =>
			options.q === "pool"
				? titled(["Fix the flaky pool test"], { cursor: "p1" })
				: titled(["Fix the flaky pool test", null]),
		);
		renderAppAt("/sessions");
		await search("pool");
		await screen.findByRole("button", { name: /load more/i });

		await search("flaky");

		await waitFor(() =>
			expect(mocks.listSessions).toHaveBeenLastCalledWith({
				limit: 200,
				q: "flaky",
			}),
		);
	});

	it("drops an answer to an earlier query that lands late", async () => {
		const slow = deferred<ReturnType<typeof titled>>();
		mocks.listSessions.mockImplementation((options) => {
			if (options.q === "slow") return slow.promise;
			if (options.q === "fast") return Promise.resolve(titled(["Fast match"]));
			return Promise.resolve(titled(["Fix the flaky pool test"]));
		});
		renderAppAt("/sessions");
		await search("slow");
		await search("fast");
		await waitFor(() => expect(titlesShown()).toEqual(["Fast match"]));

		await act(async () => {
			slow.resolve(titled(["Slow match"]));
		});

		expect(titlesShown()).toEqual(["Fast match"]);
		expect(screen.getByTestId("sessions-result").textContent).toMatch(/“fast”/);
	});

	it("says nothing matched, and that it searched titles only", async () => {
		mocks.listSessions.mockImplementation(async (options) =>
			options.q ? EMPTY : titled(["Fix the flaky pool test"]),
		);
		renderAppAt("/sessions");
		await search("zebra");

		expect(
			await screen.findByRole("heading", { name: "No sessions match “zebra”" }),
		).toBeTruthy();
		expect(screen.getByText(/searched session titles only/)).toBeTruthy();
		expect(screen.queryByTestId("session-row")).toBeNull();
		// The form stays, so the way back is right there.
		expect(screen.getByRole("button", { name: "Clear" })).toBeTruthy();
		expect(screen.getByTestId("sessions-result").textContent).toBe(
			"No sessions match “zebra”. Searching titles only.",
		);
	});

	it("says how to turn titles on when no session has one", async () => {
		mocks.listSessions.mockResolvedValue(ONE_SESSION);
		renderAppAt("/sessions");

		const hint = await screen.findByTestId("titles-off");
		expect(hint.textContent).toBe(
			"Session titles are off. Turn them on with onlooker session-titles on.",
		);
		expect(within(hint).getByText("onlooker session-titles on").tagName).toBe(
			"CODE",
		);
	});

	it("says nothing about titles once any session has one", async () => {
		renderAppAt("/sessions");
		await waitFor(() => expect(titlesShown()).not.toEqual([]));
		expect(screen.queryByTestId("titles-off")).toBeNull();
	});

	it("reports a failed search under the control, and keeps the form", async () => {
		mocks.listSessions.mockImplementation(async (options) => {
			if (options.q) throw new Error("offline");
			return titled(["Fix the flaky pool test"]);
		});
		renderAppAt("/sessions");
		await search("pool");

		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(screen.getByRole("search")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Clear" })).toBeTruthy();
	});
});
