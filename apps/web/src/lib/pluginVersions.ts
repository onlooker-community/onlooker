import type { MachineVersions } from "../api/pluginsApi";

/**
 * "3 machines on 0.7.1, 1 on 0.6.4." when the machines disagree, null when
 * they don't. From each machine's current inventory: what is installed now.
 * Which version ran in a past session is the version panel's (ONL-331).
 */
export function versionsNote(machines: MachineVersions[]): string | null {
	const counts = new Map<string, number>();
	for (const machine of machines) {
		for (const version of new Set(machine.scopes.map((s) => s.version))) {
			counts.set(version, (counts.get(version) ?? 0) + 1);
		}
	}
	if (counts.size < 2) return null;
	const [first, ...rest] = [...counts.entries()].sort(
		(a, b) =>
			b[1] - a[1] || b[0].localeCompare(a[0], undefined, { numeric: true }),
	);
	const lead = `${first[1]} ${first[1] === 1 ? "machine" : "machines"} on ${first[0]}`;
	return `${[lead, ...rest.map(([v, n]) => `${n} on ${v}`)].join(", ")}.`;
}
