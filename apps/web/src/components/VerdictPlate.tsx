import type { Verdict } from "@onlooker/plugin-health";
import { VERDICT_LABELS } from "../lib/pluginSpeed";
import { PALETTE, VERDICT_PLATE } from "./palette";

// A plugin's verdict as a plate and words (ONL-368). The plate is decoration:
// aria-hidden, and the words beside it say the whole thing, so a reader never
// has to decode a color or a glyph.

const GLYPH: Record<Verdict, string> = {
	both: "✕",
	slower: "◔",
	failing: "✕",
	fine: "✓",
	thin: "–",
};

export default function VerdictPlate({ verdict }: { verdict: Verdict }) {
	const thin = verdict === "thin";
	return (
		<span
			data-verdict={verdict}
			style={{
				display: "inline-flex",
				alignItems: "center",
				gap: "var(--space-2)",
			}}
		>
			<span
				aria-hidden="true"
				style={{
					display: "inline-flex",
					flex: "none",
					alignItems: "center",
					justifyContent: "center",
					width: "20px",
					height: "20px",
					background: VERDICT_PLATE[verdict],
					color: thin ? PALETTE.muted : PALETTE.plateInk,
					border: `2px solid ${thin ? PALETTE.border : PALETTE.plateInk}`,
					fontFamily: "var(--font-data)",
					fontSize: "var(--text-data-md)",
					lineHeight: 1,
				}}
			>
				{GLYPH[verdict]}
			</span>
			{VERDICT_LABELS[verdict]}
		</span>
	);
}
