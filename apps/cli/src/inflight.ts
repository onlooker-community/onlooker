import { execFileSync } from "node:child_process";
import { basename, join } from "node:path";
import { onlookerDir } from "./config";
import { type LogPart, logParts, readLog } from "./log-segments";

/**
 * Which Claude Code sessions on this machine are still running (ONL-322).
 *
 * Not a time window. Measured 2026-12-04 over 30 days of this machine's logs:
 * sessions that later ended normally went quiet for 4h at the median and 21h
 * at p75 before their next event. A 1h window would have called 66% of them
 * dead while they were open, and a 12h window still 42%. So liveness is asked
 * of the process instead. hook-health records each session's `host_pid`, and
 * a session is live when:
 *
 * - it never ended (no SessionEnd hook, no `session.end` event);
 * - its newest pid is a running `claude` process;
 * - that process started no later than the session's first hook on it, so a
 *   pid the OS reused for something newer does not count;
 * - no later session took that process, as `/clear` does, often without a
 *   SessionEnd for the old id (4 of 6 in the measured month).
 *
 * How long a session has been quiet is reported, never used to decide.
 *
 * Everything here stays on the machine. It reads payload fields the session
 * summaries never may (`working_directory`, `git_branch`), which is why it is
 * its own module rather than a reader in `eventlog.ts`.
 */

/**
 * Run a command and return its stdout, or null on any failure.
 *
 * Null, never a throw: every caller treats "could not ask" as an answer to
 * report, and a missing `gh` or `bd` must not cost the rest of the check.
 */
export type Exec = (cmd: string, args: string[], cwd?: string) => string | null;

export const execQuiet: Exec = (cmd, args, cwd) => {
	try {
		return execFileSync(cmd, args, {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			// `ps -o lstart` prints in the locale's words; C is what the parser reads.
			env: { ...process.env, LC_ALL: "C" },
			// `gh` goes to the network. A check that hangs is worse than one that
			// says it could not ask.
			timeout: 15_000,
		});
	} catch {
		return null;
	}
};

export interface Process {
	pid: number;
	ppid: number;
	/** Epoch ms, to the second `ps` prints. */
	startedAt: number;
	/** Named exactly `claude`: the CLI. The desktop app's processes are `Claude`. */
	claude: boolean;
}

const PS_LINE =
	/^\s*(\d+)\s+(\d+)\s+(\w{3} \w{3}\s+\d+ \d\d:\d\d:\d\d \d{4})\s+(.+?)\s*$/;

/** Parse `ps -axo pid=,ppid=,lstart=,comm=`. Lines it cannot read are skipped. */
export function parseProcesses(out: string): Map<number, Process> {
	const procs = new Map<number, Process>();
	for (const line of out.split("\n")) {
		const match = PS_LINE.exec(line);
		if (!match) continue;
		// `lstart` is local time with no zone, which is how `Date` reads it.
		const startedAt = new Date(match[3].replace(/\s+/g, " ")).getTime();
		if (Number.isNaN(startedAt)) continue;
		const pid = Number(match[1]);
		procs.set(pid, {
			pid,
			ppid: Number(match[2]),
			startedAt,
			claude: basename(match[4]) === "claude",
		});
	}
	return procs;
}

/** One session's sign of life on one process, from hook-health. */
export interface HookRow {
	session: string;
	pid: number;
	at: string;
	/** A SessionEnd hook fired for this session. */
	ended: boolean;
}

export interface LiveSession {
	session: string;
	pid: number;
	/** The newest hook firing seen for it. */
	lastHookAt: string;
}

export function liveSessions(
	rows: readonly HookRow[],
	procs: ReadonlyMap<number, Process>,
): LiveSession[] {
	interface Fold {
		ended: boolean;
		last: string;
		/** pid to the first and last firing on it. */
		pids: Map<number, { first: string; last: string }>;
	}
	const sessions = new Map<string, Fold>();
	for (const row of rows) {
		let fold = sessions.get(row.session);
		if (!fold) {
			fold = { ended: false, last: row.at, pids: new Map() };
			sessions.set(row.session, fold);
		}
		if (row.ended) fold.ended = true;
		if (Date.parse(row.at) > Date.parse(fold.last)) fold.last = row.at;
		const span = fold.pids.get(row.pid);
		if (!span) fold.pids.set(row.pid, { first: row.at, last: row.at });
		else {
			if (Date.parse(row.at) < Date.parse(span.first)) span.first = row.at;
			if (Date.parse(row.at) > Date.parse(span.last)) span.last = row.at;
		}
	}

	// Each session's newest process, and the newest session on each process.
	const newestPid = new Map<string, { pid: number; first: string }>();
	for (const [session, fold] of sessions) {
		let best: { pid: number; first: string; last: string } | null = null;
		for (const [pid, span] of fold.pids) {
			if (!best || Date.parse(span.last) > Date.parse(best.last))
				best = { pid, ...span };
		}
		if (best) newestPid.set(session, { pid: best.pid, first: best.first });
	}
	const holder = new Map<number, { session: string; first: string }>();
	for (const [session, { pid, first }] of newestPid) {
		const current = holder.get(pid);
		if (!current || Date.parse(first) > Date.parse(current.first))
			holder.set(pid, { session, first });
	}

	const live: LiveSession[] = [];
	for (const [session, fold] of sessions) {
		const newest = newestPid.get(session);
		if (!newest || fold.ended) continue;
		const proc = procs.get(newest.pid);
		if (!proc?.claude) continue;
		// hook-health writes whole seconds, and so does `ps`.
		if (proc.startedAt > Date.parse(newest.first) + 1000) continue;
		if (holder.get(newest.pid)?.session !== session) continue;
		live.push({ session, pid: newest.pid, lastHookAt: fold.last });
	}
	return live.sort((a, b) => a.session.localeCompare(b.session));
}

/**
 * Read a log line by line, parsing only the lines `keep` lets through. The
 * month segments too: a running session can predate the last rotation, and
 * the lines that place it are then in one (see log-segments.ts).
 */
async function eachRecord(
	parts: readonly LogPart[],
	keep: (line: string) => boolean,
	visit: (record: Record<string, unknown>) => void,
): Promise<void> {
	for await (const line of readLog(parts).lines) {
		// Both logs run to hundreds of megabytes. A substring test first keeps
		// the parse to the few lines about a running process or session.
		if (!keep(line)) continue;
		try {
			const parsed: unknown = JSON.parse(line);
			if (typeof parsed === "object" && parsed !== null)
				visit(parsed as Record<string, unknown>);
		} catch {
			// A torn last line from a writer mid-append, or a corrupt one. Neither
			// says anything about liveness.
		}
	}
}

/**
 * hook-health rows for the given processes. Null when the log is missing,
 * which is not the same answer as "no rows": it means nothing could be asked.
 */
export async function readHookRows(
	env: NodeJS.ProcessEnv,
	pids: readonly number[],
): Promise<{ rows: HookRow[] } | { missing: string }> {
	const path = join(onlookerDir(env), "logs", "hook-health.jsonl");
	const parts = logParts(path);
	if (parts.length === 0) return { missing: path };
	// Followed by a non-digit, so pid 100 does not pull in pid 1001's rows.
	const needle = new RegExp(`"host_pid":(?:${pids.join("|")})(?!\\d)`);
	const rows: HookRow[] = [];
	if (pids.length === 0) return { rows };
	try {
		await eachRecord(
			parts,
			(line) => needle.test(line),
			(record) => {
				const { session_id, host_pid, timestamp, hook_event } = record;
				if (
					typeof session_id !== "string" ||
					typeof host_pid !== "number" ||
					typeof timestamp !== "string" ||
					Number.isNaN(Date.parse(timestamp))
				)
					return;
				rows.push({
					session: session_id,
					pid: host_pid,
					at: timestamp,
					ended: hook_event === "SessionEnd",
				});
			},
		);
	} catch {
		return { missing: path };
	}
	return { rows };
}

/** Where a session works, from its own events. */
export interface SessionPlace {
	/**
	 * The directory its newest event names. Not session.start's: a session
	 * often starts in the main checkout and moves to a worktree it makes.
	 *
	 * No branch. session.start records one, and it goes stale: on 2026-12-04
	 * the one live session's recorded branch was one it had left three days
	 * earlier. The check asks git for the branch checked out there now.
	 */
	workingDirectory: string | null;
	lastEventAt: string | null;
	/** A `session.end` arrived, though no SessionEnd hook was recorded. */
	ended: boolean;
}

export async function readSessionPlaces(
	env: NodeJS.ProcessEnv,
	sessions: readonly string[],
): Promise<Map<string, SessionPlace> | null> {
	const path = join(onlookerDir(env), "logs", "onlooker-events.jsonl");
	const places = new Map<string, SessionPlace>(
		sessions.map((s) => [
			s,
			{ workingDirectory: null, lastEventAt: null, ended: false },
		]),
	);
	if (sessions.length === 0) return places;
	const parts = logParts(path);
	if (parts.length === 0) return null;
	try {
		await eachRecord(
			parts,
			(line) => sessions.some((s) => line.includes(s)),
			(record) => {
				const session = record.session_id;
				if (typeof session !== "string") return;
				const place = places.get(session);
				const at = record.timestamp;
				if (!place || typeof at !== "string") return;
				// The log is appended in order, so the newest line wins. Compared
				// anyway: two writers can interleave by a few milliseconds.
				const newer =
					place.lastEventAt === null ||
					Date.parse(at) >= Date.parse(place.lastEventAt);
				if (newer) place.lastEventAt = at;
				const payload = record.payload as Record<string, unknown> | null;
				if (record.event_type === "session.end") place.ended = true;
				if (typeof payload !== "object" || payload === null) return;
				if (newer && typeof payload.working_directory === "string")
					place.workingDirectory = payload.working_directory;
			},
		);
	} catch {
		return null;
	}
	return places;
}
