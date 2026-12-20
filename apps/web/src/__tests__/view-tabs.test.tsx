import { render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import {
	PluginViewTabs,
	ProjectViewTabs,
	SessionViewTabs,
} from "../components/ViewTabs";

// ONL-372. One tab strip, three groups: the header shows one link per group,
// so these tabs are the only way from Plugins to Gates and Projects to Spend.
const GROUPS: [string, () => ReactElement, string, [string, string][]][] = [
	[
		"Session views",
		SessionViewTabs,
		"session-view-tabs",
		[
			["List", "/sessions"],
			["By time", "/sessions/time"],
			["By starter", "/sessions/starters"],
			["By tool", "/sessions/tools"],
			["By context", "/sessions/context"],
		],
	],
	[
		"Plugin views",
		PluginViewTabs,
		"plugin-view-tabs",
		[
			["Plugins", "/plugins"],
			["Gates", "/gates"],
		],
	],
	[
		"Project views",
		ProjectViewTabs,
		"project-view-tabs",
		[
			["Projects", "/projects"],
			["Spend", "/spend"],
		],
	],
];

function renderAt(path: string, Tabs: () => ReactElement) {
	return render(
		<MemoryRouter initialEntries={[path]}>
			<Tabs />
		</MemoryRouter>,
	);
}

describe.each(GROUPS)("%s", (label, Tabs, testId, views) => {
	it("links each view, under its own label and test id", () => {
		renderAt(views[0][1], Tabs);
		const nav = screen.getByRole("navigation", { name: label });
		expect(nav.getAttribute("data-testid")).toBe(testId);
		expect(
			within(nav)
				.getAllByRole("link")
				.map((link) => [link.textContent, link.getAttribute("href")]),
		).toEqual(views);
	});

	it.each(views)("marks %s, and only it, on %s", (name, path) => {
		renderAt(path, Tabs);
		const current = screen
			.getAllByRole("link")
			.filter((link) => link.getAttribute("aria-current") === "page");
		expect(current.map((link) => link.textContent)).toEqual([name]);
	});
});
