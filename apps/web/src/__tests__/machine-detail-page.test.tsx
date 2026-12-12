process.env.TZ = "UTC";

import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	listMachines: vi.fn(),
	getMachineInventory: vi.fn(),
	revokeMachine: vi.fn(),
	removeMachine: vi.fn(),
	listSessions: vi.fn(),
}));

vi.mock("../api/machinesApi", () => ({
	MACHINE_ENDPOINTS: { machines: "/api/machines" },
	listMachines: mocks.listMachines,
	getMachineInventory: mocks.getMachineInventory,
	revokeMachine: mocks.revokeMachine,
	removeMachine: mocks.removeMachine,
}));
vi.mock("../api/sessionsApi", () => ({
	listSessions: mocks.listSessions,
}));

const { default: MachineDetailPage } = await import(
	"../pages/MachineDetailPage"
);

const NOW = new Date("2026-12-11T14:00:00Z");

const LAPTOP = {
	id: "m1",
	name: "macbook-pro",
	created_at: "2026-08-03T10:00:00.000Z",
	last_used_at: "2026-12-11T12:00:00.000Z",
	revoked_at: null,
	removed_at: null,
	inventory_at: "2026-12-11T11:00:00.000Z",
	plugin_count: 3,
	org_id: null,
};
const STUDIO = {
	...LAPTOP,
	id: "m2",
	name: "studio",
	created_at: "2026-09-01T10:00:00.000Z",
};

function scope(version: string, enabled: boolean | null = true) {
	return {
		scope: "user",
		version,
		git_commit_sha: null,
		installed_at: null,
		last_updated: null,
		enabled,
	};
}

function inventory(plugins: { id: string; scopes: unknown[] }[]) {
	return {
		inventory: {
			schema_version: 1,
			collected_at: "2026-12-11T11:00:00.000Z",
			project: null,
			plugins,
		},
		inventory_at: "2026-12-11T11:00:00.000Z",
	};
}

const LAPTOP_PLUGINS = [
	{ id: "echo@onlooker", scopes: [scope("0.13.6")] },
	{ id: "tribunal@onlooker", scopes: [scope("1.11.2")] },
	{ id: "warden@onlooker", scopes: [scope("0.8.9", false)] },
];
const STUDIO_PLUGINS = [
	{ id: "echo@onlooker", scopes: [scope("0.13.8")] },
	{ id: "tribunal@onlooker", scopes: [scope("1.11.2")] },
];

function session(id: string, overrides: Record<string, unknown> = {}) {
	return {
		machine_id: "m1",
		session_id: id,
		started_at: "2026-12-10T09:00:00.000Z",
		ended_at: "2026-12-10T10:30:00.000Z",
		event_count: 10,
		counts_by_prefix: {},
		counts_by_type: {},
		counts_by_project: {},
		plugins: [],
		prompts: 4,
		compactions: 0,
		subordinate: false,
		...overrides,
	};
}

function withMachines(...machines: unknown[]) {
	mocks.listMachines.mockResolvedValue({ machines });
}

function withInventories(byId: Record<string, unknown>) {
	mocks.getMachineInventory.mockImplementation(async (id: string) => {
		if (!(id in byId)) throw new Error("not found");
		return byId[id];
	});
}

function withSessions(sessions: unknown[], hasMore = false) {
	mocks.listSessions.mockResolvedValue({
		sessions,
		cursor: hasMore ? "next" : null,
		has_more: hasMore,
	});
}

function renderAt(id = "m1") {
	return render(
		<MemoryRouter initialEntries={[`/machines/${id}`]}>
			<Routes>
				<Route path="/machines/:id" element={<MachineDetailPage />} />
			</Routes>
		</MemoryRouter>,
	);
}

async function headline(): Promise<string> {
	return (await screen.findByTestId("machine-headline")).textContent ?? "";
}

/** The panel a heading names, so an alert can be checked for where it sits. */
async function section(title: string): Promise<HTMLElement> {
	const heading = await screen.findByRole("heading", { name: title });
	return heading.closest("section") as HTMLElement;
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
	for (const mock of Object.values(mocks)) mock.mockReset();
	withMachines(LAPTOP, STUDIO);
	withInventories({
		m1: inventory(LAPTOP_PLUGINS),
		m2: inventory(STUDIO_PLUGINS),
	});
	withSessions([
		session("s1"),
		session("s2", {
			started_at: "2026-12-09T09:00:00.000Z",
			ended_at: "2026-12-09T09:40:00.000Z",
			counts_by_type: { "historian.embedder.failed": 2 },
		}),
	]);
	mocks.revokeMachine.mockResolvedValue({ success: true });
	mocks.removeMachine.mockResolvedValue({ success: true });
});

afterEach(() => {
	vi.useRealTimers();
});

describe("MachineDetailPage", () => {
	it("asks the API for this machine's sessions, not everyone's", async () => {
		renderAt();
		// Waited for, not read once the headline shows: the request goes out
		// from an effect that runs after the render that drew the headline,
		// and on a busy runner the headline can be found first.
		await waitFor(() =>
			expect(mocks.listSessions).toHaveBeenCalledWith(
				expect.objectContaining({ machine: "m1" }),
			),
		);
	});

	it("opens with the machine's name and when it was connected", async () => {
		renderAt();
		expect(
			await screen.findByText("macbook-pro · connected 3 August 2026"),
		).toBeTruthy();
		expect(screen.getByRole("link", { name: "← All machines" })).toBeTruthy();
	});

	describe("lead", () => {
		it("says when it synced, what it reported and what is behind", async () => {
			renderAt();
			await waitFor(async () =>
				expect(await headline()).toBe(
					"macbook-pro last synced 2 hours ago and has reported 2 sessions, 2h 10m in all. One of its 3 plugins is behind your other machine.",
				),
			);
		});

		it("says never synced for a machine no plugin has used", async () => {
			withMachines(
				{ ...LAPTOP, last_used_at: null, inventory_at: null },
				STUDIO,
			);
			withSessions([]);
			renderAt();
			await waitFor(async () =>
				expect(await headline()).toBe(
					"macbook-pro has never synced and has reported no sessions yet.",
				),
			);
		});

		it("says none are behind when every plugin matches", async () => {
			withInventories({
				m1: inventory(STUDIO_PLUGINS),
				m2: inventory(STUDIO_PLUGINS),
			});
			renderAt();
			await waitFor(async () =>
				expect(await headline()).toMatch(
					/None of its 2 plugins are behind your other machine\.$/,
				),
			);
		});

		it("drops the drift clause with no other machine to compare", async () => {
			withMachines(LAPTOP);
			renderAt();
			await screen.findByRole("table");
			expect(await headline()).toBe(
				"macbook-pro last synced 2 hours ago and has reported 2 sessions, 2h 10m in all.",
			);
		});

		it("says most recent when not every session was loaded", async () => {
			withSessions([session("s1")], true);
			renderAt();
			await waitFor(async () =>
				expect(await headline()).toMatch(
					/its most recent 1 session ran 1h 30m in all/,
				),
			);
		});

		// Loaded is not the same as counted: these sessions are real, and
		// Recent sessions lists them, so "no sessions yet" would be false.
		it("says every session was spawned rather than that there are none", async () => {
			withMachines(LAPTOP);
			withSessions([
				session("s1", { subordinate: true }),
				session("s2", { subordinate: true }),
			]);
			renderAt();
			await screen.findByRole("table");
			expect(await headline()).toBe(
				"macbook-pro last synced 2 hours ago and has reported 2 sessions, all started by another session or a script, so none are counted.",
			);
		});

		it("says how many it left out when some sessions were spawned", async () => {
			withMachines(LAPTOP);
			withSessions([session("s1"), session("s2", { subordinate: true })]);
			renderAt();
			await screen.findByRole("table");
			expect(await headline()).toBe(
				"macbook-pro last synced 2 hours ago and has reported 1 session, 1h 30m in all. 1 more was started by another session or a script and isn't counted.",
			);
		});
	});

	describe("stat band", () => {
		it("shows sessions, time, plugins and failures, failures in red", async () => {
			renderAt();
			const band = await screen.findByTestId("stat-band");
			// Each value is the first child of the cell its label sits in.
			const value = (label: string) =>
				within(band).getByText(label).closest("div")
					?.firstElementChild as HTMLElement;
			await waitFor(() => expect(value("sessions").textContent).toBe("2"));
			expect(value("session time").textContent).toBe("2h 10m");
			expect(value("plugins installed").textContent).toBe("3");
			expect(value("plugin failures").textContent).toBe("2");
			expect(value("plugin failures").style.color).toBe("var(--red)");
			expect(value("sessions").style.color).not.toBe("var(--red)");
		});

		it("says the figures are from the most recent sessions when incomplete", async () => {
			withSessions([session("s1")], true);
			renderAt();
			expect(
				await screen.findAllByText("From the most recent 1 session."),
			).not.toHaveLength(0);
		});

		// The note names the sessions the figures above it count.
		it("counts the same sessions in the note as in the band", async () => {
			withSessions([session("s1"), session("s2", { subordinate: true })], true);
			renderAt();
			const band = await screen.findByTestId("stat-band");
			await waitFor(() =>
				expect(
					within(band).getByText("sessions").previousElementSibling
						?.textContent,
				).toBe("1"),
			);
			expect(
				screen.getAllByText("From the most recent 1 session."),
			).not.toHaveLength(0);
			expect(screen.queryByText("From the most recent 2 sessions.")).toBeNull();
		});
	});

	describe("worth a look", () => {
		it("names a plugin behind, one switched off, and one that failed", async () => {
			renderAt();
			const cards = await screen.findByTestId("machine-worth-a-look");
			await waitFor(() => expect(cards.children).toHaveLength(3));
			expect(cards.textContent).toContain(
				"echo@onlooker is behind here: 0.13.8 is on studio, and this machine has 0.13.6.",
			);
			expect(cards.textContent).toContain(
				"warden@onlooker is installed on macbook-pro but switched off",
			);
			expect(cards.textContent).toContain(
				"historian failed twice on this machine, in 1 session.",
			);
			// The latest session it failed in, which keeps the machine; the
			// Sessions list can't be filtered to one machine.
			expect(
				within(cards).getByRole("link", { name: "Open the latest one" }),
			).toHaveProperty("pathname", "/sessions/m1/s2");
		});

		it("links a plugin's failures to the latest session it failed in", async () => {
			withSessions([
				session("new", {
					started_at: "2026-12-10T09:00:00.000Z",
					counts_by_type: { "historian.embedder.failed": 1 },
				}),
				session("old", {
					started_at: "2026-12-08T09:00:00.000Z",
					counts_by_type: { "historian.embedder.failed": 5 },
				}),
			]);
			renderAt();
			const cards = await screen.findByTestId("machine-worth-a-look");
			await waitFor(() =>
				expect(cards.textContent).toContain(
					"historian failed 6 times on this machine, in 2 sessions.",
				),
			);
			expect(
				within(cards).getByRole("link", { name: "Open the latest one" }),
			).toHaveProperty("pathname", "/sessions/m1/new");
		});

		it("is hidden when there is nothing to say", async () => {
			withMachines(LAPTOP);
			withInventories({ m1: inventory(STUDIO_PLUGINS) });
			withSessions([session("s1")]);
			renderAt();
			await screen.findByRole("table");
			expect(screen.queryByText("Worth a look")).toBeNull();
		});
	});

	describe("plugin table", () => {
		it("lists each plugin with its comparison, behind first", async () => {
			renderAt();
			const table = await screen.findByRole("table", {
				name: "Plugins on macbook-pro",
			});
			expect(
				within(table).getByRole("columnheader", {
					name: "Compared with studio",
				}),
			).toBeTruthy();
			const rows = within(table).getAllByRole("row").slice(1);
			expect(rows.map((r) => r.textContent)).toEqual([
				"echo@onlooker0.13.6userYesBehind: 0.13.8 on studio",
				"tribunal@onlooker1.11.2userYesSame version",
				"warden@onlooker0.8.9userNoOnly on this machine",
			]);
			expect(
				screen.getByText(/The list was last collected 3 hours ago/),
			).toBeTruthy();
		});

		// The server checks only that `plugins` is an array.
		it("survives another machine reporting entries it cannot read", async () => {
			withInventories({
				m1: inventory(LAPTOP_PLUGINS),
				m2: inventory([
					{ id: "echo@onlooker" } as never,
					null as never,
					{ id: "tribunal@onlooker", scopes: [{ version: 3 }] },
				]),
			});
			renderAt();
			const table = await screen.findByRole("table", {
				name: "Plugins on macbook-pro",
			});
			expect(within(table).getAllByRole("row")).toHaveLength(4);
			expect(within(table).getAllByText("Only on this machine")).toHaveLength(
				3,
			);
		});

		it("asks for every machine's list at once, not one after another", async () => {
			let release: (value: unknown) => void = () => {};
			mocks.getMachineInventory.mockImplementation((id: string) =>
				id === "m1"
					? new Promise((resolve) => {
							release = resolve;
						})
					: Promise.resolve(inventory(STUDIO_PLUGINS)),
			);
			renderAt();
			await waitFor(() =>
				expect(mocks.getMachineInventory).toHaveBeenCalledWith("m2"),
			);
			release(inventory(LAPTOP_PLUGINS));
			expect(await screen.findByRole("table")).toBeTruthy();
		});

		it("leaves out the comparison column on a machine with no other", async () => {
			withMachines(LAPTOP);
			renderAt();
			const table = await screen.findByRole("table");
			expect(within(table).queryByText(/Compared with/)).toBeNull();
			expect(
				screen.getByText(/no other machine on your account to compare/),
			).toBeTruthy();
		});

		it("shows five rows, then the rest on request", async () => {
			const many = Array.from({ length: 8 }, (_, i) => ({
				id: `plugin-${i}@x`,
				scopes: [scope("1.0.0")],
			}));
			withInventories({ m1: inventory(many), m2: inventory([]) });
			renderAt();
			const table = await screen.findByRole("table");
			expect(within(table).getAllByRole("row")).toHaveLength(6);

			fireEvent.click(
				screen.getByRole("button", { name: "Show 3 more plugins" }),
			);

			expect(within(table).getAllByRole("row")).toHaveLength(9);
			expect(screen.queryByRole("button", { name: /more plugin/ })).toBeNull();
		});

		it("says so in words when the machine has never reported", async () => {
			withMachines(
				{ ...LAPTOP, inventory_at: null, plugin_count: null },
				STUDIO,
			);
			renderAt();
			expect(
				await screen.findByText(/hasn't reported which plugins it has yet/),
			).toBeTruthy();
			expect(mocks.getMachineInventory).not.toHaveBeenCalledWith("m1");
		});
	});

	describe("recent sessions", () => {
		it("links each to its own page and names failed plugins", async () => {
			renderAt();
			const list = await screen.findByTestId("machine-sessions");
			const links = within(list).getAllByRole("link");
			expect(links.map((l) => l.getAttribute("href"))).toEqual([
				"/sessions/m1/s1",
				"/sessions/m1/s2",
			]);
			expect(within(list).getByText("historian failed twice")).toBeTruthy();
		});

		it("shows only the latest five", async () => {
			withSessions(
				Array.from({ length: 7 }, (_, i) =>
					session(`s${i}`, {
						started_at: `2026-12-0${i + 1}T09:00:00.000Z`,
					}),
				),
			);
			renderAt();
			const list = await screen.findByTestId("machine-sessions");
			expect(within(list).getAllByRole("listitem")).toHaveLength(5);
		});

		it("says so in words when there are none", async () => {
			withSessions([]);
			renderAt();
			expect(
				await screen.findByText(/No sessions from this machine yet/),
			).toBeTruthy();
			// formatDurationMs(0) is "<1m", which claims some time ran.
			const band = screen.getByTestId("stat-band");
			expect(
				within(band).getByText("session time").previousElementSibling
					?.textContent,
			).toBe("0m");
		});
	});

	it("describes the 14-day strip in text, one entry per day", async () => {
		renderAt();
		const strip = await screen.findByRole("img", {
			name: /Session time each day/,
		});
		const label = strip.getAttribute("aria-label") ?? "";
		expect(label.split("; ")).toHaveLength(14);
		expect(label).toContain("Wed, Dec 9: 40m");
		expect(label).toContain("Thu, Dec 10: 1h 30m");
		expect(label).toMatch(/Today: none\.$/);
		expect(strip.querySelectorAll("[data-level]")).toHaveLength(14);
	});

	// Days before the oldest loaded session aren't empty, they're unread.
	it("marks days the loaded sessions don't reach as not loaded", async () => {
		withSessions(
			[
				session("s1"),
				session("s2", {
					started_at: "2026-12-09T09:00:00.000Z",
					ended_at: "2026-12-09T09:40:00.000Z",
				}),
			],
			true,
		);
		renderAt();
		const strip = await screen.findByRole("img", {
			name: /Session time each day/,
		});
		const label = strip.getAttribute("aria-label") ?? "";
		expect(label).toContain("Tue, Dec 8: not loaded");
		expect(label).toContain("Wed, Dec 9: 40m");
		expect(label.match(/not loaded/g)).toHaveLength(11);
		expect(strip.querySelectorAll("[data-level]")).toHaveLength(3);
		expect(strip.querySelectorAll("[data-unloaded]")).toHaveLength(11);
	});

	describe("access", () => {
		it("says so when the change worked but the page couldn't reload", async () => {
			renderAt();
			fireEvent.click(
				await screen.findByRole("button", { name: "Revoke access" }),
			);
			mocks.listMachines.mockRejectedValue(new Error("offline"));
			fireEvent.click(screen.getByRole("button", { name: "Yes, revoke" }));

			const access = await section("Access");
			expect((await within(access).findByRole("alert")).textContent).toBe(
				"That worked, but this page couldn't reload to show it: offline. Reload the page to see the change.",
			);
			expect(mocks.revokeMachine).toHaveBeenCalledWith("m1");
		});

		it("revokes, then reads the machine again as revoked", async () => {
			renderAt();
			fireEvent.click(
				await screen.findByRole("button", { name: "Revoke access" }),
			);
			withMachines(
				{ ...LAPTOP, revoked_at: "2026-12-11T14:00:00.000Z" },
				STUDIO,
			);
			fireEvent.click(screen.getByRole("button", { name: "Yes, revoke" }));

			await waitFor(() =>
				expect(screen.getByTestId("machine-access-status").textContent).toMatch(
					/^Access revoked on .*This machine can no longer sync\.$/,
				),
			);
			expect(mocks.revokeMachine).toHaveBeenCalledWith("m1");
			expect(
				screen.getByRole("button", { name: "Remove machine" }),
			).toBeTruthy();
		});

		it("removes a revoked machine and shows it read-only", async () => {
			withMachines(
				{ ...LAPTOP, revoked_at: "2026-12-01T10:00:00.000Z" },
				STUDIO,
			);
			renderAt();
			fireEvent.click(
				await screen.findByRole("button", { name: "Remove machine" }),
			);
			withMachines(
				{
					...LAPTOP,
					revoked_at: "2026-12-01T10:00:00.000Z",
					removed_at: "2026-12-11T14:00:00.000Z",
				},
				STUDIO,
			);
			fireEvent.click(screen.getByRole("button", { name: "Yes, remove" }));

			await waitFor(() =>
				expect(screen.getByTestId("machine-access-status").textContent).toMatch(
					/^Removed on /,
				),
			);
			expect(mocks.removeMachine).toHaveBeenCalledWith("m1");
			expect(
				screen.queryByRole("button", { name: /Remove|Revoke/ }),
			).toBeNull();
		});

		it("shows a revoked machine as read-only, without reading its plugins", async () => {
			withMachines(
				{ ...LAPTOP, revoked_at: "2026-12-01T10:00:00.000Z" },
				STUDIO,
			);
			renderAt();
			expect(
				(await screen.findByTestId("machine-access-status")).textContent,
			).toMatch(/^Access revoked on /);
			expect(
				screen.getByText(
					/access was revoked, so its plugin list can't be read/,
				),
			).toBeTruthy();
			expect(
				screen.queryByRole("button", { name: "Revoke access" }),
			).toBeNull();
			expect(mocks.getMachineInventory).not.toHaveBeenCalledWith("m1");
		});

		it("keeps the machine live and says why when a revoke fails", async () => {
			mocks.revokeMachine.mockRejectedValue(new Error("offline"));
			renderAt();
			fireEvent.click(
				await screen.findByRole("button", { name: "Revoke access" }),
			);
			fireEvent.click(screen.getByRole("button", { name: "Yes, revoke" }));

			expect(await screen.findByRole("alert")).toBeTruthy();
			expect(screen.getByTestId("machine-access-status").textContent).toMatch(
				/token is live/,
			);
		});
	});

	it("says no such machine for an id the account doesn't have", async () => {
		renderAt("nope");
		expect(
			await screen.findByRole("heading", { name: "No such machine" }),
		).toBeTruthy();
		expect(
			screen.getByRole("link", { name: "See all your machines" }),
		).toHaveProperty("pathname", "/machines");
	});

	it("keeps the rest of the page when one section's read fails", async () => {
		mocks.listSessions.mockRejectedValue(new Error("boom"));
		renderAt();

		const recent = await section("Recent sessions");
		expect(within(recent).getByRole("alert").textContent).toBe("boom");
		expect(
			await screen.findByRole("table", { name: "Plugins on macbook-pro" }),
		).toBeTruthy();
		expect(screen.getByRole("button", { name: "Revoke access" })).toBeTruthy();
	});

	it("puts an alert in the plugins section when its read fails", async () => {
		withInventories({ m2: inventory(STUDIO_PLUGINS) });
		renderAt();
		const plugins = await section("Plugins on this machine");
		expect((await within(plugins).findByRole("alert")).textContent).toBe(
			"not found",
		);
		expect(await screen.findByTestId("machine-sessions")).toBeTruthy();
	});
});
