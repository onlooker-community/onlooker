import { PERIOD_WEEKS, periodOf } from "@onlooker/plugin-health";
import type { TimingWeek } from "../api/pluginsApi";
import { formatDuration, weeksAlt } from "../lib/pluginSpeed";
import { PALETTE, RUN_TIME_MARK } from "./palette";

// A plugin's typical run, one bar per week (ONL-368), with a mark at the
// slowest typical run. The last PERIOD_WEEKS weeks are filled and the ones
// before only outlined: a difference of shape, not hue, so it holds in both
// themes. A week with too few runs has no bar, not a short one.

const BAR = 32;
const GAP = 8;
const HEIGHT = 120;
/** Room above the tallest mark for its label. */
const TOP = 16;

export default function RunTimeChart({ weeks }: { weeks: TimingWeek[] }) {
	const periods = weeks.map((week) => periodOf(week));
	const scale = Math.max(
		1,
		...periods.map((p) => p.p95_ms ?? p.median_ms ?? 0),
	);
	const recentFrom = weeks.length - PERIOD_WEEKS;
	const y = (ms: number) => TOP + HEIGHT - (ms / scale) * HEIGHT;
	const width = weeks.length * (BAR + GAP);

	return (
		<figure style={{ margin: 0 }}>
			<div role="img" aria-label={weeksAlt(weeks)}>
				<svg
					aria-hidden="true"
					viewBox={`0 0 ${width} ${TOP + HEIGHT + 24}`}
					width="100%"
					style={{ display: "block", maxWidth: "40rem" }}
				>
					{weeks.map((week, i) => {
						const { median_ms, p95_ms } = periods[i] ?? periodOf(week);
						const x = i * (BAR + GAP);
						const recent = i >= recentFrom;
						return (
							<g key={week.week_start}>
								<line
									x1={x}
									x2={x + BAR}
									y1={TOP + HEIGHT}
									y2={TOP + HEIGHT}
									stroke={PALETTE.border}
									strokeWidth={2}
								/>
								{median_ms === null ? null : (
									<rect
										data-testid="run-bar"
										data-recent={recent}
										x={x + 1}
										y={y(median_ms)}
										width={BAR - 2}
										height={TOP + HEIGHT - y(median_ms)}
										fill={recent ? PALETTE.accent : "none"}
										stroke={PALETTE.accent}
										strokeWidth={2}
									/>
								)}
								{p95_ms === null ? null : (
									<line
										x1={x}
										x2={x + BAR}
										y1={y(p95_ms)}
										y2={y(p95_ms)}
										stroke={RUN_TIME_MARK}
										strokeWidth={3}
									/>
								)}
								<text
									x={x + BAR / 2}
									y={TOP + HEIGHT + 18}
									textAnchor="middle"
									fontSize="12"
									fill={PALETTE.muted}
								>
									{median_ms === null ? "–" : formatDuration(median_ms)}
								</text>
							</g>
						);
					})}
				</svg>
			</div>
			<figcaption style={{ color: PALETTE.muted, fontSize: "0.85em" }}>
				Bar height is the typical run that week, and the line across each bar is
				the slowest typical run. The last {PERIOD_WEEKS} weeks are filled. A
				week with fewer runs than it takes to say has no bar.
			</figcaption>
		</figure>
	);
}
