/**
 * Where a session title search matched, for the row's `<mark>` (ONL-340).
 *
 * Mirrors how GET /api/sessions?q= matched rather than how a browser would:
 * `title LIKE '%q%'` in SQLite, with wildcards escaped, so the query is
 * literal text, and case folds for ASCII letters only. A highlight that
 * folded more ("ä" for "Ä") would mark a match the server never made.
 */

export interface MatchPart {
	text: string;
	match: boolean;
}

/** ASCII-only lowercase, which keeps every index where it was. */
function foldAscii(text: string): string {
	return text.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/**
 * The title in pieces, each marked or not. One unmarked piece when there is
 * no query or no match.
 */
export function matchParts(title: string, query: string | null): MatchPart[] {
	const needle = foldAscii(query?.trim() ?? "");
	if (!needle) return [{ text: title, match: false }];

	const haystack = foldAscii(title);
	const parts: MatchPart[] = [];
	let from = 0;
	for (
		let at = haystack.indexOf(needle);
		at !== -1;
		at = haystack.indexOf(needle, from)
	) {
		if (at > from) parts.push({ text: title.slice(from, at), match: false });
		parts.push({ text: title.slice(at, at + needle.length), match: true });
		from = at + needle.length;
	}
	if (from < title.length)
		parts.push({ text: title.slice(from), match: false });
	return parts;
}
