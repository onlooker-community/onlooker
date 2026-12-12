/**
 * A session's title, from what the person typed first (ONL-340).
 *
 * The one place this CLI turns prompt text into something that leaves the
 * machine, so it is pure and narrow: text in, at most TITLE_MAX characters
 * out, or null. Only `sync` calls it, only after `onlooker session-titles on`,
 * and only on the first prompt's `input_summary` that eventlog.ts's `onPrompt`
 * hands over. See docs/superpowers/specs/2026-12-11-session-titles-design.md.
 *
 * Scrubbing removes rather than masks. A title is for recognizing a session
 * in a list, and "[redacted]" in it says nothing about the session while
 * saying that something was there. What can't be told apart from a secret by
 * its shape goes, at the cost of the odd harmless word.
 *
 * The API cleans and length-checks every title again; this never assumes the
 * server will, and the server never assumes this did.
 */

/**
 * The longest title, in characters (code points). The API's TITLE_MAX;
 * scripts/source-guards.test.sh keeps the two the same.
 */
export const TITLE_MAX = 80;

/** A first sentence shorter than this, in words, takes the rest with it. */
const MIN_SENTENCE_WORDS = 3;

/**
 * A cut at a word boundary that keeps less than this many characters cuts
 * mid-word instead: "Look at…" names nothing.
 */
const MIN_WORD_CUT = 40;

const ELLIPSIS = "…";

/** Before newlines fold: lines and blocks whose shape says what they are. */
function stripBlocks(text: string): string {
	return (
		text
			// A fence, closed or running to the end. Code is not a title, and
			// it is where pasted config and keys usually sit.
			.replace(/```[\s\S]*?(?:```|$)/g, " ")
			// `.env`-style lines: KEY=value, optionally exported.
			.replace(/^[ \t]*(?:export[ \t]+)?[A-Za-z_][A-Za-z0-9_]*=.*$/gm, " ")
			// Markdown's line-leading marks: headings, quotes, list bullets.
			.replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
			.replace(/^[ \t]*>[ \t]?/gm, "")
			.replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm, "")
	);
}

/** Inline markdown and markup, down to the words they wrap. */
function stripInline(text: string): string {
	return text
		.replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/<\/?[A-Za-z][\w:-]*(?:\s[^<>]*)?\/?>/g, " ")
		.replace(/(\*\*|__)(.+?)\1/g, "$2")
		.replace(/\*(\S(?:[^*]*\S)?)\*/g, "$1")
		.replace(/`([^`]*)`/g, "$1");
}

/** One line: breaks become spaces, other control and format characters go. */
function oneLine(text: string): string {
	return text
		.replace(/[\t\n\v\f\r\x85\p{Zl}\p{Zp}]/gu, " ")
		.replace(/[\p{Cc}\p{Cf}]/gu, "")
		.replace(/\s+/g, " ")
		.trim();
}

/**
 * Remove what could identify a person, a place on disk or a credential.
 *
 * Order matters: URLs before emails, since a credentialed URL holds an `@`;
 * paths before the base64 pass, since a long path is base64's alphabet.
 */
function scrub(text: string): string {
	return (
		text
			// URLs, any scheme with a //, and bare www. hosts: the host, the
			// path and above all the query and any user:password in it.
			.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, " ")
			.replace(/\bwww\.\S+/gi, " ")
			.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, " ")
			// Credentials with a known shape.
			.replace(/\bBearer\s+\S+/gi, " ")
			.replace(/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, " ")
			.replace(/\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/g, " ")
			.replace(/\bgh[pousr]_[A-Za-z0-9]{20,}/g, " ")
			.replace(/\bgithub_pat_[A-Za-z0-9_]{20,}/g, " ")
			.replace(/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, " ")
			.replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, " ")
			// A secret-looking key's value. `=` takes any value; `:` only a
			// quoted one, so "auth: fix the redirect" keeps its words.
			.replace(
				/\b([\w.-]*(?:pass(?:word|wd)?|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credentials?)[\w.-]*)\s*(?:=\s*(?:"[^"]*"|'[^']*'|\S+)|:\s*(?:"[^"]*"|'[^']*'))/gi,
				"$1",
			)
			// An environment assignment: UPPER_CASE=anything.
			.replace(/\b[A-Z][A-Z0-9_]{2,}=\S*/g, " ")
			// Absolute paths keep their last segment: "pool.ts" names what
			// was worked on, "/Users/ada/src/acme" names who and where.
			.replace(/(^|[\s("'])(?:~\/|\/)(?:[^\s/"'()]+\/)+([^\s/"'()]+)/g, "$1$2")
			.replace(/(^|[\s("'])~\/([^\s/"'()]+)/g, "$1$2")
			.replace(/(^|[\s("'])[A-Za-z]:\\(?:[^\s\\]+\\)*([^\s\\]+)/g, "$1$2")
			// Long hex, then long base64 with a digit in it: digests, keys.
			.replace(/\b[0-9a-f]{32,}\b/gi, " ")
			.replace(/[A-Za-z0-9+/_-]{32,}={0,2}/g, (run) =>
				/\d/.test(run) && /[A-Za-z]/.test(run) ? " " : run,
			)
	);
}

/** What removal leaves behind: empty brackets, stray spacing. */
function tidy(text: string): string {
	return text
		.replace(/\(\s*\)|\[\s*\]|""|''/g, " ")
		.replace(/\s+/g, " ")
		.replace(/\s+([,.;:!?])/g, "$1")
		.trim();
}

/** The first sentence, unless it is too short to name anything. */
function firstSentence(text: string): string {
	const end = /[.!?](?=\s)/.exec(text);
	if (!end) return text;
	const sentence = text.slice(0, end.index + 1);
	return sentence.split(/\s+/).length < MIN_SENTENCE_WORDS ? text : sentence;
}

/**
 * At most TITLE_MAX code points, cut between graphemes so an emoji is never
 * split, at a word boundary where that keeps enough, with an ellipsis.
 */
function truncate(text: string): string {
	const points = (s: string) => [...s].length;
	if (points(text) <= TITLE_MAX) return text;

	const room = TITLE_MAX - points(ELLIPSIS);
	let kept = "";
	let lastSpace = -1;
	for (const { segment } of new Intl.Segmenter(undefined, {
		granularity: "grapheme",
	}).segment(text)) {
		if (/\s/.test(segment)) lastSpace = kept.length;
		if (points(kept) + points(segment) > room) break;
		kept += segment;
	}

	const atWord = lastSpace >= 0 ? kept.slice(0, lastSpace) : "";
	const cut = points(atWord) >= MIN_WORD_CUT ? atWord : kept;
	return `${cut.replace(/[\s,.;:!?-]+$/, "")}${ELLIPSIS}`;
}

/**
 * A title for a session whose first prompt was `text`, or null when nothing
 * meaningful is left: no letter or digit in any script survives.
 */
export function deriveTitle(text: unknown): string | null {
	if (typeof text !== "string") return null;

	const cleaned = tidy(scrub(oneLine(stripInline(stripBlocks(text)))));
	if (!/[\p{L}\p{N}]/u.test(cleaned)) return null;

	return truncate(firstSentence(cleaned));
}
