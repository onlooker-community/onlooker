import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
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
