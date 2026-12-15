import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	configPath,
	machineSecret,
	onlookerDir,
	readConfig,
	writeConfig,
} from "../config";

function sandbox(): NodeJS.ProcessEnv {
	return { ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-cli-")) };
}

describe("config", () => {
	it("defaults the API to production and carries no token", () => {
		const config = readConfig(sandbox());
		expect(config.apiBaseUrl).toBe("https://api.onlooker.dev");
		expect(config.machineToken).toBeUndefined();
	});

	it("round-trips a token", () => {
		const env = sandbox();
		writeConfig(
			{ apiBaseUrl: "https://api.onlooker.dev", machineToken: "t" },
			env,
		);
		expect(readConfig(env).machineToken).toBe("t");
	});

	// The file holds a credential that is shown once and recoverable only by
	// revoking the machine. World-readable is not acceptable for that.
	it("writes the config readable only by its owner", () => {
		const env = sandbox();
		writeConfig(
			{ apiBaseUrl: "https://api.onlooker.dev", machineToken: "t" },
			env,
		);
		expect(statSync(configPath(env)).mode & 0o777).toBe(0o600);
	});

	// An override is what lets anyone point at staging without editing a file,
	// and what lets these tests avoid the real home directory.
	it("honors ONLOOKER_API_URL over the stored value", () => {
		const env = sandbox();
		writeConfig({ apiBaseUrl: "https://api.onlooker.dev" }, env);
		env.ONLOOKER_API_URL = "https://api-staging.onlooker.dev";
		expect(readConfig(env).apiBaseUrl).toBe("https://api-staging.onlooker.dev");
	});

	it("puts the config beside the lessons it syncs", () => {
		const env = sandbox();
		expect(configPath(env)).toBe(join(onlookerDir(env), "cli.json"));
	});

	// A corrupt file should say so rather than silently resetting the token and
	// making the next command ask for it again with no explanation.
	it("refuses to guess at a corrupt config", () => {
		const env = sandbox();
		writeConfig({ apiBaseUrl: "https://api.onlooker.dev" }, env);
		require("node:fs").writeFileSync(configPath(env), "{ not json");
		expect(() => readConfig(env)).toThrow(/could not be read/i);
	});

	it("keeps the project-label choice, and drops values that are not one", () => {
		const env = sandbox();
		writeConfig(
			{
				apiBaseUrl: "https://api.onlooker.dev",
				projectLabels: true,
				projectLabelsPending: "delete",
			},
			env,
		);
		expect(readConfig(env)).toMatchObject({
			projectLabels: true,
			projectLabelsPending: "delete",
		});
		writeFileSync(
			configPath(env),
			JSON.stringify({ projectLabels: "yes", projectLabelsPending: "later" }),
		);
		expect(readConfig(env).projectLabels).toBeUndefined();
		expect(readConfig(env).projectLabelsPending).toBeUndefined();
	});

	it("reads the tool usage fields, and only well-formed ones", () => {
		const env = sandbox();
		const KEY = "ab".repeat(32);
		writeFileSync(
			configPath(env),
			JSON.stringify({
				toolUsage: true,
				toolUsagePending: "clear",
				toolUsageSecret: KEY,
			}),
		);
		expect(readConfig(env)).toMatchObject({
			toolUsage: true,
			toolUsagePending: "clear",
			toolUsageSecret: KEY,
		});
		writeFileSync(
			configPath(env),
			JSON.stringify({
				toolUsage: "yes",
				toolUsagePending: "later",
				toolUsageSecret: "short",
			}),
		);
		const read = readConfig(env);
		expect(read.toolUsage).toBeUndefined();
		expect(read.toolUsagePending).toBeUndefined();
		expect(read.toolUsageSecret).toBeUndefined();
	});
});

describe("machineSecret", () => {
	it("creates the secret once, writes it 0600, and keeps it", () => {
		const env = sandbox();
		const first = machineSecret(env);
		expect(first).toMatch(/^[0-9a-f]{64}$/);
		expect(readConfig(env).toolUsageSecret).toBe(first);
		expect(statSync(configPath(env)).mode & 0o777).toBe(0o600);
		expect(machineSecret(env)).toBe(first);
	});

	it("keeps the token and other settings when it writes", () => {
		const env = sandbox();
		writeConfig(
			{
				apiBaseUrl: "https://api.onlooker.dev",
				machineToken: "t",
				toolUsage: true,
			},
			env,
		);
		machineSecret(env);
		expect(readConfig(env)).toMatchObject({
			machineToken: "t",
			toolUsage: true,
		});
	});
});
