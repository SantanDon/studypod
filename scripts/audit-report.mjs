// npm also writes JSON on registry errors. Only a complete v2 report can pass.
export function auditFindings(report, status) {
  const records = report?.vulnerabilities;
  const total = report?.metadata?.vulnerabilities?.total;
  if (
    ![0, 1].includes(status) ||
    report?.error ||
    report?.auditReportVersion !== 2 ||
    !records ||
    typeof records !== "object" ||
    Array.isArray(records) ||
    total !== Object.keys(records).length ||
    (status !== 0 && total === 0) ||
    Object.entries(records).some(([name, entry]) =>
      !name || entry?.name !== name || !Array.isArray(entry.via) || !entry.via.length)
  ) {
    throw new Error("Incomplete npm audit. Check registry access and rerun.");
  }
  return Object.values(records);
}
