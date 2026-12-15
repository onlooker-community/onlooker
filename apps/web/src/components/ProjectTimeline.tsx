import { Link } from "react-router-dom";
import type { Machine } from "../api/machinesApi";
import {
	TIMELINE_PERIODS,
	type Timeline,
	type TimelineBranch,
	type TimelinePeriod,
	type TimelineSession,
} from "../api/projectsApi";
import {
	badgeText,
	branchDate,
	countsSentence,
	dayLabel,
	isStale,
	minutesText,
	periodLabel,
	STALE_DAYS,
	weekHeading,
} from "../lib/gitContext";
import { sessionPath } from "../lib/sessionPath";
import { plural } from "../lib/sessionRollup";
import { BranchBadge, BranchPlate } from "./BranchStatus";
import { PALETTE } from "./palette";
import StatBand from "./StatBand";
import { Caption, Lead, LeadValue, Panel } from "./ui";

// A project's branches over a period and whether each reached main (ONL-360).
// Every count is the API's; a null stays out of the page rather than reading
// as 0.

const MONO = {
	fontFamily: "var(--font-data)",
	fontSize: "var(--text-data-md)",
	letterSpacing: "1px",
	textTransform: "uppercase",
	color: PALETTE.muted,
} as const;

/** The sentence the page opens with once a project has branches. */
export function TimelineLead({
	name,
	timeline,
}: {
	name: string;
	timeline: Timeline;
}) {
	const t = timeline.totals;
	const period = `in the last ${timeline.days} days`;
	const open =
		t.branches_open === 0 ? null : (
			<>
				<LeadValue>{t.branches_open.toLocaleString()}</LeadValue>
				{t.branches_open === 1
					? " more branch is still open"
					: " more branches are still open"}
			</>
		);
	if (t.branches_merged === 0) {
		return (
			<Lead testId="project-headline">
				No branch of {name} reached main {period}
				{open ? (
					<>
						, and <LeadValue>{t.branches_open.toLocaleString()}</LeadValue>
						{t.branches_open === 1 ? " is still open" : " are still open"}
					</>
				) : null}
				.
			</Lead>
		);
	}
	return (
		<Lead testId="project-headline">
			{name} shipped{" "}
			<LeadValue>
				{`${t.branches_merged.toLocaleString()} ${t.branches_merged === 1 ? "branch" : "branches"}`}
			</LeadValue>{" "}
			{period}. {t.branches_merged === 1 ? "It" : "They"} took{" "}
			<LeadValue>{plural(t.merged_sessions, "session")}</LeadValue>
			{t.merged_commits === null ? null : (
				<>
					{" and "}
					<LeadValue>{plural(t.merged_commits, "commit")}</LeadValue>
				</>
			)}
			{open ? <>, and {open}</> : null}.
		</Lead>
	);
}

/** What "merged" means, and what it can't tell apart. */
export function MergedCaveat() {
	return (
		<p
			data-testid="merged-caveat"
			style={{
				margin: "0 0 var(--space-6)",
				maxWidth: "44rem",
				fontSize: "var(--text-body-md)",
				lineHeight: 1.5,
				color: PALETTE.muted,
			}}
		>
			Merged means the branch’s last commit is now on main. It is checked each
			time a machine reports in, so a recent merge can show as open for a while.
			Deleted, not found on main means the branch is gone and its changes
			weren’t found on main, which can’t be told apart from work that shipped
			some other way.
		</p>
	);
}

const SELECT = {
	minHeight: "44px",
	padding: "0 var(--space-3)",
	background: "var(--ground)",
	color: "var(--ink)",
	border: `2px solid ${PALETTE.border}`,
	borderRadius: 0,
	font: "inherit",
	fontSize: "var(--text-body-md)",
} as const;

/** Period and, for a key every machine shares, machine. */
export function TimelineFilters({
	days,
	onDays,
	machine,
	onMachine,
	machines,
}: {
	days: TimelinePeriod;
	onDays: (days: TimelinePeriod) => void;
	machine: string | null;
	/** Absent for a root key, which belongs to one machine already. */
	onMachine?: (machine: string | null) => void;
	machines: Machine[] | null;
}) {
	return (
		<div
			style={{
				display: "flex",
				flexWrap: "wrap",
				gap: "var(--space-4)",
				alignItems: "flex-end",
				marginBottom: "var(--space-6)",
			}}
		>
			<div>
				<label
					htmlFor="timeline-period"
					style={{ ...MONO, display: "block", marginBottom: "var(--space-1)" }}
				>
					Period
				</label>
				<select
					id="timeline-period"
					value={days}
					onChange={(event) =>
						onDays(Number(event.target.value) as TimelinePeriod)
					}
					style={SELECT}
				>
					{/* Thirty first: the default, as in the mockup. */}
					{[30, ...TIMELINE_PERIODS.filter((d) => d !== 30)].map((d) => (
						<option key={d} value={d}>
							{periodLabel(d)}
						</option>
					))}
				</select>
			</div>
			{onMachine ? (
				<div>
					<label
						htmlFor="timeline-machine"
						style={{
							...MONO,
							display: "block",
							marginBottom: "var(--space-1)",
						}}
					>
						Machine
					</label>
					<select
						id="timeline-machine"
						value={machine ?? ""}
						onChange={(event) => onMachine(event.target.value || null)}
						style={SELECT}
					>
						<option value="">All machines</option>
						{(machines ?? []).map((m) => (
							<option key={m.id} value={m.id}>
								{m.name}
							</option>
						))}
					</select>
				</div>
			) : null}
		</div>
	);
}

/** Sessions, time, commits and merged branches for the period. */
export function TimelineStats({ timeline }: { timeline: Timeline }) {
	const t = timeline.totals;
	return (
		<StatBand
			label="This period in numbers"
			stats={[
				{ value: t.sessions.toLocaleString(), label: "sessions" },
				{ value: minutesText(t.minutes) || "–", label: "with an agent" },
				// Only when something could be counted: none is not 0.
				...(t.commits === null
					? []
					: [
							{
								value: t.commits.toLocaleString(),
								label: t.commits_complete
									? "commits"
									: "commits we could count",
							},
						]),
				{ value: t.branches_merged.toLocaleString(), label: "branches merged" },
			]}
		/>
	);
}

function SessionChips({
	sessions,
	tz,
}: {
	sessions: TimelineSession[];
	tz: string;
}) {
	return (
		<ul
			style={{
				display: "flex",
				flexWrap: "wrap",
				gap: "0 var(--space-2)",
				margin: 0,
				padding: 0,
				listStyle: "none",
			}}
		>
			{/* Oldest first reads as the work went. */}
			{[...sessions].reverse().map((session) => (
				<li key={`${session.machine_id}:${session.session_id}`}>
					<Link
						to={sessionPath(session.machine_id, session.session_id)}
						aria-label={`Session on ${new Date(
							session.started_at,
						).toLocaleString("en-GB", {
							dateStyle: "full",
							timeStyle: "short",
							timeZone: tz,
						})}`}
						style={{
							display: "inline-flex",
							alignItems: "center",
							minHeight: "44px",
							padding: "0 var(--space-2)",
							border: `2px solid ${PALETTE.accent}`,
							color: PALETTE.accent,
							textDecoration: "none",
							whiteSpace: "nowrap",
							fontSize: "var(--text-body-md)",
						}}
					>
						{dayLabel(session.started_at, tz)}
					</Link>
				</li>
			))}
		</ul>
	);
}

function BranchArticle({
	branch,
	tz,
	now,
}: {
	branch: TimelineBranch;
	tz: string;
	now: Date;
}) {
	const more = branch.session_count - branch.sessions.length;
	return (
		<article
			data-testid="timeline-branch"
			style={{
				display: "flex",
				gap: "var(--space-4)",
				alignItems: "flex-start",
				padding: "var(--space-5) 0",
				borderBottom: `2px solid ${PALETTE.border}`,
			}}
		>
			<BranchPlate state={branch.state} />
			<div style={{ minWidth: 0, flex: 1 }}>
				<div
					style={{
						display: "flex",
						flexWrap: "wrap",
						gap: "var(--space-2) var(--space-3)",
						alignItems: "center",
						marginBottom: "var(--space-1)",
					}}
				>
					<h4
						style={{
							margin: 0,
							fontFamily: "var(--font-data)",
							fontSize: "var(--text-body-md)",
							fontWeight: 400,
							color: "var(--ink-hi)",
							wordBreak: "break-all",
						}}
					>
						{branch.branch}
					</h4>
					<BranchBadge state={branch.state} text={badgeText(branch, tz)} />
					<span
						style={{ color: PALETTE.muted, fontSize: "var(--text-body-md)" }}
					>
						{branchDate(branch, tz)}
					</span>
				</div>
				<p style={{ margin: "0 0 var(--space-2)", color: "var(--ink-hi)" }}>
					{countsSentence(branch.session_count, branch.commits, branch.minutes)}
				</p>
				<SessionChips sessions={branch.sessions} tz={tz} />
				{more > 0 ? (
					<p style={{ margin: "var(--space-1) 0 0", color: PALETTE.muted }}>
						{`And ${plural(more, "earlier session")}.`}
					</p>
				) : null}
				{isStale(branch, now) ? (
					<p
						data-testid="branch-stale"
						style={{ margin: "var(--space-1) 0 0", color: PALETTE.muted }}
					>
						{`Not merged, and no session on it for ${STALE_DAYS} days.`}
					</p>
				) : null}
			</div>
		</article>
	);
}

const WEEK_HEADING = {
	...MONO,
	margin: "var(--space-6) 0 0",
} as const;

/** The Timeline section: branches by week, then the default branch. */
export function TimelineSection({
	timeline,
	tz,
	now,
}: {
	timeline: Timeline;
	tz: string;
	now: Date;
}) {
	const without = timeline.totals.sessions - timeline.totals.sessions_with_git;
	return (
		<div data-testid="project-timeline" style={{ marginTop: "var(--space-7)" }}>
			<Panel title="Timeline" open>
				<Caption>
					Branches, newest first. Each one lists the sessions that worked on it.
				</Caption>
				{timeline.weeks.length === 0 && !timeline.main ? (
					<p style={{ margin: 0, color: PALETTE.muted }}>
						No session in this period carries git context.
					</p>
				) : null}
				{timeline.weeks.map((week) => (
					<section key={week.week} aria-label={weekHeading(week.week)}>
						<h3 style={WEEK_HEADING}>{weekHeading(week.week)}</h3>
						{week.branches.map((branch) => (
							<BranchArticle
								key={branch.branch}
								branch={branch}
								tz={tz}
								now={now}
							/>
						))}
					</section>
				))}
				{timeline.main ? (
					<section aria-label="Straight on main" data-testid="timeline-main">
						<h3 style={WEEK_HEADING}>Straight on main</h3>
						<article
							style={{
								padding: "var(--space-5) 0",
								borderBottom: `2px solid ${PALETTE.border}`,
							}}
						>
							<p
								style={{ margin: "0 0 var(--space-2)", color: "var(--ink-hi)" }}
							>
								{countsSentence(
									timeline.main.session_count,
									timeline.main.commits,
									timeline.main.minutes,
								)}{" "}
								{`On ${timeline.main.branch}, with no branch of their own.`}
							</p>
							<SessionChips sessions={timeline.main.sessions} tz={tz} />
						</article>
					</section>
				) : null}
				{without > 0 ? (
					<p style={{ margin: "var(--space-4) 0 0", color: PALETTE.muted }}>
						{`No git data: ${plural(without, "session")} in this period.`}
					</p>
				) : null}
			</Panel>
		</div>
	);
}
