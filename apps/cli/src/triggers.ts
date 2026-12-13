import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	type TTrigger,
	ZTiming,
	ZTriggerKind,
	ZTriggerRecord,
} from "@onlooker/lesson-triggers";
import type { ApiClient } from "./api";
import { onlookerDir } from "./config";
import { CliError } from "./errors";
import { atomicWrite } from "./pool";

/**
 * This machine's copy of the account's triggers.
 *
 * A trigger is a pattern a person attached to a pool lesson so the lesson can
 * surface when a matching command runs. The API holds them; this file is what
 * `playbook --armed` reads, so it works offline and costs no request.
 *
 * Keyed by nothing: the file is the whole list as of `pulled_at`, replaced on
 * every pull. `mergeTrigger` writes one change through without a pull, so a
 * trigger a person just added is armed before the next sync.
 */
export function triggersPath(env: NodeJS.ProcessEnv = process.env): string {
	return join(onlookerDir(env), "triggers", "triggers.json");
}

export interface TriggerFile {
	/** When the list was last pulled, or "" if it only holds local writes. */
	pulled_at: string;
	triggers: TTrigger[];
}

export type TriggerReading =
	| { kind: "trigger"; trigger: TTrigger }
	/** A `kind` or `timing` this version does not know: skipped, not refused. */
	| { kind: "unknown" }
	| { kind: "invalid" };

/**
 * One entry as this version reads it.
 *
 * The API will grow: a "before" timing and an owner are both planned. An entry
 * with a key this version does not know keeps its known fields. An entry whose
 * kind or timing it does not know is skipped, because arming a "before"
 * trigger as "after", or a kind as one it is not, would show a lesson at the
 * wrong moment. Anything else wrong with an entry still makes it invalid.
 */
export function readTriggerEntry(entry: unknown): TriggerReading {
	const result = ZTriggerRecord.safeParse(entry);
	if (result.success) return { kind: "trigger", trigger: result.data };
	if (typeof entry === "object" && entry !== null) {
		const { kind, timing } = entry as Record<string, unknown>;
		const newKind =
			typeof kind === "string" && !ZTriggerKind.safeParse(kind).success;
		const newTiming =
			typeof timing === "string" && !ZTiming.safeParse(timing).success;
		if (newKind || newTiming) return { kind: "unknown" };
	}
	return { kind: "invalid" };
}

/** The triggers this version understands, or null if one is invalid. */
function readEntries(entries: unknown[]): TTrigger[] | null {
	const triggers: TTrigger[] = [];
	for (const entry of entries) {
		const reading = readTriggerEntry(entry);
		if (reading.kind === "invalid") return null;
		if (reading.kind === "trigger") triggers.push(reading.trigger);
	}
	return triggers;
}

/** A parsed file, or null if it is not one. */
function parseFile(raw: unknown): TriggerFile | null {
	if (typeof raw !== "object" || raw === null) return null;
	const { pulled_at, triggers } = raw as Record<string, unknown>;
	if (typeof pulled_at !== "string" || !Array.isArray(triggers)) return null;
	const parsed = readEntries(triggers);
	return parsed === null ? null : { pulled_at, triggers: parsed };
}

/**
 * The file, or null if there is none.
 *
 * Throws a `CliError` for a file that exists but cannot be trusted. The
 * message names the path and nothing from inside: a pattern is whatever a
 * person typed, and this message can reach a log or an error report.
 */
export function readTriggers(
	env: NodeJS.ProcessEnv = process.env,
): TriggerFile | null {
	const path = triggersPath(env);
	if (!existsSync(path)) return null;

	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(path, "utf8"));
	} catch {
		throw new CliError(
			`${path} is not valid JSON. Run \`onlooker sync\` to pull it again.`,
		);
	}
	const file = parseFile(raw);
	if (file === null) {
		throw new CliError(
			`${path} holds an entry that is not a trigger. Run \`onlooker sync\` to pull it again.`,
		);
	}
	return file;
}

export function writeTriggers(
	file: TriggerFile,
	env: NodeJS.ProcessEnv = process.env,
): void {
	const path = triggersPath(env);
	mkdirSync(dirname(path), { recursive: true });
	atomicWrite(path, `${JSON.stringify(file, null, 2)}\n`);
}

/**
 * Write one trigger through: replace the entry with its id, or append.
 *
 * `pulled_at` stays as it was, because this did not pull anything. With no
 * file yet it is "", which reads as "never pulled". The caller parses the
 * server's reply with `readTriggerEntry` first, so only a trigger this version
 * understands is written.
 */
export function mergeTrigger(
	trigger: TTrigger,
	env: NodeJS.ProcessEnv = process.env,
): void {
	const current = readTriggers(env) ?? { pulled_at: "", triggers: [] };
	const at = current.triggers.findIndex((t) => t.id === trigger.id);
	const triggers =
		at === -1
			? [...current.triggers, trigger]
			: current.triggers.map((t, i) => (i === at ? trigger : t));
	writeTriggers({ pulled_at: current.pulled_at, triggers }, env);
}

/**
 * Take one trigger out of the file, for a server change this version cannot
 * write through: the old copy would arm a pattern or status that is no longer
 * true. No file, or no entry with that id, is nothing to do.
 */
export function dropTrigger(
	id: string,
	env: NodeJS.ProcessEnv = process.env,
): void {
	const current = readTriggers(env);
	if (current === null || !current.triggers.some((t) => t.id === id)) return;
	writeTriggers(
		{
			pulled_at: current.pulled_at,
			triggers: current.triggers.filter((t) => t.id !== id),
		},
		env,
	);
}

export type TriggerPull =
	| {
			kind: "pulled";
			count: number;
			/** Triggers of a kind or timing this version does not know. */
			skipped: number;
	  }
	| { kind: "failed"; message: string };

/**
 * Replace the local list with the account's.
 *
 * Never throws and never touches the file on failure: a sync that cannot reach
 * the API still has the last good list to arm from.
 */
export async function pullTriggers(
	client: Pick<ApiClient, "listTriggers">,
	env: NodeJS.ProcessEnv = process.env,
	now: () => Date = () => new Date(),
): Promise<TriggerPull> {
	try {
		const reply = await client.listTriggers();
		const triggers = (reply as { triggers?: unknown } | null)?.triggers;
		if (!Array.isArray(triggers)) {
			return { kind: "failed", message: "the API returned no trigger list" };
		}
		// Checked before the write, so a malformed response is a failed pull
		// rather than a file readTriggers then refuses. A trigger of a kind or
		// timing this version does not know is left out, not a failure: the
		// rest still arm.
		const checked = readEntries(triggers);
		if (checked === null) {
			return {
				kind: "failed",
				message: "the API returned a trigger this version cannot read",
			};
		}
		writeTriggers({ pulled_at: now().toISOString(), triggers: checked }, env);
		return {
			kind: "pulled",
			count: checked.length,
			skipped: triggers.length - checked.length,
		};
	} catch (error) {
		return {
			kind: "failed",
			message: error instanceof Error ? error.message : String(error),
		};
	}
}
