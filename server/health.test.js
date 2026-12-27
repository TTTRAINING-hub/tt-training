// health.test.js — validação e CSV de Saúde e relógio (item 7).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateHealthRecord, parseHealthCsv, CSV_TEMPLATE } = require('./health');

const TODAY = '2026-12-27';

test('registro válido com vírgula decimal', () => {
  const { record, error } = validateHealthRecord(
    { date: '27/12/2026', weightKg: '82,5', steps: 8500, sleepHours: '7,5' }, TODAY);
  assert.equal(error, undefined);
  assert.equal(record.date, '2026-12-27');
  assert.equal(record.weightKg, 82.5);
  assert.equal(record.steps, 8500);
  assert.equal(record.sleepHours, 7.5);
});

test('registro vazio, futuro e fora da faixa são recusados', () => {
  assert.match(validateHealthRecord({ date: TODAY }, TODAY).error, /pelo menos um valor/);
  assert.match(validateHealthRecord(
    { date: '2027-01-10', weightKg: 80 }, TODAY).error, /futuro/);
  assert.match(validateHealthRecord(
    { date: TODAY, heartRate: 500 }, TODAY).error, /Batimentos/);
  assert.match(validateHealthRecord(
    { date: '31/02/2026', weightKg: 80 }, TODAY).error, /Data inválida/);
});

test('CSV com ; e decimal com vírgula (modelo para baixar)', () => {
  const { records, skipped } = parseHealthCsv(CSV_TEMPLATE, '2026-12-28');
  assert.equal(skipped.length, 0);
  assert.equal(records.length, 2);
  assert.equal(records[0].weightKg, 82.5);
  assert.equal(records[0].waistCm, 84);
  assert.equal(records[1].date, '2026-12-28');
});

test('CSV com , e sem cabeçalho usa a ordem padrão', () => {
  const csv = '2026-12-26,81.9,9000,7,65\n2026-12-27,81.5,10000,8,64';
  const { records, skipped } = parseHealthCsv(csv, TODAY);
  assert.equal(skipped.length, 0);
  assert.equal(records.length, 2);
  assert.equal(records[1].steps, 10000);
  assert.equal(records[1].heartRate, 64);
});

test('CSV tolerante: linha ruim é ignorada com motivo, boa entra', () => {
  const csv = [
    'data;peso;passos;sono;batimentos',
    '26/12/2026;82;8000;7;66',
    'linha quebrada',
    '27/12/2026;9999;8000;7;66',
    ';82;8000;7;66',
  ].join('\n');
  const { records, skipped } = parseHealthCsv(csv, TODAY);
  assert.equal(records.length, 1);
  assert.equal(skipped.length, 3);
  assert.ok(skipped.every((s) => s.line > 1 && s.reason));
});

test('CSV vazio não quebra', () => {
  const { records, skipped } = parseHealthCsv('', TODAY);
  assert.equal(records.length, 0);
  assert.equal(skipped.length, 1);
});
