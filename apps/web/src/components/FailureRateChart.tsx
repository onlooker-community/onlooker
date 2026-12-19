import type { PluginWeek } from "../api/pluginsApi";
import { percent, weeklyRates } from "../lib/pluginTrend";
import { PALETTE } from "./palette";
import { BAR, GAP, HEIGHT, HIDDEN, weekLabel } from "./weekBars";

// One plugin's failure rate, one bar per week (ONL-327). Bar height is the
// share of sessions that failed. The session count sits under each bar, so a
// 100% week built on one session reads as thin rather than alarming.

/** So a week that ran without failing still shows a bar, distinct from a gap. */
const FLOOR = 2;

/** What the chart's text alternative and caption call a bar. */
export interface ChartWords {
	caption: string;
	column: string;
	note: string;
}

const FAILURE_WORDS: ChartWords = {
	caption: "Failure rate by week",
	column: "Failed sessions",
	note: "Bar height is the share of sessions that failed. The number under each bar is how many sessions ran it.",
};

export default function FailureRateChart({
	weeks,
	words = FAILURE_WORDS,
}: {
	weeks: PluginWeek[];
	/** The loop trend (ONL-377) draws the same bars for looped sessions. */
	words?: ChartWords;
}) {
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
				<caption>{words.caption}</caption>
				<thead>
					<tr>
						<th scope="col">Week of</th>
						<th scope="col">{words.column}</th>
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
				{words.note}
			</figcaption>
		</figure>
	);
}
