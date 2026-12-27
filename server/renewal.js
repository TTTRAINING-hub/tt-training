// renewal.js — Regras puras da renovação automática opcional do Plano do
// Aluno (R$ 29,90 a cada 30 dias), ordem do Flavio em 2026-12-27.
//
// Como funciona, em linguagem simples:
// - O aluno escolhe na hora de pagar com cartão: "Renovar todo mês no meu
//   cartão" ou "Pagar só este mês". Sem escolha explícita, nada renova.
// - Quem escolhe renovar autoriza uma assinatura no Mercado Pago
//   (preapproval). A chave secreta continua no cofre da Muse: a rodada de
//   sincronização cria/cancela a assinatura e confere cada cobrança,
//   mandando a liberação assinada ao TT. Sem link de pagamento.
// - Cancelar é imediato no TT e vale até o fim do mês já pago.
// - Se o cartão recusar, o Mercado Pago tenta de novo sozinho (recycling)
//   e o aluno ganha 5 dias de graça com ficha nova liberada. Depois disso,
//   pausa a ficha nova até pagar. Nunca cobra duas vezes o mesmo ciclo:
//   cada cobrança tem id próprio e só libera uma vez.

const RENEWAL_AMOUNT_CENTS = 2990;
const RENEWAL_CYCLE_DAYS = 30;
const RENEWAL_GRACE_DAYS = 5;

// Estados guardados em mp_subscriptions.status:
// pending_creation (aceite dado, assinatura ainda não criada no MP),
// active (renovando), past_due (cobrança recusada além da graça),
// cancelled (aluno cancelou), failed (não deu para criar/pagar).
const ACTIVE_STATUSES = new Set(['pending_creation', 'active', 'past_due']);

function isRenewalActive(status) {
  return ACTIVE_STATUSES.has(String(status || ''));
}

// Modo que o personal vê (sem dado de cartão): automática, manual ou
// cancelada.
function renewalMode(subscription) {
  if (!subscription) return 'manual';
  if (subscription.status === 'cancelled') return 'cancelada';
  if (isRenewalActive(subscription.status)) return 'automatica';
  return 'manual';
}

function addDays(date, days) {
  return new Date(new Date(date).getTime() + days * 86400000);
}

// Primeira cobrança da assinatura: no vencimento do mês já pago. Se o
// plano já venceu (reativação sem plano ativo), cobra na ativação.
function firstChargeAt(planPaidUntil, now = new Date()) {
  const paid = planPaidUntil ? new Date(planPaidUntil) : null;
  if (paid && !Number.isNaN(paid.getTime()) && paid > now) return paid;
  return new Date(now.getTime() + 60000);
}

// Fim da graça quando a cobrança automática recusa: 5 dias depois do
// vencimento do mês pago.
function graceUntil(planPaidUntil) {
  if (!planPaidUntil) return null;
  const paid = new Date(planPaidUntil);
  if (Number.isNaN(paid.getTime())) return null;
  return addDays(paid, RENEWAL_GRACE_DAYS);
}

// Novo vencimento depois de uma cobrança de renovação aprovada: soma 30
// dias ao vencimento atual se ele ainda está no futuro (não perde dia
// pago); se já venceu, conta 30 dias da aprovação.
function extendedPaidUntil(planPaidUntil, approvedAt = new Date()) {
  const paid = planPaidUntil ? new Date(planPaidUntil) : null;
  const base = paid && !Number.isNaN(paid.getTime()) && paid > approvedAt
    ? paid
    : approvedAt;
  return addDays(base, RENEWAL_CYCLE_DAYS);
}

// O aluno ainda recebe ficha nova? Plano pago ou dentro da graça da
// renovação recusada.
function studentPlanActive(student, now = new Date()) {
  const paid = student && student.plan_paid_until
    ? new Date(student.plan_paid_until) : null;
  if (paid && !Number.isNaN(paid.getTime()) && paid > now) return true;
  const grace = student && student.plan_grace_until
    ? new Date(student.plan_grace_until) : null;
  return Boolean(grace && !Number.isNaN(grace.getTime()) && grace > now);
}

// Valida o aceite vindo da tela: renovação só com escolha explícita e
// token próprio da assinatura (diferente do token que pagou o mês).
function validateAutoRenewChoice(body, kind) {
  if (!body || body.autoRenew !== true) return null; // manual, sem erro
  if (kind !== 'plano') {
    return 'Renovação automática só vale para o Plano do Aluno. A ficha avulsa é compra única.';
  }
  const renewalToken = String(body.renewalCardToken || '').trim();
  if (!renewalToken) {
    return 'Para renovar todo mês no cartão, confirme os dados do cartão de novo ou escolha "Pagar só este mês".';
  }
  if (renewalToken === String(body.cardToken || '').trim()) {
    return 'Para renovar todo mês no cartão, confirme os dados do cartão de novo ou escolha "Pagar só este mês".';
  }
  return null;
}

module.exports = {
  RENEWAL_AMOUNT_CENTS,
  RENEWAL_CYCLE_DAYS,
  RENEWAL_GRACE_DAYS,
  isRenewalActive,
  renewalMode,
  firstChargeAt,
  graceUntil,
  extendedPaidUntil,
  studentPlanActive,
  validateAutoRenewChoice,
};
