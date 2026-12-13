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

export interface UsageDeps {
	env?: NodeJS.ProcessEnv;
	fetchImpl?: typeof fetch;
	theme?: Theme;
}

/**
 * What `on` prints, so the choice is made knowing what it sends. The
 * user-facing statement of docs/superpowers/specs/2026-12-12-estimated-spend-design.md.
 */
export function whatIsSent(env: NodeJS.ProcessEnv): string {
	return [
		"Each sync then sends, for each session it reports:",
		"  token counts per session, by model; no prompts, no replies",
		"",
		"The counts are read on this machine from Claude Code's transcripts in",
		`  ${claudeConfigDir(env)}`,
		"Only the numbers and the model's name leave it.",
		"The next sync counts the sessions from the last 7 days too.",
		"Onlooker turns them into an estimated cost at API list prices,",
		"which only you can see.",
		"",
		"Turn it off with `onlooker usage off`, which also clears the counts",
		"this machine sent.",
	].join("\n");
}

/** One line for `status` and this command. */
export function describeUsage(config: CliConfig, theme: Theme): string {
	if (config.usagePending === "clear") {
		// Turned back on before an `off`'s clearing went through: the choice
		// is on, and the sync that retries the clearing sends no counts.
		return config.usage === true
			? warn(
					theme,
					"on - counts sent earlier are cleared first, on the next sync",
				)
			: warn(theme, "off, clearing pending - the next sync retries it");
	}
	if (config.usage === true) return ok(theme, "on");
	return `off ${muted(theme, "- `onlooker usage on` to send token counts for estimated spend")}`;
}

/**
 * `onlooker usage on|off|status`. No argument means `status`.
 *
 * `off` records the choice before it asks the API to clear, so a sync that
 * runs while the request is failing reads no transcript.
 */
export async function usage(
	action: string | undefined,
	{ env = process.env, fetchImpl, theme = PLAIN }: UsageDeps = {},
): Promise<string> {
	if (action !== undefined && !["on", "off", "status"].includes(action)) {
		throw new CliError(
			`unknown action: ${action}. Use onlooker usage on, off or status.`,
		);
	}
	if (action === "on") {
		writeConfig({ ...readStoredConfig(env), usage: true }, env);
		return `Usage: ${describeUsage(readConfig(env), theme)}\n\n${whatIsSent(env)}`;
	}
	if (action === "off") {
		writeConfig({ ...readStoredConfig(env), usage: false }, env);
		const cleared = await clearSent(env, fetchImpl);
		const line = `Usage: ${describeUsage(readConfig(env), theme)}`;
		return cleared === null ? line : `${line}\n${cleared}`;
	}
	const config = readConfig(env);
	const line = `Usage: ${describeUsage(config, theme)}`;
	return config.usage === true
		? `${line}\nReads transcripts in ${claudeConfigDir(env)}`
		: line;
}

/**
 * Ask the API to clear this machine's counts, and record the outcome. A note
 * to print, or null when the machine is not linked and nothing could have
 * been sent from it.
 *
 * Every count, not only the last 7 days a sync would resend: a null on a
 * session summary only reaches the sessions in that window.
 */
async function clearSent(
	env: NodeJS.ProcessEnv,
	fetchImpl?: typeof fetch,
): Promise<string | null> {
	const config = readConfig(env);
	if (!config.machineToken) return null;
	return (
		await clearUsageWith(
			createClient(config.apiBaseUrl, config.machineToken, fetchImpl),
			env,
		)
	).note;
}

/**
 * The clearing itself, through a client the caller already has: this
 * command's own, or `sync`'s when it retries one left pending. Records the
 * outcome either way, so a refusal leaves `usagePending` set.
 */
export async function clearUsageWith(
	client: Pick<ApiClient, "clearSessionUsage">,
	env: NodeJS.ProcessEnv,
): Promise<{ cleared: boolean; note: string }> {
	try {
		const { cleared } = await client.clearSessionUsage();
		const { usagePending: _done, ...rest } = readStoredConfig(env);
		writeConfig(rest, env);
		return {
			cleared: true,
			note: `Cleared the token counts of ${cleared} ${cleared === 1 ? "session" : "sessions"} this machine sent.`,
		};
	} catch (error) {
		writeConfig({ ...readStoredConfig(env), usagePending: "clear" }, env);
		return {
			cleared: false,
			note: `Could not clear the token counts this machine sent: ${(error as Error).message}. Clearing pending; the next sync retries it.`,
		};
	}
}
