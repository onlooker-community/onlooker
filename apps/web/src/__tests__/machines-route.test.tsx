import { render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

// auth and machinesApi are both stubbed; everything between them - App's route
// table, RequireAuth, AppShell - stays real. machines-page.test.tsx covers what
// the page does, so the only assertions here are about reaching it at all.
vi.mock("../auth", () => ({
	auth: {
		RequireAuth: ({ children }: { children: unknown }) => children,
		useAuth: () => ({
			user: { id: "u1", email: "someone@example.com" },
			logout: vi.fn(),
			refresh: vi.fn(),
			sessionExpiresAt: null,
			sessionExpiringSoon: false,
		}),
	},
}));

vi.mock("../api/machinesApi", () => ({
	MACHINE_ENDPOINTS: { machines: "/api/machines" },
	listMachines: vi.fn().mockResolvedValue({ machines: [] }),
	createMachine: vi.fn(),
	revokeMachine: vi.fn(),
}));

const { default: App } = await import("../App");

describe("/machines", () => {
	it("renders the machines page inside the app shell", async () => {
		render(
			<MemoryRouter initialEntries={["/machines"]}>
				<App />
			</MemoryRouter>,
		);

		expect(await screen.findByLabelText(/machine name/i)).toBeDefined();
		// The shell, not just the page: /machines is the first route to mount
		// AppShell, so this is where a missing wrapper would show up.
		const bar = screen.getByRole("navigation", { name: /sections/i });
		expect(
			screen.getByRole("heading", { level: 1, name: "Machines" }),
		).toBeDefined();
		// Machines lives in the closed account menu since ONL-372, so nothing in
		// the bar may claim to be the current page.
		await waitFor(() =>
			expect(
				within(bar)
					.getAllByRole("link")
					.filter((link) => link.getAttribute("aria-current") === "page"),
			).toEqual([]),
		);
	});
});
