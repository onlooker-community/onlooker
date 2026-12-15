import type { BranchState } from "../api/sessionsApi";
import { markOf } from "../lib/gitContext";
import { PALETTE } from "./palette";

// A branch's merged status as a plate and a badge (ONL-360). Each state has
// its own glyph and words, so none is told by color alone; unknown is an
// outline, never a fill, so it can't read as open.

/** The 32px plate at the start of a timeline row. Decorative: the badge says it. */
export function BranchPlate({ state }: { state: BranchState }) {
	const mark = markOf(state);
	return (
		<span
			aria-hidden="true"
			data-state={state}
			style={{
				display: "flex",
				alignItems: "center",
				justifyContent: "center",
				flex: "none",
				width: "28px",
				height: "28px",
				background: mark.fill ?? "transparent",
				color: mark.fill ? PALETTE.plateInk : "var(--ink)",
				border: `2px solid ${mark.fill ? PALETTE.plateInk : PALETTE.border}`,
				fontFamily: "var(--font-display)",
				// Abaddon is crisp only at 16, 32 and 48px.
				fontSize: "var(--text-display-md)",
				lineHeight: 1,
			}}
		>
			{mark.glyph}
		</span>
	);
}

/** The status in words, on the same fill as the plate. */
export function BranchBadge({
	state,
	text,
}: {
	state: BranchState;
	text: string;
}) {
	const mark = markOf(state);
	return (
		<span
			data-testid="branch-badge"
			style={{
				display: "inline-block",
				padding: "0.15rem 0.5rem",
				background: mark.fill ?? "transparent",
				color: mark.fill ? PALETTE.plateInk : "var(--ink)",
				border: `2px solid ${mark.fill ? PALETTE.plateInk : PALETTE.border}`,
				fontFamily: "var(--font-data)",
				fontSize: "var(--text-data-sm)",
				letterSpacing: "1px",
				textTransform: "uppercase",
				whiteSpace: "nowrap",
			}}
		>
			{text}
		</span>
	);
}
