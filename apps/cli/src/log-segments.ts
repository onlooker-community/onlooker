import {
	closeSync,
	createReadStream,
	existsSync,
	openSync,
	readdirSync,
	readSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream";
import { createGunzip } from "node:zlib";

/**
 * Reading a rotated log as one stream (ONL-358).
 *
 * Since ONL-349 the ecosystem's store prune splits `logs/onlooker-events.jsonl`
 * and `logs/hook-health.jsonl` into one gzip segment per month
 * (`ecosystem/scripts/lib/onlooker-log-rotate.mjs`):
 *
 *   onlooker-events.2026-11.jsonl.gz      November's lines
 *   onlooker-events.rotating-<pid>.jsonl  a rotation in progress, or one that
 *                                         crashed and waits for the next GC
 *   onlooker-events.jsonl                 live, appended to by every hook
 *
 * A rotation moves every line, this month's too, so right after one the live
 * file is empty. A reader that opens only the live file then reports a
 * session that spans the rotation as starting at it, and sync overwrites that
 * session's row with the cut-short version. This is the CLI's copy of
 * `ecosystem/scripts/lib/log-segments.sh`.
 *
 * Every segment is read, not just a recent window: a session still running
 * from last month needs last month's lines for its start, and reading the
 * whole history is what every reader did before rotation existed.
 */

/**
 * Whether the byte at `offset` (0-indexed) in `path` is a newline.
 *
 * Reads a SPECIFIC, already-written offset - not "the file's current last
 * byte," which keeps moving on a log a hook can append to at any moment.
 * `offset` must be one this process itself already read (see
 * `stream.bytesRead - 1` in `readLog`, captured once the read loop has
 * finished) - a byte at a fixed position that has already been written
 * is immutable even if the file keeps growing past it, which is what makes
 * this check race-free in a way re-statting the file's current end is not.
 *
 * This function's first cut queried the file's current end instead
 * (`endsWithNewline(path)`, no offset), *after* the read loop had already
 * finished - both logs are appended continuously, including while a scan
 * runs, so a hook completing a torn line's write (or starting an unrelated
 * new one) between when the read actually finished and when that
 * after-the-fact check ran could flip the answer either way: a genuinely
 * torn line forgiven nothing became `unreadable` because someone else's
 * write happened to complete it moments later, or a genuinely complete
 * line's own unrelated failure got forgiven because a new write happened
 * to be in flight. Reading the fixed offset the read itself reached avoids
 * the race instead of racing to beat it.
 *
 * Returns `true` (treat as complete, today's behavior) for `offset < 0`
 * (nothing was read, so nothing could have been torn) or on any error
 * reading the file - a path this function cannot even check must not
 * silently forgive every malformed line it happens to end with.
 */
export function byteAtOffsetIsNewline(path: string, offset: number): boolean {
	if (offset < 0) return true;
	try {
		const fd = openSync(path, "r");
		try {
			const buf = Buffer.alloc(1);
			const bytesRead = readSync(fd, buf, 0, 1, offset);
			return bytesRead === 0 || buf[0] === 0x0a; // '\n'
		} finally {
			closeSync(fd);
		}
	} catch {
		return true;
	}
}

/** One file a log is read from. */
export interface LogPart {
	path: string;
	/** A month segment, gzip with one member per rotation that added to it. */
	gzip: boolean;
}

/**
 * The files `live` is read from, oldest first: month segments by month, any
 * rotation in progress, then the live file. Empty when none exist, which is
 * the only state that means the log has never been written.
 */
export function logParts(live: string): LogPart[] {
	const dir = dirname(live);
	const base = basename(live, ".jsonl");
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return [];
	}
	const segments: string[] = [];
	const rotating: string[] = [];
	for (const name of names) {
		if (!name.startsWith(`${base}.`)) continue;
		const rest = name.slice(base.length + 1);
		// YYYY-MM sorts chronologically, so a plain sort orders the months.
		if (/^\d{4}-\d{2}\.jsonl\.gz$/.test(rest)) segments.push(name);
		else if (/^rotating-\d+\.jsonl$/.test(rest)) rotating.push(name);
	}
	segments.sort();
	rotating.sort();
	const parts: LogPart[] = [
		...segments.map((name) => ({ path: join(dir, name), gzip: true })),
		...rotating.map((name) => ({ path: join(dir, name), gzip: false })),
	];
	if (existsSync(live)) parts.push({ path: live, gzip: false });
	return parts;
}

/** `parts` read in order, as one run of lines. */
export interface LogRead {
	/**
	 * Every line of every part, oldest first. Rejects when any part cannot be
	 * read, including a segment that is not gzip or was cut off: a reader
	 * treats that exactly as it treats a live file it could not finish.
	 */
	lines: AsyncIterable<string>;
	/**
	 * After `lines` is done: whether its last line may be a hook's write still
	 * in progress, by the byte the read actually reached (see
	 * `byteAtOffsetIsNewline`). Only an uncompressed last part can be one. A
	 * segment's lines were all written before the rotation moved them.
	 */
	tailTorn: () => boolean;
}

export function readLog(parts: readonly LogPart[]): LogRead {
	let tail: {
		path: string;
		stream: ReturnType<typeof createReadStream>;
	} | null = null;

	async function* lines(): AsyncGenerator<string> {
		for (const part of parts) {
			const file = createReadStream(part.path);
			let input: Readable = file;
			if (part.gzip) {
				// `pipeline`, not `.pipe`: it carries a read error on the file
				// through to the gunzip stream, which readline then rejects with.
				input = pipeline(file, createGunzip(), () => {});
			}
			tail = null;
			for await (const line of createInterface({
				input,
				crlfDelay: Number.POSITIVE_INFINITY,
			})) {
				yield line;
				tail = part.gzip ? null : { path: part.path, stream: file };
			}
		}
	}

	return {
		lines: lines(),
		tailTorn: () =>
			tail !== null &&
			!byteAtOffsetIsNewline(tail.path, tail.stream.bytesRead - 1),
	};
}
