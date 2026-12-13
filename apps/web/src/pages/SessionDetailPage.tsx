import { AuthApiError } from "@onlooker/auth-react";
import { type ReactNode, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { type LabelMap, labelIdentity, listLabels } from "../api/labelsApi";
import { listMachines, type Machine } from "../api/machinesApi";
import {
	getSession,
	type SessionDetail,
	type SessionRef,
} from "../api/sessionsApi";
import { RepositoryName } from "../components/ProjectName";
import { PALETTE } from "../components/palette";
import { SessionTitle } from "../components/SessionRow";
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
import { projectPath } from "../lib/projectPath";
import {
	elapsedMs,
	failuresOf,
	kindBars,
	type PluginRow,
	pluginRows,
	repoShares,
	times,
} from "../lib/sessionDetail";
import { sessionPath } from "../lib/sessionPath";
import { durationMsOf, formatDurationMs, plural } from "../lib/sessionRollup";
import { sessionCostStat } from "../lib/spend";

// One session, on its own page (ONL-317). Reached from a Sessions row's time.
// Everything here comes from the one session summary the API stores; nothing
// is read across sessions.

type Read =
	| { kind: "pending" }
	| { kind: "ready"; detail: SessionDetail }
	| { kind: "missing" }
	| { kind: "failed"; message: string };

const MONO = {
	fontFamily: "var(--font-data)",
	fontSize: "var(--text-data-md)",
	letterSpacing: "1px",
	textTransform: "uppercase",
	color: PALETTE.muted,
} as const;

const ROW = {
	display: "flex",
	flexWrap: "wrap",
	alignItems: "baseline",
	gap: "var(--space-1) var(--space-4)",
	padding: "var(--space-3) 0",
	borderBottom: `2px solid ${PALETTE.border}`,
} as const;

function headerWhen(iso: string): string {
	const at = new Date(iso);
	const day = at.toLocaleDateString(undefined, {
		weekday: "long",
		day: "numeric",
		month: "long",
	});
	const time = at.toLocaleTimeString(undefined, {
		hour: "numeric",
		minute: "2-digit",
	});
	return `${day} · ${time}`;
}

function neighborLabel(ref: SessionRef): string {
	const at = new Date(ref.started_at);
	const day = at.toLocaleDateString(undefined, {
		weekday: "long",
		day: "numeric",
		month: "short",
	});
	const time = at.toLocaleTimeString(undefined, {
		hour: "numeric",
		minute: "2-digit",
	});
	const ms = durationMsOf(ref);
	// "Still running", as the session's own row on Sessions says it.
	const length =
		ref.ended_at === null ? "Still running" : formatDurationMs(ms ?? -1);
	return length ? `${day}, ${time} · ${length}` : `${day}, ${time}`;
}

function PluginLine({ row }: { row: PluginRow }) {
	const said: Record<PluginRow["state"], string> = {
		produced: "Produced output",
		idle: "Ran without output",
		skipped: "Skipped",
		unclassified: "Not recognized by this version of Onlooker",
		"failed-only": "",
	};
	return (
		<div style={ROW}>
			<span style={{ fontWeight: 700, color: "var(--ink-hi)" }}>
				{row.plugin}
			</span>
			{said[row.state] ? (
				<span style={{ color: PALETTE.muted }}>{said[row.state]}</span>
			) : null}
			{row.output > 0 ? (
				<span style={{ fontVariantNumeric: "tabular-nums" }}>
					{row.output.toLocaleString()}
				</span>
			) : null}
			{row.failed > 0 ? (
				<span style={{ marginLeft: "auto", color: PALETTE.danger }}>
					{/* The word "Failed" carries it for a screen reader. */}
					<span aria-hidden="true">✕ </span>
					{`Failed ${row.failed}×`}
				</span>
			) : null}
		</div>
	);
}

export default function SessionDetailPage() {
	const { machineId = "", sessionId = "" } = useParams();
	const navigate = useNavigate();
	const [read, setRead] = useState<Read>({ kind: "pending" });
	// Both deliberately quiet on failure: a missing machine name or repository
	// label costs the page a word, not the page. Pending and failed differ for
	// machines: the header waits for a name, but says "one machine" for a
	// failed read.
	const [machines, setMachines] = useState<Machine[] | "pending" | "failed">(
		"pending",
	);
	const [labels, setLabels] = useState<LabelMap>(new Map());

	useEffect(() => {
		let active = true;
		setRead({ kind: "pending" });
		getSession(machineId, sessionId)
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
						message: describeError(error, "That session could not be read."),
					});
				}
			});
		return () => {
			active = false;
		};
	}, [machineId, sessionId]);

	useEffect(() => {
		let active = true;
		listMachines()
			.then(({ machines: loaded }) => {
				if (active) setMachines(loaded);
			})
			.catch(() => {
				if (active) setMachines("failed");
			});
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
				<Link
					to="/sessions"
					style={{
						display: "inline-flex",
						alignItems: "center",
						// A touch target, as the header's nav links are.
						minHeight: "44px",
						color: PALETTE.accent,
					}}
				>
					← All sessions
				</Link>
			</p>
			{read.kind === "pending" ? (
				<Loading label="Reading this session…" />
			) : read.kind === "missing" ? (
				<EmptyState
					title="This session isn't in your feed."
					action={{
						label: "Back to Sessions",
						onClick: () => navigate("/sessions"),
					}}
				>
					It may belong to another account, or it was removed after 180 days.
				</EmptyState>
			) : read.kind === "failed" ? (
				<p role="alert" style={{ color: PALETTE.danger }}>
					{read.message}
				</p>
			) : (
				<Detail
					detail={read.detail}
					machineName={
						machines === "pending"
							? null
							: machines === "failed"
								? "one machine"
								: (machines.find((m) => m.id === read.detail.session.machine_id)
										?.name ?? "one machine")
					}
					labels={labels}
				/>
			)}
		</div>
	);
}

function Detail({
	detail,
	machineName,
	labels,
}: {
	detail: SessionDetail;
	/** Null while the machines are still being read. */
	machineName: string | null;
	labels: LabelMap;
}) {
	const { session, earlier, later } = detail;
	const running = session.ended_at === null;
	const ms = elapsedMs(session, new Date());
	const length = ms === null ? null : formatDurationMs(ms);
	const rows = pluginRows(session.counts_by_type);
	const failures = rows ? failuresOf(rows) : [];
	const output = (rows ?? []).reduce((sum, row) => sum + row.output, 0);
	const failedCount = failures.reduce((sum, f) => sum + f.count, 0);
	const costStat = sessionCostStat(session.usage, session.cost);
	const bars = kindBars(session.counts_by_prefix);
	const repos = repoShares(session.counts_by_project, session.machine_id);

	const clauses: ReactNode[] = [];
	if (output > 0) {
		clauses.push(
			<span key="output">
				Plugins produced output <LeadValue>{times(output)}</LeadValue>
			</span>,
		);
	}
	if (failures.length === 1) {
		clauses.push(
			<span key="failed">
				<strong style={{ color: PALETTE.danger }}>
					{`${failures[0].plugin} failed ${times(failures[0].count)}`}
				</strong>
			</span>,
		);
	} else if (failures.length > 1) {
		clauses.push(
			<span key="failed">
				<strong style={{ color: PALETTE.danger }}>
					{`${failures.length} plugins failed`}
				</strong>
			</span>,
		);
	}

	return (
		<>
			{/* What the session was about, when its machine had titles on (ONL-340). */}
			{session.title ? <SessionTitle title={session.title} /> : null}
			<p
				data-testid="session-header"
				style={{ ...MONO, margin: "0 0 var(--space-2)" }}
			>
				{headerWhen(session.started_at)}
				{machineName === null ? null : ` · ${machineName}`}
				{session.subordinate === true ? (
					<span title="Started by another session or a script">
						{" · Spawned"}
					</span>
				) : null}
			</p>

			<Lead testId="session-headline">
				{running ? "This session has been running " : "This session ran "}
				<LeadValue>{length || "an unknown time"}</LeadValue>
				{" and took "}
				<LeadValue>{plural(session.prompts, "prompt")}</LeadValue>
				{/* A failure clause starts with a plugin's lowercase name, so on its
				    own it joins this sentence rather than starting the next. */}
				{output === 0 && clauses.length > 0 ? ", and " : "."}
				{output > 0 ? " " : null}
				{clauses.length === 2 ? (
					<>
						{clauses[0]}
						{", and "}
						{clauses[1]}
					</>
				) : (
					clauses[0]
				)}
				{clauses.length > 0 ? "." : null}
			</Lead>

			<div style={{ marginBottom: "var(--space-7)" }}>
				<StatBand
					label="This session in numbers"
					stats={[
						{ value: length || "–", label: running ? "so far" : "long" },
						{ value: session.prompts.toLocaleString(), label: "prompts" },
						{
							value: session.compactions.toLocaleString(),
							label: session.compactions === 1 ? "compaction" : "compactions",
						},
						{
							value: failedCount.toLocaleString(),
							label: "plugin failures",
							danger: failedCount > 0,
						},
						// Only with usage on record (ONL-343): none is not $0.
						...(costStat ? [costStat] : []),
					]}
				/>
			</div>

			{failures.length > 0 ? (
				<div
					data-testid="session-worth-a-look"
					style={{ marginBottom: "var(--space-7)" }}
				>
					<Panel title="Worth a look" open>
						{failures.map((f) => (
							<p key={f.plugin} style={{ ...ROW, margin: 0 }}>
								<span>
									<strong style={{ color: "var(--ink-hi)" }}>
										{`${f.plugin} failed ${times(f.count)}`}
									</strong>
									{" in this session. "}
									{f.output > 0
										? `It produced output ${times(f.output)} as well.`
										: "It produced no output."}
								</span>
							</p>
						))}
					</Panel>
				</div>
			) : null}

			<div
				style={{
					display: "grid",
					gridTemplateColumns:
						"repeat(auto-fit, minmax(min(420px, 100%), 1fr))",
					gap: "var(--space-7)",
					marginBottom: "var(--space-7)",
				}}
			>
				<div data-testid="session-plugins">
					<Panel title="Plugins" icon="Plug" open>
						{rows === null ? (
							<Caption>
								This session was synced before plugin activity was recorded.
							</Caption>
						) : (
							<>
								<Caption>
									What each plugin did in this session, most active first.
								</Caption>
								{rows.length === 0 ? (
									<p style={{ margin: 0, color: PALETTE.muted }}>
										No plugin reported anything in this session.
									</p>
								) : (
									rows.map((row) => <PluginLine key={row.plugin} row={row} />)
								)}
							</>
						)}
					</Panel>
				</div>

				<div data-testid="session-kinds">
					<Panel title="Events by kind" icon="Monitor" open>
						<Caption>
							What the session reported, by the first part of each event's name.
						</Caption>
						{bars.map((bar) => (
							<div key={bar.kind} style={{ marginBottom: "var(--space-3)" }}>
								<div
									style={{
										display: "flex",
										justifyContent: "space-between",
										marginBottom: "var(--space-1)",
									}}
								>
									<span style={{ fontWeight: 700, color: "var(--ink-hi)" }}>
										{bar.kind}
									</span>
									<span style={{ fontVariantNumeric: "tabular-nums" }}>
										{bar.count.toLocaleString()}
									</span>
								</div>
								<div
									aria-hidden="true"
									style={{
										height: "12px",
										width: `${bar.widthPct}%`,
										background: PALETTE.accent,
									}}
								/>
							</div>
						))}
					</Panel>
				</div>
			</div>

			{repos.length > 0 ? (
				<div
					data-testid="session-repos"
					style={{ marginBottom: "var(--space-7)" }}
				>
					<Panel title="Repositories" icon="Document" open>
						<Caption>
							Where the events happened. A name is yours; a key stands in until
							you give it one.
						</Caption>
						{repos.map((repo) => (
							<div key={`${repo.machineId ?? ""}:${repo.key}`} style={ROW}>
								<RepositoryName
									project={{ key: repo.key, machineId: repo.machineId }}
									name={
										labels.get(labelIdentity(repo.key, repo.machineId)) ?? null
									}
									href={projectPath(repo.key, repo.machineId)}
								/>
								<span
									style={{ color: PALETTE.muted }}
								>{`${repo.sharePct}%`}</span>
								<span
									style={{
										marginLeft: "auto",
										fontVariantNumeric: "tabular-nums",
									}}
								>
									{plural(repo.events, "event")}
								</span>
							</div>
						))}
					</Panel>
				</div>
			) : null}

			<nav
				aria-label="Other sessions"
				style={{
					display: "flex",
					flexWrap: "wrap",
					justifyContent: "space-between",
					gap: "var(--space-4)",
					padding: "var(--space-4) 0",
					borderTop: `2px solid ${PALETTE.border}`,
				}}
			>
				{earlier ? (
					<Link
						data-testid="session-earlier"
						to={sessionPath(earlier.machine_id, earlier.session_id)}
						style={{
							display: "flex",
							flexDirection: "column",
							justifyContent: "center",
							minHeight: "44px",
							color: PALETTE.accent,
						}}
					>
						<span style={MONO}>← Earlier</span>
						<span>{neighborLabel(earlier)}</span>
					</Link>
				) : (
					<span />
				)}
				{later ? (
					<Link
						data-testid="session-later"
						to={sessionPath(later.machine_id, later.session_id)}
						style={{
							display: "flex",
							flexDirection: "column",
							justifyContent: "center",
							alignItems: "flex-end",
							minHeight: "44px",
							color: PALETTE.accent,
						}}
					>
						<span style={MONO}>Later →</span>
						<span>{neighborLabel(later)}</span>
					</Link>
				) : null}
			</nav>
		</>
	);
}
