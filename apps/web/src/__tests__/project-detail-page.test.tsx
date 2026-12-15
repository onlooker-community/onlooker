import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	listProjects: vi.fn(),
	listLabels: vi.fn(),
	setLabel: vi.fn(),
	listMachines: vi.fn(),
	listSessions: vi.fn(),
	listLessons: vi.fn(),
	getTimeline: vi.fn(),
}));

vi.mock("../api/projectsApi", () => ({
	PROJECT_ENDPOINTS: { projects: "/api/projects" },
	TIMELINE_PERIODS: [7, 30, 180],
	listProjects: mocks.listProjects,
	getTimeline: mocks.getTimeline,
}));
vi.mock("../api/labelsApi", async () => {
	const actual =
		await vi.importActual<typeof import("../api/labelsApi")>(
			"../api/labelsApi",
		);
	return { ...actual, listLabels: mocks.listLabels, setLabel: mocks.setLabel };
});
vi.mock("../api/machinesApi", () => ({
	MACHINE_ENDPOINTS: { machines: "/api/machines" },
	listMachines: mocks.listMachines,
}));
vi.mock("../api/sessionsApi", () => ({
	listSessions: mocks.listSessions,
}));
vi.mock("../api/lessonsApi", () => ({
	LESSON_ENDPOINTS: { lessons: "/api/lessons", activity: "/api/activity" },
	listLessons: mocks.listLessons,
}));

const { default: ProjectDetailPage } = await import(
	"../pages/ProjectDetailPage"
);
const { labelIdentity } = await import("../api/labelsApi");

const KEY = "a1b2c3d4e5f6";

const LAPTOP = {
	id: "m1",
	name: "work laptop",
	created_at: "2026-08-01T10:00:00.000Z",
	last_used_at: "2026-08-20T09:30:00.000Z",
	revoked_at: null,
	removed_at: null,
};

function project(overrides: Record<string, unknown> = {}) {
	return {
		project_key: KEY,
		basis: "remote",
		machine_id: null,
		sessions: 3,
		events: 120,
		last_seen_at: "2026-08-20T09:30:00.000Z",
		...overrides,
	};
}

function session(id: string) {
	return {
		machine_id: "m1",
		session_id: id,
		started_at: "2026-08-20T09:00:00.000Z",
		ended_at: "2026-08-20T09:38:00.000Z",
		prompts: 6,
		compactions: 0,
		subordinate: null,
		counts_by_prefix: {},
		counts_by_type: {},
		counts_by_project: {},
	};
}

function lesson(id: string, claim: string, status = "active") {
	return { id, claim, status };
}

/** What the API answers a project with no git context: today's page. */
function emptyTimeline(days = 30) {
	return {
		days,
		tz: "UTC",
		totals: {
			sessions: 3,
			minutes: 90,
			sessions_with_git: 0,
			commits: null,
			commits_complete: true,
			branches_merged: 0,
			branches_open: 0,
			merged_sessions: 0,
			merged_commits: null,
		},
		weeks: [],
		main: null,
	};
}

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

function link(id: string, startedDaysAgo: number) {
	return {
		machine_id: "m1",
		session_id: id,
		started_at: daysAgo(startedDaysAgo),
		ended_at: daysAgo(startedDaysAgo - 0.02),
		commits_during: null,
	};
}

function branch(overrides: Record<string, unknown> = {}) {
	return {
		branch: "feat/pool-async-driver",
		state: "merged",
		merged_at: daysAgo(1),
		checked_at: daysAgo(0),
		first_at: daysAgo(4),
		last_at: daysAgo(2),
		session_count: 5,
		minutes: 200,
		commits: 12,
		sessions: [link("b1", 2), link("b2", 4)],
		...overrides,
	};
}

/** Three merged branches, one open and stale, and two sessions on main. */
function gitTimeline() {
	return {
		days: 30,
		tz: "UTC",
		totals: {
			sessions: 15,
			minutes: 530,
			sessions_with_git: 13,
			commits: 33,
			commits_complete: true,
			branches_merged: 3,
			branches_open: 1,
			merged_sessions: 11,
			merged_commits: 25,
		},
		weeks: [
			{
				week: "2026-11-16",
				branches: [
					branch(),
					branch({ branch: "fix/session-sync-flaky", commits: 4 }),
				],
			},
			{
				week: "2026-11-09",
				branches: [
					branch({ branch: "feat/plugin-loader", commits: 9 }),
					branch({
						branch: "chore/migration-cleanup",
						state: "open",
						merged_at: null,
						last_at: daysAgo(12),
						commits: 6,
					}),
					branch({
						branch: "spike/gone",
						state: "deleted",
						merged_at: null,
						commits: null,
					}),
					branch({
						branch: "wip/unchecked",
						state: "unknown",
						merged_at: null,
						checked_at: null,
					}),
				],
			},
		],
		main: {
			branch: "main",
			session_count: 2,
			minutes: 40,
			commits: null,
			sessions: [link("m1", 3), link("m2", 5)],
		},
	};
}

function renderAt(path: string) {
	return render(
		<MemoryRouter initialEntries={[path]}>
			<Routes>
				<Route path="/projects/:key" element={<ProjectDetailPage />} />
			</Routes>
		</MemoryRouter>,
	);
}

beforeEach(() => {
	for (const mock of Object.values(mocks)) mock.mockReset();
	mocks.listProjects.mockResolvedValue({ projects: [project()] });
	mocks.listLabels.mockResolvedValue(new Map());
	mocks.listMachines.mockResolvedValue({ machines: [LAPTOP] });
	mocks.listSessions.mockResolvedValue({
		sessions: [session("s1")],
		cursor: null,
		has_more: false,
	});
	mocks.listLessons.mockResolvedValue({
		lessons: [lesson("l1", "Run the linter before committing")],
		cursor: null,
		has_more: false,
	});
	mocks.getTimeline.mockResolvedValue(emptyTimeline());
});

describe("ProjectDetailPage's timeline (ONL-360)", () => {
	it("leads with what shipped, with the caveat under it", async () => {
		mocks.listLabels.mockResolvedValue(
			new Map([[labelIdentity(KEY, null), "api-server"]]),
		);
		mocks.getTimeline.mockResolvedValue(gitTimeline());
		renderAt(`/projects/${KEY}`);

		await screen.findByTestId("project-timeline");
		const lead = screen.getByTestId("project-headline");
		expect(lead.textContent).toBe(
			"api-server shipped 3 branches in the last 30 days. They took 11 sessions and 25 commits, and 1 more branch is still open.",
		);
		expect(screen.getByTestId("merged-caveat").textContent).toMatch(
			/can’t be told apart from work that shipped some other way/,
		);
		const band = screen.getByTestId("stat-band");
		for (const word of ["15", "8h 50m", "33", "branches merged"]) {
			expect(band.textContent).toContain(word);
		}
	});

	it("leaves the commits out of the lead when no merged branch could count them", async () => {
		const timeline = gitTimeline();
		timeline.totals.merged_commits = null as unknown as number;
		timeline.totals.commits = null as unknown as number;
		mocks.getTimeline.mockResolvedValue(timeline);
		renderAt(`/projects/${KEY}`);

		await screen.findByTestId("project-timeline");
		const lead = screen.getByTestId("project-headline");
		expect(lead.textContent).toMatch(/shipped 3 branches/);
		expect(lead.textContent).not.toMatch(/commit/);
		expect(screen.getByTestId("stat-band").textContent).not.toMatch(/commit/);
	});

	it("groups branches under week headings, each with its plate, badge and sessions", async () => {
		mocks.getTimeline.mockResolvedValue(gitTimeline());
		renderAt(`/projects/${KEY}`);

		const timeline = await screen.findByTestId("project-timeline");
		const headings = within(timeline)
			.getAllByRole("heading", { level: 3 })
			.map((h) => h.textContent);
		expect(headings).toEqual([
			"Week of 16 November",
			"Week of 9 November",
			"Straight on main",
		]);
		const articles = within(timeline).getAllByTestId("timeline-branch");
		expect(articles).toHaveLength(6);
		const first = articles[0];
		expect(within(first).getByRole("heading", { level: 4 }).textContent).toBe(
			"feat/pool-async-driver",
		);
		expect(within(first).getByTestId("branch-badge").textContent).toMatch(
			/^Merged /,
		);
		expect(first.textContent).toContain(
			"5 sessions, 12 commits, 3h 20m with an agent.",
		);
		const chips = within(first).getAllByRole("link");
		expect(chips.map((a) => a.getAttribute("href"))).toEqual([
			"/sessions/m1/b2",
			"/sessions/m1/b1",
		]);
	});

	it("tells each state apart by its words and plate", async () => {
		mocks.getTimeline.mockResolvedValue(gitTimeline());
		renderAt(`/projects/${KEY}`);

		const timeline = await screen.findByTestId("project-timeline");
		const badges = within(timeline)
			.getAllByTestId("branch-badge")
			.map((b) => b.textContent);
		expect(badges.slice(3)).toEqual([
			"Open",
			"Deleted, not found on main",
			"Unknown",
		]);
		const glyphs = Array.from(timeline.querySelectorAll("[data-state]")).map(
			(p) => p.textContent,
		);
		expect(new Set(glyphs).size).toBe(4);
		// A branch without a count reads without one, not as 0 commits.
		expect(
			within(timeline).getAllByTestId("timeline-branch")[4].textContent,
		).not.toMatch(/commit/);
	});

	it("says when an open branch has had no session for ten days", async () => {
		mocks.getTimeline.mockResolvedValue(gitTimeline());
		renderAt(`/projects/${KEY}`);

		const stale = await screen.findAllByTestId("branch-stale");
		expect(stale).toHaveLength(1);
		expect(stale[0].textContent).toBe(
			"Not merged, and no session on it for 10 days.",
		);
	});

	it("sets the default branch apart, with no count it can't stand behind", async () => {
		mocks.getTimeline.mockResolvedValue(gitTimeline());
		renderAt(`/projects/${KEY}`);

		const main = await screen.findByTestId("timeline-main");
		expect(main.textContent).toContain("2 sessions, 40m with an agent.");
		expect(main.textContent).not.toMatch(/commit/);
		expect(within(main).getAllByRole("link")).toHaveLength(2);
	});

	it("asks again for the period and machine chosen", async () => {
		mocks.getTimeline.mockResolvedValue(gitTimeline());
		renderAt(`/projects/${KEY}`);
		await screen.findByTestId("project-timeline");

		fireEvent.change(screen.getByLabelText("Period"), {
			target: { value: "7" },
		});
		await waitFor(() =>
			expect(mocks.getTimeline).toHaveBeenLastCalledWith(KEY, {
				days: 7,
				tz: expect.any(String),
				machine: null,
			}),
		);
		fireEvent.change(await screen.findByLabelText("Machine"), {
			target: { value: "m1" },
		});
		await waitFor(() =>
			expect(mocks.getTimeline).toHaveBeenLastCalledWith(KEY, {
				days: 7,
				tz: expect.any(String),
				machine: "m1",
			}),
		);
	});

	it("keeps today's page, with one line about git context, when there's no git data", async () => {
		renderAt(`/projects/${KEY}`);

		const lead = await screen.findByTestId("project-headline");
		expect(lead.textContent).toContain("every machine");
		const off = await screen.findByTestId("git-context-off");
		expect(off.textContent).toBe(
			"Branches need git context. Turn it on with onlooker git-context on.",
		);
		expect(screen.queryByTestId("project-timeline")).toBeNull();
		expect(screen.queryByLabelText("Period")).toBeNull();
	});

	it("keeps today's page and says so when the timeline can't be read", async () => {
		mocks.getTimeline.mockRejectedValue(new Error("The API is down."));
		renderAt(`/projects/${KEY}`);

		expect(
			(await screen.findByTestId("project-headline")).textContent,
		).toContain("every machine");
		expect((await screen.findByRole("alert")).textContent).toBe(
			"The API is down.",
		);
		expect(screen.queryByTestId("git-context-off")).toBeNull();
	});

	it("never puts a commit hash in the page", async () => {
		mocks.getTimeline.mockResolvedValue(gitTimeline());
		const { container } = renderAt(`/projects/${KEY}`);
		await screen.findByTestId("project-timeline");
		// The project key is 12 hex too, and is the page's own subject.
		expect(container.innerHTML.split(KEY).join("")).not.toMatch(
			/[0-9a-f]{12,40}/,
		);
	});
});

describe("ProjectDetailPage", () => {
	it("opens with a sentence about the project", async () => {
		renderAt(`/projects/${KEY}`);

		const lead = await screen.findByTestId("project-headline");
		expect(lead.textContent).toContain("every machine");
		expect(lead.textContent).toContain("3 sessions");
		expect(lead.textContent).toContain("120 events");
	});

	it("asks for this project's sessions and lessons only", async () => {
		renderAt(`/projects/${KEY}`);

		await screen.findByTestId("project-headline");
		expect(mocks.listSessions).toHaveBeenCalledWith({
			limit: 8,
			project: [KEY],
		});
		expect(mocks.listLessons).toHaveBeenCalledWith({
			limit: 8,
			project: [KEY],
		});
	});

	it("scopes a root key's sessions to its machine", async () => {
		mocks.listProjects.mockResolvedValue({
			projects: [project({ basis: "root", machine_id: "m1" })],
		});
		renderAt(`/projects/${KEY}?machine=m1`);

		const lead = await screen.findByTestId("project-headline");
		expect(lead.textContent).toContain("work laptop only");
		expect(mocks.listSessions).toHaveBeenCalledWith({
			limit: 8,
			project: [`m1:${KEY}`],
		});
	});

	it("lists recent sessions and lessons, each linking onward", async () => {
		renderAt(`/projects/${KEY}`);

		const sessions = await screen.findByTestId("project-sessions");
		expect(within(sessions).getAllByRole("listitem")).toHaveLength(1);
		expect(within(sessions).getByText(/38m · 6 prompts/)).toBeTruthy();

		const lessons = await screen.findByTestId("project-lessons");
		const link = within(lessons).getByRole("link", {
			name: "Run the linter before committing",
		});
		expect(link.getAttribute("href")).toBe("/lessons/l1");
	});

	it("says so when nothing has reported yet", async () => {
		mocks.listSessions.mockResolvedValue({
			sessions: [],
			cursor: null,
			has_more: false,
		});
		mocks.listLessons.mockResolvedValue({
			lessons: [],
			cursor: null,
			has_more: false,
		});
		renderAt(`/projects/${KEY}`);

		expect(
			await screen.findByText("No sessions have reported this project yet."),
		).toBeTruthy();
		expect(
			await screen.findByText("No lessons apply to this project yet."),
		).toBeTruthy();
	});

	it("keeps the page when the lessons cannot be read", async () => {
		mocks.listLessons.mockRejectedValue(new Error("offline"));
		renderAt(`/projects/${KEY}`);

		await screen.findByTestId("project-headline");
		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(screen.getByTestId("project-sessions")).toBeTruthy();
	});

	it("shows a name over its key", async () => {
		mocks.listLabels.mockResolvedValue(
			new Map([[labelIdentity(KEY, null), "api-server"]]),
		);
		renderAt(`/projects/${KEY}`);

		expect(await screen.findByText("api-server")).toBeTruthy();
		expect(screen.getByText(KEY)).toBeTruthy();
	});

	it("renames the project in place", async () => {
		mocks.setLabel.mockResolvedValue("api-server");
		renderAt(`/projects/${KEY}`);

		fireEvent.click(
			await screen.findByRole("button", { name: `Rename repository ${KEY}` }),
		);
		fireEvent.change(screen.getByRole("textbox", { name: `Name for ${KEY}` }), {
			target: { value: "api-server" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save" }));

		await waitFor(() => expect(screen.getByText("api-server")).toBeTruthy());
		expect(mocks.setLabel).toHaveBeenCalledWith(KEY, null, "api-server");
	});

	it("says so for a key that never reported", async () => {
		mocks.listProjects.mockResolvedValue({ projects: [] });
		renderAt(`/projects/${KEY}`);

		expect(await screen.findByText("No such project")).toBeTruthy();
		expect(screen.getByRole("link", { name: /all projects/i })).toBeTruthy();
	});

	it("says so when the projects cannot be loaded", async () => {
		mocks.listProjects.mockRejectedValue(new Error("offline"));
		renderAt(`/projects/${KEY}`);

		expect(await screen.findByText("Could not load this project")).toBeTruthy();
	});
});
