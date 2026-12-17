import type { ReactNode } from "react";
import type { QualityWeek } from "../api/pluginsApi";
import {
	assayerClaims,
	scoreSpread,
	scoreWeekText,
	thresholdOf,
	tribunalRuns,
} from "../lib/quality";
import { plural } from "../lib/sessionRollup";
import { PALETTE, QUALITY_FILL, SCORE_MARK } from "./palette";
import { BAR, GAP, HEIGHT, HIDDEN, weekLabel } from "./weekBars";

// How tribunal and assayer judged work, by week (ONL-374): three charts on
// the plugin pages, built on weekBars.ts so a week sits where it does on the
// Plugins and Gates pages. Each draws aria-hidden bars and gives a screen
// reader a hidden table instead, and every color has its words in the
// legend, as GateWeekChart does. Colors and why: QUALITY_FILL in palette.ts.
//
// The outcome chart and the score chart are kept apart on purpose. tribunal's
// Stop gate decides from the judge's own pass, using the threshold only as a
// fallback, so nothing here derives an outcome from a score or the reverse.
// docs/superpowers/specs/2026-12-17-quality-category-design.md, section 9.

/** Under each bar: one line, a count. */
const LINE = 18;

interface Segment<K extends string> {
	key: K;
	n: number;
}

/**
 * The stacked bars both count charts share: one bar per week, segments
 * bottom to top in the order given, a count under each bar, a hidden table
 * and a legend.
 */
function StackedWeekChart<K extends string>({
	weeks,
	stacks,
	totals,
	color,
	label,
	legendKeys,
	caption,
	rowText,
	countNote,
}: {
	weeks: QualityWeek[];
	stacks: Segment<K>[][];
	/** The number under each bar. */
	totals: number[];
	color: Record<K, string>;
	label: Record<K, string>;
	legendKeys: K[];
	caption: string;
	rowText: (i: number) => string;
	countNote: ReactNode;
}) {
	const tallest = Math.max(
		1,
		...stacks.map((s) => s.reduce((sum, { n }) => sum + n, 0)),
	);
	const width = weeks.length * (BAR + GAP);

	return (
		<figure style={{ margin: 0 }}>
			<svg
				aria-hidden="true"
				viewBox={`0 0 ${width} ${HEIGHT + LINE + 6}`}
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
							{stacks[i].map(({ key, n }) => {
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
										fill={color[key]}
									/>
								);
							})}
							<text
								data-testid="bar-count"
								x={x + BAR / 2}
								y={HEIGHT + LINE}
								textAnchor="middle"
								fontSize="12"
								fill={PALETTE.muted}
							>
								{totals[i]}
							</text>
						</g>
					);
				})}
			</svg>
			<table style={HIDDEN}>
				<caption>{caption}</caption>
				<thead>
					<tr>
						<th scope="col">Week of</th>
						<th scope="col">Counts</th>
					</tr>
				</thead>
				<tbody>
					{weeks.map((week, i) => (
						<tr key={week.week_start}>
							<th scope="row">{weekLabel(week.week_start)}</th>
							<td>{rowText(i)}</td>
						</tr>
					))}
				</tbody>
			</table>
			<Legend>
				{legendKeys.map((key) => (
					<Swatch key={key} color={color[key]}>
						{label[key]}
					</Swatch>
				))}
				<span>{countNote}</span>
			</Legend>
		</figure>
	);
}

function Legend({ children }: { children: ReactNode }) {
	return (
		<figcaption
			style={{
				display: "flex",
				flexWrap: "wrap",
				gap: "var(--space-2) var(--space-4)",
				color: PALETTE.muted,
				fontSize: "0.85em",
			}}
		>
			{children}
		</figcaption>
	);
}

function Swatch({ color, children }: { color: string; children: ReactNode }) {
	return (
		<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
			<span
				aria-hidden="true"
				style={{
					width: 12,
					height: 12,
					background: color,
					border: `1px solid ${PALETTE.border}`,
				}}
			/>
			{children}
		</span>
	);
}

/** Parts with a count, "Accepted 3 · Rejected 1", for a hidden-table row. */
function partsOf<K extends string>(
	stack: Segment<K>[],
	label: Record<K, string>,
): string[] {
	return stack
		.filter(({ n }) => n > 0)
		.map(({ key, n }) => `${label[key]} ${n}`);
}

type Outcome =
	| "accepted"
	| "rejected"
	| "exhausted_iterations"
	| "aborted"
	| "other";

const OUTCOME_COLOR: Record<Outcome, string> = {
	accepted: QUALITY_FILL.good,
	rejected: QUALITY_FILL.bad,
	exhausted_iterations: QUALITY_FILL.notice,
	aborted: QUALITY_FILL.neutral,
	other: QUALITY_FILL.other,
};

const OUTCOME_LABEL: Record<Outcome, string> = {
	accepted: "Accepted",
	rejected: "Rejected",
	exhausted_iterations: "Ran out of iterations",
	aborted: "Aborted",
	other: "Other",
};

/**
 * tribunal's runs by week, stacked by outcome, accepted at the bottom. Other
 * is a segment, and in the legend, only when some week had one: it's what the
 * CLI counts an unknown outcome as, and should be rare.
 */
export function TribunalOutcomeChart({ weeks }: { weeks: QualityWeek[] }) {
	const runs = weeks.map((week) => tribunalRuns(week.counts));
	const stacks = runs.map((r) =>
		(Object.keys(OUTCOME_LABEL) as Outcome[]).map((key) => ({
			key,
			n: r[key],
		})),
	);
	const anyOther = runs.some((r) => r.other > 0);
	const legendKeys = (Object.keys(OUTCOME_LABEL) as Outcome[]).filter(
		(key) => key !== "other" || anyOther,
	);
	return (
		<StackedWeekChart
			weeks={weeks}
			stacks={stacks}
			totals={runs.map((r) => r.total)}
			color={OUTCOME_COLOR}
			label={OUTCOME_LABEL}
			legendKeys={legendKeys}
			caption="tribunal's runs by week"
			rowText={(i) => {
				const parts = partsOf(stacks[i], OUTCOME_LABEL);
				return parts.length === 0
					? "No runs"
					: `${parts.join(" · ")} · ${plural(runs[i].total, "run")}`;
			}}
			countNote="The number under each bar is the runs tribunal finished."
		/>
	);
}

type Claim = "corroborated" | "contradicted" | "unverified";

const CLAIM_COLOR: Record<Claim, string> = {
	corroborated: QUALITY_FILL.good,
	contradicted: QUALITY_FILL.bad,
	unverified: QUALITY_FILL.notice,
};

const CLAIM_LABEL: Record<Claim, string> = {
	corroborated: "Corroborated",
	contradicted: "Contradicted",
	unverified: "Unverified",
};

/**
 * assayer's claims by week, stacked corroborated, contradicted, unverified.
 * Charted from the claim counts, never the audit verdict: `clean` also
 * covers an audit whose claims were all unverified. Claims under assayer's
 * confidence floor were never checked, so they aren't a segment; the hidden
 * table counts them.
 */
export function AssayerClaimChart({ weeks }: { weeks: QualityWeek[] }) {
	const claims = weeks.map((week) => assayerClaims(week.counts));
	const stacks = claims.map((c) =>
		(Object.keys(CLAIM_LABEL) as Claim[]).map((key) => ({ key, n: c[key] })),
	);
	return (
		<StackedWeekChart
			weeks={weeks}
			stacks={stacks}
			totals={claims.map((c) => c.audits)}
			color={CLAIM_COLOR}
			label={CLAIM_LABEL}
			legendKeys={Object.keys(CLAIM_LABEL) as Claim[]}
			caption="assayer's claims by week"
			rowText={(i) => {
				const c = claims[i];
				if (c.audits === 0 && c.total === 0) return "No audits";
				const parts = partsOf(stacks[i], CLAIM_LABEL);
				if (c.unchecked > 0) parts.push(`${c.unchecked} not checked`);
				if (parts.length === 0) parts.push("No claims");
				return `${parts.join(" · ")} · ${plural(c.audits, "audit")}`;
			}}
			countNote="The number under each bar is the audits assayer finished."
		/>
	);
}

/** Room above 1.0 for the dot, and to the right for the axis labels. */
const TOP = 8;
const AXIS = 30;

/** A score's height on the chart: 1 at the top, 0 on the baseline. */
const yOf = (score: number) => TOP + (1 - score) * HEIGHT;

/**
 * tribunal's final score by week: the median as a dot and the middle half as
 * a bar, read from the buckets, against the threshold the runs used. A week
 * with no scored run draws nothing, not a zero, and a week whose runs carried
 * no threshold draws no line.
 */
export function TribunalScoreChart({ weeks }: { weeks: QualityWeek[] }) {
	const width = weeks.length * (BAR + GAP);
	const rows = weeks.map((week) => ({
		week,
		spread: scoreSpread(week.counts),
		threshold: thresholdOf(week.counts),
	}));
	const anyBand = rows.some(
		({ threshold }) => threshold !== null && threshold.max > threshold.min,
	);
	const baseline = yOf(0);

	return (
		<figure style={{ margin: 0 }}>
			<svg
				aria-hidden="true"
				viewBox={`0 0 ${width + AXIS} ${baseline + LINE + 6}`}
				width="100%"
				style={{ display: "block", maxWidth: "42rem" }}
			>
				{[0, 0.5, 1].map((score) => (
					<g key={score}>
						<line
							x1={0}
							x2={width - GAP}
							y1={yOf(score)}
							y2={yOf(score)}
							stroke={PALETTE.border}
							strokeWidth={score === 0 ? 2 : 1}
							strokeOpacity={score === 0 ? 1 : 0.35}
						/>
						<text
							x={width}
							y={yOf(score) + 4}
							fontSize="12"
							fill={PALETTE.muted}
						>
							{score.toFixed(1)}
						</text>
					</g>
				))}
				{rows.map(({ week, spread, threshold }, i) => {
					const x = i * (BAR + GAP);
					const mid = x + BAR / 2;
					return (
						<g key={week.week_start}>
							{threshold !== null && threshold.max > threshold.min ? (
								<rect
									data-mark="threshold-band"
									data-week={week.week_start}
									x={x}
									y={yOf(threshold.max)}
									width={BAR}
									height={yOf(threshold.min) - yOf(threshold.max)}
									fill={SCORE_MARK.threshold}
									fillOpacity={0.25}
								/>
							) : null}
							{threshold !== null ? (
								<line
									data-mark="threshold"
									data-week={week.week_start}
									x1={x}
									x2={x + BAR}
									y1={yOf(threshold.min)}
									y2={yOf(threshold.min)}
									stroke={SCORE_MARK.threshold}
									strokeWidth={2}
									strokeDasharray="4 3"
								/>
							) : null}
							{spread !== null ? (
								<>
									<rect
										data-mark="spread"
										data-week={week.week_start}
										x={mid - 5}
										y={yOf(spread.p75)}
										width={10}
										height={Math.max(2, yOf(spread.p25) - yOf(spread.p75))}
										fill={SCORE_MARK.spread}
									/>
									<circle
										data-mark="median"
										data-week={week.week_start}
										cx={mid}
										cy={yOf(spread.median)}
										r={5}
										fill={SCORE_MARK.median}
										stroke="var(--ground)"
										strokeWidth={2}
									/>
								</>
							) : null}
							<text
								x={mid}
								y={baseline + LINE}
								textAnchor="middle"
								fontSize="12"
								fill={PALETTE.muted}
							>
								{spread?.scored ?? 0}
							</text>
						</g>
					);
				})}
			</svg>
			<table style={HIDDEN}>
				<caption>
					tribunal's final score by week. Scores are approximate to a tenth:
					each is placed at the middle of its tenth.
				</caption>
				<thead>
					<tr>
						<th scope="col">Week of</th>
						<th scope="col">Scores</th>
					</tr>
				</thead>
				<tbody>
					{weeks.map((week) => (
						<tr key={week.week_start}>
							<th scope="row">{weekLabel(week.week_start)}</th>
							<td>{scoreWeekText(week.counts)}</td>
						</tr>
					))}
				</tbody>
			</table>
			<Legend>
				<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
					<span
						aria-hidden="true"
						style={{
							width: 10,
							height: 10,
							borderRadius: "50%",
							background: SCORE_MARK.median,
							border: `1px solid ${PALETTE.border}`,
						}}
					/>
					Median score
				</span>
				<Swatch color={SCORE_MARK.spread}>Middle half, 25th to 75th</Swatch>
				<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
					<span
						aria-hidden="true"
						style={{
							width: 16,
							borderTop: `2px dashed ${SCORE_MARK.threshold}`,
						}}
					/>
					Threshold
				</span>
				{anyBand ? (
					<span
						style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
					>
						{/* Faded as the band on the chart is, so the two match. */}
						<span
							aria-hidden="true"
							style={{
								width: 12,
								height: 12,
								background: SCORE_MARK.threshold,
								opacity: 0.25,
							}}
						/>
						Threshold range, where runs used different ones
					</span>
				) : null}
				<span>The number under each is the scored runs.</span>
			</Legend>
		</figure>
	);
}
