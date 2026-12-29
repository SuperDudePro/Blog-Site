// Wilbert web quality contract v2 — keep identical across site repositories.
import { execFileSync } from 'node:child_process';
export const axeTags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
export function createReport({root, site, sizes, failures, coverage}) {
  let sourceSha = null;
  try { sourceSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* explicit missing identity */ }
  return {schemaVersion: 2, sourceSha, site, coverage, sizes, routes: [], failures,
    manualNotCertified: ['screen reader usability', '200% browser zoom', 'content accuracy', 'external links', 'privacy and legal review']};
}
export async function scanState(page, label, state, failures) {
  const result = await page.evaluate(tags => window.axe.run(document, {runOnly: {type: 'tag', values: tags}}), axeTags);
  const violations = result.violations.map(item => ({id: item.id, impact: item.impact, nodes: item.nodes.map(node => node.target)}));
  for (const v of violations.filter(item => ['critical', 'serious'].includes(item.impact)))
    failures.push(label + ' [' + state + ']: ' + v.impact + ' ' + v.id + ' (' + v.nodes.length + ' nodes)');
  const horizontalOverflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth));
  if (horizontalOverflow > 4) failures.push(label + ' [' + state + ']: horizontal overflow ' + horizontalOverflow + 'px');
  return {state, violations, incomplete: result.incomplete.map(item => item.id), horizontalOverflow};
}
export async function scanDisclosures(page, label, failures) {
  const states = [];
  let index = 0;
  for (const summary of await page.locator('details > summary').all()) {
    if (!(await summary.isVisible()) || !(await summary.evaluate(el => !el.parentElement.open))) continue;
    await summary.focus();
    await page.keyboard.press('Enter');
    if (!(await summary.evaluate(el => el.parentElement.open))) { failures.push(label + ': disclosure did not open'); continue; }
    states.push(await scanState(page, label, 'disclosure-' + (++index) + '-open', failures));
    await summary.focus();
    await page.keyboard.press('Enter');
    if (await summary.evaluate(el => el.parentElement.open)) failures.push(label + ': disclosure did not close');
  }
  return states;
}
export function finishReport(report, expected) {
  report.expectedRouteStates = expected;
  report.status = report.failures.length ? 'FAIL' : report.routes.length === expected ? 'PASS' : 'INCOMPLETE';
  if (report.status !== 'PASS') process.exitCode = 1;
}
