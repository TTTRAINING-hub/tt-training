// plans.js — Planos, preços, taxas e regras de entitlement do TT Training.
//
// As regras de plano são aplicadas NO SERVIDOR, nunca se confia no cliente.
//  - trial: 21 dias a partir da criação da conta, alunos ilimitados, tudo liberado.
//  - plano pago do personal (plan_paid_until no futuro): essencial até 25,
//    pro até 60, academia ilimitado — tudo liberado.
//  - bloqueado (trial vencido e sem plano pago): NÃO existe plano grátis
//    fixo (decisão do Flavio, 2026-12-14 — impedia o personal de criar
//    várias contas com e-mails diferentes e nunca pagar). A conta do
//    personal fica bloqueada até assinar; ele só acessa a tela de planos
//    para pedir liberação. Os alunos dele continuam entrando e executando
//    o treino que já têm. Nenhum recurso é travado por plano para quem
//    está em teste ou assinando: catálogo completo (504 vídeos), IA que
//    monta treino/dieta, Assistente TT, dieta, chat e check-in livres.
//  - dono (is_owner): nunca bloqueia.
//  - plano do aluno (R$ 29,90/mês): pacote mensal de ficha — 1 ficha nova
//    por ciclo de 30 dias. Vídeos, dieta e dicas do Assistente TT já são
//    livres; o que se cobra é só a ficha. Sem pacote e sem ficha avulsa, o
//    aluno executa o treino que já tem, mas não recebe ficha nova.
//  - ficha avulsa (R$ 79,90): 1 crédito extra de ficha, vendido pelo
//    personal; divisão registrada de 70% personal / 30% TT Training.

const PLANS = {
  essencial: {
    id: 'essencial',
    name: 'Essencial',
    priceCents: 3900,
    priceLabel: 'R$ 39/mês',
    studentLimit: 25,
    description: 'Até 25 alunos ativos, com todos os recursos liberados.',
    features: [
      'Até 25 alunos ativos',
      'Catálogo completo: 504 exercícios em vídeo',
      'IA que ajuda você, personal, a montar treino e dieta',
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
      'IA que ajuda você, personal, a montar treino e dieta',
    ],
  },
  academia: {
    id: 'academia',
    name: 'Academia',
    priceCents: 9900,
    priceLabel: 'R$ 99+/mês', // a partir de: priceCents é o valor inicial
    studentLimit: null, // ilimitado
    description: 'A partir de R$ 99+/mês, conforme o tamanho da equipe. Alunos ilimitados e gestão da equipe. Para academias.',
    features: [
      'Alunos ilimitados',
      'Tudo do Pro',
      'Gestão da academia e da equipe de personais',
    ],
  },
};

const PLAN_LIST = [PLANS.essencial, PLANS.pro, PLANS.academia];

// Plano do aluno e ficha avulsa (monetização do aluno, aprovada em 2026-12-14).
const STUDENT_PLAN = {
  id: 'aluno',
  name: 'Plano do Aluno',
  priceCents: 2990,
  priceLabel: 'R$ 29,90/mês',
  description:
    'Pacote mensal de ficha: 1 ficha nova por mês com o seu personal. Vídeos, dieta e dicas do Assistente TT já são livres no app.',
  features: [
    '1 ficha nova por mês com o seu personal',
    'Vídeos de treino livres (504 exercícios)',
    'Dieta e dicas do Assistente TT livres',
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

// Recursos do app: livres para todos, em qualquer plano. O plano do
// personal só muda o limite de alunos; a receita do aluno vem só da ficha
// (pacote mensal ou avulsa), nunca de travar vídeo, dieta ou dicas.
const FEATURES_FULL = {
  fullCatalog: true,
  catalogLimit: null,
  aiWorkout: true,
  aiDiet: true,
  assistant: true,
  diet: true,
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
  const isOwner = trainer.is_owner === true || trainer.is_owner === 1 || trainer.is_owner === '1' || trainer.is_owner === 't';

  if (isOwner) {
    return {
      status: 'owner',
      plan: 'owner',
      planName: 'Dono',
      studentLimit: null,
      activeStudents,
      canAddStudent: true,
      blocked: false,
      trialDaysLeft: 0,
      planPaidUntil: trainer.plan_paid_until || null,
      trialUntil: trainer.trial_until,
      features: { ...FEATURES_FULL },
    };
  }

  if (paidUntil && paidUntil > now) {
    const plan = PLANS[trainer.plan] || PLANS.essencial;
    return {
      status: 'paid',
      plan: plan.id,
      planName: plan.name,
      studentLimit: plan.studentLimit,
      activeStudents,
      canAddStudent: plan.studentLimit === null || activeStudents < plan.studentLimit,
      blocked: false,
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
      blocked: false,
      trialDaysLeft,
      planPaidUntil: trainer.plan_paid_until || null,
      trialUntil: trainer.trial_until,
      features: { ...FEATURES_FULL },
    };
  }

  // Teste vencido e sem plano pago: conta bloqueada até assinar.
  // Os dados ficam guardados; assinou, volta tudo.
  return {
    status: 'blocked',
    plan: null,
    planName: 'Sem plano ativo',
    studentLimit: 0,
    activeStudents,
    canAddStudent: false,
    blocked: true,
    trialDaysLeft: 0,
    planPaidUntil: trainer.plan_paid_until || null,
    trialUntil: trainer.trial_until,
    features: { ...FEATURES_FULL },
  };
}

// Entitlement do aluno: plano ativo (plan_paid_until no futuro) dá direito
// à ficha mensal do ciclo. Renovação automática recusada dá 5 dias de
// graça (plan_grace_until) com a ficha ainda liberada enquanto o Mercado
// Pago tenta de novo; depois da graça, pausa a ficha nova. Todo o resto
// (vídeos, dieta, Assistente TT, chat, check-in) é livre com ou sem plano.
function getStudentEntitlement(student) {
  const now = new Date();
  const paidUntil = student && student.plan_paid_until ? new Date(student.plan_paid_until) : null;
  const graceUntil = student && student.plan_grace_until ? new Date(student.plan_grace_until) : null;
  const inGrace = Boolean(
    !(paidUntil && paidUntil > now) && graceUntil && graceUntil > now);
  const active = Boolean((paidUntil && paidUntil > now) || inGrace);
  return {
    status: active ? 'paid' : 'free',
    plan: active ? STUDENT_PLAN.id : 'free',
    planName: active ? STUDENT_PLAN.name : 'Sem plano',
    planPaidUntil: student ? student.plan_paid_until || null : null,
    planGraceUntil: inGrace ? student.plan_grace_until : null,
    inGrace,
    features: {
      monthlyFicha: active,
      diet: true,
      assistant: true,
      fullCatalog: true,
      catalogLimit: null,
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
  FEES,
  feeForMethod,
  getEntitlement,
  getStudentEntitlement,
  fichaAvulsaSplit,
};
