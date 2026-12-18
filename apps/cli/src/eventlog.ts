import { join, sep } from "node:path";
import { onlookerDir } from "./config";
import { CliError } from "./errors";
import { logParts, readLog } from "./log-segments";
import { LLM_EVENTS, type OverheadRecord, overheadOf } from "./overhead";
import { RUN_EVENTS, runOf, type TimingRecord } from "./plugin-timing";
import {
	QUALITY_EVENTS,
	type QualityRecord,
	qualityOf,
	THRESHOLD_EVENT,
} from "./quality";
import type { EventEnvelope } from "./sessions";

/**
 * What one pass over `logs/onlooker-events.jsonl` found.
 *
 * Streamed rather than read whole. The log grows at roughly 21MB a month and
 * is already 70MB; `readFileSync` would work today and stop working on a
 * machine nobody is watching, which is the failure mode this command exists to
 * catch. A full streamed pass measures 0.25s at the current size.
 */
export interface EventScan {
	/**
	 * Newest ISO timestamp per `event_type` prefix (the part before the
	 * first dot), from sessions rooted at `root` - machine-wide only when
	 * `root` is `null`, meaning the caller never asked for scoping at all.
	 */
	lastByPrefix: Record<string, string>;
	/**
	 * Newest ISO timestamp per FULL `event_type`, from sessions rooted at
	 * `root` — the same scoping `lastByPrefix` gets, one level finer.
	 *
	 * Exists because `StreamEntry.writeEvents` names full types rather than
	 * prefixes, and it has to: `governor.session.complete` fires 2774 times
	 * and implies nothing about output, while `governor.gate.checked` fires
	 * 84 times and does. `lastByPrefix` takes the newest across the whole
	 * family, so the unconditional type masks the conditional one — which is
	 * exactly right for asking "did this plugin run?" and useless for asking
	 * "should its output have moved?".
	 */
	lastByType: Record<string, string>;
	/** `project_key` values seen on events from sessions rooted at `root`, sorted. */
	projectKeys: string[];
	/**
	 * The session IDs that started in `root`, for a caller (`scanHooks`, via
	 * its own `sessionIds` option) that needs to scope a second source to
	 * the same sessions this join already trusts. Empty when `root` is
	 * `null`.
	 */
	sessionIds: string[];
	/**
	 * This repo's own sessions, each mapped to the ISO timestamp it started.
	 * Empty when `root` is `null`. `sessionIds` is this object's keys,
	 * sorted — the two are built from the same set and cannot disagree.
	 *
	 * The opportunity denominator needs the timestamps, not just the ids: a
	 * verdict asks "how many chances has this plugin had SINCE the moment it
	 * last showed life", and that is a count of sessions after a cutoff.
	 * Earliest start per session wins, because a resumed session logs a
	 * second `session.start` and it is still one opportunity.
	 */
	sessionStarts: Record<string, string>;
	/** Lines that would not parse. Counted, never skipped silently. */
	unreadable: number;
	/**
	 * True when the log could not be read: either it could not be opened at
	 * all, or a read that had already started was aborted partway through.
	 * A truncated read is reported the same way as a missing file rather
	 * than as a partial result - see the truncation branch in `scanEvents`
	 * for why a partial pass cannot be trusted downstream.
	 */
	missing: boolean;
}

/**
 * Whether `timestamp` is a well-formed ISO-8601 UTC timestamp - the only
 * shape either log ever writes, verified across 140,000+ event records and
 * 199,000+ hook records.
 *
 * `Date`-parseability alone is not enough, and was this function's first cut:
 * `Date.parse` accepts far looser input than either log ever produces -
 * `"Sep 2 2020"` parses to a real instant and is not `NaN`, but it sorts
 * lexically ABOVE every genuine `2026-…` record and would win
 * `lastByPrefix`'s max exactly the way an unparseable string would. A
 * mixed-offset ISO string (`2026-09-02T10:00:00+02:00`) parses fine too and
 * breaks the same lexical-sort assumption more quietly - every comparison
 * downstream, in this file and in `streams.ts`'s `judge()`, assumes a
 * shared `Z`-suffixed UTC shape sorts the same lexically as it does
 * chronologically. Anything that is not this exact shape is a malformed
 * record, not a real timestamp this module can trust - `unreadable`, not
 * silently kept.
 */
function isValidTimestamp(timestamp: string): boolean {
	return (
		/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(timestamp) &&
		!Number.isNaN(new Date(timestamp).getTime())
	);
}

/**
 * Whether `key` is a real project key - 12 lowercase hex characters, the
 * only shape onlooker's key-hashing scheme ever produces (confirmed: 12
 * distinct such keys across a live 142,855-line event log).
 *
 * Checked here, at the source, rather than in the path-joining code that
 * eventually consumes a project key (`streams.ts`'s `walkKeys`): `key`
 * comes from `payload.project_key`, written by any of sixteen independent
 * shell plugins, and `join(root, key)` normalizes straight out of `root`
 * for a value like `"../busy"` if this field is trusted unchecked. A
 * malformed key must never become a project key in the first place, for
 * every caller downstream - not filtered out later, in one specific
 * caller's own defenses.
 */
function isValidProjectKey(key: string): boolean {
	return /^[0-9a-f]{12}$/.test(key);
}

// Lives with the segment reader now, which is what asks it; kept importable
// from here for the callers and tests that always have.
export { byteAtOffsetIsNewline } from "./log-segments";

/** True when `dir` is `root` itself or sits underneath it. */
function within(dir: unknown, root: string): boolean {
	if (typeof dir !== "string") return false;
	// Strip a trailing separator before comparing: `root + sep` otherwise
	// produces a doubled separator that only the literal string `root`
	// itself can start with. This bites hardest when `root` is a bare "/" -
	// a repository checked out at the filesystem root, which is exactly what
	// `dirname(findUp(cwd, ".git"))` produces there - where every real
	// subdirectory would read as foreign and a live project would be
	// silently reported as having no sessions.
	const stripped = root.endsWith(sep) ? root.slice(0, -sep.length) : root;
	return dir === stripped || dir.startsWith(stripped + sep);
}

export async function scanEvents(opts: {
	root: string | null;
	env?: NodeJS.ProcessEnv;
}): Promise<EventScan> {
	const scan: EventScan = {
		// `Object.create(null)`, not `{}`: an `event_type` prefix of
		// `__proto__` or `constructor` on a plain object literal reads back
		// through `Object.prototype` instead of returning `undefined`, and an
		// assignment through it pollutes every object in the process for the
		// life of the CLI invocation. The event log is untrusted input; the
		// map it drives into must not have a prototype to collide with.
		lastByPrefix: Object.create(null) as Record<string, string>,
		lastByType: Object.create(null) as Record<string, string>,
		projectKeys: [],
		sessionIds: [],
		sessionStarts: Object.create(null) as Record<string, string>,
		unreadable: 0,
		missing: false,
	};

	// The month segments too, not just the live file: a rotation leaves the
	// live file holding only what came after it (see log-segments.ts).
	const parts = logParts(
		join(onlookerDir(opts.env ?? process.env), "logs", "onlooker-events.jsonl"),
	);
	if (parts.length === 0) {
		scan.missing = true;
		return scan;
	}

	const mine = new Set<string>();
	// Buffered rather than joined inline: a `project_key` event can arrive
	// before its own `session.start` (a hook that logs ahead of onlooker's
	// does, in most of this repo's own log), so membership in `mine` is not
	// yet decided when the key is seen. Every key is recorded by session and
	// the join happens once, after the pass, against whichever sessions
	// turned out to be ours.
	const keysBySession = new Map<string, Set<string>>();
	// Earliest `session.start` per session of ours - see
	// `EventScan.sessionStarts`. Kept separate from `mine` rather than
	// replacing it: `mine` is a membership test used on the hot path of the
	// fold, and this is the data behind it.
	const startedAt = new Map<string, string>();
	// Same reasoning as `keysBySession`, for the timestamp maps: whether a
	// record's own session belongs to `mine` is not decided until the pass
	// is done, so the newest timestamp is buffered per session first and
	// folded into `scan.lastByPrefix`/`scan.lastByType` afterward, once,
	// against only the sessions that turned out to be ours. Only used when
	// `opts.root !== null` - when it is `null` there is no scoping to do and
	// both maps are updated directly, machine-wide, exactly as before.
	//
	// Keyed by FULL `event_type`, with the prefix derived at fold time
	// rather than buffered alongside it. One buffer, not two: the prefix is
	// a pure function of the type, so storing both would be storing the same
	// information twice per session.
	const typeBySession = new Map<string, Record<string, string>>();

	// Opens each part lazily, so a part that exists but cannot be opened (a
	// directory, or unreadable) fails inside the loop below, not here.
	const log = readLog(parts);

	// A single line's worth of parsing/tracking, factored out so the final
	// line of the file can be run through it a beat later than every other
	// line - see the buffering loop below for why. `forgiveFailure` mutes
	// `unreadable` for a parse/shape failure without changing anything else:
	// nothing past that point in a failing line has run yet either way.
	const processLine = (line: string, forgiveFailure = false): void => {
		const trimmed = line.trim();
		if (trimmed === "") return;

		let record: Record<string, unknown>;
		try {
			const parsed: unknown = JSON.parse(trimmed);
			if (typeof parsed !== "object" || parsed === null) {
				throw new Error("not an object");
			}
			record = parsed as Record<string, unknown>;
		} catch {
			if (!forgiveFailure) scan.unreadable++;
			return;
		}

		const type = record.event_type;
		const timestamp = record.timestamp;
		if (
			typeof type !== "string" ||
			typeof timestamp !== "string" ||
			!isValidTimestamp(timestamp)
		) {
			if (!forgiveFailure) scan.unreadable++;
			return;
		}

		// ISO-8601 in a fixed zone sorts lexically, so string comparison is
		// the right comparison here and costs no date parsing per record.
		const prefix = type.split(".")[0];

		if (opts.root === null) {
			// No root to scope by, so the caller never asked for scoping at
			// all - both maps stay machine-wide, updated directly.
			if (timestamp > (scan.lastByPrefix[prefix] ?? "")) {
				scan.lastByPrefix[prefix] = timestamp;
			}
			if (timestamp > (scan.lastByType[type] ?? "")) {
				scan.lastByType[type] = timestamp;
			}
			return;
		}

		const payload = (record.payload ?? {}) as Record<string, unknown>;
		const session = record.session_id;
		// A record with no session cannot be attributed to `mine` or
		// excluded from it, so it cannot inform a session-scoped
		// `lastByPrefix` either - excluded here rather than counted
		// machine-wide as a fallback, the same "cannot measure, no clean
		// bill" reasoning `streams.ts`'s `judge()` applies everywhere else.
		if (typeof session !== "string") return;

		let sessionTypes = typeBySession.get(session);
		if (!sessionTypes) {
			sessionTypes = Object.create(null) as Record<string, string>;
			typeBySession.set(session, sessionTypes);
		}
		if (timestamp > (sessionTypes[type] ?? "")) {
			sessionTypes[type] = timestamp;
		}

		if (
			type === "session.start" &&
			within(payload.working_directory, opts.root)
		) {
			mine.add(session);
			const seen = startedAt.get(session);
			if (seen === undefined || timestamp < seen) {
				startedAt.set(session, timestamp);
			}
		}
		if (
			typeof payload.project_key === "string" &&
			isValidProjectKey(payload.project_key)
		) {
			let sessionKeys = keysBySession.get(session);
			if (!sessionKeys) {
				sessionKeys = new Set();
				keysBySession.set(session, sessionKeys);
			}
			sessionKeys.add(payload.project_key);
		}
	};

	try {
		// One line held back rather than processed as it arrives: only once
		// a second line shows up (or the file ends) do we know the held one
		// was not the file's last line. The log is appended continuously,
		// including while this scan runs, so reaching EOF mid-write is a
		// real race - the truly last line is forgiven a parse/shape failure
		// when the byte at the offset THIS read actually reached says its
		// final write never finished (see `byteAtOffsetIsNewline`); every
		// other line, first through second-to-last, is held to the same
		// standard as always.
		let pendingLine: string | null = null;
		for await (const line of log.lines) {
			if (pendingLine !== null) processLine(pendingLine);
			pendingLine = line;
		}
		if (pendingLine !== null) {
			// `tailTorn` checks the byte THIS read actually reached, fixed and
			// already written - not the file's current end, which a
			// concurrent hook can move at any moment between now and whenever
			// this line finishes processing. See `byteAtOffsetIsNewline`'s
			// docstring for why that distinction is the whole fix.
			processLine(pendingLine, log.tailTorn());
		}
	} catch {
		// A segment that is not gzip, or was cut off, fails here the same way.
		// `createReadStream` does not throw synchronously for EISDIR/EACCES -
		// the failure can surface here instead, asynchronously, as the loop's
		// first and only error, and there is no way to tell "never actually
		// opened" apart from "opened, then failed after some lines were read"
		// from inside this catch - so both get the same treatment. Either way
		// the pass cannot be told apart from a complete one by anything
		// downstream: `judge()` would compare a truncated `lastByPrefix`
		// against current output mtimes and report live streams as stopped -
		// a false alarm. Refusing to cry wolf is a design commitment this
		// command makes elsewhere (it is why an unenabled-but-writing stream
		// goes in a footer rather than the fault list), so any failure here
		// reports `missing` and discards the data that would drive a verdict.
		// `lastByType` is discarded for the same reason `lastByPrefix` is: a
		// truncated map would let a caller certify a stream's write signal
		// off evidence this module could not fully read. `projectKeys` and
		// `sessionIds` need no reset - they are only assigned after the loop
		// above, so at this point they are still their initial `[]`.
		// `unreadable` is left alone too - a scan can honestly have seen bad
		// lines before a failure like this one.
		scan.missing = true;
		scan.lastByPrefix = Object.create(null) as Record<string, string>;
		scan.lastByType = Object.create(null) as Record<string, string>;
		return scan;
	}

	scan.sessionIds = [...mine].sort((a, b) => a.localeCompare(b));
	for (const [session, at] of startedAt) scan.sessionStarts[session] = at;
	const keys = new Set<string>();
	// `lastByPrefix`/`lastByType` folded in from the per-session buffer here
	// too, once, against only the sessions that turned out to be `mine` -
	// see `typeBySession`'s own comment. A no-op when `opts.root === null`:
	// `typeBySession` was never populated in that branch, since both maps
	// were already updated directly, machine-wide, inline.
	for (const session of mine) {
		const sessionTypes = typeBySession.get(session);
		if (sessionTypes) {
			for (const type of Object.keys(sessionTypes)) {
				const timestamp = sessionTypes[type];
				if (timestamp > (scan.lastByType[type] ?? "")) {
					scan.lastByType[type] = timestamp;
				}
				const prefix = type.split(".")[0];
				if (timestamp > (scan.lastByPrefix[prefix] ?? "")) {
					scan.lastByPrefix[prefix] = timestamp;
				}
			}
		}
		for (const key of keysBySession.get(session) ?? []) {
			keys.add(key);
		}
	}
	scan.projectKeys = [...keys].sort((a, b) => a.localeCompare(b));
	return scan;
}

/**
 * Where a session started, for project labels alone (ONL-197).
 *
 * One of the two payload reads this module makes (the other is
 * `subordinateOf`), and it does not ride on `EventEnvelope`:
 * `summarizeSessions` must still be unable to see any payload, so the
 * directory goes to a separate callback that only the label code passes. It
 * never leaves the machine. Only the label derived from the repository there
 * is sent, and only after `onlooker project-labels on`.
 */
export interface SessionStart {
	timestamp: string;
	project: string;
	project_basis: "remote" | "root";
	working_directory: string;
}

/**
 * Whether another session or a script started this one, from session.start's
 * payload (ONL-221). ecosystem writes `parent_session_id` and `attended` there
 * since #576, and omits each when it cannot tell.
 *
 * A parent means another session spawned it. `attended: false` with no parent
 * is a `claude -p` from a script or cron: not spawned by a session, and still
 * not a person sitting down. Null when neither field says anything, which is
 * every start written before #576.
 *
 * The second payload read this module makes, under the same rule as the first:
 * the fields themselves never reach `EventEnvelope`. Only this boolean does,
 * through `onSubordinate`, and it leaves the machine as a summary's
 * `subordinate`.
 */
export function subordinateOf(payload: unknown): boolean | null {
	if (typeof payload !== "object" || payload === null) return null;
	const { parent_session_id, attended } = payload as Record<string, unknown>;
	if (typeof parent_session_id === "string" && parent_session_id !== "") {
		return true;
	}
	if (attended === false) return true;
	if (attended === true) return false;
	return null;
}

/**
 * Where a session started and what git said there, for git context alone
 * (ONL-360).
 *
 * The fourth payload read this module makes, under the rule the others
 * follow: none of it reaches `EventEnvelope`, so `summarizeSessions` still
 * cannot see it. It goes to a separate callback that only `sync` passes, and
 * only after `onlooker git-context on`. The directory and the commit never
 * leave the machine; git-context.ts reads the repository there and sends a
 * branch name and counts.
 *
 * `git_branch` is absent on a detached HEAD and outside a repository, and
 * `git_commit` is `rev-parse --short HEAD`: ecosystem's session-tracker.sh.
 */
export interface GitStart {
	session_id: string;
	timestamp: string;
	project: string;
	project_basis: "remote" | "root";
	working_directory: string;
	git_branch?: string;
	git_commit?: string;
	parent_session_id?: string;
}

/** The `GitStart` in one session.start record, or null when it has none. */
function gitStartOf(
	record: Record<string, unknown>,
	basis: "remote" | "root" | undefined,
): GitStart | null {
	const payload = record.payload as Record<string, unknown> | undefined;
	const dir = payload?.working_directory;
	if (typeof record.project !== "string" || !basis || typeof dir !== "string") {
		return null;
	}
	const text = (value: unknown) =>
		typeof value === "string" && value !== "" ? value : undefined;
	const branch = text(payload?.git_branch);
	const commit = text(payload?.git_commit);
	const parent = text(payload?.parent_session_id);
	return {
		session_id: record.session_id as string,
		timestamp: record.timestamp as string,
		project: record.project,
		project_basis: basis,
		working_directory: dir,
		...(branch && { git_branch: branch }),
		...(commit && { git_commit: commit }),
		...(parent && { parent_session_id: parent }),
	};
}

/**
 * A prompt's text, from session.prompt's `payload.input_summary`, for session
 * titles alone (ONL-340).
 *
 * The third payload read this module makes, and the only one that reads what
 * a person typed. It follows the rule the other two do: the text never
 * reaches `EventEnvelope`, so `summarizeSessions` still cannot see it. It
 * goes to a separate callback that only `sync` passes, and only after
 * `onlooker session-titles on`. What leaves the machine is the title
 * title.ts derives from the first prompt, never the text itself.
 */
export type OnPrompt = (sessionId: string, text: string) => void;

/**
 * One plugin run's duration and skip flag, for plugin timing alone
 * (ONL-368).
 *
 * The fifth payload read this module makes, under the rule the others follow:
 * nothing of it reaches `EventEnvelope`, so `summarizeSessions` still cannot
 * see it. It goes to a separate callback that only `sync` passes, and only
 * after `onlooker plugin-timing on`, and only for the run events in
 * plugin-timing.ts's `RUN_EVENTS`. `runOf` reads three fields and hands on a
 * number and a boolean.
 */
export type OnTiming = (sessionId: string, run: TimingRecord) => void;

/**
 * The fields of one tribunal or assayer event, for quality alone (ONL-374).
 *
 * The sixth payload read, under the same rule: nothing of it reaches
 * `EventEnvelope`. It goes to a callback that only `sync` passes, and only
 * after `onlooker quality on`, and only for quality.ts's `QUALITY_EVENTS` and
 * the `THRESHOLD_EVENT` they join to. `qualityOf` reads an allowlist of
 * fields per event, and the task id it keeps is used for that join alone.
 */
export type OnQuality = (sessionId: string, record: QualityRecord) => void;

/**
 * One plugin model call, for overhead alone (ONL-376).
 *
 * The seventh payload read, under the same rule: nothing of it reaches
 * `EventEnvelope`. It goes to a callback that only `sync` passes, and only
 * after `onlooker overhead on`, and only for overhead.ts's `LLM_EVENTS`.
 * `overheadOf` reads the purpose, outcome, model, token counts and turns,
 * and checks each against a fixed list or a range.
 */
export type OnOverhead = (sessionId: string, record: OverheadRecord) => void;

/** What one pass over `logs/onlooker-events.jsonl` found for session reporting. */
export interface EventLogEnvelopes {
	/**
	 * Envelope-only records read from the log - never `payload` - yielded one
	 * at a time rather than collected into an array. `summarizeSessions`
	 * (sessions.ts) drives this directly, so the only thing ever held at once
	 * is its per-session accumulator map, not every envelope in a
	 * ~90MB-and-growing file. See `EventEnvelope`'s own docstring for why
	 * `payload`'s absence is this feature's entire safety story - it holds
	 * here too, one layer below `scanEvents`.
	 */
	envelopes: AsyncIterable<EventEnvelope>;
	/**
	 * `null` when the log could be opened, even if it turns out to hold zero
	 * lines worth summarizing - a real answer, not a failure to look.
	 * Otherwise the one-line reason it could not be, for a caller that has to
	 * word a local problem differently from a refused request. Same
	 * distinction `Collected["kind"]` draws in inventory.ts, and
	 * `scanEvents.missing` draws here.
	 *
	 * A failure discovered only once `envelopes` is actually iterated - the
	 * log opened fine but a read partway through failed - cannot be reported
	 * here, since by then this object has already been returned. It surfaces
	 * instead as a rejection from that iteration; see `streamEnvelopes`.
	 */
	unavailable: string | null;
}

/** The `envelopes` value for a log that could not be opened at all - yields nothing. */
async function* emptyEnvelopes(): AsyncGenerator<EventEnvelope> {}

/**
 * The actual line-by-line read, factored out of `readEventEnvelopes` so nothing
 * in this body runs until a caller actually iterates `envelopes` - an async
 * generator function does not execute past its first `await`/`yield` boundary
 * until `.next()` is called. That laziness is what lets `readEventEnvelopes`
 * return immediately after opening the file, with the streaming read still
 * ahead of it rather than already done.
 *
 * `payload` is never read, except on `session.start`: `working_directory` when
 * a caller passes `onSessionStart` (see `SessionStart`), and
 * `parent_session_id` and `attended` when it passes `onSubordinate` (see
 * `subordinateOf`), and `working_directory`, `git_branch`, `git_commit` and
 * `parent_session_id` when it passes `onGitStart` (see `GitStart`); on
 * `session.prompt`, `input_summary` when it passes `onPrompt` (see
 * `OnPrompt`); on a run event, `duration_ms`, `outcome` and `skip_reason`
 * when it passes `onTiming` (see `OnTiming`); and on a tribunal or assayer
 * event, the fields `qualityOf` allows when it passes `onQuality` (see
 * `OnQuality`); and on an onlooker.llm.* event, the fields `overheadOf`
 * allows when it passes `onOverhead` (see `OnOverhead`). Only `event_type`, `session_id`, `timestamp`,
 * `machine_id`, `plugin`, `plugin_version`, `project` and `project_basis` are
 * pulled off each parsed line - all envelope fields, which is what keeps the
 * payload-safety boundary this projection draws intact. The list is
 * exhaustive on purpose: a field absent from it is a field `summarizeSessions`
 * can never see, however faithfully the emitter writes it, and the fold's own
 * tests cannot catch that because they build envelopes as object literals
 * rather than reading a log.
 *
 * A line that is not valid JSON, or is missing a required field, is skipped
 * rather than aborting the pass: the log is appended by many independent
 * plugins, and one bad writer must not silently end session reporting for
 * good. `timestamp` is held to `isValidTimestamp`, not just `typeof …
 * === "string"` - `summarizeSessions` (sessions.ts) compares `started_at`/
 * `last_at` lexically, the same Z-suffixed-UTC assumption that function's own
 * docstring explains, and a malformed-but-string timestamp would corrupt
 * those comparisons the same way it would `scanEvents`'s `lastByPrefix`.
 */
async function* streamEnvelopes(
	lines: AsyncIterable<string>,
	path: string,
	callbacks: {
		onSessionStart?: (start: SessionStart) => void;
		onSubordinate?: (sessionId: string, subordinate: boolean) => void;
		onPrompt?: OnPrompt;
		onGitStart?: (start: GitStart) => void;
		onTiming?: OnTiming;
		onQuality?: OnQuality;
		onOverhead?: OnOverhead;
	} = {},
): AsyncGenerator<EventEnvelope> {
	try {
		for await (const line of lines) {
			const trimmed = line.trim();
			if (trimmed === "") continue;

			let record: Record<string, unknown>;
			try {
				const parsed: unknown = JSON.parse(trimmed);
				if (typeof parsed !== "object" || parsed === null) continue;
				record = parsed as Record<string, unknown>;
			} catch {
				continue;
			}

			if (
				typeof record.event_type !== "string" ||
				typeof record.session_id !== "string" ||
				typeof record.timestamp !== "string" ||
				!isValidTimestamp(record.timestamp)
			) {
				continue;
			}

			// Narrowed to the two legal values rather than passed through as
			// any string: this is untrusted input from a log many
			// independent writers append to, and `project_basis` is the
			// field a consumer branches on to decide whether a key may be
			// aggregated across machines at all.
			const basis =
				record.project_basis === "remote" || record.project_basis === "root"
					? record.project_basis
					: undefined;

			if (record.event_type === "session.start") {
				const payload = record.payload as Record<string, unknown> | undefined;
				const dir = payload?.working_directory;
				if (
					callbacks.onSessionStart &&
					typeof record.project === "string" &&
					basis &&
					typeof dir === "string"
				) {
					callbacks.onSessionStart({
						timestamp: record.timestamp,
						project: record.project,
						project_basis: basis,
						working_directory: dir,
					});
				}
				if (callbacks.onSubordinate) {
					const subordinate = subordinateOf(payload);
					if (subordinate !== null) {
						callbacks.onSubordinate(record.session_id, subordinate);
					}
				}
				// Guarded on the callback, as for prompts: with git context off
				// these payload fields are never looked at.
				if (callbacks.onGitStart) {
					const start = gitStartOf(record, basis);
					if (start) callbacks.onGitStart(start);
				}
			}

			// Guarded on the callback first, so with titles off the payload
			// of a prompt is never so much as looked at.
			if (callbacks.onPrompt && record.event_type === "session.prompt") {
				const text = (record.payload as Record<string, unknown> | undefined)
					?.input_summary;
				if (typeof text === "string") {
					callbacks.onPrompt(record.session_id, text);
				}
			}

			// The same guard: with timing off, or on any event that isn't a
			// run, the payload isn't looked at.
			if (callbacks.onTiming && RUN_EVENTS.has(record.event_type)) {
				const run = runOf(record.payload);
				if (run) {
					callbacks.onTiming(record.session_id, {
						kind: record.event_type,
						...run,
					});
				}
			}

			// And for quality (ONL-374): with it off, or on any event that
			// isn't tribunal's or assayer's, the payload isn't looked at.
			// assayer.audit.complete can reach both this and timing's read
			// above; each takes only its own fields.
			if (
				callbacks.onQuality &&
				(QUALITY_EVENTS.has(record.event_type) ||
					record.event_type === THRESHOLD_EVENT)
			) {
				const read = qualityOf(record.event_type, record.payload);
				if (read) callbacks.onQuality(record.session_id, read);
			}

			// And for overhead (ONL-376): with it off, or on any event that
			// isn't a plugin's model call, the payload isn't looked at.
			if (callbacks.onOverhead && LLM_EVENTS.has(record.event_type)) {
				const call = overheadOf(
					record.event_type,
					typeof record.plugin === "string" ? record.plugin : undefined,
					record.payload,
				);
				if (call) callbacks.onOverhead(record.session_id, call);
			}

			yield {
				event_type: record.event_type,
				session_id: record.session_id,
				timestamp: record.timestamp,
				machine_id:
					typeof record.machine_id === "string" ? record.machine_id : undefined,
				plugin: typeof record.plugin === "string" ? record.plugin : undefined,
				project:
					typeof record.project === "string" ? record.project : undefined,
				project_basis: basis,
				plugin_version:
					typeof record.plugin_version === "string"
						? record.plugin_version
						: undefined,
			};
		}
	} catch (error) {
		// Same asymmetry `scanEvents` documents: `createReadStream` does not
		// throw synchronously for EISDIR/EACCES, so a failure like that can
		// surface here instead, asynchronously, as the read loop's first and
		// only error. So can a segment that is not gzip or was cut off. Re-thrown with the path attached, worded the same way
		// `readEventEnvelopes`'s own local-problem messages are, so a caller
		// catching this cannot tell it apart from one of those.
		throw new CliError(
			`${path} could not be fully read: ${(error as Error).message}`,
		);
	}
}

/**
 * Open `logs/onlooker-events.jsonl` for a streamed read down to the envelope
 * fields `summarizeSessions` (sessions.ts) needs to fold sessions out of it.
 *
 * Same streaming approach as `scanEvents` above, for the same reason: line by
 * line through `readLog` (log-segments.ts), never `readFileSync`'d whole,
 * because the log is tens of megabytes and growing. Unlike `scanEvents` this hands back the
 * envelopes themselves rather than an aggregate - `summarizeSessions` already
 * owns the folding, and this module must not grow a second way to do it. And
 * unlike a version that collected those envelopes into an array first, this
 * one yields them one at a time: an array of the whole log's envelopes would
 * still be tens of megabytes retained for the run's whole duration, the exact
 * failure mode `readFileSync` would produce, just one step removed from it.
 */
export async function readEventEnvelopes(
	env: NodeJS.ProcessEnv = process.env,
	opts: {
		onSessionStart?: (start: SessionStart) => void;
		onSubordinate?: (sessionId: string, subordinate: boolean) => void;
		onPrompt?: OnPrompt;
		onGitStart?: (start: GitStart) => void;
		onTiming?: OnTiming;
		onQuality?: OnQuality;
		onOverhead?: OnOverhead;
	} = {},
): Promise<EventLogEnvelopes> {
	const path = join(onlookerDir(env), "logs", "onlooker-events.jsonl");

	// The month segments too, not just the live file: a rotation leaves the
	// live file holding only what came after it, and a session that spans one
	// would be summarized from its second half (see log-segments.ts).
	const parts = logParts(path);
	if (parts.length === 0) {
		return {
			envelopes: emptyEnvelopes(),
			unavailable: `${path} does not exist, so no sessions have been logged on this machine yet.`,
		};
	}

	// Each part opens lazily, so one that exists but cannot be opened (a
	// directory, or unreadable) rejects from `envelopes`, as a read that fails
	// partway does.
	return {
		envelopes: streamEnvelopes(readLog(parts).lines, path, opts),
		unavailable: null,
	};
}

/**
 * What one pass over `logs/hook-health.jsonl` found, per hook.
 *
 * Only the 21 hooks that write health records appear here. This file is not a
 * registry of streams and must never be used as one: six plugins that stopped
 * on 2026-08-07 have zero records across all 199,103 entries, so "no failures"
 * would give six dead streams a clean bill.
 */
export interface HookScan {
	/**
	 * Per hook name: how many times it fired past `scanHooks`'s `since`
	 * cutoff, how many of those reported success, and the newest firing seen
	 * at all. A hook absent from this record has no firing in scope, which is
	 * not the same as one that fired zero times - see the scope filter in
	 * `scanHooks`.
	 *
	 * `last` is the live field: it is what `streams.ts` reads as a stream's
	 * sign of life, and it is recorded before the `since` filter, so the
	 * cutoff never moves it.
	 *
	 * `firedSince` and `okSince` no longer decide any verdict - the unified
	 * rule counts opportunities instead - but a write-axis `stopped` detail
	 * prints them: "its hooks fired 73 times since, 71 succeeded" forecloses
	 * the reader's first guess, that the hook was erroring (ONL-70). They are
	 * only as honest as the `since` cutoff the caller passes, which is why
	 * `streams.ts` derives it from the same instant the detail names.
	 */
	hooks: Record<string, { firedSince: number; okSince: number; last: string }>;
	unreadable: number;
	missing: boolean;
	/**
	 * Sessions in which any hook fired at all, sorted — narrowed to
	 * `sessionIds` when that option was given, so it means "sessions of
	 * OURS that ran the hook machinery".
	 *
	 * This is the opportunity denominator. A session absent from this set
	 * asked nothing of any plugin and must not count against one: 240 of
	 * this repo's 246 sessions in the measured window were subagent
	 * sessions running no hooks, including a single block of 91 consecutive
	 * ones over 27 hours. Counting those, every plugin on the machine shows
	 * a longest silent run of exactly 91 - a property of the session stream,
	 * not of any plugin, and one no threshold can be set above while still
	 * catching a real outage. See the design's *The window* section.
	 */
	sessionsWithRecords: string[];
	/**
	 * Per hook name, the sessions THAT hook fired in, sorted - the same
	 * records and the same scoping `sessionsWithRecords` is built from, one
	 * level finer. A hook that never fired in scope is absent, not empty, for
	 * the same reason it gets no `hooks` entry: `undefined` is what "no
	 * evidence of our own" means here.
	 *
	 * The union answers "was this session a chance for ANY plugin to act",
	 * which is the right denominator for asking whether a plugin has gone
	 * silent and the wrong one for asking whether its output should have
	 * moved. Measured: in the six sessions after lineage's ledger last moved,
	 * nobody edited a file, `lineage-post-tool-use` fired in none of them, and
	 * a union denominator charged lineage for all six and called a healthy
	 * stream `STOPPED`. A session in which an entry's own trigger never fired
	 * was never a chance for that entry to write.
	 *
	 * No threshold is folded in: unlike `hooks[…].firedSince`, this counts a
	 * firing on either side of `since`. The caller measures its own window
	 * from its own cutoff (`streams.ts`'s `opportunitiesSince`), and a set
	 * already narrowed by a different one would silently intersect two.
	 */
	sessionsByHook: Record<string, string[]>;
}

export async function scanHooks(opts: {
	/** Hook name to the ISO timestamp its output last moved. Absent means count all. */
	since: Record<string, string>;
	/**
	 * Only firings whose `session_id` is in this set count, when provided -
	 * `scanEvents`'s own `sessionIds`, so a hook's firing count reflects
	 * this repo's own sessions rather than every session on the machine.
	 * Omitted entirely (not an empty array) means no scoping was requested
	 * at all: every firing counts, machine-wide, exactly as before this
	 * option existed - the every-call-site-in-this-file default until a
	 * caller opts in.
	 */
	sessionIds?: readonly string[];
	env?: NodeJS.ProcessEnv;
}): Promise<HookScan> {
	const scan: HookScan = {
		// `Object.create(null)`, not `{}`: same hazard as `lastByPrefix` in
		// `scanEvents` above, and a hook name is exactly as untrusted as an
		// event-type prefix. A hook literally named `__proto__` or
		// `constructor` must not resolve through `Object.prototype`.
		hooks: Object.create(null) as Record<
			string,
			{ firedSince: number; okSince: number; last: string }
		>,
		unreadable: 0,
		missing: false,
		sessionsWithRecords: [],
		// `Object.create(null)` for the same reason `hooks` above gets one:
		// the keys are hook names, and a hook named `__proto__` must not
		// resolve through `Object.prototype` for the caller reading it.
		sessionsByHook: Object.create(null) as Record<string, string[]>,
	};

	// The month segments too: see the same read in `scanEvents`.
	const parts = logParts(
		join(onlookerDir(opts.env ?? process.env), "logs", "hook-health.jsonl"),
	);
	if (parts.length === 0) {
		scan.missing = true;
		return scan;
	}
	const log = readLog(parts);

	// `undefined` means "no scoping requested" (every existing call site in
	// this file); a real array, even an empty one, means "scope to exactly
	// this set" - see `opts.sessionIds`'s own docstring.
	const scoped =
		opts.sessionIds === undefined ? null : new Set(opts.sessionIds);

	// Sessions that demonstrably ran hooks - see
	// `HookScan.sessionsWithRecords`. Populated AFTER the scope filter
	// below, so when scoping was requested this is already the
	// intersection the denominator wants and needs no second pass.
	const ranHooks = new Set<string>();

	// The same sessions, kept per hook - see `HookScan.sessionsByHook`. A
	// `Map` rather than the result object directly, so a read that dies
	// partway leaves the scan's own field empty rather than half-filled; it is
	// folded in after the loop alongside `sessionsWithRecords`.
	const byHook = new Map<string, Set<string>>();

	// See `scanEvents`'s identical `processLine` for why the final line is
	// held back and run through this a beat later than every other line.
	const processLine = (line: string, forgiveFailure = false): void => {
		const trimmed = line.trim();
		if (trimmed === "") return;

		let record: Record<string, unknown>;
		try {
			const parsed: unknown = JSON.parse(trimmed);
			if (typeof parsed !== "object" || parsed === null)
				throw new Error("not an object");
			record = parsed as Record<string, unknown>;
		} catch {
			if (!forgiveFailure) scan.unreadable++;
			return;
		}

		const hook = record.hook;
		const timestamp = record.timestamp;
		if (
			typeof hook !== "string" ||
			typeof timestamp !== "string" ||
			!isValidTimestamp(timestamp)
		) {
			if (!forgiveFailure) scan.unreadable++;
			return;
		}

		// Out-of-scope firings are excluded entirely, not merely uncounted:
		// a hook that only ever fired in other sessions never gets a
		// `scan.hooks[hook]` entry at all, so it reads to a caller exactly
		// like a hook with no records - `undefined`, not `{ firedSince: 0,
		// ... }` - which is what "we have no evidence of OUR OWN activity"
		// actually means. A record with no `session_id` cannot be
		// attributed to `scoped` either way, so it is excluded the same as
		// one that is attributable but not ours - the reviewer's
		// reproduction (a single unrelated session's firing) is exactly
		// this shape, just attributable.
		const session = record.session_id;
		if (scoped !== null) {
			if (typeof session !== "string" || !scoped.has(session)) return;
		}
		// An unattributable firing proves a hook ran but not WHERE, so it
		// cannot make any session an opportunity - excluded here even on the
		// unscoped path, where it is still counted as a firing above.
		//
		// Both sets are recorded BEFORE the `since` filter below: a firing
		// that predates the threshold is still a firing, and neither set is
		// about the threshold. See `HookScan.sessionsByHook`.
		if (typeof session === "string") {
			ranHooks.add(session);
			let sessions = byHook.get(hook);
			if (!sessions) {
				sessions = new Set();
				byHook.set(hook, sessions);
			}
			sessions.add(session);
		}

		if (!scan.hooks[hook])
			scan.hooks[hook] = { firedSince: 0, okSince: 0, last: "" };
		const entry = scan.hooks[hook];
		if (timestamp > entry.last) entry.last = timestamp;

		// No threshold means nothing downstream to lag behind, so every
		// firing counts. Defaulting the other way would zero out every
		// stream whose table entry has no output path. `since` is a plain
		// object supplied by the caller, not one of ours to make
		// prototype-free - `since[hook]` for `hook === "__proto__"` would
		// resolve to `Object.prototype` instead of `undefined`, so
		// existence is decided with `hasOwn` rather than a truthy/
		// not-undefined check on the lookup itself.
		//
		// Parsed epoch milliseconds, not a lexical string compare:
		// `since[hook]` comes from `mtimeToIso` (`Date#toISOString()`,
		// always millisecond precision), but this log writes second
		// precision - lexically `"…:45Z"` sorts ABOVE `"…:45.123Z"`
		// (`'Z'` is 0x5A, `'.'` is 0x2E), so the hook run that produced
		// the output, or any run in the same second, would count as
		// "since" under a string compare even when it fired at or
		// before the output's own mtime - a systematic +1 on
		// `firedSince` against a threshold of 5. Both sides are
		// guaranteed to parse by this point: `timestamp` by
		// `isValidTimestamp` above, `since[hook]` by construction in
		// `streams.ts`.
		if (
			Object.hasOwn(opts.since, hook) &&
			new Date(timestamp).getTime() <= new Date(opts.since[hook]).getTime()
		)
			return;

		entry.firedSince++;
		if (record.status === "success") entry.okSince++;
	};

	try {
		// See `scanEvents` for why one line is held back rather than
		// processed inline - the log is appended continuously here too, so
		// the same mid-write race applies.
		let pendingLine: string | null = null;
		for await (const line of log.lines) {
			if (pendingLine !== null) processLine(pendingLine);
			pendingLine = line;
		}
		if (pendingLine !== null) {
			// See `scanEvents` for why this reads the offset the stream
			// itself actually reached, not the file's current end.
			processLine(pendingLine, log.tailTorn());
		}
	} catch {
		// Same asymmetry as scanEvents: createReadStream does not throw
		// synchronously for EISDIR/EACCES, so the failure can surface here
		// instead, asynchronously, as the loop's first and only error, and
		// there is no way to tell "never actually opened" apart from
		// "opened, then failed after some lines were read" from inside this
		// catch. Unlike scanEvents there is no derived verdict here to
		// mistakenly trust either way - firedSince/okSince/last are just
		// undercounts of a scan that did not finish, so any failure here
		// reports `missing` and discards them rather than handing a caller a
		// table that looks complete but is not. `sessionsWithRecords` and
		// `sessionsByHook` need no reset for the same reason `scanEvents`'s
		// `sessionIds` does not: both are assigned only after the loop above
		// completes, past this catch, so a failure here leaves them at their
		// empty initial values.
		scan.missing = true;
		scan.hooks = Object.create(null) as Record<
			string,
			{ firedSince: number; okSince: number; last: string }
		>;
		return scan;
	}

	scan.sessionsWithRecords = [...ranHooks].sort((a, b) => a.localeCompare(b));
	for (const [hook, sessions] of byHook) {
		scan.sessionsByHook[hook] = [...sessions].sort((a, b) =>
			a.localeCompare(b),
		);
	}
	return scan;
}
