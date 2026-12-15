import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { type LabelMap, listLabels } from "../api/labelsApi";
import { listMachines, type Machine } from "../api/machinesApi";
import type { SessionSummary } from "../api/sessionsApi";
import { FILTER_SELECT, FilterField } from "../components/FilterField";
import ProjectFilter from "../components/ProjectFilter";
import { PALETTE, SERIES } from "../components/palette";
import StatBand from "../components/StatBand";
import {
	Caption,
	EmptyState,
	Lead,
	LeadValue,
	Loading,
	Panel,
} from "../components/ui";
import { describeError } from "../lib/apiErrors";
import { type LoadedPeriod, loadPeriod } from "../lib/loadPeriod";
import { machinePath } from "../lib/machinePath";
import { periodStart } from "../lib/periodSpan";
import type { ProjectEntry } from "../lib/projectEntries";
import { projectName } from "../lib/projectEntries";
import { projectPath } from "../lib/projectPath";
import { formatDurationMs, plural } from "../lib/sessionRollup";
import {
	agentShare,
	rollupStarters,
	type StarterRollup,
	type StarterRow,
	type StarterSide,
	type StarterWeek,
	shareLabel,
	topRow,
	weekTrend,
} from "../lib/starterRollup";
import { PERIODS, type Period } from "../lib/timeRollup";

// The Sessions section's "By starter" view (ONL-364): how much session time
// another session or a script started, against time a person started. Reads
// the same sessions the By time view does; lib/starterRollup.ts does the
// arithmetic.
//
// `subordinate` is a boolean and nothing more: no parent id leaves the
// machine. So nothing here says which session started which, or draws a chain.
// A session whose starter is unknown is counted, said, and kept out of every
// bar, share and table.

type Load =
	| { kind: "pending" }
	| ({ kind: "ready"; now: Date } & LoadedPeriod)
	| { kind: "failed"; message: string };

const SECTION: CSSProperties = { marginBottom: "var(--space-7)" };

const DATA_LABEL: CSSProperties = {
	fontFamily: "var(--font-data)",
	fontSize: "var(--text-data-sm)",
	letterSpacing: "1px",
	textTransform: "uppercase",
	color: PALETTE.muted,
};

/**
 * "7h 0m", or "0m" for no time at all: formatDurationMs reads 0 as "<1m",
 * which would claim a sliver of time that isn't there.
 */
function duration(ms: number): string {
	return ms === 0 ? "0m" : formatDurationMs(ms);
}

/** "21 hours 40 minutes", for a text alternative read aloud. */
function durationWords(ms: number): string {
	const minutes = Math.round(ms / 60_000);
	if (minutes === 0) return ms > 0 ? "less than a minute" : "no time";
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	const parts = [
		hours > 0 ? `${hours} ${hours === 1 ? "hour" : "hours"}` : "",
		rest > 0 ? `${rest} ${rest === 1 ? "minute" : "minutes"}` : "",
	];
	return parts.filter(Boolean).join(" ");
}

/** "30 percent", "less than 1 percent", for a text alternative. */
function shareWords(fraction: number): string {
	return shareLabel(fraction).replace("%", " percent");
}

function Swatch({ fill }: { fill: string }) {
	return (
		<span
			aria-hidden="true"
			style={{
				display: "inline-block",
				width: "12px",
				height: "12px",
				marginRight: "var(--space-2)",
				background: fill,
			}}
		/>
	);
}

/** Where the lead says the numbers are from: "in the last 30 days on studio". */
interface Scope {
	period: Period;
	machine: string | null;
	repository: string | null;
}

function scopeWords({ period, machine, repository }: Scope): string {
	return `in the last ${period} days${machine ? ` on ${machine}` : ""}${
		repository ? ` in ${repository}` : ""
	}`;
}

function Headline({
	rollup,
	scope,
	complete,
}: {
	rollup: StarterRollup;
	scope: Scope;
	complete: boolean;
}) {
	const { you, agent, unknown } = rollup;
	const where = scopeWords(scope);
	const partial = complete ? "" : "From the sessions loaded so far, ";

	if (you.sessions + agent.sessions === 0) {
		// One session reads as itself: "none of the 1 session" says one thing
		// twice and disagrees with itself in number.
		return (
			<Lead testId="starters-headline">
				{partial}
				{unknown === 1 ? (
					<>
						{partial ? "the" : "The"} 1 session {where} doesn't say who started
						it. The CLI that synced it is too old to tell.
					</>
				) : (
					<>
						{partial ? "none" : "None"} of the {plural(unknown, "session")}{" "}
						{where} says who started it. The CLIs that synced them are too old
						to tell.
					</>
				)}
			</Lead>
		);
	}

	const yourPart =
		you.sessions === 0 ? (
			<> You started no sessions yourself.</>
		) : (
			<>
				{" "}
				You started <LeadValue>{plural(you.sessions, "session")}</LeadValue>{" "}
				yourself, <LeadValue>{duration(you.ms)}</LeadValue>.
			</>
		);

	if (agent.sessions === 0) {
		return (
			<Lead testId="starters-headline">
				{partial}
				{partial ? "no" : "No"} sessions were started by an agent or script{" "}
				{where}.{yourPart}
			</Lead>
		);
	}

	const share = agentShare(rollup);
	return (
		<Lead testId="starters-headline">
			{partial || ""}
			{partial ? where : where.charAt(0).toUpperCase() + where.slice(1)},{" "}
			<LeadValue>{share === null ? "" : shareLabel(share)}</LeadValue> of your
			session time was agents starting agents:{" "}
			<LeadValue>{plural(agent.sessions, "session")}</LeadValue> and{" "}
			<LeadValue>{duration(agent.ms)}</LeadValue>.{yourPart}
		</Lead>
	);
}

/** "6 sessions came from a CLI too old to say who started them." */
function unknownSentence(unknown: number, where: string): string {
	return unknown === 1
		? `1 session came from a CLI too old to say who started it. It is not in ${where}.`
		: `${plural(unknown, "session")} came from a CLI too old to say who started them. They are not in ${where}.`;
}

function Split({ rollup }: { rollup: StarterRollup }) {
	const { you, agent, unknown } = rollup;
	const line = (side: StarterSide) =>
		`${plural(side.sessions, "session")} · ${duration(side.ms)}`;
	const words = (side: StarterSide) =>
		`${plural(side.sessions, "session")}, ${durationWords(side.ms)}`;
	return (
		<section
			aria-label="The split"
			data-testid="starters-split"
			style={SECTION}
		>
			<Panel title="The split" open>
				<Caption>Time in sessions, by who started them.</Caption>
				<div
					role="img"
					aria-label={`Started by you: ${words(you)}. Started by an agent or script: ${words(agent)}.`}
					style={{
						display: "flex",
						height: "32px",
						gap: "2px",
						marginBottom: "var(--space-3)",
					}}
				>
					{you.ms > 0 ? (
						<div style={{ flex: you.ms, background: SERIES.you }} />
					) : null}
					{agent.ms > 0 ? (
						<div style={{ flex: agent.ms, background: SERIES.agent }} />
					) : null}
				</div>
				{/* The bar's text alternative says this; the legend is for the eye. */}
				<div
					aria-hidden="true"
					style={{
						display: "flex",
						flexWrap: "wrap",
						gap: "var(--space-2) var(--space-6)",
						fontSize: "var(--text-body-md)",
					}}
				>
					<span>
						<Swatch fill={SERIES.you} />
						Started by you · {line(you)}
					</span>
					<span>
						<Swatch fill={SERIES.agent} />
						Started by an agent or script · {line(agent)}
					</span>
				</div>
				{unknown > 0 ? (
					<p
						style={{
							margin: "var(--space-3) 0 0",
							fontSize: "var(--text-body-md)",
							color: PALETTE.muted,
						}}
					>
						{unknownSentence(unknown, "this bar")}
					</p>
				) : null}
			</Panel>
		</section>
	);
}

/** "November 16", and "Nov 16" under a column. */
function weekDate(week: StarterWeek, month: "long" | "short"): string {
	return week.start.toLocaleDateString(undefined, { month, day: "numeric" });
}

const COLUMN_PX = 120;

function Weeks({ rollup }: { rollup: StarterRollup }) {
	const weeks = rollup.weeks;
	const trend = weekTrend(weeks);
	const max = Math.max(0, ...weeks.map((w) => w.you.ms + w.agent.ms));
	const alternative = `Agent share of session time by week: ${weeks
		.map((week) => {
			const share = agentShare(week);
			return `week of ${weekDate(week, "long")}, ${
				share === null ? "no sessions with a known starter" : shareWords(share)
			}`;
		})
		.join("; ")}.`;

	let finding = "The agent share of session time in each week, from Monday.";
	if (trend) {
		const span = `from ${shareLabel(trend.first)} to ${shareLabel(
			trend.last,
		)} of session time over ${trend.weeks} weeks`;
		finding =
			trend.change === "grown"
				? `The agent share has grown, ${span}.`
				: trend.change === "fallen"
					? `The agent share has fallen, ${span}.`
					: `The agent share held about level, ${span}.`;
	}

	return (
		<section
			aria-label="Week by week"
			data-testid="starters-weeks"
			style={SECTION}
		>
			<Panel title="Week by week" open>
				<Caption>{finding}</Caption>
				{/* Scrolls rather than squeezes: 180 days is 26 columns. Focusable,
				    so a keyboard can scroll it too. */}
				<div
					// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region needs focus to scroll by keyboard
					tabIndex={0}
					style={{ overflowX: "auto" }}
				>
					<div
						role="img"
						aria-label={alternative}
						style={{
							display: "grid",
							gridTemplateColumns: `repeat(${weeks.length}, minmax(64px, 1fr))`,
							gap: "var(--space-4)",
							alignItems: "end",
							minWidth: `${weeks.length * 80}px`,
						}}
					>
						{weeks.map((week) => {
							const share = agentShare(week);
							const total = week.you.ms + week.agent.ms;
							const height = (ms: number) =>
								max > 0 ? Math.round((ms / max) * COLUMN_PX) : 0;
							return (
								<div
									key={week.start.toISOString()}
									style={{
										display: "flex",
										flexDirection: "column",
										alignItems: "center",
										justifyContent: "flex-end",
										gap: "var(--space-1)",
										height: `${COLUMN_PX + 72}px`,
									}}
								>
									<span
										style={{
											fontSize: "var(--text-body-sm)",
											fontWeight: 700,
											fontVariantNumeric: "tabular-nums",
										}}
									>
										{share === null ? "–" : shareLabel(share)}
									</span>
									{total > 0 ? (
										<div
											style={{
												width: "100%",
												display: "flex",
												flexDirection: "column",
												gap: "2px",
											}}
										>
											{week.agent.ms > 0 ? (
												<div
													style={{
														height: `${Math.max(2, height(week.agent.ms))}px`,
														background: SERIES.agent,
													}}
												/>
											) : null}
											{week.you.ms > 0 ? (
												<div
													style={{
														height: `${Math.max(2, height(week.you.ms))}px`,
														background: SERIES.you,
													}}
												/>
											) : null}
										</div>
									) : null}
									<span style={{ ...DATA_LABEL, whiteSpace: "nowrap" }}>
										{weekDate(week, "short")}
									</span>
									<span
										style={{
											fontSize: "var(--text-body-sm)",
											color: PALETTE.muted,
											whiteSpace: "nowrap",
										}}
									>
										{total > 0
											? `${duration(week.you.ms)} · ${duration(week.agent.ms)}`
											: "—"}
									</span>
								</div>
							);
						})}
					</div>
				</div>
				<p
					style={{
						margin: "var(--space-3) 0 0",
						fontSize: "var(--text-body-sm)",
						color: PALETTE.muted,
					}}
				>
					<Swatch fill={SERIES.agent} />
					The top of each column is time started by an agent or script.{" "}
					<Swatch fill={SERIES.you} />
					The bottom is time you started. Under each week: your time, then the
					agent's. The share above it counts only sessions whose starter is
					known.
				</p>
			</Panel>
		</section>
	);
}

const CELL: CSSProperties = {
	padding: "var(--space-3) var(--space-3) var(--space-3) 0",
	borderBottom: `2px solid ${PALETTE.border}`,
	fontSize: "var(--text-body-md)",
	lineHeight: 1.5,
	verticalAlign: "baseline",
	textAlign: "left",
};
const RIGHT: CSSProperties = {
	...CELL,
	textAlign: "right",
	fontVariantNumeric: "tabular-nums",
	whiteSpace: "nowrap",
};
const HEAD: CSSProperties = {
	...DATA_LABEL,
	padding: "var(--space-2) var(--space-3) var(--space-2) 0",
	fontWeight: 400,
	textAlign: "left",
	borderBottom: `2px solid ${PALETTE.border}`,
};

function ShareCell({ row }: { row: StarterRow }) {
	const share = agentShare(row) ?? 0;
	return (
		<td style={{ ...CELL, minWidth: "200px" }}>
			<div
				style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}
			>
				{/* The percentage beside it says the same; this is for the eye. */}
				<div
					aria-hidden="true"
					style={{ flex: 1, height: "12px", display: "flex", gap: "2px" }}
				>
					{row.you.ms > 0 ? (
						<div style={{ flex: row.you.ms, background: SERIES.you }} />
					) : null}
					{row.agent.ms > 0 ? (
						<div style={{ flex: row.agent.ms, background: SERIES.agent }} />
					) : null}
				</div>
				<span
					style={{
						minWidth: "3.5rem",
						textAlign: "right",
						fontVariantNumeric: "tabular-nums",
					}}
				>
					{shareLabel(share)}
				</span>
			</div>
		</td>
	);
}

function StarterTable({
	rows,
	label,
	column,
	name,
}: {
	rows: StarterRow[];
	label: string;
	column: string;
	/** The row's name cell: a link, or plain text for no repository. */
	name: (row: StarterRow) => ReactNode;
}) {
	return (
		<div style={{ overflowX: "auto" }}>
			<table
				aria-label={label}
				style={{ width: "100%", minWidth: "600px", borderCollapse: "collapse" }}
			>
				<thead>
					<tr>
						<th scope="col" style={HEAD}>
							{column}
						</th>
						<th scope="col" style={{ ...HEAD, textAlign: "right" }}>
							Started by you
						</th>
						<th scope="col" style={{ ...HEAD, textAlign: "right" }}>
							Started by an agent
						</th>
						<th scope="col" style={HEAD}>
							Agent share of time
						</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((row) => (
						<tr key={row.key}>
							<th scope="row" style={{ ...CELL, fontWeight: 700 }}>
								{name(row)}
							</th>
							<td style={RIGHT}>{duration(row.you.ms)}</td>
							<td style={RIGHT}>{duration(row.agent.ms)}</td>
							<ShareCell row={row} />
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

const ROW_LINK: CSSProperties = {
	display: "inline-flex",
	alignItems: "center",
	// A touch target, as the view tabs are.
	minHeight: "44px",
	color: PALETTE.accent,
};

function Repositories({ rollup }: { rollup: StarterRollup }) {
	const top = topRow(rollup.repositories);
	const share = top ? agentShare(top) : null;
	return (
		<section
			aria-label="By repository"
			data-testid="starters-repositories"
			style={SECTION}
		>
			<Panel title="By repository" icon="Document" open>
				<Caption>
					{/* topRow ranks by share, not by time, so the caption says share:
					    two agent hours of two outranks ten of a hundred and ten. */}
					How much of each repository's session time an agent or script started.
					Each session counts under the repository that holds most of its
					events.
					{top && share !== null
						? ` ${top.name} has the highest share, at ${shareLabel(share)} of its session time.`
						: ""}
				</Caption>
				<StarterTable
					rows={rollup.repositories}
					label="Who started sessions, by repository"
					column="Repository"
					name={(row) =>
						row.name === null || row.link === null ? (
							<span style={{ fontWeight: 400, color: PALETTE.muted }}>
								No repository
							</span>
						) : (
							<Link
								to={projectPath(row.link.key, row.link.machineId)}
								style={ROW_LINK}
							>
								{row.name}
							</Link>
						)
					}
				/>
			</Panel>
		</section>
	);
}

function Machines({
	rollup,
	nameOf,
}: {
	rollup: StarterRollup;
	nameOf: (id: string) => string;
}) {
	const top = topRow(rollup.machines);
	const share = top ? agentShare(top) : null;
	return (
		<section
			aria-label="By machine"
			data-testid="starters-machines"
			style={SECTION}
		>
			<Panel title="By machine" icon="Key" open>
				<Caption>
					How much of each machine's session time an agent or script started.
					{top && share !== null
						? ` ${nameOf(top.key)} has the highest share, at ${shareLabel(
								share,
							)} of its session time.`
						: ""}
				</Caption>
				<StarterTable
					rows={rollup.machines}
					label="Who started sessions, by machine"
					column="Machine"
					name={(row) => (
						<Link to={machinePath(row.key)} style={ROW_LINK}>
							{nameOf(row.key)}
						</Link>
					)}
				/>
			</Panel>
		</section>
	);
}

/** The repository names on loaded sessions, for the filter. */
function repositoryEntries(
	sessions: SessionSummary[],
	labels: LabelMap,
): ProjectEntry[] {
	const names = new Set<string>();
	for (const session of sessions) {
		for (const [key, { basis }] of Object.entries(session.counts_by_project)) {
			names.add(
				projectName(key, basis === "root" ? session.machine_id : null, labels),
			);
		}
	}
	return [...names]
		.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
		.map((name) => ({ name, values: [] }));
}

/** Whether a session has any events in the repository called `name`. */
function inRepository(
	session: SessionSummary,
	name: string,
	labels: LabelMap,
): boolean {
	return Object.entries(session.counts_by_project).some(
		([key, { basis }]) =>
			projectName(key, basis === "root" ? session.machine_id : null, labels) ===
			name,
	);
}

export default function SessionsStartersPage() {
	const [period, setPeriod] = useState<Period>(30);
	const [machine, setMachine] = useState<string | null>(null);
	const [repository, setRepository] = useState<string | null>(null);
	const [load, setLoad] = useState<Load>({ kind: "pending" });
	// Quiet on failure, as on the By time view: without names a machine reads
	// "unknown machine" and a repository its key, and every figure is right.
	const [machines, setMachines] = useState<Machine[]>([]);
	const [labels, setLabels] = useState<LabelMap>(new Map());

	useEffect(() => {
		let active = true;
		listMachines()
			.then(({ machines: loaded }) => {
				if (active) setMachines(loaded);
			})
			.catch(() => {});
		listLabels()
			.then((loaded) => {
				if (active) setLabels(loaded);
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, []);

	useEffect(() => {
		let active = true;
		setLoad({ kind: "pending" });
		const now = new Date();
		loadPeriod(periodStart(now, period).getTime())
			.then((loaded) => {
				if (active) setLoad({ kind: "ready", ...loaded, now });
			})
			.catch((error: unknown) => {
				if (!active) return;
				setLoad({
					kind: "failed",
					message: describeError(error, "Could not load your sessions."),
				});
			});
		return () => {
			active = false;
		};
	}, [period]);

	const loaded = load.kind === "ready" ? load.sessions : [];
	// Only choices that can show something; a chosen one stays, so a control
	// doesn't change under the reader when the period does.
	const machineIds = [...new Set(loaded.map((s) => s.machine_id))];
	if (machine && !machineIds.includes(machine)) machineIds.push(machine);
	const nameOf = (id: string) =>
		machines.find((m) => m.id === id)?.name ?? "unknown machine";
	const entries = repositoryEntries(loaded, labels);
	if (repository && !entries.some((entry) => entry.name === repository)) {
		entries.push({ name: repository, values: [] });
	}

	const filters = (
		<div
			style={{
				display: "flex",
				flexWrap: "wrap",
				alignItems: "flex-end",
				gap: "var(--space-4)",
				marginBottom: "var(--space-6)",
			}}
		>
			<FilterField id="starters-period" label="Period">
				<select
					id="starters-period"
					value={period}
					onChange={(event) => setPeriod(Number(event.target.value) as Period)}
					style={FILTER_SELECT}
				>
					{PERIODS.map((days) => (
						<option key={days} value={days}>
							Last {days} days
						</option>
					))}
				</select>
			</FilterField>
			<FilterField id="starters-machine" label="Machine">
				<select
					id="starters-machine"
					value={machine ?? ""}
					onChange={(event) => setMachine(event.target.value || null)}
					style={FILTER_SELECT}
				>
					<option value="">All machines</option>
					{machineIds.map((id) => (
						<option key={id} value={id}>
							{nameOf(id)}
						</option>
					))}
				</select>
			</FilterField>
			<ProjectFilter
				entries={entries}
				value={repository}
				onChange={setRepository}
				disabled={entries.length === 0}
			/>
		</div>
	);

	if (load.kind === "failed") {
		return (
			<div>
				{filters}
				<EmptyState title="Could not load your sessions">
					{load.message}
				</EmptyState>
			</div>
		);
	}

	if (load.kind === "pending") {
		return (
			<div>
				{filters}
				<Loading label="Loading your sessions…" />
			</div>
		);
	}

	const shown = load.sessions.filter(
		(s) =>
			(!machine || s.machine_id === machine) &&
			(!repository || inRepository(s, repository, labels)),
	);
	const rollup = rollupStarters(shown, load.now, period, labels);
	const known = rollup.you.sessions + rollup.agent.sessions;
	const scope: Scope = {
		period,
		machine: machine ? nameOf(machine) : null,
		repository,
	};

	if (known === 0 && rollup.unknown === 0) {
		return (
			<div>
				{filters}
				<EmptyState title={`No sessions ${scopeWords(scope)}`}>
					{machine || repository
						? "Pick all machines and repositories, or a longer period, to see more."
						: "Sessions show up here once a machine using the CLI syncs one."}
				</EmptyState>
			</div>
		);
	}

	const partial = load.complete ? null : (
		<p
			role={load.olderError ? "alert" : undefined}
			data-testid="starters-partial"
			style={{
				margin: "0 0 var(--space-5)",
				color: load.olderError ? PALETTE.danger : PALETTE.muted,
			}}
		>
			{load.olderError ? `${load.olderError} ` : ""}These figures are from the
			sessions loaded so far. Older sessions in the period aren't in them.
		</p>
	);

	const caveat = (
		<p
			data-testid="starters-caveat"
			style={{
				margin: "0 0 var(--space-6)",
				maxWidth: "44rem",
				fontSize: "var(--text-body-md)",
				lineHeight: 1.5,
				color: PALETTE.muted,
			}}
		>
			Started by an agent means another session or a script started it. Onlooker
			records that it happened, not which session or script. Sessions can run at
			the same time, so these times can add up to more than the hours on the
			clock.
		</p>
	);

	if (known === 0) {
		return (
			<div>
				{filters}
				<Headline rollup={rollup} scope={scope} complete={load.complete} />
				{partial}
				{caveat}
			</div>
		);
	}

	const share = agentShare(rollup);
	return (
		<div>
			{filters}
			<Headline rollup={rollup} scope={scope} complete={load.complete} />
			{partial}
			{caveat}
			<div style={SECTION}>
				<StatBand
					label="Who started them, in numbers"
					stats={[
						{ value: duration(rollup.you.ms), label: "started by you" },
						{
							value: duration(rollup.agent.ms),
							label: "started by an agent or script",
						},
						{
							value: share === null ? "–" : shareLabel(share),
							label: "of session time, agent-started",
						},
						{
							value: rollup.unknown.toLocaleString(),
							label:
								rollup.unknown === 1
									? "session not counted"
									: "sessions not counted",
						},
					]}
				/>
			</div>
			<Split rollup={rollup} />
			<Weeks rollup={rollup} />
			<Repositories rollup={rollup} />
			<Machines rollup={rollup} nameOf={nameOf} />
		</div>
	);
}
