import { render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Session detail's Git section and lead clause (ONL-360).

const mocks = vi.hoisted(() => ({
	getSession: vi.fn(),
	listMachines: vi.fn(),
	listLabels: vi.fn(),
}));

vi.mock("../api/sessionsApi", () => ({ getSession: mocks.getSession }));
vi.mock("../api/machinesApi", () => ({
	MACHINE_ENDPOINTS: { machines: "/api/machines" },
	listMachines: mocks.listMachines,
}));
vi.mock("../api/labelsApi", async () => {
	const actual =
		await vi.importActual<typeof import("../api/labelsApi")>(
			"../api/labelsApi",
		);
	return { ...actual, listLabels: mocks.listLabels };
});

const { default: SessionDetailPage } = await import(
	"../pages/SessionDetailPage"
);
const { labelIdentity } = await import("../api/labelsApi");

const KEY = "aaaaaaaaaaaa";
const BRANCH = "feat/pool-async-driver";

function git(overrides: Record<string, unknown> = {}) {
	return {
		project_key: KEY,
		project_machine_id: null,
		branch: BRANCH,
		commits_during: 3,
		ahead_of_default: 11,
		...overrides,
	};
}

function other(id: string, day: number, commits: number | null) {
	return {
		machine_id: "m1",
		session_id: id,
		started_at: `2026-11-${day}T09:00:00.000Z`,
		ended_at: `2026-11-${day}T09:40:00.000Z`,
		title: `Work on day ${day}`,
		commits_during: commits,
	};
}

function session(overrides: Record<string, unknown> = {}) {
	return {
		machine_id: "m1",
		session_id: "s1",
		started_at: "2026-11-19T14:04:00.000Z",
		ended_at: "2026-11-19T14:42:00.000Z",
		event_count: 40,
		prompts: 6,
		compactions: 0,
		subordinate: false,
		plugins: [],
		counts_by_prefix: { tool: 40 },
		counts_by_type: {},
		counts_by_project: { [KEY]: { basis: "remote", event_count: 40 } },
		title: null,
		git: git(),
		branch_status: {
			state: "merged",
			merged_at: "2026-11-20T12:00:00.000Z",
			checked_at: "2026-11-21T12:00:00.000Z",
		},
		branch_sessions: {
			sessions: [
				other("s0", 16, 2),
				{ ...other("s1", 19, 3), title: "Move the pool" },
				other("s2", 20, null),
			],
			total: 3,
			minutes: 200,
			commits: 12,
		},
		...overrides,
	};
}

function renderWith(overrides: Record<string, unknown> = {}) {
	mocks.getSession.mockResolvedValue({
		session: session(overrides),
		earlier: null,
		later: null,
	});
	return render(
		<MemoryRouter initialEntries={["/sessions/m1/s1"]}>
			<Routes>
				<Route
					path="/sessions/:machineId/:sessionId"
					element={<SessionDetailPage />}
				/>
			</Routes>
		</MemoryRouter>,
	);
}

/** The Git section's row labels, in order. */
const rowLabels = (section: HTMLElement) =>
	within(section)
		.getAllByRole("term")
		.map((dt) => dt.textContent);

beforeEach(() => {
	for (const mock of Object.values(mocks)) mock.mockReset();
	mocks.listMachines.mockResolvedValue({ machines: [] });
	mocks.listLabels.mockResolvedValue(
		new Map([[labelIdentity(KEY, null), "api-server"]]),
	);
});

describe("Session detail's git context", () => {
	it("ends the lead with the branch and the commits made", async () => {
		renderWith();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toMatch(
			/ It ended on feat\/pool-async-driver after 3 new commits\.$/,
		);
	});

	it("drops the commits clause when they couldn't be counted, and shows commits ahead instead", async () => {
		renderWith({ git: git({ commits_during: null }) });
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toMatch(/ It ended on feat\/pool-async-driver\.$/);
		const section = screen.getByTestId("session-git");
		expect(rowLabels(section)).toEqual([
			"Branch",
			"Commits ahead of main",
			"Since then",
		]);
	});

	it("shows every row with data: branch, commits, ahead, and since then", async () => {
		renderWith();
		const section = await screen.findByTestId("session-git");
		expect(rowLabels(section)).toEqual([
			"Branch",
			"Commits made in this session",
			"Commits ahead of main",
			"Since then",
		]);
		const branch = within(section).getByRole("link", { name: BRANCH });
		expect(branch.getAttribute("href")).toBe(`/projects/${KEY}`);
		expect(within(section).getByTestId("branch-badge").textContent).toBe(
			"Merged Fri 20 Nov",
		);
	});

	it("hides a row whose value is null rather than showing 0", async () => {
		renderWith({
			git: git({ commits_during: null, ahead_of_default: null }),
		});
		const section = await screen.findByTestId("session-git");
		expect(rowLabels(section)).toEqual(["Branch", "Since then"]);
		expect(section.textContent).not.toMatch(/\b0\b/);
	});

	it("says unknown, not open, when no machine has checked the branch", async () => {
		renderWith({
			branch_status: { state: "unknown", merged_at: null, checked_at: null },
		});
		const section = await screen.findByTestId("session-git");
		expect(within(section).getByTestId("branch-badge").textContent).toBe(
			"Unknown",
		);
	});

	it("names a branch gone from the repository without calling it merged", async () => {
		renderWith({
			branch_status: {
				state: "deleted",
				merged_at: null,
				checked_at: "2026-11-21T12:00:00.000Z",
			},
		});
		const section = await screen.findByTestId("session-git");
		expect(within(section).getByTestId("branch-badge").textContent).toBe(
			"Deleted, not found on main",
		);
	});

	it("lists every session on the branch with this one marked, the rest linked", async () => {
		renderWith();
		const list = await screen.findByTestId("session-git-branch");
		expect(list.textContent).toContain(
			"All 3 sessions on this branch, 12 commits, 3h 20m.",
		);
		const items = within(list).getAllByRole("listitem");
		expect(items).toHaveLength(3);
		expect(items[1].getAttribute("aria-current")).toBe("page");
		expect(items[1].textContent).toContain("This session");
		expect(within(items[1]).queryByRole("link")).toBeNull();
		expect(
			within(items[0]).getByRole("link", { name: "Work on day 16" }),
		).toBeTruthy();
		// A session whose own commits couldn't be counted says nothing of them.
		expect(items[2].textContent).not.toMatch(/commit/);
		expect(
			within(list).getByRole("link", { name: "See the branch in api-server" }),
		).toBeTruthy();
	});

	it("says what would add branches, and nothing more, when git context is off", async () => {
		renderWith({ git: null, branch_status: null, branch_sessions: null });
		const off = await screen.findByTestId("session-git-off");
		expect(off.textContent).toBe(
			"Branches need git context. Turn it on with onlooker git-context on.",
		);
		expect(screen.queryByTestId("session-git")).toBeNull();
		expect(
			(await screen.findByTestId("session-headline")).textContent,
		).not.toMatch(/ended on/);
	});

	it("never puts a commit hash in the page", async () => {
		const { container } = renderWith();
		await screen.findByTestId("session-git");
		expect(container.innerHTML.split(KEY).join("")).not.toMatch(
			/[0-9a-f]{12,40}/,
		);
	});
});
