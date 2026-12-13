import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The three reads are the seams, matching machines-page.test.tsx. labelIdentity
// stays real: the page's lookup and this file's expectations must agree on it.
const mocks = vi.hoisted(() => ({
	listProjects: vi.fn(),
	listLabels: vi.fn(),
	setLabel: vi.fn(),
	listMachines: vi.fn(),
}));

vi.mock("../api/projectsApi", () => ({
	PROJECT_ENDPOINTS: { projects: "/api/projects" },
	listProjects: mocks.listProjects,
}));

vi.mock("../api/labelsApi", async () => {
	const actual =
		await vi.importActual<typeof import("../api/labelsApi")>(
			"../api/labelsApi",
		);
	return {
		...actual,
		listLabels: mocks.listLabels,
		setLabel: mocks.setLabel,
	};
});

vi.mock("../api/machinesApi", () => ({
	MACHINE_ENDPOINTS: { machines: "/api/machines" },
	listMachines: mocks.listMachines,
}));

const { default: ProjectsPage } = await import("../pages/ProjectsPage");
const { labelIdentity } = await import("../api/labelsApi");

const KEY_A = "a1b2c3d4e5f6";
const KEY_B = "0f1e2d3c4b5a";

const LAPTOP = {
	id: "m1",
	name: "work laptop",
	created_at: "2026-08-01T10:00:00.000Z",
	last_used_at: "2026-08-20T09:30:00.000Z",
	revoked_at: null,
	removed_at: null,
};
// Deleted from the Machines page, but the list still returns it, and its root
// keys still need a name.
const REMOVED = {
	...LAPTOP,
	id: "m2",
	name: "old desktop",
	removed_at: "2026-08-25T10:00:00.000Z",
};

function project(overrides: Record<string, unknown> = {}) {
	return {
		project_key: KEY_A,
		basis: "remote",
		machine_id: null,
		sessions: 3,
		events: 120,
		last_seen_at: "2026-08-20T09:30:00.000Z",
		sessions_with_usage: 0,
		cost: null,
		cost_has_unpriced: false,
		...overrides,
	};
}

/** The project rows, past the table's header row. */
function rows() {
	return screen.getAllByRole("row").slice(1);
}

async function findRows() {
	return (await screen.findAllByRole("row")).slice(1);
}

beforeEach(() => {
	mocks.listProjects.mockReset();
	mocks.listLabels.mockReset();
	mocks.setLabel.mockReset();
	mocks.listMachines.mockReset();
	mocks.listProjects.mockResolvedValue({ projects: [project()] });
	mocks.listLabels.mockResolvedValue(new Map());
	mocks.listMachines.mockResolvedValue({ machines: [LAPTOP, REMOVED] });
});

describe("ProjectsPage", () => {
	it("shows an unnamed key with its sessions, events and last seen", async () => {
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		const [row] = await findRows();
		expect(within(row).getByText(KEY_A)).toBeTruthy();
		expect(within(row).getByRole("cell", { name: "3" })).toBeTruthy();
		expect(within(row).getByRole("cell", { name: "120" })).toBeTruthy();
		expect(row.querySelector("time")).toBeTruthy();
	});

	it("opens with a sentence totalling the projects and sessions", async () => {
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		const lead = await screen.findByTestId("projects-headline");
		expect(lead.textContent).toBe(
			"Your machines have reported 1 project and 3 sessions in all.",
		);
	});

	it("links each name to the project's own page", async () => {
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		const [row] = await findRows();
		expect(
			within(row).getByRole("link", { name: KEY_A }).getAttribute("href"),
		).toBe(`/projects/${KEY_A}`);
	});

	it("gives each measure its own column", async () => {
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		await findRows();
		expect(
			screen.getAllByRole("columnheader").map((th) => th.textContent),
		).toEqual([
			"Project",
			"Seen on",
			"Sessions",
			"Events",
			"Last seen",
			"Estimated cost",
		]);
		expect(within(rows()[0]).getAllByRole("cell")).toHaveLength(6);
	});

	// ONL-343: a project with no usage on record costs nothing known, not $0.
	it("shows an estimated cost only for usage on record", async () => {
		mocks.listProjects.mockResolvedValue({
			projects: [
				project({ cost: 29.4, sessions_with_usage: 3 }),
				project({ project_key: KEY_B, cost: null }),
			],
		});
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		await findRows();
		const costs = rows().map(
			(row) => within(row).getAllByRole("cell")[5].textContent,
		);
		expect(costs).toEqual(["$29.40", "—"]);
		expect(document.body.textContent).not.toContain("$0.00");
	});

	it("marks a project never seen in a session", async () => {
		mocks.listProjects.mockResolvedValue({
			projects: [project({ sessions: 0, events: 0, last_seen_at: null })],
		});
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		const [row] = await findRows();
		// Last seen, the fifth column; the cost after it is a dash too.
		expect(within(row).getAllByRole("cell")[4].textContent).toBe("—");
		expect(row.querySelector("time")).toBeNull();
	});

	it("shows a named key under its name, with the key still visible", async () => {
		mocks.listLabels.mockResolvedValue(
			new Map([[labelIdentity(KEY_A, null), "onlooker"]]),
		);
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		const [row] = await findRows();
		expect(within(row).getByText("onlooker")).toBeTruthy();
		expect(within(row).getByText(KEY_A)).toBeTruthy();
	});

	it("lists two keys that share a name as two rows", async () => {
		mocks.listProjects.mockResolvedValue({
			projects: [project(), project({ project_key: KEY_B })],
		});
		mocks.listLabels.mockResolvedValue(
			new Map([
				[labelIdentity(KEY_A, null), "onlooker"],
				[labelIdentity(KEY_B, null), "onlooker"],
			]),
		);
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		await findRows();
		expect(rows()).toHaveLength(2);
		expect(screen.getAllByText("onlooker")).toHaveLength(2);
	});

	it("says a remote key is on every machine and a root key on one", async () => {
		mocks.listProjects.mockResolvedValue({
			projects: [
				project(),
				project({ project_key: KEY_B, basis: "root", machine_id: "m1" }),
			],
		});
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		const [remote, root] = await findRows();
		expect(within(remote).getByText("Every machine")).toBeTruthy();
		expect(within(root).getByText("work laptop only")).toBeTruthy();
	});

	it("says a key known only from a lesson was seen on one", async () => {
		mocks.listProjects.mockResolvedValue({
			projects: [project({ basis: null, sessions: 0, events: 0 })],
		});
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		const [row] = await findRows();
		expect(within(row).getByText("Seen on a lesson")).toBeTruthy();
	});

	it("still names the machine behind a root key once it is removed", async () => {
		mocks.listProjects.mockResolvedValue({
			projects: [project({ basis: "root", machine_id: "m2" })],
		});
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		const [row] = await findRows();
		expect(within(row).getByText("old desktop only")).toBeTruthy();
	});

	it("renames a remote key and shows the name the server stored", async () => {
		mocks.setLabel.mockResolvedValue("onlooker");
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		await findRows();
		fireEvent.click(screen.getByRole("button", { name: /Rename repository/ }));
		fireEvent.change(screen.getByLabelText(`Name for ${KEY_A}`), {
			target: { value: " onlooker " },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save" }));

		expect(await screen.findByText("onlooker")).toBeTruthy();
		expect(mocks.setLabel).toHaveBeenCalledWith(KEY_A, null, " onlooker ");
	});

	it("renames a root key under its machine", async () => {
		mocks.listProjects.mockResolvedValue({
			projects: [project({ basis: "root", machine_id: "m1" })],
		});
		mocks.setLabel.mockResolvedValue("scratch");
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		await findRows();
		fireEvent.click(screen.getByRole("button", { name: /Rename repository/ }));
		fireEvent.change(screen.getByLabelText(`Name for ${KEY_A}`), {
			target: { value: "scratch" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save" }));

		expect(await screen.findByText("scratch")).toBeTruthy();
		expect(mocks.setLabel).toHaveBeenCalledWith(KEY_A, "m1", "scratch");
	});

	// A lesson records no basis, so the page cannot say whether the key is a
	// remote or a root one, and a name has to be stored under one of them.
	// Saved as remote, it made the row claim "Every machine" after a reload,
	// and a root session for the key later would not have carried it (ONL-239).
	it("offers no rename for a key known only from a lesson", async () => {
		mocks.listProjects.mockResolvedValue({
			projects: [project({ basis: null, sessions: 0, events: 0 })],
		});
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		const [row] = await findRows();
		expect(within(row).getByText(KEY_A)).toBeTruthy();
		expect(
			within(row).queryByRole("button", { name: /Rename repository/ }),
		).toBeNull();
	});

	it("offers no rename until the names have arrived", async () => {
		let resolveLabels: (labels: Map<string, string>) => void = () => {};
		mocks.listLabels.mockReturnValue(
			new Promise((resolve) => {
				resolveLabels = resolve;
			}),
		);
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		await waitFor(() => expect(mocks.listProjects).toHaveBeenCalled());
		expect(
			screen.queryByRole("button", { name: /Rename repository/ }),
		).toBeNull();

		resolveLabels(new Map([[labelIdentity(KEY_A, null), "onlooker"]]));

		expect(await screen.findByText("onlooker")).toBeTruthy();
		expect(
			screen.getByRole("button", { name: /Rename repository/ }),
		).toBeTruthy();
	});

	it("still lists and renames keys when the names cannot be read", async () => {
		mocks.listLabels.mockRejectedValue(new Error("boom"));
		mocks.setLabel.mockResolvedValue("onlooker");
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		const [row] = await findRows();
		expect(within(row).getByText(KEY_A)).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: /Rename repository/ }));
		fireEvent.change(screen.getByLabelText(`Name for ${KEY_A}`), {
			target: { value: "onlooker" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save" }));

		expect(await screen.findByText("onlooker")).toBeTruthy();
	});

	it("says one machine when the machines cannot be read", async () => {
		mocks.listMachines.mockRejectedValue(new Error("boom"));
		mocks.listProjects.mockResolvedValue({
			projects: [project({ basis: "root", machine_id: "m1" })],
		});
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		const [row] = await findRows();
		expect(within(row).getByText("one machine only")).toBeTruthy();
	});

	it("closes one row's editor when another row's opens", async () => {
		mocks.listProjects.mockResolvedValue({
			projects: [project(), project({ project_key: KEY_B })],
		});
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		await findRows();
		fireEvent.click(
			screen.getByRole("button", { name: `Rename repository ${KEY_A}` }),
		);
		expect(screen.getByLabelText(`Name for ${KEY_A}`)).toBeTruthy();

		fireEvent.click(
			screen.getByRole("button", { name: `Rename repository ${KEY_B}` }),
		);

		expect(screen.queryByLabelText(`Name for ${KEY_A}`)).toBeNull();
		expect(screen.getByLabelText(`Name for ${KEY_B}`)).toBeTruthy();
	});

	it("says so when the projects cannot be loaded", async () => {
		mocks.listProjects.mockRejectedValue(new Error("boom"));
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		await waitFor(() =>
			expect(screen.getByText("Could not load your projects")).toBeTruthy(),
		);
	});

	it("shows an empty state when there are no projects", async () => {
		mocks.listProjects.mockResolvedValue({ projects: [] });
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		expect(await screen.findByText("No projects yet")).toBeTruthy();
	});

	it("explains how a project appears, under a heading", async () => {
		mocks.listProjects.mockResolvedValue({ projects: [] });
		render(
			<MemoryRouter>
				<ProjectsPage />
			</MemoryRouter>,
		);

		expect(
			await screen.findByRole("heading", { name: "No projects yet" }),
		).toBeTruthy();
		expect(
			screen.getByText(/once a machine reports a session in a repository/i),
		).toBeTruthy();
	});
});
