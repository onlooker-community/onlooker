import { type CSSProperties, useState } from "react";
import { type ContextReport, getContext } from "../api/contextApi";
import { listMachines } from "../api/machinesApi";
import { SPEND_PERIODS, type SpendPeriod } from "../api/spendApi";
import BucketBars from "../components/BucketBars";
import { FILTER_SELECT, FilterField } from "../components/FilterField";
import { PALETTE } from "../components/palette";
import { Caption, EmptyState, Lead, Loading, Panel } from "../components/ui";
import { useRead } from "../hooks/useRead";
import {
	compactionCaption,
	contextBucketLabels,
	contextLead,
	ratioBucketLabels,
} from "../lib/context";
import { formatDuration } from "../lib/pluginSpeed";
import { readerTimeZone } from "../lib/pluginTrend";
import { plural } from "../lib/sessionRollup";

// The Sessions section's "By context" view (ONL-380): how full sessions'
// contexts got over a period, and what their compactions kept, from the
// numbers `onlooker context on` sends. lib/context.ts writes the sentences.
// See docs/superpowers/specs/2026-12-20-local-data-categories-design.md.

const SECTION: CSSProperties = { marginTop: "var(--space-6)" };

const NOTE: CSSProperties = {
	margin: "var(--space-3) 0 0",
	color: PALETTE.muted,
	lineHeight: 1.5,
};

export default function SessionsContextPage() {
	const [days, setDays] = useState<SpendPeriod>(30);
	const [machine, setMachine] = useState("");
	const tz = readerTimeZone();

	const report = useRead(
		() => getContext({ days, tz, machine: machine || undefined }),
		"Could not load your sessions' context.",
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
			<FilterField id="context-period" label="Period">
				<select
					id="context-period"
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
			<FilterField id="context-machine" label="Machine">
				<select
					id="context-machine"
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
				<Loading label="Adding up your sessions' context…" />
			</div>
		);
	}
	if (report.kind === "failed") {
		return (
			<div>
				{filters}
				<div style={{ maxWidth: "640px" }}>
					<EmptyState title="Could not load your sessions' context">
						{report.message}
					</EmptyState>
				</div>
			</div>
		);
	}

	const value = report.value;
	if (value.sessions_with_context === 0) {
		return (
			<div>
				{filters}
				<Panel title="No context data yet" icon="Monitor">
					<p data-testid="context-off" style={{ margin: 0 }}>
						{value.sessions_in_period === 0
							? `No session ran in the last ${days} days.`
							: `None of the sessions in the last ${days} days has context data.`}{" "}
						Run <code>onlooker context on</code> to send how full each session's
						context got and when it compacted. Never a prompt, a reply or a
						summary.
					</p>
				</Panel>
			</div>
		);
	}

	return (
		<div>
			<Lead testId="context-lead">{contextLead(value)}</Lead>
			{filters}
			<Peaks report={value} />
			<Compactions report={value} />
			<Requests report={value} />
			<WhatIsCounted report={value} />
		</div>
	);
}

function Peaks({ report }: { report: ContextReport }) {
	return (
		<Panel title="How full sessions got" open>
			<Caption>
				Each session counted once, in the band its largest request's context
				fell in.
			</Caption>
			<BucketBars
				testId="context-peaks"
				labels={contextBucketLabels()}
				counts={report.peak_buckets}
				unit="Sessions"
			/>
		</Panel>
	);
}

function Compactions({ report }: { report: ContextReport }) {
	const caption = compactionCaption(report);
	const { compactions } = report;
	const before = report.prompts_before_first;
	return (
		<div style={SECTION}>
			<Panel title="Compactions" open>
				{caption === null ? (
					<p data-testid="context-no-compactions" style={{ margin: 0 }}>
						No session in the period compacted.
					</p>
				) : (
					<>
						<Caption>{caption}</Caption>
						<BucketBars
							testId="context-ratios"
							labels={ratioBucketLabels()}
							counts={compactions.ratio_buckets}
							unit="Compactions"
						/>
						<p data-testid="context-compaction-notes" style={NOTE}>
							{plural(compactions.total, "compaction")} in{" "}
							{plural(report.compacted_sessions, "session")}:{" "}
							{compactions.by_trigger.auto.toLocaleString()} automatic,{" "}
							{compactions.by_trigger.manual.toLocaleString()} run by hand
							{compactions.by_trigger.other > 0
								? `, ${compactions.by_trigger.other.toLocaleString()} started some other way`
								: ""}
							.
							{before === null
								? ""
								: ` The first came after ${plural(before.median, "prompt")} in the median session, between ${before.p25.toLocaleString()} and ${before.p75.toLocaleString()} in the middle half.`}
							{compactions.duration_ms === null
								? ""
								: ` The longest took ${formatDuration(compactions.duration_ms.max)}.`}
						</p>
					</>
				)}
			</Panel>
		</div>
	);
}

function Requests({ report }: { report: ContextReport }) {
	return (
		<div style={SECTION}>
			<Panel title="Every request, by context" open>
				<Caption>
					Each request a session sent, in the band its context fell in. A
					request near a model's window costs more and leaves less room.
				</Caption>
				<BucketBars
					testId="context-requests"
					labels={contextBucketLabels()}
					counts={report.request_buckets}
					unit="Requests"
				/>
			</Panel>
		</div>
	);
}

function WhatIsCounted({ report }: { report: ContextReport }) {
	return (
		<div style={SECTION}>
			<Panel title="What is counted" open>
				<p style={{ margin: 0, lineHeight: 1.5 }}>
					{report.sessions_with_context.toLocaleString()} of{" "}
					{report.sessions_in_period.toLocaleString()} sessions in the last{" "}
					{report.days} days have context data. Only numbers leave your machine:
					never a prompt, a reply or a compaction's summary.
				</p>
				<p style={NOTE}>
					A request's context is everything it sent: input plus cache writes and
					reads, from Claude Code's own transcript. Subagents' requests are
					their own contexts and aren't counted here. Compaction sizes are
					Claude Code's.
				</p>
			</Panel>
		</div>
	);
}
