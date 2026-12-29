import assert from "node:assert/strict";
import test from "node:test";
import { auditFindings } from "./audit-report.mjs";

const clean = {
  auditReportVersion: 2,
  vulnerabilities: {},
  metadata: { vulnerabilities: { total: 0 } },
};

test("a valid clean report requires a successful exit", () => {
  assert.deepEqual(auditFindings(clean, 0), []);
  for (const status of [1, 2, null]) assert.throws(() => auditFindings(clean, status));
});

test("errors, absent findings, truncated and inconsistent reports stop the audit", () => {
  for (const report of [
    null, {}, { error: { summary: "unreachable" } }, { ...clean, error: {} },
    { ...clean, vulnerabilities: [] }, { ...clean, metadata: {} },
    { ...clean, vulnerabilities: { missing: {} } },
    { ...clean, metadata: { vulnerabilities: { total: 1 } } },
  ]) assert.throws(() => auditFindings(report, 0), /Incomplete/);
});

test("a nonzero exit with advisory data still goes through policy review", () => {
  const item = { name: "example", via: [{ url: "https://example.org" }] };
  const report = {
    ...clean, vulnerabilities: { example: item },
    metadata: { vulnerabilities: { total: 1 } },
  };
  assert.deepEqual(auditFindings(report, 1), [item]);
  assert.throws(() => auditFindings({ ...report, vulnerabilities: { example: { ...item, via: [] } } }, 1));
});
