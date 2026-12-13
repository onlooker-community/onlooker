/**
 * Turning a trigger's pattern into regex source.
 *
 * The API, the CLI and (as `jq test()`) the playbook hook all run these, so the
 * sources stay in the syntax JavaScript and jq's Oniguruma share: no lookbehind
 * and no named groups.
 */

const REGEX_META = /[.*+?^${}()|[\]\\]/g;

function escapeLiteral(text: string): string {
	return text.replace(REGEX_META, "\\$&");
}

/**
 * Glob matching, deliberately small: `*` within a segment, `**` across them,
 * `?` for a single character.
 *
 * Everything else is a literal, regex metacharacters included - an unescaped
 * dot would make `src.worker.ts` match anything under `src/`. A pattern this
 * cannot express fails to match rather than matching something unintended,
 * which is the safe direction for a matcher that decides what a person is
 * shown.
 */
export function globToRegexSource(pattern: string): string {
	const expanded = pattern
		.split(/(\*\*\/|\*\*|\*|\?)/)
		.filter(Boolean)
		.map((part) => {
			// `**/` may match nothing at all, so `src/**/*.ts` covers
			// `src/worker.ts` as well as `src/deep/worker.ts`.
			if (part === "**/") return "(?:.*/)?";
			if (part === "**") return ".*";
			if (part === "*") return "[^/]*";
			if (part === "?") return "[^/]";
			return escapeLiteral(part);
		})
		.join("");

	return `^${expanded}$`;
}

/**
 * A command pattern, matched against one already-split, trimmed shell
 * segment. Words match whole (`*` stretches one word), the gaps between them
 * are any whitespace, and leading `NAME=value` assignments are skipped so
 * `FOO=1 pnpm build` still counts as `pnpm build`.
 */
export function commandToRegexSource(pattern: string): string {
	const words = pattern
		.trim()
		.split(/\s+/)
		.filter(Boolean)
		.map((word) =>
			// A run of stars is one wildcard: `\S*\S*` backtracks polynomially.
			word
				.split(/\*+/)
				.map((piece) => escapeLiteral(piece))
				.join("\\S*"),
		)
		.join("\\s+");

	return `^(?:[A-Za-z_][A-Za-z0-9_]*=\\S*\\s+)*${words}(?:\\s|$)`;
}
