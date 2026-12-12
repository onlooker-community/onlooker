import { useCallback, useEffect, useRef, useState } from "react";
import { NavLink } from "react-router-dom";
import { type LabelMap, listLabels } from "../api/labelsApi";
import { listMachines, type Machine } from "../api/machinesApi";
import { listProjects, type Project } from "../api/projectsApi";
import { listSessions, type SessionSummary } from "../api/sessionsApi";
import { LoadMore } from "../components/LoadMore";
import ProjectFilter from "../components/ProjectFilter";
import { PALETTE } from "../components/palette";
import SessionRow, { REPO_LIMIT, SHAPE_LIMIT } from "../components/SessionRow";
import SessionSearch from "../components/SessionSearch";
import SessionsSummary from "../components/SessionsSummary";
import { EmptyState, Loading, Panel, Plate } from "../components/ui";
import { describeError } from "../lib/apiErrors";
import { timeOf } from "../lib/dayKey";
import { failuresIn } from "../lib/homeFailures";
import { pluginActivity } from "../lib/pluginActivity";
import { projectEntries, projectName } from "../lib/projectEntries";
import { sessionPath } from "../lib/sessionPath";
import {
	countedSessions,
	durationMsOf,
	formatDurationMs,
	groupSessionsByDay,
	plural,
	rollupSessions,
	topShape,
} from "../lib/sessionRollup";

// A person's own read of the CLI sessions their machines have reported -
// every row here already cleared apps/cli's reporting threshold, so unlike
// ActivityPage this page has no threshold of its own to apply. The project
// filter (ONL-209) narrows by repository, and is asked of the server. See
// sessionsApi.ts's SessionsPage doc comment.

/** " · 2h 41m" for a day's finished sessions, or nothing if none has an end. */
function dayTotal(sessions: SessionSummary[]): string {
	// Checked first: summing no durations gives 0, which formats as "<1m".
	if (sessions.every((s) => durationMsOf(s) === null)) return "";
	const ms = sessions.reduce((sum, s) => sum + (durationMsOf(s) ?? 0), 0);
	const total = formatDurationMs(ms);
	return total ? ` · ${total}` : "";
}

/**
 * What a day held, counted the way the headline counts (ONL-305): the
 * sessions a person started, then how many more another session or a script
 * started. The rows still list those, so the day says how many it left out.
 */
function dayMeta(sessions: SessionSummary[]): string {
	const counted = countedSessions(sessions);
	const spawned = sessions.length - counted.length;
	if (counted.length === 0) return plural(spawned, "spawned session");
	const tail = spawned > 0 ? ` · ${spawned.toLocaleString()} more spawned` : "";
	return `${plural(counted.length, "session")}${dayTotal(counted)}${tail}`;
}

/** How long a session ran, or that it is still running. */
function durationOf(startedAt: string, endedAt: string | null): string {
	if (!endedAt) return "Still running";
	const ms = durationMsOf({ started_at: startedAt, ended_at: endedAt });
	return ms === null ? "" : formatDurationMs(ms);
}

/**
 * What a row says about volume, after its time and duration.
 *
 * Joined here rather than rendered as separate spans because they are one
 * fact - how much was asked of this session - and splitting them would put
 * two gaps in the metrics column that the eye reads as columns of their own.
 */
function factsOf(session: SessionSummary): string {
	const prompts = plural(session.prompts, "prompt");
	return session.compactions
		? `${prompts} · ${plural(session.compactions, "compaction")}`
		: prompts;
}

/**
 * The machines read, as a real three-state rather than `boolean | null`
 * standing in for both "still in flight" and "failed." Those are different
 * facts and a type that cannot tell them apart lets a render read one as the
 * other - which is exactly what happened here: gating only on
 * `sessions === null` let a `hasMachines === false` check run against the
 * `null` default while the real read was still out, so an account with zero
 * machines flashed "Nothing has cleared the threshold yet" before correcting
 * itself to "No machine has synced yet" a moment later. Both empty states
 * below assert something about machines, so neither may render until this is
 * `"known"` or `"failed"` - see the two guards ahead of them.
 */
type MachinesCheck =
	| { kind: "pending" }
	| { kind: "known"; machines: Machine[] }
	| { kind: "failed" };

/**
 * Whether any machine on this account has ever reported.
 *
 * Derived rather than stored, so the one read answers both questions it is
 * needed for - which empty state is true, and what to call the machine a row
 * came from.
 *
 * Revoked machines COUNT. The question is about the past, and revoking a
 * token stops it reporting anything new rather than un-sending what it
 * already sent. Excluding them told someone whose only machine had synced,
 * stayed under the threshold, and was later revoked to go connect a machine -
 * advice that is both false and useless. See onlooker-kipn.3.
 */
function hasSynced(machines: Machine[]): boolean {
	return machines.some((m) => m.last_used_at !== null);
}

/**
 * What to call the machine a session came from.
 *
 * Sessions outlive the machines that reported them: revoke or delete a token
 * and the history it already sent stays in the feed. The id the API returns
 * is a token id rather than a name, so echoing it would be noise - this says
 * the name is gone instead of pretending an id is one.
 */
function machineName(machines: Machine[], machineId: string): string {
	return machines.find((m) => m.id === machineId)?.name ?? "unknown machine";
}

/**
 * A session's events per repository, under the user's names where they
 * gave one (ONL-189).
 *
 * Summed rather than overwritten when two keys share a name: someone who
 * named an https clone and an ssh clone of one repository the same has said
 * they are one, and the line should not drop half the events to disagree.
 */
/**
 * What the list is asked for, past the cursor: the repository and the title
 * search. Only what is set, so an unfiltered first load asks for exactly
 * what it did before either existed.
 */
function listOptions(filterKey: string, query: string) {
	return {
		limit: 200,
		...(filterKey ? { project: filterKey.split("\n") } : {}),
		...(query ? { q: query } : {}),
	};
}

/** The rows on screen answer this repository and this search. */
interface Shown {
	filter: string;
	query: string;
}

/** What the page says the search is, in the curly quotes it prints. */
const quoted = (query: string) => `“${query}”`;

/** Said wherever the search speaks, so no one takes it for a full-text one. */
const TITLES_ONLY = "Searching titles only.";

/** The end of a search's last page: the server keeps 180 days. */
const EVERY_MATCH = "That is every match in the last 180 days of history.";

function reposOf(
	session: SessionSummary,
	labels: LabelMap,
): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const [key, { basis, event_count }] of Object.entries(
		session.counts_by_project,
	)) {
		const machineId = basis === "root" ? session.machine_id : null;
		const name = projectName(key, machineId, labels);
		counts[name] = (counts[name] ?? 0) + event_count;
	}
	return counts;
}

export default function SessionsPage() {
	const [sessions, setSessions] = useState<SessionSummary[] | null>(null);
	const [machinesCheck, setMachinesCheck] = useState<MachinesCheck>({
		kind: "pending",
	});
	const [machinesError, setMachinesError] = useState<string | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [cursor, setCursor] = useState<string | null>(null);
	const [loadingMore, setLoadingMore] = useState(false);
	const [moreError, setMoreError] = useState<string | null>(null);
	const [ended, setEnded] = useState(false);
	const [hasMore, setHasMore] = useState(false);
	// Empty until read, and empty if the read fails: every key then shows as
	// itself, which is what this page showed before names existed. Not worth
	// an error state of its own - nothing on the page is wrong without them.
	const [labels, setLabels] = useState<LabelMap>(new Map());
	// Empty until read, and empty if the read fails: the filter then doesn't
	// show, and the page is what it was without one.
	const [projects, setProjects] = useState<Project[]>([]);
	// A name rather than an entry, so a rename that regroups keys can't leave a
	// stale set of keys behind: `entry` below is always read from current names.
	const [selected, setSelected] = useState<string | null>(null);
	const [filterError, setFilterError] = useState<string | null>(null);
	// The title search (ONL-340): what is typed, and what was submitted. Only
	// the submitted one is asked of the server; trimmed, and "" for none.
	const [draft, setDraft] = useState("");
	const [query, setQuery] = useState("");
	// Whether any session loaded has had a title. Only ever turns true: it is
	// what decides whether to say titles are off, and a search that matched
	// nothing says nothing about that.
	const [titlesSeen, setTitlesSeen] = useState(false);
	// Which filter and search the rows on screen answer. The empty states
	// speak for an answer, so they wait for one: leaving a filter that held
	// nothing would otherwise read its empty rows as an empty account until
	// the reload lands. The rows mark the search they answer, not the one
	// being typed.
	const [shown, setShown] = useState<Shown>({ filter: "", query: "" });
	// Counts the loads the filter and search have started. A counter rather
	// than the filter itself, because A, then B, then A is the same value as
	// the first A while being a different list.
	const request = useRef(0);

	// A project with no sessions has nothing to show here.
	const entries = projectEntries(
		projects.filter((project) => project.sessions > 0),
		labels,
	);
	const entry = entries.find((option) => option.name === selected) ?? null;
	// A string, so the effect below reruns when the keys change and not on
	// every render. `\n` can't appear in a value.
	const filterKey = entry?.values.join("\n") ?? "";

	// A second, independent read, kept apart from the sessions fetch rather
	// than folded into one Promise.all: a failure here says nothing about
	// whether the session history loaded, and coupling the two would turn an
	// unrelated machines-list error into a full page failure for a person
	// whose sessions came back fine. Its own `useCallback` rather than inline
	// in the mount effect below, so the "Could not check your machines" empty
	// state (rendered when `machinesCheck.kind === "failed"`) can offer a
	// Retry that runs the exact same read rather than a second copy of it.
	//
	// `hasMachines` asks whether any machine has actually synced, not whether
	// one was ever minted: `machines` here is every token this account has
	// ever created, revoked ones included, and `last_used_at` stays null until
	// a token is actually presented by `sync` (see `verifyMachineToken` in
	// apps/api's machine-tokens.ts). Reading `machines.length > 0` for this
	// answers "has this account ever minted a token," which is a different
	// fact - mint one, never run sync, and that read is true while no session
	// could possibly exist yet, sending someone to the threshold copy below
	// instead of the "no machine has synced yet" state that is actually true.
	//
	// `isActive` defaults to always-true for the Retry button's call - a click
	// only happens while mounted - and is threaded through by the mount effect
	// below with its own `active` flag, the same one already guarding its two
	// sibling setters, so a `listMachines()` that resolves after unmount does
	// not set state on a page that is gone.
	const checkMachines = useCallback(
		async (isActive: () => boolean = () => true) => {
			setMachinesCheck({ kind: "pending" });
			setMachinesError(null);
			try {
				const { machines } = await listMachines();
				if (!isActive()) return;
				setMachinesCheck({ kind: "known", machines });
			} catch (error) {
				if (!isActive()) return;
				setMachinesCheck({ kind: "failed" });
				setMachinesError(
					describeError(error, "Could not check your machines."),
				);
			}
		},
		[],
	);

	useEffect(() => {
		let active = true;
		void checkMachines(() => active);
		listLabels()
			.then((loaded) => {
				if (active) setLabels(loaded);
			})
			.catch(() => {
				// Deliberately quiet; see the state's own comment.
			});
		listProjects()
			.then(({ projects: loaded }) => {
				if (active) setProjects(loaded);
			})
			.catch(() => {
				// Deliberately quiet; see the state's own comment.
			});
		return () => {
			active = false;
		};
	}, [checkMachines]);

	// Reruns per filter and per search. `active` is what drops a slow answer
	// to the previous choice. The rows stay until the new ones land, so the
	// control keeps its focus and the page doesn't flash a loading state.
	useEffect(() => {
		let active = true;
		request.current += 1;
		setFilterError(null);
		setMoreError(null);
		// A Load more still out belongs to the previous list and is dropped, and
		// so is its cursor: it pages the old list, and sent with the new project
		// or search it would be refused or skip rows.
		setLoadingMore(false);
		setCursor(null);
		listSessions(listOptions(filterKey, query))
			.then((page) => {
				if (!active) return;
				setSessions(page.sessions);
				setCursor(page.has_more ? page.cursor : null);
				setHasMore(page.has_more);
				setEnded(false);
				setShown({ filter: filterKey, query });
				if (page.sessions.some((s) => s.title)) setTitlesSeen(true);
			})
			.catch((error: unknown) => {
				if (!active) return;
				const message = describeError(error, "Could not load your sessions.");
				// Filtered or searched, the failure belongs under the control,
				// because a full-page error would take away the way back.
				if (filterKey || query) {
					setSessions([]);
					setCursor(null);
					setHasMore(false);
					setFilterError(message);
					setShown({ filter: filterKey, query });
				} else {
					setLoadError(message);
				}
			});
		return () => {
			active = false;
		};
	}, [filterKey, query]);

	const loadMore = async () => {
		if (!cursor || loadingMore) return;
		const requested = filterKey;
		const requestedQuery = query;
		const issued = request.current;
		setLoadingMore(true);
		setMoreError(null);
		try {
			const page = await listSessions({
				cursor,
				...listOptions(requested, requestedQuery),
			});
			// A page for the previous choice has nowhere to go.
			if (request.current !== issued) return;
			if (page.sessions.some((s) => s.title)) setTitlesSeen(true);
			setSessions((current) => [...(current ?? []), ...page.sessions]);
			setCursor(page.has_more ? page.cursor : null);
			setEnded(!page.has_more);
			setHasMore(page.has_more);
		} catch (error) {
			if (request.current !== issued) return;
			// The pages already loaded stay. A failed append is a missing tail.
			setMoreError(describeError(error, "Could not load more sessions."));
		} finally {
			// Not a newer list's request to clear.
			if (request.current === issued) setLoadingMore(false);
		}
	};

	if (loadError) {
		return (
			<div style={{ maxWidth: "640px" }}>
				<EmptyState title="Could not load your sessions">
					{loadError}
				</EmptyState>
			</div>
		);
	}

	if (sessions === null) return <Loading label="Loading your sessions…" />;

	if (
		sessions.length === 0 &&
		!entry &&
		!query &&
		shown.filter === "" &&
		shown.query === ""
	) {
		// Not yet known which empty state is true. Both assert a fact about
		// machines, and rendering either one now would be a guess dressed up
		// as an answer - the exact failure mode this type exists to close off.
		// A moment more of loading is the honest cost; see MachinesCheck.
		if (machinesCheck.kind === "pending") {
			return <Loading label="Loading your sessions…" />;
		}

		// The read that would settle this failed outright. Neither empty state
		// is safe to guess at - one claims no machine exists, the other claims
		// some do but none cleared the threshold - so this gets its own honest
		// wording rather than defaulting to either, plus a way to try again
		// through the exact same read (`checkMachines`, not a second copy).
		if (machinesCheck.kind === "failed") {
			return (
				<div style={{ maxWidth: "640px" }}>
					<EmptyState
						title="Could not check your machines"
						action={{ label: "Retry", onClick: () => void checkMachines() }}
					>
						{machinesError}
					</EmptyState>
				</div>
			);
		}

		// Two different facts, and telling someone whose machines HAVE synced
		// to go connect one would be exactly the lie LessonsPage's own empty
		// states were built to avoid - see that page's comment on an empty
		// filter result and an empty pool.
		if (!hasSynced(machinesCheck.machines)) {
			return (
				<Panel title="No machine has synced yet" icon="Monitor">
					<div
						style={{
							display: "flex",
							gap: "var(--space-4)",
							alignItems: "flex-start",
						}}
					>
						<Plate tone="teal" icon="Sleep" size={32} />
						<div>
							<p style={{ margin: 0, fontSize: "1.05rem", lineHeight: 1.6 }}>
								Sessions arrive once a machine using the CLI syncs its activity.
							</p>
							<p style={{ margin: "var(--space-3) 0 0" }}>
								<NavLink to="/machines" style={{ color: PALETTE.accent }}>
									Connect a machine
								</NavLink>{" "}
								to start.
							</p>
						</div>
					</div>
				</Panel>
			);
		}

		return (
			<Panel title="Nothing has cleared the threshold yet" icon="Monitor">
				<div
					style={{
						display: "flex",
						gap: "var(--space-4)",
						alignItems: "flex-start",
					}}
				>
					<Plate tone="teal" icon="Monitor" size={32} />
					<p style={{ margin: 0, fontSize: "1.05rem", lineHeight: 1.6 }}>
						Most sessions are a handful of commands and stay below the bar this
						page sets. Yours will show up here once one does real work.
					</p>
				</div>
			</Panel>
		);
	}

	const landed =
		shown.filter === filterKey && shown.query === query && !filterError;
	// Searching, the line is shown, not only announced: it is the one place
	// that says the search read titles and nothing else.
	const searched = landed && query !== "";
	const resultSummary = !landed
		? ""
		: query
			? sessions.length > 0
				? `${plural(sessions.length, "session")} ${sessions.length === 1 ? "matches" : "match"} ${quoted(query)}${hasMore ? ", more to load" : ""}. ${TITLES_ONLY}`
				: `No sessions match ${quoted(query)}. ${TITLES_ONLY}`
			: sessions.length > 0
				? `Showing ${plural(sessions.length, "session")}${hasMore ? ", more to load" : ""}`
				: entry
					? `No sessions in ${entry.name}`
					: "";
	// Only when nothing loaded has a title. "Off" is the likely reason, and
	// the command is the whole remedy, so the line names it.
	const titlesOff = !titlesSeen ? (
		<p data-testid="titles-off" style={{ margin: 0, color: PALETTE.muted }}>
			Session titles are off. Turn them on with{" "}
			<code style={{ fontFamily: "var(--font-data)" }}>
				onlooker session-titles on
			</code>
			.
		</p>
	) : null;

	return (
		<div style={{ display: "grid", gap: "var(--space-4)" }}>
			<div
				style={{
					display: "flex",
					flexWrap: "wrap",
					alignItems: "flex-end",
					gap: "var(--space-4)",
					// A grid item grows to its content's minimum width by default,
					// and a search field's built-in width put Clear off a phone.
					minWidth: 0,
				}}
			>
				<SessionSearch
					draft={draft}
					onDraft={setDraft}
					query={query}
					onSearch={(value) => {
						const next = value.trim();
						setDraft(next);
						setQuery(next);
					}}
					onClear={() => {
						setDraft("");
						setQuery("");
					}}
				/>
				{entries.length > 0 || sessions.length > 0 ? (
					<ProjectFilter
						entries={entries}
						value={entry?.name ?? null}
						onChange={setSelected}
						disabled={entries.length === 0}
					/>
				) : null}
			</div>

			{/*
			  One persistent region, as LessonsPage keeps: a screen reader
			  announces content changing inside a region that is already
			  there, and does not reliably announce one that appears with its
			  own text. Visually hidden unless searching, because the summary
			  below already says this to the eye. Silent until the answer to
			  the current choice has landed, so it never speaks for the list
			  being replaced.
			*/}
			<p
				role="status"
				aria-live="polite"
				data-testid="sessions-result"
				style={
					searched
						? { margin: 0, color: PALETTE.muted }
						: {
								position: "absolute",
								width: "1px",
								height: "1px",
								margin: "-1px",
								padding: 0,
								overflow: "hidden",
								clip: "rect(0, 0, 0, 0)",
								whiteSpace: "nowrap",
								border: 0,
							}
				}
			>
				{resultSummary}
			</p>

			{filterError ? (
				<div role="alert" style={{ color: PALETTE.danger }}>
					{filterError}
				</div>
			) : null}

			{!query && sessions.length > 0 ? titlesOff : null}

			{entry && !query && landed && sessions.length === 0 ? (
				<EmptyState title={`No sessions in ${entry.name}`}>
					Sessions past the last 180 days are gone, and anything the CLI
					reported before it knew about repositories has no project.
				</EmptyState>
			) : null}

			{searched && sessions.length === 0 ? (
				<EmptyState title={`No sessions match ${quoted(query)}`}>
					This searched session titles only
					{entry ? `, in ${entry.name}` : ""}, over the last 180 days. A session
					has a title only if its machine had titles on.
					{titlesOff}
				</EmptyState>
			) : null}

			{sessions.length > 0 ? (
				<SessionsSummary
					rollup={rollupSessions(sessions, hasMore)}
					failedSessions={failuresIn(countedSessions(sessions)).sessions}
					query={shown.query || null}
				/>
			) : null}
			{/* Same grouping rollupSessions's own day totals use - see
			    groupSessionsByDay's doc comment in sessionRollup.ts for why a
			    Map keyed by day is used rather than merging same-day sessions
			    that are merely adjacent in `sessions`. Sharing the function
			    keeps the header's day order and this feed's day order
			    structurally identical rather than independently maintained. */}
			{groupSessionsByDay(sessions).map((group) => (
				<section key={group.day} style={{ marginTop: "var(--space-5)" }}>
					{/*
					  The day, and beside it what the day held. The meta sits
					  outside the h2 so the heading's name stays the day alone.
					*/}
					<div
						style={{
							display: "flex",
							flexWrap: "wrap",
							alignItems: "baseline",
							gap: "var(--space-1) var(--space-4)",
							paddingBottom: "var(--space-3)",
							borderBottom: `2px solid ${PALETTE.border}`,
						}}
					>
						<h2
							style={{
								margin: 0,
								fontSize: "var(--text-body-lg)",
								fontWeight: 700,
								color: "var(--ink-hi)",
							}}
						>
							{group.day}
						</h2>
						<span
							style={{
								fontSize: "var(--text-body-md)",
								color: PALETTE.muted,
							}}
						>
							{dayMeta(group.sessions)}
						</span>
					</div>
					{group.sessions.map((session, index) => {
						const name =
							machinesCheck.kind === "known"
								? machineName(machinesCheck.machines, session.machine_id)
								: null;

						// Repeated only where it carries information. A
						// single-machine account otherwise prints the same word
						// down the whole feed, which is a column of noise between
						// the time and the metrics. The first row of a day always
						// says it, so no panel ever opens without naming the
						// machine its sessions came from - the comparison is
						// within this group rather than across the feed for
						// exactly that reason.
						const previous = index > 0 ? group.sessions[index - 1] : null;
						const repeats =
							previous !== null && previous.machine_id === session.machine_id;

						const shape = topShape(session.counts_by_prefix, SHAPE_LIMIT);
						const repos = topShape(
							reposOf(session, labels),
							REPO_LIMIT,
							"name-first",
						);

						return (
							<SessionRow
								// `session_id` alone is not unique across the feed - it
								// spans every machine this account has, and two machines
								// can each mint their own session id independently.
								key={`${session.machine_id}:${session.session_id}`}
								time={timeOf(session.started_at)}
								href={sessionPath(session.machine_id, session.session_id)}
								// Null while the machines read is in flight or failed, and
								// again when the name would only repeat the row above. The
								// row renders identically for all three, which is why one
								// nullable value carries them rather than a flag per case.
								machineName={repeats ? null : name}
								duration={durationOf(session.started_at, session.ended_at)}
								running={session.ended_at === null}
								facts={factsOf(session)}
								shown={shape.shown}
								hidden={shape.hidden}
								hiddenCount={shape.hiddenCount}
								activity={pluginActivity(
									session.counts_by_type,
									SHAPE_LIMIT,
									"name-first",
								)}
								repos={repos}
								repoCount={Object.keys(session.counts_by_project).length}
								spawned={session.subordinate === true}
								title={session.title ?? null}
								query={shown.query || null}
							/>
						);
					})}
				</section>
			))}

			{/*
			  A search whose first page was its last never presses Load more, so
			  LoadMore has no end to announce. Said here instead: "every match"
			  is the claim a reader needs before trusting a short list.
			*/}
			{searched && sessions.length > 0 && !hasMore && !ended ? (
				<p style={{ margin: 0, color: PALETTE.muted }}>{EVERY_MATCH}</p>
			) : null}

			{sessions.length > 0 ? (
				<LoadMore
					cursor={cursor}
					loading={loadingMore}
					ended={ended}
					// Not "the whole history" - the server only keeps 180 days of it
					// (see RETENTION_DAYS, apps/api's session-summaries.ts), so this
					// names the actual boundary rather than a claim the data doesn't
					// back.
					endLabel={
						shown.query ? EVERY_MATCH : "That's the last 180 days of history."
					}
					error={moreError}
					onLoadMore={() => void loadMore()}
				/>
			) : null}
		</div>
	);
}
