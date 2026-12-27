// reminders.js — Gatilhos da Central de lembretes (item 5, 2026-12-27).
//
// Módulo puro e testável: recebe alunos já enriquecidos pelo routes.js e
// devolve a lista de lembretes de hoje. Critérios declarados:
//  - Treino de hoje: a ficha NÃO tem dia da semana no modelo atual. Usamos
//    o treino mais recente do aluno como "treino para cobrar hoje" somente
//    se ele ainda não treinou hoje (sem sessão hoje e sem check-in de
//    treino hoje). É o mesmo critério da tela inicial do aluno.
//  - Vencimento: students.plan_paid_until (Plano do Aluno) vencendo dentro
//    da antecedência configurada ou já vencido; cobranças pendentes do
//    personal com due_date na mesma janela também entram.
//  - Aluno sumido: sem sessão e sem check-in há X dias (config). Quem está
//    sumido não recebe também o "treino de hoje" (evita cobrança dupla).
// Nenhum envio automático: o personal toca e abre o WhatsApp com a
// mensagem pronta (wa.me). Envio automático exigiria a API oficial paga.

const DEFAULT_CONFIG = {
  treinoHoje: true,
  vencimento: true,
  sumido: true,
  vencimentoDias: 3,
  sumidoDias: 5,
};

function normalizeConfig(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const bool = (v, fb) => (v === undefined || v === null ? fb : v === true || v === 1 || v === '1' || v === 't');
  const clampInt = (v, fb, min, max) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fb;
  };
  return {
    treinoHoje: bool(r.treinoHoje, DEFAULT_CONFIG.treinoHoje),
    vencimento: bool(r.vencimento, DEFAULT_CONFIG.vencimento),
    sumido: bool(r.sumido, DEFAULT_CONFIG.sumido),
    vencimentoDias: clampInt(r.vencimentoDias, DEFAULT_CONFIG.vencimentoDias, 0, 30),
    sumidoDias: clampInt(r.sumidoDias, DEFAULT_CONFIG.sumidoDias, 1, 60),
  };
}

// Telefone brasileiro para wa.me: só dígitos, com DDI 55.
// Aceita "(31) 99999-8888", "31999998888", "5531999998888". Inválido -> null.
function normalizePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 10 || digits.length === 11) return '55' + digits;
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) return digits;
  return null;
}

function whatsappUrl(phone, message) {
  const normalized = normalizePhone(phone);
  if (!normalized) return null;
  return `https://wa.me/${normalized}?text=${encodeURIComponent(message)}`;
}

const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || 'aluno';

// Datas como 'AAAA-MM-DD' (fuso America/Sao_Paulo resolvido por quem chama).
function daysBetween(fromDateStr, toDateStr) {
  const a = Date.parse(fromDateStr + 'T12:00:00Z');
  const b = Date.parse(toDateStr + 'T12:00:00Z');
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 86400000);
}

function fmtBr(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateStr || ''));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(dateStr || '');
}

// students: [{ id, name, phone, active, planPaidUntil ('AAAA-MM-DD'|null),
//   latestWorkoutName, trainedToday, lastActivityDate ('AAAA-MM-DD'|null),
//   createdDate, chargesDue: [{ description, dueDate, amountCents }] }]
// today: 'AAAA-MM-DD'. Retorna itens ordenados: vencido, sumido,
// vencendo, treino de hoje.
function computeReminders(students, today, rawConfig) {
  const config = normalizeConfig(rawConfig);
  const items = [];
  for (const s of Array.isArray(students) ? students : []) {
    if (s.active === false) continue;
    const nome = firstName(s.name);
    const base = { studentId: s.id, studentName: s.name, phone: s.phone || null };

    // --- aluno sumido (calculado antes: suprime o treino de hoje) ---
    let isSumido = false;
    let sumidoDays = null;
    if (config.sumido && !s.trainedToday) {
      const ref = s.lastActivityDate || s.createdDate || null;
      if (ref) {
        sumidoDays = daysBetween(ref, today);
        isSumido = sumidoDays != null && sumidoDays >= config.sumidoDias;
      }
    }
    if (isSumido) {
      items.push({
        ...base,
        kind: 'sumido',
        severity: sumidoDays >= config.sumidoDias * 2 ? 'alta' : 'media',
        title: 'Aluno sumido',
        detail: s.lastActivityDate
          ? `Sem treino nem check-in há ${sumidoDays} dia(s). Última atividade em ${fmtBr(s.lastActivityDate)}.`
          : `Cadastrado há ${sumidoDays} dia(s) e ainda sem nenhum treino ou check-in.`,
        days: sumidoDays,
        message: `Oi, ${nome}! Senti sua falta nos treinos. Está tudo bem? Quando você consegue voltar? Se precisar, eu ajusto seu treino para caber na sua rotina.`,
        studentTitle: 'Sentimos sua falta!',
        studentBody: `Faz ${sumidoDays} dia(s) que você não treina nem faz check-in. Que tal voltar hoje, nem que seja um treino leve?`,
      });
    }

    // --- renovação automática: aviso antes da cobrança e recusa ---
    // Quem renova automático não recebe cobrança manual de vencimento:
    // recebe aviso de que o cartão será cobrado, ou de que recusou.
    const autoRenew = s.autoRenewMode === 'automatica';
    if (config.vencimento && autoRenew && s.autoRenewNextCharge) {
      const diffCharge = daysBetween(today, s.autoRenewNextCharge);
      const refused = ['recycling', 'rejected'].includes(s.autoRenewLastChargeStatus);
      if (refused) {
        items.push({
          ...base,
          kind: 'renovacao_recusada',
          severity: 'alta',
          title: 'Renovação automática recusada',
          detail: `O cartão recusou a renovação de R$ 29,90. O Mercado Pago tenta de novo sozinho${s.planGraceUntil ? ` e a ficha nova fica liberada na graça até ${fmtBr(s.planGraceUntil)}` : ''}.`,
          days: diffCharge,
          message: `Oi, ${nome}! A renovação automática do seu Plano do Aluno (R$ 29,90) foi recusada no cartão. O sistema tenta de novo sozinho, mas confere o limite do cartão ou paga pelo Pix no app para não ficar sem ficha nova.`,
          studentTitle: 'Renovação automática recusada',
          studentBody: `Seu cartão recusou os R$ 29,90 da renovação. Vamos tentar de novo automaticamente${s.planGraceUntil ? ` e sua ficha nova segue liberada até ${fmtBr(s.planGraceUntil)}` : ''}. Confira o limite do cartão ou pague pelo Pix na aba Assinatura.`,
        });
      } else if (diffCharge != null && diffCharge >= 0 && diffCharge <= 3) {
        items.push({
          ...base,
          kind: 'renovacao_proxima',
          severity: 'baixa',
          title: 'Renovação automática chegando',
          detail: `O cartão do aluno será cobrado em R$ 29,90 no dia ${fmtBr(s.autoRenewNextCharge)} (renovação automática que ele escolheu).`,
          days: diffCharge,
          message: `Oi, ${nome}! Passando para avisar: sua renovação automática do Plano do Aluno (R$ 29,90) cai no seu cartão no dia ${fmtBr(s.autoRenewNextCharge)}. Se não quiser renovar, é só cancelar na aba Assinatura do app.`,
          studentTitle: 'Renovação automática chegando',
          studentBody: `No dia ${fmtBr(s.autoRenewNextCharge)} seu cartão será cobrado em R$ 29,90 pela renovação automática que você escolheu. Para não renovar, toque em "Cancelar renovação" na aba Assinatura.`,
        });
      }
    }

    // --- vencimento do Plano do Aluno (manual) ---
    if (config.vencimento && s.planPaidUntil && !autoRenew) {
      const diff = daysBetween(today, s.planPaidUntil); // >0 falta, <0 venceu
      if (diff != null && diff <= config.vencimentoDias) {
        const vencido = diff < 0;
        items.push({
          ...base,
          kind: vencido ? 'vencido' : 'vencendo',
          severity: vencido ? 'alta' : 'media',
          title: vencido ? 'Plano do Aluno vencido' : 'Plano do Aluno vencendo',
          detail: vencido
            ? `Venceu em ${fmtBr(s.planPaidUntil)} (há ${-diff} dia(s)).`
            : diff === 0
              ? `Vence hoje, ${fmtBr(s.planPaidUntil)}.`
              : `Vence em ${fmtBr(s.planPaidUntil)} (em ${diff} dia(s)).`,
          days: diff,
          message: vencido
            ? `Oi, ${nome}! Seu Plano do Aluno venceu em ${fmtBr(s.planPaidUntil)}. Quer renovar para continuar recebendo ficha nova todo mês? Posso te passar as opções de pagamento.`
            : `Oi, ${nome}! Seu Plano do Aluno vence em ${fmtBr(s.planPaidUntil)}. Quer renovar agora para não ficar sem ficha nova? Posso te passar as opções de pagamento.`,
          studentTitle: vencido ? 'Seu Plano do Aluno venceu' : 'Seu Plano do Aluno está vencendo',
          studentBody: vencido
            ? `Ele venceu em ${fmtBr(s.planPaidUntil)}. Renove na aba Assinatura para continuar recebendo ficha nova todo mês.`
            : `Ele vence em ${fmtBr(s.planPaidUntil)}. Renove na aba Assinatura para não ficar sem ficha nova.`,
        });
      }
    }

    // --- cobranças pendentes do personal ---
    if (config.vencimento) {
      for (const c of Array.isArray(s.chargesDue) ? s.chargesDue : []) {
        if (!c.dueDate) continue;
        const diff = daysBetween(today, c.dueDate);
        if (diff == null || diff > config.vencimentoDias) continue;
        const vencido = diff < 0;
        const valor = c.amountCents != null
          ? (Number(c.amountCents) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
          : null;
        items.push({
          ...base,
          kind: vencido ? 'vencido' : 'vencendo',
          severity: vencido ? 'alta' : 'media',
          title: vencido ? 'Cobrança vencida' : 'Cobrança vencendo',
          detail: `${c.description || 'Cobrança'}${valor ? ' · ' + valor : ''} · ${vencido ? 'venceu' : 'vence'} em ${fmtBr(c.dueDate)}.`,
          days: diff,
          message: `Oi, ${nome}! Passando para lembrar da cobrança "${c.description || 'mensalidade'}"${valor ? ' de ' + valor : ''}, com vencimento em ${fmtBr(c.dueDate)}. Qualquer dúvida, me chama aqui.`,
          studentTitle: vencido ? 'Cobrança vencida' : 'Cobrança vencendo',
          studentBody: `${c.description || 'Cobrança'}${valor ? ' de ' + valor : ''} ${vencido ? 'venceu' : 'vence'} em ${fmtBr(c.dueDate)}. Fale com seu personal.`,
        });
      }
    }

    // --- treino de hoje ---
    if (config.treinoHoje && !isSumido && !s.trainedToday && s.latestWorkoutName) {
      items.push({
        ...base,
        kind: 'treino_hoje',
        severity: 'baixa',
        title: 'Treino de hoje',
        detail: `Ainda não treinou hoje. Treino atual: ${s.latestWorkoutName}.`,
        days: 0,
        message: `Oi, ${nome}! Hoje é dia de treino: ${s.latestWorkoutName}. Já está tudo pronto no app. Bora? Depois me conta como foi.`,
        studentTitle: 'Hoje é dia de treino!',
        studentBody: `Seu treino "${s.latestWorkoutName}" está pronto no app. Bora treinar?`,
      });
    }
  }
  const order = { vencido: 0, renovacao_recusada: 0, sumido: 1, vencendo: 2, renovacao_proxima: 2, treino_hoje: 3 };
  items.sort((a, b) =>
    (order[a.kind] - order[b.kind]) ||
    String(a.studentName).localeCompare(String(b.studentName), 'pt-BR'));
  return items.map((it) => ({ ...it, whatsappUrl: whatsappUrl(it.phone, it.message) }));
}

module.exports = {
  DEFAULT_CONFIG,
  normalizeConfig,
  normalizePhone,
  whatsappUrl,
  daysBetween,
  computeReminders,
};
