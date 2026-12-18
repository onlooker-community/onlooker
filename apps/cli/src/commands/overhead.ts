import { type ApiClient, createClient } from "../api";
import {
	type CliConfig,
	readConfig,
	readStoredConfig,
	writeConfig,
} from "../config";
import { CliError } from "../errors";
import { muted, ok, PLAIN, type Theme, warn } from "../ui";

export interface OverheadDeps {
	env?: NodeJS.ProcessEnv;
	fetchImpl?: typeof fetch;
	theme?: Theme;
}

/** What `on` prints, so the choice is made knowing what it sends (ONL-376). */
export function whatIsSent(): string {
	return [
		"Each sync then sends, per session: how many model calls each plugin made for itself, by plugin, purpose and model; how many failed, timed out or never started; and their token counts.",
		"Only counts leave this machine, under fixed names: no prompts, no replies, no error text.",
		"Turn it off with `onlooker overhead off`, which also clears what this machine sent.",
		"",
		"They are read on this machine from the plugins' own event log. Those calls run apart from your sessions, so no session's token count includes them.",
	].join("\n");
}

/** One line for `status` and this command. */
export function describeOverhead(config: CliConfig, theme: Theme): string {
	if (config.overheadPending === "clear") {
		// Turned back on before an `off`'s clearing went through: the choice
		// is on, and the sync that retries the clearing sends no counts.
		return config.overhead === true
			? warn(
					theme,
					"on - overhead counts sent earlier are cleared first, on the next sync",
				)
			: warn(theme, "off, clearing pending - the next sync retries it");
	}
	if (config.overhead === true) return ok(theme, "on");
	return `off ${muted(theme, "- `onlooker overhead on` to send what plugins' own model calls used")}`;
}

/**
 * `onlooker overhead on|off|status`. No argument means `status`.
 *
 * `off` records the choice before it asks the API to clear, so a sync that
 * runs while the request is failing reads no onlooker.llm.* payload.
 */
export async function overhead(
	action: string | undefined,
	{ env = process.env, fetchImpl, theme = PLAIN }: OverheadDeps = {},
): Promise<string> {
	if (action !== undefined && !["on", "off", "status"].includes(action)) {
		throw new CliError(
			`unknown action: ${action}. Use onlooker overhead on, off or status.`,
		);
	}
	if (action === "on") {
		writeConfig({ ...readStoredConfig(env), overhead: true }, env);
		return `Overhead: ${describeOverhead(readConfig(env), theme)}\n\n${whatIsSent()}`;
	}
	if (action === "off") {
		writeConfig({ ...readStoredConfig(env), overhead: false }, env);
		const cleared = await clearSent(env, fetchImpl);
		const line = `Overhead: ${describeOverhead(readConfig(env), theme)}`;
		return cleared === null ? line : `${line}\n${cleared}`;
	}
	return `Overhead: ${describeOverhead(readConfig(env), theme)}`;
}

/**
 * Ask the API to clear this machine's overhead counts, and record the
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
		await clearOverheadWith(
			createClient(config.apiBaseUrl, config.machineToken, fetchImpl),
			env,
		)
	).note;
}

/**
 * The clearing itself, through a client the caller already has: this
 * command's own, or `sync`'s when it retries one left pending. Records the
 * outcome either way, so a refusal leaves `overheadPending` set.
 */
export async function clearOverheadWith(
	client: Pick<ApiClient, "clearSessionOverhead">,
	env: NodeJS.ProcessEnv,
): Promise<{ cleared: boolean; note: string }> {
	try {
		const { cleared } = await client.clearSessionOverhead();
		const { overheadPending: _done, ...rest } = readStoredConfig(env);
		writeConfig(rest, env);
		return {
			cleared: true,
			note: `Cleared the overhead counts of ${cleared} ${cleared === 1 ? "session" : "sessions"} this machine sent.`,
		};
	} catch (error) {
		writeConfig({ ...readStoredConfig(env), overheadPending: "clear" }, env);
		return {
			cleared: false,
			note: `Could not clear the overhead counts this machine sent: ${(error as Error).message}. Clearing pending; the next sync retries it.`,
		};
	}
}
