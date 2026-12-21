import { AuthApiError } from "@onlooker/auth-react";
import { type ReactNode, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import type { SessionContext } from "../api/contextApi";
import { type LabelMap, labelIdentity, listLabels } from "../api/labelsApi";
import { listMachines, type Machine } from "../api/machinesApi";
import {
	getSession,
	type SessionDetail,
	type SessionGitView,
	type SessionRef,
	type SessionSummary,
	type SessionToolsView,
	type ToolRepeat,
} from "../api/sessionsApi";
import { BranchBadge } from "../components/BranchStatus";
import BucketBars from "../components/BucketBars";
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
import {
	contextBucketLabels,
	keptLabel,
	sessionContextLine,
} from "../lib/context";
import { badgeText, dayLabel, minutesText } from "../lib/gitContext";
import { formatDuration } from "../lib/pluginSpeed";
import { readerTimeZone } from "../lib/pluginTrend";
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
import {
	cappedNote,
	clockTime,
	markStatus,
	repeatBadge,
	repeatSentence,
	shareRows,
	timelineLabel,
	timelinePlacement,
	timelineTicks,
	toolFindings,
	toolLabel,
	toolLead,
} from "../lib/sessionTools";
import { formatTokens, sessionCostStat } from "../lib/spend";
import { sessionSubagentsLine } from "../lib/subagents";
import "./session-detail.css";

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

/** The lead after its length, when the session carried tool names. */
function ToolLeadTail({ view }: { view: SessionToolsView }) {
	const { calls, failed, loop } = toolLead(view);
	return (
		<>
			{" and made "}
			<LeadValue>{calls}</LeadValue>
			{"."}
			{failed === null ? (
				" None failed."
			) : (
				<>
					{" "}
					<LeadValue>{failed}</LeadValue>
					{" failed"}
					{loop ? (
						<>
							{", and one "}
							<LeadValue>{loop.label}</LeadValue>
							{` call failed ${times(loop.failures)} in a row ${
								loop.recovered ? "before it passed" : "and did not pass"
							}.`}
						</>
					) : (
						"."
					)}
				</>
			)}
		</>
	);
}

const TABLE_HEADER = {
	padding: "0 var(--space-3) var(--space-2) 0",
	textAlign: "left",
	fontFamily: "var(--font-data)",
	fontSize: "var(--text-data-sm)",
	fontWeight: "normal",
	letterSpacing: "1px",
	textTransform: "uppercase",
	color: PALETTE.muted,
	borderBottom: `2px solid ${PALETTE.border}`,
	whiteSpace: "nowrap",
} as const;

const TABLE_CELL = {
	padding: "var(--space-3) var(--space-3) var(--space-3) 0",
	borderBottom: `2px solid ${PALETTE.border}`,
	verticalAlign: "baseline",
} as const;

const NUMERIC = {
	textAlign: "right",
	fontVariantNumeric: "tabular-nums",
} as const;

const TICK = {
	position: "absolute",
	fontFamily: "var(--font-data)",
	fontSize: "var(--text-data-sm)",
	letterSpacing: "1px",
	color: PALETTE.muted,
	whiteSpace: "nowrap",
} as const;

/** A small square in a legend, saying which color is which. */
function Swatch({ color }: { color: string }) {
	return (
		<span
			aria-hidden="true"
			style={{
				display: "inline-block",
				width: "10px",
				height: "10px",
				marginRight: "var(--space-1)",
				background: color,
			}}
		/>
	);
}

/** A plate for recovered or not; a neutral outline when it isn't known. */
const BADGE_TONE = {
	ok: {
		background: PALETTE.plateTeal,
		color: PALETTE.plateInk,
		border: PALETTE.plateInk,
	},
	danger: {
		background: PALETTE.plateRed,
		color: PALETTE.plateInk,
		border: PALETTE.plateInk,
	},
	neutral: {
		background: PALETTE.track,
		color: "var(--ink-hi)",
		border: PALETTE.border,
	},
} as const;

function RepeatBadge({ repeat }: { repeat: ToolRepeat }) {
	const { text, tone } = repeatBadge(repeat);
	const look = BADGE_TONE[tone];
	return (
		<span
			style={{
				padding: "2px var(--space-2)",
				border: `2px solid ${look.border}`,
				background: look.background,
				color: look.color,
				fontFamily: "var(--font-data)",
				fontSize: "var(--text-data-sm)",
				letterSpacing: "1px",
				textTransform: "uppercase",
				whiteSpace: "nowrap",
			}}
		>
			{text}
		</span>
	);
}

/**
 * Failures over time, Repeated failures and Tools used (ONL-355). Only tool
 * names, Bash's program and counts reach here; never what a tool was given.
 */
function ToolSections({
	session,
	view,
	tz,
}: {
	session: SessionSummary;
	view: SessionToolsView;
	tz: string;
}) {
	const placed = timelinePlacement(view, session.started_at, session.ended_at);
	const ticks = timelineTicks(view, session.started_at, session.ended_at, tz);
	const capped = cappedNote(view);
	const rows = shareRows(view);
	return (
		<>
			{view.marks.length > 0 ? (
				<div
					data-testid="session-tool-failures"
					style={{ marginBottom: "var(--space-7)" }}
				>
					<Panel title="Failures over time" open>
						<Caption>Each mark is one failed tool call.</Caption>
						<div
							role="img"
							aria-label={timelineLabel(view, tz)}
							style={{ margin: "var(--space-5) 0 var(--space-2)" }}
						>
							<div
								style={{
									position: "relative",
									height: "28px",
									background: PALETTE.track,
								}}
							>
								{placed.map(({ pct, mark }, index) => (
									<span
										// Marks can share a time and a tool; their order is theirs.
										key={index}
										style={{
											position: "absolute",
											left: `${pct}%`,
											top: 0,
											width: "10px",
											height: "28px",
											marginLeft: "-5px",
											background: mark.failed ? PALETTE.danger : PALETTE.accent,
										}}
									/>
								))}
							</div>
							<div
								style={{
									position: "relative",
									height: "20px",
									marginTop: "var(--space-2)",
								}}
							>
								{ticks.map((tick) => (
									<span
										key={tick.pct}
										data-tick
										// session-detail.css hides these below 30rem (480px).
										className={tick.narrow ? undefined : "session-tick-minor"}
										style={{
											...TICK,
											// The ends sit inside the strip; the rest center on their time.
											...(tick.align === "start"
												? { left: 0 }
												: tick.align === "end"
													? { right: 0 }
													: {
															left: `${tick.pct}%`,
															transform: "translateX(-50%)",
														}),
										}}
									>
										{tick.label}
									</span>
								))}
							</div>
						</div>
						<p
							style={{
								margin: "0 0 var(--space-4)",
								fontSize: "var(--text-body-sm)",
								color: PALETTE.muted,
							}}
						>
							<Swatch color={PALETTE.danger} />
							{"A failed call"}
							<span style={{ marginLeft: "var(--space-4)" }}>
								<Swatch color={PALETTE.accent} />
								{"The same call passing after failing"}
							</span>
						</p>
						{capped ? <Caption>{capped}</Caption> : null}
						<ul
							data-testid="session-tool-marks"
							style={{ listStyle: "none", margin: 0, padding: 0 }}
						>
							{view.marks.map((mark, index) => (
								<li key={index} style={ROW}>
									<span
										style={{
											minWidth: "5rem",
											color: PALETTE.muted,
											fontVariantNumeric: "tabular-nums",
										}}
									>
										{clockTime(mark.at, tz)}
									</span>
									<span style={{ fontWeight: 700, color: "var(--ink-hi)" }}>
										{toolLabel(mark.tool, mark.program)}
									</span>
									<span
										style={{
											marginLeft: "auto",
											color: mark.failed ? PALETTE.danger : PALETTE.accent,
										}}
									>
										{/* The words carry it for a screen reader. */}
										<span aria-hidden="true">{mark.failed ? "✕ " : "✓ "}</span>
										{markStatus(mark)}
									</span>
								</li>
							))}
						</ul>
					</Panel>
				</div>
			) : null}

			{view.repeats.length > 0 ? (
				<div
					data-testid="session-tool-repeats"
					style={{ marginBottom: "var(--space-7)" }}
				>
					<Panel title="Repeated failures" open>
						<Caption>
							The same call, failing again and again. Only the tool and the
							program name are shown, never what was passed to it.
						</Caption>
						{view.repeats.map((r, index) => (
							<div
								// Two runs can share a tool, a program and a start; the
								// list is fixed, so its position keeps each key unique.
								key={`${index}:${r.tool}:${r.first_at}`}
								style={{ ...ROW, alignItems: "flex-start" }}
							>
								<div style={{ flex: "1 1 16rem" }}>
									<span style={{ fontWeight: 700, color: "var(--ink-hi)" }}>
										{toolLabel(r.tool, r.program)}
									</span>
									<p
										style={{
											margin: "var(--space-1) 0 0",
											fontSize: "var(--text-body-md)",
											color: PALETTE.muted,
										}}
									>
										{repeatSentence(r, tz)}
									</p>
								</div>
								<RepeatBadge repeat={r} />
							</div>
						))}
					</Panel>
				</div>
			) : null}

			<div
				data-testid="session-tools"
				style={{ marginBottom: "var(--space-7)" }}
			>
				<Panel title="Tools used" open>
					<Caption>{`${plural(view.calls, "call")}, most used first.`}</Caption>
					{/* A named section is a region. Focusable so a keyboard can
					    scroll a table wider than the screen. */}
					<section
						aria-label="Tools used, scrollable"
						// biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll container must take focus to be scrolled by keyboard.
						tabIndex={0}
						style={{ overflowX: "auto" }}
					>
						<table
							aria-label="Tool calls in this session"
							style={{ width: "100%", borderCollapse: "collapse" }}
						>
							<thead>
								<tr>
									<th scope="col" style={TABLE_HEADER}>
										Tool
									</th>
									<th scope="col" style={{ ...TABLE_HEADER, ...NUMERIC }}>
										Calls
									</th>
									<th scope="col" style={TABLE_HEADER}>
										Failed
									</th>
									<th scope="col" style={TABLE_HEADER}>
										Share of calls
									</th>
								</tr>
							</thead>
							<tbody>
								{rows.map((row) => (
									<tr key={row.tool}>
										<td
											style={{
												...TABLE_CELL,
												fontWeight: 700,
												color: "var(--ink-hi)",
												overflowWrap: "anywhere",
											}}
										>
											{row.label}
										</td>
										<td style={{ ...TABLE_CELL, ...NUMERIC }}>
											{row.calls.toLocaleString()}
										</td>
										<td
											style={{
												...TABLE_CELL,
												whiteSpace: "nowrap",
												color: row.failed > 0 ? PALETTE.danger : PALETTE.muted,
											}}
										>
											{row.failed > 0
												? `${row.failed.toLocaleString()} failed`
												: "—"}
										</td>
										<td
											style={{ ...TABLE_CELL, minWidth: "8rem", width: "40%" }}
										>
											{/* The Calls cell says the same in numbers. */}
											<div
												aria-hidden="true"
												style={{ height: "12px", background: PALETTE.track }}
											>
												<div
													data-share
													style={{
														width: `${row.sharePct}%`,
														height: "12px",
														background: PALETTE.accent,
													}}
												/>
											</div>
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</section>
				</Panel>
			</div>
		</>
	);
}

/**
 * " It ended on feat/x after 3 new commits." (ONL-360). The commits clause
 * only when this session's own commits could be counted; nothing at all
 * without a branch on record.
 */
function GitLeadClause({ git }: { git: SessionGitView | null }) {
	if (!git?.branch) return null;
	return (
		<span data-testid="session-git-lead">
			{" It ended on "}
			<LeadValue>{git.branch}</LeadValue>
			{git.commits_during === null ? null : (
				<>
					{" after "}
					<LeadValue>{plural(git.commits_during, "new commit")}</LeadValue>
				</>
			)}
			.
		</span>
	);
}

/** One label and value in the Git section. */
function GitRow({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div style={ROW}>
			<dt style={{ color: PALETTE.muted }}>{label}</dt>
			<dd style={{ margin: "0 0 0 auto", fontVariantNumeric: "tabular-nums" }}>
				{children}
			</dd>
		</div>
	);
}

/**
 * The branch this session ended on, what it counted, whether the branch
 * reached main since, and every session on it (ONL-360). A row whose value
 * is null is left out, never shown as 0, and the head is never shown.
 */
const COMPACTION_CELL = {
	padding: "var(--space-2) var(--space-3)",
	borderTop: `1px solid ${PALETTE.border}`,
	textAlign: "right",
	fontVariantNumeric: "tabular-nums",
	whiteSpace: "nowrap",
} as const;

const TRIGGER_WORDS = { auto: "Automatic", manual: "By hand", other: "Other" };

/**
 * How full the context got and each compaction (ONL-380), from the numbers
 * `onlooker context on` sends. A note naming the switch when none is on
 * record, as for tools.
 */
function ContextSection({ context }: { context: SessionContext | null }) {
	if (!context) {
		return (
			<div
				data-testid="session-context-off"
				style={{ marginBottom: "var(--space-7)" }}
			>
				<Caption>
					No context sizes are on record for this session. They're sent only by
					syncs run with <code>onlooker context on</code>.
				</Caption>
			</div>
		);
	}
	const header = {
		...COMPACTION_CELL,
		borderTop: "none",
		color: PALETTE.muted,
		fontWeight: "normal",
	} as const;
	return (
		<div
			data-testid="session-context"
			style={{ marginBottom: "var(--space-7)" }}
		>
			<Panel title="Context" icon="Monitor" open>
				<Caption>{sessionContextLine(context)}</Caption>
				<BucketBars
					testId="session-context-requests"
					labels={contextBucketLabels()}
					counts={context.buckets}
					unit="Requests"
				/>
				{context.compactions.length === 0 ? null : (
					<div style={{ overflowX: "auto", marginTop: "var(--space-5)" }}>
						<table
							data-testid="session-compactions"
							style={{ width: "100%", borderCollapse: "collapse" }}
						>
							<caption
								style={{
									textAlign: "left",
									paddingBottom: "var(--space-2)",
									color: PALETTE.muted,
								}}
							>
								Compactions, in order
							</caption>
							<thead>
								<tr>
									<th scope="col" style={{ ...header, textAlign: "left" }}>
										Started
									</th>
									<th scope="col" style={header}>
										Before
									</th>
									<th scope="col" style={header}>
										After
									</th>
									<th scope="col" style={header}>
										Kept
									</th>
									<th scope="col" style={header}>
										Took
									</th>
								</tr>
							</thead>
							<tbody>
								{context.compactions.map((c, i) => (
									// The list is fixed and ordered, so position is the key.
									<tr key={i}>
										<th
											scope="row"
											style={{
												...COMPACTION_CELL,
												textAlign: "left",
												fontWeight: "normal",
											}}
										>
											{TRIGGER_WORDS[c.trigger]}
										</th>
										<td style={COMPACTION_CELL}>
											{c.pre_tokens === null ? "–" : formatTokens(c.pre_tokens)}
										</td>
										<td style={COMPACTION_CELL}>
											{c.post_tokens === null
												? "–"
												: formatTokens(c.post_tokens)}
										</td>
										<td style={COMPACTION_CELL}>
											{keptLabel(c.pre_tokens, c.post_tokens)}
										</td>
										<td style={COMPACTION_CELL}>
											{c.duration_ms === null
												? "–"
												: formatDuration(c.duration_ms)}
										</td>
									</tr>
								))}
							</tbody>
						</table>
						{context.compactions_total > context.compactions.length ? (
							<p style={{ margin: "var(--space-2) 0 0", color: PALETTE.muted }}>
								The first {context.compactions.length} of{" "}
								{context.compactions_total} are listed.
							</p>
						) : null}
					</div>
				)}
			</Panel>
		</div>
	);
}

function GitSection({
	session,
	labels,
	tz,
}: {
	session: SessionSummary;
	labels: LabelMap;
	tz: string;
}) {
	const git = session.git ?? null;
	if (!git) {
		return (
			<div
				data-testid="session-git-off"
				style={{ marginBottom: "var(--space-7)" }}
			>
				<Caption>
					Branches need git context. Turn it on with{" "}
					<code>onlooker git-context on</code>.
				</Caption>
			</div>
		);
	}
	const href = projectPath(git.project_key, git.project_machine_id);
	const projectName =
		labels.get(labelIdentity(git.project_key, git.project_machine_id)) ??
		git.project_key;
	const status = session.branch_status ?? null;
	const branch = session.branch_sessions ?? null;

	return (
		<div data-testid="session-git" style={{ marginBottom: "var(--space-7)" }}>
			<Panel title="Git" icon="Document" open>
				<Caption>
					Worked out from the repository’s history when the session was synced.
					Only a branch name and counts are kept, never the changes themselves.
				</Caption>
				<div
					style={{
						display: "grid",
						gridTemplateColumns:
							"repeat(auto-fit, minmax(min(420px, 100%), 1fr))",
						gap: "var(--space-7)",
					}}
				>
					<dl style={{ margin: 0 }}>
						{git.branch === null ? null : (
							<GitRow label="Branch">
								<Link
									to={href}
									style={{
										display: "inline-flex",
										alignItems: "center",
										minHeight: "44px",
										fontFamily: "var(--font-data)",
										color: PALETTE.accent,
										wordBreak: "break-all",
									}}
								>
									{git.branch}
								</Link>
							</GitRow>
						)}
						{git.commits_during === null ? null : (
							<GitRow label="Commits made in this session">
								<strong style={{ color: "var(--ink-hi)" }}>
									{git.commits_during.toLocaleString()}
								</strong>
							</GitRow>
						)}
						{git.ahead_of_default === null ? null : (
							<GitRow label="Commits ahead of main">
								{git.ahead_of_default.toLocaleString()}
							</GitRow>
						)}
						{status && git.branch !== null && status.state !== "default" ? (
							<GitRow label="Since then">
								<BranchBadge
									state={status.state}
									text={badgeText(status, tz)}
								/>
							</GitRow>
						) : null}
					</dl>
					{branch && branch.sessions.length > 0 ? (
						<div data-testid="session-git-branch">
							<p style={{ margin: "0 0 var(--space-2)", color: PALETTE.muted }}>
								{`All ${plural(branch.total, "session")} on this branch`}
								{branch.commits === null
									? ""
									: `, ${plural(branch.commits, "commit")}`}
								{`, ${minutesText(branch.minutes)}.`}
							</p>
							<ul style={{ margin: 0, padding: 0, listStyle: "none" }}>
								{branch.sessions.map((other) => {
									const current =
										other.machine_id === session.machine_id &&
										other.session_id === session.session_id;
									const ms = durationMsOf(other);
									const tail = [
										ms === null ? "" : formatDurationMs(ms),
										other.commits_during === null
											? ""
											: plural(other.commits_during, "commit"),
									]
										.filter(Boolean)
										.join(" · ");
									const label = other.title ?? "Untitled session";
									return (
										<li
											key={`${other.machine_id}:${other.session_id}`}
											aria-current={current ? "page" : undefined}
											style={{
												...ROW,
												...(current
													? {
															borderLeft: `4px solid ${PALETTE.accent}`,
															paddingLeft: "var(--space-3)",
															background: "var(--panel)",
														}
													: {}),
											}}
										>
											<span style={{ minWidth: "6rem", color: PALETTE.muted }}>
												{dayLabel(other.started_at, tz)}
											</span>
											{current ? (
												<span
													style={{ fontWeight: 700, color: "var(--ink-hi)" }}
												>
													{label}{" "}
													<span
														style={{
															marginLeft: "var(--space-1)",
															padding: "0 var(--space-1)",
															border: `2px solid ${PALETTE.border}`,
															fontWeight: 400,
															color: PALETTE.muted,
														}}
													>
														This session
													</span>
												</span>
											) : (
												<Link
													to={sessionPath(other.machine_id, other.session_id)}
													style={{
														display: "inline-flex",
														alignItems: "center",
														minHeight: "44px",
														fontWeight: 700,
														color: PALETTE.accent,
													}}
												>
													{label}
												</Link>
											)}
											<span
												style={{ marginLeft: "auto", color: PALETTE.muted }}
											>
												{tail}
											</span>
										</li>
									);
								})}
							</ul>
							{branch.total > branch.sessions.length ? (
								<p
									style={{ margin: "var(--space-2) 0 0", color: PALETTE.muted }}
								>
									{`The first ${branch.sessions.length} are listed.`}
								</p>
							) : null}
							<p style={{ margin: "var(--space-3) 0 0" }}>
								<Link
									to={href}
									style={{
										display: "inline-flex",
										alignItems: "center",
										minHeight: "44px",
										color: PALETTE.accent,
									}}
								>
									{`See the branch in ${projectName}`}
								</Link>
							</p>
						</div>
					) : null}
				</div>
			</Panel>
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
	// Undefined and null alike: no tool data, so no tool numbers at all.
	const toolView = session.tools ?? null;
	const tz = readerTimeZone();
	const findings = toolView ? toolFindings(toolView, tz) : [];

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
				{toolView ? (
					// With tool names on (ONL-355), the tools are the story; the
					// plugins keep their own panel and Worth a look rows below.
					<ToolLeadTail view={toolView} />
				) : (
					<>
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
					</>
				)}
				<GitLeadClause git={session.git ?? null} />
			</Lead>

			<div style={{ marginBottom: "var(--space-7)" }}>
				<StatBand
					label="This session in numbers"
					stats={[
						{ value: length || "–", label: running ? "so far" : "long" },
						{ value: session.prompts.toLocaleString(), label: "prompts" },
						...(toolView
							? [
									{
										value: toolView.calls.toLocaleString(),
										label: toolView.calls === 1 ? "tool call" : "tool calls",
									},
									{
										value: toolView.failed.toLocaleString(),
										label: "failed",
										danger: toolView.failed > 0,
									},
								]
							: [
									{
										value: session.compactions.toLocaleString(),
										label:
											session.compactions === 1 ? "compaction" : "compactions",
									},
								]),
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

			<GitSection session={session} labels={labels} tz={tz} />

			{failures.length > 0 || findings.length > 0 ? (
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
						{findings.map((finding, index) => (
							// Two findings can read alike; the list is fixed, so the
							// position keeps each key unique.
							<p key={`${index}:${finding}`} style={{ ...ROW, margin: 0 }}>
								<span>{finding}</span>
							</p>
						))}
					</Panel>
				</div>
			) : null}

			{toolView ? (
				<ToolSections session={session} view={toolView} tz={tz} />
			) : (
				<div
					data-testid="session-tools-off"
					style={{ marginBottom: "var(--space-7)" }}
				>
					<Caption>
						No tool calls are on record for this session. They're sent only by
						syncs run with <code>onlooker tool-usage on</code>.
					</Caption>
				</div>
			)}

			<ContextSection context={session.context ?? null} />

			{session.subagents ? (
				<div
					data-testid="session-subagents"
					style={{ marginBottom: "var(--space-7)" }}
				>
					<Panel title="Subagents" icon="Monitor" open>
						<Caption>{sessionSubagentsLine(session.subagents)}</Caption>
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
