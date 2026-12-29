import {test} from 'node:test';
import assert from 'node:assert/strict';
import {finishReport} from './quality-contract.mjs';

test('quality result must contain every expected route', () => {
  const original = process.exitCode;
  try {
    const missing = {failures: [], routes: []};
    finishReport(missing, 1);
    assert.equal(missing.status, 'INCOMPLETE');
    assert.equal(process.exitCode, 1);
    const failing = {failures: ['serious violation'], routes: [{}]};
    finishReport(failing, 1);
    assert.equal(failing.status, 'FAIL');
    const passing = {failures: [], routes: [{}]};
    finishReport(passing, 1);
    assert.equal(passing.status, 'PASS');
  } finally { process.exitCode = original; }
});
