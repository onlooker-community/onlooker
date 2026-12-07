/** Where one plugin's page lives. Encoded for the same reason sessionPath is. */
export function pluginPath(name: string): string {
	return `/plugins/${encodeURIComponent(name)}`;
}
