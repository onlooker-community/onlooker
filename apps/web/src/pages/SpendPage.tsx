import { type CSSProperties, useState } from "react";
import { Link } from "react-router-dom";
import { type LabelMap, labelIdentity, listLabels } from "../api/labelsApi";
import { listMachines, type Machine } from "../api/machinesApi";
import { listProjects, type Project } from "../api/projectsApi";
import {
	getSpend,
	SPEND_PERIODS,
	type Spend,
	type SpendOverheadGroup,
	type SpendPeriod,
	type SpendRepository,
	type SpendSubagent,
} from "../api/spendApi";
import { Icon } from "../components/Icon";
import { PALETTE } from "../components/palette";
import StatBand from "../components/StatBand";
import {
	Caption,
	EmptyState,
	Lead,
	LeadValue,
	Loading,
	Panel,
} from "../components/ui";
import { useRead } from "../hooks/useRead";
import {
	cacheSaving,
	formatRatio,
	judge,
	leftOutNote,
	ratioStat,
	readsPerWrite,
} from "../lib/efficiency";
import { formatUsd } from "../lib/money";
import {
	overheadNotes,
	overheadShare,
	pluginName,
	purposeName,
} from "../lib/overhead";
import { durationOrDash } from "../lib/pluginSpeed";
import { readerTimeZone } from "../lib/pluginTrend";
import { projectPath, sessionFilterValue } from "../lib/projectPath";
import { sessionPath } from "../lib/sessionPath";
import { plural } from "../lib/sessionRollup";
import {
	cacheShare,
	formatShare,
	formatTokens,
	fullDate,
	longDay,
	modelName,
	sessionDay,
	shortDay,
	totalTokens,
} from "../lib/spend";
import { agentName, subagentShare, subagentsLead } from "../lib/subagents";

// Estimated spend (ONL-343): what the token counts a machine sent would cost
// at Anthropic's API list prices. Every figure is an estimate and says so;
// none is what anyone was charged.

/** The bars "Day by day" draws, whatever the period. */
const DAYS_DRAWN = 14;

const PERIOD_LABELS: Record<SpendPeriod, string> = {
	7: "Last 7 days",
	30: "Last 30 days",
	180: "Last 180 days",
};

const FIELD_LABEL: CSSProperties = {
	display: "flex",
	alignItems: "center",
	gap: "var(--space-1)",
	marginBottom: "0.35rem",
	fontFamily: "var(--font-data)",
	fontSize: "var(--text-data-sm)",
	letterSpacing: "1px",
	textTransform: "uppercase",
	color: PALETTE.muted,
};

// The Lessons page's status filter, for the reason given there: a native
// control is what a keyboard and a screen reader already drive.
const SELECT: CSSProperties = {
	minHeight: "44px",
	maxWidth: "100%",
	padding: "0 var(--space-3)",
	background: "var(--ground)",
	color: "var(--ink)",
	border: `2px solid ${PALETTE.border}`,
	borderRadius: 0,
	fontFamily: "var(--font-body)",
	fontSize: "var(--text-body-md)",
};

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

const NUMERIC: CSSProperties = {
	textAlign: "right",
	fontVariantNumeric: "tabular-nums",
	whiteSpace: "nowrap",
};

/** A filled bar inside a bordered track, as DayBar draws one. */
function ShareBar({ share }: { share: number }) {
	// The percentage beside it says the same in words.
	return (
		<span
			aria-hidden="true"
			style={{
				display: "block",
				flex: "1 1 6rem",
				minWidth: "4rem",
				height: "0.5rem",
				border: "2px solid var(--ink-dim)",
				borderRadius: "2px",
			}}
		>
			<span
				style={{
					display: "block",
					height: "100%",
					width: `${share > 0 ? Math.max(2, share * 100) : 0}%`,
					background: PALETTE.accent,
				}}
			/>
		</span>
	);
}

/** A repository's name: the user's label for it, else its key. */
function repositoryName(row: SpendRepository, labels: LabelMap): string {
	if (row.project_key === null) return "No repository";
	return (
		labels.get(labelIdentity(row.project_key, row.machine_id)) ??
		row.project_key
	);
}

export default function SpendPage() {
	const [days, setDays] = useState<SpendPeriod>(30);
	const [machine, setMachine] = useState("");
	const [project, setProject] = useState("");
	const tz = readerTimeZone();

	const spend = useRead(
		() =>
			getSpend({
				days,
				tz,
				machine: machine || undefined,
				project: project || undefined,
			}),
		"Could not load your spend.",
		[days, machine, project, tz],
	);
	// The selects' options. Quiet on failure: the page still answers for every
	// machine and repository, it just can't narrow.
	const machines = useRead(
		() => listMachines().then((r) => r.machines),
		"",
		[],
	);
	const projects = useRead(
		() => listProjects().then((r) => r.projects),
		"",
		[],
	);
	const labels = useRead(() => listLabels(), "", []);
	const labelMap: LabelMap = labels.kind === "ready" ? labels.value : new Map();

	const filters = (
		<Filters
			days={days}
			onDays={setDays}
			machine={machine}
			onMachine={setMachine}
			machines={machines.kind === "ready" ? machines.value : []}
			project={project}
			onProject={setProject}
			projects={projects.kind === "ready" ? projects.value : []}
			labels={labelMap}
		/>
	);

	if (spend.kind === "pending") {
		return (
			<div>
				{filters}
				<Loading label="Adding up your spend…" />
			</div>
		);
	}
	if (spend.kind === "failed") {
		return (
			<div>
				{filters}
				<div style={{ maxWidth: "640px" }}>
					<EmptyState title="Could not load your spend">
						{spend.message}
					</EmptyState>
				</div>
			</div>
		);
	}

	const value = spend.value;
	const narrowed = machine !== "" || project !== "";
	if (value.sessions_with_usage === 0) {
		return (
			<div>
				{filters}
				<Panel title="No token counts yet" icon="Cash">
					<p
						data-testid="spend-off"
						style={{ margin: 0, fontSize: "1.05rem", lineHeight: 1.6 }}
					>
						Spend needs token counts. Turn them on with{" "}
						<code>onlooker usage on</code>.
					</p>
					<p style={{ margin: "var(--space-3) 0 0", color: PALETTE.muted }}>
						{value.sessions_in_period === 0
							? `No session ran in the ${PERIOD_LABELS[days].toLowerCase()}${narrowed ? " on these filters" : ""}.`
							: `None of the ${plural(value.sessions_in_period, "session")} in the ${PERIOD_LABELS[days].toLowerCase()}${narrowed ? " on these filters" : ""} has them.`}{" "}
						Only counts leave your machine, never prompts or replies.
					</p>
					{hasOverhead(value) ? null : <OverheadOff />}
				</Panel>
				{/* Overhead can be on while usage is off: it shows on its own. */}
				<div style={{ marginTop: "var(--space-6)" }}>
					<PluginOverhead spend={value} />
				</div>
			</div>
		);
	}

	return (
		<div>
			<SpendLead
				spend={value}
				days={days}
				labels={labelMap}
				byRepository={project === ""}
			/>
			{filters}
			<SpendStats spend={value} />
			<div
				style={{
					display: "flex",
					flexDirection: "column",
					gap: "var(--space-6)",
					marginTop: "var(--space-6)",
				}}
			>
				<WhatItBought spend={value} />
				<DayByDay spend={value} />
				<ByRepository
					spend={value}
					labels={labelMap}
					machines={machines.kind === "ready" ? machines.value : []}
				/>
				<SubagentsUsed spend={value} />
				<PluginOverhead spend={value} />
				<div
					style={{
						display: "grid",
						gridTemplateColumns:
							"repeat(auto-fit, minmax(min(20rem, 100%), 1fr))",
						gap: "var(--space-6)",
					}}
				>
					<ByModel spend={value} />
					<WhatIsCounted spend={value} />
				</div>
				<TopSessions spend={value} />
			</div>
		</div>
	);
}

function SpendLead({
	spend,
	days,
	labels,
	byRepository,
}: {
	spend: Spend;
	days: SpendPeriod;
	labels: LabelMap;
	/** False when the page is already narrowed to one repository. */
	byRepository: boolean;
}) {
	const top = spend.by_repository.find(
		(row) => row.project_key !== null && row.usd > 0,
	);
	const missing = spend.sessions_in_period - spend.sessions_with_usage;
	return (
		<>
			<Lead testId="spend-headline">
				You spent about <LeadValue>{formatUsd(spend.usd)}</LeadValue> in the
				last {days} days across{" "}
				<LeadValue>{plural(spend.sessions_with_usage, "session")}</LeadValue>.
				{byRepository && top && spend.usd > 0 ? (
					<>
						{" "}
						<LeadValue>{repositoryName(top, labels)}</LeadValue> took{" "}
						<LeadValue>{formatShare(top.usd / spend.usd)}</LeadValue> of it.
					</>
				) : null}
			</Lead>
			<div
				style={{
					display: "flex",
					flexDirection: "column",
					gap: "var(--space-2)",
					maxWidth: "44rem",
					margin: "calc(-1 * var(--space-4)) 0 var(--space-6)",
					color: PALETTE.muted,
					lineHeight: 1.5,
				}}
			>
				<p data-testid="spend-caveat" style={{ margin: 0 }}>
					An estimate at Anthropic’s API list prices as of{" "}
					{fullDate(spend.prices_as_of)}. On a subscription plan this is what
					the same usage would cost at those prices, not what you were charged.
				</p>
				{spend.sessions_with_unpriced > 0 ? (
					<p data-testid="spend-unpriced" style={{ margin: 0 }}>
						{plural(spend.sessions_with_unpriced, "session")} used a model with
						no list price here ({spend.unpriced_models.join(", ")}). Its tokens
						are counted, and left out of every dollar figure.
					</p>
				) : null}
				{missing > 0 ? (
					<p data-testid="spend-partial" style={{ margin: 0 }}>
						{plural(missing, "session")} in this period{" "}
						{missing === 1 ? "has" : "have"} no token counts, from before{" "}
						<code>onlooker usage on</code> or from a machine without it, so
						{missing === 1 ? " it is" : " they are"} not in this total.
					</p>
				) : null}
			</div>
		</>
	);
}

function Filters({
	days,
	onDays,
	machine,
	onMachine,
	machines,
	project,
	onProject,
	projects,
	labels,
}: {
	days: SpendPeriod;
	onDays: (days: SpendPeriod) => void;
	machine: string;
	onMachine: (id: string) => void;
	machines: Machine[];
	project: string;
	onProject: (value: string) => void;
	projects: Project[];
	labels: LabelMap;
}) {
	// A project known only from a lesson has no sessions, so nothing to cost.
	const repositories = projects.filter((p) => p.basis !== null);
	return (
		<div
			style={{
				display: "flex",
				flexWrap: "wrap",
				gap: "var(--space-4)",
				margin: "0 0 var(--space-6)",
			}}
		>
			<div>
				<label htmlFor="spend-period" style={FIELD_LABEL}>
					Period
				</label>
				<select
					id="spend-period"
					value={days}
					onChange={(event) =>
						onDays(Number(event.target.value) as SpendPeriod)
					}
					style={SELECT}
				>
					{SPEND_PERIODS.map((period) => (
						<option key={period} value={period}>
							{PERIOD_LABELS[period]}
						</option>
					))}
				</select>
			</div>
			<div>
				<label htmlFor="spend-machine" style={FIELD_LABEL}>
					<Icon name="Key" />
					Machine
				</label>
				<select
					id="spend-machine"
					value={machine}
					onChange={(event) => onMachine(event.target.value)}
					style={SELECT}
				>
					<option value="">All machines</option>
					{machines.map((m) => (
						<option key={m.id} value={m.id}>
							{m.name}
						</option>
					))}
				</select>
			</div>
			<div>
				<label htmlFor="spend-repository" style={FIELD_LABEL}>
					<Icon name="Document" />
					Repository
				</label>
				<select
					id="spend-repository"
					value={project}
					onChange={(event) => onProject(event.target.value)}
					style={SELECT}
				>
					<option value="">All repositories</option>
					{repositories.map((p) => {
						const value = sessionFilterValue(p.project_key, p.machine_id);
						return (
							<option key={value} value={value}>
								{labels.get(labelIdentity(p.project_key, p.machine_id)) ??
									p.project_key}
							</option>
						);
					})}
				</select>
			</div>
		</div>
	);
}

function SpendStats({ spend }: { spend: Spend }) {
	const share = cacheShare(spend.tokens);
	return (
		<StatBand
			label="This period in numbers"
			stats={[
				{ value: formatUsd(spend.usd), label: "estimated spend" },
				{ value: formatTokens(totalTokens(spend.tokens)), label: "tokens" },
				{
					value: formatUsd(spend.usd / spend.sessions_with_usage),
					label: "per session, on average",
				},
				{
					value: share === null ? "–" : formatShare(share),
					label: "of input read from cache",
				},
			]}
		/>
	);
}

function DayByDay({ spend }: { spend: Spend }) {
	const shown = spend.by_day.slice(-DAYS_DRAWN);
	const total = shown.reduce((sum, day) => sum + day.usd, 0);
	const peak = shown.reduce(
		(best, day) => (day.usd > best.usd ? day : best),
		shown[0],
	);
	const highest = peak?.usd ?? 0;
	const described = shown
		.map((day) => (day.usd > 0 ? formatUsd(day.usd) : "none"))
		.join(", ");
	return (
		<Panel title="Day by day" open>
			<Caption>
				The last {plural(shown.length, "day")} came to {formatUsd(total)}.
				{highest > 0 && peak
					? ` Your most expensive day was ${longDay(peak.date)}, at ${formatUsd(peak.usd)}.`
					: ""}
			</Caption>
			<div style={{ overflowX: "auto" }}>
				<div
					role="img"
					data-testid="spend-days"
					aria-label={`Estimated spend per day, ${longDay(shown[0].date)} to ${longDay(shown[shown.length - 1].date)}: ${described}.`}
					style={{
						display: "grid",
						gridTemplateColumns: `repeat(${shown.length}, minmax(2.75rem, 1fr))`,
						gap: "var(--space-2)",
						alignItems: "end",
						minHeight: "10rem",
					}}
				>
					{shown.map((day) => {
						const isPeak = day === peak && highest > 0;
						return (
							<div
								key={day.date}
								style={{
									display: "flex",
									flexDirection: "column",
									alignItems: "center",
									gap: "var(--space-1)",
									fontSize: "var(--text-data-sm)",
									fontFamily: "var(--font-data)",
									fontVariantNumeric: "tabular-nums",
								}}
							>
								<span
									style={{ color: isPeak ? "var(--ink-hi)" : PALETTE.muted }}
								>
									{day.usd > 0 ? formatUsd(day.usd) : "—"}
								</span>
								<span
									data-peak={isPeak ? "true" : undefined}
									style={{
										width: "100%",
										height: `${day.usd > 0 ? Math.max(3, (day.usd / highest) * 100) : 0}px`,
										minHeight: day.usd > 0 ? "3px" : 0,
										maxHeight: "100px",
										background: isPeak ? "var(--gold)" : PALETTE.accent,
										borderBottom: `2px solid ${PALETTE.border}`,
									}}
								/>
								<span style={{ color: PALETTE.muted, whiteSpace: "nowrap" }}>
									{shortDay(day.date)}
								</span>
							</div>
						);
					})}
				</div>
			</div>
		</Panel>
	);
}

function ByRepository({
	spend,
	labels,
	machines,
}: {
	spend: Spend;
	labels: LabelMap;
	machines: Machine[];
}) {
	return (
		<Panel title="By repository" icon="Document" open>
			<Caption>
				Where the money went. Sessions that carried no repository are counted
				together.
			</Caption>
			<div style={{ overflowX: "auto" }}>
				<table
					aria-label="Spend by repository"
					style={{ width: "100%", borderCollapse: "collapse" }}
				>
					<thead>
						<tr>
							<th scope="col" style={HEADER}>
								Repository
							</th>
							<th scope="col" style={{ ...HEADER, ...NUMERIC }}>
								Sessions
							</th>
							<th scope="col" style={{ ...HEADER, ...NUMERIC }}>
								Tokens
							</th>
							<th scope="col" style={{ ...HEADER, ...NUMERIC }}>
								Estimated cost
							</th>
							<th scope="col" style={HEADER}>
								Share
							</th>
						</tr>
					</thead>
					<tbody>
						{spend.by_repository.map((row) => {
							const share = spend.usd > 0 ? row.usd / spend.usd : 0;
							const name = repositoryName(row, labels);
							return (
								<tr key={`${row.machine_id ?? ""}:${row.project_key ?? ""}`}>
									<td style={{ ...CELL, minWidth: "12rem" }}>
										{row.project_key === null ? (
											<span style={{ color: PALETTE.muted }}>{name}</span>
										) : (
											<Link
												to={projectPath(row.project_key, row.machine_id)}
												style={{
													color: PALETTE.accent,
													fontFamily:
														name === row.project_key
															? "var(--font-data)"
															: undefined,
												}}
											>
												{name}
											</Link>
										)}
										{/*
										 * A root key names a checkout on one machine, and can share
										 * its name with the remote key it is a clone of; the Projects
										 * page tells them apart the same way.
										 */}
										{row.basis === "root" ? (
											<span style={{ color: PALETTE.muted }}>
												{` on ${machines.find((m) => m.id === row.machine_id)?.name ?? "one machine"}`}
											</span>
										) : null}
									</td>
									<td style={{ ...CELL, ...NUMERIC }}>
										{row.sessions.toLocaleString()}
									</td>
									<td style={{ ...CELL, ...NUMERIC }}>
										{formatTokens(row.tokens)}
									</td>
									<td style={{ ...CELL, ...NUMERIC }}>{formatUsd(row.usd)}</td>
									<td style={{ ...CELL, minWidth: "9rem" }}>
										<div
											style={{
												display: "flex",
												alignItems: "center",
												gap: "var(--space-2)",
											}}
										>
											<ShareBar share={share} />
											<span style={NUMERIC}>{formatShare(share)}</span>
										</div>
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
		</Panel>
	);
}

function ByModel({ spend }: { spend: Spend }) {
	const top = spend.by_model.find((m) => m.usd !== null && m.usd > 0);
	return (
		<Panel title="By model" open>
			<Caption>
				{top && spend.usd > 0
					? `${modelName(top.model)} came to ${formatShare((top.usd ?? 0) / spend.usd)} of the estimate.`
					: "No model here has a list price."}
			</Caption>
			<ul
				style={{
					listStyle: "none",
					margin: 0,
					padding: 0,
					display: "flex",
					flexDirection: "column",
					gap: "var(--space-3)",
				}}
			>
				{spend.by_model.map((row) => {
					const share =
						row.usd !== null && spend.usd > 0 ? row.usd / spend.usd : 0;
					return (
						<li key={row.model}>
							<div
								style={{
									display: "flex",
									justifyContent: "space-between",
									flexWrap: "wrap",
									gap: "var(--space-2)",
									marginBottom: "var(--space-1)",
								}}
							>
								<span title={row.model}>{modelName(row.model)}</span>
								<span style={{ fontVariantNumeric: "tabular-nums" }}>
									{row.usd === null ? (
										<span style={{ color: PALETTE.muted }}>
											{formatTokens(row.tokens)} tokens, no list price
										</span>
									) : (
										<>
											<strong>{formatUsd(row.usd)}</strong> ·{" "}
											{formatShare(share)}
										</>
									)}
								</span>
							</div>
							<ShareBar share={share} />
						</li>
					);
				})}
			</ul>
		</Panel>
	);
}

/**
 * A plugin's or purpose's estimate, or "No list price" when none of its tokens
 * has one: $0.00 would read as free.
 */
function overheadCost(group: SpendOverheadGroup): string {
	return group.tokens > 0 && group.unpriced_tokens === group.tokens
		? "No list price"
		: formatUsd(group.usd);
}

/** Whether any session in the period has plugin overhead on record. */
function hasOverhead(spend: Spend): boolean {
	return (spend.overhead?.sessions_with_overhead ?? 0) > 0;
}

/** The line that names the overhead switch, where the page has none. */
/**
 * Cost per commit and per prompt, and what the cache did (ONL-377). Each
 * ratio is a total over a total, over the sessions with both sides on
 * record; the rest are named, never counted as zero.
 */
function WhatItBought({ spend }: { spend: Spend }) {
	const efficiency = spend.efficiency;
	if (!efficiency) return null;
	const { per_commit, per_prompt } = efficiency;
	if (
		judge(per_commit.sessions, per_commit.count) === "unknown" &&
		judge(per_prompt.sessions, per_prompt.count) === "unknown"
	) {
		return null;
	}
	const reads = readsPerWrite(spend.tokens);
	const notes: [string, string | null][] = [
		["Per commit", leftOutNote(per_commit.left_out)],
		["Per prompt", leftOutNote(per_prompt.left_out)],
	];
	const saving = cacheSaving(efficiency.cache);
	const noGit = per_commit.sessions === 0 && per_commit.left_out.no_git > 0;
	return (
		<Panel title="What it bought" icon="Cash" open>
			<StatBand
				label="What the spend bought"
				stats={[
					ratioStat(per_commit, "commit"),
					ratioStat(per_prompt, "prompt"),
					reads === null
						? { value: "–", label: "read per token cached: none cached" }
						: {
								value: formatRatio(reads),
								label: "tokens read from cache per token written",
							},
				]}
			/>
			<div
				data-testid="spend-efficiency-notes"
				style={{ color: PALETTE.muted, lineHeight: 1.5 }}
			>
				{notes.map(([name, note]) =>
					note === null ? null : (
						<p key={name} style={{ margin: "var(--space-3) 0 0" }}>
							<strong>{name}.</strong> {note}
						</p>
					),
				)}
				{saving === null ? null : (
					<p style={{ margin: "var(--space-3) 0 0" }}>{saving}</p>
				)}
				{noGit ? (
					<p
						data-testid="spend-git-off"
						style={{ margin: "var(--space-3) 0 0" }}
					>
						To see cost per commit, also run{" "}
						<code>onlooker git-context on</code>.
					</p>
				) : null}
			</div>
		</Panel>
	);
}

function OverheadOff() {
	return (
		<p
			data-testid="spend-overhead-off"
			style={{ margin: "var(--space-3) 0 0", color: PALETTE.muted }}
		>
			To see what plugins spend on their own model calls, also run{" "}
			<code>onlooker overhead on</code>.
		</p>
	);
}

/**
 * Plugins' own model calls (ONL-376), as their own estimate. Each is a nested
 * claude -p a plugin made with hooks off, so no session's transcript holds it
 * and no figure above counts it; this panel never adds one to the other.
 */
function PluginOverhead({ spend }: { spend: Spend }) {
	const overhead = spend.overhead;
	if (!overhead || overhead.sessions_with_overhead === 0) return null;
	const share = overheadShare(overhead);
	const notes = overheadNotes(overhead);
	return (
		<Panel title="Plugins’ own model calls" icon="Cash" open>
			<p
				data-testid="spend-overhead-lead"
				style={{ margin: 0, fontSize: "1.05rem", lineHeight: 1.6 }}
			>
				{share === null ? (
					<>
						Plugins’ own model calls cost about{" "}
						<strong>{formatUsd(overhead.usd)}</strong> across{" "}
						{plural(overhead.sessions_with_overhead, "session")}.
					</>
				) : (
					<>
						Plugins’ own model calls added about{" "}
						<strong>{formatUsd(overhead.usd)}</strong>, or{" "}
						<strong>{formatShare(share)}</strong> of the{" "}
						{formatUsd(
							overhead.paired.session_usd + overhead.paired.overhead_usd,
						)}{" "}
						that the {plural(overhead.paired.sessions, "session")} with both
						counts cost in all.
					</>
				)}
			</p>
			<Caption>
				A separate estimate from the sessions’ above, which never includes it.
				These are the <code>claude -p</code> calls plugins make for themselves,
				which no session’s transcript holds. Same list prices, same caveat.
			</Caption>
			<div style={{ overflowX: "auto" }}>
				<table
					aria-label="Plugins’ own model calls by plugin and purpose"
					style={{ width: "100%", borderCollapse: "collapse" }}
				>
					<thead>
						<tr>
							<th scope="col" style={HEADER}>
								Plugin, then what for
							</th>
							<th scope="col" style={{ ...HEADER, ...NUMERIC }}>
								Calls
							</th>
							<th scope="col" style={{ ...HEADER, ...NUMERIC }}>
								Tokens
							</th>
							<th scope="col" style={{ ...HEADER, ...NUMERIC }}>
								Estimated cost
							</th>
							<th scope="col" style={HEADER}>
								Share
							</th>
						</tr>
					</thead>
					<tbody>
						{overhead.by_plugin.flatMap((plugin) => {
							const of = (usd: number) =>
								overhead.usd > 0 ? usd / overhead.usd : 0;
							const purposes = overhead.by_purpose.filter(
								(row) => row.plugin === plugin.plugin,
							);
							return [
								<tr key={plugin.plugin}>
									<th
										scope="row"
										style={{
											...CELL,
											textAlign: "left",
											fontWeight: "bold",
											minWidth: "12rem",
										}}
									>
										{pluginName(plugin.plugin)}
									</th>
									<td style={{ ...CELL, ...NUMERIC }}>
										{plugin.calls.toLocaleString()}
									</td>
									<td style={{ ...CELL, ...NUMERIC }}>
										{formatTokens(plugin.tokens)}
									</td>
									<td style={{ ...CELL, ...NUMERIC }}>
										{overheadCost(plugin)}
									</td>
									<td style={{ ...CELL, minWidth: "9rem" }}>
										<div
											style={{
												display: "flex",
												alignItems: "center",
												gap: "var(--space-2)",
											}}
										>
											<ShareBar share={of(plugin.usd)} />
											<span style={NUMERIC}>{formatShare(of(plugin.usd))}</span>
										</div>
									</td>
								</tr>,
								...purposes.map((row) => (
									<tr key={`${row.plugin}:${row.purpose}`}>
										<td
											style={{
												...CELL,
												borderTop: "none",
												paddingLeft: "var(--space-6)",
												color: PALETTE.muted,
											}}
										>
											{purposeName(row.purpose)}
										</td>
										<td style={{ ...CELL, ...NUMERIC, borderTop: "none" }}>
											{row.calls.toLocaleString()}
										</td>
										<td style={{ ...CELL, ...NUMERIC, borderTop: "none" }}>
											{formatTokens(row.tokens)}
										</td>
										<td style={{ ...CELL, ...NUMERIC, borderTop: "none" }}>
											{overheadCost(row)}
										</td>
										<td style={{ ...CELL, borderTop: "none" }} />
									</tr>
								)),
							];
						})}
					</tbody>
				</table>
			</div>
			{notes.map((note) => (
				<p
					key={note}
					data-testid="spend-overhead-note"
					style={{
						margin: "var(--space-3) 0 0",
						color: PALETTE.muted,
						lineHeight: 1.5,
					}}
				>
					{note}
				</p>
			))}
		</Panel>
	);
}

function WhatIsCounted({ spend }: { spend: Spend }) {
	const rows: [string, number][] = [
		["Input", spend.tokens.input],
		["Cache writes", spend.tokens.cache_write_5m + spend.tokens.cache_write_1h],
		["Cache reads", spend.tokens.cache_read],
		["Output", spend.tokens.output],
	];
	return (
		<Panel title="What is counted" open>
			<Caption>Four kinds of tokens, each priced differently.</Caption>
			<dl style={{ margin: 0 }}>
				{rows.map(([name, count]) => (
					<div
						key={name}
						style={{
							display: "flex",
							justifyContent: "space-between",
							padding: "var(--space-2) 0",
							borderTop: `1px solid ${PALETTE.border}`,
						}}
					>
						<dt>{name}</dt>
						<dd style={{ margin: 0, ...NUMERIC }}>{formatTokens(count)}</dd>
					</div>
				))}
			</dl>
			<p
				style={{
					margin: "var(--space-4) 0 0",
					color: PALETTE.muted,
					lineHeight: 1.5,
				}}
			>
				Only counts leave your machine, never prompts or replies. Prices are
				applied here, so a price change corrects the past too.
			</p>
			{spend.efficiency ? (
				<p
					style={{
						margin: "var(--space-3) 0 0",
						color: PALETTE.muted,
						lineHeight: 1.5,
					}}
				>
					Cost per commit and per prompt are a total over a total, so one large
					session can move them. They leave out sessions another session or a
					script started, sessions with usage that has no list price, and
					plugins’ own calls.
				</p>
			) : null}
			{hasOverhead(spend) ? null : <OverheadOff />}
			{(spend.subagents?.sessions_with_subagents ?? 0) > 0 ? null : (
				<SubagentsOff />
			)}
		</Panel>
	);
}

function SubagentsOff() {
	return (
		<p
			data-testid="spend-subagents-off"
			style={{ margin: "var(--space-3) 0 0", color: PALETTE.muted }}
		>
			To see which kinds of subagent used what, also run{" "}
			<code>onlooker subagents on</code>.
		</p>
	);
}

/** An agent's estimate, or "No list price" when none of its tokens has one. */
function subagentCost(row: SpendSubagent): string {
	return row.tokens > 0 && row.unpriced_tokens === row.tokens
		? "No list price"
		: formatUsd(row.usd);
}

/**
 * What subagents used (ONL-382), by kind. Their tokens are already in the
 * sessions' estimate above, so this panel is a breakdown of it and says so;
 * it never adds to a total.
 */
function SubagentsUsed({ spend }: { spend: Spend }) {
	const subagents = spend.subagents;
	if (!subagents || subagents.sessions_with_subagents === 0) return null;
	const share = subagentShare(subagents);
	const of = (usd: number) => (subagents.usd > 0 ? usd / subagents.usd : 0);
	return (
		<Panel title="What subagents used" icon="Cash" open>
			<p
				data-testid="spend-subagents-lead"
				style={{ margin: 0, fontSize: "1.05rem", lineHeight: 1.6 }}
			>
				{subagentsLead(subagents)}
			</p>
			<Caption>
				Part of the estimate above, not added to it: a subagent’s tokens are its
				session’s.
				{share === null
					? ""
					: ` The share is over the ${plural(subagents.paired.sessions, "session")} with both counts on record.`}
			</Caption>
			<div style={{ overflowX: "auto" }}>
				<table
					aria-label="What subagents used, by kind"
					style={{ width: "100%", borderCollapse: "collapse" }}
				>
					<thead>
						<tr>
							<th scope="col" style={HEADER}>
								Kind
							</th>
							<th scope="col" style={{ ...HEADER, ...NUMERIC }}>
								Runs
							</th>
							<th scope="col" style={{ ...HEADER, ...NUMERIC }}>
								Typical run
							</th>
							<th scope="col" style={{ ...HEADER, ...NUMERIC }}>
								Estimated cost
							</th>
							<th scope="col" style={HEADER}>
								Share
							</th>
						</tr>
					</thead>
					<tbody>
						{subagents.by_agent.map((row) => (
							<tr key={row.agent}>
								<th
									scope="row"
									style={{
										...CELL,
										textAlign: "left",
										fontWeight: "normal",
										minWidth: "10rem",
									}}
								>
									{agentName(row.agent)}
								</th>
								<td style={{ ...CELL, ...NUMERIC }}>
									{row.runs.toLocaleString()}
									{row.unfinished > 0 ? (
										<span style={{ color: PALETTE.muted }}>
											{" "}
											({row.unfinished.toLocaleString()} unfinished)
										</span>
									) : null}
								</td>
								<td style={{ ...CELL, ...NUMERIC }}>
									{durationOrDash(row.median_ms)}
								</td>
								<td style={{ ...CELL, ...NUMERIC }}>{subagentCost(row)}</td>
								<td style={{ ...CELL, minWidth: "9rem" }}>
									<div
										style={{
											display: "flex",
											alignItems: "center",
											gap: "var(--space-2)",
										}}
									>
										<ShareBar share={of(row.usd)} />
										<span style={NUMERIC}>{formatShare(of(row.usd))}</span>
									</div>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			{subagents.unpriced_models.length > 0 ? (
				<p
					style={{
						margin: "var(--space-3) 0 0",
						color: PALETTE.muted,
						lineHeight: 1.5,
					}}
				>
					Some subagents used a model with no list price here (
					{subagents.unpriced_models.join(", ")}). Their tokens are left out of
					every dollar figure.
				</p>
			) : null}
		</Panel>
	);
}

function TopSessions({ spend }: { spend: Spend }) {
	if (spend.top_sessions.length === 0) return null;
	return (
		<Panel title="Most expensive sessions" icon="Monitor" open>
			<Caption>
				{spend.top_sessions.length === 1
					? "The one that cost the most in this period."
					: `The ${spend.top_sessions.length} that cost the most in this period.`}
			</Caption>
			<ol
				style={{
					listStyle: "none",
					margin: 0,
					padding: 0,
				}}
			>
				{spend.top_sessions.map((session) => (
					<li
						key={`${session.machine_id}:${session.session_id}`}
						style={{
							display: "flex",
							flexWrap: "wrap",
							alignItems: "baseline",
							gap: "var(--space-1) var(--space-3)",
							padding: "var(--space-2) 0",
							borderTop: `1px solid ${PALETTE.border}`,
						}}
					>
						<Link
							to={sessionPath(session.machine_id, session.session_id)}
							style={{ color: PALETTE.accent, flex: "1 1 16rem" }}
						>
							{session.title ?? "Untitled session"}
						</Link>
						<span style={{ color: PALETTE.muted }}>
							{`${sessionDay(session.started_at)} · ${formatTokens(session.tokens)} tokens`}
						</span>
						<span style={{ ...NUMERIC, minWidth: "5rem" }}>
							{formatUsd(session.usd)}
						</span>
					</li>
				))}
			</ol>
		</Panel>
	);
}
