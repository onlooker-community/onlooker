import { basename } from "node:path";
import { CliError } from "../errors";
import {
	type Exec,
	execQuiet,
	type LiveSession,
	liveSessions,
	parseProcesses,
	readHookRows,
	readSessionPlaces,
	type SessionPlace,
} from "../inflight";
import {
	accent,
	bad,
	label,
	muted,
	ok,
	PLAIN,
	pad,
	type Theme,
	warn,
} from "../ui";

export interface StartCheckDeps {
	/** An issue id such as ONL-123, to look for claims on. */
	issue?: string;
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	exec?: Exec;
	now?: Date;
	/** This process. Its parent chain leads to the session running the check. */
	selfPid?: number;
	theme?: Theme;
}

/**
 * Whether it is safe to start work here (ONL-322).
 *
 * Four questions, all answered from this machine: which sessions are live,
 * whether another of them works in this checkout, what already claims the
 * issue, and what earlier work left behind here. Exit 1 only for the shared
 * checkout, the collision that actually happens; the rest is for a person to
 * read.
 */
export async function startCheck({
	issue,
	cwd = process.cwd(),
	env = process.env,
	exec = execQuiet,
	now = new Date(),
	selfPid = process.pid,
	theme = PLAIN,
}: StartCheckDeps): Promise<{ text: string; code: number }> {
	const id = issue === undefined ? undefined : issueId(issue);
	const field = (name: string, value: string) =>
		`${pad(label(theme, name), 11)}${value}`;
	const indent = " ".repeat(11);
	const lines: string[] = [];
	let code = 0;

	const here = toplevel(exec, cwd);
	const sessions = await surveySessions(env, exec, selfPid);
	if ("unknown" in sessions) {
		lines.push(
			field("Sessions:", `${warn(theme, "unknown")} - ${sessions.unknown}`),
		);
		lines.push(
			field("Checkout:", `${warn(theme, "unknown")} - no sessions to compare`),
		);
	} else {
		const rows = sessions.live.map((s) => {
			const dir = s.place.workingDirectory;
			const branch = dir === null ? null : currentBranch(exec, dir);
			return {
				...s,
				dir,
				branch,
				top: dir === null ? null : toplevel(exec, dir),
			};
		});
		lines.push(
			field(
				"Sessions:",
				`${rows.length} live on this machine` +
					(sessions.unplaced > 0
						? muted(theme, `, ${sessions.unplaced} not in the event log`)
						: ""),
			),
		);
		for (const row of rows) {
			const who = row.self
				? accent(theme, "this session")
				: row.session.slice(0, 8);
			const age = sinceLabel(now, row.lastActivity);
			lines.push(
				`${indent}${pad(who, 14)}${row.dir ?? muted(theme, "directory unknown")}` +
					`  ${row.branch ?? muted(theme, "-")}  ${muted(theme, age)}`,
			);
		}
		const sharing = rows.filter(
			(r) => !r.self && r.top !== null && r.top === here,
		);
		if (sharing.length > 0) {
			code = 1;
			lines.push(
				field(
					"Checkout:",
					`${bad(
						theme,
						`${sharing.map((r) => r.session.slice(0, 8)).join(", ")} also works in this checkout`,
					)} - make a worktree before starting`,
				),
			);
		} else {
			lines.push(
				field("Checkout:", ok(theme, "no other live session works here")),
			);
		}
	}

	if (id !== undefined)
		lines.push(field("Claims:", claims(exec, cwd, id, theme)));

	const leftovers = findLeftovers(exec, cwd, here);
	if (leftovers.length === 0)
		lines.push(field("Leftovers:", muted(theme, "none")));
	else {
		const [first, ...rest] = leftovers;
		lines.push(field("Leftovers:", warn(theme, first)));
		for (const line of rest) lines.push(`${indent}${warn(theme, line)}`);
	}

	return { text: lines.join("\n"), code };
}

function issueId(raw: string): string {
	if (!/^[A-Za-z]+-\d+$/.test(raw))
		throw new CliError(`${raw} is not an issue id; expected one like ONL-123`);
	return raw.toUpperCase();
}

/** Matches the id as a whole token: ONL-32 must not claim onl-322's branch. */
function mentions(id: string): RegExp {
	return new RegExp(`(^|[^a-z0-9])${id}(?![0-9])`, "i");
}

interface Row extends LiveSession {
	self: boolean;
	place: SessionPlace;
	lastActivity: string;
}

async function surveySessions(
	env: NodeJS.ProcessEnv,
	exec: Exec,
	selfPid: number,
): Promise<{ live: Row[]; unplaced: number } | { unknown: string }> {
	const ps = exec("ps", ["-axo", "pid=,ppid=,lstart=,comm="]);
	if (ps === null) return { unknown: "ps could not be run" };
	const procs = parseProcesses(ps);
	const claude = [...procs.values()].filter((p) => p.claude).map((p) => p.pid);

	const hooks = await readHookRows(env, claude);
	if ("missing" in hooks)
		return {
			unknown: `${hooks.missing} could not be read, so no session can be placed`,
		};
	const live = liveSessions(hooks.rows, procs);

	const places = await readSessionPlaces(
		env,
		live.map((s) => s.session),
	);

	// The session running this check is the one whose process is an ancestor.
	const ancestors = new Set<number>();
	for (let pid: number | undefined = selfPid; pid && !ancestors.has(pid); ) {
		ancestors.add(pid);
		pid = procs.get(pid)?.ppid;
	}

	const rows: Row[] = [];
	let unplaced = 0;
	for (const s of live) {
		const place = places?.get(s.session) ?? {
			workingDirectory: null,
			lastEventAt: null,
			ended: false,
		};
		// A `session.end` the SessionEnd hook did not record. Measured, the two
		// agree (70 of 70), but the event is the record of the end itself.
		if (place.ended) continue;
		if (place.lastEventAt === null) unplaced++;
		const lastActivity =
			place.lastEventAt !== null &&
			Date.parse(place.lastEventAt) > Date.parse(s.lastHookAt)
				? place.lastEventAt
				: s.lastHookAt;
		rows.push({ ...s, self: ancestors.has(s.pid), place, lastActivity });
	}
	// This session first, then the most recently active.
	rows.sort(
		(a, b) =>
			Number(b.self) - Number(a.self) ||
			Date.parse(b.lastActivity) - Date.parse(a.lastActivity),
	);
	return { live: rows, unplaced };
}

function sinceLabel(now: Date, iso: string): string {
	const minutes = Math.max(
		0,
		Math.round((now.getTime() - Date.parse(iso)) / 60_000),
	);
	if (minutes < 1) return "active now";
	if (minutes < 60) return `active ${minutes}m ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 48) return `quiet ${hours}h`;
	return `quiet ${Math.round(hours / 24)}d`;
}

function currentBranch(exec: Exec, dir: string): string | null {
	const out = exec("git", ["branch", "--show-current"], dir)?.trim();
	return out ? out : null;
}

function toplevel(exec: Exec, dir: string): string | null {
	const out = exec("git", ["rev-parse", "--show-toplevel"], dir)?.trim();
	return out ? out : null;
}

/** Branches, an in-progress bead and pull requests named for the issue. */
function claims(exec: Exec, cwd: string, id: string, theme: Theme): string {
	const named = mentions(id);
	const found: string[] = [];
	const unasked: string[] = [];

	const refs = exec(
		"git",
		["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"],
		cwd,
	);
	if (refs === null) unasked.push("git");
	else {
		// One name per branch, whether it exists here, on origin, or both.
		const branches = new Set(
			refs
				.split("\n")
				.map((ref) => ref.trim().replace(/^origin\//, ""))
				.filter((ref) => ref !== "" && named.test(ref)),
		);
		for (const branch of branches) found.push(`branch ${branch}`);
	}

	const beads = parseJsonArray(
		exec("bd", ["list", "--status", "in_progress", "--json"], cwd),
	);
	if (beads === null) unasked.push("bd");
	else
		for (const bead of beads) {
			if (
				typeof bead.external_ref === "string" &&
				named.test(bead.external_ref)
			)
				found.push(`bead ${String(bead.id)} in progress`);
		}

	// gh searches loosely, so every hit is checked against the id again.
	const prs = parseJsonArray(
		exec(
			"gh",
			[
				"pr",
				"list",
				"--state",
				"all",
				"--search",
				id,
				"--json",
				"number,state,title,headRefName",
				"--limit",
				"20",
			],
			cwd,
		),
	);
	if (prs === null) unasked.push("gh");
	else
		for (const pr of prs) {
			if (named.test(String(pr.title)) || named.test(String(pr.headRefName)))
				found.push(`#${pr.number} ${String(pr.state).toLowerCase()}`);
		}

	const summary =
		found.length === 0
			? ok(theme, `none for ${id}`)
			: warn(theme, `${id}: ${found.join(", ")}`);
	return unasked.length === 0
		? summary
		: `${summary}${muted(theme, `; could not ask ${unasked.join(", ")}`)}`;
}

function parseJsonArray(out: string | null): Record<string, unknown>[] | null {
	if (out === null) return null;
	try {
		const parsed: unknown = JSON.parse(out);
		return Array.isArray(parsed)
			? parsed.filter(
					(x): x is Record<string, unknown> =>
						typeof x === "object" && x !== null,
				)
			: null;
	} catch {
		return null;
	}
}

/** Other worktrees whose work merged, and untracked handoff files here. */
function findLeftovers(exec: Exec, cwd: string, here: string | null): string[] {
	const found: string[] = [];

	const porcelain = exec("git", ["worktree", "list", "--porcelain"], cwd) ?? "";
	const others = porcelain
		.split("\n\n")
		.map((block) => ({
			path: /^worktree (.+)$/m.exec(block)?.[1],
			branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1],
		}))
		.filter(
			(w): w is { path: string; branch: string } =>
				w.path !== undefined &&
				w.branch !== undefined &&
				w.path !== (here ?? cwd),
		);
	// Merged by a pull request, not by `git branch --merged`: squash merges
	// leave the branch's own commits unmerged forever.
	if (others.length > 0) {
		const merged = parseJsonArray(
			exec(
				"gh",
				[
					"pr",
					"list",
					"--state",
					"merged",
					"--json",
					"number,headRefName",
					"--limit",
					"200",
				],
				cwd,
			),
		);
		for (const tree of others) {
			const pr = merged?.find((p) => p.headRefName === tree.branch);
			if (pr)
				found.push(
					`${tree.path} is on ${tree.branch}, merged in #${pr.number}`,
				);
		}
	}

	const status =
		exec("git", ["status", "--porcelain=v1", "--untracked-files=all"], cwd) ??
		"";
	for (const line of status.split("\n")) {
		if (!line.startsWith("?? ")) continue;
		const path = line.slice(3).replace(/^"|"$/g, "");
		if (/handoff/i.test(basename(path))) found.push(`untracked ${path}`);
	}
	return found;
}
