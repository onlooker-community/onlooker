import { type ApiClient, createClient } from "../api";
import {
	type CliConfig,
	readConfig,
	readStoredConfig,
	writeConfig,
} from "../config";
import { CliError } from "../errors";
import { muted, ok, PLAIN, type Theme, warn } from "../ui";

export interface ContextDeps {
	env?: NodeJS.ProcessEnv;
	fetchImpl?: typeof fetch;
	theme?: Theme;
}

/** What `on` prints, so the choice is made knowing what it sends (ONL-380). */
export function whatIsSent(): string {
	return [
		"Each sync then sends, per session: how many requests it made and how large each request's context was, as counts in size bands with the largest; how many prompts came before the first compaction; and for each compaction, what started it, the context before and after, and how long it took.",
		"Only numbers leave this machine: no prompts, no replies, no summaries.",
		"Turn it off with `onlooker context off`, which also clears what this machine sent.",
		"",
		"They are read on this machine from Claude Code's own session transcripts.",
	].join("\n");
}

/** One line for `status` and this command. */
export function describeContext(config: CliConfig, theme: Theme): string {
	if (config.contextPending === "clear") {
		// Turned back on before an `off`'s clearing went through: the choice
		// is on, and the sync that retries the clearing sends no context.
		return config.context === true
			? warn(
					theme,
					"on - context sizes sent earlier are cleared first, on the next sync",
				)
			: warn(theme, "off, clearing pending - the next sync retries it");
	}
	if (config.context === true) return ok(theme, "on");
	return `off ${muted(theme, "- `onlooker context on` to send how full each session's context got")}`;
}

/**
 * `onlooker context on|off|status`. No argument means `status`.
 *
 * `off` records the choice before it asks the API to clear, so a sync that
 * runs while the request is failing reads no transcript for it.
 */
export async function contextCommand(
	action: string | undefined,
	{ env = process.env, fetchImpl, theme = PLAIN }: ContextDeps = {},
): Promise<string> {
	if (action !== undefined && !["on", "off", "status"].includes(action)) {
		throw new CliError(
			`unknown action: ${action}. Use onlooker context on, off or status.`,
		);
	}
	if (action === "on") {
		writeConfig({ ...readStoredConfig(env), context: true }, env);
		return `Context: ${describeContext(readConfig(env), theme)}\n\n${whatIsSent()}`;
	}
	if (action === "off") {
		writeConfig({ ...readStoredConfig(env), context: false }, env);
		const cleared = await clearSent(env, fetchImpl);
		const line = `Context: ${describeContext(readConfig(env), theme)}`;
		return cleared === null ? line : `${line}\n${cleared}`;
	}
	return `Context: ${describeContext(readConfig(env), theme)}`;
}

/**
 * Ask the API to clear this machine's context sizes, and record the
 * outcome. A note to print, or null when the machine is not linked and
 * nothing could have been sent from it.
 */
async function clearSent(
	env: NodeJS.ProcessEnv,
	fetchImpl?: typeof fetch,
): Promise<string | null> {
	const config = readConfig(env);
	if (!config.machineToken) return null;
	return (
		await clearContextWith(
			createClient(config.apiBaseUrl, config.machineToken, fetchImpl),
			env,
		)
	).note;
}

/**
 * The clearing itself, through a client the caller already has: this
 * command's own, or `sync`'s when it retries one left pending. Records the
 * outcome either way, so a refusal leaves `contextPending` set.
 */
export async function clearContextWith(
	client: Pick<ApiClient, "clearSessionContext">,
	env: NodeJS.ProcessEnv,
): Promise<{ cleared: boolean; note: string }> {
	try {
		const { cleared } = await client.clearSessionContext();
		const { contextPending: _done, ...rest } = readStoredConfig(env);
		writeConfig(rest, env);
		return {
			cleared: true,
			note: `Cleared the context sizes of ${cleared} ${cleared === 1 ? "session" : "sessions"} this machine sent.`,
		};
	} catch (error) {
		writeConfig({ ...readStoredConfig(env), contextPending: "clear" }, env);
		return {
			cleared: false,
			note: `Could not clear the context sizes this machine sent: ${(error as Error).message}. Clearing pending; the next sync retries it.`,
		};
	}
}
