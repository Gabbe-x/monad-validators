import type { ValidatorRow } from "./model";

function cell(value: string | number | null): string {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  // Registry names can come from third parties. Keep them literal in spreadsheets.
  const text = /^\s*[=+\-@]/.test(value) ? "'" + value : value;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function validatorCsv(rows: (ValidatorRow & { rank: number })[], network: string, generatedAt: number) {
  const headers = [
    "network", "overview_utc", "rank", "validator_id", "name", "status", "active_stake_mon", "execution_stake_mon",
    "share_pct", "commission_pct", "blocks_1h", "blocks_24h", "expected_24h", "performance_pct", "auth_address",
  ];
  const when = new Date(generatedAt * 1000).toISOString();
  const records = rows.map((r) => [
    network, when, r.rank, r.id, r.name, r.status, r.consensusStake, r.stake,
    r.stakeShare, r.commission, r.blocks1h, r.blocks24h, r.expected24h,
    r.performance === null ? null : r.performance * 100, r.authAddress,
  ].map(cell).join(","));
  return [headers.join(","), ...records].join("\r\n") + "\r\n";
}
