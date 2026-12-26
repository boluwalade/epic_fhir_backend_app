import test from 'node:test'
import assert from 'node:assert/strict'
import { buildReport, classifyObservation } from '../labs.js'

const lab = (value, low, high, extra = {}) => ({
  code: { text: 'Test' },
  subject: { reference: 'Patient/1' },
  valueQuantity: { value, unit: 'mg/dL', ...extra },
  referenceRange: [{
    ...(low !== undefined && { low: { value: low, unit: 'mg/dL' } }),
    ...(high !== undefined && { high: { value: high, unit: 'mg/dL' } }),
  }],
})
const statusOf = (resource) => classifyObservation(resource).status

test('compares results with the reference range, limits included', () => {
  assert.equal(statusOf(lab(5, 1, 10)), 'normal')
  assert.equal(statusOf(lab(1, 1, 10)), 'normal')
  assert.equal(statusOf(lab(10, 1, 10)), 'normal')
  assert.equal(statusOf(lab(0.9, 1, 10)), 'abnormal')
  assert.equal(statusOf(lab(11, 1, 10)), 'abnormal')
})

test('handles zero as a real number', () => {
  assert.equal(statusOf(lab(0, 0, 5)), 'normal')
  assert.equal(statusOf(lab(3, 0, 5)), 'normal')
  assert.equal(statusOf(lab(0, 1, 5)), 'abnormal')
})

test('handles ranges with one limit', () => {
  assert.equal(statusOf(lab(50, undefined, 100)), 'normal')
  assert.equal(statusOf(lab(150, undefined, 100)), 'abnormal')
  assert.equal(statusOf(lab(50, 60)), 'abnormal')
})

test('does not guess when a result cannot be judged', () => {
  assert.equal(statusOf({ valueString: 'Positive' }), 'unclassified')
  assert.equal(statusOf({ valueQuantity: { value: 5 } }), 'unclassified')
  assert.equal(statusOf(lab(5)), 'unclassified')
  assert.equal(statusOf(lab(5, 1, 10, { comparator: '<' })), 'unclassified')
  assert.equal(statusOf(lab(5, 1, 10, { unit: 'g/L' })), 'unclassified')
  assert.equal(statusOf({ ...lab(5), referenceRange: [{ low: { value: 1 } }, { low: { value: 9 } }] }), 'unclassified')
})

test('report survives missing patient, name and subject', () => {
  const report = buildReport({}, [{ valueString: 'Positive' }])
  assert.match(report, /Could Not Be Classified \(1\):\nUnnamed test\. Reason: No numeric result\. Patient Name: Unknown/)
})
