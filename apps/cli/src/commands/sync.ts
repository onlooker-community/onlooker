import type { TLesson } from "@onlooker-community/lesson-contract";
import {
	type ApiClient,
	ApiError,
	chunkSessionReport,
	createClient,
	type RetryOptions,
} from "../api";
import { machineSecret, readConfig } from "../config";
import { CliError } from "../errors";
import { type GitStart, readEventEnvelopes } from "../eventlog";
import {
	type BranchStatus,
	GitCollector,
	NoGit,
	observed,
	resolveGitContext,
} from "../git-context";
import { collectInventory } from "../inventory";
import { CandidateCollector } from "../label-candidates";
import { batch, discoverApproved, MAX_BATCH, parseLesson } from "../lessons";
import { foldOverhead, type OverheadRecord } from "../overhead";
import { pipelineClause, surveyPipeline } from "../pipeline";
import { foldTiming, type TimingRecord } from "../plugin-timing";
import { type PullOutcome, pull } from "../pull";
import { lessonDigest, writePushed } from "../pushed";
import { foldQuality, type QualityRecord } from "../quality";
import { reportProjectLabels } from "../report-labels";
import { type SessionSummary, summarizeSessions } from "../sessions";
import { deriveTitle } from "../title";
import {
	claudeConfigDir,
	contextForSessions,
	subagentsForSessions,
	toolsForSessions,
	usageForSessions,
} from "../transcripts";
import { pullTriggers } from "../triggers";
import { muted, ok, PLAIN, type Theme, warn } from "../ui";
import { clearContextWith } from "./context";
import { clearGitContextWith } from "./git-context";
import { clearOverheadWith } from "./overhead";
import { clearPluginTimingWith } from "./plugin-timing";
import { clearQualityWith } from "./quality";
import { clearWith } from "./session-titles";
import { clearSubagentsWith } from "./subagents";
import { clearToolUsageWith } from "./tool-usage";
import { clearUsageWith } from "./usage";

export interface SyncDeps {
	env?: NodeJS.ProcessEnv;
	fetchImpl?: typeof fetch;
	theme?: Theme;
	/** How the client waits out a 429; tests pass a sleep that returns at once. */
	retry?: RetryOptions;
}

/**
 * A line of sync's report (ONL-379). Each thing sync sends or receives has
 * one, said when it works as well as when it fails: a report that names only
 * lessons undersells a command that also sends sessions, inventory, branches
 * and names, and every opt-in added an upload without adding a line.
 */
export type SyncPart =
	| "lessons"
	| "received"
	| "inventory"
	| "sessions"
	| "branches"
	| "labels"
	| "clears"
	| "triggers";

/**
 * Which line of the report answers for each client call.
 *
 * Mapped over ApiClient, so a method added there fails typecheck here until
 * it is given a line, or null for one sync never calls. sync-report.test.ts
 * runs sync with everything on and holds it to this: each call it makes has
 * its line, and each method with a line is called.
 */
export const REPORTED_BY: {
	readonly [M in keyof ApiClient]-?: SyncPart | null;
} = {
	verify: null,
	push: "lessons",
	readDelta: "received",
	reportInventory: "inventory",
	reportSessions: "sessions",
	reportBranchStatus: "branches",
	putProjectLabels: "labels",
	deleteProjectLabels: "labels",
	clearSessionTitles: "clears",
	clearSessionUsage: "clears",
	clearSessionTools: "clears",
	clearGitContext: "clears",
	clearSessionTiming: "clears",
	clearSessionQuality: "clears",
	clearSessionOverhead: "clears",
	clearSessionContext: "clears",
	clearSessionSubagents: "clears",
	listTriggers: "triggers",
	createTrigger: null,
	updateTrigger: null,
};

/** The optional fields of a session summary: each is an opt-in's. */
export type SessionField = {
	[K in keyof SessionSummary]-?: object extends Pick<SessionSummary, K>
		? K
		: never;
}[keyof SessionSummary];

/**
 * How the session line names each opt-in field that went along. A Record over
 * every optional field, so a new one fails typecheck until it has a name.
 */
export const SESSION_FIELDS: Record<SessionField, string> = {
	title: "titles",
	usage: "token counts",
	tools: "tool usage",
	git: "git context",
	timing: "plugin run times",
	quality: "quality counts",
	overhead: "plugin model calls",
	context: "context sizes",
	subagents: "subagent counts",
};

const plural = (n: number, one: string, many = `${one}s`) =>
	`${n} ${n === 1 ? one : many}`;

/** "a", "a and b", "a, b and c". */
const series = (items: string[]) =>
	items.length < 2
		? items.join("")
		: `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/**
 * The session line: how many went, and which opt-in fields went with them. A
 * field sent only as null clears what an earlier sync stored, so it is not
 * named as sent.
 */
export function sessionsLine(sent: SessionSummary[]): string {
	const fields = (Object.keys(SESSION_FIELDS) as SessionField[])
		.filter((field) => sent.some((summary) => summary[field] != null))
		.map((field) => SESSION_FIELDS[field]);
	const count = `Reported ${plural(sent.length, "session")}`;
	return fields.length === 0
		? `${count}.`
		: `${count}, with ${series(fields)}.`;
}

/**
 * Report this machine's inventory, describing the outcome rather than throwing.
 *
 * Non-fatal, because a reporting failure must not cost a lesson push - that is
 * the more important of the two operations and the one someone ran this for.
 *
 * Never silent, because exiting 0 while the Machines page quietly stops
 * updating is the successful-looking silence this codebase keeps rediscovering.
 * Returning a note rather than logging it keeps `sync` a function that answers
 * in a string, which is what its tests and its caller both rely on.
 *
 * Collection failures and transport failures are worded differently on purpose:
 * an unreadable installed_plugins.json is a local problem someone can go fix,
 * and a refused request is not.
 */
async function reportInventory(
	client: ApiClient,
	env: NodeJS.ProcessEnv,
): Promise<Reported> {
	const collected = collectInventory({ cwd: process.cwd(), env });
	if (collected.kind === "unavailable") {
		return { note: `Inventory not reported: ${collected.reason}`, done: [] };
	}

	try {
		await client.reportInventory(collected.inventory);
		const count = collected.inventory.plugins.length;
		return {
			note: null,
			done: [`Reported ${plural(count, "installed plugin")}.`],
		};
	} catch (error) {
		return {
			note: `Inventory not reported: ${(error as Error).message}`,
			done: [],
		};
	}
}

/** A step's outcome: a failure to warn about, and what it did send. */
interface Reported {
	note: string | null;
	done: string[];
}

/** Seven days, per the design: a window over the data rather than over syncs. */
const SESSION_WINDOW_DAYS = 7;

/**
 * How far back a session's branch is still checked for a merge (ONL-360).
 * Longer than the session window, since a branch is often merged days after
 * its last session; a branch older than this keeps its last status.
 */
const STATUS_WINDOW_DAYS = 30;

/** Branch statuses per request; the API's MAX_BRANCH_STATUSES. */
const MAX_BRANCH_STATUSES = 200;

/** A thrown value's class name, for a note that must not echo its message. */
function errorClass(error: unknown): string {
	const name = (error as { constructor?: { name?: unknown } } | null)
		?.constructor?.name;
	return typeof name === "string" && name !== "" ? name : "Error";
}

/**
 * Report this machine's recent sessions, describing the outcome rather than
 * throwing.
 *
 * Non-fatal and never silent, for the same two reasons `reportInventory` is:
 * a reporting failure must not cost a lesson push, and a command that exits 0
 * while a page quietly stops updating is the successful-looking silence this
 * codebase keeps rediscovering.
 *
 * A window over the data rather than since-last-sync: a machine that has not
 * synced in a while still reports its recent work, and the bound does not
 * depend on how often somebody happened to run this.
 *
 * Unlike `reportInventory`, an empty result is not reported: `POST
 * /machine/sessions` upserts rows keyed by session id rather than replacing
 * one document, so posting nothing would tell the server nothing it does not
 * already know - there is no "assert this machine has no sessions" state the
 * way an empty inventory is a real, reportable answer.
 *
 * `envelopes` is a stream, not an array: `readEventEnvelopes` yields one
 * envelope at a time rather than collecting the log into memory, and
 * `summarizeSessions` consumes it the same way, so a local read failure can
 * surface two different ways - either immediately, as `unavailable`, or only
 * once summarizing actually starts pulling lines. Both are worded as the same
 * kind of local problem; only a refused request from `client.reportSessions`
 * is worded as a transport one.
 *
 * `since` is the caller's, and the same value its `collector` was built with:
 * the one pass over the log feeds both the summaries and the project-label
 * candidates, so the two windows must agree. The collector is filled as a side
 * effect of the stream being read, so it holds nothing if the log is
 * unavailable.
 *
 * `reported` is every `${basis}\n${key}` in the summaries that landed. A
 * session under the threshold sends no row, so the server would skip its key;
 * labels are offered only for these.
 */
async function reportSessions(
	client: ApiClient,
	env: NodeJS.ProcessEnv,
	collector: CandidateCollector,
	since: string,
	withTitles: boolean,
	withUsage = false,
	withTools = false,
	git?: GitCollector,
	withTiming = false,
	withQuality = false,
	withOverhead = false,
	withContext = false,
	withSubagents = false,
): Promise<Reported & { reported: Set<string> }> {
	const reported = new Set<string>();
	// ONL-376. The same gate again: undefined unless overhead is on, and then
	// `onOverhead` is never passed, so no onlooker.llm.* payload is read.
	const calls = withOverhead ? new Map<string, OverheadRecord[]>() : undefined;
	// ONL-374. The same gate as timing: undefined unless quality is on, and
	// then `onQuality` is never passed, so no tribunal or assayer payload is
	// read. Each record holds only qualityOf's allowlisted fields.
	const judged = withQuality ? new Map<string, QualityRecord[]>() : undefined;
	// ONL-368. Undefined unless timing is on, and then `onTiming` is never
	// passed, so no run event's payload is read. Each record is a kind, a
	// duration and a skip flag, folded per session after the summaries.
	const runs = withTiming ? new Map<string, TimingRecord[]>() : undefined;
	// OR, not last-wins: a session resumed several times has several starts,
	// and one that any start calls spawned was not a person's.
	const subordinate = new Map<string, boolean>();
	// ONL-340. Undefined unless titles are on, and then `onPrompt` is never
	// passed, so no prompt text is read. The first prompt wins; only its
	// derived title is kept, never the text.
	const titles = withTitles ? new Map<string, string | null>() : undefined;
	const { envelopes, unavailable } = await readEventEnvelopes(env, {
		onSessionStart: (start) => collector.add(start),
		onSubordinate: (id, spawned) =>
			subordinate.set(id, spawned || (subordinate.get(id) ?? false)),
		...(titles && {
			onPrompt: (id: string, text: string) => {
				if (!titles.has(id)) titles.set(id, deriveTitle(text));
			},
		}),
		// ONL-360. Only with git context on, so with it off no session.start
		// is read for git and no git command runs.
		...(git && { onGitStart: (start: GitStart) => git.start(start) }),
		...(runs && {
			onTiming: (id: string, run: TimingRecord) => {
				const list = runs.get(id) ?? [];
				list.push(run);
				runs.set(id, list);
			},
		}),
		...(judged && {
			onQuality: (id: string, record: QualityRecord) => {
				const list = judged.get(id) ?? [];
				list.push(record);
				judged.set(id, list);
			},
		}),
		...(calls && {
			onOverhead: (id: string, record: OverheadRecord) => {
				const list = calls.get(id) ?? [];
				list.push(record);
				calls.set(id, list);
			},
		}),
	});
	if (unavailable !== null) {
		return {
			note: `Sessions not reported: ${unavailable}`,
			done: [],
			reported,
		};
	}

	let summaries: Awaited<ReturnType<typeof summarizeSessions>>;
	try {
		summaries = await summarizeSessions(
			git ? observed(envelopes, git) : envelopes,
			{
				since,
				subordinate,
				titles,
			},
		);
	} catch (error) {
		// A failure discovered mid-stream rather than up front - see
		// `EventLogEnvelopes.unavailable`'s own docstring. Still a local
		// problem, so it is worded like one rather than like a refusal.
		return {
			note: `Sessions not reported: ${(error as Error).message}`,
			done: [],
			reported,
		};
	}
	if (summaries.length === 0) return { note: null, done: [], reported };

	// ONL-368. Every reported session gets a value while timing is on: its
	// runs folded, or null when it had none, which clears anything an earlier
	// sync stored for it. Pure counting over what the read already collected,
	// so there is no failure of its own to report.
	if (runs) {
		summaries = summaries.map((summary) => ({
			...summary,
			timing: foldTiming(runs.get(summary.session_id) ?? []),
		}));
	}

	// ONL-374, the same way: every reported session gets its counts, or null
	// when it had no quality event, which clears what an earlier sync stored.
	if (judged) {
		summaries = summaries.map((summary) => ({
			...summary,
			quality: foldQuality(judged.get(summary.session_id) ?? []),
		}));
	}

	// ONL-376, the same way. A call's event carries the session whose hook
	// made it, so its tokens land on that session, apart from its `usage`:
	// the nested call ran with hooks off and is never a reported session.
	if (calls) {
		summaries = summaries.map((summary) => ({
			...summary,
			overhead: foldOverhead(calls.get(summary.session_id) ?? []),
		}));
	}

	// ONL-343. Only with usage on, and only for the sessions about to be
	// reported: the transcripts are read after the fold, so the fold itself
	// still never sees one. A session whose transcript can't be found or read
	// gets no field, which keeps what an earlier sync stored.
	let usageNote: string | null = null;
	if (withUsage) {
		try {
			const usage = await usageForSessions(
				claudeConfigDir(env),
				summaries.map((summary) => summary.session_id),
			);
			summaries = summaries.map((summary) =>
				usage.has(summary.session_id)
					? { ...summary, usage: usage.get(summary.session_id) ?? null }
					: summary,
			);
		} catch (error) {
			// Counting is extra; reporting the sessions is not. The class only,
			// as for tool usage below (ONL-359): this reads the same transcripts.
			usageNote = `Token counts not read (${errorClass(error)}).`;
		}
	}

	// ONL-355. Its own gate and its own failure, after the fold like usage.
	// The note names the error's class only. A message can carry a path or a
	// transcript line, so it never reaches the terminal; nor does a tool
	// input or the secret.
	let toolsNote: string | null = null;
	if (withTools) {
		try {
			const tools = await toolsForSessions(
				env,
				summaries.map((summary) => summary.session_id),
				machineSecret(env),
			);
			summaries = summaries.map((summary) =>
				tools.has(summary.session_id)
					? { ...summary, tools: tools.get(summary.session_id) ?? null }
					: summary,
			);
		} catch (error) {
			toolsNote = `Tool usage not read (${errorClass(error)}).`;
		}
	}

	// ONL-380. After the fold like tools, on its own gate, from each session's
	// main transcript alone. The note names the error's class only, for the
	// reason tool usage's does.
	let contextNote: string | null = null;
	if (withContext) {
		try {
			const context = await contextForSessions(
				env,
				summaries.map((summary) => summary.session_id),
			);
			summaries = summaries.map((summary) =>
				context.has(summary.session_id)
					? { ...summary, context: context.get(summary.session_id) ?? null }
					: summary,
			);
		} catch (error) {
			contextNote = `Context sizes not read (${errorClass(error)}).`;
		}
	}

	// ONL-382. After the fold like context, on its own gate, from each
	// session's subagent files alone. The note names the error's class only.
	let subagentsNote: string | null = null;
	if (withSubagents) {
		try {
			const subagents = await subagentsForSessions(
				env,
				summaries.map((summary) => summary.session_id),
			);
			summaries = summaries.map((summary) =>
				subagents.has(summary.session_id)
					? {
							...summary,
							subagents: subagents.get(summary.session_id) ?? null,
						}
					: summary,
			);
		} catch (error) {
			subagentsNote = `Subagent counts not read (${errorClass(error)}).`;
		}
	}

	// ONL-360. After the fold like tools, on its own gate. The note names the
	// error's class only: a message from git can carry a path or a branch.
	let gitNote: string | null = null;
	let statuses: BranchStatus[] = [];
	if (git) {
		try {
			const context = resolveGitContext(git, {
				report: summaries.map((summary) => summary.session_id),
				statusSince: new Date(
					Date.now() - STATUS_WINDOW_DAYS * 24 * 60 * 60 * 1000,
				).toISOString(),
			});
			summaries = summaries.map((summary) =>
				context.sessions.has(summary.session_id)
					? { ...summary, git: context.sessions.get(summary.session_id) }
					: summary,
			);
			statuses = context.statuses;
		} catch (error) {
			gitNote =
				error instanceof NoGit
					? "Git context not read: git is not on PATH."
					: `Git context not read (${errorClass(error)}).`;
		}
	}

	// Several requests rather than one (ONL-188): a busy week is larger than
	// the API takes in a single body, and one refused body reported nothing.
	// Stops at the first refusal, because whatever refused one chunk - a
	// revoked token, an outage - will refuse the next. What already landed
	// stays landed: the server upserts by (machine, session), so the next
	// sync resends the whole window at no cost and fills in the rest.
	let sent = 0;
	for (const chunk of chunkSessionReport(summaries)) {
		try {
			await client.reportSessions(chunk);
		} catch (error) {
			const reason = (error as Error).message;
			return {
				note:
					sent === 0
						? `Sessions not reported: ${reason}`
						: `Sessions partly reported: ${sent} of ${summaries.length} sent before the API refused the rest: ${reason}`,
				done: [],
				reported,
			};
		}
		sent += chunk.length;
		for (const summary of chunk) {
			for (const [key, { basis }] of Object.entries(
				summary.counts_by_project,
			)) {
				reported.add(`${basis}\n${key}`);
			}
		}
	}
	// After every session landed: a status names a branch the sessions do.
	const status = await reportStatuses(client, statuses);
	return {
		note:
			[usageNote, toolsNote, contextNote, subagentsNote, gitNote, status.note]
				.filter((n) => n !== null)
				.join("\n") || null,
		done: [sessionsLine(summaries), ...status.done],
		reported,
	};
}

/**
 * Send branch statuses a page at a time, stopping at the first refusal like
 * the session report. The note never echoes the server's message alone: it
 * names how many went, and the request's own error, which carries no branch.
 */
async function reportStatuses(
	client: ApiClient,
	statuses: BranchStatus[],
): Promise<Reported> {
	for (let at = 0; at < statuses.length; at += MAX_BRANCH_STATUSES) {
		try {
			await client.reportBranchStatus(
				statuses.slice(at, at + MAX_BRANCH_STATUSES),
			);
		} catch (error) {
			return {
				note: `Branch status not reported (${errorClass(error)}): ${at} of ${statuses.length} sent.`,
				done: [],
			};
		}
	}
	return {
		note: null,
		done:
			statuses.length === 0
				? []
				: [
						`Reported ${plural(statuses.length, "branch status", "branch statuses")}.`,
					],
	};
}

/**
 * One line about what arrived, or about why nothing did, and one more for
 * anything held.
 *
 * Never silent, for the same reason the inventory note is never silent: a
 * mirror that quietly stops updating while the command exits 0 is the
 * successful-looking silence this codebase keeps rediscovering.
 *
 * A gap and a failure both name what happened rather than reporting zero
 * received. "Nothing arrived" is what a healthy idle machine says too, and the
 * three must not read alike.
 *
 * The held line repeats every run until the lessons arrive. The API accepted
 * them, so they exist and this machine does not have them; saying so once and
 * then going quiet would be the silence again.
 */
function describePull(outcome: PullOutcome, theme: Theme): string {
	switch (outcome.kind) {
		case "received": {
			const total = outcome.created + outcome.updated + outcome.unchanged;
			const waited =
				outcome.released === 0
					? ""
					: ` ${outcome.released} of them held from an earlier sync.`;
			const line =
				total === 0
					? "Received nothing: the pool holds nothing this machine does not."
					: `Received ${total} lesson${total === 1 ? "" : "s"}: ${outcome.created} new, ${outcome.updated} updated, ${outcome.unchanged} unchanged.${waited}`;
			if (outcome.held.length === 0) {
				return total === 0 ? muted(theme, line) : line;
			}
			const count = outcome.held.length;
			return `${line}\n${warn(theme, "○")} ${count} lesson${count === 1 ? "" : "s"} held: this CLI's lesson contract is older than the pool's (${outcome.held.join("; ")}). Upgrade the CLI to receive ${count === 1 ? "it" : "them"}.`;
		}
		case "gap":
			// Both sequences named, because the number that is missing is the
			// only actionable thing about this.
			return `${warn(theme, "○")} Received nothing: the pool skipped ${outcome.expected} and answered with ${outcome.got}. Nothing was written, and the cursor stayed at ${outcome.cursor}.`;
		default:
			return `${warn(theme, "○")} Received nothing: ${outcome.reason}`;
	}
}

/**
 * Push every approved lesson to the pool.
 *
 * Stateless on purpose. `POST /lessons` answers `created`, `noop`, `conflict`,
 * `invalid` or `error` per lesson rather than failing the whole request, so an
 * id the server already holds comes back `noop` rather than as an error - which
 * means re-running is free and a crashed run just runs again. That removes the
 * buffer, the cursor and the watermark the retired CLI carried, and with them
 * the failure where a dead endpoint filled a database forever.
 */
export async function sync({
	env = process.env,
	fetchImpl,
	theme = PLAIN,
	retry,
}: SyncDeps): Promise<string> {
	const config = readConfig(env);
	if (!config.machineToken) {
		throw new CliError(
			"This machine is not linked. Mint a token on the Machines page and run `onlooker link`.",
		);
	}

	const client = createClient(
		config.apiBaseUrl,
		config.machineToken,
		fetchImpl,
		retry,
	);

	// Before the lesson paths, not after.
	//
	// Every no-lessons path below returns without touching the network, and
	// while the pool is empty that is every machine - so a report attached to
	// the push would never fire for the machines whose page is emptiest. The
	// note it returns rides along with whatever this command was going to say.
	const inventory = await reportInventory(client, env);
	const since = new Date(
		Date.now() - SESSION_WINDOW_DAYS * 24 * 60 * 60 * 1000,
	).toISOString();
	const collector = new CandidateCollector(since);
	// Before the report: an `off` whose clearing failed finishes first, so
	// the report can't put back what is being cleared. While it still fails,
	// no titles go at all, even if titles were turned back on meanwhile.
	const titlesNote =
		config.sessionTitlesPending === "clear"
			? await clearWith(client, env)
			: null;
	const withTitles =
		config.sessionTitles === true && titlesNote?.cleared !== false;
	// The same order for usage (ONL-343): a pending clear lands first, and
	// while it fails no counts are read or sent.
	const usageNote =
		config.usagePending === "clear" ? await clearUsageWith(client, env) : null;
	const withUsage = config.usage === true && usageNote?.cleared !== false;
	// And for tool usage (ONL-355), on its own pending flag.
	const toolsClearNote =
		config.toolUsagePending === "clear"
			? await clearToolUsageWith(client, env)
			: null;
	const withTools =
		config.toolUsage === true && toolsClearNote?.cleared !== false;
	// And for git context (ONL-360). Off means no collector, so no git runs.
	const gitClearNote =
		config.gitContextPending === "clear"
			? await clearGitContextWith(client, env)
			: null;
	const withGit = config.gitContext === true && gitClearNote?.cleared !== false;
	// And for plugin timing (ONL-368), on its own pending flag.
	const timingClearNote =
		config.pluginTimingPending === "clear"
			? await clearPluginTimingWith(client, env)
			: null;
	const withTiming =
		config.pluginTiming === true && timingClearNote?.cleared !== false;
	// And for quality (ONL-374), on its own pending flag.
	const qualityClearNote =
		config.qualityPending === "clear"
			? await clearQualityWith(client, env)
			: null;
	const withQuality =
		config.quality === true && qualityClearNote?.cleared !== false;
	// And for overhead (ONL-376), on its own pending flag.
	const overheadClearNote =
		config.overheadPending === "clear"
			? await clearOverheadWith(client, env)
			: null;
	const withOverhead =
		config.overhead === true && overheadClearNote?.cleared !== false;
	// And for context (ONL-380), on its own pending flag.
	const contextClearNote =
		config.contextPending === "clear"
			? await clearContextWith(client, env)
			: null;
	const withContext =
		config.context === true && contextClearNote?.cleared !== false;
	// And for subagents (ONL-382), on its own pending flag.
	const subagentsClearNote =
		config.subagentsPending === "clear"
			? await clearSubagentsWith(client, env)
			: null;
	const withSubagents =
		config.subagents === true && subagentsClearNote?.cleared !== false;
	const sessions = await reportSessions(
		client,
		env,
		collector,
		since,
		withTitles,
		withUsage,
		withTools,
		withGit ? new GitCollector() : undefined,
		withTiming,
		withQuality,
		withOverhead,
		withContext,
		withSubagents,
	);
	// Uploads only after the sessions landed, and only for the keys they
	// carried: the server names a key only if this machine has reported it,
	// and the report just sent is what says so. A pending deletion asks
	// nothing of the session rows, so it runs whatever that report did.
	const labels = await reportProjectLabels(
		client,
		env,
		collector
			.candidates()
			.filter((c) => sessions.reported.has(`${c.basis}\n${c.key}`)),
		{ upload: sessions.note === null, fetchImpl },
	);
	// Every clear this run owed, whichever way it went.
	const clears = [
		titlesNote,
		usageNote,
		toolsClearNote,
		gitClearNote,
		timingClearNote,
		qualityClearNote,
		overheadClearNote,
		contextClearNote,
		subagentsClearNote,
	].filter((clear) => clear !== null);

	const notice = (note: string | null) =>
		note === null ? null : `${warn(theme, "○")} ${note}`;

	/**
	 * Every exit runs through here, and receiving happens on the way out.
	 *
	 * After the push rather than before, because pushing is what someone ran
	 * this command for. On every path, including the ones that found nothing
	 * to push: while the pool is empty that is every machine, and a machine
	 * with nothing to send is exactly the one that most needs to receive.
	 *
	 * The lessons, then a line for each other thing sent or received, then
	 * every warning (ONL-379). A part that sent nothing says nothing.
	 */
	const withNote = async (message: string): Promise<string> => {
		const received = describePull(await pull({ client, env }), theme);
		// After the lesson pull. A trigger list that did not arrive leaves the
		// last good file armed.
		const triggers = await pullTriggers(client, env);
		return [
			message,
			received,
			...sessions.done,
			...labels.done,
			...inventory.done,
			triggers.kind === "pulled"
				? triggers.count === 0
					? "No triggers to arm."
					: `Armed ${plural(triggers.count, "trigger")}.`
				: null,
			...clears.filter((clear) => clear.cleared).map((clear) => clear.note),
			triggers.kind === "failed"
				? notice(`Triggers not pulled: ${triggers.message}`)
				: triggers.skipped > 0
					? notice(
							`${triggers.skipped} ${triggers.skipped === 1 ? "trigger needs" : "triggers need"} a newer onlooker; the rest are armed.`,
						)
					: null,
			notice(inventory.note),
			notice(sessions.note),
			notice(labels.note),
			...clears
				.filter((clear) => !clear.cleared)
				.map((clear) => notice(clear.note)),
		]
			.filter((line): line is string => line !== null)
			.join("\n");
	};

	const found = discoverApproved(env);
	if (found.kind === "no-onlooker-dir") {
		return await withNote(
			`No lessons to send: ${found.path} does not exist, so no plugin has run here yet.`,
		);
	}
	if (found.kind === "no-librarian-dir") {
		return await withNote(
			`No lessons to send: ${found.path} does not exist, so librarian has not run here yet.`,
		);
	}
	if (found.kind === "unreadable") {
		// Not "no lessons to send" - we do not know that. Thrown rather than
		// returned, because returning would exit 0 on a machine whose lesson
		// directory could not be opened, which is the same successful-looking
		// silence the pipeline counts exist to remove. `rejected` because
		// waiting does not fix a permission or a file where a directory belongs.
		throw new ApiError({
			kind: "rejected",
			message: await withNote(
				`Could not read ${found.path}. It exists but could not be listed, so how many lessons are waiting is unknown.`,
			),
		});
	}
	if (found.files.length === 0) {
		// An empty pool has four causes that need four different responses, and
		// this sentence used to be the same for all of them. The survey is a
		// read of files already on disk - no network call, and it only runs on
		// the path where there is nothing to send anyway.
		return await withNote(
			`No lessons to send: ${pipelineClause(surveyPipeline(env))}`,
		);
	}

	const lessons: TLesson[] = [];
	const skipped: string[] = [];
	for (const file of found.files) {
		const parsed = parseLesson(file);
		// One malformed file does not stop the run. Aborting would let a single
		// bad lesson block every valid one behind it, and the file name plus the
		// failing field is enough to go fix it. Skipping is not succeeding,
		// though: the list is reported as a failure at the end.
		if (parsed.ok) lessons.push(parsed.lesson);
		else skipped.push(`${parsed.file}: ${parsed.error}`);
	}

	let created = 0;
	let unchanged = 0;
	// Split rather than lumped, because the API distinguishes "never send this
	// again" from "send it again in a minute" and the exit code has to carry
	// that difference out to whatever called us.
	const terminal: string[] = [];
	const retryable: string[] = [];
	// Id to digest, for every lesson the pool confirmed it holds. Written to
	// the pushed record at the end, so `status` can tell sent from unsent.
	const held: Record<string, string> = {};
	// Why the push stopped early, when it did. Said once rather than on each
	// of the lessons it left unsent.
	let stopped: string | null = null;

	for (const chunk of batch(lessons, MAX_BATCH)) {
		// A refusal that waiting fixes - a 429 the client already waited out
		// once, an outage - will refuse the next batch too, so the rest are
		// held for the next run rather than sent into it (ONL-242). Recorded
		// rather than thrown: thrown, it skipped writing what the earlier
		// batches stored and skipped the pull.
		if (stopped !== null) {
			for (const lesson of chunk) retryable.push(`${lesson.id}: not sent`);
			continue;
		}
		// Every distinct digest sent under each id. The pool answers per id, so
		// an id whose copies disagree cannot say which copy it holds, and
		// recording either would be a guess.
		const digests = new Map<string, Set<string>>();
		for (const lesson of chunk) {
			const seen = digests.get(lesson.id) ?? new Set<string>();
			seen.add(lessonDigest(lesson));
			digests.set(lesson.id, seen);
		}
		const confirm = (id: string) => {
			const seen = digests.get(id);
			if (seen?.size === 1) held[id] = [...seen][0];
		};

		let response: Awaited<ReturnType<ApiClient["push"]>>;
		try {
			response = await client.push(chunk);
		} catch (error) {
			// Anything else - a revoked token, a moved endpoint - is not fixed by
			// running sync again, and its exit code must not say it is.
			if (!(error instanceof ApiError) || error.failure.kind !== "transient") {
				throw error;
			}
			stopped = error.message;
			for (const lesson of chunk) retryable.push(`${lesson.id}: not sent`);
			continue;
		}
		// `api.ts` casts the response body rather than validating it, so this is
		// the first place a body that is not the promised shape can be noticed.
		const results = Array.isArray(response.results) ? response.results : [];
		for (const result of results) {
			switch (result.outcome) {
				case "created":
					created++;
					confirm(result.id);
					break;
				case "noop":
					unchanged++;
					confirm(result.id);
					break;
				case "conflict":
					// Same id, different content. Not a failure to store, but not a
					// success either - the pool and this machine disagree, and only a
					// person can say which is right.
					terminal.push(`${result.id}: the pool holds a different version`);
					break;
				case "invalid":
					terminal.push(
						`${result.id}: rejected - ${result.error ?? "no reason given"}`,
					);
					break;
				default:
					// `error`, and anything a future API adds. Treated as retryable
					// because that is the safe direction to be wrong in: retrying a
					// lesson the server already holds costs one deduped request, while
					// discarding one the server never stored loses it for good.
					retryable.push(
						`${result.id}: ${result.error ?? "not stored; retry it"}`,
					);
			}
		}

		// Every lesson sent has to come back named, and counted. A 200 that answers
		// for fewer lessons than it was given is what a moved or reshaped endpoint
		// looks like from this side, and tallying only what came back would print
		// "Sent 3 lessons: 0 new, 0 already in the pool." and exit 0 -
		// arithmetic that contradicts itself, reported as success.
		//
		// By id *and* by count, because ids are not unique across the files on
		// disk: `discoverApproved` walks every project key, so one lesson approved
		// under two of them is two files carrying one id. A set of answered ids
		// would let a single result stand in for every copy - three sent, one
		// answered, reported as three synced - so each result is spent on one
		// lesson and then gone.
		//
		// Unanswered goes in with the retryable, the same safe direction the
		// `error` outcome takes: retrying a lesson the server already holds costs
		// one deduped request, while assuming it landed loses it.
		const unspent = new Map<string, number>();
		for (const result of results) {
			unspent.set(result.id, (unspent.get(result.id) ?? 0) + 1);
		}
		for (const lesson of chunk) {
			const left = unspent.get(lesson.id) ?? 0;
			if (left === 0) {
				retryable.push(`${lesson.id}: the API did not answer for it; retry it`);
			} else {
				unspent.set(lesson.id, left - 1);
			}
		}

		// The mirror case: more results than lessons. Those extras were tallied
		// into the counts above before anything noticed they answer for nothing
		// that was sent, so the summary claims more lessons stored than the run
		// pushed - "Sent 1 lesson: 2 new" - which is the same self-contradicting
		// arithmetic from the other side.
		if (results.length > chunk.length) {
			retryable.push(
				`the API answered for ${results.length} lessons in a batch of ${chunk.length}; retry them`,
			);
		}
	}

	const counts = [`${created} new`, `${unchanged} already in the pool`];
	if (skipped.length > 0) counts.push(`${skipped.length} skipped`);
	const pushed = lessons.length;
	let summary = `Sent ${plural(pushed, "lesson")}: ${counts.join(", ")}.`;

	// Before any throw below, so a run with some failures still records what
	// did land. Its own failure is reported, never thrown: the push worked,
	// and failing the run over local bookkeeping would tell someone to retry
	// a sync that succeeded.
	try {
		writePushed(config.apiBaseUrl, held, env);
	} catch (error) {
		summary += `\nCould not record what the pool holds (${(error as Error).message}), so status cannot tell which lessons are synced.`;
	}

	// Every kind of trouble in one report, not whichever kind came first. A
	// lesson that fails permanently must not hide behind one that fails
	// intermittently: throwing only the transient error leaves someone running
	// `sync` again forever while the real problem sits there, never named.
	const problems: string[] = [];
	if (retryable.length > 0) {
		problems.push(
			`${retryable.length} lesson(s) were not stored. Run sync again.`,
			...(stopped === null ? [] : [`The push stopped early: ${stopped}`]),
			...retryable,
		);
	}
	if (terminal.length > 0) {
		problems.push(`${terminal.length} lesson(s) were refused.`, ...terminal);
	}
	if (skipped.length > 0) {
		problems.push(
			`${skipped.length} file(s) could not be read as a lesson.`,
			...skipped,
		);
	}
	// A project whose approved/ could not be listed means this run pushed an
	// unknown fraction of what exists. Reporting "Sent 3 lessons" and exiting
	// 0 would be true about what was sent and misleading about what was left,
	// which is the failure the counts in this file exist to prevent.
	if (found.unreadable.length > 0) {
		problems.push(
			`${found.unreadable.length} project director(ies) could not be listed, so some lessons may not have been sent.`,
			...found.unreadable,
		);
	}

	// A lesson the server did not store must never be reported as one it did.
	// Counting every non-`created` outcome as "already in the pool" is exactly
	// how the retired CLI turned a failure into a success message - and so is
	// returning normally because the trouble happened on disk, before the
	// request, rather than on the wire during it. Throwing is what puts the
	// whole report on stderr and a non-zero code on the process.
	if (problems.length > 0) {
		throw new ApiError({
			// `transient` the moment anything is worth retrying, so the exit code
			// still says "run it again" while the terminal detail rides along in
			// the message. Otherwise `rejected`: a file the contract refuses and a
			// lesson the pool refuses are both unchanged by waiting, and telling
			// someone to retry costs them the time it takes to find that out.
			kind: retryable.length > 0 ? "transient" : "rejected",
			message: await withNote([summary, ...problems].join("\n")),
		});
	}

	return await withNote(`${ok(theme, "✓")} ${summary}`);
}
