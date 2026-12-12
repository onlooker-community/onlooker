import { type CSSProperties, type ReactNode, useState } from "react";
import { NavLink, useParams } from "react-router-dom";
import {
	getMachineInventory,
	type Inventory,
	listMachines,
	type Machine,
	removeMachine,
	revokeMachine,
} from "../api/machinesApi";
import { listSessions, type SessionSummary } from "../api/sessionsApi";
import { ConfirmAction } from "../components/ConfirmAction";
import { HEAT, PALETTE } from "../components/palette";
import { SpawnedTail } from "../components/SpawnedSessions";
import StatBand from "../components/StatBand";
import {
	Caption,
	EmptyState,
	Lead,
	LeadValue,
	Loading,
	Panel,
	Plate,
} from "../components/ui";
import { When } from "../components/When";
import { type Read, useRead } from "../hooks/useRead";
import { describeError } from "../lib/apiErrors";
import { dayKey, timeOf } from "../lib/dayKey";
import { failuresIn } from "../lib/homeFailures";
import {
	comparedWithLabel,
	comparePlugins,
	isDisabled,
	type OtherInventory,
	type PluginRow,
	wellFormedPlugins,
} from "../lib/inventoryDrift";
import { pluginActivity } from "../lib/pluginActivity";
import { relativeTime } from "../lib/relativeTime";
import { sessionPath } from "../lib/sessionPath";
import {
	countedSessions,
	durationMsOf,
	formatDurationMs,
	plural,
	rollupSessions,
} from "../lib/sessionRollup";
import { dayLevel, rollupTime } from "../lib/timeRollup";

// One machine, on its own page: how much it has done, what it runs and how
// that compares with the account's other machines, what went wrong on it, and
// its credential. Reached from each name on the Machines list.

/** One page of the machine's sessions; past this the page says "most recent". */
const SESSION_PAGE = 200;
/** Plugin rows shown before "Show N more plugins". */
const PLUGIN_ROWS = 5;
const RECENT_SESSIONS = 5;
const STRIP_DAYS = 14;
const WORTH_A_LOOK = 6;

const TWO_UP: CSSProperties = {
	display: "grid",
	gridTemplateColumns: "repeat(auto-fit, minmax(min(420px, 100%), 1fr))",
	gap: "var(--space-6)",
};

const SECTION: CSSProperties = { marginTop: "var(--space-7)" };

const MUTED: CSSProperties = { margin: 0, color: PALETTE.muted };

const NUMBER_WORDS = [
	"None",
	"One",
	"Two",
	"Three",
	"Four",
	"Five",
	"Six",
	"Seven",
	"Eight",
	"Nine",
];

/** "Two" for a small count at the start of a sentence, digits past nine. */
function countWord(n: number): string {
	return NUMBER_WORDS[n] ?? n.toLocaleString();
}

/** "3 December 2026", in the order the eyebrow reads. */
function longDate(iso: string): string {
	return new Date(iso).toLocaleDateString("en-GB", {
		day: "numeric",
		month: "long",
		year: "numeric",
	});
}

function times(count: number): string {
	return count === 1 ? "once" : count === 2 ? "twice" : `${count} times`;
}

/**
 * An inventory can be read for a machine that has reported one and can still
 * answer. A revoked machine's document 404s by design (ONL-232), so it is
 * never asked for.
 */
function inventoryReadable(machine: Machine): boolean {
	return (
		machine.inventory_at !== null && !machine.revoked_at && !machine.removed_at
	);
}

interface Inventories {
	/** Null when this machine's document can't be read - see inventoryReadable. */
	mine: Inventory | null;
	/** Every other machine whose document could be read. */
	others: OtherInventory[];
}

async function loadInventories(
	machine: Machine,
	machines: Machine[],
): Promise<Inventories> {
	// Every request starts at once. Settled rather than all for the others:
	// another machine's failed read narrows the comparison, and is no reason to
	// hide this machine's own list. This machine's failure still fails the read.
	const othersRead = Promise.allSettled(
		machines
			.filter((other) => other.id !== machine.id && inventoryReadable(other))
			.map(async (other) => ({
				machine: { id: other.id, name: other.name },
				plugins: wellFormedPlugins(
					(await getMachineInventory(other.id)).inventory?.plugins,
				),
			})),
	);
	const mineRead = inventoryReadable(machine)
		? getMachineInventory(machine.id).then(({ inventory }) => ({
				...inventory,
				plugins: wellFormedPlugins(inventory?.plugins),
			}))
		: Promise.resolve(null);
	const [mine, settled] = await Promise.all([mineRead, othersRead]);
	const others = settled.flatMap((result) =>
		result.status === "fulfilled" ? [result.value] : [],
	);
	return { mine, others };
}

export default function MachineDetailPage() {
	const { id = "" } = useParams();
	// Bumped after a revoke or a remove, so the machine is read again.
	const [version, setVersion] = useState(0);
	const machines = useRead(
		() => listMachines().then((r) => r.machines),
		"Could not load this machine.",
		[version],
	);

	const back = (
		<p style={{ margin: "0 0 var(--space-4)" }}>
			<NavLink
				to="/machines"
				style={{
					display: "inline-flex",
					alignItems: "center",
					minHeight: "44px",
					color: PALETTE.accent,
				}}
			>
				← All machines
			</NavLink>
		</p>
	);

	// A reload after a revoke keeps the page up rather than flashing the
	// loading line, so this only shows on the first read.
	const [last, setLast] = useState<Machine[] | null>(null);
	if (machines.kind === "ready" && machines.value !== last) {
		setLast(machines.value);
	}
	const list = machines.kind === "ready" ? machines.value : last;
	// Only a re-read fails with a list still on screen, and only a revoke or a
	// remove re-reads. The change landed; the page just can't show it yet.
	const refreshError =
		machines.kind === "failed" && list !== null ? machines.message : null;

	if (machines.kind === "failed" && list === null) {
		return (
			<div>
				{back}
				<EmptyState title="Could not load this machine">
					{machines.message}
				</EmptyState>
			</div>
		);
	}
	if (list === null) return <Loading label="Loading this machine…" />;

	const machine = list.find((m) => m.id === id);
	if (!machine) {
		return (
			<div>
				{back}
				<EmptyState title="No such machine">
					No machine with this id belongs to your account.{" "}
					<NavLink to="/machines" style={{ color: PALETTE.accent }}>
						See all your machines
					</NavLink>
					.
				</EmptyState>
			</div>
		);
	}

	return (
		<div>
			{back}
			<MachineBody
				machine={machine}
				machines={list}
				onChanged={() => setVersion((v) => v + 1)}
				refreshError={refreshError}
			/>
		</div>
	);
}

function MachineBody({
	machine,
	machines,
	onChanged,
	refreshError,
}: {
	machine: Machine;
	machines: Machine[];
	onChanged: () => void;
	refreshError: string | null;
}) {
	// Fixed for the life of the page, so "2 hours ago" and the strip's Today
	// agree with each other however long the tab stays open.
	const [now] = useState(() => new Date());
	const sessions = useRead(
		() => listSessions({ machine: machine.id, limit: SESSION_PAGE }),
		"Could not load this machine's sessions.",
		[machine.id],
	);
	const inventories = useRead(
		() => loadInventories(machine, machines),
		"Could not load this machine's plugins.",
		[machine.id, machine.inventory_at, machine.revoked_at, machine.removed_at],
	);

	const rows: PluginRow[] | null =
		inventories.kind === "ready" && inventories.value.mine
			? comparePlugins(inventories.value.mine.plugins, inventories.value.others)
			: null;
	const others = inventories.kind === "ready" ? inventories.value.others : [];

	return (
		<>
			<p
				style={{
					margin: "0 0 var(--space-3)",
					fontFamily: "var(--font-data)",
					fontSize: "var(--text-data-md)",
					letterSpacing: "1px",
					color: PALETTE.muted,
				}}
			>
				{machine.name} · connected {longDate(machine.created_at)}
			</p>

			<MachineLead
				machine={machine}
				sessions={sessions}
				rows={rows}
				others={others}
				now={now}
			/>

			<MachineStats machine={machine} sessions={sessions} />

			<WorthALook machine={machine} sessions={sessions} rows={rows} />

			<div style={SECTION}>
				<Panel title="Plugins on this machine" icon="Plug" open>
					<PluginsSection
						machine={machine}
						inventories={inventories}
						rows={rows}
						now={now}
					/>
				</Panel>
			</div>

			<div style={{ ...SECTION, ...TWO_UP }}>
				<Panel title="Recent sessions" icon="Monitor" open>
					<RecentSessions sessions={sessions} />
				</Panel>
				<Panel title={`Last ${STRIP_DAYS} days`} open>
					<DayStrip sessions={sessions} now={now} />
				</Panel>
			</div>

			<div style={SECTION}>
				<Panel title="Access" icon="Key" open>
					<Access
						machine={machine}
						onChanged={onChanged}
						refreshError={refreshError}
					/>
				</Panel>
			</div>
		</>
	);
}

type SessionsRead = Read<{ sessions: SessionSummary[]; has_more: boolean }>;

function MachineLead({
	machine,
	sessions,
	rows,
	others,
	now,
}: {
	machine: Machine;
	sessions: SessionsRead;
	rows: PluginRow[] | null;
	others: OtherInventory[];
	now: Date;
}) {
	const synced = machine.last_used_at ? (
		<>
			{" "}
			last synced{" "}
			<LeadValue>{relativeTime(machine.last_used_at, now)}</LeadValue>
		</>
	) : (
		<>
			{" "}
			has <LeadValue>never synced</LeadValue>
		</>
	);

	let reported: ReactNode = null;
	let spawned: ReactNode = null;
	if (sessions.kind === "ready") {
		const rollup = rollupSessions(
			sessions.value.sessions,
			sessions.value.has_more,
		);
		const total = formatDurationMs(rollup.durationMs);
		const inAll = total ? (
			<>
				, <LeadValue>{total}</LeadValue> in all
			</>
		) : null;
		// Loaded is not counted: a session another one started is real work, and
		// Recent sessions lists it, so the sentence says it was left out rather
		// than that it doesn't exist. Wording as SpawnedSessions has it.
		const loaded = sessions.value.sessions.length;
		const all =
			loaded === 1
				? "started by another session or a script, so it isn't counted"
				: "all started by another session or a script, so none are counted";
		if (loaded === 0) {
			reported = <> and has reported no sessions yet</>;
		} else if (rollup.sessions === 0) {
			reported = rollup.complete ? (
				<>
					{" "}
					and has reported <LeadValue>{plural(loaded, "session")}</LeadValue>,{" "}
					{all}
				</>
			) : (
				<>
					; its most recent <LeadValue>{plural(loaded, "session")}</LeadValue>{" "}
					{loaded === 1 ? "was" : "were"} {all}
				</>
			);
		} else if (rollup.complete) {
			reported = (
				<>
					{" "}
					and has reported{" "}
					<LeadValue>{plural(rollup.sessions, "session")}</LeadValue>
					{inAll}
				</>
			);
		} else {
			reported = (
				<>
					; its most recent{" "}
					<LeadValue>{plural(rollup.sessions, "session")}</LeadValue> ran
					{total ? (
						<>
							{" "}
							<LeadValue>{total}</LeadValue> in all
						</>
					) : null}
				</>
			);
		}
		if (rollup.sessions > 0) spawned = <SpawnedTail n={rollup.subordinate} />;
	}

	// Only with something to compare: a machine alone on the account, or one
	// whose list could not be read, says nothing about drift.
	let drift: ReactNode = null;
	if (rows && rows.length > 0 && others.length > 0) {
		const behind = rows.filter((r) => r.comparison.kind === "behind").length;
		const against =
			others.length === 1 ? "your other machine" : "your other machines";
		const verb = behind === 1 ? "is" : "are";
		drift = (
			<>
				{" "}
				<LeadValue>
					{countWord(behind)} of its {rows.length.toLocaleString()} plugins{" "}
					{verb} behind
				</LeadValue>{" "}
				{against}.
			</>
		);
	}

	return (
		<Lead testId="machine-headline">
			<LeadValue>{machine.name}</LeadValue>
			{synced}
			{reported}.{spawned}
			{drift}
		</Lead>
	);
}

function MachineStats({
	machine,
	sessions,
}: {
	machine: Machine;
	sessions: SessionsRead;
}) {
	const ready = sessions.kind === "ready" ? sessions.value : null;
	const rollup = ready ? rollupSessions(ready.sessions, ready.has_more) : null;
	// Over the same sessions the count is, as SessionsSummary does.
	const failures = ready ? failuresIn(countedSessions(ready.sessions)) : null;
	return (
		<>
			<StatBand
				label="This machine in numbers"
				stats={[
					{
						value: rollup ? rollup.sessions.toLocaleString() : "—",
						label: "sessions",
					},
					{
						// formatDurationMs reads anything under a minute as "<1m",
						// which would claim time ran on a machine with none.
						value: !rollup
							? "—"
							: rollup.durationMs === 0
								? "0m"
								: formatDurationMs(rollup.durationMs),
						label: "session time",
					},
					{
						value:
							machine.plugin_count === null
								? "—"
								: machine.plugin_count.toLocaleString(),
						label: "plugins installed",
					},
					{
						value: failures ? failures.total.toLocaleString() : "—",
						label: "plugin failures",
						danger: (failures?.total ?? 0) > 0,
					},
				]}
			/>
			{rollup && !rollup.complete ? (
				// The sessions the band counts, as SessionsSummary's "most recent"
				// does, not every row loaded.
				<p style={{ ...MUTED, marginTop: "var(--space-3)" }}>
					From the most recent {plural(rollup.sessions, "session")}.
				</p>
			) : null}
		</>
	);
}

interface Note {
	key: string;
	tone: "gold" | "red";
	text: ReactNode;
}

function WorthALook({
	machine,
	sessions,
	rows,
}: {
	machine: Machine;
	sessions: SessionsRead;
	rows: PluginRow[] | null;
}) {
	const notes: Note[] = [];

	for (const row of rows ?? []) {
		if (row.comparison.kind === "behind") {
			notes.push({
				key: `behind:${row.plugin.id}`,
				tone: "gold",
				text: `${row.plugin.id} is behind here: ${row.comparison.version} is on ${row.comparison.machine}, and this machine has ${row.versions.join(", ")}.`,
			});
		}
	}
	for (const row of rows ?? []) {
		if (isDisabled(row.plugin)) {
			notes.push({
				key: `disabled:${row.plugin.id}`,
				tone: "gold",
				text: `${row.plugin.id} is installed on ${machine.name} but switched off, so it isn't doing anything.`,
			});
		}
	}

	if (sessions.kind === "ready") {
		// One card per plugin, not per session: on its own page a machine's
		// question is which plugins fail here, not which session they failed in.
		const byPlugin = new Map<
			string,
			{ count: number; sessions: number; latest: SessionSummary }
		>();
		for (const note of failuresIn(countedSessions(sessions.value.sessions))
			.notes) {
			const entry = byPlugin.get(note.plugin) ?? {
				count: 0,
				sessions: 0,
				latest: note.session,
			};
			entry.count += note.count;
			entry.sessions += 1;
			if (note.session.started_at > entry.latest.started_at) {
				entry.latest = note.session;
			}
			byPlugin.set(note.plugin, entry);
		}
		for (const [plugin, { count, sessions: n, latest }] of [
			...byPlugin.entries(),
		].sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))) {
			notes.push({
				key: `failed:${plugin}`,
				tone: "red",
				text: (
					<>
						{`${plugin} failed ${times(count)} on this machine, in ${plural(n, "session")}. `}
						{/*
						  The latest session it failed in, rather than the Sessions
						  list: that list can't be narrowed to one machine, and a
						  link there loses the machine this card is about.
						*/}
						<NavLink
							to={sessionPath(latest.machine_id, latest.session_id)}
							style={{ color: PALETTE.accent }}
						>
							Open the latest one
						</NavLink>
					</>
				),
			});
		}
	}

	if (notes.length === 0) return null;
	const shown = notes.slice(0, WORTH_A_LOOK);

	return (
		<div style={SECTION}>
			<Panel title="Worth a look" icon="Eye" open>
				<ul
					data-testid="machine-worth-a-look"
					style={{
						...TWO_UP,
						gap: "var(--space-4)",
						margin: 0,
						padding: 0,
						listStyle: "none",
					}}
				>
					{shown.map((note) => (
						<li
							key={note.key}
							style={{
								display: "flex",
								gap: "var(--space-4)",
								alignItems: "flex-start",
								background: "var(--panel)",
								border: `2px solid ${note.tone === "red" ? "var(--red)" : "var(--gold)"}`,
								padding: "var(--space-4)",
							}}
						>
							<Plate tone={note.tone === "red" ? "red" : "teal"} icon="Plug" />
							<p style={{ margin: 0, lineHeight: 1.55 }}>{note.text}</p>
						</li>
					))}
				</ul>
				{notes.length > shown.length ? (
					<p style={{ ...MUTED, marginTop: "var(--space-3)" }}>
						{`${notes.length - shown.length} more not shown.`}
					</p>
				) : null}
			</Panel>
		</div>
	);
}

const CELL: CSSProperties = {
	textAlign: "left",
	padding: "var(--space-2) var(--space-3) var(--space-2) 0",
	borderBottom: `2px solid ${PALETTE.border}`,
	verticalAlign: "top",
};

function enabledText(enabled: boolean | null): string {
	if (enabled === null) return "—";
	return enabled ? "Yes" : "No";
}

function ComparisonCell({ row }: { row: PluginRow }) {
	const c = row.comparison;
	switch (c.kind) {
		case "same":
			return <>Same version</>;
		case "ahead":
			return <>Ahead</>;
		case "only-here":
			return <>Only on this machine</>;
		case "behind":
			return (
				<strong style={{ color: PALETTE.danger }}>
					Behind: {c.version} on {c.machine}
				</strong>
			);
		case "none":
			return null;
	}
}

/** One line per scope, so a plugin in two places shows both. */
function Lines({ values }: { values: string[] }) {
	return (
		<>
			{values.map((value, i) => (
				<span key={i} style={{ display: "block" }}>
					{value}
				</span>
			))}
		</>
	);
}

function PluginsSection({
	machine,
	inventories,
	rows,
	now,
}: {
	machine: Machine;
	inventories: Read<Inventories>;
	rows: PluginRow[] | null;
	now: Date;
}) {
	const [expanded, setExpanded] = useState(false);

	if (machine.revoked_at || machine.removed_at) {
		return (
			<p style={MUTED}>
				{machine.plugin_count === null
					? "This machine's access was revoked before it reported its plugins."
					: `This machine's access was revoked, so its plugin list can't be read any more. It last reported ${plural(machine.plugin_count, "plugin")}.`}
			</p>
		);
	}
	if (machine.inventory_at === null) {
		return (
			<p style={MUTED}>
				This machine hasn&apos;t reported which plugins it has yet. It will the
				next time it syncs.
			</p>
		);
	}
	if (inventories.kind === "pending") {
		return <Loading label="Loading this machine's plugins…" />;
	}
	if (inventories.kind === "failed") {
		return (
			<p role="alert" style={{ margin: 0, color: PALETTE.danger }}>
				{inventories.message}
			</p>
		);
	}
	if (!rows || rows.length === 0) {
		return <p style={MUTED}>This machine reported no plugins installed.</p>;
	}

	const against = comparedWithLabel(inventories.value.others);
	const visible = expanded ? rows : rows.slice(0, PLUGIN_ROWS);
	const hidden = rows.length - visible.length;

	return (
		<>
			<Caption>
				The list was last collected{" "}
				{relativeTime(machine.inventory_at, now) || (
					<When iso={machine.inventory_at} />
				)}
				.
				{against === null
					? " There's no other machine on your account to compare it with."
					: null}
			</Caption>
			<div style={{ overflowX: "auto" }}>
				<table
					aria-label={`Plugins on ${machine.name}`}
					style={{
						width: "100%",
						minWidth: "640px",
						borderCollapse: "collapse",
						fontSize: "var(--text-body-md)",
					}}
				>
					<thead>
						<tr>
							<th scope="col" style={CELL}>
								Plugin
							</th>
							<th scope="col" style={CELL}>
								Version
							</th>
							<th scope="col" style={CELL}>
								Scope
							</th>
							<th scope="col" style={CELL}>
								Enabled
							</th>
							{against === null ? null : (
								<th scope="col" style={CELL}>
									Compared with {against}
								</th>
							)}
						</tr>
					</thead>
					<tbody>
						{visible.map((row) => (
							<tr key={row.plugin.id}>
								<th
									scope="row"
									style={{ ...CELL, fontWeight: 700, color: "var(--ink-hi)" }}
								>
									{row.plugin.id}
								</th>
								<td style={{ ...CELL, fontFamily: "var(--font-data)" }}>
									<Lines values={row.versions} />
								</td>
								<td style={CELL}>
									<Lines values={row.plugin.scopes.map((s) => s.scope)} />
								</td>
								<td style={CELL}>
									<Lines
										values={row.plugin.scopes.map((s) =>
											enabledText(s.enabled),
										)}
									/>
								</td>
								{against === null ? null : (
									<td style={CELL}>
										<ComparisonCell row={row} />
									</td>
								)}
							</tr>
						))}
					</tbody>
				</table>
			</div>
			{hidden > 0 ? (
				<button
					type="button"
					onClick={() => setExpanded(true)}
					style={{
						marginTop: "var(--space-3)",
						minHeight: "44px",
						padding: "0 var(--space-4)",
						background: "transparent",
						color: "var(--ink)",
						border: `2px solid ${PALETTE.border}`,
						borderRadius: 0,
						font: "inherit",
						cursor: "pointer",
					}}
				>
					Show {plural(hidden, "more plugin")}
				</button>
			) : null}
		</>
	);
}

function sessionLine(session: SessionSummary): string {
	const ms = durationMsOf(session);
	const duration = session.ended_at
		? ms === null
			? ""
			: formatDurationMs(ms)
		: "Still running";
	return [duration, plural(session.prompts, "prompt")]
		.filter(Boolean)
		.join(" · ");
}

function RecentSessions({ sessions }: { sessions: SessionsRead }) {
	if (sessions.kind === "pending") return <Loading label="Loading sessions…" />;
	if (sessions.kind === "failed") {
		return (
			<p role="alert" style={{ margin: 0, color: PALETTE.danger }}>
				{sessions.message}
			</p>
		);
	}
	const recent = sessions.value.sessions.slice(0, RECENT_SESSIONS);
	if (recent.length === 0) {
		return (
			<p style={MUTED}>
				No sessions from this machine yet. They appear here once it syncs one.
			</p>
		);
	}
	return (
		<>
			<ul
				data-testid="machine-sessions"
				style={{ margin: 0, padding: 0, listStyle: "none" }}
			>
				{recent.map((session) => {
					const failed =
						pluginActivity(session.counts_by_type, 1)?.failed ?? [];
					return (
						<li
							key={session.session_id}
							style={{
								display: "flex",
								flexWrap: "wrap",
								alignItems: "center",
								gap: "0 var(--space-4)",
								borderBottom: `2px solid ${PALETTE.border}`,
							}}
						>
							<NavLink
								to={sessionPath(session.machine_id, session.session_id)}
								style={{
									display: "inline-flex",
									alignItems: "center",
									minHeight: "44px",
									fontWeight: 700,
									color: "var(--ink-hi)",
								}}
							>
								{dayKey(session.started_at)}, {timeOf(session.started_at)}
							</NavLink>
							<span style={{ color: PALETTE.muted }}>
								{sessionLine(session)}
							</span>
							{failed.length > 0 ? (
								<span style={{ color: PALETTE.danger }}>
									{failed
										.map(
											({ plugin, count }) => `${plugin} failed ${times(count)}`,
										)
										.join(", ")}
								</span>
							) : null}
						</li>
					);
				})}
			</ul>
			<p style={{ margin: "var(--space-4) 0 0" }}>
				<NavLink to="/sessions" style={{ color: PALETTE.accent }}>
					All sessions
				</NavLink>
			</p>
		</>
	);
}

function DayStrip({ sessions, now }: { sessions: SessionsRead; now: Date }) {
	if (sessions.kind === "pending") return <Loading label="Loading sessions…" />;
	if (sessions.kind === "failed") {
		return (
			<p role="alert" style={{ margin: 0, color: PALETTE.danger }}>
				{sessions.message}
			</p>
		);
	}

	// With more pages unread, a day that ended before the oldest loaded session
	// began is unknown, not empty: its sessions are on a page this didn't read.
	const loaded = sessions.value.sessions;
	const oldest =
		sessions.value.has_more && loaded.length > 0
			? Math.min(...loaded.map((s) => new Date(s.started_at).getTime()))
			: null;

	const days = rollupTime(loaded, now, STRIP_DAYS).days.map((day, i, all) => {
		const minutes = Math.round(day.totalMs / 60_000);
		const label =
			i === all.length - 1
				? "Today"
				: day.start.toLocaleDateString(undefined, {
						weekday: "short",
						month: "short",
						day: "numeric",
					});
		const end = new Date(
			day.start.getFullYear(),
			day.start.getMonth(),
			day.start.getDate() + 1,
		).getTime();
		const unloaded = oldest !== null && end <= oldest;
		const amount = unloaded
			? "not loaded"
			: minutes > 0
				? formatDurationMs(day.totalMs)
				: "none";
		return {
			key: day.key,
			label,
			minutes,
			unloaded,
			text: `${label}: ${amount}`,
		};
	});
	const active = days.filter((d) => d.minutes > 0).length;
	const unloaded = days.filter((d) => d.unloaded).length;

	return (
		<>
			<Caption>
				{active === 0 && unloaded === 0
					? "No session time from this machine in the last two weeks."
					: `Session time on ${plural(active, "day")} of the last ${STRIP_DAYS}. The stronger the color, the longer the day.`}
				{unloaded > 0
					? ` The ${plural(loaded.length, "session")} loaded don't reach back to the first ${plural(unloaded, "day")}, so ${unloaded === 1 ? "it is" : "those are"} outlined, not filled.`
					: null}
			</Caption>
			<div
				role="img"
				aria-label={`Session time each day, oldest first. ${days.map((d) => d.text).join("; ")}.`}
				style={{
					display: "grid",
					gridTemplateColumns: `repeat(${STRIP_DAYS}, minmax(0, 1fr))`,
					gap: "var(--space-1)",
				}}
			>
				{days.map((day) => {
					if (day.unloaded) {
						return (
							<span
								key={day.key}
								data-unloaded=""
								style={{
									aspectRatio: "1",
									background: "transparent",
									border: `1px dashed ${PALETTE.muted}`,
								}}
							/>
						);
					}
					const level = dayLevel(day.minutes);
					return (
						<span
							key={day.key}
							data-level={level}
							style={{
								aspectRatio: "1",
								background: HEAT[level].fill,
								border: "1px solid var(--edge)",
							}}
						/>
					);
				})}
			</div>
			<p
				aria-hidden="true"
				style={{
					margin: "var(--space-2) 0 0",
					textAlign: "right",
					fontFamily: "var(--font-data)",
					fontSize: "var(--text-data-sm)",
					color: PALETTE.muted,
				}}
			>
				Today
			</p>
		</>
	);
}

function Access({
	machine,
	onChanged,
	refreshError,
}: {
	machine: Machine;
	onChanged: () => void;
	/** Why the re-read after a revoke or remove failed, if it did. */
	refreshError: string | null;
}) {
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const act = async (
		call: (id: string) => Promise<unknown>,
		fallback: string,
	) => {
		setPending(true);
		setError(null);
		try {
			await call(machine.id);
			onChanged();
		} catch (cause) {
			setError(describeError(cause, fallback));
		} finally {
			setPending(false);
		}
	};

	const status = machine.removed_at ? (
		<>
			Removed on <When iso={machine.removed_at} />. Its access was revoked
			first, and it no longer shows on your machines list.
		</>
	) : machine.revoked_at ? (
		<>
			Access revoked on <When iso={machine.revoked_at} />. This machine can no
			longer sync.
		</>
	) : (
		<>This machine&apos;s token is live, and it can sync.</>
	);

	return (
		<>
			<p
				data-testid="machine-access-status"
				style={{
					margin: "0 0 var(--space-3)",
					fontWeight: 700,
					color:
						machine.revoked_at || machine.removed_at
							? PALETTE.danger
							: "var(--ink-hi)",
				}}
			>
				{status}
			</p>
			<p style={{ margin: "0 0 var(--space-3)", color: PALETTE.muted }}>
				Created <When iso={machine.created_at} />.{" "}
				{machine.last_used_at ? (
					<>
						Last used <When iso={machine.last_used_at} />.
					</>
				) : (
					"Never used."
				)}
			</p>
			{machine.removed_at ? null : (
				<>
					<p style={{ margin: "0 0 var(--space-4)", lineHeight: 1.55 }}>
						Revoking stops this machine from syncing. The sessions it already
						sent stay in your history. Removing it also takes it off this list.
						{machine.revoked_at
							? null
							: " A machine can be removed once its access is revoked."}
					</p>
					{machine.revoked_at ? (
						<ConfirmAction
							key="remove"
							trigger="Remove machine"
							question={`Remove ${machine.name}? Its sessions stay.`}
							confirmLabel="Yes, remove"
							pendingLabel="Removing..."
							pending={pending}
							onConfirm={() =>
								void act(removeMachine, "Could not remove this machine.")
							}
						/>
					) : (
						<ConfirmAction
							key="revoke"
							trigger="Revoke access"
							question={`Revoke ${machine.name}?`}
							confirmLabel="Yes, revoke"
							pendingLabel="Revoking..."
							pending={pending}
							onConfirm={() =>
								void act(revokeMachine, "Could not revoke this machine.")
							}
						/>
					)}
				</>
			)}
			{error ? (
				<p
					role="alert"
					style={{ margin: "var(--space-3) 0 0", color: PALETTE.danger }}
				>
					{error}
				</p>
			) : null}
			{refreshError ? (
				// Without this the page would go on showing the machine as it was,
				// still offering the action that just succeeded.
				<p
					role="alert"
					style={{ margin: "var(--space-3) 0 0", color: PALETTE.danger }}
				>
					{`That worked, but this page couldn't reload to show it: ${refreshError.replace(/\.$/, "")}. Reload the page to see the change.`}
				</p>
			) : null}
		</>
	);
}
