import type { Gate } from "@onlooker/plugin-health";
import type { GateWeek } from "../api/gatesApi";
import { HEAT, PALETTE } from "./palette";
import { BAR, GAP, HEIGHT, HIDDEN, weekLabel } from "./weekBars";

// One gate's decisions, one stacked bar per week (ONL-371). Bottom to top:
// held (blocked or flagged), passed, skipped. Governor's decision is in a
// payload the summary doesn't keep, so its bar is one `checked` series.
//
// Errors are not in the stack. A broken evaluator errors on every call, and
// 200 errors on top of 14 holds would flatten the holds to a sliver. A week
// with errors shows their count under the bar instead, beside the session
// count. Every color has its words in the legend and the hidden table.
//
// Held is gold, the plate the brand keeps for "look at this" that isn't a
// failure. It was --teal, which sits beside --heat-high in both themes, and a
// hold couldn't be told from a pass on the page.

type Segment = "held" | "passed" | "skipped" | "checked";

const COLOR: Record<Segment, string> = {
	held: "var(--plate-gold)",
	passed: HEAT[3].fill,
	skipped: HEAT[1].fill,
	checked: HEAT[3].fill,
};

const LABEL: Record<Segment, string> = {
	held: "Held",
	passed: "Passed",
	skipped: "Skipped",
	checked: "Checked",
};

function segmentsOf(gate: Gate, week: GateWeek): [Segment, number][] {
	if (gate === "governor") return [["checked", week.checked]];
	return [
		["held", week.blocked + week.flagged],
		["passed", week.passed],
		["skipped", week.skipped],
	];
}

/** Under each bar: the sessions, then any errors on a line of their own. */
const LINE = 18;

export default function GateWeekChart({
	gate,
	weeks,
}: {
	gate: Gate;
	weeks: GateWeek[];
}) {
	const stacks = weeks.map((week) => segmentsOf(gate, week));
	const tallest = Math.max(
		1,
		...stacks.map((s) => s.reduce((sum, [, n]) => sum + n, 0)),
	);
	const width = weeks.length * (BAR + GAP);
	const shown = [...new Set(stacks.flatMap((s) => s.map(([key]) => key)))];

	return (
		<figure style={{ margin: 0 }}>
			<svg
				aria-hidden="true"
				viewBox={`0 0 ${width} ${HEIGHT + LINE * 2 + 6}`}
				width="100%"
				style={{ display: "block", maxWidth: "40rem" }}
			>
				{weeks.map((week, i) => {
					const x = i * (BAR + GAP);
					let top = HEIGHT;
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
							{stacks[i].map(([key, n]) => {
								if (n === 0) return null;
								const h = Math.max(1, (n / tallest) * HEIGHT);
								top -= h;
								return (
									<rect
										key={key}
										data-segment={key}
										x={x}
										y={top}
										width={BAR}
										height={h}
										fill={COLOR[key]}
									/>
								);
							})}
							<text
								x={x + BAR / 2}
								y={HEIGHT + LINE}
								textAnchor="middle"
								fontSize="12"
								fill={PALETTE.muted}
							>
								{week.sessions}
							</text>
							{week.errored > 0 ? (
								<text
									data-testid="errored-count"
									x={x + BAR / 2}
									y={HEIGHT + LINE * 2}
									textAnchor="middle"
									fontSize="12"
									fontWeight={700}
									fill={PALETTE.danger}
								>
									{week.errored}
								</text>
							) : null}
						</g>
					);
				})}
			</svg>
			<table style={HIDDEN}>
				<caption>{`${gate}'s decisions by week`}</caption>
				<thead>
					<tr>
						<th scope="col">Week of</th>
						<th scope="col">Decisions</th>
					</tr>
				</thead>
				<tbody>
					{weeks.map((week, i) => {
						const parts = stacks[i]
							.filter(([, n]) => n > 0)
							.map(([key, n]) => `${LABEL[key]} ${n}`);
						if (week.errored > 0) {
							parts.push(`Couldn't decide ${week.errored}`);
						}
						return (
							<tr key={week.week_start}>
								<th scope="row">{weekLabel(week.week_start)}</th>
								<td>
									{parts.length === 0
										? "No decisions"
										: `${parts.join(" · ")} · ${week.sessions} ${week.sessions === 1 ? "session" : "sessions"}`}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
			<figcaption
				style={{
					display: "flex",
					flexWrap: "wrap",
					gap: "var(--space-2) var(--space-4)",
					color: PALETTE.muted,
					fontSize: "0.85em",
				}}
			>
				{shown.map((key) => (
					<span
						key={key}
						style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
					>
						<span
							aria-hidden="true"
							style={{
								width: 12,
								height: 12,
								background: COLOR[key],
								border: `1px solid ${PALETTE.border}`,
							}}
						/>
						{LABEL[key]}
					</span>
				))}
				<span>
					The number under each bar is the sessions;{" "}
					<span style={{ color: PALETTE.danger, fontWeight: 700 }}>
						a red one
					</span>{" "}
					is how often the gate couldn't decide.
				</span>
			</figcaption>
		</figure>
	);
}
