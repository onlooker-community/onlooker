import { type ApiClient, createClient } from "../api";
import {
	type CliConfig,
	readConfig,
	readStoredConfig,
	writeConfig,
} from "../config";
import { CliError } from "../errors";
import { muted, ok, PLAIN, type Theme, warn } from "../ui";

export interface SubagentsDeps {
	env?: NodeJS.ProcessEnv;
	fetchImpl?: typeof fetch;
	theme?: Theme;
}

/** What `on` prints, so the choice is made knowing what it sends (ONL-382). */
export function whatIsSent(): string {
	return [
		"Each sync then sends, per session and kind of subagent: how many ran, how many finished, how long the finished ones took, as counts in time bands with the shortest, longest and total; and the tokens they used, by model.",
		"A kind is a name Claude Code or an onlooker plugin ships, such as general-purpose or tribunal:tribunal-actor. Any other agent's name is sent as (other).",
		"Only numbers leave this machine: no descriptions, no prompts, no replies.",
		"Turn it off with `onlooker subagents off`, which also clears what this machine sent.",
		"",
		"They are read on this machine from Claude Code's own subagent transcripts.",
	].join("\n");
}

/** One line for `status` and this command. */
export function describeSubagents(config: CliConfig, theme: Theme): string {
	if (config.subagentsPending === "clear") {
		// Turned back on before an `off`'s clearing went through: the choice
		// is on, and the sync that retries the clearing sends no subagents.
		return config.subagents === true
			? warn(
					theme,
					"on - subagent counts sent earlier are cleared first, on the next sync",
				)
			: warn(theme, "off, clearing pending - the next sync retries it");
	}
	if (config.subagents === true) return ok(theme, "on");
	return `off ${muted(theme, "- `onlooker subagents on` to send which kinds of subagent ran and what they used")}`;
}

/**
 * `onlooker subagents on|off|status`. No argument means `status`.
 *
 * `off` records the choice before it asks the API to clear, so a sync that
 * runs while the request is failing reads no subagent file for it.
 */
export async function subagentsCommand(
	action: string | undefined,
	{ env = process.env, fetchImpl, theme = PLAIN }: SubagentsDeps = {},
): Promise<string> {
	if (action !== undefined && !["on", "off", "status"].includes(action)) {
		throw new CliError(
			`unknown action: ${action}. Use onlooker subagents on, off or status.`,
		);
	}
	if (action === "on") {
		writeConfig({ ...readStoredConfig(env), subagents: true }, env);
		return `Subagents: ${describeSubagents(readConfig(env), theme)}\n\n${whatIsSent()}`;
	}
	if (action === "off") {
		writeConfig({ ...readStoredConfig(env), subagents: false }, env);
		const cleared = await clearSent(env, fetchImpl);
		const line = `Subagents: ${describeSubagents(readConfig(env), theme)}`;
		return cleared === null ? line : `${line}\n${cleared}`;
	}
	return `Subagents: ${describeSubagents(readConfig(env), theme)}`;
}

/**
 * Ask the API to clear this machine's subagent counts, and record the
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
		await clearSubagentsWith(
			createClient(config.apiBaseUrl, config.machineToken, fetchImpl),
			env,
		)
	).note;
}

/**
 * The clearing itself, through a client the caller already has: this
 * command's own, or `sync`'s when it retries one left pending. Records the
 * outcome either way, so a refusal leaves `subagentsPending` set.
 */
export async function clearSubagentsWith(
	client: Pick<ApiClient, "clearSessionSubagents">,
	env: NodeJS.ProcessEnv,
): Promise<{ cleared: boolean; note: string }> {
	try {
		const { cleared } = await client.clearSessionSubagents();
		const { subagentsPending: _done, ...rest } = readStoredConfig(env);
		writeConfig(rest, env);
		return {
			cleared: true,
			note: `Cleared the subagent counts of ${cleared} ${cleared === 1 ? "session" : "sessions"} this machine sent.`,
		};
	} catch (error) {
		writeConfig({ ...readStoredConfig(env), subagentsPending: "clear" }, env);
		return {
			cleared: false,
			note: `Could not clear the subagent counts this machine sent: ${(error as Error).message}. Clearing pending; the next sync retries it.`,
		};
	}
}
