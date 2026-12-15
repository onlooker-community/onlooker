import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import type { GitStart } from "./eventlog";
import type { EventEnvelope } from "./sessions";

/**
 * A session's branch and commit counts, worked out from the repository's own
 * history when `sync` runs (ONL-360).
 *
 * Not read at session end, because nothing of this CLI runs then: ecosystem's
 * session.end carries no git state (ONL-361), and `sync` may run days later.
 * By then the branch has usually been deleted and the worktree may be gone, so
 * the branch itself can't say where it was. The working tree's own HEAD
 * reflog can: it records every move of HEAD with its time, survives the
 * branch's deletion, and is per worktree. HEAD's value at the session's end
 * time is the end head; the `checkout` entries between start and end say
 * which branch that was.
 *
 * What it cannot say is whether anything was uncommitted, or pushed, at that
 * moment, so neither is sent. And a reflog is local and time-limited (90 days
 * by default): a session whose working tree is gone, or whose entries have
 * expired, gets no git data at all rather than a guess.
 *
 * Only a branch name, counts and a 12-hex head prefix leave the machine. The
 * directory, the commits and every reflog message stay here, and none of them
 * is ever put in an error or a note.
 */

/** One git call's limit, as in project-key.ts. */
const TIMEOUT_MS = 5000;

/**
 * How long a session with no session.end may go quiet before its last event
 * is taken as its end. Less than this and it may still be running, so it gets
 * nothing yet; a later sync sees it again.
 */
export const RUNNING_GRACE_MS = 30 * 60 * 1000;

/** Commits on main since the branch point that the squash check will read. */
export const MAX_PATCH_SCAN = 1000;

/** Branches whose status one sync checks, newest first. */
export const MAX_STATUS_BRANCHES = 100;

/**
 * A branch name this CLI sends. Git allows more; a name outside this is sent
 * as no git data rather than cut or escaped. The API's BRANCH_PATTERN;
 * scripts/source-guards.test.sh keeps the two identical.
 */
export const BRANCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/+#@,=-]{0,199}$/;

/** The API's MAX_GIT_COUNT, kept identical the same way. */
export const MAX_GIT_COUNT = 1_000_000;

export type BranchState = "merged" | "open" | "deleted" | "unknown" | "default";

/** What one session sends as `git`. */
export interface SessionGit {
	/** The project key of session.start, which counts_by_project holds. */
	project: string;
	/** Never null from this CLI; the field allows it for branch-names off. */
	branch: string | null;
	/**
	 * First-parent commits from the start head to the end head. Null when
	 * that isn't this session's alone or isn't a straight line: another
	 * session overlapped in the same working tree, the branch changed, the
	 * history was rewritten, or the session was started by another session.
	 */
	commits_during: number | null;
	/** Commits on the end head that the default branch didn't have then. */
	ahead_of_default: number | null;
	/** The end head's first 12 hex, only to match merges. Never shown. */
	head: string;
}

/** What one sync sends about one branch, per (project, branch). */
export interface BranchStatus {
	project: string;
	basis: "remote" | "root";
	branch: string;
	state: BranchState;
	/** When main first had it, from commit dates; null unless merged. */
	merged_at: string | null;
	checked_at: string;
}

// ---------------------------------------------------------------------------
// Running git
// ---------------------------------------------------------------------------

/** Git is not on PATH; nothing here can be answered. */
export class NoGit extends Error {}

/**
 * Git's stdout, or null when git said no. Same rules as project-key.ts:
 * argument arrays, no shell, a timeout and `-C <dir>`. The environment is
 * smaller still, built rather than inherited: nothing like GIT_DIR can point
 * a call at another repository, and no prompt or optional lock can happen.
 */
export type Git = (args: string[], input?: string) => string | null;

function gitEnv(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {
		LC_ALL: "C",
		GIT_TERMINAL_PROMPT: "0",
		GIT_OPTIONAL_LOCKS: "0",
	};
	for (const name of [
		"PATH",
		"HOME",
		"GIT_CONFIG_GLOBAL",
		"GIT_CONFIG_NOSYSTEM",
	]) {
		if (process.env[name] !== undefined) env[name] = process.env[name];
	}
	return env;
}

export function gitIn(dir: string): Git {
	const env = gitEnv();
	return (args, input) => {
		try {
			return execFileSync("git", ["-C", dir, ...args], {
				encoding: "utf8",
				env,
				input,
				stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"],
				timeout: TIMEOUT_MS,
				maxBuffer: 64 * 1024 * 1024,
			});
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new NoGit();
			return null;
		}
	};
}

// ---------------------------------------------------------------------------
// Reading the reflog (pure)
// ---------------------------------------------------------------------------

export interface ReflogEntry {
	/** The ref's value after this entry. */
	hash: string;
	/** Unix seconds. */
	at: number;
	subject: string;
}

/** The format `readReflog` asks for: hash, selector, subject. */
export const REFLOG_FORMAT = "%H%x09%gd%x09%gs";

/**
 * `git reflog show --date=unix --format=REFLOG_FORMAT <ref>`, oldest first.
 * A line that isn't that shape is skipped.
 *
 * Git prints newest first, and a rebase writes its start, picks and finish
 * within one second, so the lines are reversed before the (stable) sort by
 * time: sorting alone would keep same-second entries newest first.
 */
export function parseReflog(text: string): ReflogEntry[] {
	const entries: ReflogEntry[] = [];
	for (const line of text.split("\n").reverse()) {
		const [hash, selector, ...rest] = line.split("\t");
		const at = /@\{(\d+)\}$/.exec(selector ?? "");
		if (!hash || !/^[0-9a-f]{40,64}$/.test(hash) || !at) continue;
		entries.push({ hash, at: Number(at[1]), subject: rest.join("\t") });
	}
	return entries.sort((a, b) => a.at - b.at);
}

/**
 * The ref's value at `at`: the newest entry at or before it. Null when the
 * reflog doesn't reach back that far, which is what an expired one looks
 * like, and is never answered with the oldest value instead.
 */
export function valueAt(entries: ReflogEntry[], at: number): string | null {
	let value: string | null = null;
	for (const entry of entries) {
		if (entry.at > at) break;
		value = entry.hash;
	}
	return value;
}

const CHECKOUT = /^checkout: moving from .+ to (.+)$/;
const REBASE_START = /^rebase( -i)? \(start\)/;
const REBASE_END =
	/^rebase( -i)? \((finish|abort)\): returning to refs\/heads\/(.+)$/;

/**
 * Which branch HEAD was on at the end of (start, end], from the branch at the
 * start and the HEAD reflog entries in between.
 *
 * `branch` is null when HEAD ended detached or mid-rebase, or on something
 * this can't take for a branch. One detach it can't see: `git checkout
 * --detach main` logs the same line as switching to main, so it reads as
 * main. `switched` is true when any checkout
 * happened in the window, back to the same branch included: commits then
 * can't be counted as a straight line.
 */
export function branchAtEnd(
	entries: ReflogEntry[],
	start: number,
	end: number,
	startBranch: string,
): { branch: string | null; switched: boolean } {
	let branch: string | null = startBranch;
	let switched = false;
	let rebasing = false;
	for (const entry of entries) {
		if (entry.at <= start || entry.at > end) continue;
		const finished = REBASE_END.exec(entry.subject);
		if (finished) {
			branch = finished[3];
			rebasing = false;
			continue;
		}
		if (REBASE_START.test(entry.subject)) {
			rebasing = true;
			continue;
		}
		const moved = CHECKOUT.exec(entry.subject);
		if (moved && !rebasing) {
			switched = true;
			branch = moved[1];
		}
	}
	return { branch: rebasing ? null : branch, switched };
}

/** Whether a name a checkout moved to can be taken for a sendable branch. */
export function looksLikeBranch(name: string): boolean {
	return (
		BRANCH_PATTERN.test(name) &&
		name !== "HEAD" &&
		!/^[0-9a-f]{7,64}$/.test(name)
	);
}

// ---------------------------------------------------------------------------
// One repository, as seen from one directory
// ---------------------------------------------------------------------------

interface DefaultBranch {
	name: string;
	/** refs/remotes/origin/<name> when it exists, else refs/heads/<name>. */
	ref: string;
	/** Every ref the default goes by here, remote first. */
	refs: string[];
}

function hasRef(git: Git, ref: string): boolean {
	return git(["show-ref", "--verify", "--quiet", ref]) !== null;
}

/**
 * The default branch without the network: origin/HEAD, then
 * init.defaultBranch, then main, then master, each only if this repository
 * has it. Null when none is here, which is no git data, not a guess.
 */
export function defaultBranch(git: Git): DefaultBranch | null {
	const candidates: string[] = [];
	const originHead = git(["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]);
	const fromOrigin = originHead?.trim().replace(/^refs\/remotes\/origin\//, "");
	if (fromOrigin && fromOrigin !== originHead?.trim())
		candidates.push(fromOrigin);
	const configured = git(["config", "--get", "init.defaultBranch"])?.trim();
	if (configured) candidates.push(configured);
	candidates.push("main", "master");

	for (const name of candidates) {
		const refs = [`refs/remotes/origin/${name}`, `refs/heads/${name}`].filter(
			(ref) => hasRef(git, ref),
		);
		if (refs.length > 0) return { name, ref: refs[0], refs };
	}
	return null;
}

function readReflog(git: Git, ref: string): ReflogEntry[] {
	const text = git([
		"reflog",
		"show",
		"--date=unix",
		`--format=${REFLOG_FORMAT}`,
		ref,
	]);
	return text === null ? [] : parseReflog(text);
}

function count(git: Git, range: string, firstParent = false): number | null {
	const text = git([
		"rev-list",
		"--count",
		...(firstParent ? ["--first-parent"] : []),
		range,
	]);
	const n = text === null ? Number.NaN : Number(text.trim());
	return Number.isSafeInteger(n) && n >= 0 && n <= MAX_GIT_COUNT ? n : null;
}

function isAncestor(git: Git, a: string, b: string): boolean {
	return git(["merge-base", "--is-ancestor", a, b]) !== null;
}

/** One working directory's repository, read once per sync. */
class Repo {
	readonly git: Git;
	/** The worktree's own git dir: sessions here share one HEAD. */
	readonly key: string;
	private headLog: ReflogEntry[] | undefined;
	private defaultResolved = false;
	private defaultValue: DefaultBranch | null = null;
	private defaultLog: ReflogEntry[] | undefined;

	private constructor(git: Git, key: string) {
		this.git = git;
		this.key = key;
	}

	static open(dir: string, gitFor: (dir: string) => Git): Repo | null {
		if (!existsSync(dir)) return null;
		const git = gitFor(dir);
		const key = git(["rev-parse", "--absolute-git-dir"])?.trim();
		return key ? new Repo(git, key) : null;
	}

	head(): ReflogEntry[] {
		this.headLog ??= readReflog(this.git, "HEAD");
		return this.headLog;
	}

	defaultBranch(): DefaultBranch | null {
		if (!this.defaultResolved) {
			this.defaultValue = defaultBranch(this.git);
			this.defaultResolved = true;
		}
		return this.defaultValue;
	}

	defaultHistory(): ReflogEntry[] {
		const def = this.defaultBranch();
		this.defaultLog ??= def ? readReflog(this.git, def.ref) : [];
		return this.defaultLog;
	}
}

// ---------------------------------------------------------------------------
// Collecting sessions from the event log
// ---------------------------------------------------------------------------

interface Tracked {
	start: GitStart;
	endedAt: string | null;
	lastAt: string;
}

/**
 * What `sync`'s one pass over the log knows about every session's start and
 * end, filled from `readEventEnvelopes`'s `onGitStart` and from the envelopes
 * themselves. Every session, not only the reported ones: whether another
 * session overlapped one in its working tree depends on all of them.
 */
export class GitCollector {
	private readonly starts = new Map<string, GitStart>();
	private readonly ended = new Map<string, string>();
	private readonly last = new Map<string, string>();

	/** The earliest start wins: a resumed session logs a second one. */
	start(start: GitStart): void {
		const seen = this.starts.get(start.session_id);
		if (!seen || start.timestamp < seen.timestamp) {
			this.starts.set(start.session_id, start);
		}
	}

	observe(event: EventEnvelope): void {
		const id = event.session_id;
		if (event.timestamp > (this.last.get(id) ?? "")) {
			this.last.set(id, event.timestamp);
		}
		if (
			event.event_type === "session.end" &&
			event.timestamp > (this.ended.get(id) ?? "")
		) {
			this.ended.set(id, event.timestamp);
		}
	}

	tracked(): Map<string, Tracked> {
		const out = new Map<string, Tracked>();
		for (const [id, start] of this.starts) {
			out.set(id, {
				start,
				endedAt: this.ended.get(id) ?? null,
				lastAt: this.last.get(id) ?? start.timestamp,
			});
		}
		return out;
	}
}

/** Passes the envelopes through, letting `collector` see each one. */
export async function* observed(
	envelopes: AsyncIterable<EventEnvelope>,
	collector: GitCollector,
): AsyncGenerator<EventEnvelope> {
	for await (const event of envelopes) {
		collector.observe(event);
		yield event;
	}
}

// ---------------------------------------------------------------------------
// Resolving
// ---------------------------------------------------------------------------

const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);

interface Resolved {
	id: string;
	tracked: Tracked;
	repo: Repo;
	end: number;
	branch: string;
	switched: boolean;
	head: string;
	/** HEAD at the start, from the reflog, when it matches session.start's. */
	startHead: string | null;
}

/** When a session ended, or null while it may still be running. */
function endOf(tracked: Tracked, now: Date): string | null {
	if (tracked.endedAt) return tracked.endedAt;
	return now.getTime() - Date.parse(tracked.lastAt) < RUNNING_GRACE_MS
		? null
		: tracked.lastAt;
}

/**
 * The branch and end head of one session, or null for no git data: no branch
 * at the start (detached, or no repository), no project key, the working
 * tree gone, a reflog that doesn't reach back to the start, no default
 * branch, a session that may still be running, or a branch this won't send.
 */
function resolveOne(
	id: string,
	tracked: Tracked,
	now: Date,
	openRepo: (dir: string) => Repo | null,
): Resolved | null {
	const { start } = tracked;
	if (!start.git_branch || !BRANCH_PATTERN.test(start.git_branch)) return null;
	const endIso = endOf(tracked, now);
	if (endIso === null) return null;

	const repo = openRepo(start.working_directory);
	if (!repo?.defaultBranch()) return null;

	const startAt = seconds(start.timestamp);
	const end = seconds(endIso);
	const log = repo.head();
	// The reflog must reach back to the start, or the window can't be read.
	if (log.length === 0 || log[0].at > startAt) return null;

	const head = valueAt(log, end);
	if (!head) return null;
	const { branch, switched } = branchAtEnd(log, startAt, end, start.git_branch);
	if (branch === null || !looksLikeBranch(branch)) return null;
	if (
		switched &&
		(hasRef(repo.git, `refs/remotes/${branch}`) ||
			hasRef(repo.git, `refs/tags/${branch}`))
	) {
		// A checkout of origin/x or a tag is a detached HEAD.
		return null;
	}

	const atStart = valueAt(log, startAt);
	const startHead =
		atStart && start.git_commit && atStart.startsWith(start.git_commit)
			? atStart
			: null;

	return { id, tracked, repo, end, branch, switched, head, startHead };
}

/**
 * Whether another session ran in the same working tree at any point of this
 * one. A session's own subordinates — the full descendant subtree reachable
 * via parent_session_id — don't count: their commits are part of its work.
 * Guards against cycles: a session already in the set is not enqueued again.
 */
function overlapped(
	session: Resolved,
	all: Map<string, Tracked>,
	keyOf: (dir: string) => string | null,
	now: Date,
): boolean {
	// Walk the parent_session_id chain to collect every descendant.
	const descendants = new Set<string>();
	const queue = [session.id];
	while (queue.length > 0) {
		const parent = queue.pop() as string;
		for (const [id, tracked] of all) {
			if (tracked.start.parent_session_id === parent && !descendants.has(id)) {
				descendants.add(id);
				queue.push(id);
			}
		}
	}
	const from = Date.parse(session.tracked.start.timestamp);
	const to = session.end * 1000;
	for (const [id, other] of all) {
		if (id === session.id) continue;
		if (descendants.has(id)) continue;
		if (keyOf(other.start.working_directory) !== session.repo.key) continue;
		const otherFrom = Date.parse(other.start.timestamp);
		const otherTo = Date.parse(
			other.endedAt ?? endOf(other, now) ?? now.toISOString(),
		);
		if (otherFrom <= to && from <= otherTo) return true;
	}
	return false;
}

/** The counts for one resolved session. */
function countsFor(
	session: Resolved,
	all: Map<string, Tracked>,
	keyOf: (dir: string) => string | null,
	now: Date,
): Pick<SessionGit, "commits_during" | "ahead_of_default"> {
	const { git } = session.repo;
	const atEnd = valueAt(session.repo.defaultHistory(), session.end);
	const ahead_of_default = atEnd
		? count(git, `${atEnd}..${session.head}`)
		: null;

	const straight =
		session.startHead !== null &&
		!session.switched &&
		!session.tracked.start.parent_session_id &&
		isAncestor(git, session.startHead, session.head) &&
		!overlapped(session, all, keyOf, now);
	const commits_during = straight
		? count(git, `${session.startHead}..${session.head}`, true)
		: null;
	return { commits_during, ahead_of_default };
}

/** "2026-12-15T10:00:00.000Z" from unix seconds. */
const isoOf = (at: number) => new Date(at * 1000).toISOString();

function patchIds(git: Git, args: string[]): Map<string, string> | null {
	const patches = git(args);
	if (patches === null) return null;
	const ids = git(["patch-id", "--stable"], patches);
	if (ids === null) return null;
	const out = new Map<string, string>();
	for (const line of ids.split("\n")) {
		const [id, commit] = line.trim().split(" ");
		if (id && commit) out.set(id, commit);
	}
	return out;
}

function commitTime(git: Git, commit: string): number | null {
	const at = Number(git(["log", "-1", "--format=%ct", commit])?.trim());
	return Number.isSafeInteger(at) && at > 0 ? at : null;
}

/**
 * Whether a branch's last commit has reached the default branch, as this
 * repository sees it now.
 *
 * Merged when the head is an ancestor of the default (a merge or a
 * fast-forward), or when its changes are on the default under other commits:
 * every one of its commits by patch id (a rebase merge), or all of them as one
 * diff (a squash merge). A squash whose changes were edited while merging
 * isn't recognized, and reads open, or deleted once the branch is gone.
 * Unknown whenever the repository can't be asked.
 */
export function branchState(
	git: Git,
	branch: string,
	head: string,
): { state: BranchState; merged_at: string | null } {
	const unknown = { state: "unknown" as const, merged_at: null };
	const def = defaultBranch(git);
	if (!def) return unknown;
	if (branch === def.name) return { state: "default", merged_at: null };
	const full = git([
		"rev-parse",
		"--verify",
		"--quiet",
		`${head}^{commit}`,
	])?.trim();
	if (!full) return unknown;

	for (const ref of def.refs) {
		if (!isAncestor(git, full, ref)) continue;
		// The first commit on the default's first-parent line that holds it.
		const after = git([
			"log",
			"--first-parent",
			"--ancestry-path",
			"--reverse",
			"--format=%ct",
			`${full}..${ref}`,
		]);
		const at = Number(after?.split("\n")[0]) || commitTime(git, full);
		return { state: "merged", merged_at: at ? isoOf(at) : null };
	}

	const base = git(["merge-base", def.ref, full])?.trim();
	if (!base) return unknown;
	const onMain = count(git, `${base}..${def.ref}`);
	if (onMain === null || onMain > MAX_PATCH_SCAN) return unknown;

	const main = patchIds(git, [
		"log",
		"-p",
		"--no-merges",
		"--format=commit %H",
		`${base}..${def.ref}`,
	]);
	const own = patchIds(git, [
		"log",
		"-p",
		"--no-merges",
		"--format=commit %H",
		`${base}..${full}`,
	]);
	const whole = patchIds(git, [
		"diff-tree",
		"-p",
		"--format=commit %H",
		base,
		full,
	]);
	if (!main || !own || !whole) return unknown;

	const matched = (ids: Iterable<string>) => {
		const commits = [...ids].map((id) => main.get(id));
		if (commits.length === 0 || commits.some((c) => !c)) return null;
		const times = commits.map((c) => commitTime(git, c as string) ?? 0);
		return Math.max(...times);
	};
	const squashed = matched(whole.keys());
	const rebased = squashed === null ? matched(own.keys()) : null;
	const at = squashed ?? rebased;
	if (at !== null) return { state: "merged", merged_at: at ? isoOf(at) : null };

	const exists =
		hasRef(git, `refs/heads/${branch}`) ||
		hasRef(git, `refs/remotes/origin/${branch}`);
	return { state: exists ? "open" : "deleted", merged_at: null };
}

/**
 * Git context for `report` (session ids), and the status of every branch a
 * session started since `statusSince` ended on.
 *
 * A reported session that can't be resolved is left out of the map, which
 * keeps whatever an earlier sync stored for it. Throws NoGit when git isn't
 * on PATH; every other failure is a session or branch left out.
 */
export function resolveGitContext(
	collector: GitCollector,
	opts: {
		report: string[];
		now?: Date;
		statusSince: string;
		gitFor?: (dir: string) => Git;
	},
): { sessions: Map<string, SessionGit>; statuses: BranchStatus[] } {
	const now = opts.now ?? new Date();
	const gitFor = opts.gitFor ?? gitIn;
	const all = collector.tracked();

	const repos = new Map<string, Repo | null>();
	const openRepo = (dir: string) => {
		if (!repos.has(dir)) repos.set(dir, Repo.open(dir, gitFor));
		return repos.get(dir) ?? null;
	};
	const keyOf = (dir: string) => openRepo(dir)?.key ?? null;

	const report = new Set(opts.report);
	const resolved = new Map<string, Resolved>();
	for (const [id, tracked] of all) {
		if (!report.has(id) && tracked.start.timestamp < opts.statusSince) continue;
		const one = resolveOne(id, tracked, now, openRepo);
		if (one) resolved.set(id, one);
	}

	const sessions = new Map<string, SessionGit>();
	for (const id of report) {
		const one = resolved.get(id);
		if (!one) continue;
		sessions.set(id, {
			project: one.tracked.start.project,
			branch: one.branch,
			...countsFor(one, all, keyOf, now),
			head: one.head.slice(0, 12),
		});
	}

	// The newest session on each (project, basis, branch) gives its head.
	const newest = new Map<string, Resolved>();
	for (const one of resolved.values()) {
		if (one.tracked.start.timestamp < opts.statusSince) continue;
		const { project, project_basis } = one.tracked.start;
		const key = `${project_basis}\n${project}\n${one.branch}`;
		const seen = newest.get(key);
		if (!seen || one.end > seen.end) newest.set(key, one);
	}
	const checkedAt = now.toISOString();
	const statuses = [...newest.values()]
		.sort((a, b) => b.end - a.end)
		.slice(0, MAX_STATUS_BRANCHES)
		.map((one) => ({
			project: one.tracked.start.project,
			basis: one.tracked.start.project_basis,
			branch: one.branch,
			...branchState(one.repo.git, one.branch, one.head),
			checked_at: checkedAt,
		}));

	return { sessions, statuses };
}
