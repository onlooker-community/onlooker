import { type ApiClient, createClient } from "../api";
import {
	type CliConfig,
	readConfig,
	readStoredConfig,
	writeConfig,
} from "../config";
import { CliError } from "../errors";
import { muted, ok, PLAIN, type Theme, warn } from "../ui";

export interface SessionTitlesDeps {
	env?: NodeJS.ProcessEnv;
	fetchImpl?: typeof fetch;
	theme?: Theme;
}

/**
 * What `on` prints, so the choice is made knowing what it sends. The
 * user-facing statement of docs/superpowers/specs/2026-12-11-session-titles-design.md.
 */
export const WHAT_IS_SENT = [
	"Each sync then sends, for each session it reports:",
	"  a one-line title from your first prompt, at most 80 characters, with URLs, emails, secrets and paths removed",
	"",
	"The title is made on this machine. The prompt itself is never sent.",
	"The next sync titles the sessions from the last 7 days too.",
	"Only you can see the titles, on the Sessions page.",
	"",
	"Turn it off with `onlooker session-titles off`, which also clears the",
	"titles this machine sent.",
].join("\n");

/** One line for `status` and this command. */
export function describeTitles(config: CliConfig, theme: Theme): string {
	if (config.sessionTitlesPending === "clear") {
		// Turned back on before an `off`'s clearing went through: the choice
		// is on, and the sync that retries the clearing sends no titles.
		return config.sessionTitles === true
			? warn(
					theme,
					"on - titles sent earlier are cleared first, on the next sync",
				)
			: warn(theme, "off, clearing pending - the next sync retries it");
	}
	if (config.sessionTitles === true) return ok(theme, "on");
	return `off ${muted(theme, "- `onlooker session-titles on` to name sessions from your first prompt")}`;
}

/**
 * `onlooker session-titles on|off|status`. No argument means `status`.
 *
 * `off` records the choice before it asks the API to clear, so a sync that
 * runs while the request is failing reads no prompts.
 */
export async function sessionTitles(
	action: string | undefined,
	{ env = process.env, fetchImpl, theme = PLAIN }: SessionTitlesDeps = {},
): Promise<string> {
	if (action !== undefined && !["on", "off", "status"].includes(action)) {
		throw new CliError(
			`unknown action: ${action}. Use onlooker session-titles on, off or status.`,
		);
	}
	if (action === "on") {
		writeConfig({ ...readStoredConfig(env), sessionTitles: true }, env);
		return `Session titles: ${describeTitles(readConfig(env), theme)}\n\n${WHAT_IS_SENT}`;
	}
	if (action === "off") {
		writeConfig({ ...readStoredConfig(env), sessionTitles: false }, env);
		const cleared = await clearSent(env, fetchImpl);
		const line = `Session titles: ${describeTitles(readConfig(env), theme)}`;
		return cleared === null ? line : `${line}\n${cleared}`;
	}
	return `Session titles: ${describeTitles(readConfig(env), theme)}`;
}

/**
 * Ask the API to clear this machine's titles, and record the outcome. A note
 * to print, or null when the machine is not linked and nothing could have
 * been sent from it.
 *
 * Every title, not only the last 7 days a sync would resend: a null on a
 * session summary only reaches the sessions in that window.
 */
export async function clearSent(
	env: NodeJS.ProcessEnv,
	fetchImpl?: typeof fetch,
): Promise<string | null> {
	const config = readConfig(env);
	if (!config.machineToken) return null;
	return (
		await clearWith(
			createClient(config.apiBaseUrl, config.machineToken, fetchImpl),
			env,
		)
	).note;
}

/**
 * The clearing itself, through a client the caller already has: this
 * command's own, or `sync`'s when it retries one left pending. Records the
 * outcome either way, so a refusal leaves `sessionTitlesPending` set.
 */
export async function clearWith(
	client: Pick<ApiClient, "clearSessionTitles">,
	env: NodeJS.ProcessEnv,
): Promise<{ cleared: boolean; note: string }> {
	try {
		const { cleared } = await client.clearSessionTitles();
		const { sessionTitlesPending: _done, ...rest } = readStoredConfig(env);
		writeConfig(rest, env);
		return {
			cleared: true,
			note: `Cleared ${cleared} ${cleared === 1 ? "title" : "titles"} this machine sent.`,
		};
	} catch (error) {
		writeConfig(
			{ ...readStoredConfig(env), sessionTitlesPending: "clear" },
			env,
		);
		return {
			cleared: false,
			note: `Could not clear the titles this machine sent: ${(error as Error).message}. Clearing pending; the next sync retries it.`,
		};
	}
}
