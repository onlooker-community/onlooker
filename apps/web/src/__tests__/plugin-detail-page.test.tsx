import { AuthApiError } from "@onlooker/auth-react";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getPlugin: vi.fn(), listLabels: vi.fn() }));
vi.mock("../api/pluginsApi", () => ({ getPlugin: mocks.getPlugin }));
vi.mock("../api/labelsApi", async () => {
	const actual =
		await vi.importActual<typeof import("../api/labelsApi")>(
			"../api/labelsApi",
		);
	return { ...actual, listLabels: mocks.listLabels };
});

const { default: PluginDetailPage } = await import("../pages/PluginDetailPage");

const SCOPE = {
	scope: "user",
	git_commit_sha: null,
	installed_at: null,
	last_updated: null,
	enabled: true,
};

function detail(overrides: Record<string, unknown> = {}) {
	return {
		name: "librarian",
		window: { start: "2026-09-14", weeks: 12 },
		weeks: Array.from({ length: 12 }, (_, i) => ({
			week_start: `2026-09-${14 + i}`,
			sessions: i < 4 ? 0 : 10,
			failed_sessions: i < 8 ? 0 : 3,
		})),
		failed_sessions: [
			{
				machine_id: "m1",
				session_id: "s1",
				started_at: "2026-12-08T15:00:00Z",
				failed: 2,
				machine_name: "work laptop",
				projects: [{ key: "aaaaaaaaaaaa", basis: "remote" }],
			},
		],
		machines: [
			{
				machine_id: "m1",
				machine_name: "work laptop",
				inventory_at: "2026-12-09T12:00:00Z",
				scopes: [{ ...SCOPE, version: "0.7.1" }],
			},
			{
				machine_id: "m2",
				machine_name: "desk",
				inventory_at: "2026-12-09T12:00:00Z",
				scopes: [{ ...SCOPE, version: "0.6.4" }],
			},
		],
		reporting_machines: 2,
		...overrides,
	};
}

function renderAt(path = "/plugins/librarian") {
	return render(
		<MemoryRouter initialEntries={[path]}>
			<Routes>
				<Route path="/plugins/:name" element={<PluginDetailPage />} />
			</Routes>
		</MemoryRouter>,
	);
}

// Braces, not an arrow expression: vitest runs a function a beforeEach returns
// as that test's cleanup, and mockReset returns the mock itself.
beforeEach(() => {
	mocks.getPlugin.mockReset();
	mocks.listLabels.mockReset();
	mocks.listLabels.mockResolvedValue(new Map());
});

describe("PluginDetailPage", () => {
	it("leads with the finding and links the docs for an Onlooker plugin", async () => {
		mocks.getPlugin.mockResolvedValue(detail());
		renderAt();

		expect(await screen.findByTestId("plugin-finding")).toHaveTextContent(
			"Failed in 12 of 40 sessions over the last 4 weeks, up from 0 of 40.",
		);
		expect(screen.getByRole("link", { name: /Docs/ })).toHaveAttribute(
			"href",
			"https://onlooker.dev/plugins/librarian",
		);
		expect(mocks.getPlugin).toHaveBeenCalledWith(
			"librarian",
			Intl.DateTimeFormat().resolvedOptions().timeZone,
		);
	});

	// futureplugin emits nothing the schema knows, so onlooker.dev has no
	// page for it, and a link would 404.
	it("links no docs for a plugin the schema doesn't know", async () => {
		mocks.getPlugin.mockResolvedValue(detail({ name: "futureplugin" }));
		renderAt("/plugins/futureplugin");
		await screen.findByTestId("plugin-finding");
		expect(
			screen.queryByRole("link", { name: /Docs/ }),
		).not.toBeInTheDocument();
	});

	it("links each failed session to its own page", async () => {
		mocks.getPlugin.mockResolvedValue(detail());
		renderAt();
		const list = await screen.findByTestId("failed-sessions");
		const link = within(list).getAllByRole("link")[0];
		expect(link).toHaveAttribute("href", "/sessions/m1/s1");
		expect(list).toHaveTextContent("work laptop");
		expect(list).toHaveTextContent("Failed 2×");
	});

	it("says when machines disagree about the version", async () => {
		mocks.getPlugin.mockResolvedValue(detail());
		renderAt();
		expect(
			await screen.findByText("1 machine on 0.7.1, 1 on 0.6.4."),
		).toBeInTheDocument();
	});

	it("tells unreported apart from not installed", async () => {
		mocks.getPlugin.mockResolvedValue(
			detail({ machines: [], reporting_machines: 0 }),
		);
		const { unmount } = renderAt();
		expect(
			await screen.findByText("No machine has reported its installed plugins."),
		).toBeInTheDocument();
		unmount();

		mocks.getPlugin.mockResolvedValue(
			detail({ machines: [], reporting_machines: 3 }),
		);
		renderAt();
		expect(
			await screen.findByText(
				"Not installed on any machine that reports its plugins.",
			),
		).toBeInTheDocument();
	});

	it("says no session failed rather than showing an empty list", async () => {
		mocks.getPlugin.mockResolvedValue(detail({ failed_sessions: [] }));
		renderAt();
		expect(
			await screen.findByText("No session failed in the last 12 weeks."),
		).toBeInTheDocument();
	});

	it("renders not-found for an unknown plugin", async () => {
		mocks.getPlugin.mockRejectedValue(
			new AuthApiError(404, "not_found", "No such plugin"),
		);
		renderAt("/plugins/nobody");
		expect(
			await screen.findByText("No plugin by that name has reported anything."),
		).toBeInTheDocument();
	});

	it("shows the error when the read fails", async () => {
		mocks.getPlugin.mockRejectedValue(new Error("boom"));
		renderAt();
		expect(await screen.findByRole("alert")).toBeInTheDocument();
	});
});
