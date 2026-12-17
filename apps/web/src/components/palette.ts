// Values are CSS custom properties from @onlooker/brand, resolved at render
// time - React inline styles pass var() through untouched. Plates are constant
// across themes; the text accents shift. See the brand spec.
//
// Lifted here from form.tsx so ui.tsx imports the same object rather than
// re-deriving it. The plate/accent distinction below is the thing being
// protected: getting it wrong once cost a 1.35-contrast bug.
export const PALETTE = {
	// A plate is a filled background and is constant across themes; an accent
	// is ink on a ground and shifts. One key cannot be both - using the plate
	// as text put links at 1.35 contrast in day mode.
	plateTeal: "var(--plate-teal)",
	plateRed: "var(--plate-red)",
	plateInk: "var(--plate-ink)",
	accent: "var(--teal)",
	danger: "var(--red)",
	// Not var(--edge): TextField's --ground fill sits on --panel when
	// nested in AuthCard (signup, forgot-password, reset-password) - the
	// mirror of AuthCard's own case, same 1.70/1.37 fallback-free edge.
	// On the settings page, which has no AuthCard wrapper, it sits
	// directly on the page's own --ground - fill and surrounding are
	// identical there, so the border is the only boundary at all.
	// ink-dim clears every one of these. (LoginPage is hand-rolled and
	// doesn't use TextField at all - see Task 4.)
	border: "var(--ink-dim)",
	borderError: "var(--red)",
	muted: "var(--ink-dim)",
	track: "var(--panel)",
} as const;

/**
 * The five steps of a time heatmap, fill and the ink that reads on it. Kept
 * out of PALETTE, whose exact shape palette.test.ts pins. Shared by the
 * Sessions page's By time view and a machine's 14-day strip, so a level means
 * the same color on both.
 */
export const HEAT: Record<0 | 1 | 2 | 3 | 4, { fill: string; ink: string }> = {
	0: { fill: "var(--heat-none)", ink: PALETTE.muted },
	1: { fill: "var(--heat-low)", ink: "var(--heat-ink-low)" },
	2: { fill: "var(--heat-mid)", ink: "var(--heat-ink-low)" },
	3: { fill: "var(--heat-high)", ink: "var(--heat-ink-high)" },
	4: { fill: "var(--heat-peak)", ink: "var(--heat-ink-high)" },
};

/**
 * The By starter view's two series (ONL-364): session time a person started,
 * and time an agent or script started. Kept out of PALETTE for the reason HEAT
 * is. Not --teal and --gold: those are 1.07:1 apart in day, so the pair would
 * be told apart by hue alone. Every use puts a label beside the color too.
 */
export const SERIES = {
	you: "var(--series-you)",
	agent: "var(--series-agent)",
} as const;

/**
 * The plate behind each plugin verdict (ONL-368): plates, so constant across
 * themes, with plate-ink on them. Gold is the plate the brand keeps for "look
 * at this" that isn't a failure. Too few to say has no plate fill, only the
 * edge, so it doesn't read as a verdict. Every use puts the words beside it.
 */
export const VERDICT_PLATE = {
	both: "var(--plate-red)",
	slower: "var(--plate-gold)",
	failing: "var(--plate-red)",
	fine: "var(--plate-teal)",
	thin: "transparent",
} as const;

/** The run-time chart's slowest-typical mark, ink on the bar's ground. */
export const RUN_TIME_MARK = "var(--ink-hi)";

/**
 * How tribunal and assayer judged work (ONL-374), one fill per kind of
 * result. Kept out of PALETTE for the reason HEAT is. Every use puts the
 * words beside the color, in a legend and a hidden table.
 *
 * - good (accepted, corroborated): --heat-high, the Gates page's "passed",
 *   so a good result is the same teal on both pages. 6.3:1 off the night
 *   ground and 3.7:1 off the day one.
 * - bad (rejected, contradicted): --mark, not --red. --red is a text accent
 *   tuned to read as ink, and at night it sits 1.24:1 from --heat-high in
 *   lightness, so the pair would be told apart by hue alone. --mark is 1.77:1
 *   from --heat-high in both themes and 3.5:1 or more off either ground.
 * - look at this, not a failure (ran out of iterations, unverified): the gold
 *   plate, as the Gates page's "held". 3.4:1 or more from --mark and 1.9:1
 *   or more from --heat-high in both themes. Like "held", it sits close to the
 *   day ground (1.07:1), so a bar that is all gold leans on its baseline.
 * - neutral (aborted): --edge, constant across themes, 3:1 or more off
 *   either ground. Aborted is neither tribunal's verdict nor a failure.
 * - other: --ink-dim, the muted ink. Rare by design; the words carry it.
 */
export const QUALITY_FILL = {
	good: "var(--heat-high)",
	bad: "var(--mark)",
	notice: "var(--plate-gold)",
	neutral: "var(--edge)",
	other: "var(--ink-dim)",
} as const;

/**
 * The score chart's marks (ONL-374). The middle half is --edge, neutral,
 * because a score is not an outcome and shouldn't borrow good or bad. The
 * median dot is the run-time chart's ink. The threshold is --gold, a text
 * accent, since a line is ink on the ground: 12:1 at night and 7.5:1 by day.
 */
export const SCORE_MARK = {
	spread: "var(--edge)",
	median: RUN_TIME_MARK,
	threshold: "var(--gold)",
} as const;
