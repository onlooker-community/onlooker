// What the weekly bar charts share: FailureRateChart (ONL-327) and
// GateWeekChart (ONL-371) draw the same twelve weeks at the same size, so a
// week sits in the same place on the Plugins and Gates pages.

export const BAR = 32;
export const GAP = 8;
export const HEIGHT = 120;

// The same visually-hidden recipe SessionsPage uses. Each chart's bars are
// aria-hidden, and a table styled with this is what a screen reader gets.
export const HIDDEN = {
	position: "absolute",
	width: "1px",
	height: "1px",
	margin: "-1px",
	padding: 0,
	overflow: "hidden",
	clip: "rect(0, 0, 0, 0)",
	whiteSpace: "nowrap",
	border: 0,
} as const;

export function weekLabel(weekStart: string): string {
	// A local date, not an instant: no "Z", so the reader's zone doesn't move it.
	return new Date(`${weekStart}T00:00:00`).toLocaleDateString(undefined, {
		month: "short",
		day: "numeric",
	});
}
