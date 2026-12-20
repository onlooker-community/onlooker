import { NavLink } from "react-router-dom";
import { PALETTE } from "./palette";

/**
 * A strip of tabs between pages that read the same thing different ways.
 *
 * Real links, so each view has its own address, and NavLink marks the one on
 * screen with aria-current="page". `end` on each, or /sessions would also
 * match /sessions/time. Rendered above each view by App's route table rather
 * than inside the pages, so every state a page can be in, empty and failed
 * included, keeps the way to the others.
 */
type View = { to: string; label: string };

function ViewTabs({
	label,
	testId,
	views,
}: {
	label: string;
	testId: string;
	views: readonly View[];
}) {
	return (
		<nav
			aria-label={label}
			data-testid={testId}
			style={{
				display: "flex",
				flexWrap: "wrap",
				gap: "var(--space-5)",
				marginBottom: "var(--space-5)",
				borderBottom: `2px solid ${PALETTE.border}`,
			}}
		>
			{views.map((view) => (
				<NavLink
					key={view.to}
					to={view.to}
					end
					style={({ isActive }) => ({
						display: "inline-flex",
						alignItems: "center",
						// A touch target, as the header's nav links are.
						minHeight: "44px",
						fontFamily: "var(--font-data)",
						fontSize: "var(--text-data-md)",
						letterSpacing: "1px",
						textTransform: "uppercase",
						textDecoration: "none",
						whiteSpace: "nowrap",
						color: isActive ? PALETTE.accent : PALETTE.muted,
						fontWeight: isActive ? 700 : 400,
						// Not by color alone: the current view is also underlined.
						borderBottom: `2px solid ${isActive ? PALETTE.accent : "transparent"}`,
						marginBottom: "-2px",
					})}
				>
					{view.label}
				</NavLink>
			))}
		</nav>
	);
}

/**
 * The ways to read the Sessions section: one session per row, when the time
 * went (ONL-332), who started it (ONL-364), how tool calls went (ONL-377), or
 * how full the context got (ONL-380).
 */
export function SessionViewTabs() {
	return (
		<ViewTabs
			label="Session views"
			testId="session-view-tabs"
			views={[
				{ to: "/sessions", label: "List" },
				{ to: "/sessions/time", label: "By time" },
				{ to: "/sessions/starters", label: "By starter" },
				{ to: "/sessions/tools", label: "By tool" },
				{ to: "/sessions/context", label: "By context" },
			]}
		/>
	);
}

/**
 * Plugins and what its gates decided (ONL-371). Gates splits the Plugins
 * page's counts, and the header shows only Plugins, so these tabs are the
 * way between the two (ONL-372).
 */
export function PluginViewTabs() {
	return (
		<ViewTabs
			label="Plugin views"
			testId="plugin-view-tabs"
			views={[
				{ to: "/plugins", label: "Plugins" },
				{ to: "/gates", label: "Gates" },
			]}
		/>
	);
}

/** Projects and what they cost (ONL-343), for the reason Plugins' tabs give. */
export function ProjectViewTabs() {
	return (
		<ViewTabs
			label="Project views"
			testId="project-view-tabs"
			views={[
				{ to: "/projects", label: "Projects" },
				{ to: "/spend", label: "Spend" },
			]}
		/>
	);
}
