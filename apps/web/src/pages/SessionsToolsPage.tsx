import { type CSSProperties, useState } from "react";
import { listMachines } from "../api/machinesApi";
import { SPEND_PERIODS, type SpendPeriod } from "../api/spendApi";
import { getTools, type ToolsReport } from "../api/toolsApi";
import FailureRateChart from "../components/FailureRateChart";
import { FILTER_SELECT, FilterField } from "../components/FilterField";
import { PALETTE } from "../components/palette";
import StatBand from "../components/StatBand";
import { Caption, EmptyState, Lead, Loading, Panel } from "../components/ui";
import { useRead } from "../hooks/useRead";
import { leftOutNote } from "../lib/efficiency";
import { readerTimeZone } from "../lib/pluginTrend";
import { formatShare } from "../lib/spend";
import {
	programNote,
	programRows,
	steeringStats,
	toolRows,
} from "../lib/toolReport";
import { loopFinding, loopTrend, loopWeeks, toolsLead } from "../lib/toolTrend";

// The Sessions section's "By tool" view (ONL-377): how tool calls went over a
// period, from the counts `onlooker tool-usage on` already sends. Nothing new
// is collected; lib/toolReport.ts and lib/toolTrend.ts do the arithmetic.
// See docs/superpowers/specs/2026-12-18-derived-metrics-design.md.

const SECTION: CSSProperties = { marginTop: "var(--space-6)" };

const CELL: CSSProperties = {
	padding: "var(--space-2) var(--space-3)",
	borderTop: `1px solid ${PALETTE.border}`,
	verticalAlign: "baseline",
};

const HEADER: CSSProperties = {
	padding: "0 var(--space-3) var(--space-2)",
	textAlign: "left",
	color: PALETTE.muted,
	fontWeight: "normal",
	whiteSpace: "nowrap",
};

/** A row's name cell: a `th`, which a browser centers unless told not to. */
const ROW_HEADER: CSSProperties = {
	...CELL,
	textAlign: "left",
	fontWeight: "normal",
};

const NUMERIC: CSSProperties = {
	textAlign: "right",
	fontVariantNumeric: "tabular-nums",
	whiteSpace: "nowrap",
};

const NOTE: CSSProperties = {
	margin: "var(--space-3) 0 0",
	color: PALETTE.muted,
	lineHeight: 1.5,
};

const LOOP_WORDS = {
	caption: "Sessions with a loop, by week",
	column: "Sessions with a loop",
	note: "Bar height is the share of sessions with tool data that had a loop: the same call failing three or more times in a row. The number under each bar is how many sessions had tool data.",
};

export default function SessionsToolsPage() {
	const [days, setDays] = useState<SpendPeriod>(30);
	const [machine, setMachine] = useState("");
	const tz = readerTimeZone();

	const report = useRead(
		() => getTools({ days, tz, machine: machine || undefined }),
		"Could not load your tool calls.",
		[days, machine, tz],
	);
	// Quiet on failure: the page still answers for every machine.
	const machines = useRead(
		() => listMachines().then((r) => r.machines),
		"",
		[],
	);

	const filters = (
		<div
			style={{
				display: "flex",
				flexWrap: "wrap",
				gap: "var(--space-4)",
				marginBottom: "var(--space-6)",
			}}
		>
			<FilterField id="tools-period" label="Period">
				<select
					id="tools-period"
					value={days}
					onChange={(event) =>
						setDays(Number(event.target.value) as SpendPeriod)
					}
					style={FILTER_SELECT}
				>
					{SPEND_PERIODS.map((d) => (
						<option key={d} value={d}>
							Last {d} days
						</option>
					))}
				</select>
			</FilterField>
			<FilterField id="tools-machine" label="Machine">
				<select
					id="tools-machine"
					value={machine}
					onChange={(event) => setMachine(event.target.value)}
					style={FILTER_SELECT}
				>
					<option value="">Every machine</option>
					{(machines.kind === "ready" ? machines.value : []).map((m) => (
						<option key={m.id} value={m.id}>
							{m.name}
						</option>
					))}
				</select>
			</FilterField>
		</div>
	);

	if (report.kind === "pending") {
		return (
			<div>
				{filters}
				<Loading label="Adding up your tool calls…" />
			</div>
		);
	}
	if (report.kind === "failed") {
		return (
			<div>
				{filters}
				<div style={{ maxWidth: "640px" }}>
					<EmptyState title="Could not load your tool calls">
						{report.message}
					</EmptyState>
				</div>
			</div>
		);
	}

	const value = report.value;
	if (value.sessions_with_tools === 0) {
		return (
			<div>
				{filters}
				<Panel title="No tool data yet" icon="Monitor">
					<p data-testid="tools-off" style={{ margin: 0 }}>
						{value.sessions_in_period === 0
							? `No session ran in the last ${days} days.`
							: `None of the sessions in the last ${days} days has tool data.`}{" "}
						Run <code>onlooker tool-usage on</code> to send tool names and
						counts. Never a tool's input, output or error text.
					</p>
				</Panel>
			</div>
		);
	}

	return (
		<div>
			<Lead testId="tools-lead">{toolsLead(value)}</Lead>
			{filters}
			<Loops report={value} />
			<ByTool report={value} />
			<ByProgram report={value} />
			<Steering report={value} />
			<WhatIsCounted report={value} />
		</div>
	);
}

function Loops({ report }: { report: ToolsReport }) {
	return (
		<Panel title="Loops by week" open>
			<Caption>{loopFinding(loopTrend(report.loops))}</Caption>
			<FailureRateChart weeks={loopWeeks(report.loops)} words={LOOP_WORDS} />
		</Panel>
	);
}

function ByTool({ report }: { report: ToolsReport }) {
	const rows = toolRows(report);
	return (
		<div style={SECTION}>
			<Panel title="Failures by tool" open>
				<div style={{ overflowX: "auto" }}>
					<table
						data-testid="tools-table"
						style={{ width: "100%", borderCollapse: "collapse" }}
					>
						<thead>
							<tr>
								<th scope="col" style={HEADER}>
									Tool
								</th>
								<th scope="col" style={{ ...HEADER, ...NUMERIC }}>
									Calls
								</th>
								<th scope="col" style={{ ...HEADER, ...NUMERIC }}>
									Failed
								</th>
								<th scope="col" style={HEADER}>
									Failure rate
								</th>
							</tr>
						</thead>
						<tbody>
							{rows.map((row) => (
								<tr key={row.tool}>
									<th scope="row" style={ROW_HEADER}>
										{row.label}
									</th>
									<td style={{ ...CELL, ...NUMERIC }}>
										{row.calls.toLocaleString()}
									</td>
									<td style={{ ...CELL, ...NUMERIC }}>
										{row.failed.toLocaleString()}
									</td>
									<td
										style={{
											...CELL,
											color: row.rate === null ? PALETTE.muted : undefined,
										}}
									>
										{row.text}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
				<p style={NOTE}>
					A call the person turned down is not counted as a failure. Tools past
					the 20 with the most calls are counted together as Other tools.
				</p>
			</Panel>
		</div>
	);
}

function ByProgram({ report }: { report: ToolsReport }) {
	const rows = programRows(report);
	if (rows.length === 0) return null;
	const note = programNote(report);
	return (
		<div style={SECTION}>
			<Panel title="Bash failures by program" open>
				<div style={{ overflowX: "auto" }}>
					<table
						data-testid="programs-table"
						style={{ width: "100%", borderCollapse: "collapse" }}
					>
						<thead>
							<tr>
								<th scope="col" style={HEADER}>
									Program
								</th>
								<th scope="col" style={{ ...HEADER, ...NUMERIC }}>
									Failures
								</th>
								<th scope="col" style={{ ...HEADER, ...NUMERIC }}>
									Sessions
								</th>
								<th scope="col" style={{ ...HEADER, ...NUMERIC }}>
									Of Bash failures
								</th>
							</tr>
						</thead>
						<tbody>
							{rows.map((row) => (
								<tr key={row.label}>
									<th scope="row" style={ROW_HEADER}>
										{row.label}
									</th>
									<td style={{ ...CELL, ...NUMERIC }}>
										{row.failures.toLocaleString()}
									</td>
									<td style={{ ...CELL, ...NUMERIC }}>
										{row.sessions.toLocaleString()}
									</td>
									<td style={{ ...CELL, ...NUMERIC }}>
										{row.share === null ? "–" : formatShare(row.share)}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
				<p style={NOTE}>
					Failures, not a rate: Onlooker records a command's program only when
					the call fails, so it can't say how many calls each program made.
				</p>
				{note === null ? null : (
					<p data-testid="programs-capped" style={NOTE}>
						{note}
					</p>
				)}
			</Panel>
		</div>
	);
}

function Steering({ report }: { report: ToolsReport }) {
	const notes: [string, string | null][] = [
		["Calls per prompt", leftOutNote(report.steering.per_call.left_out)],
		["Prompts per commit", leftOutNote(report.steering.per_commit.left_out)],
	];
	return (
		<div style={SECTION}>
			<Panel title="Steering" open>
				<Caption>How much prompting the work took.</Caption>
				<StatBand label="Steering load" stats={steeringStats(report)} />
				<div data-testid="steering-notes">
					{notes.map(([name, note]) =>
						note === null ? null : (
							<p key={name} style={NOTE}>
								<strong>{name}.</strong> {note}
							</p>
						),
					)}
				</div>
			</Panel>
		</div>
	);
}

function WhatIsCounted({ report }: { report: ToolsReport }) {
	return (
		<div style={SECTION}>
			<Panel title="What is counted" open>
				<p style={{ margin: 0, lineHeight: 1.5 }}>
					{report.sessions_with_tools.toLocaleString()} of{" "}
					{report.sessions_in_period.toLocaleString()} sessions in the last{" "}
					{report.days} days have tool data. Only tool names and counts leave
					your machine, never what was passed to a tool or what came back.
				</p>
				<p style={NOTE}>
					Each figure is a total over a total. Sessions another session or a
					script started are left out of steering, since their prompts come from
					code. Loops are charted over twelve weeks whatever the period.
				</p>
			</Panel>
		</div>
	);
}
