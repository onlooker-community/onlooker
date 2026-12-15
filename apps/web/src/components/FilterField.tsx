import type { CSSProperties, ReactNode } from "react";
import { PALETTE } from "./palette";

// A labeled control above a view, as the Sessions page's By time and By
// starter views use for their period and machine. Moved here from
// SessionsTimePage (ONL-364) so both views draw one control the same way.

export function FilterField({
	id,
	label,
	children,
}: {
	id: string;
	label: string;
	children: ReactNode;
}) {
	return (
		<div>
			<label
				htmlFor={id}
				style={{
					display: "block",
					marginBottom: "0.35rem",
					fontFamily: "var(--font-data)",
					fontSize: "var(--text-data-sm)",
					letterSpacing: "1px",
					textTransform: "uppercase",
					color: PALETTE.muted,
				}}
			>
				{label}
			</label>
			{children}
		</div>
	);
}

export const FILTER_SELECT: CSSProperties = {
	// A touch target, as ProjectFilter's is.
	minHeight: "44px",
	padding: "0 var(--space-3)",
	background: "var(--ground)",
	color: "var(--ink)",
	border: `2px solid ${PALETTE.border}`,
	borderRadius: 0,
	fontFamily: "var(--font-body)",
	fontSize: "var(--text-body-md)",
};
