import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	globToRegexSource,
	type TTrigger,
	type TTriggerKind,
	validatePattern,
} from "@onlooker/lesson-triggers";
import { ZLesson } from "@onlooker-community/lesson-contract";
import { ApiError, createClient } from "../api";
import { readConfig } from "../config";
import { CliError } from "../errors";
import { migrateLegacyPool, mirrorDir } from "../pool";
import {
	dropTrigger,
	mergeTrigger,
	readTriggerEntry,
	readTriggers,
} from "../triggers";
import { accent, muted, ok, PLAIN, type Theme, warn } from "../ui";

export interface TriggerDeps {
	env?: NodeJS.ProcessEnv;
	fetchImpl?: typeof fetch;
	/** Where `add --file` looks for tracked files. */
	cwd?: string;
	theme?: Theme;
	/** The clock `list` measures the last pull against. */
	now?: () => Date;
}

const ACTIONS = "add, list, edit or retire";

/** How many matching files `add --file` names. */
const DRY_RUN_LISTED = 5;

/**
 * One sentence per refusal the API makes, keyed by the code it sends.
 *
 * A refusal this does not name falls through to the API's own message, which
 * for a pattern is the reason `validatePattern` gives and never the pattern.
 */
const REFUSALS: Record<string, string> = {
	lesson_not_found:
		"No lesson of yours has that id. Triggers can only point at lessons you wrote.",
	trigger_not_found:
		"No trigger of yours has that id. `onlooker trigger list` shows yours.",
	trigger_limit:
		"That lesson already has as many active triggers as it can take. Retire one first.",
	trigger_too_large: "That trigger is too large to store.",
};

/**
 * `onlooker trigger add|list|edit|retire`.
 *
 * A trigger is a pattern a person attaches to a lesson they wrote, so the
 * lesson is shown after a matching command runs or a matching file changes.
 * The API holds them; every change is written through to the local file so it
 * is armed before the next sync.
 */
export async function trigger(
	args: string[],
	{
		env = process.env,
		fetchImpl,
		cwd = process.cwd(),
		theme = PLAIN,
		now = () => new Date(),
	}: TriggerDeps = {},
): Promise<string> {
	const [action, ...rest] = args;
	switch (action) {
		case "add":
			return await add(rest, { env, fetchImpl, cwd, theme });
		case "list":
			return list(rest[0], { env, theme, now });
		case "edit":
			return await edit(rest, { env, fetchImpl, cwd, theme });
		case "retire":
			return await retire(rest, { env, fetchImpl, theme });
		default:
			throw new CliError(
				action === undefined
					? `Say what to do: onlooker trigger ${ACTIONS}.`
					: `unknown action: ${action}. Use onlooker trigger ${ACTIONS}.`,
			);
	}
}

type Run = Required<Pick<TriggerDeps, "env" | "theme">> &
	Pick<TriggerDeps, "fetchImpl" | "cwd">;

/** A client for the linked machine, or the same refusal `sync` gives. */
function clientFor(env: NodeJS.ProcessEnv, fetchImpl?: typeof fetch) {
	const config = readConfig(env);
	if (!config.machineToken) {
		throw new CliError(
			"This machine is not linked. Mint a token on the Machines page and run `onlooker link`.",
		);
	}
	return createClient(config.apiBaseUrl, config.machineToken, fetchImpl);
}

/** Say a refusal in one sentence when this command has one for it. */
async function refusal<T>(request: () => Promise<T>): Promise<T> {
	try {
		return await request();
	} catch (error) {
		if (error instanceof ApiError) {
			const code = "code" in error.failure ? error.failure.code : undefined;
			const sentence = code === undefined ? undefined : REFUSALS[code];
			if (sentence !== undefined) throw new CliError(sentence);
		}
		throw error;
	}
}

type WriteThrough =
	| { saved: TTrigger; warning: string | null }
	| { saved: null; warning: string };

/**
 * Write the trigger the server sent back into the local file.
 *
 * The reply is read the way a pull is, because the API may be newer than this
 * CLI: a trigger it cannot read, or of a kind or timing it does not know, is
 * not written, and the old local copy of that id is dropped so a stale pattern
 * or a retired trigger is not left armed. The next sync settles it.
 *
 * A file that cannot be trusted is a warning, not a failure: the server is the
 * source of truth and the next sync replaces the file.
 */
function writeThrough(
	reply: unknown,
	id: string | undefined,
	env: NodeJS.ProcessEnv,
	theme: Theme,
): WriteThrough {
	const reading = readTriggerEntry(reply);
	try {
		if (reading.kind !== "trigger") {
			if (id !== undefined) dropTrigger(id, env);
			return {
				saved: null,
				warning: `${warn(theme, "○")} The API saved it, but this version of onlooker cannot read the trigger it sent back, so it is not armed on this machine. Update onlooker, then run \`onlooker sync\`.`,
			};
		}
		mergeTrigger(reading.trigger, env);
		return { saved: reading.trigger, warning: null };
	} catch (error) {
		if (!(error instanceof CliError)) throw error;
		const warning = `${warn(theme, "○")} The trigger is not saved on this machine yet: ${error.message}`;
		return reading.kind === "trigger"
			? { saved: reading.trigger, warning }
			: { saved: null, warning };
	}
}

/** Why `--file` and `edit` refuse a pattern that arrived as several words. */
const ONE_FILE_PATTERN =
	"A file pattern is one argument. Quote it so the shell passes it as typed instead of expanding it into paths.";

/**
 * The pattern several arguments make for this kind.
 *
 * A command pattern is the words joined, quoted or not. A file pattern is one
 * argument: more than one is almost always a glob the shell expanded, and
 * keeping the first path would save a different trigger than the one typed.
 */
function checked(kind: TTriggerKind, words: string[]): string {
	if (kind === "file" && words.length > 1) throw new CliError(ONE_FILE_PATTERN);
	const result = validatePattern(kind, words.join(" "));
	if (!result.ok) throw new CliError(`Not a usable pattern: ${result.reason}.`);
	return result.pattern;
}

/** What `add` and `edit` show about a saved trigger before it ever fires. */
function preview(saved: TTrigger, cwd: string, theme: Theme): string[] {
	return saved.kind === "file"
		? dryRun(saved.pattern, cwd)
		: [
				`It fires after a command that starts with: ${saved.pattern}`,
				muted(theme, "Those words must lead the command."),
			];
}

/** Tracked files in `cwd` the glob matches, or null outside a git checkout. */
function trackedMatches(pattern: string, cwd: string): string[] | null {
	let listing: string;
	try {
		// From the repository root, with root-relative paths: a file pattern is
		// relative to the repository, whichever directory this ran from.
		listing = execFileSync(
			"git",
			["ls-files", "-z", "--full-name", "--", ":/"],
			{
				cwd,
				encoding: "utf8",
				stdio: ["ignore", "pipe", "ignore"],
				maxBuffer: 64 * 1024 * 1024,
			},
		);
	} catch {
		return null;
	}
	const matcher = new RegExp(globToRegexSource(pattern));
	return listing
		.split("\0")
		.filter((file) => file !== "" && matcher.test(file));
}

function dryRun(pattern: string, cwd: string): string[] {
	const matches = trackedMatches(pattern, cwd);
	if (matches === null) {
		return ["Not a git checkout here, so there is no dry run."];
	}
	const lines = [
		`It matches ${matches.length} tracked ${matches.length === 1 ? "file" : "files"} here.`,
		...matches.slice(0, DRY_RUN_LISTED).map((file) => `  ${file}`),
	];
	if (matches.length > DRY_RUN_LISTED) {
		lines.push(`  and ${matches.length - DRY_RUN_LISTED} more`);
	}
	if (matches.length === 0)
		lines.push("This pattern matches nothing here yet.");
	return lines;
}

const ADD_USAGE =
	"Usage: onlooker trigger add <lesson-id> --file <pattern> | --command <pattern>. Give exactly one of the two, and quote the pattern so the shell passes it as typed.";

/**
 * `add`'s arguments: the lesson id, then one flag, then the pattern.
 *
 * `--command` takes every argument after it, so an unquoted
 * `--command pnpm generate:migrations` saves both words, as `edit` does. The
 * other flag anywhere after the first is both flags, not part of a pattern.
 */
function addArgs(args: string[]): {
	lessonId: string;
	kind: TTriggerKind;
	words: string[];
} {
	const [lessonId, flag, ...words] = args;
	if (
		lessonId === undefined ||
		lessonId.startsWith("--") ||
		(flag !== "--file" && flag !== "--command") ||
		words.includes(flag === "--file" ? "--command" : "--file")
	) {
		throw new CliError(ADD_USAGE);
	}
	if (words.length === 0 || words[0]?.startsWith("--")) {
		throw new CliError(`${flag} needs a pattern after it.`);
	}
	return { lessonId, kind: flag === "--file" ? "file" : "command", words };
}

async function add(
	args: string[],
	{ env, fetchImpl, cwd, theme }: Run,
): Promise<string> {
	const { lessonId, kind, words } = addArgs(args);
	// Before the network and before the link check, so a bad pattern never
	// leaves this machine.
	const pattern = checked(kind, words);

	const client = clientFor(env, fetchImpl);
	const reply = await refusal(() =>
		client.createTrigger({
			lesson_id: lessonId,
			kind,
			pattern,
			author: "person",
		}),
	);

	const { saved, warning } = writeThrough(reply.trigger, undefined, env, theme);
	if (saved === null) {
		return [
			`${ok(theme, "✓")} Added a trigger to lesson ${lessonId}.`,
			warning,
		].join("\n");
	}
	const lines = [
		`${ok(theme, "✓")} Added ${accent(theme, saved.id)} to lesson ${lessonId}: ${saved.kind} ${saved.pattern}`,
		...preview(saved, cwd ?? process.cwd(), theme),
	];
	if (warning !== null) lines.push(warning);
	return lines.join("\n");
}

/**
 * The kind of a trigger the local file does not hold, from the API's list.
 *
 * Only asked when the pattern arrived as several words: those can be a command
 * pattern or a file glob the shell expanded, and only the kind tells which.
 */
async function kindOnServer(
	client: ReturnType<typeof clientFor>,
	id: string,
): Promise<TTriggerKind | null> {
	const { triggers } = await refusal(() => client.listTriggers());
	const entry = Array.isArray(triggers)
		? triggers.find(
				(t: unknown) =>
					typeof t === "object" &&
					t !== null &&
					(t as { id?: unknown }).id === id,
			)
		: undefined;
	if (entry === undefined) throw new CliError(REFUSALS.trigger_not_found);
	const reading = readTriggerEntry(entry);
	if (reading.kind === "unknown") {
		throw new CliError(
			"This version of onlooker cannot edit that trigger. Update onlooker first.",
		);
	}
	// A record this version cannot read leaves the API to check the pattern.
	return reading.kind === "trigger" ? reading.trigger.kind : null;
}

async function edit(
	args: string[],
	{ env, fetchImpl, cwd, theme }: Run,
): Promise<string> {
	const [id, ...words] = args;
	if (id === undefined || words.length === 0) {
		throw new CliError(
			"Usage: onlooker trigger edit <trigger-id> <pattern>. Quote the pattern so the shell passes it as typed.",
		);
	}
	const raw = words.join(" ").trim();

	// The kind decides what a valid pattern is. The local file knows it; when
	// the file is missing or unreadable the API checks against its own copy,
	// but a pattern neither kind accepts is refused here all the same.
	let known: TTrigger | undefined;
	try {
		known = readTriggers(env)?.triggers.find((t) => t.id === id);
	} catch (error) {
		if (!(error instanceof CliError)) throw error;
	}
	let pattern = raw;
	if (known) {
		pattern = checked(known.kind, words);
	} else {
		const file = validatePattern("file", raw);
		const command = validatePattern("command", raw);
		if (!file.ok && !command.ok) {
			// This machine does not know the trigger's kind, so either reason
			// alone could be about the other kind's rules.
			throw new CliError(
				`Not a usable pattern for either kind of trigger. As a file pattern, ${file.reason}; as a command pattern, ${command.reason}.`,
			);
		}
	}

	const client = clientFor(env, fetchImpl);
	if (!known && words.length > 1) {
		const kind = await kindOnServer(client, id);
		if (kind !== null) pattern = checked(kind, words);
	}
	const reply = await refusal(() => client.updateTrigger(id, { pattern }));

	const { saved, warning } = writeThrough(reply.trigger, id, env, theme);
	if (saved === null) {
		return [`${ok(theme, "✓")} Edited ${accent(theme, id)}.`, warning].join(
			"\n",
		);
	}
	const lines = [
		`${ok(theme, "✓")} Edited ${accent(theme, saved.id)}: ${saved.kind} ${saved.pattern} (revision ${saved.revision})`,
		...preview(saved, cwd ?? process.cwd(), theme),
	];
	if (warning !== null) lines.push(warning);
	return lines.join("\n");
}

async function retire(
	args: string[],
	{ env, fetchImpl, theme }: Run,
): Promise<string> {
	const [id] = args;
	if (id === undefined) {
		throw new CliError("Usage: onlooker trigger retire <trigger-id>.");
	}
	const client = clientFor(env, fetchImpl);
	const reply = await refusal(() =>
		client.updateTrigger(id, { status: "retired" }),
	);

	const { saved, warning } = writeThrough(reply.trigger, id, env, theme);
	const lines = [
		`${ok(theme, "✓")} Retired ${accent(theme, saved?.id ?? id)}.`,
	];
	if (warning !== null) lines.push(warning);
	return lines.join("\n");
}

/**
 * The first line of a mirrored lesson's claim, or null if it is not there.
 *
 * Read the way `playbook` reads the mirror: after the legacy pool is moved
 * over, and only a record the lesson contract accepts.
 */
function claimOf(lessonId: string, env: NodeJS.ProcessEnv): string | null {
	try {
		const parsed = ZLesson.safeParse(
			JSON.parse(
				readFileSync(join(mirrorDir(env), `${lessonId}.json`), "utf8"),
			),
		);
		return parsed.success ? parsed.data.claim.split("\n")[0] : null;
	} catch {
		return null;
	}
}

function ago(from: Date, to: Date): string {
	const seconds = Math.max(
		0,
		Math.round((to.getTime() - from.getTime()) / 1000),
	);
	if (seconds < 60) return "just now";
	const unit = (n: number, word: string) =>
		`${n} ${word}${n === 1 ? "" : "s"} ago`;
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return unit(minutes, "minute");
	const hours = Math.round(minutes / 60);
	if (hours < 48) return unit(hours, "hour");
	return unit(Math.round(hours / 24), "day");
}

function list(
	lessonId: string | undefined,
	{ env, theme, now }: Required<Pick<TriggerDeps, "env" | "theme" | "now">>,
): string {
	// First, so a machine that pulled before the rename still finds its claims.
	migrateLegacyPool(env);
	const file = readTriggers(env);
	const shown = (file?.triggers ?? []).filter(
		(t) => lessonId === undefined || t.lesson_id === lessonId,
	);

	const lines: string[] = [];
	if (shown.length === 0) {
		lines.push(
			lessonId === undefined
				? "No triggers yet. Add one with `onlooker trigger add`."
				: "No triggers on that lesson.",
		);
	}
	for (const t of shown) {
		const claim = claimOf(t.lesson_id, env);
		lines.push(
			`${accent(theme, t.id)}  ${t.kind}  ${t.pattern}  ${muted(theme, `revision ${t.revision}, ${t.status}`)}`,
			`  ${claim ?? muted(theme, `lesson not mirrored on this machine (${t.lesson_id})`)}`,
		);
	}

	const pulled = file?.pulled_at ? new Date(file.pulled_at) : null;
	lines.push(
		"",
		pulled === null || Number.isNaN(pulled.getTime())
			? "Never pulled; run onlooker sync"
			: `Pulled ${ago(pulled, now())}`,
	);
	return lines.join("\n");
}
