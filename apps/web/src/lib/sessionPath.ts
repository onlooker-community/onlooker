/**
 * Where a session's own page lives. Machine and session id together, because
 * session ids are minted per machine and only the pair is unique - the same
 * key SessionsPage gives each row.
 */
export function sessionPath(machineId: string, sessionId: string): string {
	return `/sessions/${encodeURIComponent(machineId)}/${encodeURIComponent(sessionId)}`;
}
