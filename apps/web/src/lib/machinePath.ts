/** Where a machine's own page lives. */
export function machinePath(id: string): string {
	return `/machines/${encodeURIComponent(id)}`;
}
