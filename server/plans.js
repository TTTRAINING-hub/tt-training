// plans.js — Planos, preços, taxas e regras de entitlement do TT Training.
//
// As regras de plano são aplicadas NO SERVIDOR, nunca se confia no cliente.
//  - trial: 21 dias a partir da criação da conta, alunos ilimitados.
//  - plano pago (plan_paid_until no futuro): essencial até 25, pro até 60,
//    academia ilimitado.
//  - free (trial vencido e sem plano pago): até 3 alunos ativos.

const PLANS = {
  free: {
    id: 'free',
    name: 'Grátis',
    priceCents: 0,
    priceLabel: 'R$ 0',
    studentLimit: 3,
    description: 'Até 3 alunos ativos. Ideal para começar.',
  },
  essencial: {
    id: 'essencial',
    name: 'Essencial',
    priceCents: 3900,
    priceLabel: 'R$ 39/mês',
    studentLimit: 25,
    description: 'Até 25 alunos ativos.',
  },
  pro: {
    id: 'pro',
    name: 'Pro',
    priceCents: 5900,
    priceLabel: 'R$ 59/mês',
    studentLimit: 60,
    description: 'Até 60 alunos ativos.',
  },
  academia: {
    id: 'academia',
    name: 'Academia',
    priceCents: 9900,
    priceLabel: 'R$ 99/mês',
    studentLimit: null, // ilimitado
    description: 'Alunos ilimitados. Para academias e equipes.',
  },
};

const PLAN_LIST = [PLANS.free, PLANS.essencial, PLANS.pro, PLANS.academia];

// Taxas por cobrança — só registro, sem gateway de pagamento.
// Pix: 1% + R$ 1,99. Cartão: 4,99% + R$ 1,99.
const FEES = {
  pix: { percent: 1, fixedCents: 199, label: 'Pix — 1% + R$ 1,99 por cobrança' },
  cartao: { percent: 4.99, fixedCents: 199, label: 'Cartão — 4,99% + R$ 1,99 por cobrança' },
};

// Valor da taxa (em centavos) para um método e um valor de cobrança.
function feeForMethod(method, amountCents) {
  const fee = FEES[method];
  if (!fee) return 0;
  return Math.round((amountCents * fee.percent) / 100) + fee.fixedCents;
}

// Entitlement do personal: qual plano vale agora e quantos alunos ativos ele
// pode ter. Recebe a linha do trainer e a quantidade atual de alunos ativos.
function getEntitlement(trainer, activeStudents = 0) {
  const now = new Date();
  const paidUntil = trainer.plan_paid_until ? new Date(trainer.plan_paid_until) : null;
  const trialUntil = trainer.trial_until ? new Date(trainer.trial_until) : null;

  if (paidUntil && paidUntil > now) {
    const plan = PLANS[trainer.plan] || PLANS.free;
    return {
      status: 'paid',
      plan: plan.id,
      planName: plan.name,
      studentLimit: plan.studentLimit,
      activeStudents,
      canAddStudent: plan.studentLimit === null || activeStudents < plan.studentLimit,
      trialDaysLeft: 0,
      planPaidUntil: trainer.plan_paid_until,
      trialUntil: trainer.trial_until,
    };
  }

  if (trialUntil && now < trialUntil) {
    const trialDaysLeft = Math.max(
      0,
      Math.ceil((trialUntil.getTime() - now.getTime()) / 86400000)
    );
    return {
      status: 'trial',
      plan: 'trial',
      planName: 'Teste grátis (21 dias)',
      studentLimit: null, // ilimitado no trial
      activeStudents,
      canAddStudent: true,
      trialDaysLeft,
      planPaidUntil: trainer.plan_paid_until || null,
      trialUntil: trainer.trial_until,
    };
  }

  const plan = PLANS.free;
  return {
    status: 'free',
    plan: 'free',
    planName: plan.name,
    studentLimit: plan.studentLimit,
    activeStudents,
    canAddStudent: activeStudents < plan.studentLimit,
    trialDaysLeft: 0,
    planPaidUntil: trainer.plan_paid_until || null,
    trialUntil: trainer.trial_until,
  };
}

module.exports = { PLANS, PLAN_LIST, FEES, feeForMethod, getEntitlement };
