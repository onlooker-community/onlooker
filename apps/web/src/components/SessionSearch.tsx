import { type FormEvent, useId, useRef } from "react";
import { PALETTE } from "./palette";

/** The API's QUERY_MAX: a longer search is refused, so the field stops there. */
export const QUERY_MAX = 100;

/** Shared by the field and both buttons: a 44px touch target, square. */
const CONTROL = {
	minHeight: "44px",
	borderRadius: 0,
	fontFamily: "var(--font-body)",
	fontSize: "var(--text-body-md)",
} as const;

/**
 * Searches session titles (ONL-340).
 *
 * Submit only, not as-you-type: each search is a request, and a request per
 * keystroke would put every half-typed word in the API's logs as well as
 * racing itself. A real form, so Enter submits and a screen reader announces
 * a search landmark.
 *
 * Presentational: SessionsPage owns what is typed and what is applied, and
 * tells the two apart, because the rows answer the applied one.
 */
export default function SessionSearch({
	draft,
	onDraft,
	query,
	onSearch,
	onClear,
}: {
	/** What is in the field. */
	draft: string;
	onDraft: (value: string) => void;
	/** The search the page applied, or "" for none. */
	query: string;
	onSearch: (value: string) => void;
	onClear: () => void;
}) {
	const id = useId();
	const field = useRef<HTMLInputElement | null>(null);

	const submit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		onSearch(draft);
	};

	return (
		// biome-ignore lint/a11y/useSemanticElements: a form with role="search" is the landmark every screen reader announces; the newer <search> element is not yet
		<form
			role="search"
			onSubmit={submit}
			style={{
				// Capped at the row's width: 22rem and the page's gutters are
				// wider than a phone, and the field is what should give.
				flex: "1 1 min(22rem, 100%)",
				minWidth: 0,
				maxWidth: "36rem",
				display: "flex",
				flexDirection: "column",
				gap: "0.35rem",
			}}
		>
			<label
				htmlFor={id}
				style={{
					fontFamily: "var(--font-data)",
					fontSize: "var(--text-data-sm)",
					letterSpacing: "1px",
					textTransform: "uppercase",
					color: PALETTE.muted,
				}}
			>
				Search sessions
			</label>
			<div style={{ display: "flex", gap: "var(--space-2)" }}>
				<input
					ref={field}
					id={id}
					type="search"
					value={draft}
					maxLength={QUERY_MAX}
					placeholder="Search by title"
					onChange={(event) => onDraft(event.target.value)}
					style={{
						...CONTROL,
						flex: 1,
						minWidth: 0,
						padding: "0 var(--space-3)",
						background: "var(--ground)",
						color: query ? "var(--ink-hi)" : "var(--ink)",
						// The accent says a search is narrowing the list below.
						border: `2px solid ${query ? PALETTE.accent : PALETTE.border}`,
					}}
				/>
				<button
					type="submit"
					style={{
						...CONTROL,
						padding: "0 var(--space-5)",
						background: "var(--panel)",
						color: "var(--ink-hi)",
						border: `2px solid ${PALETTE.border}`,
						fontWeight: 700,
						cursor: "pointer",
					}}
				>
					Search
				</button>
				{query ? (
					<button
						type="button"
						onClick={() => {
							onClear();
							// The button is about to go, so focus would fall to the
							// page. The field is where the next search starts.
							field.current?.focus();
						}}
						style={{
							...CONTROL,
							padding: "0 var(--space-4)",
							background: "none",
							color: "var(--ink)",
							border: `2px solid ${PALETTE.border}`,
							cursor: "pointer",
						}}
					>
						Clear
					</button>
				) : null}
			</div>
		</form>
	);
}
