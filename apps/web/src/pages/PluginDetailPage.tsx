import { AuthApiError } from "@onlooker/auth-react";
import {
	BAND_LABELS,
	bandsOf,
	PERIOD_WEEKS,
	periodOf,
	QUALITY_PLUGINS,
	TIMED_PLUGINS,
} from "@onlooker/plugin-health";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { WEBSITE_ORIGIN } from "../api/config";
import { type LabelMap, labelIdentity, listLabels } from "../api/labelsApi";
import {
	getPlugin,
	type PluginDetail,
	type PluginQuality,
	type PluginTimingDetail,
} from "../api/pluginsApi";
import FailureRateChart from "../components/FailureRateChart";
import { RepositoryName } from "../components/ProjectName";
import { PALETTE } from "../components/palette";
import {
	AssayerClaimChart,
	TribunalOutcomeChart,
	TribunalScoreChart,
} from "../components/QualityCharts";
import RunTimeChart from "../components/RunTimeChart";
import StatBand from "../components/StatBand";
import { Caption, EmptyState, Lead, Loading, Panel } from "../components/ui";
import { describeError } from "../lib/apiErrors";
import { EMITTERS } from "../lib/installedPlugins";
import {
	detailLead,
	durationOrDash,
	formatDuration,
	longRunsCaption,
	machinesNote,
	runExplainer,
	type SpeedSummary,
	speedSummary,
} from "../lib/pluginSpeed";
import {
	percent,
	readerTimeZone,
	type Trend,
	trendOf,
} from "../lib/pluginTrend";
import {
	hasKnownVersions,
	versionFinding,
	versionRateLabel,
} from "../lib/pluginVersionRates";
import { versionsNote } from "../lib/pluginVersions";
import { projectPath } from "../lib/projectPath";
import {
	assayerCountsLine,
	blockedLine,
	droppedNote,
	mergeQuality,
	periodQuality,
	qualityEmpty,
	qualityLead,
	scoreExplainer,
	tribunalCountsLine,
} from "../lib/quality";
import { sessionPath } from "../lib/sessionPath";

// One plugin's twelve weeks (ONL-327): which way it's heading, the sessions
// it failed in, and the versions its machines run today. Which version ran
// in each session comes from the CLI (ONL-331); which version each machine
// runs today comes from its inventory.

type Read =
	| { kind: "pending" }
	| { kind: "ready"; detail: PluginDetail }
	| { kind: "missing" }
	| { kind: "failed"; message: string };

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

function day(iso: string): string {
	return new Date(iso).toLocaleDateString(undefined, {
		month: "short",
		day: "numeric",
	});
}

export default function PluginDetailPage() {
	const { name = "" } = useParams();
	const navigate = useNavigate();
	const [read, setRead] = useState<Read>({ kind: "pending" });
	// Quiet on failure: a missing repository label costs a row a name, not the page.
	const [labels, setLabels] = useState<LabelMap>(new Map());

	useEffect(() => {
		let active = true;
		setRead({ kind: "pending" });
		getPlugin(name, readerTimeZone())
			.then((detail) => {
				if (active) setRead({ kind: "ready", detail });
			})
			.catch((error: unknown) => {
				if (!active) return;
				if (error instanceof AuthApiError && error.status === 404) {
					setRead({ kind: "missing" });
				} else {
					setRead({
						kind: "failed",
						message: describeError(error, "That plugin could not be read."),
					});
				}
			});
		return () => {
			active = false;
		};
	}, [name]);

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

	return (
		<div>
			<p style={{ margin: "0 0 var(--space-4)" }}>
				<Link to="/plugins" style={{ color: PALETTE.accent }}>
					← All plugins
				</Link>
			</p>
			{read.kind === "pending" ? (
				<Loading label="Reading this plugin's history…" />
			) : read.kind === "missing" ? (
				<EmptyState
					title="No plugin by that name has reported anything."
					action={{
						label: "Back to Plugins",
						onClick: () => navigate("/plugins"),
					}}
				>
					Nothing in the last 12 weeks heard from it, and none of your machines
					lists it as installed.
				</EmptyState>
			) : read.kind === "failed" ? (
				<p role="alert" style={{ color: PALETTE.danger }}>
					{read.message}
				</p>
			) : (
				<Detail detail={read.detail} labels={labels} />
			)}
		</div>
	);
}

const TH = { textAlign: "left" } as const;
const NUM = { textAlign: "right", fontVariantNumeric: "tabular-nums" } as const;

/** A count's bar, as a share of the largest; decoration beside the number. */
function Bar({
	value,
	of,
	filled,
}: {
	value: number;
	of: number;
	filled: boolean;
}) {
	return (
		<span
			aria-hidden="true"
			style={{
				display: "inline-block",
				width: `${of === 0 ? 0 : (value / of) * 8}rem`,
				height: "12px",
				marginRight: "var(--space-2)",
				verticalAlign: "middle",
				background: filled ? PALETTE.accent : "transparent",
				border: value > 0 ? `2px solid ${PALETTE.accent}` : "none",
			}}
		/>
	);
}

/**
 * How long this plugin's runs take (ONL-368): the numbers, the twelve weeks,
 * the spread of run lengths, the machines, and the slowest sessions. Shown
 * only when there are run times; the failure sections below never depend on
 * them.
 */
function RunTimes({
	name,
	trend,
	summary,
	timing,
	labels,
}: {
	name: string;
	trend: Trend;
	summary: SpeedSummary;
	timing: PluginTimingDetail;
	labels: LabelMap;
}) {
	const now = summary.current;
	const before = summary.previous;
	const bandsNow = bandsOf(now.bucketed.buckets);
	const bandsBefore = bandsOf(before.bucketed.buckets);
	const most = Math.max(1, ...bandsNow, ...bandsBefore);
	const machineNote = machinesNote(timing.machines);
	return (
		<>
			<Caption>{runExplainer(name, summary)}</Caption>
			<StatBand
				label="Run times in numbers"
				stats={[
					{
						value: durationOrDash(now.period.median_ms),
						label: "typical run",
					},
					{
						value: durationOrDash(now.period.p95_ms),
						label: "slowest typical",
					},
					{ value: String(now.bucketed.runs), label: "runs" },
					{
						value:
							trend.current.rate === null ? "—" : percent(trend.current.rate),
						label: "of sessions failed",
						danger: (trend.current.rate ?? 0) > 0,
					},
				]}
			/>

			<Panel title="Twelve weeks" open>
				<Caption>
					The typical run, by week, with the slowest typical run marked on each
					bar.
				</Caption>
				<RunTimeChart weeks={timing.weeks} />
			</Panel>

			<Panel title="How long runs take" open>
				<Caption>{longRunsCaption(summary)}</Caption>
				<table
					data-testid="run-bands"
					style={{ borderCollapse: "collapse", width: "100%" }}
				>
					<thead>
						<tr style={muted}>
							<th scope="col" style={TH}>
								Length
							</th>
							<th scope="col" style={TH}>
								The {PERIOD_WEEKS} weeks before
							</th>
							<th scope="col" style={TH}>
								The last {PERIOD_WEEKS} weeks
							</th>
						</tr>
					</thead>
					<tbody>
						{BAND_LABELS.map((band, i) => (
							<tr key={band}>
								<th scope="row" style={{ ...TH, fontWeight: 400 }}>
									{band}
								</th>
								<td>
									<Bar value={bandsBefore[i] ?? 0} of={most} filled={false} />
									{bandsBefore[i] ?? 0}
								</td>
								<td>
									<Bar value={bandsNow[i] ?? 0} of={most} filled />
									{bandsNow[i] ?? 0}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</Panel>

			{timing.machines.length > 0 ? (
				<Panel title="Where it is slow" open>
					<Caption>
						Typical run by machine, over the last {PERIOD_WEEKS} weeks.
						{machineNote ? ` ${machineNote}` : ""}
					</Caption>
					<table
						data-testid="run-machines"
						style={{ borderCollapse: "collapse", width: "100%" }}
					>
						<thead>
							<tr style={muted}>
								<th scope="col" style={TH}>
									Machine
								</th>
								<th scope="col" style={TH}>
									Version
								</th>
								<th scope="col" style={NUM}>
									Runs
								</th>
								<th scope="col" style={NUM}>
									Typical
								</th>
							</tr>
						</thead>
						<tbody>
							{timing.machines.map((m) => {
								const typical = periodOf(m).median_ms;
								return (
									<tr key={m.machine_id}>
										<td>{m.machine_name}</td>
										<td style={{ fontFamily: "var(--font-data)" }}>
											{m.versions.length > 0
												? m.versions.join(", ")
												: "unknown"}
										</td>
										<td style={NUM}>{m.runs}</td>
										<td style={NUM}>
											{typical === null
												? "Too few runs"
												: formatDuration(typical)}
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</Panel>
			) : null}

			{timing.slowest.length > 0 ? (
				<Panel title="Slowest runs" open>
					<Caption>
						The longest single run in each of the{" "}
						{timing.slowest.length === 1
							? "slowest session"
							: `${timing.slowest.length} slowest sessions`}{" "}
						of the last {PERIOD_WEEKS} weeks.
					</Caption>
					<ul
						data-testid="slowest-runs"
						style={{ margin: 0, padding: 0, listStyle: "none" }}
					>
						{timing.slowest.map((s) => (
							<li key={`${s.machine_id}:${s.session_id}`} style={ROW}>
								<Link
									to={sessionPath(s.machine_id, s.session_id)}
									style={{
										display: "inline-flex",
										alignItems: "center",
										minHeight: "44px",
										color: PALETTE.accent,
									}}
								>
									{when(s.started_at)}
								</Link>
								<span>{s.machine_name}</span>
								{s.projects.map((p) => {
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
								<span style={{ marginLeft: "auto", ...NUM }}>
									{formatDuration(s.max_ms)}
								</span>
							</li>
						))}
					</ul>
				</Panel>
			) : null}
		</>
	);
}

const SUBHEAD = {
	margin: "var(--space-5) 0 var(--space-2)",
	fontSize: "var(--text-body-md)",
	fontWeight: 700,
} as const;

/**
 * How tribunal or assayer judged work (ONL-374), for the plugins in
 * QUALITY_PLUGINS only. After run times and before the failure sections: run
 * times say how long it took, this says what it decided, and the failure
 * sections below never depend on either.
 *
 * Null quality is both "the switch is off" and "it's on and nothing was
 * judged in twelve weeks"; the API can't tell those apart, so the copy names
 * both, as timing's `timing-off` text names its switch.
 */
function HowItJudged({
	name,
	quality,
}: {
	name: string;
	quality: PluginQuality | null;
}) {
	if (quality === null) {
		return (
			<Panel title="How it judged" open>
				<p
					data-testid="quality-off"
					style={{ margin: "0 0 var(--space-6)", ...muted }}
				>
					How it judged needs quality turned on. Use{" "}
					<code>onlooker quality on</code>. {qualityEmpty(name)}
				</p>
			</Panel>
		);
	}
	const { counts } = periodQuality(quality.weeks);
	// The whole twelve weeks, since every chart below shows them all.
	const dropped = droppedNote(
		name,
		quality.weeks.reduce((all, week) => mergeQuality(all, week.counts), {}),
	);
	const blocked = name === "tribunal" ? blockedLine(counts) : null;
	return (
		<Panel title="How it judged" open>
			<p
				data-testid="quality-lead"
				style={{ margin: "0 0 var(--space-4)", maxWidth: "44rem" }}
			>
				{qualityLead(name, quality.weeks)}
			</p>
			{name === "assayer" ? (
				<>
					<h3 style={SUBHEAD}>Claims by week</h3>
					<Caption>
						<span data-testid="quality-counts">
							{assayerCountsLine(counts)}
						</span>
						{` in the last ${PERIOD_WEEKS} weeks. Not checked is the claims under assayer's confidence floor, skipped before any check.`}
					</Caption>
					<AssayerClaimChart weeks={quality.weeks} />
				</>
			) : (
				<>
					<h3 style={SUBHEAD}>Outcomes by week</h3>
					<Caption>
						<span data-testid="quality-counts">
							{tribunalCountsLine(counts)}
						</span>
						{` in the last ${PERIOD_WEEKS} weeks.`}
						{blocked ? ` ${blocked}` : ""}
					</Caption>
					<TribunalOutcomeChart weeks={quality.weeks} />
					<h3 style={SUBHEAD}>Final score by week</h3>
					<Caption>{scoreExplainer()}</Caption>
					<TribunalScoreChart weeks={quality.weeks} />
				</>
			)}
			{dropped ? (
				<p style={{ margin: "var(--space-4) 0 0", ...muted }}>{dropped}</p>
			) : null}
		</Panel>
	);
}

function Detail({
	detail,
	labels,
}: {
	detail: PluginDetail;
	labels: LabelMap;
}) {
	const note = versionsNote(detail.machines);
	const trend = trendOf(detail.weeks);
	const summary = speedSummary(detail.timing?.weeks);
	return (
		<>
			<h2
				style={{
					display: "flex",
					alignItems: "baseline",
					gap: "var(--space-4)",
					margin: "0 0 var(--space-4)",
				}}
			>
				{detail.name}
				{/* onlooker.dev has a page only for plugins the schema knows. */}
				{EMITTERS.has(detail.name) ? (
					<a
						href={`${WEBSITE_ORIGIN}/plugins/${encodeURIComponent(detail.name)}`}
						style={{
							color: PALETTE.accent,
							fontSize: "0.6em",
							fontWeight: 400,
						}}
					>
						Docs
					</a>
				) : null}
			</h2>

			<Lead testId="plugin-finding">
				{detailLead(detail.name, trend, summary)}
			</Lead>

			{summary && detail.timing ? (
				<RunTimes
					name={detail.name}
					trend={trend}
					summary={summary}
					timing={detail.timing}
					labels={labels}
				/>
			) : (
				<p
					data-testid="timing-off"
					style={{ margin: "0 0 var(--space-6)", ...muted }}
				>
					{TIMED_PLUGINS.has(detail.name) ? (
						<>
							Run times need timing turned on. Use{" "}
							<code>onlooker plugin-timing on</code>.
						</>
					) : (
						`${detail.name} doesn't report how long its runs take, so there are no run times to show.`
					)}
				</p>
			)}

			{QUALITY_PLUGINS.has(detail.name) ? (
				<HowItJudged name={detail.name} quality={detail.quality ?? null} />
			) : null}

			<Panel title="Failure rate by week">
				<FailureRateChart weeks={detail.weeks} />
			</Panel>

			<Panel title="Failure rate by version">
				{hasKnownVersions(detail.versions) ? (
					<>
						<p
							data-testid="version-finding"
							style={{ margin: "0 0 var(--space-2)" }}
						>
							{versionFinding(detail.versions)}
						</p>
						<table
							data-testid="version-table"
							style={{ borderCollapse: "collapse", width: "100%" }}
						>
							<thead>
								<tr style={muted}>
									<th scope="col" style={{ textAlign: "left" }}>
										Version
									</th>
									<th scope="col" style={{ textAlign: "left" }}>
										Sessions
									</th>
									<th scope="col" style={{ textAlign: "left" }}>
										% failed
									</th>
									<th scope="col" style={{ textAlign: "left" }}>
										First seen
									</th>
									<th scope="col" style={{ textAlign: "left" }}>
										Last seen
									</th>
								</tr>
							</thead>
							<tbody>
								{detail.versions.map((v) => (
									<tr key={v.version ?? "unknown"}>
										<td
											style={{
												fontFamily: "var(--font-data)",
												overflowWrap: "anywhere",
											}}
										>
											{v.version ?? "unknown"}
										</td>
										<td>{v.sessions}</td>
										<td>{versionRateLabel(v)}</td>
										<td style={muted}>{day(v.first_seen)}</td>
										<td style={muted}>{day(v.last_seen)}</td>
									</tr>
								))}
							</tbody>
						</table>
					</>
				) : (
					<p style={{ margin: 0, color: PALETTE.muted }}>
						No versions recorded yet. Sessions record plugin versions once the
						plugins and the onlooker CLI are upgraded.
					</p>
				)}
			</Panel>

			<Panel title="Sessions that failed">
				{detail.failed_sessions.length === 0 ? (
					<p style={{ margin: 0, color: PALETTE.muted }}>
						No session failed in the last 12 weeks.
					</p>
				) : (
					<ul
						data-testid="failed-sessions"
						style={{ margin: 0, padding: 0, listStyle: "none" }}
					>
						{detail.failed_sessions.map((s) => (
							<li key={`${s.machine_id}:${s.session_id}`} style={ROW}>
								<Link
									to={sessionPath(s.machine_id, s.session_id)}
									style={{ color: PALETTE.accent }}
								>
									{when(s.started_at)}
								</Link>
								<span>{s.machine_name}</span>
								{s.versions ? (
									<span style={{ fontFamily: "var(--font-data)" }}>
										{s.versions.join(", ")}
									</span>
								) : null}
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
								<span style={{ marginLeft: "auto", color: PALETTE.danger }}>
									<span aria-hidden="true">✕ </span>
									{`Failed ${s.failed}×`}
								</span>
							</li>
						))}
					</ul>
				)}
			</Panel>

			<Panel title="Machines and versions">
				{detail.reporting_machines === 0 ? (
					<p style={{ margin: 0, color: PALETTE.muted }}>
						No machine has reported its installed plugins.
					</p>
				) : detail.machines.length === 0 ? (
					<p style={{ margin: 0, color: PALETTE.muted }}>
						Not installed on any machine that reports its plugins.
					</p>
				) : (
					<>
						{note ? (
							<p style={{ margin: "0 0 var(--space-2)" }}>{note}</p>
						) : null}
						<table style={{ borderCollapse: "collapse", width: "100%" }}>
							<thead>
								<tr style={muted}>
									<th scope="col" style={{ textAlign: "left" }}>
										Machine
									</th>
									<th scope="col" style={{ textAlign: "left" }}>
										Scope
									</th>
									<th scope="col" style={{ textAlign: "left" }}>
										Version
									</th>
									<th scope="col" style={{ textAlign: "left" }}>
										Enabled
									</th>
									<th scope="col" style={{ textAlign: "left" }}>
										Reported
									</th>
								</tr>
							</thead>
							<tbody>
								{detail.machines.flatMap((m) =>
									m.scopes.map((scope) => (
										<tr key={`${m.machine_id}:${scope.scope}`}>
											<td>{m.machine_name}</td>
											<td style={{ fontFamily: "var(--font-data)" }}>
												{scope.scope}
											</td>
											<td style={{ fontFamily: "var(--font-data)" }}>
												{scope.version}
											</td>
											<td>
												{scope.enabled === null
													? "Unknown"
													: scope.enabled
														? "Yes"
														: "No"}
											</td>
											<td style={muted}>{when(m.inventory_at)}</td>
										</tr>
									)),
								)}
							</tbody>
						</table>
					</>
				)}
			</Panel>
		</>
	);
}
