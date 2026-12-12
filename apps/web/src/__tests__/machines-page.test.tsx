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
import { RevealHost, RevealProvider } from "../reveal";

// machinesApi is the seam, matching login-page.test.tsx: stubbing the three
// functions drives every failure path without standing up an API client, and
// leaves the form, the confirm flow and the reveal real.
const mocks = vi.hoisted(() => ({
	listMachines: vi.fn(),
	createMachine: vi.fn(),
	revokeMachine: vi.fn(),
	removeMachine: vi.fn(),
	getMachineInventory: vi.fn(),
	listOrgs: vi.fn(),
}));

vi.mock("../api/machinesApi", () => ({
	MACHINE_ENDPOINTS: { machines: "/api/machines" },
	listMachines: mocks.listMachines,
	createMachine: mocks.createMachine,
	revokeMachine: mocks.revokeMachine,
	removeMachine: mocks.removeMachine,
	getMachineInventory: mocks.getMachineInventory,
}));

// orgsApi is a second seam, matching machinesApi above - this page uses
// listOrgs to build the picker and resolve a machine's org name, and no
// other test in this file cares what it returns.
vi.mock("../api/orgsApi", () => ({
	listOrgs: mocks.listOrgs,
}));

const { default: MachinesPage } = await import("../pages/MachinesPage");

/** Each machine's name links to its own page, so the list needs a router. */
function RoutedMachinesPage() {
	return (
		<MemoryRouter>
			<MachinesPage />
		</MemoryRouter>
	);
}

const MINTED = {
	id: "m9",
	name: "second laptop",
	token: `onlk_${"b".repeat(64)}`,
};
const USED = {
	id: "m1",
	name: "work laptop",
	created_at: "2026-08-01T10:00:00.000Z",
	last_used_at: "2026-08-20T09:30:00.000Z",
	revoked_at: null,
	inventory_at: null,
	plugin_count: null,
};
const NEVER_USED = {
	id: "m2",
	name: "desktop",
	created_at: "2026-08-02T10:00:00.000Z",
	last_used_at: null,
	revoked_at: null,
	inventory_at: null,
	plugin_count: null,
};
const REVOKED = {
	id: "m3",
	name: "stolen laptop",
	created_at: "2026-08-03T10:00:00.000Z",
	last_used_at: "2026-08-04T10:00:00.000Z",
	revoked_at: "2026-08-05T10:00:00.000Z",
	inventory_at: null,
	plugin_count: null,
};
// revoked_at and last_used_at are independently nullable columns - a machine
// minted and revoked before a plugin ever used it is a real state, not a
// hypothetical one.
const REVOKED_NEVER_USED = {
	id: "m4",
	name: "unused burner",
	created_at: "2026-08-06T10:00:00.000Z",
	last_used_at: null,
	revoked_at: "2026-08-07T10:00:00.000Z",
	inventory_at: null,
	plugin_count: null,
};

const ORG_ACME = { id: "org-acme", name: "Acme", role: "owner" as const };

function withMachines(...machines: unknown[]) {
	mocks.listMachines.mockResolvedValue({ machines });
}

beforeEach(() => {
	mocks.listMachines.mockReset();
	mocks.createMachine.mockReset();
	mocks.revokeMachine.mockReset();
	mocks.removeMachine.mockReset();
	mocks.getMachineInventory.mockReset();
	// Every test above the org picker describe block below predates orgs and
	// does not care what this returns - defaulted here so the page's own
	// fetch on mount has something to resolve rather than hanging a test
	// that never configures it.
	mocks.listOrgs.mockReset();
	mocks.listOrgs.mockResolvedValue({ orgs: [] });
	Object.defineProperty(navigator, "clipboard", {
		value: { writeText: vi.fn().mockResolvedValue(undefined) },
		configurable: true,
	});
});

async function renderPage() {
	const result = render(
		<RevealProvider>
			<RoutedMachinesPage />
			<RevealHost />
		</RevealProvider>,
	);
	await waitFor(() => expect(mocks.listMachines).toHaveBeenCalled());
	return result;
}

describe("MachinesPage", () => {
	it("links each machine's name to its own page", async () => {
		withMachines(USED, REVOKED);
		await renderPage();

		const live = await screen.findByRole("link", { name: "work laptop" });
		const revoked = screen.getByRole("link", { name: "stolen laptop" });
		expect(live.getAttribute("href")).toBe("/machines/m1");
		expect(revoked.getAttribute("href")).toBe("/machines/m3");
	});

	it("says how to recover a lost token when there are no machines", async () => {
		withMachines();
		await renderPage();
		// Recovery is revoke-and-mint-again and there is no other path, so the
		// empty state says it rather than leaving it to be discovered. Matched
		// on the actual sentence and not a bare "revoke" substring, which a
		// future Revoke button elsewhere on the page would also satisfy.
		const empty = await screen.findByText(/no machines yet/i);
		expect(empty).toBeDefined();
		expect(
			screen.getByText(/revoke its machine here and mint another/i),
		).toBeDefined();
	});

	// A panel with a heading of its own, across the page, like the empty pools
	// on Lessons and Activity - not a stub under the mint form.
	it("gives the empty list a heading of its own", async () => {
		withMachines();
		await renderPage();
		expect(
			await screen.findByRole("heading", { name: /no machines yet/i }),
		).toBeDefined();
	});

	it("lists machines by name", async () => {
		withMachines(USED, NEVER_USED);
		await renderPage();
		expect(await screen.findByText("work laptop")).toBeDefined();
		expect(screen.getByText("desktop")).toBeDefined();
	});

	// The markup was a table before the visual-language pass, with column and
	// row headers. The visible Created/Last used labels already recover what
	// the column headers did; what was lost is the boundary between machines
	// and the count. A screen reader currently hears one continuous run.
	it("exposes the machines as a list with one item per machine", async () => {
		withMachines(USED, NEVER_USED);
		await renderPage();
		const list = await screen.findByRole("list");
		expect(within(list).getAllByRole("listitem")).toHaveLength(2);
	});

	// A dash in a column does not say "you minted this and never pointed a
	// plugin at it", which is the likeliest first-run failure in the product.
	it("renders never-used distinctly from a last-used timestamp", async () => {
		withMachines(USED, NEVER_USED);
		await renderPage();

		expect(await screen.findByText(/never used/i)).toBeDefined();
		// Asserted on the machine-readable attribute rather than the rendered
		// text, which is locale-dependent and would fail on another machine.
		const used = document.querySelector(
			`time[datetime="${USED.last_used_at}"]`,
		);
		expect(used).not.toBeNull();
		// The Created column, unasserted until now - nothing here would have
		// failed if it were bound to last_used_at or revoked_at instead.
		const created = document.querySelector(
			`time[datetime="${USED.created_at}"]`,
		);
		expect(created).not.toBeNull();
	});

	it("shows the token once and lets it go only on acknowledgement", async () => {
		withMachines();
		const token = `onlk_${"b".repeat(64)}`;
		mocks.createMachine.mockResolvedValue({ id: "m9", name: "new", token });
		await renderPage();

		fireEvent.change(screen.getByLabelText(/machine name/i), {
			target: { value: "new" },
		});
		fireEvent.click(screen.getByRole("button", { name: /mint token/i }));

		expect(await screen.findByText(token)).toBeDefined();
		fireEvent.click(screen.getByRole("button", { name: /saved it/i }));
		await waitFor(() => expect(screen.queryByText(token)).toBeNull());
	});

	it("will not mint again while an unsaved token is on screen", async () => {
		withMachines();
		const token = `onlk_${"d".repeat(64)}`;
		mocks.createMachine.mockResolvedValue({ id: "m9", name: "first", token });
		await renderPage();

		fireEvent.change(screen.getByLabelText(/machine name/i), {
			target: { value: "first" },
		});
		fireEvent.click(screen.getByRole("button", { name: /mint token/i }));
		expect(await screen.findByText(token)).toBeDefined();

		// The modal covers the form and traps focus, so this should be
		// unreachable - but a second mint would replace a token nobody has
		// saved yet, and that loss cannot be undone.
		fireEvent.change(screen.getByLabelText(/machine name/i), {
			target: { value: "second" },
		});
		fireEvent.click(screen.getByRole("button", { name: /mint token/i }));

		expect(mocks.createMachine).toHaveBeenCalledTimes(1);
		expect(screen.getByText(token)).toBeDefined();
	});

	it("keeps the token on screen when the reload after minting fails", async () => {
		withMachines();
		const token = `onlk_${"c".repeat(64)}`;
		mocks.createMachine.mockResolvedValue({ id: "m9", name: "new", token });
		await renderPage();

		fireEvent.change(screen.getByLabelText(/machine name/i), {
			target: { value: "new" },
		});
		// The reload after a successful mint fails. Losing the only copy of the
		// token to a failed GET is the one unrecoverable failure this page can
		// produce, so it is pinned rather than reasoned about.
		mocks.listMachines.mockRejectedValue(new Error("Network unreachable"));
		fireEvent.click(screen.getByRole("button", { name: /mint token/i }));

		expect(await screen.findByText(token)).toBeDefined();
		expect(await screen.findByText(/network unreachable/i)).toBeDefined();
		// Still there after the failure surfaced, not swapped for an error state.
		expect(screen.getByText(token)).toBeDefined();
	});

	it("surfaces the API's own message when minting fails", async () => {
		withMachines();
		mocks.createMachine.mockRejectedValue(new Error("A machine needs a name"));
		await renderPage();
		const before = mocks.listMachines.mock.calls.length;

		fireEvent.change(screen.getByLabelText(/machine name/i), {
			target: { value: "   x" },
		});
		fireEvent.click(screen.getByRole("button", { name: /mint token/i }));

		// The API's sentence, not "Request failed with status 400" - the whole
		// point of #85.
		expect(await screen.findByText(/a machine needs a name/i)).toBeDefined();
		expect(screen.queryByRole("dialog")).toBeNull();
		// A request whose response never arrives can still have written the
		// machine. Reloading is what keeps that machine from being stranded,
		// unrevokable, in a list nothing ever refetches.
		await waitFor(() =>
			expect(mocks.listMachines.mock.calls.length).toBeGreaterThan(before),
		);
	});

	it("asks inline before revoking, and cancelling leaves the row alone", async () => {
		withMachines(USED);
		await renderPage();

		fireEvent.click(await screen.findByRole("button", { name: /^revoke$/i }));
		expect(screen.getByText(/revoke work laptop\?/i)).toBeDefined();

		fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
		expect(mocks.revokeMachine).not.toHaveBeenCalled();
		expect(screen.getByText("work laptop")).toBeDefined();
	});

	it("revokes on confirmation and reloads the list", async () => {
		withMachines(USED);
		mocks.revokeMachine.mockResolvedValue({ success: true });
		await renderPage();

		fireEvent.click(await screen.findByRole("button", { name: /^revoke$/i }));
		const before = mocks.listMachines.mock.calls.length;
		mocks.listMachines.mockResolvedValue({
			machines: [{ ...USED, revoked_at: "2026-08-25T00:00:00.000Z" }],
		});
		fireEvent.click(screen.getByRole("button", { name: /yes, revoke/i }));

		await waitFor(() =>
			expect(mocks.revokeMachine).toHaveBeenCalledWith(USED.id),
		);
		// The row must come back from the server, not from a local mutation.
		// Without this, an optimistic implementation would pass unchanged.
		await waitFor(() =>
			expect(mocks.listMachines.mock.calls.length).toBeGreaterThan(before),
		);
		// Exact match on the Chip's own text - a loose /revoked/i also matches
		// the "Revoked work laptop." status announcement now mounted on the
		// page, which is a different element making a different claim.
		expect(await screen.findByText("Revoked")).toBeDefined();
	});

	// A revoked machine keeps its row, but the keyed swap from the Revoke
	// confirm to the Delete one unmounts the confirm button while it holds
	// focus, and the next Tab restarts at the top of the document. The row is
	// a stable target because it stays until the machine is deleted.
	it("moves focus to the row after a revoke instead of dropping it", async () => {
		withMachines(USED);
		await renderPage();
		fireEvent.click(await screen.findByRole("button", { name: "Revoke" }));
		fireEvent.click(screen.getByRole("button", { name: "Yes, revoke" }));
		await waitFor(() => {
			expect(document.activeElement).not.toBe(document.body);
		});
		expect((document.activeElement as HTMLElement).dataset.machineRow).toBe(
			USED.id,
		);
	});

	// The live region is rendered on every pass, empty until it has something
	// to say. A region mounted together with its message is the shape screen
	// readers do not reliably announce.
	it("keeps a status region mounted before it has anything to announce", async () => {
		withMachines(USED);
		await renderPage();
		expect(screen.getByRole("status")).toBeTruthy();
		expect(screen.getByRole("status").textContent).toBe("");
	});

	it("names the machine it revoked", async () => {
		withMachines(USED);
		await renderPage();
		fireEvent.click(await screen.findByRole("button", { name: "Revoke" }));
		fireEvent.click(screen.getByRole("button", { name: "Yes, revoke" }));
		await waitFor(() => {
			expect(screen.getByRole("status").textContent).toMatch(
				new RegExp(USED.name, "i"),
			);
		});
	});

	// No optimistic update, so there is nothing to roll back - and nothing on
	// screen claiming a credential is dead while it is still live.
	it("leaves the row untouched when a revoke fails", async () => {
		withMachines(USED);
		mocks.revokeMachine.mockRejectedValue(new Error("No such machine"));
		await renderPage();

		fireEvent.click(await screen.findByRole("button", { name: /^revoke$/i }));
		fireEvent.click(screen.getByRole("button", { name: /yes, revoke/i }));

		expect(await screen.findByText(/no such machine/i)).toBeDefined();
		expect(screen.getByText("work laptop")).toBeDefined();
		expect(screen.queryByText(/^revoked$/i)).toBeNull();
	});

	// The machine is still live, so there is nothing to announce and nowhere new
	// to stand: the confirm button the person is on is still there. Moving focus
	// or announcing a revoke here would both say the opposite of what happened.
	it("announces nothing and moves no focus when a revoke fails", async () => {
		withMachines(USED);
		mocks.revokeMachine.mockRejectedValue(new Error("No such machine"));
		await renderPage();

		fireEvent.click(await screen.findByRole("button", { name: "Revoke" }));
		fireEvent.click(screen.getByRole("button", { name: "Yes, revoke" }));

		expect(await screen.findByText(/no such machine/i)).toBeDefined();
		expect(screen.getByRole("status").textContent).toBe("");
		expect(
			(document.activeElement as HTMLElement | null)?.dataset.machineRow,
		).toBeUndefined();
	});

	// Revoking and reloading are two separate failures with opposite meanings.
	// Only a failed revoke means the credential is still live, and only it may
	// say so - telling someone a machine is still live when it is in fact
	// revoked sends them back to revoke it again.
	//
	// **If you are here because you changed `load`, this is why these broke.**
	// `revoke` wraps both `revokeMachine` and `load` in one try/catch whose
	// message is "Could not revoke that machine." That is safe today for one
	// reason only: `load` catches its own errors, sets `loadError`, and always
	// resolves, so a failed reload can never reach that catch. Make `load`
	// reject - or move the `await load()` out from under its own try - and a
	// successful revoke starts reporting itself as failed. Split the two
	// failures in `revoke` rather than relaxing this test.
	it("does not call a revoke failed when only the reload after it fails", async () => {
		withMachines(USED);
		mocks.revokeMachine.mockResolvedValue({ success: true });
		await renderPage();

		fireEvent.click(await screen.findByRole("button", { name: /^revoke$/i }));
		mocks.listMachines.mockRejectedValue(new Error("Network unreachable"));
		fireEvent.click(screen.getByRole("button", { name: /yes, revoke/i }));

		// The reload's own failure, with its own retry - not the revoke's.
		expect(await screen.findByText(/network unreachable/i)).toBeDefined();
		expect(screen.queryByText(/could not revoke that machine/i)).toBeNull();
		// The revoke landed, so it is still announced.
		await waitFor(() =>
			expect(screen.getByRole("status").textContent).toMatch(
				new RegExp(USED.name, "i"),
			),
		);
	});

	// Same path, the focus half. A failed reload replaces the whole list with an
	// error state, so the row this would have focused unmounted with it and its
	// ref was deleted - the focus call found nothing and focus fell to <body>,
	// the exact defect Task 4 exists to prevent, one branch over.
	it("keeps focus in the page when the reload after a revoke fails", async () => {
		withMachines(USED);
		mocks.revokeMachine.mockResolvedValue({ success: true });
		await renderPage();

		fireEvent.click(await screen.findByRole("button", { name: /^revoke$/i }));
		mocks.listMachines.mockRejectedValue(new Error("Network unreachable"));
		fireEvent.click(screen.getByRole("button", { name: /yes, revoke/i }));

		expect(await screen.findByText(/network unreachable/i)).toBeDefined();
		await waitFor(() =>
			expect(document.activeElement).toBe(screen.getByRole("status")),
		);
	});

	it("keeps a revoked machine visible and offers only Delete", async () => {
		withMachines(REVOKED);
		await renderPage();
		expect(await screen.findByText("stolen laptop")).toBeDefined();
		expect(screen.queryByRole("button", { name: /^revoke$/i })).toBeNull();
		expect(screen.getByRole("button", { name: "Delete" })).toBeDefined();
	});

	it("offers a retry when the list cannot be loaded", async () => {
		mocks.listMachines.mockRejectedValue(new Error("Network unreachable"));
		await renderPage();

		expect(await screen.findByText(/network unreachable/i)).toBeDefined();
		withMachines(USED);
		fireEvent.click(screen.getByRole("button", { name: /retry/i }));
		expect(await screen.findByText("work laptop")).toBeDefined();
	});

	// Minting a token and never pointing a plugin at it is the likeliest first-run
	// failure in the product. A sleeping key says that faster than a word does -
	// and the word stays, because the icon alone would be a puzzle.
	it("marks a machine that has never been used with its own icon", async () => {
		withMachines(NEVER_USED);
		await renderPage();
		expect(await screen.findByText(/never used/i)).toBeDefined();
		// Array.from, not a bare spread: the project's `lib` has no
		// DOM.Iterable, so NodeListOf<Element> is not directly iterable under
		// this tsconfig.
		const icons = Array.from(document.querySelectorAll("img.pixel-icon"));
		expect(
			icons.some((i) => (i.getAttribute("src") ?? "").includes("Sleep")),
		).toBe(true);
	});

	it("renders every icon at a legal size", async () => {
		withMachines(USED, NEVER_USED, REVOKED);
		await renderPage();
		await screen.findByText(USED.name);
		const icons = Array.from(document.querySelectorAll("img.pixel-icon"));
		// Without this the loop below passes vacuously if nothing rendered.
		expect(icons.length).toBeGreaterThan(0);
		for (const img of icons) {
			expect(["16", "32", "48"]).toContain(img.getAttribute("width"));
		}
	});

	// A machine can be revoked before a plugin ever touches it - revoked_at and
	// last_used_at are independent columns. Pinning the choice: a dead
	// credential is the more important fact to lead with, so it keeps the Key
	// icon rather than switching to Sleep.
	it("prefers the revoked icon over the never-used icon when both apply", async () => {
		withMachines(REVOKED_NEVER_USED);
		await renderPage();
		expect(await screen.findByText(/never used/i)).toBeDefined();
		const icons = Array.from(document.querySelectorAll("img.pixel-icon"));
		expect(
			icons.some((i) => (i.getAttribute("src") ?? "").includes("Sleep")),
		).toBe(false);
		expect(
			icons.some((i) => (i.getAttribute("src") ?? "").includes("Key")),
		).toBe(true);
	});
});

describe("MachinesPage deleting a revoked machine", () => {
	const deleteIt = async () => {
		fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
		fireEvent.click(screen.getByRole("button", { name: "Yes, delete" }));
	};

	it("offers Delete on a revoked row and not on a live one", async () => {
		withMachines(USED);
		await renderPage();
		await screen.findByRole("button", { name: "Revoke" });
		expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
	});

	it("asks first, and says the sessions stay", async () => {
		withMachines(REVOKED);
		await renderPage();
		fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
		expect(
			screen.getByText(`Delete ${REVOKED.name}? Its sessions stay.`),
		).toBeDefined();
		expect(mocks.removeMachine).not.toHaveBeenCalled();
	});

	// Revoke's confirm and Delete's sit in the same slot. Without a key React
	// reuses the armed one, and a person who just said "Yes, revoke" would be
	// standing on "Yes, delete".
	it("does not carry an armed revoke confirm over to Delete", async () => {
		withMachines(USED);
		mocks.revokeMachine.mockResolvedValue({ success: true });
		await renderPage();
		fireEvent.click(await screen.findByRole("button", { name: "Revoke" }));
		withMachines({ ...USED, revoked_at: "2026-09-07T00:00:00.000Z" });
		fireEvent.click(screen.getByRole("button", { name: "Yes, revoke" }));

		await screen.findByRole("button", { name: "Delete" });
		expect(screen.queryByRole("button", { name: "Yes, delete" })).toBeNull();
	});

	it("removes the row, announces it and focuses the previous row when it was last", async () => {
		withMachines(USED, REVOKED);
		mocks.removeMachine.mockResolvedValue({ success: true });
		await renderPage();
		await screen.findByText(REVOKED.name);
		withMachines(USED, { ...REVOKED, removed_at: "2026-09-07T00:00:00.000Z" });

		await deleteIt();

		await waitFor(() => expect(screen.queryByText(REVOKED.name)).toBeNull());
		expect(mocks.removeMachine).toHaveBeenCalledWith(REVOKED.id);
		expect(screen.getByRole("status").textContent).toBe(
			`Deleted ${REVOKED.name}.`,
		);
		await waitFor(() =>
			expect((document.activeElement as HTMLElement).dataset.machineRow).toBe(
				USED.id,
			),
		);
	});

	it("focuses the next row after a delete", async () => {
		withMachines(USED, REVOKED, NEVER_USED);
		mocks.removeMachine.mockResolvedValue({ success: true });
		await renderPage();
		await screen.findByText(REVOKED.name);
		withMachines(
			USED,
			{ ...REVOKED, removed_at: "2026-09-07T00:00:00.000Z" },
			NEVER_USED,
		);

		await deleteIt();

		await waitFor(() => expect(screen.queryByText(REVOKED.name)).toBeNull());
		await waitFor(() =>
			expect((document.activeElement as HTMLElement).dataset.machineRow).toBe(
				NEVER_USED.id,
			),
		);
	});

	it("focuses the status region when no row is left after a delete", async () => {
		withMachines(REVOKED);
		mocks.removeMachine.mockResolvedValue({ success: true });
		await renderPage();
		await screen.findByText(REVOKED.name);
		withMachines({ ...REVOKED, removed_at: "2026-09-07T00:00:00.000Z" });

		await deleteIt();

		await waitFor(() => expect(screen.queryByText(REVOKED.name)).toBeNull());
		const status = screen.getByRole("status");
		expect(status.textContent).toBe(`Deleted ${REVOKED.name}.`);
		expect(document.activeElement).toBe(status);
	});

	it("focuses the status region when the reload after a delete fails", async () => {
		withMachines(USED, REVOKED);
		mocks.removeMachine.mockResolvedValue({ success: true });
		await renderPage();
		await screen.findByText(REVOKED.name);
		mocks.listMachines.mockRejectedValue(new Error("Network unreachable"));

		await deleteIt();

		expect(await screen.findByText(/network unreachable/i)).toBeDefined();
		await waitFor(() =>
			expect(document.activeElement).toBe(screen.getByRole("status")),
		);
	});

	// The row may already be gone server-side (deleted in another tab). Without
	// a reload it would stay here and answer "No such machine" on every retry.
	it("reloads the list when a delete fails", async () => {
		withMachines(REVOKED);
		mocks.removeMachine.mockRejectedValue(new Error("boom"));
		await renderPage();
		await screen.findByText(REVOKED.name);
		const before = mocks.listMachines.mock.calls.length;

		await deleteIt();

		await waitFor(() =>
			expect(mocks.listMachines.mock.calls.length).toBeGreaterThan(before),
		);
	});

	it("does not show a machine that was already removed", async () => {
		withMachines(USED, { ...REVOKED, removed_at: "2026-09-07T00:00:00.000Z" });
		await renderPage();
		await screen.findByText(USED.name);
		expect(screen.queryByText(REVOKED.name)).toBeNull();
	});

	it("shows the empty state when every machine is removed", async () => {
		withMachines({ ...REVOKED, removed_at: "2026-09-07T00:00:00.000Z" });
		await renderPage();
		expect(await screen.findByText("No machines yet")).toBeDefined();
	});

	it("keeps the row and says so when the delete fails", async () => {
		withMachines(REVOKED);
		mocks.removeMachine.mockRejectedValue(new Error("boom"));
		await renderPage();

		await deleteIt();

		expect(await screen.findByRole("alert")).toBeDefined();
		expect(screen.getByText(REVOKED.name)).toBeDefined();
		expect(screen.getByRole("status").textContent).toBe("");
	});
});

describe("MachinesPage when a revoke lands under an open reveal", () => {
	// onlooker-5o4. The status region lives inside the subtree that goes inert
	// while a reveal is open, so a write here is dropped from the accessibility
	// tree with no sign. jsdom does not implement `inert` and so cannot see
	// that half at all - what this pins is the half it can see, that we do not
	// write while the dialog is up and do write once it closes.
	it("holds the announcement until the reveal is dismissed", async () => {
		withMachines(USED);
		let settleRevoke: (value: unknown) => void = () => {};
		mocks.revokeMachine.mockReturnValue(
			new Promise((resolve) => {
				settleRevoke = resolve;
			}),
		);
		mocks.createMachine.mockResolvedValue(MINTED);

		await renderPage();

		// Revoke, and leave it in flight.
		fireEvent.click(await screen.findByRole("button", { name: /^revoke$/i }));
		fireEvent.click(screen.getByRole("button", { name: /yes, revoke/i }));
		await waitFor(() => expect(mocks.revokeMachine).toHaveBeenCalled());

		// Mint on top of it. The guard in MachinesPage's `mint` does not prevent
		// this ordering - the revoke was already in flight when it ran.
		fireEvent.change(screen.getByLabelText(/machine name/i), {
			target: { value: "second laptop" },
		});
		fireEvent.click(screen.getByRole("button", { name: /mint token/i }));
		await screen.findByRole("dialog");

		// Let the revoke land underneath the open dialog.
		withMachines({ ...USED, revoked_at: "2026-09-07T00:00:00.000Z" });
		await act(async () => {
			settleRevoke({ success: true });
		});

		const status = document.querySelector('[role="status"]') as HTMLElement;
		expect(status.textContent).toBe("");

		fireEvent.click(screen.getByRole("button", { name: /saved it/i }));

		await waitFor(() =>
			expect(status.textContent).toBe("Revoked work laptop."),
		);
	});

	it("holds the delete announcement until the reveal is dismissed", async () => {
		withMachines(REVOKED);
		let settleRemove: (value: unknown) => void = () => {};
		mocks.removeMachine.mockReturnValue(
			new Promise((resolve) => {
				settleRemove = resolve;
			}),
		);
		mocks.createMachine.mockResolvedValue(MINTED);

		await renderPage();

		// Delete, and leave it in flight.
		fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
		fireEvent.click(screen.getByRole("button", { name: "Yes, delete" }));
		await waitFor(() => expect(mocks.removeMachine).toHaveBeenCalled());

		fireEvent.change(screen.getByLabelText(/machine name/i), {
			target: { value: "second laptop" },
		});
		fireEvent.click(screen.getByRole("button", { name: /mint token/i }));
		await screen.findByRole("dialog");

		// Let the delete land underneath the open dialog.
		withMachines({ ...REVOKED, removed_at: "2026-09-07T00:00:00.000Z" });
		await act(async () => {
			settleRemove({ success: true });
		});

		const status = document.querySelector('[role="status"]') as HTMLElement;
		expect(status.textContent).toBe("");

		fireEvent.click(screen.getByRole("button", { name: /saved it/i }));

		await waitFor(() =>
			expect(status.textContent).toBe("Deleted stolen laptop."),
		);
	});

	// The ordinary path has to keep working: with no dialog up there is nothing
	// to wait for, and deferring here would delay every announcement forever.
	it("announces immediately when no reveal is open", async () => {
		withMachines(USED);
		mocks.revokeMachine.mockResolvedValue({ success: true });

		await renderPage();

		fireEvent.click(await screen.findByRole("button", { name: /^revoke$/i }));
		withMachines({ ...USED, revoked_at: "2026-09-07T00:00:00.000Z" });
		fireEvent.click(screen.getByRole("button", { name: /yes, revoke/i }));

		const status = document.querySelector('[role="status"]') as HTMLElement;
		await waitFor(() =>
			expect(status.textContent).toBe("Revoked work laptop."),
		);
	});
});

/**
 * The inventory a machine reports, and the three states it can be in.
 *
 * Never reported is not zero plugins, and an install nothing enables is not the
 * same as one whose enablement could not be determined. The page has to keep
 * all three apart, because the underlying data does.
 */
describe("MachinesPage inventory", () => {
	const REPORTED = {
		id: "m5",
		name: "reporting laptop",
		created_at: "2026-09-01T10:00:00.000Z",
		last_used_at: "2026-09-10T10:00:00.000Z",
		revoked_at: null,
		inventory_at: "2026-09-11T02:00:00.000Z",
		plugin_count: 2,
	};

	const DOCUMENT = {
		inventory: {
			schema_version: 1,
			collected_at: "2026-09-11T02:00:00.000Z",
			project: "~/src/onlooker",
			plugins: [
				{
					id: "librarian@onlooker-community",
					scopes: [
						{
							scope: "user",
							version: "0.18.1",
							git_commit_sha: "56057f9c8f39d191711e2c57d11dfa9b105b26bd",
							installed_at: null,
							last_updated: null,
							enabled: true,
						},
						{
							scope: "~/src/ecosystem",
							version: "0.18.0",
							git_commit_sha: "94366e4169d8b4fa84b30ed204bdf6bbfdd5b0c1",
							installed_at: null,
							last_updated: null,
							enabled: null,
						},
					],
				},
				{
					id: "archivist@onlooker-community",
					scopes: [
						{
							scope: "user",
							version: "0.5.0",
							git_commit_sha: null,
							installed_at: null,
							last_updated: null,
							enabled: false,
						},
					],
				},
			],
		},
		inventory_at: "2026-09-11T02:00:00.000Z",
	};

	// Zero plugins is a claim about the machine. Never reported is a claim
	// about what we know, which is nothing.
	it("shows a machine that has never reported as never reported", async () => {
		withMachines(USED);
		render(
			<RevealProvider>
				<RoutedMachinesPage />
				<RevealHost />
			</RevealProvider>,
		);

		expect(await screen.findByText(/never reported/i)).toBeTruthy();
		expect(screen.queryByText(/0 plugins/i)).toBeNull();
	});

	it("shows the plugin count for a machine that has reported", async () => {
		withMachines(REPORTED);
		render(
			<RevealProvider>
				<RoutedMachinesPage />
				<RevealHost />
			</RevealProvider>,
		);

		expect(await screen.findByText(/2 plugins/i)).toBeTruthy();
	});

	// A revoked machine stops answering, inventory included: the API 404s its
	// document by design. Its row outlived that once revoked rows stayed on the
	// page (ONL-231), and the button that came with it opened the 404 and said
	// the machine had never reported, which it had (ONL-232). The count is
	// still true, so it stays; only the control that cannot work goes.
	it("shows a revoked machine's count without offering its document", async () => {
		withMachines({ ...REPORTED, revoked_at: "2026-09-12T10:00:00.000Z" });
		render(
			<RevealProvider>
				<RoutedMachinesPage />
				<RevealHost />
			</RevealProvider>,
		);

		expect(await screen.findByText(/2 plugins/i)).toBeTruthy();
		expect(screen.queryByRole("button", { name: /2 plugins/i })).toBeNull();
	});

	it("does not fetch the document until asked", async () => {
		withMachines(REPORTED);
		render(
			<RevealProvider>
				<RoutedMachinesPage />
				<RevealHost />
			</RevealProvider>,
		);

		await screen.findByText(/2 plugins/i);
		// The whole point of the browse-then-detail split: rendering the list
		// must not pull every machine's inventory.
		expect(mocks.getMachineInventory).not.toHaveBeenCalled();
	});

	it("lists every scope a plugin is installed at, with its own version", async () => {
		withMachines(REPORTED);
		mocks.getMachineInventory.mockResolvedValue(DOCUMENT);
		render(
			<RevealProvider>
				<RoutedMachinesPage />
				<RevealHost />
			</RevealProvider>,
		);

		fireEvent.click(await screen.findByRole("button", { name: /2 plugins/i }));

		expect(await screen.findByText("0.18.1")).toBeTruthy();
		expect(screen.getByText("0.18.0")).toBeTruthy();
		expect(screen.getByText("~/src/ecosystem")).toBeTruthy();
	});

	it("labels enablement only where it is known", async () => {
		withMachines(REPORTED);
		mocks.getMachineInventory.mockResolvedValue(DOCUMENT);
		render(
			<RevealProvider>
				<RoutedMachinesPage />
				<RevealHost />
			</RevealProvider>,
		);

		fireEvent.click(await screen.findByRole("button", { name: /2 plugins/i }));

		await screen.findByText("0.18.1");
		expect(screen.getByText(/^enabled$/i)).toBeTruthy();
		// An install nothing switches on does nothing, and saying so is the
		// distinction #97 was filed over.
		expect(screen.getByText(/^inert$/i)).toBeTruthy();
		// A scope whose enablement could not be determined says nothing at all.
		// At 28 plugins every project scope but the one that synced is
		// unknowable, so a chip per unknown was most of the page saying it had
		// no information. Absence carries that better than a word does.
		expect(screen.queryByText(/^unknown$/i)).toBeNull();
	});

	// The row itself still has to be there. Dropping the label must not drop
	// the install - an unknowable enablement is still a real thing installed
	// at a real version, and it is the only evidence that scope exists.
	it("still lists a scope whose enablement is unknown", async () => {
		withMachines(REPORTED);
		mocks.getMachineInventory.mockResolvedValue(DOCUMENT);
		render(
			<RevealProvider>
				<RoutedMachinesPage />
				<RevealHost />
			</RevealProvider>,
		);

		fireEvent.click(await screen.findByRole("button", { name: /2 plugins/i }));

		// The 0.18.0 scope in DOCUMENT is the one carrying enabled: null.
		expect(await screen.findByText("0.18.0")).toBeTruthy();
		expect(screen.getByText("~/src/ecosystem")).toBeTruthy();
	});

	it("reports a failure to load the document rather than showing nothing", async () => {
		withMachines(REPORTED);
		mocks.getMachineInventory.mockRejectedValue(new Error("network down"));
		render(
			<RevealProvider>
				<RoutedMachinesPage />
				<RevealHost />
			</RevealProvider>,
		);

		fireEvent.click(await screen.findByRole("button", { name: /2 plugins/i }));

		expect(await screen.findByRole("alert")).toBeTruthy();
	});
});

/**
 * The org picker on the mint form, and the resolved name on an existing
 * machine's row. Both read off listOrgs rather than a field machinesApi
 * sends, because org_id is an id and this page already has the names.
 */
describe("MachinesPage org picker", () => {
	it("offers the caller's orgs when minting a token", async () => {
		withMachines();
		mocks.listOrgs.mockResolvedValue({ orgs: [ORG_ACME] });
		await renderPage();

		expect(await screen.findByLabelText(/org/i)).toBeInTheDocument();
		expect(
			await screen.findByRole("option", { name: "Acme" }),
		).toBeInTheDocument();
	});

	it("defaults to no org, which mints a private-only token", async () => {
		withMachines();
		mocks.listOrgs.mockResolvedValue({ orgs: [ORG_ACME] });
		await renderPage();

		const select = await screen.findByLabelText(/org/i);
		// A token that can push to an org is the wider credential; the default
		// is the narrower one.
		expect((select as HTMLSelectElement).value).toBe("");
	});

	it("shows which org an existing machine pushes to", async () => {
		withMachines({ ...USED, org_id: ORG_ACME.id });
		mocks.listOrgs.mockResolvedValue({ orgs: [ORG_ACME] });
		await renderPage();

		// Matches lessons-page.test.tsx's own ":not(option)" idiom: the
		// picker's own <option>Acme</option> is a second match for the bare
		// text, and the row's chip is the one this test is actually about.
		expect(
			await screen.findByText("Acme", { selector: ":not(option)" }),
		).toBeInTheDocument();
	});

	// An account in no org sees only the private option - there is nothing
	// else for the picker to offer.
	it("offers only the private option when the account is in no org", async () => {
		withMachines();
		mocks.listOrgs.mockResolvedValue({ orgs: [] });
		await renderPage();

		const select = (await screen.findByLabelText(/org/i)) as HTMLSelectElement;
		expect(select.options).toHaveLength(1);
	});

	it("mints with no org_id when the picker is left on its default", async () => {
		withMachines();
		mocks.listOrgs.mockResolvedValue({ orgs: [ORG_ACME] });
		mocks.createMachine.mockResolvedValue(MINTED);
		await renderPage();

		fireEvent.change(screen.getByLabelText(/machine name/i), {
			target: { value: "second laptop" },
		});
		fireEvent.click(screen.getByRole("button", { name: /mint token/i }));

		await waitFor(() =>
			expect(mocks.createMachine).toHaveBeenCalledWith("second laptop", null),
		);
	});

	it("mints with the chosen org_id when an org is selected", async () => {
		withMachines();
		mocks.listOrgs.mockResolvedValue({ orgs: [ORG_ACME] });
		mocks.createMachine.mockResolvedValue(MINTED);
		await renderPage();

		fireEvent.change(screen.getByLabelText(/machine name/i), {
			target: { value: "second laptop" },
		});
		fireEvent.change(await screen.findByLabelText(/org/i), {
			target: { value: ORG_ACME.id },
		});
		fireEvent.click(screen.getByRole("button", { name: /mint token/i }));

		await waitFor(() =>
			expect(mocks.createMachine).toHaveBeenCalledWith(
				"second laptop",
				ORG_ACME.id,
			),
		);
	});
});
