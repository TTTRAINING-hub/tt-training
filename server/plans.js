// plans.js — Planos, preços, taxas e regras de entitlement do TT Training.
//
// As regras de plano são aplicadas NO SERVIDOR, nunca se confia no cliente.
//  - trial: 21 dias a partir da criação da conta, alunos ilimitados, tudo liberado.
//  - plano pago do personal (plan_paid_until no futuro): essencial até 25,
//    pro até 60, academia ilimitado — tudo liberado.
//  - free (trial vencido e sem plano pago): até 3 alunos ativos, catálogo
//    reduzido (120 exercícios originais + exercícios próprios), sem IA que
//    monta treino/dieta e sem Assistente TT.
//  - plano do aluno (R$ 29,90/mês): 1 ficha nova por mês, dieta, Assistente
//    TT e catálogo completo. Sem plano, o aluno executa o treino que já tem,
//    mas não recebe ficha nova, dieta nem assistente.
//  - ficha avulsa (R$ 79,90): 1 crédito extra de ficha, vendido pelo
//    personal; divisão registrada de 70% personal / 30% TT Training.

const PLANS = {
  free: {
    id: 'free',
    name: 'Grátis',
    priceCents: 0,
    priceLabel: 'R$ 0',
    studentLimit: 3,
    description:
      'Até 3 alunos ativos, catálogo com 120 exercícios e montador de treinos. IA e Assistente TT nos planos pagos.',
    features: [
      'Até 3 alunos ativos',
      'Catálogo com 120 exercícios em vídeo',
      'Montador de treinos e 5 modelos prontos',
      'Chat e check-in com os alunos',
    ],
  },
  essencial: {
    id: 'essencial',
    name: 'Essencial',
    priceCents: 3900,
    priceLabel: 'R$ 39/mês',
    studentLimit: 25,
    description: 'Até 25 alunos ativos, catálogo completo e IAs liberadas.',
    features: [
      'Até 25 alunos ativos',
      'Catálogo completo: 504 exercícios em vídeo',
      'IA que monta treino e IA que monta dieta',
      'Assistente TT, dieta, chat e check-in',
      'Financeiro com cobranças',
    ],
  },
  pro: {
    id: 'pro',
    name: 'Pro',
    priceCents: 5900,
    priceLabel: 'R$ 59/mês',
    studentLimit: 60,
    description: 'Até 60 alunos ativos, tudo do Essencial.',
    features: [
      'Até 60 alunos ativos',
      'Tudo do Essencial',
      'Catálogo completo: 504 exercícios em vídeo',
      'IA que monta treino e IA que monta dieta',
    ],
  },
  academia: {
    id: 'academia',
    name: 'Academia',
    priceCents: 9900,
    priceLabel: 'R$ 99/mês',
    studentLimit: null, // ilimitado
    description: 'Alunos ilimitados e gestão da equipe. Para academias.',
    features: [
      'Alunos ilimitados',
      'Tudo do Pro',
      'Gestão da academia e da equipe de personais',
    ],
  },
};

const PLAN_LIST = [PLANS.free, PLANS.essencial, PLANS.pro, PLANS.academia];

// Plano do aluno e ficha avulsa (monetização do aluno, aprovada em 2026-12-14).
const STUDENT_PLAN = {
  id: 'aluno',
  name: 'Plano do Aluno',
  priceCents: 2990,
  priceLabel: 'R$ 29,90/mês',
  description:
    '1 ficha nova por mês com o seu personal, dieta, Assistente TT e catálogo completo com 504 vídeos.',
  features: [
    '1 ficha nova por mês',
    'Dieta com check-in das refeições',
    'Assistente TT para tirar dúvidas',
    'Catálogo completo: 504 exercícios em vídeo',
    'Chat e check-in diário',
  ],
};

const FICHA_AVULSA = {
  id: 'ficha_avulsa',
  name: 'Ficha avulsa',
  priceCents: 7990,
  priceLabel: 'R$ 79,90',
  trainerSharePct: 70, // personal que vende fica com 70%
  platformSharePct: 30, // TT Training fica com 30%
  description:
    'Uma ficha extra fora do ciclo mensal, montada pelo seu personal. No mercado, uma ficha custa cerca de R$ 100.',
};

// Quantos exercícios do catálogo o plano Grátis enxerga (os 120 originais).
const FREE_CATALOG_LIMIT = 120;

// Recursos por situação do personal. Trial e plano pago: tudo liberado.
const FEATURES_FULL = {
  fullCatalog: true,
  catalogLimit: null,
  aiWorkout: true,
  aiDiet: true,
  assistant: true,
};
const FEATURES_FREE = {
  fullCatalog: false,
  catalogLimit: FREE_CATALOG_LIMIT,
  aiWorkout: false,
  aiDiet: false,
  assistant: false,
};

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

// Entitlement do personal: qual plano vale agora, quantos alunos ativos ele
// pode ter e quais recursos estão liberados. Recebe a linha do trainer e a
// quantidade atual de alunos ativos.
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
      features: { ...FEATURES_FULL },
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
      features: { ...FEATURES_FULL },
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
    features: { ...FEATURES_FREE },
  };
}

// Entitlement do aluno: plano ativo (plan_paid_until no futuro) libera ficha
// mensal, dieta, assistente e catálogo completo. Sem plano, só executa o
// treino que já tem (chat e check-in continuam, para não matar o vínculo).
function getStudentEntitlement(student) {
  const now = new Date();
  const paidUntil = student && student.plan_paid_until ? new Date(student.plan_paid_until) : null;
  const active = Boolean(paidUntil && paidUntil > now);
  return {
    status: active ? 'paid' : 'free',
    plan: active ? STUDENT_PLAN.id : 'free',
    planName: active ? STUDENT_PLAN.name : 'Sem plano',
    planPaidUntil: student ? student.plan_paid_until || null : null,
    features: {
      monthlyFicha: active,
      diet: active,
      assistant: active,
      fullCatalog: active,
      catalogLimit: active ? null : FREE_CATALOG_LIMIT,
    },
  };
}

// Divisão da ficha avulsa em centavos: 70% personal / 30% plataforma.
function fichaAvulsaSplit(amountCents = FICHA_AVULSA.priceCents) {
  const trainerShareCents = Math.round((amountCents * FICHA_AVULSA.trainerSharePct) / 100);
  return {
    amountCents,
    trainerShareCents,
    platformShareCents: amountCents - trainerShareCents,
  };
}

module.exports = {
  PLANS,
  PLAN_LIST,
  STUDENT_PLAN,
  FICHA_AVULSA,
  FREE_CATALOG_LIMIT,
  FEES,
  feeForMethod,
  getEntitlement,
  getStudentEntitlement,
  fichaAvulsaSplit,
};
