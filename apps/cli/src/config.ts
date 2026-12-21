import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CliError } from "./errors";

/**
 * Where the CLI keeps the machine token, and which API it talks to.
 *
 * Deliberately one flat JSON file rather than a config library. There are a handful
 * of settings; a library would be more code than the thing it configures.
 */
export interface CliConfig {
	apiBaseUrl: string;
	machineToken?: string;
	/**
	 * Whether this machine may report the CLI's own crashes. Absent until
	 * someone runs `onlooker crash-reports on|off`; absent and false both mean
	 * nothing is sent.
	 */
	crashReports?: boolean;
	/**
	 * Whether `sync` may upload labels derived from this machine's git
	 * remotes (ONL-197). Absent until `onlooker project-labels on|off`;
	 * absent and false both mean nothing is sent.
	 */
	projectLabels?: boolean;
	/**
	 * Set when `off` could not delete what was uploaded. Every later sync
	 * retries the deletion, and uploads nothing, until it succeeds.
	 */
	projectLabelsPending?: "delete";
	/**
	 * Whether `sync` may read this machine's prompts to title its sessions
	 * (ONL-340). Absent until `onlooker session-titles on|off`; absent and
	 * false both mean no prompt text is read or sent.
	 */
	sessionTitles?: boolean;
	/**
	 * Set when `off` could not clear the titles already sent. Every later
	 * sync retries the clearing first, and sends no titles until it succeeds.
	 */
	sessionTitlesPending?: "clear";
	/**
	 * Whether `sync` may read token counts from Claude Code's transcripts and
	 * send them (ONL-343). Absent until `onlooker usage on|off`; absent and
	 * false both mean no transcript is opened and no count is sent.
	 */
	usage?: boolean;
	/**
	 * Set when `off` could not clear the counts already sent. Every later
	 * sync retries the clearing first, and sends no counts until it succeeds.
	 */
	usagePending?: "clear";
	/**
	 * Whether `sync` may read tool names and failures from Claude Code's
	 * transcripts and send them (ONL-355). Absent until `onlooker tool-usage
	 * on|off`; absent and false both mean no transcript is opened for tools.
	 */
	toolUsage?: boolean;
	/**
	 * Set when `off` could not clear the tool usage already sent. Every later
	 * sync retries the clearing first, and sends no tools until it succeeds.
	 */
	toolUsagePending?: "clear";
	/**
	 * 32 random bytes, hex. Keys the codes that match repeated calls; made on
	 * first use, kept across `off`, and never sent or printed.
	 */
	toolUsageSecret?: string;
	/**
	 * Whether `sync` may read each session's repository and send its branch
	 * and commit counts (ONL-360). Absent until `onlooker git-context on|off`;
	 * absent and false both mean no git command runs for it.
	 */
	gitContext?: boolean;
	/**
	 * Set when `off` could not clear the git context already sent. Every later
	 * sync retries the clearing first, and sends none until it succeeds.
	 */
	gitContextPending?: "clear";
	/**
	 * Whether `sync` may read how long plugin runs took from the event log and
	 * send them (ONL-368). Absent until `onlooker plugin-timing on|off`; absent
	 * and false both mean no run event's payload is read.
	 */
	pluginTiming?: boolean;
	/**
	 * Set when `off` could not clear the run times already sent. Every later
	 * sync retries the clearing first, and sends none until it succeeds.
	 */
	pluginTimingPending?: "clear";
	/**
	 * Whether `sync` may read how tribunal and assayer judged work from the
	 * event log and send it as counts (ONL-374). Absent until `onlooker
	 * quality on|off`; absent and false both mean no tribunal or assayer
	 * payload is read.
	 */
	quality?: boolean;
	/**
	 * Set when `off` could not clear the quality counts already sent. Every
	 * later sync retries the clearing first, and sends none until it succeeds.
	 */
	qualityPending?: "clear";
	/**
	 * Whether `sync` may read plugins' own model calls (onlooker.llm.*) from
	 * the event log and send them as counts (ONL-376). Absent until
	 * `onlooker overhead on|off`; absent and false both mean no
	 * onlooker.llm.* payload is read.
	 */
	overhead?: boolean;
	/**
	 * Set when `off` could not clear the overhead counts already sent. Every
	 * later sync retries the clearing first, and sends none until it succeeds.
	 */
	overheadPending?: "clear";
	/**
	 * Whether `sync` may read each reported session's main transcript for
	 * its context sizes and compactions (ONL-380). Absent until `onlooker
	 * context on|off`; absent and false both mean no transcript is read for
	 * it.
	 */
	context?: boolean;
	/**
	 * Set when `off` could not clear the context sizes already sent. Every
	 * later sync retries the clearing first, and sends none until it succeeds.
	 */
	contextPending?: "clear";
	/**
	 * Whether `sync` may read each reported session's subagent transcripts
	 * and meta files for which kinds of agent ran, how long and what they
	 * used (ONL-382). Absent until `onlooker subagents on|off`; absent and
	 * false both mean no subagent file is read for it.
	 */
	subagents?: boolean;
	/**
	 * Set when `off` could not clear the subagent counts already sent. Every
	 * later sync retries the clearing first, and sends none until it succeeds.
	 */
	subagentsPending?: "clear";
}

const DEFAULT_API = "https://api.onlooker.dev";

/**
 * `$ONLOOKER_DIR`, or `~/.onlooker`. The ecosystem's plugins write here, so the
 * CLI reads its config from the same root it reads lessons from - one directory
 * to back up, one to delete.
 *
 * The `env` parameter is not decoration: it is what lets the tests run against a
 * temp directory instead of the developer's real home.
 */
export function onlookerDir(env: NodeJS.ProcessEnv = process.env): string {
	return env.ONLOOKER_DIR ?? join(homedir(), ".onlooker");
}

export function configPath(env: NodeJS.ProcessEnv = process.env): string {
	return join(onlookerDir(env), "cli.json");
}

/**
 * What is on disk, without `ONLOOKER_API_URL` applied.
 *
 * For a command that writes the file back. The override belongs to one
 * shell, and `readConfig` would hand it over as if it were stored, so a
 * write built on that would persist it for every later run.
 */
export function readStoredConfig(
	env: NodeJS.ProcessEnv = process.env,
): CliConfig {
	const { ONLOOKER_API_URL: _override, ...rest } = env;
	return readConfig(rest);
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): CliConfig {
	const path = configPath(env);
	let stored: Partial<CliConfig> = {};

	try {
		stored = JSON.parse(readFileSync(path, "utf8")) as Partial<CliConfig>;
	} catch (error) {
		// A missing file is the first-run case and means "no token yet". Anything
		// else - malformed JSON, a permissions problem - is a real fault, and
		// treating it as absent would silently discard a token the user pasted
		// and send them back to `onlooker link` with no idea why.
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			throw new CliError(
				`${path} could not be read: ${(error as Error).message}`,
			);
		}
	}

	return {
		apiBaseUrl: env.ONLOOKER_API_URL ?? stored.apiBaseUrl ?? DEFAULT_API,
		machineToken: stored.machineToken,
		// Only a real boolean. A hand-edited "yes" is not a recorded choice.
		crashReports:
			typeof stored.crashReports === "boolean"
				? stored.crashReports
				: undefined,
		projectLabels:
			typeof stored.projectLabels === "boolean"
				? stored.projectLabels
				: undefined,
		projectLabelsPending:
			stored.projectLabelsPending === "delete" ? "delete" : undefined,
		sessionTitles:
			typeof stored.sessionTitles === "boolean"
				? stored.sessionTitles
				: undefined,
		sessionTitlesPending:
			stored.sessionTitlesPending === "clear" ? "clear" : undefined,
		usage: typeof stored.usage === "boolean" ? stored.usage : undefined,
		usagePending: stored.usagePending === "clear" ? "clear" : undefined,
		toolUsage:
			typeof stored.toolUsage === "boolean" ? stored.toolUsage : undefined,
		toolUsagePending: stored.toolUsagePending === "clear" ? "clear" : undefined,
		toolUsageSecret:
			typeof stored.toolUsageSecret === "string" &&
			/^[0-9a-f]{64}$/.test(stored.toolUsageSecret)
				? stored.toolUsageSecret
				: undefined,
		gitContext:
			typeof stored.gitContext === "boolean" ? stored.gitContext : undefined,
		gitContextPending:
			stored.gitContextPending === "clear" ? "clear" : undefined,
		pluginTiming:
			typeof stored.pluginTiming === "boolean"
				? stored.pluginTiming
				: undefined,
		pluginTimingPending:
			stored.pluginTimingPending === "clear" ? "clear" : undefined,
		quality: typeof stored.quality === "boolean" ? stored.quality : undefined,
		qualityPending: stored.qualityPending === "clear" ? "clear" : undefined,
		overhead:
			typeof stored.overhead === "boolean" ? stored.overhead : undefined,
		overheadPending: stored.overheadPending === "clear" ? "clear" : undefined,
		context: typeof stored.context === "boolean" ? stored.context : undefined,
		contextPending: stored.contextPending === "clear" ? "clear" : undefined,
		subagents:
			typeof stored.subagents === "boolean" ? stored.subagents : undefined,
		subagentsPending: stored.subagentsPending === "clear" ? "clear" : undefined,
	};
}

/**
 * The secret that keys tool-call fingerprints: the stored one, or a new one
 * written once, 0600 like everything in this file.
 */
export function machineSecret(env: NodeJS.ProcessEnv = process.env): string {
	const stored = readStoredConfig(env);
	if (stored.toolUsageSecret) return stored.toolUsageSecret;
	const toolUsageSecret = randomBytes(32).toString("hex");
	writeConfig({ ...stored, toolUsageSecret }, env);
	return toolUsageSecret;
}

export function writeConfig(
	config: CliConfig,
	env: NodeJS.ProcessEnv = process.env,
): void {
	const path = configPath(env);
	mkdirSync(dirname(path), { recursive: true });
	// 0600 from the moment it exists. Writing world-readable and chmod-ing after
	// leaves a window where the token is readable by anyone on the machine.
	writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}
