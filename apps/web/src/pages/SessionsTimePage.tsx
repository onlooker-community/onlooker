import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { listMachines, type Machine } from "../api/machinesApi";
import { listSessions, type SessionSummary } from "../api/sessionsApi";
import { PALETTE } from "../components/palette";
import { AllSpawned, SpawnedTail } from "../components/SpawnedSessions";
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
import { formatDurationMs, plural } from "../lib/sessionRollup";
import {
	type Bucket,
	HEAT_HOURS,
	type HeatLevel,
	heatLevel,
	heatRows,
	hourLabel,
	hourShort,
	PERIODS,
	type Period,
	periodStart,
	rollupTime,
	type TimeRollup,
	timeRows,
} from "../lib/timeRollup";

// The Sessions section's "By time" view (ONL-332): when the time went, rather
// than one session per row. Reads the same session summaries the List tab
// does, paged back to the start of the period. lib/timeRollup.ts does the
// arithmetic; this page loads, filters and says what it found.

/** As many as the API returns in one page. */
const PAGE_SIZE = 200;

/**
 * Where the walk back stops, finished or not: 2,000 sessions. Past it the
 * page says "the most recent N" instead of claiming the whole period.
 */
const MAX_PAGES = 10;

type Load =
	| { kind: "pending" }
	| {
			kind: "ready";
			sessions: SessionSummary[];
			/** False when the walk stopped before the period's start. */
			complete: boolean;
			/** Why it stopped early, when a later page failed. */
			olderError: string | null;
			now: Date;
	  }
	| { kind: "failed"; message: string };

const HEAT: Record<HeatLevel, { fill: string; ink: string }> = {
	0: { fill: "var(--heat-none)", ink: PALETTE.muted },
	1: { fill: "var(--heat-low)", ink: "var(--heat-ink-low)" },
	2: { fill: "var(--heat-mid)", ink: "var(--heat-ink-low)" },
	3: { fill: "var(--heat-high)", ink: "var(--heat-ink-high)" },
	4: { fill: "var(--heat-peak)", ink: "var(--heat-ink-high)" },
};

const SR_ONLY: CSSProperties = {
	position: "absolute",
	width: "1px",
	height: "1px",
	margin: "-1px",
	padding: 0,
	overflow: "hidden",
	clip: "rect(0, 0, 0, 0)",
	whiteSpace: "nowrap",
	border: 0,
};

const ROW = {
	display: "flex",
	flexWrap: "wrap",
	alignItems: "baseline",
	gap: "var(--space-1) var(--space-4)",
	padding: "var(--space-3) 0",
	borderBottom: `2px solid ${PALETTE.border}`,
} as const;

const NAME = { fontWeight: 700, color: "var(--ink-hi)" } as const;

const NUMBER = {
	marginLeft: "auto",
	fontVariantNumeric: "tabular-nums",
} as const;

/**
 * Pages back through the reader's sessions, newest first, until one started
 * before the period did. That session and the rest of its page are kept: one
 * that began yesterday at 11 pm still ran into today.
 */
async function loadPeriod(cutoff: number): Promise<{
	sessions: SessionSummary[];
	complete: boolean;
	olderError: string | null;
}> {
	const sessions: SessionSummary[] = [];
	let cursor: string | null = null;
	for (let page = 0; page < MAX_PAGES; page++) {
		let result: Awaited<ReturnType<typeof listSessions>>;
		try {
			result = await listSessions({
				limit: PAGE_SIZE,
				...(cursor ? { cursor } : {}),
			});
		} catch (error) {
			// The first page failing is the page failing. A later one costs only
			// the older sessions, and the wording says so.
			if (page === 0) throw error;
			return {
				sessions,
				complete: false,
				olderError: describeError(error, "Could not load older sessions."),
			};
		}
		sessions.push(...result.sessions);
		const oldest = result.sessions[result.sessions.length - 1];
		if (
			!result.has_more ||
			!oldest ||
			new Date(oldest.started_at).getTime() < cutoff
		) {
			return { sessions, complete: true, olderError: null };
		}
		cursor = result.cursor;
	}
	return { sessions, complete: false, olderError: null };
}

function Field({
	id,
	label,
	children,
}: {
	id: string;
	label: string;
	children: ReactNode;
}) {
	return (
		<div>
			<label
				htmlFor={id}
				style={{
					display: "block",
					marginBottom: "0.35rem",
					fontFamily: "var(--font-data)",
					fontSize: "var(--text-data-sm)",
					letterSpacing: "1px",
					textTransform: "uppercase",
					color: PALETTE.muted,
				}}
			>
				{label}
			</label>
			{children}
		</div>
	);
}

const SELECT: CSSProperties = {
	// A touch target, as ProjectFilter's is.
	minHeight: "44px",
	padding: "0 var(--space-3)",
	background: "var(--ground)",
	color: "var(--ink)",
	border: `2px solid ${PALETTE.border}`,
	borderRadius: 0,
	fontFamily: "var(--font-body)",
	fontSize: "var(--text-body-md)",
};

/** "Thursday", or "Thursday, November 19" past a week, where days repeat. */
function dayName(day: Date, period: Period): string {
	return day.toLocaleDateString(
		undefined,
		period === 7
			? { weekday: "long" }
			: { weekday: "long", month: "long", day: "numeric" },
	);
}

function Headline({
	rollup,
	period,
	complete,
}: {
	rollup: TimeRollup;
	period: Period;
	complete: boolean;
}) {
	if (rollup.sessions === 0) {
		return (
			<Lead testId="time-headline">
				<AllSpawned
					n={rollup.subordinate}
					complete={complete}
					intro={`In the last ${period} days your machines reported`}
				/>
			</Lead>
		);
	}

	const count = <LeadValue>{plural(rollup.sessions, "session")}</LeadValue>;
	const total = <LeadValue>{formatDurationMs(rollup.totalMs)}</LeadValue>;
	return (
		<Lead testId="time-headline">
			{complete ? (
				<>
					In the last {period} days you had {count}, {total} of session time.
				</>
			) : (
				<>
					Across the most recent {count} in the last {period} days, you had{" "}
					{total} of session time.
				</>
			)}
			{rollup.busiestDay && rollup.busiestHour !== null ? (
				<>
					{" "}
					<LeadValue>{dayName(rollup.busiestDay.start, period)}</LeadValue> was
					your longest day, and your busiest three hours were{" "}
					<LeadValue>
						between {hourLabel(rollup.busiestHour)} and{" "}
						{hourLabel(rollup.busiestHour + 3)}
					</LeadValue>
					.
				</>
			) : null}
			<SpawnedTail n={rollup.subordinate} />
		</Lead>
	);
}

function Heatmap({ rollup, period }: { rollup: TimeRollup; period: Period }) {
	const rows = heatRows(rollup);
	const outside = formatDurationMs(rollup.outsideMs);
	return (
		<Panel title="When you worked" open>
			<Caption>
				{period === 7
					? "Minutes of session time in each hour, by day."
					: `Average minutes of session time in each hour, by day of the week, over ${period} days.`}{" "}
				Empty squares mean no session was running. The stronger the teal, the
				more time, in steps of up to 15, 30 and 45 minutes, then more.
				Overlapping sessions add up, so an hour can show more than 60.
				{rollup.outsideMs > 0
					? ` ${outside} fell before 7 am or after 9 pm and isn't drawn, though it counts in the totals.`
					: ""}
			</Caption>
			{/* Scrolls rather than squeezes under 640px; focusable, so a keyboard
			    can scroll it too. */}
			<section
				aria-label="Session time by day and hour"
				// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region needs focus to scroll by keyboard
				tabIndex={0}
				style={{ overflowX: "auto" }}
			>
				<table
					data-testid="time-heatmap"
					style={{
						width: "100%",
						minWidth: "640px",
						borderCollapse: "separate",
						borderSpacing: "2px",
						tableLayout: "fixed",
					}}
				>
					<caption style={SR_ONLY}>
						Minutes of session time by day and hour
					</caption>
					<thead>
						<tr>
							<th scope="col" style={{ width: "72px" }}>
								<span style={SR_ONLY}>Day</span>
							</th>
							{HEAT_HOURS.map((hour) => (
								<th
									key={hour}
									scope="col"
									style={{
										fontFamily: "var(--font-data)",
										fontSize: "var(--text-data-sm)",
										fontWeight: 400,
										color: PALETTE.muted,
										textAlign: "center",
									}}
								>
									{hourShort(hour)}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{rows.map((row) => (
							<tr key={row.label}>
								<th
									scope="row"
									style={{
										textAlign: "left",
										fontFamily: "var(--font-data)",
										fontSize: "var(--text-data-md)",
										fontWeight: 400,
										color: PALETTE.muted,
										whiteSpace: "nowrap",
									}}
								>
									{row.label}
								</th>
								{row.minutes.map((minutes, i) => {
									const level = heatLevel(minutes);
									return (
										<td
											key={HEAT_HOURS[i]}
											data-level={level}
											style={{
												height: "32px",
												background: HEAT[level].fill,
												color: HEAT[level].ink,
												textAlign: "center",
												fontSize: "var(--text-data-md)",
												fontVariantNumeric: "tabular-nums",
											}}
										>
											{minutes > 0 ? minutes : ""}
										</td>
									);
								})}
							</tr>
						))}
					</tbody>
				</table>
			</section>
			{/* The caption says the steps in words; this is for the eye. */}
			<div
				aria-hidden="true"
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "flex-end",
					gap: "var(--space-1)",
					marginTop: "var(--space-3)",
					fontFamily: "var(--font-data)",
					fontSize: "var(--text-data-sm)",
					color: PALETTE.muted,
				}}
			>
				<span style={{ marginRight: "var(--space-1)" }}>Less</span>
				{([0, 1, 2, 3, 4] as const).map((level) => (
					<span
						key={level}
						style={{
							display: "inline-block",
							width: "16px",
							height: "16px",
							background: HEAT[level].fill,
							border: "1px solid var(--edge)",
						}}
					/>
				))}
				<span style={{ marginLeft: "var(--space-1)" }}>More</span>
			</div>
		</Panel>
	);
}

function TimeByDay({ rollup, period }: { rollup: TimeRollup; period: Period }) {
	const rows = timeRows(rollup);
	const max = Math.max(0, ...rows.map((row) => row.ms));
	const busiest = rollup.busiestDay
		? dayName(rollup.busiestDay.start, period)
		: null;
	return (
		<div data-testid="time-by-day">
			<Panel title={period === 7 ? "Time by day" : "Time by week"} open>
				<Caption>
					Oldest first.
					{busiest ? ` The busiest day was ${busiest}.` : ""}
				</Caption>
				{rows.map((row) => (
					<div key={row.label} style={{ ...ROW, display: "block" }}>
						<div style={{ ...ROW, padding: 0, borderBottom: "none" }}>
							<span style={NAME}>{row.label}</span>
							<span style={{ color: PALETTE.muted }}>
								{row.sessions === 0
									? "No sessions"
									: plural(row.sessions, "session")}
							</span>
							<span style={NUMBER}>
								{row.ms > 0 ? formatDurationMs(row.ms) : "—"}
							</span>
						</div>
						{row.ms > 0 && max > 0 ? (
							<div
								aria-hidden="true"
								style={{
									height: "12px",
									marginTop: "var(--space-2)",
									width: `${Math.max(1, Math.round((row.ms / max) * 100))}%`,
									background: PALETTE.accent,
								}}
							/>
						) : null}
					</div>
				))}
			</Panel>
		</div>
	);
}

const BUCKET_PHRASE: Record<string, string> = {
	"Under 30 minutes": "Sessions under 30 minutes",
	"30 to 60 minutes": "Sessions of 30 to 60 minutes",
	"Over an hour": "Sessions past an hour",
};

/** Which bucket held the most compactions, said as a sentence, or why none. */
function compactionFinding(buckets: Bucket[]): string {
	const top = buckets.reduce((a, b) => (b.compactions > a.compactions ? b : a));
	if (top.compactions === 0) return "None of these sessions compacted.";
	const tied =
		buckets.filter((b) => b.compactions === top.compactions).length > 1;
	return tied ? "" : `${BUCKET_PHRASE[top.label]} had the most.`;
}

function Compactions({ rollup }: { rollup: TimeRollup }) {
	const finding = compactionFinding(rollup.buckets);
	return (
		<div data-testid="time-compactions">
			<Panel title="Long sessions compact more" open>
				<Caption>
					A compaction is the agent summarizing its own context to keep going.
					{finding ? ` ${finding}` : ""}
					{rollup.stillRunning > 0
						? ` ${plural(rollup.stillRunning, "session")} still running ${
								rollup.stillRunning === 1 ? "isn't" : "aren't"
							} in these rows.`
						: ""}
				</Caption>
				{rollup.buckets.map((bucket) => (
					<div key={bucket.label} style={ROW}>
						<span style={NAME}>{bucket.label}</span>
						<span style={{ color: PALETTE.muted }}>
							{plural(bucket.sessions, "session")}
						</span>
						<span style={NUMBER}>
							{plural(bucket.compactions, "compaction")}
						</span>
					</div>
				))}
			</Panel>
		</div>
	);
}

function Starters({ rollup }: { rollup: TimeRollup }) {
	const { you, agent, unknown } = rollup.starters;
	const total = you.ms + agent.ms;
	// No duration beside zero sessions: formatDurationMs reads 0 as "<1m".
	const line = (s: { sessions: number; ms: number }) =>
		s.sessions === 0
			? plural(0, "session")
			: `${plural(s.sessions, "session")} · ${formatDurationMs(s.ms)}`;
	const youLine = line(you);
	const agentLine = line(agent);
	const swatch = (fill: string) => (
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
	return (
		<div data-testid="time-starters">
			<Panel title="Who started them" open>
				<Caption>
					Sessions begun by a person, and sessions begun by another session or a
					script.
					{unknown > 0
						? ` ${plural(unknown, "session")} synced by a CLI too old to say ${
								unknown === 1 ? "isn't" : "aren't"
							} in this bar.`
						: ""}
				</Caption>
				{total > 0 ? (
					<>
						<div
							role="img"
							aria-label={`Started by you: ${youLine}. Started by an agent or script: ${agentLine}.`}
							style={{
								display: "flex",
								height: "24px",
								gap: "2px",
								marginBottom: "var(--space-3)",
							}}
						>
							{you.ms > 0 ? (
								<div style={{ flex: you.ms, background: PALETTE.accent }} />
							) : null}
							{agent.ms > 0 ? (
								<div style={{ flex: agent.ms, background: "var(--gold)" }} />
							) : null}
						</div>
						<div
							aria-hidden="true"
							style={{
								display: "flex",
								flexWrap: "wrap",
								gap: "var(--space-2) var(--space-5)",
								fontSize: "var(--text-body-md)",
							}}
						>
							<span>
								{swatch(PALETTE.accent)}You · {youLine}
							</span>
							<span>
								{swatch("var(--gold)")}An agent or script · {agentLine}
							</span>
						</div>
					</>
				) : (
					<p style={{ margin: 0, color: PALETTE.muted }}>
						No session in this period says who started it.
					</p>
				)}
			</Panel>
		</div>
	);
}

export default function SessionsTimePage() {
	const [period, setPeriod] = useState<Period>(7);
	const [machine, setMachine] = useState<string | null>(null);
	const [load, setLoad] = useState<Load>({ kind: "pending" });
	// Quiet on failure: without names the filter says "unknown machine", and
	// every figure is still right.
	const [machines, setMachines] = useState<Machine[]>([]);

	useEffect(() => {
		let active = true;
		listMachines()
			.then(({ machines: loaded }) => {
				if (active) setMachines(loaded);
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

	// Machines with a session in what loaded, so the filter offers no choice
	// that can only come back empty. The chosen one stays even if a new period
	// has none of its sessions, so the control doesn't change under the reader.
	const machineIds =
		load.kind === "ready"
			? [...new Set(load.sessions.map((s) => s.machine_id))]
			: [];
	if (machine && !machineIds.includes(machine)) machineIds.push(machine);
	const nameOf = (id: string) =>
		machines.find((m) => m.id === id)?.name ?? "unknown machine";

	const filters = (
		<div
			style={{
				display: "flex",
				flexWrap: "wrap",
				gap: "var(--space-4)",
				marginBottom: "var(--space-5)",
			}}
		>
			<Field id="time-period" label="Period">
				<select
					id="time-period"
					data-testid="time-period"
					value={period}
					onChange={(event) => setPeriod(Number(event.target.value) as Period)}
					style={SELECT}
				>
					{PERIODS.map((days) => (
						<option key={days} value={days}>
							Last {days} days
						</option>
					))}
				</select>
			</Field>
			<Field id="time-machine" label="Machine">
				<select
					id="time-machine"
					data-testid="time-machine"
					value={machine ?? ""}
					onChange={(event) => setMachine(event.target.value || null)}
					style={SELECT}
				>
					<option value="">All machines</option>
					{machineIds.map((id) => (
						<option key={id} value={id}>
							{nameOf(id)}
						</option>
					))}
				</select>
			</Field>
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

	const shown = machine
		? load.sessions.filter((s) => s.machine_id === machine)
		: load.sessions;
	const rollup = rollupTime(shown, load.now, period);

	if (rollup.sessions === 0 && rollup.subordinate === 0) {
		return (
			<div>
				{filters}
				<EmptyState
					title={`No sessions in the last ${period} days${
						machine ? ` on ${nameOf(machine)}` : ""
					}`}
				>
					{machine
						? "Pick all machines, or a longer period, to see more."
						: "Sessions show up here once a machine using the CLI syncs one."}
				</EmptyState>
			</div>
		);
	}

	return (
		<div>
			{filters}
			<Headline rollup={rollup} period={period} complete={load.complete} />
			{load.olderError ? (
				<p
					role="alert"
					data-testid="time-partial"
					style={{ margin: "0 0 var(--space-5)", color: PALETTE.danger }}
				>
					{load.olderError} These figures cover the sessions that loaded.
				</p>
			) : null}
			<div style={{ marginBottom: "var(--space-7)" }}>
				<StatBand
					label="This period in numbers"
					stats={[
						{
							value: formatDurationMs(rollup.totalMs),
							label: "of session time",
						},
						{
							value: rollup.sessions.toLocaleString(),
							label: rollup.sessions === 1 ? "session" : "sessions",
						},
						{
							value:
								rollup.longestMs === null
									? "–"
									: formatDurationMs(rollup.longestMs),
							label: "longest session",
						},
						{
							value: rollup.compactions.toLocaleString(),
							label: rollup.compactions === 1 ? "compaction" : "compactions",
						},
					]}
				/>
			</div>
			<div style={{ marginBottom: "var(--space-7)" }}>
				<Heatmap rollup={rollup} period={period} />
			</div>
			<div
				style={{
					display: "grid",
					gridTemplateColumns:
						"repeat(auto-fit, minmax(min(420px, 100%), 1fr))",
					gap: "var(--space-7)",
				}}
			>
				<TimeByDay rollup={rollup} period={period} />
				<div
					style={{
						display: "grid",
						gap: "var(--space-7)",
						alignContent: "start",
					}}
				>
					<Compactions rollup={rollup} />
					<Starters rollup={rollup} />
				</div>
			</div>
		</div>
	);
}
