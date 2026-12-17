import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
	type GateHealth,
	type GatesOverview,
	getGates,
	type RecentHold,
} from "../api/gatesApi";
import { type LabelMap, labelIdentity, listLabels } from "../api/labelsApi";
import GateWeekChart from "../components/GateWeekChart";
import { RepositoryName } from "../components/ProjectName";
import { PALETTE } from "../components/palette";
import { Caption, Lead, Loading, Panel } from "../components/ui";
import { describeError } from "../lib/apiErrors";
import {
	countsLine,
	gateNote,
	gateState,
	gatesLead,
	holdSummary,
	periodTotals,
} from "../lib/gates";
import type { Load } from "../lib/load";
import { readerTimeZone } from "../lib/pluginTrend";
import { projectPath } from "../lib/projectPath";
import { sessionPath } from "../lib/sessionPath";

// What each gate decided, by week (ONL-371). The plugin pages count every
// decision as output, so a block and a pass look the same there; this page
// splits them, from the per-type counts already stored. The wording lives in
// lib/gates.ts. Design: docs/superpowers/specs/2026-12-16-gates-page-design.md.

const CUSTOMS_README =
	"https://github.com/onlooker-community/ecosystem/tree/main/plugins/customs";

const muted = { color: PALETTE.muted, fontSize: "0.85em" } as const;

const ROW = {
	display: "flex",
	flexWrap: "wrap",
	alignItems: "baseline",
	gap: "var(--space-1) var(--space-4)",
	padding: "var(--space-3) 0",
	borderBottom: `2px solid ${PALETTE.border}`,
} as const;

function when(iso: string): string {
	return new Date(iso).toLocaleString(undefined, {
		weekday: "short",
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
	});
}

function GatePanel({
	gate,
	reportingMachines,
	weeks,
}: {
	gate: GateHealth;
	reportingMachines: number;
	weeks: number;
}) {
	const state = gateState(gate, reportingMachines);
	const totals = periodTotals(gate);
	const note = gateNote(gate.name, totals);
	const isCustoms = gate.name === "customs";

	return (
		<div data-testid={`gate-${gate.name}`}>
			<Panel title={gate.name}>
				{state === "decided" ? (
					<>
						<Caption>{countsLine(gate.name, totals)}</Caption>
						<GateWeekChart gate={gate.name} weeks={gate.weeks} />
						{note ? (
							<p style={{ margin: "var(--space-3) 0 0", ...muted }}>{note}</p>
						) : null}
					</>
				) : state === "silent" ? (
					<p style={{ margin: 0, color: PALETTE.muted }}>
						{`Enabled on ${gate.installed_machines} ${gate.installed_machines === 1 ? "machine" : "machines"}, no decisions in ${weeks} weeks.`}
						{isCustoms
							? " It records nothing until a command or a secret triggers it."
							: ""}
					</p>
				) : state === "off" ? (
					<p style={{ margin: 0, color: PALETTE.muted }}>
						Not enabled on any machine that reports its plugins.
						{isCustoms ? (
							<>
								{" "}
								<a href={CUSTOMS_README} style={{ color: PALETTE.accent }}>
									customs is opt-in
								</a>
								.
							</>
						) : null}
					</p>
				) : (
					<p style={{ margin: 0, color: PALETTE.muted }}>
						No machine has reported its plugins yet.
					</p>
				)}
			</Panel>
		</div>
	);
}

function RecentHolds({
	holds,
	labels,
	weeks,
}: {
	holds: RecentHold[];
	labels: LabelMap;
	weeks: number;
}) {
	return (
		<Panel title="Recent holds">
			{holds.length === 0 ? (
				<p style={{ margin: 0, color: PALETTE.muted }}>
					{`No gate held anything in the last ${weeks} weeks.`}
				</p>
			) : (
				<ul
					data-testid="recent-holds"
					style={{ margin: 0, padding: 0, listStyle: "none" }}
				>
					{holds.map((s) => (
						<li key={`${s.machine_id}:${s.session_id}`} style={ROW}>
							<Link
								to={sessionPath(s.machine_id, s.session_id)}
								style={{ color: PALETTE.accent }}
							>
								{when(s.started_at)}
							</Link>
							<span>{s.machine_name}</span>
							{s.projects.map((p) => {
								// A root key names a path on one machine, so its label does too.
								const machineId = p.basis === "root" ? s.machine_id : null;
								return (
									<RepositoryName
										key={p.key}
										project={{ key: p.key, machineId }}
										name={labels.get(labelIdentity(p.key, machineId)) ?? null}
										href={projectPath(p.key, machineId)}
									/>
								);
							})}
							<span style={{ marginLeft: "auto" }}>{holdSummary(s.holds)}</span>
						</li>
					))}
				</ul>
			)}
		</Panel>
	);
}

export default function GatesPage() {
	const [read, setRead] = useState<Load<GatesOverview>>({ kind: "loading" });
	// Quiet on failure: a missing repository label costs a row a name, not the page.
	const [labels, setLabels] = useState<LabelMap>(new Map());

	useEffect(() => {
		let active = true;
		getGates(readerTimeZone())
			.then((value) => {
				if (active) setRead({ kind: "loaded", value });
			})
			.catch((error: unknown) => {
				if (active)
					setRead({
						kind: "failed",
						message: describeError(error, "Gate history could not be read."),
					});
			});
		return () => {
			active = false;
		};
	}, []);

	useEffect(() => {
		let active = true;
		listLabels()
			.then((loaded) => {
				if (active) setLabels(loaded);
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, []);

	if (read.kind === "loading") return <Loading label="Reading gate history…" />;
	if (read.kind === "failed") {
		return (
			<p role="alert" style={{ color: PALETTE.danger }}>
				{read.message}
			</p>
		);
	}

	const overview = read.value;
	return (
		<div>
			<Lead testId="gates-finding">{gatesLead(overview)}</Lead>
			{overview.gates.map((gate) => (
				<GatePanel
					key={gate.name}
					gate={gate}
					reportingMachines={overview.reporting_machines}
					weeks={overview.window.weeks}
				/>
			))}
			<RecentHolds
				holds={overview.recent_holds}
				labels={labels}
				weeks={overview.window.weeks}
			/>
		</div>
	);
}
