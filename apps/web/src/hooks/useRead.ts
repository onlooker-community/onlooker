import { useEffect, useState } from "react";
import { describeError } from "../lib/apiErrors";

/**
 * One read for one section of a detail page. Each section gets its own, so a
 * failed read puts an alert in that section and the rest of the page still
 * renders. Lifted out of ProjectDetailPage when the machine page needed the
 * same thing.
 */
export type Read<T> =
	| { kind: "pending" }
	| { kind: "ready"; value: T }
	| { kind: "failed"; message: string };

export function useRead<T>(
	load: () => Promise<T>,
	fallback: string,
	deps: unknown[],
): Read<T> {
	const [read, setRead] = useState<Read<T>>({ kind: "pending" });
	// The caller's deps, not this effect's own: `load` and `fallback` are
	// fresh on every render and would refetch each time.
	useEffect(() => {
		let active = true;
		setRead({ kind: "pending" });
		load()
			.then((value) => {
				if (active) setRead({ kind: "ready", value });
			})
			.catch((error: unknown) => {
				if (active)
					setRead({ kind: "failed", message: describeError(error, fallback) });
			});
		return () => {
			active = false;
		};
	}, deps);
	return read;
}
