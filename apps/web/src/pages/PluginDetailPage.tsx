import { AuthApiError } from "@onlooker/auth-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { WEBSITE_ORIGIN } from "../api/config";
import { type LabelMap, labelIdentity, listLabels } from "../api/labelsApi";
import { getPlugin, type PluginDetail } from "../api/pluginsApi";
import FailureRateChart from "../components/FailureRateChart";
import { RepositoryName } from "../components/ProjectName";
import { PALETTE } from "../components/palette";
import { EmptyState, Lead, Loading, Panel } from "../components/ui";
import { describeError } from "../lib/apiErrors";
import { EMITTERS } from "../lib/installedPlugins";
import { detailFinding, readerTimeZone, trendOf } from "../lib/pluginTrend";
import {
	hasKnownVersions,
	versionFinding,
	versionRateLabel,
} from "../lib/pluginVersionRates";
import { versionsNote } from "../lib/pluginVersions";
import { projectPath } from "../lib/projectPath";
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

function Detail({
	detail,
	labels,
}: {
	detail: PluginDetail;
	labels: LabelMap;
}) {
	const note = versionsNote(detail.machines);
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
				{detailFinding(trendOf(detail.weeks))}
			</Lead>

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
