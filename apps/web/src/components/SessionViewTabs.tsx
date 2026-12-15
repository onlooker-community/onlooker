import { NavLink } from "react-router-dom";
import { PALETTE } from "./palette";

/**
 * The ways to read the Sessions section: one session per row, when the time
 * went (ONL-332), or who started it (ONL-364).
 *
 * Real links, so each view has its own address, and NavLink marks the one on
 * screen with aria-current="page". `end` on each, or /sessions would also
 * match /sessions/time. Rendered above each view by App's route table rather
 * than inside the pages, so every state a page can be in, empty and failed
 * included, keeps the way to the others.
 */
const VIEWS = [
	{ to: "/sessions", label: "List" },
	{ to: "/sessions/time", label: "By time" },
	{ to: "/sessions/starters", label: "By starter" },
] as const;

export default function SessionViewTabs() {
	return (
		<nav
			aria-label="Session views"
			data-testid="session-view-tabs"
			style={{
				display: "flex",
				flexWrap: "wrap",
				gap: "var(--space-5)",
				marginBottom: "var(--space-5)",
				borderBottom: `2px solid ${PALETTE.border}`,
			}}
		>
			{VIEWS.map((view) => (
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
