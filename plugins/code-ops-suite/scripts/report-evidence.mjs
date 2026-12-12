// @ts-check
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { checkedPath, portableKey, sha256 } from './context-index-lib.mjs';
import { validDispatchReportPath } from './ledger-grammar.mjs';

// Cross-wave work and review must never get credit for one report. Check paths
// before dispatch and physical identity again once the reports exist.
/** @param {string} root @param {{id: string, artifact: string}[]} units */
export function requireDistinctReports(root, units) {
  const owners = new Map();
  for (const { id, artifact } of units) {
    if (!validDispatchReportPath(artifact)) throw new Error(`${id} needs a safe relative report path`);
    const keys = [`path:${portableKey(artifact)}`];
    const file = statSync(checkedPath(root, artifact), { bigint: true, throwIfNoEntry: false });
    if (file?.isFile() && file.nlink > 1n) keys.push(`file:${file.dev}:${file.ino}`);
    for (const key of keys) {
      if (owners.has(key)) throw new Error(`${owners.get(key)} and ${id} cannot share a report`);
      owners.set(key, id);
    }
  }
}

// Keep private checkout paths out of the journal. All phases must resolve reports
// under the original checkout, even when the caller changes working directory.
/** @param {string} root */
export function reportRootDigest(root) {
  return sha256(realpathSync.native(root));
}

/** @param {string} root @param {string} artifact */
export function checkedDispatchReportPath(root, artifact) {
  if (!validDispatchReportPath(artifact)) throw new Error(`unsafe relative report path: ${artifact}`);
  const path = checkedPath(root, artifact);
  // A second unit's report must not satisfy the binding through a symbolic link or junction.
  const expected = resolve(realpathSync.native(root), artifact);
  if (existsSync(path) && relative(expected, realpathSync.native(path)) !== '') {
    throw new Error(`expected report path resolves through an alias: ${artifact}`);
  }
  return path;
}

/** @param {string} path @param {string} label @param {string[]} sections */
export function checkedReportBytes(path, label, sections) {
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error(`report file missing: ${label}`);
  let bytes;
  try { bytes = readFileSync(path); }
  catch (error) { throw new Error(`report file unreadable: ${label}`, { cause: error }); }
  const text = bytes.toString('utf8');
  if (!text.trim()) throw new Error(`report file empty: ${label}`);
  const problems = reportSectionProblems(text, sections);
  if (problems.length) throw new Error(problems.join('\n  '));
  return bytes;
}

/** @param {string} text @param {string[]} sections */
function reportSectionProblems(text, sections) {
  if (!sections.length) return [];
  const lines = text.split(/\r?\n/);
  /** @type {{ level: number, title: string, idx: number }[]} */
  const headings = [];
  let fenced = false;
  lines.forEach((line, idx) => {
    // Shell comments and Markdown examples inside fences are report content, not headings.
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; return; }
    if (fenced) return;
    const [, marker, title] = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line) ?? [];
    if (marker && title !== undefined) headings.push({ level: marker.length, title: title.toLowerCase(), idx });
  });
  const problems = [];
  const headingLines = new Set(headings.map((heading) => heading.idx));
  for (const name of sections) {
    const want = name.toLowerCase();
    const heading = headings.find(({ title }) => title === want || title.startsWith(`${want} `) || title.startsWith(`${want}:`));
    if (!heading) { problems.push(`report section missing: ${name}`); continue; }
    const end = headings.find(({ idx, level }) => idx > heading.idx && level <= heading.level)?.idx ?? lines.length;
    const hasBody = lines.slice(heading.idx + 1, end).some((line, index) => line.trim() && !headingLines.has(heading.idx + 1 + index));
    if (!hasBody) problems.push(`report section empty: ${name}`);
  }
  return problems;
}

/**
 * @param {string} root
 * @param {string} artifact
 * @param {import('./ledger-grammar.mjs').ReportBinding | undefined} report
 * @param {string[]} sections
 */
export function verifyDispatchReport(root, artifact, report, sections = []) {
  if (!report) throw new Error('dispatch report has no bound digest; validate the legacy report with dispatch-ledger.mjs bind-report');
  if (report.reportRootSha256 && report.reportRootSha256 !== reportRootDigest(root)) throw new Error(`report root differs from dispatch for ${artifact}`);
  if (report.path !== artifact) throw new Error(`bound report path differs from contract artifact: ${artifact}`);
  const bytes = checkedReportBytes(checkedDispatchReportPath(root, artifact), artifact, sections);
  if (sha256(bytes) !== report.sha256) throw new Error(`report digest mismatch: ${artifact}`);
  return report;
}
