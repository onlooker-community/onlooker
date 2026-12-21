import { createReadStream } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import {
	type ContextRecord,
	contextRecordOf,
	foldContext,
	type SessionContext,
} from "./context";
import {
	type AgentLine,
	agentLineOf,
	foldSubagents,
	metaOf,
	type SessionSubagents,
	type SubagentMeta,
	type SubagentRun,
} from "./subagents";
import { foldTools, type SessionTools, type ToolRecord } from "./tool-usage";
import { foldUsage, type SessionUsage, type UsageRecord } from "./usage";

/**
 * Where a session's token counts are read from (ONL-343): Claude Code's own
 * transcripts, `<config>/projects/<slug>/<session>.jsonl`, and each
 * subagent's `<config>/projects/<slug>/<session>/subagents/*.jsonl` beside
 * it. A subagent's tokens are spent by the session that ran it.
 *
 * Read only after `onlooker usage on`, only for the sessions sync is about
 * to report, and only a line that mentions `"usage"` is parsed at all. Of
 * that line, `narrow` keeps the message id, the model and the usage numbers;
 * the rest, including any text, is never kept or passed on.
 */

/** The Claude Code config directory this machine's sessions are under. */
export function claudeConfigDir(env: NodeJS.ProcessEnv): string {
	const configured = env.CLAUDE_CONFIG_DIR?.trim();
	if (configured) return configured;
	return join(env.HOME || homedir(), ".claude");
}

/**
 * The transcript files of each wanted session, found by session id rather
 * than by rebuilding Claude Code's directory slug from a working directory.
 * A session with no files is absent. An unreadable directory reads as
 * having none, so one bad project directory can't stop the rest.
 */
export async function findTranscripts(
	configDir: string,
	wanted: ReadonlySet<string>,
): Promise<Map<string, string[]>> {
	const found = new Map<string, string[]>();
	const projects = join(configDir, "projects");
	const add = (id: string, path: string) =>
		found.set(id, [...(found.get(id) ?? []), path]);

	for (const project of await list(projects)) {
		if (!project.isDirectory()) continue;
		const dir = join(projects, project.name);
		for (const entry of await list(dir)) {
			if (entry.isFile() && entry.name.endsWith(".jsonl")) {
				const id = entry.name.slice(0, -".jsonl".length);
				if (wanted.has(id)) add(id, join(dir, entry.name));
			} else if (entry.isDirectory() && wanted.has(entry.name)) {
				const subagents = join(dir, entry.name, "subagents");
				for (const file of await list(subagents)) {
					if (file.isFile() && file.name.endsWith(".jsonl")) {
						add(entry.name, join(subagents, file.name));
					}
				}
			}
		}
	}
	return found;
}

async function list(dir: string) {
	try {
		return await readdir(dir, { withFileTypes: true });
	} catch {
		return [];
	}
}

/**
 * Only what may be counted, from one parsed transcript line, or null when the
 * line is not an assistant record with usage.
 */
export function narrow(record: unknown): UsageRecord | null {
	if (typeof record !== "object" || record === null) return null;
	const { type, message } = record as { type?: unknown; message?: unknown };
	if (type !== "assistant" || typeof message !== "object" || message === null) {
		return null;
	}
	const { id, model, usage } = message as {
		id?: unknown;
		model?: unknown;
		usage?: unknown;
	};
	if (typeof usage !== "object" || usage === null) return null;
	const u = usage as Record<string, unknown>;
	const split =
		typeof u.cache_creation === "object" && u.cache_creation !== null
			? (u.cache_creation as Record<string, unknown>)
			: {};
	return {
		id,
		model,
		input_tokens: u.input_tokens,
		cache_creation_input_tokens: u.cache_creation_input_tokens,
		cache_write_5m: split.ephemeral_5m_input_tokens,
		cache_write_1h: split.ephemeral_1h_input_tokens,
		cache_read_input_tokens: u.cache_read_input_tokens,
		output_tokens: u.output_tokens,
		speed: u.speed,
		service_tier: u.service_tier,
		inference_geo: u.inference_geo,
	};
}

/**
 * One session's usage from its transcript files, or undefined when none of
 * them could be read - which sync sends as no `usage` at all, so what was
 * stored before stays. Null when they were read and held no usage.
 */
export async function readSessionUsage(
	paths: string[],
): Promise<SessionUsage | null | undefined> {
	const records: UsageRecord[] = [];
	let read = 0;
	for (const path of paths) {
		try {
			await eachUsageRecord(path, (record) => records.push(record));
			read += 1;
		} catch {
			// A rotated, deleted or unreadable file. Its siblings still count;
			// if none can be read, the session keeps what it had.
		}
	}
	if (read === 0) return undefined;
	return foldUsage(records);
}

async function eachUsageRecord(
	path: string,
	onRecord: (record: UsageRecord) => void,
): Promise<void> {
	const stream = createReadStream(path, { encoding: "utf8" });
	const lines = createInterface({
		input: stream,
		crlfDelay: Number.POSITIVE_INFINITY,
	});
	try {
		for await (const line of lines) {
			// Most lines are prompts, tool results and attachments; skipping
			// them unparsed is both the cost saving and the point.
			if (!line.includes('"usage"')) continue;
			let parsed: unknown;
			try {
				parsed = JSON.parse(line);
			} catch {
				continue;
			}
			const record = narrow(parsed);
			if (record !== null) onRecord(record);
		}
	} finally {
		lines.close();
		stream.destroy();
	}
}

/**
 * Usage for each of `sessionIds`, from the transcripts under `configDir`. A
 * session with no transcript, or none readable, is absent, and so keeps
 * whatever an earlier sync stored.
 */
export async function usageForSessions(
	configDir: string,
	sessionIds: Iterable<string>,
): Promise<Map<string, SessionUsage | null>> {
	const wanted = new Set(sessionIds);
	const usage = new Map<string, SessionUsage | null>();
	for (const [id, paths] of await findTranscripts(configDir, wanted)) {
		const read = await readSessionUsage(paths);
		if (read !== undefined) usage.set(id, read);
	}
	return usage;
}

/**
 * Only what may be counted, from one parsed transcript line (ONL-355): each
 * tool call's id, name and input, and each tool result's id and error flag.
 * Only `user` and `assistant` lines count, never an `api-request-blob`. A
 * result's `content` and `toolUseResult` are never read; `input` is handed on
 * only to be fingerprinted, and `permissionDecision.decision` only to tell a
 * denied call from a failed one.
 */
function narrowTool(record: unknown): ToolRecord[] {
	if (typeof record !== "object" || record === null) return [];
	const { type, timestamp, message, permissionDecision } = record as {
		type?: unknown;
		timestamp?: unknown;
		message?: unknown;
		permissionDecision?: unknown;
	};
	if (type !== "assistant" && type !== "user") return [];
	if (typeof timestamp !== "string") return [];
	if (typeof message !== "object" || message === null) return [];
	const { content } = message as { content?: unknown };
	if (!Array.isArray(content)) return [];
	const denied =
		typeof permissionDecision === "object" &&
		permissionDecision !== null &&
		(permissionDecision as { decision?: unknown }).decision === "reject";
	const out: ToolRecord[] = [];
	for (const block of content) {
		if (typeof block !== "object" || block === null) continue;
		const b = block as Record<string, unknown>;
		if (type === "assistant") {
			if (
				b.type === "tool_use" &&
				typeof b.id === "string" &&
				typeof b.name === "string"
			) {
				out.push({
					kind: "call",
					id: b.id,
					name: b.name,
					input: b.input,
					at: timestamp,
				});
			}
		} else if (b.type === "tool_result" && typeof b.tool_use_id === "string") {
			out.push({
				kind: "result",
				id: b.tool_use_id,
				isError: b.is_error === true,
				denied,
				at: timestamp,
			});
		}
	}
	return out;
}

async function eachToolRecord(
	path: string,
	onRecord: (record: ToolRecord) => void,
): Promise<void> {
	const stream = createReadStream(path, { encoding: "utf8" });
	const lines = createInterface({
		input: stream,
		crlfDelay: Number.POSITIVE_INFINITY,
	});
	try {
		for await (const line of lines) {
			// `"tool_use` covers both a call (`"tool_use"`) and a result
			// (`"tool_use_id"`); every other line is skipped unparsed.
			if (!line.includes('"tool_use')) continue;
			let parsed: unknown;
			try {
				parsed = JSON.parse(line);
			} catch {
				continue;
			}
			for (const record of narrowTool(parsed)) onRecord(record);
		}
	} finally {
		lines.close();
		stream.destroy();
	}
}

/**
 * One session's tool usage from its transcript files, the parent's and its
 * subagents' folded together. Undefined when none of them could be read -
 * which sync sends as no `tools` at all, so what was stored before stays.
 * Null when they were read and held no paired call.
 */
export async function readSessionTools(
	files: string[],
	sessionId: string,
	secret: string,
): Promise<SessionTools | null | undefined> {
	const records: ToolRecord[] = [];
	let read = 0;
	for (const path of files) {
		try {
			await eachToolRecord(path, (record) => records.push(record));
			read += 1;
		} catch {
			// A rotated, deleted or unreadable file; see readSessionUsage.
		}
	}
	if (read === 0) return undefined;
	return foldTools(records, { sessionId, secret });
}

/**
 * Tool usage for each of `sessionIds`. A session with no transcript, or none
 * readable, is absent, and so keeps whatever an earlier sync stored.
 */
export async function toolsForSessions(
	env: NodeJS.ProcessEnv,
	sessionIds: Iterable<string>,
	secret: string,
): Promise<Map<string, SessionTools | null>> {
	const wanted = new Set(sessionIds);
	const tools = new Map<string, SessionTools | null>();
	const found = await findTranscripts(claudeConfigDir(env), wanted);
	for (const [id, paths] of found) {
		const read = await readSessionTools(paths, id, secret);
		if (read !== undefined) tools.set(id, read);
	}
	return tools;
}

/**
 * Each line `contextRecordOf` can use, from one transcript (ONL-380). Only a
 * line naming a usage, a compaction boundary or a user record is parsed;
 * the rest are skipped unparsed, as in eachUsageRecord.
 */
async function eachContextRecord(
	path: string,
	onRecord: (record: ContextRecord) => void,
): Promise<void> {
	const stream = createReadStream(path, { encoding: "utf8" });
	const lines = createInterface({
		input: stream,
		crlfDelay: Number.POSITIVE_INFINITY,
	});
	try {
		for await (const line of lines) {
			if (
				!line.includes('"usage"') &&
				!line.includes('"compact_boundary"') &&
				!line.includes('"type":"user"')
			) {
				continue;
			}
			let parsed: unknown;
			try {
				parsed = JSON.parse(line);
			} catch {
				continue;
			}
			const record = contextRecordOf(parsed);
			if (record !== null) onRecord(record);
		}
	} finally {
		lines.close();
		stream.destroy();
	}
}

/**
 * One session's context from its main transcript, `<id>.jsonl`. Subagents'
 * files hold their own contexts, not the session's, and are never opened.
 * Undefined when there is no main transcript or it can't be read, which
 * sync sends as no `context` at all, so what was stored before stays.
 */
export async function readSessionContext(
	files: string[],
	sessionId: string,
): Promise<SessionContext | null | undefined> {
	const main = files.find((path) => basename(path) === `${sessionId}.jsonl`);
	if (main === undefined) return undefined;
	const records: ContextRecord[] = [];
	try {
		await eachContextRecord(main, (record) => records.push(record));
	} catch {
		return undefined;
	}
	return foldContext(records);
}

/**
 * Context for each of `sessionIds`. A session with no readable main
 * transcript is absent, and so keeps whatever an earlier sync stored.
 */
export async function contextForSessions(
	env: NodeJS.ProcessEnv,
	sessionIds: Iterable<string>,
): Promise<Map<string, SessionContext | null>> {
	const wanted = new Set(sessionIds);
	const context = new Map<string, SessionContext | null>();
	const found = await findTranscripts(claudeConfigDir(env), wanted);
	for (const [id, paths] of found) {
		const read = await readSessionContext(paths, id);
		if (read !== undefined) context.set(id, read);
	}
	return context;
}

/** Whether `path` is a subagent's transcript, `<id>/subagents/agent-*.jsonl`. */
function isAgentFile(path: string): boolean {
	const name = basename(path);
	return (
		basename(dirname(path)) === "subagents" &&
		name.startsWith("agent-") &&
		name.endsWith(".jsonl")
	);
}

/**
 * The meta file beside an agent's transcript, through `metaOf`, or null when
 * there is none or it can't be read or parsed.
 */
async function readMeta(agentFile: string): Promise<SubagentMeta | null> {
	try {
		const text = await readFile(
			agentFile.replace(/\.jsonl$/, ".meta.json"),
			"utf8",
		);
		return metaOf(JSON.parse(text));
	} catch {
		return null;
	}
}

/**
 * Each line of one agent's transcript, through `agentLineOf`: its top-level
 * timestamp and, by `narrow`, its usage. Only a line naming a timestamp is
 * parsed.
 */
async function readAgentLines(path: string): Promise<AgentLine[]> {
	const out: AgentLine[] = [];
	const stream = createReadStream(path, { encoding: "utf8" });
	const lines = createInterface({
		input: stream,
		crlfDelay: Number.POSITIVE_INFINITY,
	});
	try {
		for await (const line of lines) {
			if (!line.includes('"timestamp"')) continue;
			let parsed: unknown;
			try {
				parsed = JSON.parse(line);
			} catch {
				continue;
			}
			out.push(agentLineOf(parsed, narrow));
		}
	} finally {
		lines.close();
		stream.destroy();
	}
	return out;
}

/**
 * One session's subagents (ONL-382), from each `subagents/agent-*.jsonl` and
 * the meta file beside it. The main transcript is never opened. Null when
 * the session has no agent file: it ran none. Undefined when it has some and
 * none could be read, which sync sends as no `subagents` at all, so what was
 * stored before stays.
 */
export async function readSessionSubagents(
	files: string[],
): Promise<SessionSubagents | null | undefined> {
	const agentFiles = files.filter(isAgentFile);
	if (agentFiles.length === 0) return null;
	const runs: SubagentRun[] = [];
	for (const path of agentFiles) {
		try {
			const lines = await readAgentLines(path);
			runs.push({ meta: await readMeta(path), lines });
		} catch {
			// A rotated, deleted or unreadable file; see readSessionUsage.
		}
	}
	if (runs.length === 0) return undefined;
	return foldSubagents(runs);
}

/**
 * Subagents for each of `sessionIds`. A session with no transcript, or no
 * readable agent file among several, is absent, and so keeps whatever an
 * earlier sync stored.
 */
export async function subagentsForSessions(
	env: NodeJS.ProcessEnv,
	sessionIds: Iterable<string>,
): Promise<Map<string, SessionSubagents | null>> {
	const wanted = new Set(sessionIds);
	const subagents = new Map<string, SessionSubagents | null>();
	const found = await findTranscripts(claudeConfigDir(env), wanted);
	for (const [id, paths] of found) {
		const read = await readSessionSubagents(paths);
		if (read !== undefined) subagents.set(id, read);
	}
	return subagents;
}
