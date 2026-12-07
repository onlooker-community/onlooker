import type { PluginWeek } from "../api/pluginsApi";
import { percent, weeklyRates } from "../lib/pluginTrend";
import { PALETTE } from "./palette";

// One plugin's failure rate, one bar per week (ONL-327). Bar height is the
// share of sessions that failed. The session count sits under each bar, so a
// 100% week built on one session reads as thin rather than alarming.

const BAR = 32;
const GAP = 8;
const HEIGHT = 120;
/** So a week that ran without failing still shows a bar, distinct from a gap. */
const FLOOR = 2;

// The same visually-hidden recipe SessionsPage uses.
const HIDDEN = {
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

function weekLabel(weekStart: string): string {
	// A local date, not an instant: no "Z", so the reader's zone doesn't move it.
	return new Date(`${weekStart}T00:00:00`).toLocaleDateString(undefined, {
		month: "short",
		day: "numeric",
	});
}

export default function FailureRateChart({ weeks }: { weeks: PluginWeek[] }) {
	const rates = weeklyRates(weeks);
	const width = weeks.length * (BAR + GAP);

	return (
		<figure style={{ margin: 0 }}>
			<svg
				aria-hidden="true"
				viewBox={`0 0 ${width} ${HEIGHT + 24}`}
				width="100%"
				style={{ display: "block", maxWidth: "40rem" }}
			>
				{weeks.map((week, i) => {
					const rate = rates[i];
					const x = i * (BAR + GAP);
					const h = rate === null ? 0 : Math.max(FLOOR, rate * HEIGHT);
					return (
						<g key={week.week_start}>
							<line
								x1={x}
								x2={x + BAR}
								y1={HEIGHT}
								y2={HEIGHT}
								stroke={PALETTE.border}
								strokeWidth={2}
							/>
							{rate === null ? null : (
								<rect
									data-testid="rate-bar"
									x={x}
									y={HEIGHT - h}
									width={BAR}
									height={h}
									fill={rate > 0 ? PALETTE.danger : PALETTE.accent}
								/>
							)}
							<text
								x={x + BAR / 2}
								y={HEIGHT + 18}
								textAnchor="middle"
								fontSize="12"
								fill={PALETTE.muted}
							>
								{week.sessions}
							</text>
						</g>
					);
				})}
			</svg>
			<table style={HIDDEN}>
				<caption>Failure rate by week</caption>
				<thead>
					<tr>
						<th scope="col">Week of</th>
						<th scope="col">Failed sessions</th>
					</tr>
				</thead>
				<tbody>
					{weeks.map((week, i) => {
						const rate = rates[i];
						return (
							<tr key={week.week_start}>
								<th scope="row">{weekLabel(week.week_start)}</th>
								<td>
									{rate === null
										? "No sessions"
										: `${week.failed_sessions} of ${week.sessions} · ${percent(rate)}`}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
			<figcaption style={{ color: PALETTE.muted, fontSize: "0.85em" }}>
				Bar height is the share of sessions that failed. The number under each
				bar is how many sessions ran it.
			</figcaption>
		</figure>
	);
}
