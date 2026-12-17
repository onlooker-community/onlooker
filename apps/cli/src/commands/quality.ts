import { type ApiClient, createClient } from "../api";
import {
	type CliConfig,
	readConfig,
	readStoredConfig,
	writeConfig,
} from "../config";
import { CliError } from "../errors";
import { muted, ok, PLAIN, type Theme, warn } from "../ui";

export interface QualityDeps {
	env?: NodeJS.ProcessEnv;
	fetchImpl?: typeof fetch;
	theme?: Theme;
}

/** What `on` prints, so the choice is made knowing what it sends (ONL-374). */
export function whatIsSent(): string {
	return [
		"Each sync then sends, per session: how tribunal's runs ended, their final scores in tenths, how many iterations they took and the threshold they ran against; how often tribunal blocked, and why; and how many of assayer's claims held up.",
		"Only counts leave this machine, under fixed names: no task text, no criteria, no feedback, no ids.",
		"Turn it off with `onlooker quality off`, which also clears what this machine sent.",
		"",
		"They are read on this machine from the plugins' own event log.",
	].join("\n");
}

/** One line for `status` and this command. */
export function describeQuality(config: CliConfig, theme: Theme): string {
	if (config.qualityPending === "clear") {
		// Turned back on before an `off`'s clearing went through: the choice
		// is on, and the sync that retries the clearing sends no counts.
		return config.quality === true
			? warn(
					theme,
					"on - quality counts sent earlier are cleared first, on the next sync",
				)
			: warn(theme, "off, clearing pending - the next sync retries it");
	}
	if (config.quality === true) return ok(theme, "on");
	return `off ${muted(theme, "- `onlooker quality on` to send how tribunal and assayer judged work")}`;
}

/**
 * `onlooker quality on|off|status`. No argument means `status`.
 *
 * `off` records the choice before it asks the API to clear, so a sync that
 * runs while the request is failing reads no tribunal or assayer payload.
 */
export async function quality(
	action: string | undefined,
	{ env = process.env, fetchImpl, theme = PLAIN }: QualityDeps = {},
): Promise<string> {
	if (action !== undefined && !["on", "off", "status"].includes(action)) {
		throw new CliError(
			`unknown action: ${action}. Use onlooker quality on, off or status.`,
		);
	}
	if (action === "on") {
		writeConfig({ ...readStoredConfig(env), quality: true }, env);
		return `Quality: ${describeQuality(readConfig(env), theme)}\n\n${whatIsSent()}`;
	}
	if (action === "off") {
		writeConfig({ ...readStoredConfig(env), quality: false }, env);
		const cleared = await clearSent(env, fetchImpl);
		const line = `Quality: ${describeQuality(readConfig(env), theme)}`;
		return cleared === null ? line : `${line}\n${cleared}`;
	}
	return `Quality: ${describeQuality(readConfig(env), theme)}`;
}

/**
 * Ask the API to clear this machine's quality counts, and record the outcome.
 * A note to print, or null when the machine is not linked and nothing could
 * have been sent from it.
 */
async function clearSent(
	env: NodeJS.ProcessEnv,
	fetchImpl?: typeof fetch,
): Promise<string | null> {
	const config = readConfig(env);
	if (!config.machineToken) return null;
	return (
		await clearQualityWith(
			createClient(config.apiBaseUrl, config.machineToken, fetchImpl),
			env,
		)
	).note;
}

/**
 * The clearing itself, through a client the caller already has: this
 * command's own, or `sync`'s when it retries one left pending. Records the
 * outcome either way, so a refusal leaves `qualityPending` set.
 */
export async function clearQualityWith(
	client: Pick<ApiClient, "clearSessionQuality">,
	env: NodeJS.ProcessEnv,
): Promise<{ cleared: boolean; note: string }> {
	try {
		const { cleared } = await client.clearSessionQuality();
		const { qualityPending: _done, ...rest } = readStoredConfig(env);
		writeConfig(rest, env);
		return {
			cleared: true,
			note: `Cleared the quality counts of ${cleared} ${cleared === 1 ? "session" : "sessions"} this machine sent.`,
		};
	} catch (error) {
		writeConfig({ ...readStoredConfig(env), qualityPending: "clear" }, env);
		return {
			cleared: false,
			note: `Could not clear the quality counts this machine sent: ${(error as Error).message}. Clearing pending; the next sync retries it.`,
		};
	}
}
