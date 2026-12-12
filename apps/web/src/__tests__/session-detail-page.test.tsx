import { AuthApiError } from "@onlooker/auth-react";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

const LAPTOP = {
	id: "m1",
	name: "work laptop",
	created_at: "2026-08-01T10:00:00.000Z",
	last_used_at: "2026-08-20T09:30:00.000Z",
	revoked_at: null,
	removed_at: null,
};

function session(overrides: Record<string, unknown> = {}) {
	return {
		machine_id: "m1",
		session_id: "s1",
		started_at: "2026-08-20T09:00:00.000Z",
		ended_at: "2026-08-20T09:38:00.000Z",
		event_count: 152,
		prompts: 6,
		compactions: 1,
		subordinate: false,
		plugins: ["historian", "lineage"],
		counts_by_prefix: { tool: 112, historian: 3, lineage: 6, session: 3 },
		counts_by_type: {
			"historian.retrieval.surfaced": 1,
			"historian.embedder.failed": 2,
			"lineage.change.recorded": 6,
			"tool.file.read": 112,
		},
		counts_by_project: {
			aaaaaaaaaaaa: { basis: "remote", event_count: 41 },
			bbbbbbbbbbbb: { basis: "root", event_count: 6 },
		},
		...overrides,
	};
}

const EARLIER = {
	machine_id: "m1",
	session_id: "s0",
	started_at: "2026-08-19T11:20:00.000Z",
	ended_at: "2026-08-19T12:32:00.000Z",
};

function renderAt(path = "/sessions/m1/s1") {
	return render(
		<MemoryRouter initialEntries={[path]}>
			<Routes>
				<Route
					path="/sessions/:machineId/:sessionId"
					element={<SessionDetailPage />}
				/>
			</Routes>
		</MemoryRouter>,
	);
}

beforeEach(() => {
	for (const mock of Object.values(mocks)) mock.mockReset();
	mocks.listMachines.mockResolvedValue({ machines: [LAPTOP] });
	mocks.listLabels.mockResolvedValue(new Map());
	mocks.getSession.mockResolvedValue({
		session: session(),
		earlier: EARLIER,
		later: null,
	});
});

describe("SessionDetailPage", () => {
	it("asks for the session in the route", async () => {
		renderAt("/sessions/m1/s1");
		await screen.findByTestId("session-headline");
		expect(mocks.getSession).toHaveBeenCalledWith("m1", "s1");
	});

	it("opens with what the session did", async () => {
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toBe(
			"This session ran 38m and took 6 prompts. Plugins produced output 7 times, and historian failed twice.",
		);
	});

	it("names the machine and marks a spawned session", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ subordinate: true }),
			earlier: null,
			later: null,
		});
		renderAt();
		const header = await screen.findByTestId("session-header");
		expect(header.textContent).toContain("work laptop");
		expect(header.textContent).toContain("Spawned");
	});

	// ONL-340.
	it("leads with the session's title above the date", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ title: "Fix the flaky pool test" }),
			earlier: null,
			later: null,
		});
		renderAt();
		const title = await screen.findByTestId("session-title");
		expect(title.textContent).toBe("Fix the flaky pool test");
		const header = screen.getByTestId("session-header");
		expect(
			title.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});

	it("shows no title line, and no placeholder, for a session without one", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ title: null }),
			earlier: null,
			later: null,
		});
		renderAt();
		await screen.findByTestId("session-header");
		expect(screen.queryByTestId("session-title")).toBeNull();
		expect(screen.queryByText(/untitled/i)).toBeNull();
	});

	it("says a running session has been running", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ ended_at: null }),
			earlier: null,
			later: null,
		});
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toMatch(/^This session has been running /);
	});

	it("leaves out the output and failure clauses when there are none", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ counts_by_type: { "tool.file.read": 9 } }),
			earlier: null,
			later: null,
		});
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toBe("This session ran 38m and took 6 prompts.");
		expect(screen.queryByTestId("session-worth-a-look")).toBeNull();
	});

	it("joins a failure to the prompts when there was no output", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({
				counts_by_type: { "historian.embedder.failed": 2 },
			}),
			earlier: null,
			later: null,
		});
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toBe(
			"This session ran 38m and took 6 prompts, and historian failed twice.",
		);
	});

	it("counts plugins when more than one failed", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({
				counts_by_type: {
					"historian.embedder.failed": 2,
					"governor.ledger.write_failed": 1,
				},
			}),
			earlier: null,
			later: null,
		});
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toContain("2 plugins failed");
		const worth = await screen.findByTestId("session-worth-a-look");
		expect(worth.textContent).toContain("historian failed twice");
		expect(worth.textContent).toContain("governor failed once");
	});

	it("lists what each plugin did", async () => {
		renderAt();
		const plugins = await screen.findByTestId("session-plugins");
		expect(plugins.textContent).toContain("lineage");
		expect(plugins.textContent).toContain("Produced output");
		expect(plugins.textContent).toContain("Failed 2×");
	});

	it("says when a session was synced before plugin activity was recorded", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ counts_by_type: {} }),
			earlier: null,
			later: null,
		});
		renderAt();
		const plugins = await screen.findByTestId("session-plugins");
		expect(plugins.textContent).toContain(
			"This session was synced before plugin activity was recorded",
		);
	});

	it("says when no plugin reported anything", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ counts_by_type: { "tool.file.read": 9 } }),
			earlier: null,
			later: null,
		});
		renderAt();
		const plugins = await screen.findByTestId("session-plugins");
		expect(plugins.textContent).toContain(
			"No plugin reported anything in this session.",
		);
	});

	it("draws events by kind", async () => {
		renderAt();
		const kinds = await screen.findByTestId("session-kinds");
		expect(kinds.textContent).toContain("tool");
		expect(kinds.textContent).toContain("112");
	});

	it("links each repository to its project page with its share", async () => {
		renderAt();
		const repos = await screen.findByTestId("session-repos");
		expect(repos.textContent).toContain("87%");
		const links = repos.querySelectorAll("a");
		expect(links[0].getAttribute("href")).toBe("/projects/aaaaaaaaaaaa");
		expect(links[1].getAttribute("href")).toBe(
			"/projects/bbbbbbbbbbbb?machine=m1",
		);
	});

	it("hides Repositories when the session carried no key", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ counts_by_project: {} }),
			earlier: null,
			later: null,
		});
		renderAt();
		await screen.findByTestId("session-headline");
		expect(screen.queryByTestId("session-repos")).toBeNull();
	});

	it("links to the earlier session and draws no later one", async () => {
		renderAt();
		const earlier = await screen.findByTestId("session-earlier");
		expect(earlier.getAttribute("href")).toBe("/sessions/m1/s0");
		expect(earlier.textContent).toContain("1h 12m");
		expect(screen.queryByTestId("session-later")).toBeNull();
	});

	it("says a running neighbor is still running, as its row does", async () => {
		mocks.getSession.mockResolvedValue({
			session: session(),
			earlier: null,
			later: { ...EARLIER, session_id: "s2", ended_at: null },
		});
		renderAt();
		const later = await screen.findByTestId("session-later");
		expect(later.textContent).toContain("Still running");
	});

	it("says a session it can't find isn't in the feed", async () => {
		mocks.getSession.mockRejectedValue(
			new AuthApiError(404, "not_found", "No such session"),
		);
		renderAt();
		expect(
			await screen.findByText("This session isn't in your feed."),
		).toBeTruthy();
	});

	it("says a failed read failed, rather than drawing an empty page", async () => {
		mocks.getSession.mockRejectedValue(new Error("network down"));
		renderAt();
		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(screen.queryByTestId("session-headline")).toBeNull();
	});

	it("still renders when the machines read fails", async () => {
		mocks.listMachines.mockRejectedValue(new Error("nope"));
		renderAt();
		const header = await screen.findByTestId("session-header");
		expect(header.textContent).toContain("one machine");
	});

	it("leaves the machine out of the header while it is still being read", async () => {
		mocks.listMachines.mockReturnValue(new Promise(() => {}));
		renderAt();
		const header = await screen.findByTestId("session-header");
		expect(header.textContent).not.toContain("one machine");
		expect(header.textContent).not.toMatch(/· $/);
	});
});
