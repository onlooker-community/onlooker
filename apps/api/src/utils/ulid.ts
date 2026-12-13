const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/**
 * A ULID for `now`: 48 bits of milliseconds, then 80 random bits, as 26
 * Crockford base32 characters.
 *
 * The time comes first so ids sort by creation. Within one millisecond the
 * order is random, which is all a list ordered by created_at needs.
 */
export function newUlid(now: Date): string {
	let time = now.getTime();
	let head = "";
	for (let i = 0; i < 10; i++) {
		head = CROCKFORD[time % 32] + head;
		time = Math.floor(time / 32);
	}
	const bytes = new Uint8Array(10);
	crypto.getRandomValues(bytes);
	// 80 bits is 16 groups of five. Walk the bytes as a bit stream.
	let tail = "";
	let acc = 0;
	let bits = 0;
	for (const byte of bytes) {
		acc = (acc << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			bits -= 5;
			tail += CROCKFORD[(acc >> bits) & 31];
		}
		acc &= (1 << bits) - 1;
	}
	return head + tail;
}
