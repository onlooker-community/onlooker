import type { CSSProperties } from "react";
import { formatShare } from "../lib/spend";
import { PALETTE } from "./palette";
import { HIDDEN } from "./weekBars";

/**
 * Counts in labeled buckets as a table of bars (ONL-380): each row its
 * label, a bar as long as its share of the largest, and the count with its
 * share of all. A table rather than a chart so a screen reader reads each
 * bucket's label and count together, and the bar is decoration on top.
 */

const CELL: CSSProperties = {
	padding: "var(--space-1) var(--space-3)",
	verticalAlign: "middle",
};

const NUMERIC: CSSProperties = {
	textAlign: "right",
	fontVariantNumeric: "tabular-nums",
	whiteSpace: "nowrap",
};

export default function BucketBars({
	labels,
	counts,
	unit,
	testId,
}: {
	labels: readonly string[];
	counts: readonly number[];
	/** What is counted, for the column header: "Sessions", "Requests". */
	unit: string;
	testId?: string;
}) {
	const total = counts.reduce((a, b) => a + b, 0);
	const largest = Math.max(1, ...counts);
	return (
		<div style={{ overflowX: "auto" }}>
			<table
				data-testid={testId}
				style={{ width: "100%", borderCollapse: "collapse" }}
			>
				<thead>
					<tr>
						<th
							scope="col"
							style={{
								...CELL,
								textAlign: "left",
								color: PALETTE.muted,
								fontWeight: "normal",
							}}
						>
							Range
						</th>
						<th scope="col" style={{ ...CELL, width: "50%" }}>
							<span style={HIDDEN}>Share</span>
						</th>
						<th
							scope="col"
							style={{
								...CELL,
								...NUMERIC,
								color: PALETTE.muted,
								fontWeight: "normal",
							}}
						>
							{unit}
						</th>
					</tr>
				</thead>
				<tbody>
					{labels.map((label, i) => {
						const n = counts[i] ?? 0;
						return (
							<tr key={label}>
								<th
									scope="row"
									style={{
										...CELL,
										textAlign: "left",
										fontWeight: "normal",
										whiteSpace: "nowrap",
									}}
								>
									{label}
								</th>
								<td style={CELL} aria-hidden="true">
									<div
										style={{
											height: "0.75rem",
											width: `${(n / largest) * 100}%`,
											minWidth: n > 0 ? "2px" : 0,
											background: PALETTE.accent,
										}}
									/>
								</td>
								<td
									style={{
										...CELL,
										...NUMERIC,
										color: n === 0 ? PALETTE.muted : undefined,
									}}
								>
									{n.toLocaleString()}
									{total > 0 && n > 0 ? (
										<span style={{ color: PALETTE.muted }}>
											{" "}
											({formatShare(n / total)})
										</span>
									) : null}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}
