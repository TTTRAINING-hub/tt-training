// renewal.test.js — ciclo simulado da renovação automática opcional:
// aceite, cobrança aprovada, recusada com graça, cancelamento e modo.
const test = require('node:test');
const assert = require('node:assert/strict');
const renewal = require('./renewal');

const DAY = 86400000;

test('sem escolha explícita não há renovação (manual)', () => {
  assert.equal(renewal.validateAutoRenewChoice({}, 'plano'), null);
  assert.equal(renewal.validateAutoRenewChoice({ autoRenew: false }, 'plano'), null);
  assert.equal(renewal.renewalMode(null), 'manual');
});

test('aceite exige token próprio da assinatura', () => {
  assert.match(
    renewal.validateAutoRenewChoice({ autoRenew: true, cardToken: 'a' }, 'plano'),
    /renovar todo mês/);
  assert.match(
    renewal.validateAutoRenewChoice(
      { autoRenew: true, cardToken: 'a', renewalCardToken: 'a' }, 'plano'),
    /renovar todo mês/);
  assert.equal(
    renewal.validateAutoRenewChoice(
      { autoRenew: true, cardToken: 'a', renewalCardToken: 'b' }, 'plano'),
    null);
});

test('ficha avulsa nunca renova', () => {
  assert.match(
    renewal.validateAutoRenewChoice(
      { autoRenew: true, cardToken: 'a', renewalCardToken: 'b' }, 'ficha_avulsa'),
    /compra única/);
});

test('primeira cobrança é no vencimento do mês já pago', () => {
  const now = new Date('2026-12-27T12:00:00Z');
  const paidUntil = new Date(now.getTime() + 30 * DAY);
  assert.equal(
    renewal.firstChargeAt(paidUntil.toISOString(), now).toISOString(),
    paidUntil.toISOString());
  // Reativação sem plano ativo: cobra na ativação.
  const past = new Date(now.getTime() - DAY);
  assert.ok(renewal.firstChargeAt(past.toISOString(), now) > now);
  assert.ok(renewal.firstChargeAt(null, now) > now);
});

test('cobrança aprovada soma 30 dias sem perder dia pago', () => {
  const approvedAt = new Date('2027-01-26T12:00:00Z');
  const paidUntil = new Date(approvedAt.getTime() + 2 * DAY);
  assert.equal(
    renewal.extendedPaidUntil(paidUntil.toISOString(), approvedAt).getTime(),
    paidUntil.getTime() + 30 * DAY);
  const expired = new Date(approvedAt.getTime() - 3 * DAY);
  assert.equal(
    renewal.extendedPaidUntil(expired.toISOString(), approvedAt).getTime(),
    approvedAt.getTime() + 30 * DAY);
});

test('cartão recusado: 5 dias de graça com ficha liberada, depois pausa', () => {
  const paidUntil = new Date('2027-01-26T12:00:00Z');
  const grace = renewal.graceUntil(paidUntil.toISOString());
  assert.equal(grace.getTime(), paidUntil.getTime() + 5 * DAY);
  const student = {
    plan_paid_until: paidUntil.toISOString(),
    plan_grace_until: grace.toISOString(),
  };
  assert.equal(
    renewal.studentPlanActive(student, new Date(paidUntil.getTime() + 4 * DAY)),
    true);
  assert.equal(
    renewal.studentPlanActive(student, new Date(paidUntil.getTime() + 6 * DAY)),
    false);
});

test('cancelada mostra cancelada; ativa mostra automática', () => {
  assert.equal(renewal.renewalMode({ status: 'active' }), 'automatica');
  assert.equal(renewal.renewalMode({ status: 'pending_creation' }), 'automatica');
  assert.equal(renewal.renewalMode({ status: 'past_due' }), 'automatica');
  assert.equal(renewal.renewalMode({ status: 'cancelled' }), 'cancelada');
  assert.equal(renewal.renewalMode({ status: 'failed' }), 'manual');
});
