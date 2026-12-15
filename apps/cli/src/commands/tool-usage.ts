import { type ApiClient, createClient } from "../api";
import {
	type CliConfig,
	readConfig,
	readStoredConfig,
	writeConfig,
} from "../config";
import { CliError } from "../errors";
import { claudeConfigDir } from "../transcripts";
import { muted, ok, PLAIN, type Theme, warn } from "../ui";

export interface ToolUsageDeps {
	env?: NodeJS.ProcessEnv;
	fetchImpl?: typeof fetch;
	theme?: Theme;
}

/** What `on` prints, so the choice is made knowing what it sends. */
export function whatIsSent(env: NodeJS.ProcessEnv): string {
	return [
		"Each sync then sends, per session: tool names, whether each call failed, and when; no commands, file names, prompts or replies.",
		"Shell calls also send the program's name when it's a common one (git, pnpm, …).",
		"Repeated calls are matched by a code made on this machine, which can't be turned back into the call.",
		"Turn it off with `onlooker tool-usage off`, which also clears what this machine sent.",
		"",
		"They are read on this machine from Claude Code's transcripts in",
		`  ${claudeConfigDir(env)}`,
	].join("\n");
}

/** One line for `status` and this command. */
export function describeToolUsage(config: CliConfig, theme: Theme): string {
	if (config.toolUsagePending === "clear") {
		// Turned back on before an `off`'s clearing went through: the choice
		// is on, and the sync that retries the clearing sends no tools.
		return config.toolUsage === true
			? warn(
					theme,
					"on - tool usage sent earlier is cleared first, on the next sync",
				)
			: warn(theme, "off, clearing pending - the next sync retries it");
	}
	if (config.toolUsage === true) return ok(theme, "on");
	return `off ${muted(theme, "- `onlooker tool-usage on` to send tool names and failures")}`;
}

/**
 * `onlooker tool-usage on|off|status`. No argument means `status`.
 *
 * `off` records the choice before it asks the API to clear, so a sync that
 * runs while the request is failing reads no transcript.
 */
export async function toolUsage(
	action: string | undefined,
	{ env = process.env, fetchImpl, theme = PLAIN }: ToolUsageDeps = {},
): Promise<string> {
	if (action !== undefined && !["on", "off", "status"].includes(action)) {
		throw new CliError(
			`unknown action: ${action}. Use onlooker tool-usage on, off or status.`,
		);
	}
	if (action === "on") {
		writeConfig({ ...readStoredConfig(env), toolUsage: true }, env);
		return `Tool usage: ${describeToolUsage(readConfig(env), theme)}\n\n${whatIsSent(env)}`;
	}
	if (action === "off") {
		writeConfig({ ...readStoredConfig(env), toolUsage: false }, env);
		const cleared = await clearSent(env, fetchImpl);
		const line = `Tool usage: ${describeToolUsage(readConfig(env), theme)}`;
		return cleared === null ? line : `${line}\n${cleared}`;
	}
	const config = readConfig(env);
	const line = `Tool usage: ${describeToolUsage(config, theme)}`;
	return config.toolUsage === true
		? `${line}\nReads transcripts in ${claudeConfigDir(env)}`
		: line;
}

/**
 * Ask the API to clear this machine's tool usage, and record the outcome. A
 * note to print, or null when the machine is not linked and nothing could
 * have been sent from it.
 */
async function clearSent(
	env: NodeJS.ProcessEnv,
	fetchImpl?: typeof fetch,
): Promise<string | null> {
	const config = readConfig(env);
	if (!config.machineToken) return null;
	return (
		await clearToolUsageWith(
			createClient(config.apiBaseUrl, config.machineToken, fetchImpl),
			env,
		)
	).note;
}

/**
 * The clearing itself, through a client the caller already has: this
 * command's own, or `sync`'s when it retries one left pending. Records the
 * outcome either way, so a refusal leaves `toolUsagePending` set.
 */
export async function clearToolUsageWith(
	client: Pick<ApiClient, "clearSessionTools">,
	env: NodeJS.ProcessEnv,
): Promise<{ cleared: boolean; note: string }> {
	try {
		const { cleared } = await client.clearSessionTools();
		const { toolUsagePending: _done, ...rest } = readStoredConfig(env);
		writeConfig(rest, env);
		return {
			cleared: true,
			note: `Cleared the tool usage of ${cleared} ${cleared === 1 ? "session" : "sessions"} this machine sent.`,
		};
	} catch (error) {
		writeConfig({ ...readStoredConfig(env), toolUsagePending: "clear" }, env);
		return {
			cleared: false,
			note: `Could not clear the tool usage this machine sent: ${(error as Error).message}. Clearing pending; the next sync retries it.`,
		};
	}
}
