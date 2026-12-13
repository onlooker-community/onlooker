/**
 * Every dollar figure the app shows goes through here (ONL-343), so an
 * estimate reads the same on Spend, Projects, a project and a session.
 *
 * Two decimals and thousands separators: "$48.20", "$1,204.00". A cost too
 * small to show as a cent is "<$0.01" rather than "$0.00", which would claim
 * it was free. Whether there is a cost to show at all - no usage on record,
 * or only unpriced usage - is the caller's question; this only formats one.
 */

const USD = new Intl.NumberFormat("en-US", {
	style: "currency",
	currency: "USD",
	minimumFractionDigits: 2,
	maximumFractionDigits: 2,
});

/** Below this a cost rounds to $0.00. */
const HALF_CENT = 0.005;

export function formatUsd(usd: number): string {
	if (!Number.isFinite(usd) || usd <= 0) return USD.format(0);
	if (usd < HALF_CENT) return "<$0.01";
	return USD.format(usd);
}
