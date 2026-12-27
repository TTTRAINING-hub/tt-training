// reminders.test.js — gatilhos da Central de lembretes (item 5).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  computeReminders, normalizeConfig, normalizePhone, whatsappUrl,
} = require('./reminders');

const TODAY = '2026-12-27';
const aluno = (extra = {}) => ({
  id: 1, name: 'Maria Silva', phone: '5531999998888', active: true,
  planPaidUntil: null, latestWorkoutName: null, trainedToday: false,
  lastActivityDate: TODAY, createdDate: '2026-12-01', chargesDue: [],
  ...extra,
});

test('treino de hoje: tem treino e ainda não treinou', () => {
  const items = computeReminders([aluno({ latestWorkoutName: 'Treino A — Peito' })], TODAY, {});
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'treino_hoje');
  assert.match(items[0].message, /Maria/);
  assert.match(items[0].message, /Treino A/);
  assert.ok(items[0].whatsappUrl.startsWith('https://wa.me/5531999998888?text='));
});

test('treino de hoje: já treinou hoje não cobra', () => {
  const items = computeReminders(
    [aluno({ latestWorkoutName: 'Treino A', trainedToday: true })], TODAY, {});
  assert.equal(items.length, 0);
});

test('vencendo dentro da antecedência e vencido', () => {
  const vencendo = computeReminders([aluno({ planPaidUntil: '2026-12-29' })], TODAY, {});
  assert.equal(vencendo[0].kind, 'vencendo');
  assert.match(vencendo[0].detail, /em 2 dia/);
  const vencido = computeReminders([aluno({ planPaidUntil: '2026-12-20' })], TODAY, {});
  assert.equal(vencido[0].kind, 'vencido');
  assert.match(vencido[0].message, /venceu em 20\/12\/2026/);
  const longe = computeReminders([aluno({ planPaidUntil: '2027-01-20' })], TODAY, {});
  assert.equal(longe.length, 0);
});

test('cobrança pendente vencida entra como vencimento', () => {
  const items = computeReminders([aluno({
    chargesDue: [{ description: 'Mensalidade', amountCents: 15000, dueDate: '2026-12-25' }],
  })], TODAY, {});
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'Cobrança vencida');
  assert.match(items[0].detail, /150/);
});

test('sumido há X dias e suprime o treino de hoje', () => {
  const items = computeReminders([aluno({
    latestWorkoutName: 'Treino A', lastActivityDate: '2026-12-20',
  })], TODAY, { sumidoDias: 5 });
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'sumido');
  assert.equal(items[0].days, 7);
});

test('sumido sem nenhuma atividade usa a data de cadastro', () => {
  const items = computeReminders([aluno({
    lastActivityDate: null, createdDate: '2026-12-10',
  })], TODAY, {});
  assert.equal(items[0].kind, 'sumido');
  assert.match(items[0].detail, /ainda sem nenhum treino/);
});

test('tipos desligados não geram lembrete', () => {
  const s = aluno({
    latestWorkoutName: 'Treino A', planPaidUntil: '2026-12-20',
    lastActivityDate: '2026-12-01',
  });
  assert.equal(computeReminders([s], TODAY,
    { treinoHoje: false, vencimento: false, sumido: false }).length, 0);
  const soVencimento = computeReminders([s], TODAY,
    { treinoHoje: false, sumido: false });
  assert.deepEqual(soVencimento.map((i) => i.kind), ['vencido']);
});

test('aluno inativo fica fora da lista', () => {
  const items = computeReminders([aluno({
    active: false, latestWorkoutName: 'Treino A', planPaidUntil: '2026-12-20',
  })], TODAY, {});
  assert.equal(items.length, 0);
});

test('sem telefone: whatsappUrl é null (tela pede o cadastro)', () => {
  const items = computeReminders(
    [aluno({ phone: null, latestWorkoutName: 'Treino A' })], TODAY, {});
  assert.equal(items[0].whatsappUrl, null);
});

test('normalizePhone aceita formatos brasileiros e recusa lixo', () => {
  assert.equal(normalizePhone('(31) 99999-8888'), '5531999998888');
  assert.equal(normalizePhone('31999998888'), '5531999998888');
  assert.equal(normalizePhone('+55 31 99999-8888'), '5531999998888');
  assert.equal(normalizePhone('123'), null);
  assert.equal(normalizePhone(''), null);
  assert.equal(whatsappUrl('123', 'oi'), null);
});

test('normalizeConfig aplica padrão e limites', () => {
  assert.deepEqual(normalizeConfig(null), {
    treinoHoje: true, vencimento: true, sumido: true,
    vencimentoDias: 3, sumidoDias: 5,
  });
  const c = normalizeConfig({ vencimentoDias: 999, sumidoDias: 0, sumido: 0 });
  assert.equal(c.vencimentoDias, 30);
  assert.equal(c.sumidoDias, 1);
  assert.equal(c.sumido, false);
});
