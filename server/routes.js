// routes.js — Rotas da API do TT Training (todas sob /api, JSON).
//
// Erros sempre no formato { error, message } com message em pt-BR.
// Regras de plano são aplicadas aqui, no servidor, nunca se confia no cliente.

const express = require('express');
const crypto = require('crypto');
const { query, get, run, withTransaction } = require('./db');
const mercadoPago = require('./mercado_pago');
const musePayments = require('./muse_payments');
const mercadoPagoEnabled = () => mercadoPago.isConfigured() || musePayments.isEnabled();
const {
  requireAuth,
  requireTrainer,
  requireOwner,
  createSession,
  hashPassword,
  verifyPassword,
} = require('./auth');
const {
  PLANS,
  PLAN_LIST,
  STUDENT_PLAN,
  FICHA_AVULSA,
  FEES,
  feeForMethod,
  getEntitlement,
  getStudentEntitlement,
  fichaAvulsaSplit,
} = require('./plans');
const { cpfDigits, isValidCpf, maskCpf } = require('./cpf');
const assistant = require('./assistant');
const assistantLlm = require('./assistant_llm');
const aiWorkout = require('./ai_workout');
const aiDiet = require('./ai_diet');
const diet = require('./diet');
const reminders = require('./reminders');
const health = require('./health');
const renewal = require('./renewal');

const router = express.Router();

// ---------------------------------------------------------------- utilidades

const toBool = (v) => v === true || v === 1 || v === '1' || v === 't';
const nowIso = () => new Date().toISOString();
const addDaysIso = (days) => new Date(Date.now() + days * 86400000).toISOString();
const todayStr = () => new Date().toISOString().slice(0, 10);

// Prazo do repasse da ficha avulsa: até 2 dias úteis após a liberação
// (decided_at). Pula sábado/domingo; feriado não entra na conta, então o
// dono trata a data como teto interno, não promessa de calendário.
function payoutDueAt(decidedAt) {
  if (!decidedAt) return null;
  const d = new Date(decidedAt);
  if (Number.isNaN(d.getTime())) return null;
  let left = 2;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) left -= 1;
  }
  return d.toISOString();
}

// Instrumentação fase 1 (rodada 02): eventos first-party, sem dado pessoal.
// Nunca gravar nome, e-mail ou CPF em evento — só id interno quando logado,
// UTM sanitizada, plano e valor quando aplicável. Falha de medição nunca
// quebra o fluxo principal (try/catch em trackEvent).
const ANALYTICS_EVENTS = new Set([
  'page_view', 'cta_trial_click', 'signup_start', 'signup_done',
  'first_student_created', 'first_workout_created', 'trial_expired',
  'plan_paid', 'ficha_sold',
]);
const PUBLIC_EVENTS = new Set(['page_view', 'cta_trial_click', 'signup_start']);
function sanitizeUtm(utm) {
  const clean = (v) => {
    if (typeof v !== 'string') return null;
    const out = v.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 80);
    return out || null;
  };
  const u = utm && typeof utm === 'object' ? utm : {};
  return {
    source: clean(u.source || u.utm_source),
    medium: clean(u.medium || u.utm_medium),
    campaign: clean(u.campaign || u.utm_campaign),
    content: clean(u.content || u.utm_content),
  };
}
async function trackEvent(eventName, opts = {}) {
  try {
    if (!ANALYTICS_EVENTS.has(eventName)) return;
    const utm = sanitizeUtm(opts.utm);
    await run(
      `INSERT INTO analytics_events
         (event_name, trainer_id, utm_source, utm_medium, utm_campaign, utm_content, plan, amount_cents, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        eventName,
        opts.trainerId || null,
        utm.source, utm.medium, utm.campaign, utm.content,
        opts.plan ? String(opts.plan).slice(0, 40) : null,
        Number.isFinite(opts.amountCents) ? Math.round(opts.amountCents) : null,
        nowIso(),
      ]
    );
  } catch (_) { /* medição nunca quebra o app */ }
}
async function maybeTrackTrialExpired(trainer) {
  try {
    if (!trainer || !trainer.trial_until) return;
    const ent = getEntitlement(trainer, 0);
    if (!ent.blocked) return;
    const existing = await get(
      "SELECT id FROM analytics_events WHERE event_name = 'trial_expired' AND trainer_id = $1",
      [trainer.id]
    );
    if (!existing) await trackEvent('trial_expired', { trainerId: trainer.id });
  } catch (_) { /* idem */ }
}

function bad(res, status, error, message) {
  return res.status(status).json({ error, message });
}

function camposObrigatorios(body, fields) {
  const faltando = fields.filter(
    (f) => body[f] === undefined || body[f] === null || body[f] === ''
  );
  return faltando.length ? `Campos obrigatórios ausentes: ${faltando.join(', ')}` : null;
}

// Extrai o videoId de uma URL do YouTube (watch, youtu.be, shorts, embed).
function extractVideoId(url) {
  if (!url) return null;
  const m = String(url).match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([A-Za-z0-9_-]{6,})/);
  return m ? m[1] : null;
}

function trainerPublic(t) {
  return {
    id: t.id,
    name: t.name,
    email: t.email,
    role: 'trainer',
    gym: t.gym || null,
    isOwner: toBool(t.is_owner),
    plan: t.plan,
    gymManagerId: t.gym_manager_id || null,
    hasCpf: Boolean(t.cpf),
    needsCpf: !t.cpf,
    cpfMasked: t.cpf ? maskCpf(t.cpf) : null,
    trialUntil: t.trial_until,
    planPaidUntil: t.plan_paid_until || null,
    createdAt: t.created_at,
  };
}

function studentPublic(s, self = false) {
  const ent = getStudentEntitlement(s);
  return {
    hasCpf: Boolean(s.cpf),
    needsCpf: !s.cpf,
    // CPF inteiro nunca sai da API; mascarado só para o próprio aluno.
    cpfMasked: self && s.cpf ? maskCpf(s.cpf) : null,
    id: s.id,
    trainerId: s.trainer_id,
    name: s.name,
    email: s.email,
    phone: s.phone || null,
    role: 'student',
    mustChangePassword: toBool(s.must_change_password),
    active: toBool(s.active),
    createdAt: s.created_at,
    planStatus: ent.status,
    planPaidUntil: ent.planPaidUntil,
  };
}

function exercisePublic(e) {
  return {
    id: e.id,
    name: e.name,
    group: e.group_name,
    type: e.type || null,
    videoTitle: e.video_title || null,
    channel: e.channel || null,
    youtubeUrl: e.youtube_url || null,
    videoId: e.video_id || null,
    shorts: toBool(e.shorts),
    note: e.note || null,
    createdByTrainerId: e.created_by_trainer_id || null,
  };
}

function chargePublic(c) {
  return {
    id: c.id,
    trainerId: c.trainer_id,
    studentId: c.student_id,
    studentName: c.student_name || null,
    description: c.description,
    amountCents: c.amount_cents,
    method: c.method,
    feeCents: feeForMethod(c.method, c.amount_cents),
    status: c.status,
    dueDate: c.due_date || null,
    paidAt: c.paid_at || null,
    createdAt: c.created_at,
  };
}

async function countActiveStudents(trainerId) {
  const row = await get(
    'SELECT COUNT(*) AS n FROM students WHERE trainer_id = $1 AND active = $2',
    [trainerId, true]
  );
  return Number(row.n);
}

// O aluno pertence ao personal? Retorna o aluno ou null.
async function studentOfTrainer(studentId, trainerId) {
  return get('SELECT * FROM students WHERE id = $1 AND trainer_id = $2', [studentId, trainerId]);
}

// Garante que o personal pode adicionar/reativar um aluno (limite do plano).
async function checkStudentLimit(res, trainer) {
  const active = await countActiveStudents(trainer.id);
  const entitlement = getEntitlement(trainer, active);
  if (!entitlement.canAddStudent) {
    const limite = entitlement.studentLimit;
    bad(
      res,
      403,
      'LIMIT_REACHED',
      limite === null
        ? 'Limite de alunos atingido.'
        : `Limite de alunos atingido: seu plano permite até ${limite} aluno(s) ativo(s). Faça upgrade do plano para adicionar mais alunos.`
    );
    return null;
  }
  return entitlement;
}

// ------------------------------------------------------- CPF (conta única)
// Uma conta por CPF, valendo para personal e aluno: o mesmo CPF não cria
// segunda conta em nenhum dos cadastros. Guardamos só os dígitos.
const CPF_IN_USE_MSG =
  'Já existe uma conta com este CPF no TT Training. Use a conta existente ou fale com o suporte.';
const CPF_INVALID_MSG = 'CPF inválido. Confira os números e tente de novo.';

// Retorna os dígitos se o CPF for válido e livre; senão responde o erro
// (400 inválido / 409 já em uso) e retorna null. exclude permite ao
// próprio usuário completar o CPF sem colidir consigo mesmo.
async function checkCpf(res, rawCpf, exclude = null) {
  if (!isValidCpf(rawCpf)) {
    bad(res, 400, 'CPF_INVALID', CPF_INVALID_MSG);
    return null;
  }
  const cpf = cpfDigits(rawCpf);
  const t = await get('SELECT id FROM trainers WHERE cpf = $1', [cpf]);
  if (t && !(exclude && exclude.type === 'trainer' && Number(t.id) === Number(exclude.id))) {
    bad(res, 409, 'CPF_IN_USE', CPF_IN_USE_MSG);
    return null;
  }
  const st = await get('SELECT id FROM students WHERE cpf = $1', [cpf]);
  if (st && !(exclude && exclude.type === 'student' && Number(st.id) === Number(exclude.id))) {
    bad(res, 409, 'CPF_IN_USE', CPF_IN_USE_MSG);
    return null;
  }
  return cpf;
}

// ------------------------------------------------------- ficha do aluno
// Monetização (correção do Flavio, 2026-12-14): nenhum recurso é travado.
// Vídeos (504), Assistente TT (só dicas), dieta, chat e check-in são livres
// para personal e aluno em qualquer plano. A receita vem só da ficha:
// pacote mensal do aluno (R$ 29,90, 1 ficha/ciclo) ou ficha avulsa
// (R$ 79,90). Entregar treino novo (manual, modelo ou gerado por IA)
// consome a ficha do aluno; sem ficha, 403 FICHA_REQUIRED. A IA monta para
// o personal revisar — aplicar é que entrega, e aplicar consome a ficha.

// Situação de ficha do aluno: créditos disponíveis, ficha mensal do ciclo,
// janela de montagem aberta e pedido pendente.
async function studentFichaStatus(student) {
  const credits = await query(
    `SELECT * FROM ficha_credits WHERE student_id = $1 AND status = 'available'
     ORDER BY created_at ASC, id ASC`,
    [student.id]
  );
  const ent = getStudentEntitlement(student);
  let monthlyAvailable = false;
  let monthlyNextAt = null;
  if (ent.status === 'paid') {
    const lastMonthly = await get(
      `SELECT used_at FROM ficha_credits
       WHERE student_id = $1 AND source = 'mensal' AND status = 'used'
       ORDER BY used_at DESC`,
      [student.id]
    );
    if (!lastMonthly || !lastMonthly.used_at) {
      monthlyAvailable = true;
    } else {
      const next = new Date(lastMonthly.used_at).getTime() + 30 * 86400000;
      monthlyAvailable = Date.now() >= next;
      monthlyNextAt = monthlyAvailable ? null : new Date(next).toISOString();
    }
  }
  const windowUntil = student.ficha_window_until || null;
  const windowOpen = Boolean(windowUntil && new Date(windowUntil) > new Date());
  const pending = await get(
    `SELECT * FROM student_subscription_requests
     WHERE student_id = $1 AND status = 'pending' ORDER BY created_at DESC`,
    [student.id]
  );
  return {
    planStatus: ent.status,
    planPaidUntil: ent.planPaidUntil,
    planGraceUntil: ent.planGraceUntil || null,
    inGrace: Boolean(ent.inGrace),
    creditsAvailable: credits.length,
    creditsBySource: credits.reduce((acc, c) => {
      acc[c.source] = (acc[c.source] || 0) + 1;
      return acc;
    }, {}),
    monthlyFichaAvailable: monthlyAvailable,
    monthlyFichaNextAt: monthlyNextAt,
    fichaWindowUntil: windowOpen ? windowUntil : null,
    canReceiveFicha: windowOpen || monthlyAvailable || credits.length > 0,
    pendingRequest: pending
      ? {
          id: pending.id,
          kind: pending.kind,
          amountCents: pending.amount_cents,
          createdAt: pending.created_at,
        }
      : null,
  };
}

// Consome o direito a uma ficha nova para o aluno (criar treino/modelo/cópia).
// Ordem: janela de montagem aberta (mesma ficha, 7 dias) → ficha mensal do
// plano → crédito avulso disponível. Retorna a origem ou null se
// o aluno não tem direito (quem chama responde 403 FICHA_REQUIRED).
async function consumeFichaCredit(student) {
  const status = await studentFichaStatus(student);
  if (status.fichaWindowUntil) return { source: 'janela' };
  const windowUntil = addDaysIso(7);
  if (status.monthlyFichaAvailable) {
    await run(
      `INSERT INTO ficha_credits (student_id, trainer_id, source, status, created_at, used_at)
       VALUES ($1,$2,'mensal','used',$3,$4)`,
      [student.id, student.trainer_id, nowIso(), nowIso()]
    );
    await run('UPDATE students SET ficha_window_until = $1 WHERE id = $2', [windowUntil, student.id]);
    return { source: 'mensal' };
  }
  const credit = await get(
    `SELECT * FROM ficha_credits WHERE student_id = $1 AND status = 'available'
     ORDER BY created_at ASC, id ASC`,
    [student.id]
  );
  if (credit) {
    await run(
      "UPDATE ficha_credits SET status = 'used', used_at = $1 WHERE id = $2",
      [nowIso(), credit.id]
    );
    await run('UPDATE students SET ficha_window_until = $1 WHERE id = $2', [windowUntil, student.id]);
    return { source: credit.source };
  }
  return null;
}

const FICHA_REQUIRED_MSG =
  'Este aluno não tem ficha disponível. Ele pode assinar o Plano do Aluno (R$ 29,90/mês, com 1 ficha nova por mês) ou comprar uma ficha avulsa (R$ 79,90 — no mercado custa cerca de R$ 100). Editar os treinos que ele já tem continua liberado.';

// ---------------------------------------------------------------- autenticação

// POST /api/auth/register-trainer
router.post('/auth/register-trainer', async (req, res, next) => {
  try {
    const { name, password, gym } = req.body || {};
    const email = String((req.body || {}).email || '').trim().toLowerCase();
    const erro = camposObrigatorios(req.body || {}, ['name', 'email', 'password', 'cpf']);
    if (erro) return bad(res, 400, 'VALIDATION', erro);
    if (String(password).length < 6) {
      return bad(res, 400, 'VALIDATION', 'A senha deve ter pelo menos 6 caracteres.');
    }
    const existente = await get('SELECT id FROM trainers WHERE LOWER(email) = $1', [email]);
    if (existente) {
      return bad(res, 409, 'EMAIL_IN_USE', 'Já existe um personal com este e-mail.');
    }
    const cpf = await checkCpf(res, req.body.cpf);
    if (!cpf) return; // 400/409 já respondido
    const total = await get('SELECT COUNT(*) AS n FROM trainers');
    const isOwner = Number(total.n) === 0; // o primeiro personal vira o dono (Flavio)
    const createdAt = nowIso();
    const trialUntil = addDaysIso(21);
    const utm = sanitizeUtm(req.body.utm);
    const inserted = await run(
      `INSERT INTO trainers (name, email, password_hash, gym, is_owner, cpf, plan, trial_until, plan_paid_until, utm_source, utm_medium, utm_campaign, utm_content, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,'none',$7,NULL,$8,$9,$10,$11,$12) RETURNING id`,
      [name, email, hashPassword(password), gym || null, isOwner, cpf, trialUntil, utm.source, utm.medium, utm.campaign, utm.content, createdAt]
    );
    const trainer = await get('SELECT * FROM trainers WHERE id = $1', [inserted.lastID]);
    await trackEvent('signup_done', { trainerId: trainer.id, utm });
    const token = await createSession('trainer', trainer.id);
    return res.status(201).json({ token, user: trainerPublic(trainer) });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/login — procura em trainers e depois em students.
router.post('/auth/login', async (req, res, next) => {
  try {
    const { password } = req.body || {};
    const email = String((req.body || {}).email || '').trim().toLowerCase();
    const erro = camposObrigatorios(req.body || {}, ['email', 'password']);
    if (erro) return bad(res, 400, 'VALIDATION', erro);

    const trainer = await get('SELECT * FROM trainers WHERE LOWER(email) = $1', [email]);
    if (trainer && verifyPassword(password, trainer.password_hash)) {
      const token = await createSession('trainer', trainer.id);
      return res.json({ token, user: trainerPublic(trainer) });
    }
    const student = await get('SELECT * FROM students WHERE LOWER(email) = $1', [email]);
    if (student && verifyPassword(password, student.password_hash)) {
      const token = await createSession('student', student.id);
      return res.json({
        token,
        user: studentPublic(student, true),
        mustChangePassword: toBool(student.must_change_password),
      });
    }
    return bad(res, 401, 'INVALID_CREDENTIALS', 'E-mail ou senha incorretos.');
  } catch (err) {
    return next(err);
  }
});

// GET /api/auth/me — usuário + plano/entitlement (personal) ou vínculo (aluno).
router.get('/auth/me', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType === 'trainer') {
      const trainer = req.auth.user;
      const active = await countActiveStudents(trainer.id);
      const entitlement = getEntitlement(trainer, active);
      await maybeTrackTrialExpired(trainer);
      return res.json({ user: trainerPublic(trainer), entitlement });
    }
    const student = req.auth.user;
    const trainer = await get('SELECT id, name, gym FROM trainers WHERE id = $1', [student.trainer_id]);
    const entitlement = getStudentEntitlement(student);
    const ficha = await studentFichaStatus(student);
    return res.json({
      user: studentPublic(student, true),
      trainer: trainer ? { id: trainer.id, name: trainer.name, gym: trainer.gym || null } : null,
      entitlement,
      ficha,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/complete-cpf — contas antigas (sem CPF) completam o CPF
// ao entrar. Vale para personal (inclusive o dono) e aluno.
router.post('/auth/complete-cpf', requireAuth, async (req, res, next) => {
  try {
    const { cpf: rawCpf } = req.body || {};
    const erro = camposObrigatorios(req.body || {}, ['cpf']);
    if (erro) return bad(res, 400, 'VALIDATION', erro);
    const user = req.auth.user;
    if (user.cpf) {
      return bad(res, 409, 'CPF_ALREADY_SET', 'Esta conta já tem CPF cadastrado.');
    }
    const cpf = await checkCpf(res, rawCpf, { type: req.auth.userType, id: user.id });
    if (!cpf) return; // 400/409 já respondido
    const table = req.auth.userType === 'trainer' ? 'trainers' : 'students';
    await run(`UPDATE ${table} SET cpf = $1 WHERE id = $2`, [cpf, user.id]);
    const updated = await get(`SELECT * FROM ${table} WHERE id = $1`, [user.id]);
    return res.json({
      ok: true,
      message: 'CPF cadastrado. Obrigado!',
      user: req.auth.userType === 'trainer' ? trainerPublic(updated) : studentPublic(updated, true),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/change-password
router.post('/auth/change-password', requireAuth, async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    const erro = camposObrigatorios(req.body || {}, ['currentPassword', 'newPassword']);
    if (erro) return bad(res, 400, 'VALIDATION', erro);
    if (String(newPassword).length < 6) {
      return bad(res, 400, 'VALIDATION', 'A nova senha deve ter pelo menos 6 caracteres.');
    }
    const user = req.auth.user;
    if (!verifyPassword(currentPassword, user.password_hash)) {
      return bad(res, 401, 'INVALID_PASSWORD', 'A senha atual está incorreta.');
    }
    const table = req.auth.userType === 'trainer' ? 'trainers' : 'students';
    // Placeholders em ordem crescente ($1, $2, $3): o modo SQLite traduz
    // $n para ? em ordem de aparição na string, então $3 antes de $2
    // trocaria os valores e o UPDATE não afetaria nenhuma linha.
    let sql;
    let params;
    if (req.auth.userType === 'student') {
      sql = `UPDATE ${table} SET password_hash = $1, must_change_password = $2 WHERE id = $3`;
      params = [hashPassword(newPassword), false, user.id];
    } else {
      sql = `UPDATE ${table} SET password_hash = $1 WHERE id = $2`;
      params = [hashPassword(newPassword), user.id];
    }
    await run(sql, params);
    return res.json({ ok: true, message: 'Senha alterada com sucesso.' });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- visão geral

// GET /api/trainer/overview
router.get('/trainer/overview', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const trainer = req.auth.user;
    const activeStudents = await countActiveStudents(trainer.id);
    const entitlement = getEntitlement(trainer, activeStudents);

    // Início da semana atual (segunda-feira, 00h) para contar treinos da semana.
    const now = new Date();
    const monday = new Date(now);
    const day = (now.getDay() + 6) % 7; // 0 = segunda
    monday.setDate(now.getDate() - day);
    monday.setHours(0, 0, 0, 0);

    const weekRow = await get(
      `SELECT COUNT(*) AS n FROM sessions s
       JOIN students st ON st.id = s.student_id
       WHERE st.trainer_id = $1 AND s.started_at >= $2`,
      [trainer.id, monday.toISOString()]
    );
    const receivedRow = await get(
      "SELECT COALESCE(SUM(amount_cents),0) AS total FROM charges WHERE trainer_id = $1 AND status = 'paid'",
      [trainer.id]
    );
    const receivableRow = await get(
      "SELECT COALESCE(SUM(amount_cents),0) AS total FROM charges WHERE trainer_id = $1 AND status = 'pending'",
      [trainer.id]
    );
    const overdueRow = await get(
      "SELECT COUNT(*) AS n FROM charges WHERE trainer_id = $1 AND status = 'pending' AND due_date IS NOT NULL AND due_date < $2",
      [trainer.id, todayStr()]
    );

    return res.json({
      activeStudents,
      workoutsThisWeek: Number(weekRow.n),
      receivedCents: Number(receivedRow.total),
      receivableCents: Number(receivableRow.total),
      overdueCharges: Number(overdueRow.n),
      trialDaysLeft: entitlement.trialDaysLeft,
      plan: entitlement.plan,
      planStatus: entitlement.status,
      studentLimit: entitlement.studentLimit,
    });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- alunos

// POST /api/students — cria aluno com senha temporária (respeita o limite).
router.post('/students', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const { name, tempPassword } = req.body || {};
    const email = String((req.body || {}).email || '').trim().toLowerCase();
    const erro = camposObrigatorios(req.body || {}, ['name', 'email', 'tempPassword', 'cpf']);
    if (erro) return bad(res, 400, 'VALIDATION', erro);
    const trainer = req.auth.user;
    if (!(await checkStudentLimit(res, trainer))) return; // 403 já respondido
    const existente = await get('SELECT id FROM students WHERE LOWER(email) = $1', [email]);
    if (existente) {
      return bad(res, 409, 'EMAIL_IN_USE', 'Já existe um aluno com este e-mail.');
    }
    const cpf = await checkCpf(res, req.body.cpf);
    if (!cpf) return; // 400/409 já respondido
    const inserted = await run(
      `INSERT INTO students (trainer_id, name, email, password_hash, cpf, must_change_password, active, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [trainer.id, name, email, hashPassword(tempPassword), cpf, true, true, nowIso()]
    );
    const student = await get('SELECT * FROM students WHERE id = $1', [inserted.lastID]);
    const studentCount = await get('SELECT COUNT(*) AS n FROM students WHERE trainer_id = $1', [trainer.id]);
    if (Number(studentCount.n) === 1) {
      await trackEvent('first_student_created', { trainerId: trainer.id });
    }
    // Sem ficha grátis: para receber a primeira ficha, o aluno assina o
    // pacote mensal ou compra a ficha avulsa.
    return res.status(201).json(studentPublic(student));
  } catch (err) {
    return next(err);
  }
});

// GET /api/students — só os alunos do personal, com plano e ficha de cada um.
router.get('/students', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const rows = await query(
      'SELECT * FROM students WHERE trainer_id = $1 ORDER BY name',
      [req.auth.userId]
    );
    const out = [];
    for (const s of rows) {
      const ficha = await studentFichaStatus(s);
      out.push({ ...studentPublic(s), ficha });
    }
    return res.json(out);
  } catch (err) {
    return next(err);
  }
});

// GET /api/students/:id — personal dono ou o próprio aluno.
router.get('/students/:id', requireAuth, async (req, res, next) => {
  try {
    const student = await get('SELECT * FROM students WHERE id = $1', [req.params.id]);
    if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
    const isOwnerTrainer =
      req.auth.userType === 'trainer' && student.trainer_id === req.auth.userId;
    const isSelf = req.auth.userType === 'student' && student.id === req.auth.userId;
    if (!isOwnerTrainer && !isSelf) {
      return bad(res, 403, 'FORBIDDEN', 'Você não tem acesso a este aluno.');
    }
    const ficha = await studentFichaStatus(student);
    const sub = await latestRenewal(student.id);
    return res.json({
      ...studentPublic(student), ficha,
      renewalMode: renewal.renewalMode(sub),
      renewal: renewalPublic(sub),
    });
  } catch (err) {
    return next(err);
  }
});

// PUT /api/students/:id — personal dono.
router.put('/students/:id', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const student = await studentOfTrainer(req.params.id, req.auth.userId);
    if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
    const { name } = req.body || {};
    const email = String((req.body || {}).email || '').trim().toLowerCase();
    if (email && email !== String(student.email).toLowerCase()) {
      const outro = await get('SELECT id FROM students WHERE LOWER(email) = $1', [email]);
      if (outro) return bad(res, 409, 'EMAIL_IN_USE', 'Já existe um aluno com este e-mail.');
    }
    await run('UPDATE students SET name = $1, email = $2 WHERE id = $3', [
      name || student.name,
      email || student.email,
      student.id,
    ]);
    const updated = await get('SELECT * FROM students WHERE id = $1', [student.id]);
    return res.json(studentPublic(updated));
  } catch (err) {
    return next(err);
  }
});

// POST /api/students/:id/deactivate
router.post('/students/:id/deactivate', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const student = await studentOfTrainer(req.params.id, req.auth.userId);
    if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
    await run('UPDATE students SET active = $1 WHERE id = $2', [false, student.id]);
    const updated = await get('SELECT * FROM students WHERE id = $1', [student.id]);
    return res.json(studentPublic(updated));
  } catch (err) {
    return next(err);
  }
});

// POST /api/students/:id/reactivate — respeita o limite do plano.
router.post('/students/:id/reactivate', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const student = await studentOfTrainer(req.params.id, req.auth.userId);
    if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
    if (toBool(student.active)) return res.json(studentPublic(student));
    if (!(await checkStudentLimit(res, req.auth.user))) return; // 403 já respondido
    await run('UPDATE students SET active = $1 WHERE id = $2', [true, student.id]);
    const updated = await get('SELECT * FROM students WHERE id = $1', [student.id]);
    return res.json(studentPublic(updated));
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- exercícios

// Busca os overrides de vídeo de um personal e devolve um mapa por exercise_id.
async function loadOverrides(trainerId) {
  const rows = await query('SELECT * FROM exercise_overrides WHERE trainer_id = $1', [trainerId]);
  const map = {};
  for (const r of rows) map[r.exercise_id] = r;
  return map;
}

function applyOverride(exercise, override, ownVideo) {
  const out = exercisePublic(exercise);
  if (override) {
    out.youtubeUrl = override.youtube_url || out.youtubeUrl;
    out.videoId = override.video_id || out.videoId;
    out.videoTitle = override.video_title || out.videoTitle;
    out.hasCustomVideo = true;
  }
  // Vídeo próprio do personal (arquivo enviado por ele): substitui o
  // padrão na página dele e dos alunos dele, e pode ser baixado para
  // tocar sem internet. Só metadados aqui — os bytes vão na rota do arquivo.
  out.ownVideo = ownVideo || null;
  return out;
}

// Metadados dos vídeos próprios de um personal, por exercise_id.
async function loadOwnVideos(trainerId) {
  const rows = await query(
    `SELECT exercise_id, mime, size_bytes, duration_seconds, updated_at, created_at
     FROM exercise_videos WHERE trainer_id = $1`,
    [trainerId]
  );
  const map = {};
  for (const r of rows) {
    map[r.exercise_id] = {
      exerciseId: r.exercise_id,
      mime: r.mime,
      sizeBytes: Number(r.size_bytes),
      durationSeconds: r.duration_seconds == null ? null : Number(r.duration_seconds),
      updatedAt: r.updated_at || r.created_at,
    };
  }
  return map;
}

// GET /api/exercises?group=&q= — catálogo + exercícios próprios do personal,
// com o override de vídeo do personal aplicado quando existir.
router.get('/exercises', requireAuth, async (req, res, next) => {
  try {
    const { group, q } = req.query;
    const trainerId =
      req.auth.userType === 'trainer' ? req.auth.userId : req.auth.user.trainer_id;
    // Vídeo não é ficha: catálogo completo (504) liberado para todos,
    // personal em teste/assinando e aluno sem plano inclusive.
    let sql = 'SELECT * FROM exercises WHERE (created_by_trainer_id IS NULL OR created_by_trainer_id = $1)';
    const params = [trainerId];
    let n = 1;
    if (group) {
      n += 1;
      sql += ` AND group_name = $${n}`;
      params.push(group);
    }
    if (q) {
      n += 1;
      sql += ` AND (LOWER(name) LIKE $${n} OR LOWER(group_name) LIKE $${n})`;
      params.push(`%${String(q).toLowerCase()}%`);
    }
    sql += ' ORDER BY group_name, name';
    const rows = await query(sql, params);
    const overrides = await loadOverrides(trainerId);
    const ownVideos = await loadOwnVideos(trainerId);
    return res.json(rows.map((e) => applyOverride(e, overrides[e.id], ownVideos[e.id])));
  } catch (err) {
    return next(err);
  }
});

// GET /api/exercises/:id
router.get('/exercises/:id', requireAuth, async (req, res, next) => {
  try {
    const exercise = await get('SELECT * FROM exercises WHERE id = $1', [req.params.id]);
    if (!exercise) return bad(res, 404, 'NOT_FOUND', 'Exercício não encontrado.');
    const trainerId =
      req.auth.userType === 'trainer' ? req.auth.userId : req.auth.user.trainer_id;
    const overrides = await loadOverrides(trainerId);
    const ownVideos = await loadOwnVideos(trainerId);
    return res.json(applyOverride(exercise, overrides[exercise.id], ownVideos[exercise.id]));
  } catch (err) {
    return next(err);
  }
});

// POST /api/exercises — o personal cria um exercício próprio.
router.post('/exercises', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const { name, group, type, youtubeUrl } = req.body || {};
    const erro = camposObrigatorios(req.body || {}, ['name', 'group']);
    if (erro) return bad(res, 400, 'VALIDATION', erro);
    const videoId = extractVideoId(youtubeUrl);
    const inserted = await run(
      `INSERT INTO exercises (name, group_name, type, video_title, channel, youtube_url, video_id, shorts, note, created_by_trainer_id)
       VALUES ($1,$2,$3,NULL,NULL,$4,$5,$6,NULL,$7) RETURNING id`,
      [name, group, type || null, youtubeUrl || null, videoId, false, req.auth.userId]
    );
    const created = await get('SELECT * FROM exercises WHERE id = $1', [inserted.lastID]);
    return res.status(201).json(exercisePublic(created));
  } catch (err) {
    return next(err);
  }
});

// PUT /api/exercises/:id/video — cria/atualiza o override de vídeo do personal
// para aquele exercício (só vale para ele e para os alunos dele).
router.put('/exercises/:id/video', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const { youtubeUrl, videoTitle } = req.body || {};
    if (!youtubeUrl) return bad(res, 400, 'VALIDATION', 'Informe a URL do vídeo (youtubeUrl).');
    const exercise = await get('SELECT * FROM exercises WHERE id = $1', [req.params.id]);
    if (!exercise) return bad(res, 404, 'NOT_FOUND', 'Exercício não encontrado.');
    const videoId = extractVideoId(youtubeUrl);
    if (process.env.DATABASE_URL) {
      await run(
        `INSERT INTO exercise_overrides (trainer_id, exercise_id, youtube_url, video_id, video_title)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (trainer_id, exercise_id)
         DO UPDATE SET youtube_url = EXCLUDED.youtube_url, video_id = EXCLUDED.video_id, video_title = EXCLUDED.video_title`,
        [req.auth.userId, exercise.id, youtubeUrl, videoId, videoTitle || exercise.video_title]
      );
    } else {
      await run(
        `INSERT OR REPLACE INTO exercise_overrides (trainer_id, exercise_id, youtube_url, video_id, video_title)
         VALUES ($1,$2,$3,$4,$5)`,
        [req.auth.userId, exercise.id, youtubeUrl, videoId, videoTitle || exercise.video_title]
      );
    }
    const overrides = await loadOverrides(req.auth.userId);
    return res.json(applyOverride(exercise, overrides[exercise.id]));
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- vídeo próprio
// O personal envia o próprio vídeo do exercício (MP4/WebM até 20 MB,
// cerca de 60 segundos como referência). Vale só para ele e os alunos
// dele, substituindo o vídeo padrão — igual ao override de YouTube, mas
// o arquivo pode ser baixado pelo aluno e toca sem internet.
// Os bytes ficam no banco (base64): é o armazenamento durável atual sem
// custo novo. Disco do Render gratuito não garante permanência após
// deploy/reinício, então arquivo em disco sumiria sem aviso.
const OWN_VIDEO_MAX_BYTES = 20 * 1024 * 1024;
const OWN_VIDEO_MIMES = { 'video/mp4': 'mp4', 'video/webm': 'webm' };

function sniffVideoKind(buf) {
  if (!buf || buf.length < 12) return null;
  // WebM/Matroska: cabeçalho EBML 1A 45 DF A3.
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'webm';
  // MP4/MOV: caixa "ftyp" nos bytes 4-7.
  if (buf.toString('ascii', 4, 8) === 'ftyp') return 'mp4';
  return null;
}

// De quem é o vídeo que este usuário pode ver: personal vê o dele; aluno
// vê o do personal dele. Nunca o de outro personal.
function ownVideoTrainerId(req) {
  return req.auth.userType === 'trainer' ? req.auth.userId : req.auth.user.trainer_id;
}

// POST /api/exercise-videos {exerciseId, mime, dataBase64, durationSeconds}
router.post('/exercise-videos', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const { exerciseId, mime, dataBase64, durationSeconds } = req.body || {};
    if (!exerciseId || !dataBase64) {
      return bad(res, 400, 'VALIDATION', 'Escolha o arquivo de vídeo para enviar.');
    }
    const kind = OWN_VIDEO_MIMES[String(mime || '').toLowerCase()];
    if (!kind) {
      return bad(res, 400, 'VALIDATION',
        'Formato não aceito. Envie um vídeo MP4 ou WebM (o formato que a câmera do celular grava).');
    }
    const exercise = await get('SELECT * FROM exercises WHERE id = $1', [exerciseId]);
    if (!exercise) return bad(res, 404, 'NOT_FOUND', 'Exercício não encontrado.');
    let buf;
    try {
      buf = Buffer.from(String(dataBase64), 'base64');
    } catch (_) {
      return bad(res, 400, 'VALIDATION', 'Não consegui ler esse arquivo. Tente enviar de novo.');
    }
    if (!buf.length) {
      return bad(res, 400, 'VALIDATION', 'O arquivo veio vazio. Escolha o vídeo de novo.');
    }
    if (buf.length > OWN_VIDEO_MAX_BYTES) {
      return bad(res, 413, 'FILE_TOO_LARGE',
        `Vídeo muito grande (${(buf.length / 1048576).toFixed(1).replace('.', ',')} MB). O limite é 20 MB: grave um vídeo mais curto (cerca de 60 segundos) ou diminua a qualidade da câmera.`);
    }
    if (sniffVideoKind(buf) !== kind) {
      return bad(res, 400, 'VALIDATION',
        'Esse arquivo não parece um vídeo MP4/WebM de verdade. Confira o arquivo e tente de novo.');
    }
    const duration = durationSeconds == null ? null : Number(durationSeconds);
    if (duration != null && (!Number.isFinite(duration) || duration < 0 || duration > 90)) {
      return bad(res, 400, 'VALIDATION',
        'Vídeo longo demais. Grave um vídeo curto, de cerca de 60 segundos (máximo 90), para o aluno baixar sem gastar muita internet.');
    }
    const at = nowIso();
    await run(
      `INSERT INTO exercise_videos
         (trainer_id, exercise_id, mime, size_bytes, duration_seconds, data_base64, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (trainer_id, exercise_id) DO UPDATE SET
         mime = EXCLUDED.mime, size_bytes = EXCLUDED.size_bytes,
         duration_seconds = EXCLUDED.duration_seconds,
         data_base64 = EXCLUDED.data_base64, updated_at = EXCLUDED.updated_at`,
      [req.auth.userId, exercise.id, mime, buf.length, duration, buf.toString('base64'), at, at]
    );
    const ownVideos = await loadOwnVideos(req.auth.userId);
    return res.status(201).json({
      ok: true,
      message: 'Vídeo próprio salvo! Ele já vale para você e seus alunos, e pode ser baixado para tocar sem internet.',
      ownVideo: ownVideos[exercise.id],
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/exercise-videos — metadados dos vídeos próprios visíveis
// (personal: os dele; aluno: os do personal dele).
router.get('/exercise-videos', requireAuth, async (req, res, next) => {
  try {
    const map = await loadOwnVideos(ownVideoTrainerId(req));
    return res.json(Object.values(map));
  } catch (err) {
    return next(err);
  }
});

// GET /api/exercise-videos/:exerciseId/file — o arquivo, com auth e
// suporte a Range (toca bem no celular e permite baixar em partes).
router.get('/exercise-videos/:exerciseId/file', requireAuth, async (req, res, next) => {
  try {
    const row = await get(
      `SELECT mime, size_bytes, data_base64 FROM exercise_videos
       WHERE trainer_id = $1 AND exercise_id = $2`,
      [ownVideoTrainerId(req), req.params.exerciseId]
    );
    if (!row) {
      return bad(res, 404, 'NOT_FOUND', 'Este exercício não tem vídeo próprio do seu personal.');
    }
    const buf = Buffer.from(row.data_base64, 'base64');
    const total = buf.length;
    res.setHeader('Content-Type', row.mime);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    const range = req.headers.range;
    const m = range ? /^bytes=(\d*)-(\d*)$/.exec(String(range).trim()) : null;
    if (m && (m[1] !== '' || m[2] !== '')) {
      let start = m[1] === '' ? total - Number(m[2]) : Number(m[1]);
      let end = m[1] === '' || m[2] === '' ? total - 1 : Number(m[2]);
      start = Math.max(0, start);
      end = Math.min(total - 1, end);
      if (start > end || start >= total) {
        res.setHeader('Content-Range', `bytes */${total}`);
        return res.status(416).end();
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', end - start + 1);
      return res.end(buf.subarray(start, end + 1));
    }
    res.setHeader('Content-Length', total);
    return res.end(buf);
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/exercise-videos/:exerciseId — personal remove o vídeo
// próprio e o exercício volta ao vídeo padrão.
router.delete('/exercise-videos/:exerciseId', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const r = await run(
      'DELETE FROM exercise_videos WHERE trainer_id = $1 AND exercise_id = $2',
      [req.auth.userId, req.params.exerciseId]
    );
    if (!r.changes) return bad(res, 404, 'NOT_FOUND', 'Este exercício não tem vídeo próprio seu.');
    return res.json({ ok: true, message: 'Vídeo próprio removido. O exercício voltou ao vídeo padrão.' });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- modelos

// GET /api/templates — lista os 5 modelos prontos.
router.get('/templates', requireAuth, async (req, res, next) => {
  try {
    const rows = await query('SELECT * FROM templates ORDER BY name');
    return res.json(rows.map((t) => JSON.parse(t.data)));
  } catch (err) {
    return next(err);
  }
});

// POST /api/templates/:id/apply {studentId} — cria os treinos do modelo.
router.post('/templates/:id/apply', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const { studentId } = req.body || {};
    if (!studentId) return bad(res, 400, 'VALIDATION', 'Informe o aluno (studentId).');
    const student = await studentOfTrainer(studentId, req.auth.userId);
    if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
    const tplRow = await get('SELECT * FROM templates WHERE id = $1', [req.params.id]);
    if (!tplRow) return bad(res, 404, 'NOT_FOUND', 'Modelo não encontrado.');
    const tpl = JSON.parse(tplRow.data);
    // Aplicar modelo = entregar ficha nova: consome o crédito do aluno.
    const ficha = await consumeFichaCredit(student);
    if (!ficha) return bad(res, 403, 'FICHA_REQUIRED', FICHA_REQUIRED_MSG);

    const workoutIds = await withTransaction(async (tx) => {
      const ids = [];
      for (const w of tpl.workouts || []) {
        const inserted = await tx.run(
          `INSERT INTO workouts (trainer_id, student_id, name, template_id, created_at)
           VALUES ($1,$2,$3,$4,$5) RETURNING id`,
          [req.auth.userId, student.id, w.name, tpl.id, nowIso()]
        );
        const workoutId = inserted.lastID;
        let pos = 0;
        for (const item of w.items || []) {
          await tx.run(
            `INSERT INTO workout_items (workout_id, exercise_id, position, sets, reps, rest_seconds)
             VALUES ($1,$2,$3,$4,$5,$6)`,
            [workoutId, item.exerciseId, pos, item.sets || null, item.reps || null, item.restSeconds || null]
          );
          pos += 1;
        }
        ids.push(workoutId);
      }
      return ids;
    });
    const workoutCountTpl = await get('SELECT COUNT(*) AS n FROM workouts WHERE trainer_id = $1', [req.auth.userId]);
    if (Number(workoutCountTpl.n) === workoutIds.length && workoutIds.length > 0) {
      await trackEvent('first_workout_created', { trainerId: req.auth.userId });
    }
    return res.status(201).json({
      created: workoutIds.length,
      templateId: tpl.id,
      templateName: tpl.name,
      workoutIds,
      message: `${workoutIds.length} treino(s) do modelo "${tpl.name}" criado(s) para ${student.name}.`,
    });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- treinos

function workoutPublic(w, items) {
  return {
    id: w.id,
    trainerId: w.trainer_id,
    studentId: w.student_id,
    name: w.name,
    templateId: w.template_id || null,
    createdAt: w.created_at,
    items: (items || []).map((it) => ({
      id: it.id,
      exerciseId: it.exercise_id,
      exerciseName: it.exercise_name || null,
      position: it.position,
      sets: it.sets || null,
      reps: it.reps || null,
      restSeconds: it.rest_seconds,
    })),
  };
}

async function loadWorkoutWithItems(workoutId) {
  const w = await get('SELECT * FROM workouts WHERE id = $1', [workoutId]);
  if (!w) return null;
  const items = await query(
    `SELECT wi.*, e.name AS exercise_name FROM workout_items wi
     JOIN exercises e ON e.id = wi.exercise_id
     WHERE wi.workout_id = $1 ORDER BY wi.position`,
    [workoutId]
  );
  return workoutPublic(w, items);
}

// Verifica acesso ao treino: personal dono ou aluno dono. Retorna o treino ou null.
async function workoutAccessible(workoutId, auth) {
  const w = await get('SELECT * FROM workouts WHERE id = $1', [workoutId]);
  if (!w) return { error: 'NOT_FOUND' };
  if (auth.userType === 'trainer' && w.trainer_id === auth.userId) return { workout: w };
  if (auth.userType === 'student' && w.student_id === auth.userId) return { workout: w };
  return { error: 'FORBIDDEN' };
}

// POST /api/workouts
router.post('/workouts', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const { studentId, name, items } = req.body || {};
    const erro = camposObrigatorios(req.body || {}, ['studentId', 'name']);
    if (erro) return bad(res, 400, 'VALIDATION', erro);
    const student = await studentOfTrainer(studentId, req.auth.userId);
    if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
    if (!Array.isArray(items) || items.length === 0) {
      return bad(res, 400, 'VALIDATION', 'Informe ao menos um exercício (items).');
    }
    // Treino novo = ficha nova (a janela de 7 dias cobre montar A/B/C da
    // mesma ficha). Editar treino existente (PUT) não consome crédito.
    const ficha = await consumeFichaCredit(student);
    if (!ficha) return bad(res, 403, 'FICHA_REQUIRED', FICHA_REQUIRED_MSG);
    const workoutId = await withTransaction(async (tx) => {
      const inserted = await tx.run(
        `INSERT INTO workouts (trainer_id, student_id, name, template_id, created_at)
         VALUES ($1,$2,$3,NULL,$4) RETURNING id`,
        [req.auth.userId, student.id, name, nowIso()]
      );
      const id = inserted.lastID;
      let pos = 0;
      for (const item of items) {
        await tx.run(
          `INSERT INTO workout_items (workout_id, exercise_id, position, sets, reps, rest_seconds)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [id, item.exerciseId, pos, item.sets || null, item.reps || null, item.restSeconds || null]
        );
        pos += 1;
      }
      return id;
    });
    const workoutCount = await get('SELECT COUNT(*) AS n FROM workouts WHERE trainer_id = $1', [req.auth.userId]);
    if (Number(workoutCount.n) === 1) {
      await trackEvent('first_workout_created', { trainerId: req.auth.userId });
    }
    const created = await loadWorkoutWithItems(workoutId);
    return res.status(201).json(created);
  } catch (err) {
    return next(err);
  }
});

// GET /api/workouts?studentId=
router.get('/workouts', requireAuth, async (req, res, next) => {
  try {
    const { studentId } = req.query;
    let targetStudentId;
    if (req.auth.userType === 'trainer') {
      if (!studentId) return bad(res, 400, 'VALIDATION', 'Informe o aluno (studentId).');
      const student = await studentOfTrainer(studentId, req.auth.userId);
      if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
      targetStudentId = student.id;
    } else {
      targetStudentId = req.auth.userId;
      if (studentId && Number(studentId) !== req.auth.userId) {
        return bad(res, 403, 'FORBIDDEN', 'Você só pode ver os seus próprios treinos.');
      }
    }
    const rows = await query(
      'SELECT * FROM workouts WHERE student_id = $1 ORDER BY created_at DESC',
      [targetStudentId]
    );
    const out = [];
    for (const w of rows) out.push(await loadWorkoutWithItems(w.id));
    return res.json(out);
  } catch (err) {
    return next(err);
  }
});

// GET /api/workouts/:id
router.get('/workouts/:id', requireAuth, async (req, res, next) => {
  try {
    const { workout, error } = await workoutAccessible(req.params.id, req.auth);
    if (error === 'NOT_FOUND') return bad(res, 404, 'NOT_FOUND', 'Treino não encontrado.');
    if (error === 'FORBIDDEN') return bad(res, 403, 'FORBIDDEN', 'Você não tem acesso a este treino.');
    return res.json(await loadWorkoutWithItems(workout.id));
  } catch (err) {
    return next(err);
  }
});

// PUT /api/workouts/:id
router.put('/workouts/:id', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const workout = await get(
      'SELECT * FROM workouts WHERE id = $1 AND trainer_id = $2',
      [req.params.id, req.auth.userId]
    );
    if (!workout) return bad(res, 404, 'NOT_FOUND', 'Treino não encontrado.');
    const { name, items } = req.body || {};
    await withTransaction(async (tx) => {
      if (name) await tx.run('UPDATE workouts SET name = $1 WHERE id = $2', [name, workout.id]);
      if (Array.isArray(items)) {
        await tx.run('DELETE FROM workout_items WHERE workout_id = $1', [workout.id]);
        let pos = 0;
        for (const item of items) {
          await tx.run(
            `INSERT INTO workout_items (workout_id, exercise_id, position, sets, reps, rest_seconds)
             VALUES ($1,$2,$3,$4,$5,$6)`,
            [workout.id, item.exerciseId, pos, item.sets || null, item.reps || null, item.restSeconds || null]
          );
          pos += 1;
        }
      }
    });
    return res.json(await loadWorkoutWithItems(workout.id));
  } catch (err) {
    return next(err);
  }
});

// POST /api/workouts/:id/duplicate
router.post('/workouts/:id/duplicate', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const workout = await get(
      'SELECT * FROM workouts WHERE id = $1 AND trainer_id = $2',
      [req.params.id, req.auth.userId]
    );
    if (!workout) return bad(res, 404, 'NOT_FOUND', 'Treino não encontrado.');
    // Duplicar também entrega treino novo: consome crédito de ficha do aluno.
    const student = await studentOfTrainer(workout.student_id, req.auth.userId);
    const ficha = student ? await consumeFichaCredit(student) : null;
    if (!ficha) return bad(res, 403, 'FICHA_REQUIRED', FICHA_REQUIRED_MSG);
    const items = await query(
      'SELECT * FROM workout_items WHERE workout_id = $1 ORDER BY position',
      [workout.id]
    );
    const newId = await withTransaction(async (tx) => {
      const inserted = await tx.run(
        `INSERT INTO workouts (trainer_id, student_id, name, template_id, created_at)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [workout.trainer_id, workout.student_id, `${workout.name} (cópia)`, workout.template_id, nowIso()]
      );
      const id = inserted.lastID;
      for (const item of items) {
        await tx.run(
          `INSERT INTO workout_items (workout_id, exercise_id, position, sets, reps, rest_seconds)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [id, item.exercise_id, item.position, item.sets, item.reps, item.rest_seconds]
        );
      }
      return id;
    });
    return res.status(201).json(await loadWorkoutWithItems(newId));
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/workouts/:id
router.delete('/workouts/:id', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const workout = await get(
      'SELECT * FROM workouts WHERE id = $1 AND trainer_id = $2',
      [req.params.id, req.auth.userId]
    );
    if (!workout) return bad(res, 404, 'NOT_FOUND', 'Treino não encontrado.');
    await run('DELETE FROM workouts WHERE id = $1', [workout.id]);
    return res.json({ ok: true, message: 'Treino excluído.' });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- sessões de treino

// Feedback pós-treino estruturado: nota 1-5, esforço 1-10, comentário.
// Retorna {rating, effort, comment} normalizado, null se não veio nada,
// ou 'INVALID' se veio fora da faixa.
function normalizeFeedback(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rating = raw.rating == null || raw.rating === '' ? null : Number(raw.rating);
  const effort = raw.effort == null || raw.effort === '' ? null : Number(raw.effort);
  const comment = raw.comment ? String(raw.comment).trim().slice(0, 1000) : null;
  if (rating != null && (!Number.isInteger(rating) || rating < 1 || rating > 5)) return 'INVALID';
  if (effort != null && (!Number.isInteger(effort) || effort < 1 || effort > 10)) return 'INVALID';
  if (rating == null && effort == null && !comment) return null;
  return { rating, effort, comment };
}

function feedbackPublic(f) {
  return {
    id: f.id,
    sessionId: f.session_id,
    studentId: f.student_id,
    workoutId: f.workout_id || null,
    workoutName: f.workout_name || null,
    rating: f.rating == null ? null : Number(f.rating),
    effort: f.effort == null ? null : Number(f.effort),
    comment: f.comment || null,
    createdAt: f.created_at,
  };
}

// POST /api/sessions — aluno registra um treino concluído, com os logs.
// Offline (2026-12-27): o aparelho manda clientActionId (id único da ação
// na fila local). Reenvio com o mesmo id devolve a sessão já gravada, sem
// duplicar treino nem logs — é o que permite sincronizar sem medo.
router.post('/sessions', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType !== 'student') {
      return bad(res, 403, 'FORBIDDEN', 'Apenas o aluno registra a sessão de treino.');
    }
    const { workoutId, logs, feedback, clientActionId, finishedAt } = req.body || {};
    if (!workoutId) return bad(res, 400, 'VALIDATION', 'Informe o treino (workoutId).');
    const actionId = clientActionId ? String(clientActionId).slice(0, 80) : null;
    if (actionId) {
      const existing = await get(
        'SELECT * FROM sessions WHERE client_action_id = $1',
        [actionId]
      );
      if (existing) {
        if (Number(existing.student_id) !== Number(req.auth.userId)) {
          return bad(res, 409, 'CONFLICT', 'Este registro já foi enviado por outra conta.');
        }
        const existingLogs = await query(
          'SELECT * FROM session_logs WHERE session_id = $1 ORDER BY id',
          [existing.id]
        );
        return res.json({
          id: existing.id,
          studentId: existing.student_id,
          workoutId: existing.workout_id,
          startedAt: existing.started_at,
          finishedAt: existing.finished_at,
          duplicated: true,
          logs: existingLogs.map((l) => ({
            id: l.id, exerciseId: l.exercise_id, setNumber: l.set_number,
            reps: l.reps, loadKg: l.load_kg,
          })),
          feedback: null,
        });
      }
    }
    const fb = normalizeFeedback(feedback);
    if (fb === 'INVALID') {
      return bad(res, 400, 'VALIDATION', 'Feedback inválido: nota de 1 a 5 e esforço de 1 a 10.');
    }
    const workout = await get(
      'SELECT * FROM workouts WHERE id = $1 AND student_id = $2',
      [workoutId, req.auth.userId]
    );
    if (!workout) return bad(res, 404, 'NOT_FOUND', 'Treino não encontrado.');
    // Treino concluído sem internet guarda a hora real em que terminou.
    const finished = finishedAt && !Number.isNaN(Date.parse(finishedAt))
      && Date.parse(finishedAt) <= Date.now() + 5 * 60000
      ? new Date(finishedAt).toISOString()
      : nowIso();
    const startedAt = finished;
    const sessionId = await withTransaction(async (tx) => {
      const inserted = await tx.run(
        `INSERT INTO sessions (student_id, workout_id, started_at, finished_at, client_action_id)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [req.auth.userId, workout.id, startedAt, startedAt, actionId]
      );
      const id = inserted.lastID;
      for (const log of Array.isArray(logs) ? logs : []) {
        await tx.run(
          `INSERT INTO session_logs (session_id, exercise_id, set_number, reps, load_kg)
           VALUES ($1,$2,$3,$4,$5)`,
          [id, log.exerciseId, log.setNumber, log.reps ?? null, log.loadKg ?? null]
        );
      }
      if (fb) {
        await tx.run(
          `INSERT INTO workout_feedbacks
             (session_id, student_id, trainer_id, workout_id, rating, effort, comment, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [id, req.auth.userId, workout.trainer_id, workout.id, fb.rating, fb.effort, fb.comment, startedAt]
        );
      }
      return id;
    });
    const session = await get('SELECT * FROM sessions WHERE id = $1', [sessionId]);
    const sessionLogs = await query('SELECT * FROM session_logs WHERE session_id = $1 ORDER BY id', [sessionId]);
    return res.status(201).json({
      id: session.id,
      studentId: session.student_id,
      workoutId: session.workout_id,
      startedAt: session.started_at,
      finishedAt: session.finished_at,
      logs: sessionLogs.map((l) => ({
        id: l.id,
        exerciseId: l.exercise_id,
        setNumber: l.set_number,
        reps: l.reps,
        loadKg: l.load_kg,
      })),
      feedback: fb,
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/sessions?studentId=
router.get('/sessions', requireAuth, async (req, res, next) => {
  try {
    const { studentId } = req.query;
    let targetStudentId;
    if (req.auth.userType === 'trainer') {
      if (!studentId) return bad(res, 400, 'VALIDATION', 'Informe o aluno (studentId).');
      const student = await studentOfTrainer(studentId, req.auth.userId);
      if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
      targetStudentId = student.id;
    } else {
      targetStudentId = req.auth.userId;
      if (studentId && Number(studentId) !== req.auth.userId) {
        return bad(res, 403, 'FORBIDDEN', 'Você só pode ver as suas próprias sessões.');
      }
    }
    const rows = await query(
      'SELECT * FROM sessions WHERE student_id = $1 ORDER BY started_at DESC',
      [targetStudentId]
    );
    return res.json(
      rows.map((s) => ({
        id: s.id,
        studentId: s.student_id,
        workoutId: s.workout_id,
        startedAt: s.started_at,
        finishedAt: s.finished_at,
      }))
    );
  } catch (err) {
    return next(err);
  }
});

// POST /api/sessions/:id/feedback — aluno registra/edita o feedback de uma
// sessão já concluída (upsert por sessão).
router.post('/sessions/:id/feedback', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType !== 'student') {
      return bad(res, 403, 'FORBIDDEN', 'Apenas o aluno registra o feedback do treino.');
    }
    const fb = normalizeFeedback(req.body || {});
    if (!fb || fb === 'INVALID') {
      return bad(res, 400, 'VALIDATION', 'Informe nota (1 a 5), esforço (1 a 10) ou um comentário.');
    }
    const session = await get(
      `SELECT s.*, w.trainer_id FROM sessions s JOIN workouts w ON w.id = s.workout_id
       WHERE s.id = $1 AND s.student_id = $2`,
      [req.params.id, req.auth.userId]
    );
    if (!session) return bad(res, 404, 'NOT_FOUND', 'Sessão não encontrada.');
    await run(
      `INSERT INTO workout_feedbacks
         (session_id, student_id, trainer_id, workout_id, rating, effort, comment, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (session_id) DO UPDATE SET
         rating = EXCLUDED.rating, effort = EXCLUDED.effort, comment = EXCLUDED.comment`,
      [session.id, req.auth.userId, session.trainer_id, session.workout_id, fb.rating, fb.effort, fb.comment, nowIso()]
    );
    const row = await get('SELECT * FROM workout_feedbacks WHERE session_id = $1', [session.id]);
    return res.json(feedbackPublic(row));
  } catch (err) {
    return next(err);
  }
});

// GET /api/feedback?studentId=&limit=30 — personal dono ou o próprio aluno.
router.get('/feedback', requireAuth, async (req, res, next) => {
  try {
    const { studentId } = req.query;
    let targetStudentId;
    if (req.auth.userType === 'trainer') {
      if (!studentId) return bad(res, 400, 'VALIDATION', 'Informe o aluno (studentId).');
      const student = await studentOfTrainer(studentId, req.auth.userId);
      if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
      targetStudentId = student.id;
    } else {
      targetStudentId = req.auth.userId;
      if (studentId && Number(studentId) !== req.auth.userId) {
        return bad(res, 403, 'FORBIDDEN', 'Você só pode ver os seus próprios feedbacks.');
      }
    }
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const rows = await query(
      `SELECT f.*, w.name AS workout_name FROM workout_feedbacks f
       LEFT JOIN workouts w ON w.id = f.workout_id
       WHERE f.student_id = $1 ORDER BY f.created_at DESC, f.id DESC LIMIT $2`,
      [targetStudentId, limit]
    );
    return res.json(rows.map(feedbackPublic));
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- anamnese
// Questionário customizável do personal, com modelos salvos e reutilizáveis.
// Perguntas: [{label, type: 'texto'|'sim_nao'|'escolha'|'numero', options?}]

const ANAMNESIS_TYPES = ['texto', 'sim_nao', 'escolha', 'numero'];

function normalizeQuestions(raw) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50) return null;
  const out = [];
  for (const q of raw) {
    const label = q && q.label ? String(q.label).trim().slice(0, 300) : '';
    const type = q && ANAMNESIS_TYPES.includes(q.type) ? q.type : 'texto';
    if (!label) return null;
    const item = { label, type };
    if (type === 'escolha') {
      const options = (Array.isArray(q.options) ? q.options : [])
        .map((o) => String(o).trim().slice(0, 120))
        .filter(Boolean)
        .slice(0, 12);
      if (options.length < 2) return null;
      item.options = options;
    }
    out.push(item);
  }
  return out;
}

function parseJsonSafe(text, fallback) {
  try { return JSON.parse(text); } catch (_) { return fallback; }
}

function anamnesisTemplatePublic(t) {
  return {
    id: t.id,
    name: t.name,
    questions: parseJsonSafe(t.questions, []),
    createdAt: t.created_at,
    updatedAt: t.updated_at || null,
  };
}

function anamnesisResponsePublic(r) {
  return {
    id: r.id,
    templateId: r.template_id || null,
    studentId: r.student_id,
    studentName: r.student_name || null,
    templateName: r.template_name,
    questions: parseJsonSafe(r.questions, []),
    answers: r.answers ? parseJsonSafe(r.answers, []) : null,
    status: r.status,
    createdAt: r.created_at,
    answeredAt: r.answered_at || null,
  };
}

// GET /api/anamnesis/templates — modelos do personal.
router.get('/anamnesis/templates', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const rows = await query(
      'SELECT * FROM anamnesis_templates WHERE trainer_id = $1 ORDER BY created_at DESC, id DESC',
      [req.auth.userId]
    );
    return res.json(rows.map(anamnesisTemplatePublic));
  } catch (err) {
    return next(err);
  }
});

// POST /api/anamnesis/templates {name, questions}
router.post('/anamnesis/templates', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const name = req.body && req.body.name ? String(req.body.name).trim().slice(0, 120) : '';
    const questions = normalizeQuestions(req.body && req.body.questions);
    if (!name) return bad(res, 400, 'VALIDATION', 'Dê um nome ao modelo de anamnese.');
    if (!questions) {
      return bad(res, 400, 'VALIDATION', 'Monte ao menos uma pergunta (perguntas de escolha precisam de 2+ opções).');
    }
    const inserted = await run(
      `INSERT INTO anamnesis_templates (trainer_id, name, questions, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [req.auth.userId, name, JSON.stringify(questions), nowIso(), nowIso()]
    );
    const row = await get('SELECT * FROM anamnesis_templates WHERE id = $1', [inserted.lastID]);
    return res.status(201).json(anamnesisTemplatePublic(row));
  } catch (err) {
    return next(err);
  }
});

// PUT /api/anamnesis/templates/:id {name, questions}
router.put('/anamnesis/templates/:id', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const tpl = await get(
      'SELECT * FROM anamnesis_templates WHERE id = $1 AND trainer_id = $2',
      [req.params.id, req.auth.userId]
    );
    if (!tpl) return bad(res, 404, 'NOT_FOUND', 'Modelo de anamnese não encontrado.');
    const name = req.body && req.body.name ? String(req.body.name).trim().slice(0, 120) : tpl.name;
    const questions = req.body && req.body.questions !== undefined
      ? normalizeQuestions(req.body.questions)
      : parseJsonSafe(tpl.questions, []);
    if (!questions || !questions.length) {
      return bad(res, 400, 'VALIDATION', 'Monte ao menos uma pergunta (perguntas de escolha precisam de 2+ opções).');
    }
    await run(
      'UPDATE anamnesis_templates SET name = $1, questions = $2, updated_at = $3 WHERE id = $4',
      [name, JSON.stringify(questions), nowIso(), tpl.id]
    );
    const row = await get('SELECT * FROM anamnesis_templates WHERE id = $1', [tpl.id]);
    return res.json(anamnesisTemplatePublic(row));
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/anamnesis/templates/:id — respostas já enviadas ficam (snapshot).
router.delete('/anamnesis/templates/:id', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const tpl = await get(
      'SELECT * FROM anamnesis_templates WHERE id = $1 AND trainer_id = $2',
      [req.params.id, req.auth.userId]
    );
    if (!tpl) return bad(res, 404, 'NOT_FOUND', 'Modelo de anamnese não encontrado.');
    await run('DELETE FROM anamnesis_templates WHERE id = $1', [tpl.id]);
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

// POST /api/anamnesis/assign {templateId, studentId} — envia pro aluno responder.
router.post('/anamnesis/assign', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const { templateId, studentId } = req.body || {};
    if (!templateId || !studentId) {
      return bad(res, 400, 'VALIDATION', 'Informe o modelo e o aluno.');
    }
    const tpl = await get(
      'SELECT * FROM anamnesis_templates WHERE id = $1 AND trainer_id = $2',
      [templateId, req.auth.userId]
    );
    if (!tpl) return bad(res, 404, 'NOT_FOUND', 'Modelo de anamnese não encontrado.');
    const student = await studentOfTrainer(studentId, req.auth.userId);
    if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
    const inserted = await run(
      `INSERT INTO anamnesis_responses
         (template_id, trainer_id, student_id, template_name, questions, status, created_at)
       VALUES ($1,$2,$3,$4,$5,'pending',$6) RETURNING id`,
      [tpl.id, req.auth.userId, student.id, tpl.name, tpl.questions, nowIso()]
    );
    const row = await get('SELECT * FROM anamnesis_responses WHERE id = $1', [inserted.lastID]);
    return res.status(201).json(anamnesisResponsePublic(row));
  } catch (err) {
    return next(err);
  }
});

// GET /api/anamnesis/responses?studentId= — personal: dos seus alunos (ou de
// um aluno); aluno: as próprias (pendentes e respondidas).
router.get('/anamnesis/responses', requireAuth, async (req, res, next) => {
  try {
    let rows;
    if (req.auth.userType === 'trainer') {
      if (req.query.studentId) {
        const student = await studentOfTrainer(req.query.studentId, req.auth.userId);
        if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
        rows = await query(
          `SELECT r.*, s.name AS student_name FROM anamnesis_responses r
           JOIN students s ON s.id = r.student_id
           WHERE r.trainer_id = $1 AND r.student_id = $2
           ORDER BY r.created_at DESC, r.id DESC`,
          [req.auth.userId, student.id]
        );
      } else {
        rows = await query(
          `SELECT r.*, s.name AS student_name FROM anamnesis_responses r
           JOIN students s ON s.id = r.student_id
           WHERE r.trainer_id = $1 ORDER BY r.created_at DESC, r.id DESC LIMIT 100`,
          [req.auth.userId]
        );
      }
    } else {
      rows = await query(
        `SELECT * FROM anamnesis_responses WHERE student_id = $1
         ORDER BY created_at DESC, id DESC`,
        [req.auth.userId]
      );
    }
    return res.json(rows.map(anamnesisResponsePublic));
  } catch (err) {
    return next(err);
  }
});

// POST /api/anamnesis/responses/:id/answer {answers: [...]} — aluno responde.
router.post('/anamnesis/responses/:id/answer', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType !== 'student') {
      return bad(res, 403, 'FORBIDDEN', 'Apenas o aluno responde a anamnese.');
    }
    const row = await get(
      'SELECT * FROM anamnesis_responses WHERE id = $1 AND student_id = $2',
      [req.params.id, req.auth.userId]
    );
    if (!row) return bad(res, 404, 'NOT_FOUND', 'Anamnese não encontrada.');
    const questions = parseJsonSafe(row.questions, []);
    const raw = Array.isArray(req.body && req.body.answers) ? req.body.answers : null;
    if (!raw || raw.length !== questions.length) {
      return bad(res, 400, 'VALIDATION', 'Responda todas as perguntas da anamnese.');
    }
    const answers = raw.map((a) => (a == null ? '' : String(a).trim().slice(0, 2000)));
    if (answers.some((a) => a === '')) {
      return bad(res, 400, 'VALIDATION', 'Responda todas as perguntas da anamnese.');
    }
    await run(
      `UPDATE anamnesis_responses SET answers = $1, status = 'answered', answered_at = $2
       WHERE id = $3`,
      [JSON.stringify(answers), nowIso(), row.id]
    );
    const updated = await get('SELECT * FROM anamnesis_responses WHERE id = $1', [row.id]);
    return res.json(anamnesisResponsePublic(updated));
  } catch (err) {
    return next(err);
  }
});

// GET /api/evolution/:studentId — personal dono ou o próprio aluno.
router.get('/evolution/:studentId', requireAuth, async (req, res, next) => {
  try {
    const student = await get('SELECT * FROM students WHERE id = $1', [req.params.studentId]);
    if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
    const isOwnerTrainer =
      req.auth.userType === 'trainer' && student.trainer_id === req.auth.userId;
    const isSelf = req.auth.userType === 'student' && student.id === req.auth.userId;
    if (!isOwnerTrainer && !isSelf) {
      return bad(res, 403, 'FORBIDDEN', 'Você não tem acesso à evolução deste aluno.');
    }
    const countRow = await get('SELECT COUNT(*) AS n FROM sessions WHERE student_id = $1', [student.id]);
    const logs = await query(
      `SELECT sl.exercise_id, sl.load_kg, s.started_at, e.name AS exercise_name
       FROM session_logs sl
       JOIN sessions s ON s.id = sl.session_id
       JOIN exercises e ON e.id = sl.exercise_id
       WHERE s.student_id = $1 AND sl.load_kg IS NOT NULL
       ORDER BY sl.load_kg DESC`,
      [student.id]
    );
    const maxByExercise = {};
    for (const log of logs) {
      const current = maxByExercise[log.exercise_id];
      if (!current || Number(log.load_kg) > Number(current.maxLoadKg)) {
        maxByExercise[log.exercise_id] = {
          exerciseId: log.exercise_id,
          name: log.exercise_name,
          maxLoadKg: Number(log.load_kg),
          date: log.started_at,
        };
      }
    }
    const assessments = await query(
      'SELECT * FROM assessments WHERE student_id = $1 ORDER BY created_at ASC, id ASC',
      [student.id]
    );
    const numOrNull = (v) => (v == null ? null : Number(v));
    // Série de carga por exercício (maior carga de cada sessão), para o
    // gráfico de progresso — só exercícios com 2+ sessões registradas.
    const loadLogs = await query(
      `SELECT sl.exercise_id, sl.load_kg, s.id AS session_id, s.started_at, e.name AS exercise_name
       FROM session_logs sl
       JOIN sessions s ON s.id = sl.session_id
       JOIN exercises e ON e.id = sl.exercise_id
       WHERE s.student_id = $1 AND sl.load_kg IS NOT NULL AND sl.load_kg > 0
       ORDER BY s.started_at ASC, s.id ASC`,
      [student.id]
    );
    const seriesByExercise = {};
    for (const log of loadLogs) {
      const key = log.exercise_id;
      if (!seriesByExercise[key]) {
        seriesByExercise[key] = { exerciseId: log.exercise_id, name: log.exercise_name, bySession: {} };
      }
      const cur = seriesByExercise[key].bySession[log.session_id];
      if (!cur || Number(log.load_kg) > cur.loadKg) {
        seriesByExercise[key].bySession[log.session_id] = { date: log.started_at, loadKg: Number(log.load_kg) };
      }
    }
    const loadHistory = Object.values(seriesByExercise)
      .map((s) => ({ exerciseId: s.exerciseId, name: s.name, points: Object.values(s.bySession) }))
      .filter((s) => s.points.length >= 2)
      .sort((a, b) => b.points.length - a.points.length)
      .slice(0, 6);
    const feedbacks = await query(
      `SELECT f.*, w.name AS workout_name FROM workout_feedbacks f
       LEFT JOIN workouts w ON w.id = f.workout_id
       WHERE f.student_id = $1 ORDER BY f.created_at DESC, f.id DESC LIMIT 10`,
      [student.id]
    );
    const ratings = feedbacks.filter((f) => f.rating != null).map((f) => Number(f.rating));
    const efforts = feedbacks.filter((f) => f.effort != null).map((f) => Number(f.effort));
    const avg = (arr) => (arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null);
    return res.json({
      sessions: Number(countRow.n),
      maxLoadByExercise: Object.values(maxByExercise)
        .sort((a, b) => b.maxLoadKg - a.maxLoadKg),
      loadHistory,
      weightHistory: assessments
        .filter((a) => a.weight_kg != null)
        .map((a) => ({ date: a.created_at, weightKg: Number(a.weight_kg) })),
      measuresHistory: assessments.map((a) => ({
        date: a.created_at,
        weightKg: numOrNull(a.weight_kg),
        bodyFat: numOrNull(a.body_fat),
        waistCm: numOrNull(a.waist_cm),
        chestCm: numOrNull(a.chest_cm),
        armCm: numOrNull(a.arm_cm),
        thighCm: numOrNull(a.thigh_cm),
        hipCm: numOrNull(a.hip_cm),
      })),
      feedback: {
        recent: feedbacks.map(feedbackPublic),
        avgRating: avg(ratings),
        avgEffort: avg(efforts),
        count: feedbacks.length,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- chat
// Chat entre personal e aluno: uma conversa por aluno. O personal só vê os
// próprios alunos; o aluno só conversa com o próprio personal.

// Resolve o aluno da conversa: personal dono ou o próprio aluno.
async function chatStudent(studentId, auth) {
  const student = await get('SELECT * FROM students WHERE id = $1', [studentId]);
  if (!student) return { error: 'NOT_FOUND' };
  if (auth.userType === 'trainer' && student.trainer_id === auth.userId) return { student };
  if (auth.userType === 'student' && student.id === auth.userId) return { student };
  return { error: 'FORBIDDEN' };
}

function messagePublic(m) {
  return {
    id: m.id,
    trainerId: m.trainer_id,
    studentId: m.student_id,
    senderType: m.sender_type,
    body: m.body,
    read: m.read_at != null,
    readAt: m.read_at || null,
    createdAt: m.created_at,
  };
}

// GET /api/chat/unread — não lidas (personal: por aluno; aluno: do personal).
// Deve vir antes de /chat/:studentId, senão 'unread' vira :studentId.
router.get('/chat/unread', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType === 'trainer') {
      const rows = await query(
        `SELECT student_id AS student_id, COUNT(*) AS n FROM messages
         WHERE trainer_id = $1 AND sender_type = 'student' AND read_at IS NULL GROUP BY student_id`,
        [req.auth.userId]
      );
      const byStudent = {};
      let total = 0;
      for (const r of rows) {
        byStudent[r.student_id] = Number(r.n);
        total += Number(r.n);
      }
      return res.json({ total, byStudent });
    }
    const row = await get(
      `SELECT COUNT(*) AS n FROM messages WHERE student_id = $1 AND sender_type = 'trainer' AND read_at IS NULL`,
      [req.auth.userId]
    );
    return res.json({ total: Number(row.n), byStudent: {} });
  } catch (err) {
    return next(err);
  }
});

// GET /api/chat — conversas do personal: última mensagem + não lidas por aluno.
router.get('/chat', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const students = await query(
      'SELECT * FROM students WHERE trainer_id = $1 ORDER BY name',
      [req.auth.userId]
    );
    const out = [];
    for (const s of students) {
      const last = await get(
        `SELECT * FROM messages WHERE trainer_id = $1 AND student_id = $2
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [req.auth.userId, s.id]
      );
      const unreadRow = await get(
        `SELECT COUNT(*) AS n FROM messages
         WHERE trainer_id = $1 AND student_id = $2 AND sender_type = 'student' AND read_at IS NULL`,
        [req.auth.userId, s.id]
      );
      out.push({
        student: studentPublic(s),
        lastMessage: last ? messagePublic(last) : null,
        unread: Number(unreadRow.n),
      });
    }
    return res.json(out);
  } catch (err) {
    return next(err);
  }
});

// GET /api/chat/:studentId — últimas 200 mensagens da conversa.
router.get('/chat/:studentId', requireAuth, async (req, res, next) => {
  try {
    const { student, error } = await chatStudent(req.params.studentId, req.auth);
    if (error === 'NOT_FOUND') return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
    if (error === 'FORBIDDEN') return bad(res, 403, 'FORBIDDEN', 'Você não tem acesso a esta conversa.');
    const rows = await query(
      `SELECT * FROM messages WHERE trainer_id = $1 AND student_id = $2
       ORDER BY created_at ASC, id ASC LIMIT 200`,
      [student.trainer_id, student.id]
    );
    return res.json(rows.map(messagePublic));
  } catch (err) {
    return next(err);
  }
});

// POST /api/chat/:studentId {body} — envia mensagem.
router.post('/chat/:studentId', requireAuth, async (req, res, next) => {
  try {
    const { student, error } = await chatStudent(req.params.studentId, req.auth);
    if (error === 'NOT_FOUND') return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
    if (error === 'FORBIDDEN') return bad(res, 403, 'FORBIDDEN', 'Você não tem acesso a esta conversa.');
    const body = String((req.body || {}).body || '').trim();
    if (!body) return bad(res, 400, 'VALIDATION', 'Escreva uma mensagem.');
    if (body.length > 1000) {
      return bad(res, 400, 'VALIDATION', 'A mensagem deve ter no máximo 1000 caracteres.');
    }
    const inserted = await run(
      `INSERT INTO messages (trainer_id, student_id, sender_type, body, read_at, created_at)
       VALUES ($1,$2,$3,$4,NULL,$5) RETURNING id`,
      [student.trainer_id, student.id, req.auth.userType, body, nowIso()]
    );
    const m = await get('SELECT * FROM messages WHERE id = $1', [inserted.lastID]);
    return res.status(201).json(messagePublic(m));
  } catch (err) {
    return next(err);
  }
});

// POST /api/chat/:studentId/read — marca como lidas as mensagens do outro.
router.post('/chat/:studentId/read', requireAuth, async (req, res, next) => {
  try {
    const { student, error } = await chatStudent(req.params.studentId, req.auth);
    if (error === 'NOT_FOUND') return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
    if (error === 'FORBIDDEN') return bad(res, 403, 'FORBIDDEN', 'Você não tem acesso a esta conversa.');
    const other = req.auth.userType === 'trainer' ? 'student' : 'trainer';
    const r = await run(
      `UPDATE messages SET read_at = $1
       WHERE trainer_id = $2 AND student_id = $3 AND sender_type = $4 AND read_at IS NULL`,
      [nowIso(), student.trainer_id, student.id, other]
    );
    return res.json({ ok: true, marked: r.changes });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- check-in diário
// Um check-in por aluno por dia (treinou? água, sono, humor), com sequência
// de dias consecutivos. Reenvio no mesmo dia atualiza o registro do dia.

const MOODS = ['Ótimo', 'Bem', 'Mais ou menos', 'Cansado', 'Mal'];

// Dias consecutivos com check-in, contando de hoje para trás
// (se ainda não houve check-in hoje, conta a partir de ontem).
function calcStreak(dateStrs, today) {
  const set = new Set(dateStrs);
  let streak = 0;
  const d = new Date(today + 'T12:00:00Z');
  if (!set.has(today)) d.setUTCDate(d.getUTCDate() - 1);
  while (set.has(d.toISOString().slice(0, 10))) {
    streak += 1;
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return streak;
}

function checkinPublic(c) {
  return {
    id: c.id,
    studentId: c.student_id,
    date: c.checkin_date,
    workoutDone: toBool(c.workout_done),
    waterGlasses: c.water_glasses ?? null,
    sleepHours: c.sleep_hours ?? null,
    mood: c.mood || null,
    createdAt: c.created_at,
  };
}

// POST /api/checkins — só o aluno registra o check-in do dia.
router.post('/checkins', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType !== 'student') {
      return bad(res, 403, 'FORBIDDEN', 'Apenas o aluno registra o check-in do dia.');
    }
    const { date, workoutDone, waterGlasses, sleepHours, mood } = req.body || {};
    const d = date ? String(date).slice(0, 10) : todayStr();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
      return bad(res, 400, 'VALIDATION', 'Data inválida (use AAAA-MM-DD).');
    }
    if (d > todayStr()) {
      return bad(res, 400, 'VALIDATION', 'Não é possível registrar check-in de data futura.');
    }
    const water =
      waterGlasses === undefined || waterGlasses === null || waterGlasses === ''
        ? null
        : Number(waterGlasses);
    if (water !== null && (!Number.isInteger(water) || water < 0 || water > 20)) {
      return bad(res, 400, 'VALIDATION', 'Água deve ser de 0 a 20 copos.');
    }
    const sleep =
      sleepHours === undefined || sleepHours === null || sleepHours === ''
        ? null
        : Number(sleepHours);
    if (sleep !== null && (Number.isNaN(sleep) || sleep < 0 || sleep > 24)) {
      return bad(res, 400, 'VALIDATION', 'Sono deve ser de 0 a 24 horas.');
    }
    if (mood && !MOODS.includes(mood)) {
      return bad(res, 400, 'VALIDATION', 'Humor inválido.');
    }
    await run(
      `INSERT INTO checkins (student_id, checkin_date, workout_done, water_glasses, sleep_hours, mood, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (student_id, checkin_date)
       DO UPDATE SET workout_done = EXCLUDED.workout_done, water_glasses = EXCLUDED.water_glasses,
                     sleep_hours = EXCLUDED.sleep_hours, mood = EXCLUDED.mood,
                     created_at = EXCLUDED.created_at`,
      [req.auth.userId, d, Boolean(workoutDone), water, sleep, mood || null, nowIso()]
    );
    const row = await get(
      'SELECT * FROM checkins WHERE student_id = $1 AND checkin_date = $2',
      [req.auth.userId, d]
    );
    const dates = await query(
      'SELECT checkin_date FROM checkins WHERE student_id = $1',
      [req.auth.userId]
    );
    return res.status(201).json({
      ...checkinPublic(row),
      streak: calcStreak(dates.map((r) => r.checkin_date), todayStr()),
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/checkins?studentId=&days=30 — personal dono ou o próprio aluno.
// Devolve a sequência atual, o check-in de hoje e os últimos registros.
router.get('/checkins', requireAuth, async (req, res, next) => {
  try {
    const { studentId, days } = req.query;
    let targetStudentId;
    if (req.auth.userType === 'trainer') {
      if (!studentId) return bad(res, 400, 'VALIDATION', 'Informe o aluno (studentId).');
      const student = await studentOfTrainer(studentId, req.auth.userId);
      if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
      targetStudentId = student.id;
    } else {
      targetStudentId = req.auth.userId;
      if (studentId && Number(studentId) !== req.auth.userId) {
        return bad(res, 403, 'FORBIDDEN', 'Você só pode ver os seus próprios check-ins.');
      }
    }
    const limit = Math.min(Math.max(parseInt(days, 10) || 30, 1), 365);
    const rows = await query(
      'SELECT * FROM checkins WHERE student_id = $1 ORDER BY checkin_date DESC LIMIT $2',
      [targetStudentId, limit]
    );
    const allDates = await query(
      'SELECT checkin_date FROM checkins WHERE student_id = $1',
      [targetStudentId]
    );
    const todayRow = rows.find((r) => r.checkin_date === todayStr());
    return res.json({
      streak: calcStreak(allDates.map((r) => r.checkin_date), todayStr()),
      today: todayRow ? checkinPublic(todayRow) : null,
      checkins: rows.map(checkinPublic),
    });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- assistente TT
// GET /api/assistant/history — conversa salva do usuário (memória do
// Assistente TT entre sessões), últimas 40 mensagens em ordem.
router.get('/assistant/history', requireAuth, async (req, res, next) => {
  try {
    const rows = await query(
      `SELECT role, body FROM assistant_messages
        WHERE user_type = $1 AND user_id = $2 ORDER BY id DESC LIMIT 40`,
      [req.auth.userType, req.auth.userId]
    );
    return res.json({
      messages: rows.reverse().map((r) => ({ from: r.role, text: r.body })),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/assistant/ask {question, history?} — com GEMINI_API_KEY no
// ambiente, responde um LLM de verdade (contexto, memória, ironia fora
// do fitness); sem chave ou em falha da API, cai no motor curado.
// Pedido de ficha oficial e sinais de alerta de saúde sempre passam pelo
// motor curado, que encaminha ao personal / à avaliação médica.
// Vale para personal e aluno; a conversa é persistida por usuário.
router.post('/assistant/ask', requireAuth, async (req, res, next) => {
  try {
    // Assistente TT livre para todos: ele só dá dicas de treino e dieta,
    // não monta ficha (ficha é o pacote mensal ou a avulsa).
    const { question, history } = req.body || {};
    if (!question || !String(question).trim()) {
      return bad(res, 400, 'VALIDATION', 'Escreva sua pergunta.');
    }
    const q = String(question).trim().slice(0, 1500);

    // Memória: histórico persistido do usuário; o history do cliente só
    // entra como semente se ainda não houver nada salvo (migração).
    let hist = [];
    try {
      const rows = await query(
        `SELECT role, body FROM assistant_messages
          WHERE user_type = $1 AND user_id = $2 ORDER BY id DESC LIMIT 20`,
        [req.auth.userType, req.auth.userId]
      );
      hist = rows.reverse().map((r) => ({ from: r.role, text: r.body }));
    } catch { hist = []; }
    if (!hist.length && Array.isArray(history)) {
      hist = history.slice(-12)
        .filter((h) => h && (h.from === 'user' || h.from === 'assistant') && h.text)
        .map((h) => ({ from: h.from, text: String(h.text).slice(0, 500) }));
    }

    const nq = q.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const pedeFicha = /\bficha\b/.test(nq)
      && /\b(monta|montar|cria|criar|faz|fazer|quero|preciso|gera|gerar|me da|passa)\b/.test(nq);
    const alertaSaude = /\b(dor no peito|aperto no peito|falta de ar|desmai|palpitacao|tontura forte|dor aguda)\b/.test(nq);

    let result = null;
    if (!pedeFicha && !alertaSaude && assistantLlm.isConfigured()) {
      const text = await assistantLlm.askLlm(q, hist);
      if (text) result = { answer: text, kind: 'llm' };
    }
    if (!result) result = await assistant.answer(q, query, hist);

    // Persiste o turno (best-effort: falha aqui não quebra a resposta) e
    // poda para as últimas 100 mensagens do usuário.
    try {
      const at = nowIso();
      await run(
        'INSERT INTO assistant_messages (user_type, user_id, role, body, created_at) VALUES ($1,$2,$3,$4,$5)',
        [req.auth.userType, req.auth.userId, 'user', q, at]
      );
      await run(
        'INSERT INTO assistant_messages (user_type, user_id, role, body, created_at) VALUES ($1,$2,$3,$4,$5)',
        [req.auth.userType, req.auth.userId, 'assistant', String(result.answer || '').slice(0, 4000), at]
      );
      await run(
        `DELETE FROM assistant_messages WHERE user_type = $1 AND user_id = $2 AND id NOT IN (
           SELECT id FROM assistant_messages WHERE user_type = $1 AND user_id = $2
           ORDER BY id DESC LIMIT 100)`,
        [req.auth.userType, req.auth.userId]
      );
    } catch { /* memória é best-effort */ }

    return res.json(result);
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- IA que monta o treino
// POST /api/ai/workout — gera os treinos (sem salvar) para um aluno do
// personal. O personal revisa na tela e aplica com POST /api/workouts.
router.post('/ai/workout', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    // Ferramenta do personal, livre em qualquer plano. Gerar não entrega:
    // aplicar ao aluno (POST /workouts) consome a ficha dele.
    const { studentId, goal, level, daysPerWeek, sessionMinutes, equipment, restrictions, focus } = req.body || {};
    if (!studentId) return bad(res, 400, 'VALIDATION', 'Informe o aluno (studentId).');
    const student = await studentOfTrainer(studentId, req.auth.userId);
    if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
    const input = { goal, level, daysPerWeek, sessionMinutes, equipment, restrictions, focus };
    const erro = aiWorkout.validateInput(input);
    if (erro) return bad(res, 400, 'VALIDATION', erro);
    const exercises = await query(
      `SELECT id, name, group_name, type, video_title, channel, youtube_url, video_id
       FROM exercises
       WHERE (created_by_trainer_id IS NULL OR created_by_trainer_id = $1)
       ORDER BY id`,
      [req.auth.userId]
    );
    const result = aiWorkout.generate(input, exercises);
    return res.json({ ...result, studentId: student.id, studentName: student.name });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- IA que monta a dieta
// POST /api/ai/diet — gera o plano alimentar (sem salvar) para um aluno do
// personal. O personal revisa/ajusta e salva com POST /api/diet/plans,
// atribuindo com POST /api/diet/assign. Nada vai pro aluno sem aprovação.
router.post('/ai/diet', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    // Ferramenta do personal, livre em qualquer plano.
    const { studentId, goal, sex, weightKg, heightCm, age, activity, mealsPerDay, restrictions, avoidFoods } = req.body || {};
    if (!studentId) return bad(res, 400, 'VALIDATION', 'Informe o aluno (studentId).');
    const student = await studentOfTrainer(studentId, req.auth.userId);
    if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
    const input = { goal, sex, weightKg, heightCm, age, activity, mealsPerDay, restrictions, avoidFoods };
    const erro = aiDiet.validateInput(input);
    if (erro) return bad(res, 400, 'VALIDATION', erro);
    const result = aiDiet.generate(input);
    return res.json({ ...result, studentId: student.id, studentName: student.name });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- dieta
// Plano alimentar do personal para o aluno, com check-in por refeição e
// aderência semanal. Base de alimentos local, sem custo. O personal só vê
// os próprios alunos e planos; o aluno só vê o próprio plano.

function dietCheckinPublic(c) {
  return {
    id: c.id,
    studentId: c.student_id,
    planId: c.plan_id,
    date: c.checkin_date,
    mealIndex: c.meal_index,
    status: c.status,
    createdAt: c.created_at,
  };
}

// GET /api/foods — base de alimentos (personal e aluno).
router.get('/foods', requireAuth, async (req, res, next) => {
  try {
    return res.json({ note: diet.FOODS_NOTE, foods: diet.foodsPublic() });
  } catch (err) {
    return next(err);
  }
});

// GET /api/diet/plans — modelos prontos + planos do personal.
router.get('/diet/plans', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const rows = await query(
      'SELECT * FROM diet_plans WHERE trainer_id = $1 ORDER BY created_at DESC',
      [req.auth.userId]
    );
    const plans = [];
    for (const r of rows) {
      const assigned = await query(
        'SELECT student_id FROM diet_assignments WHERE plan_id = $1',
        [r.id]
      );
      plans.push(
        diet.enrichPlan(diet.planPublic(r, assigned.map((a) => a.student_id)))
      );
    }
    return res.json({ templates: diet.templatesPublic(), plans });
  } catch (err) {
    return next(err);
  }
});

// POST /api/diet/plans — cria um plano (do zero ou a partir de um modelo).
router.post('/diet/plans', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const { plan, error } = diet.validatePlanInput(req.body || {});
    if (error) return bad(res, 400, 'VALIDATION', error);
    const inserted = await run(
      `INSERT INTO diet_plans (trainer_id, name, goal, target_kcal, data, created_at)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [req.auth.userId, plan.name, plan.goal, plan.targetKcal, JSON.stringify({ meals: plan.meals }), nowIso()]
    );
    const row = await get('SELECT * FROM diet_plans WHERE id = $1', [inserted.lastID]);
    return res.status(201).json(diet.enrichPlan(diet.planPublic(row, [])));
  } catch (err) {
    return next(err);
  }
});

// PUT /api/diet/plans/:id — edita um plano do personal (refeições, alimentos, quantidades).
router.put('/diet/plans/:id', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const row = await get(
      'SELECT * FROM diet_plans WHERE id = $1 AND trainer_id = $2',
      [req.params.id, req.auth.userId]
    );
    if (!row) return bad(res, 404, 'NOT_FOUND', 'Plano não encontrado.');
    const { plan, error } = diet.validatePlanInput(req.body || {});
    if (error) return bad(res, 400, 'VALIDATION', error);
    await run(
      'UPDATE diet_plans SET name = $1, goal = $2, target_kcal = $3, data = $4 WHERE id = $5',
      [plan.name, plan.goal, plan.targetKcal, JSON.stringify({ meals: plan.meals }), row.id]
    );
    const updated = await get('SELECT * FROM diet_plans WHERE id = $1', [row.id]);
    const assigned = await query(
      'SELECT student_id FROM diet_assignments WHERE plan_id = $1',
      [row.id]
    );
    return res.json(
      diet.enrichPlan(diet.planPublic(updated, assigned.map((a) => a.student_id)))
    );
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/diet/plans/:id — exclui um plano do personal (e suas atribuições e check-ins).
router.delete('/diet/plans/:id', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const row = await get(
      'SELECT * FROM diet_plans WHERE id = $1 AND trainer_id = $2',
      [req.params.id, req.auth.userId]
    );
    if (!row) return bad(res, 404, 'NOT_FOUND', 'Plano não encontrado.');
    await withTransaction(async (tx) => {
      await tx.run('DELETE FROM diet_checkins WHERE plan_id = $1', [row.id]);
      await tx.run('DELETE FROM diet_assignments WHERE plan_id = $1', [row.id]);
      await tx.run('DELETE FROM diet_plans WHERE id = $1', [row.id]);
    });
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

// POST /api/diet/assign {planId, studentId} — atribui um plano a um aluno
// (substitui o plano anterior do aluno, se houver).
router.post('/diet/assign', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const { planId, studentId } = req.body || {};
    if (!planId || !studentId) {
      return bad(res, 400, 'VALIDATION', 'Informe o plano (planId) e o aluno (studentId).');
    }
    const plan = await get(
      'SELECT * FROM diet_plans WHERE id = $1 AND trainer_id = $2',
      [planId, req.auth.userId]
    );
    if (!plan) return bad(res, 404, 'NOT_FOUND', 'Plano não encontrado.');
    const student = await studentOfTrainer(studentId, req.auth.userId);
    if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
    // Dieta livre: atribuir não depende do pacote de ficha do aluno.
    await run(
      `INSERT INTO diet_assignments (trainer_id, student_id, plan_id, created_at)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (student_id)
       DO UPDATE SET plan_id = EXCLUDED.plan_id, trainer_id = EXCLUDED.trainer_id,
                     created_at = EXCLUDED.created_at`,
      [req.auth.userId, student.id, plan.id, nowIso()]
    );
    return res.status(201).json({ ok: true, studentId: student.id, planId: plan.id });
  } catch (err) {
    return next(err);
  }
});

// GET /api/diet/me — aluno: plano atribuído + check-ins de hoje.
router.get('/diet/me', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType !== 'student') {
      return bad(res, 403, 'FORBIDDEN', 'Apenas o aluno vê o próprio plano alimentar.');
    }
    const asg = await get(
      'SELECT * FROM diet_assignments WHERE student_id = $1',
      [req.auth.userId]
    );
    if (!asg) return res.json({ plan: null, today: [], date: todayStr() });
    const plan = await get('SELECT * FROM diet_plans WHERE id = $1', [asg.plan_id]);
    if (!plan) return res.json({ plan: null, today: [], date: todayStr() });
    const rows = await query(
      'SELECT * FROM diet_checkins WHERE student_id = $1 AND checkin_date = $2 ORDER BY meal_index ASC',
      [req.auth.userId, todayStr()]
    );
    return res.json({
      plan: diet.enrichPlan(diet.planPublic(plan)),
      today: rows.map(dietCheckinPublic),
      date: todayStr(),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/diet/checkin {mealIndex, status, date?} — aluno marca uma refeição.
// status: 'feita' | 'nao_feita' | 'substituida'. Reenvio atualiza o registro.
router.post('/diet/checkin', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType !== 'student') {
      return bad(res, 403, 'FORBIDDEN', 'Apenas o aluno registra o check-in das refeições.');
    }
    const { mealIndex, status, date } = req.body || {};
    const d = date ? String(date).slice(0, 10) : todayStr();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
      return bad(res, 400, 'VALIDATION', 'Data inválida (use AAAA-MM-DD).');
    }
    if (d > todayStr()) {
      return bad(res, 400, 'VALIDATION', 'Não é possível registrar check-in de data futura.');
    }
    if (!diet.MEAL_STATUSES.includes(status)) {
      return bad(res, 400, 'VALIDATION', 'Status inválido. Use feita, nao_feita ou substituida.');
    }
    const mi = Number(mealIndex);
    if (!Number.isInteger(mi) || mi < 0) {
      return bad(res, 400, 'VALIDATION', 'Informe a refeição (mealIndex).');
    }
    const asg = await get(
      'SELECT * FROM diet_assignments WHERE student_id = $1',
      [req.auth.userId]
    );
    if (!asg) {
      return bad(res, 404, 'NOT_FOUND', 'Você ainda não tem um plano alimentar atribuído.');
    }
    const plan = await get('SELECT * FROM diet_plans WHERE id = $1', [asg.plan_id]);
    if (!plan) return bad(res, 404, 'NOT_FOUND', 'Plano alimentar não encontrado.');
    let data = { meals: [] };
    try {
      data = JSON.parse(plan.data || '{"meals":[]}');
    } catch (_) {
      data = { meals: [] };
    }
    if (mi >= (data.meals || []).length) {
      return bad(res, 400, 'VALIDATION', 'Refeição inválida para o seu plano.');
    }
    await run(
      `INSERT INTO diet_checkins (student_id, plan_id, checkin_date, meal_index, status, created_at)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (student_id, checkin_date, meal_index)
       DO UPDATE SET status = EXCLUDED.status, plan_id = EXCLUDED.plan_id,
                     created_at = EXCLUDED.created_at`,
      [req.auth.userId, plan.id, d, mi, status, nowIso()]
    );
    const row = await get(
      'SELECT * FROM diet_checkins WHERE student_id = $1 AND checkin_date = $2 AND meal_index = $3',
      [req.auth.userId, d, mi]
    );
    return res.status(201).json(dietCheckinPublic(row));
  } catch (err) {
    return next(err);
  }
});

// GET /api/diet/adherence?studentId=&days=7 — personal dono ou o próprio aluno.
// Devolve o plano atribuído, a aderência por dia e o resumo do período.
router.get('/diet/adherence', requireAuth, async (req, res, next) => {
  try {
    const { studentId, days } = req.query;
    let targetStudentId;
    if (req.auth.userType === 'trainer') {
      if (!studentId) return bad(res, 400, 'VALIDATION', 'Informe o aluno (studentId).');
      const student = await studentOfTrainer(studentId, req.auth.userId);
      if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
      targetStudentId = student.id;
    } else {
      targetStudentId = req.auth.userId;
      if (studentId && Number(studentId) !== req.auth.userId) {
        return bad(res, 403, 'FORBIDDEN', 'Você só pode ver a sua própria aderência.');
      }
    }
    const limit = Math.min(Math.max(parseInt(days, 10) || 7, 1), 90);
    const asg = await get(
      'SELECT * FROM diet_assignments WHERE student_id = $1',
      [targetStudentId]
    );
    const plan = asg ? await get('SELECT * FROM diet_plans WHERE id = $1', [asg.plan_id]) : null;
    let mealCount = 0;
    if (plan) {
      try {
        mealCount = (JSON.parse(plan.data || '{"meals":[]}').meals || []).length;
      } catch (_) {
        mealCount = 0;
      }
    }
    const dates = [];
    for (let i = 0; i < limit; i++) {
      dates.push(new Date(Date.now() - i * 86400000).toISOString().slice(0, 10));
    }
    const rows = await query(
      `SELECT * FROM diet_checkins WHERE student_id = $1 AND checkin_date >= $2
       ORDER BY checkin_date DESC, meal_index ASC`,
      [targetStudentId, dates[dates.length - 1]]
    );
    const byDate = {};
    for (const r of rows) {
      (byDate[r.checkin_date] = byDate[r.checkin_date] || []).push(dietCheckinPublic(r));
    }
    const daysOut = dates.map((dt) => {
      const list = byDate[dt] || [];
      const done = list.filter((c) => c.status === 'feita').length;
      return { date: dt, meals: mealCount, checked: list.length, done, checkins: list };
    });
    const totalSlots = daysOut.reduce((a, d) => a + (d.meals || 0), 0);
    const totalDone = daysOut.reduce((a, d) => a + d.done, 0);
    return res.json({
      studentId: targetStudentId,
      plan: plan ? diet.enrichPlan(diet.planPublic(plan)) : null,
      days: daysOut,
      summary: {
        days: limit,
        mealsPerDay: mealCount,
        totalMeals: totalSlots,
        doneMeals: totalDone,
        adherencePct: totalSlots ? Math.round((totalDone / totalSlots) * 100) : null,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- avaliações

function assessmentPublic(a) {
  const num = (v) => (v == null ? null : Number(v));
  return {
    id: a.id,
    studentId: a.student_id,
    weightKg: num(a.weight_kg),
    heightCm: num(a.height_cm),
    bodyFat: num(a.body_fat),
    waistCm: num(a.waist_cm),
    chestCm: num(a.chest_cm),
    armCm: num(a.arm_cm),
    thighCm: num(a.thigh_cm),
    hipCm: num(a.hip_cm),
    notes: a.notes,
    createdAt: a.created_at,
  };
}

// POST /api/assessments — peso/altura/% gordura + medidas em cm (opcionais).
router.post('/assessments', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const b = req.body || {};
    if (!b.studentId) return bad(res, 400, 'VALIDATION', 'Informe o aluno (studentId).');
    const student = await studentOfTrainer(b.studentId, req.auth.userId);
    if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
    const num = (v) => (v == null || v === '' ? null : Number(v));
    const inserted = await run(
      `INSERT INTO assessments
         (student_id, weight_kg, height_cm, body_fat, waist_cm, chest_cm, arm_cm, thigh_cm, hip_cm, notes, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [
        student.id, num(b.weightKg), num(b.heightCm), num(b.bodyFat),
        num(b.waistCm), num(b.chestCm), num(b.armCm), num(b.thighCm), num(b.hipCm),
        b.notes || null, nowIso(),
      ]
    );
    const a = await get('SELECT * FROM assessments WHERE id = $1', [inserted.lastID]);
    return res.status(201).json(assessmentPublic(a));
  } catch (err) {
    return next(err);
  }
});

// GET /api/assessments?studentId=
router.get('/assessments', requireAuth, async (req, res, next) => {
  try {
    const { studentId } = req.query;
    let targetStudentId;
    if (req.auth.userType === 'trainer') {
      if (!studentId) return bad(res, 400, 'VALIDATION', 'Informe o aluno (studentId).');
      const student = await studentOfTrainer(studentId, req.auth.userId);
      if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
      targetStudentId = student.id;
    } else {
      targetStudentId = req.auth.userId;
      if (studentId && Number(studentId) !== req.auth.userId) {
        return bad(res, 403, 'FORBIDDEN', 'Você só pode ver as suas próprias avaliações.');
      }
    }
    const rows = await query(
      'SELECT * FROM assessments WHERE student_id = $1 ORDER BY created_at DESC',
      [targetStudentId]
    );
    return res.json(rows.map(assessmentPublic));
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- lembretes
// Central de lembretes do personal + caixa de avisos do aluno (2026-12-27).
// Gatilhos em reminders.js (puro/testável). Envio no WhatsApp é de 1 toque
// do personal (link wa.me com texto pronto) — envio automático exigiria a
// API oficial paga do WhatsApp, que não temos. Nada é enviado sozinho.

// Data 'AAAA-MM-DD' no fuso de São Paulo (o "hoje" do aluno/personal).
function spDateStr(value) {
  const d = value ? new Date(value) : new Date();
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d);
}

async function loadReminderConfig(trainerId) {
  const row = await get(
    'SELECT * FROM reminder_settings WHERE trainer_id = $1',
    [trainerId]
  );
  if (!row) return { ...reminders.DEFAULT_CONFIG };
  return reminders.normalizeConfig({
    treinoHoje: row.treino_hoje,
    vencimento: row.vencimento,
    sumido: row.sumido,
    vencimentoDias: row.vencimento_dias,
    sumidoDias: row.sumido_dias,
  });
}

// Alunos do personal enriquecidos para os gatilhos (ver reminders.js).
async function loadReminderStudents(trainerId, today) {
  const students = await query(
    'SELECT * FROM students WHERE trainer_id = $1 ORDER BY name',
    [trainerId]
  );
  if (!students.length) return [];
  const workouts = await query(
    `SELECT student_id, name FROM workouts WHERE trainer_id = $1
     ORDER BY created_at DESC, id DESC`,
    [trainerId]
  );
  const latestWorkout = {};
  for (const w of workouts) {
    if (!latestWorkout[w.student_id]) latestWorkout[w.student_id] = w.name;
  }
  const sessions = await query(
    `SELECT s.student_id, s.started_at FROM sessions s
     JOIN students st ON st.id = s.student_id WHERE st.trainer_id = $1
     ORDER BY s.started_at DESC`,
    [trainerId]
  );
  const lastSession = {};
  const trainedTodaySession = {};
  for (const s of sessions) {
    const d = spDateStr(s.started_at);
    if (!lastSession[s.student_id]) lastSession[s.student_id] = d;
    if (d === today) trainedTodaySession[s.student_id] = true;
  }
  const checkins = await query(
    `SELECT c.student_id, c.checkin_date, c.workout_done FROM checkins c
     JOIN students st ON st.id = c.student_id WHERE st.trainer_id = $1
     ORDER BY c.checkin_date DESC`,
    [trainerId]
  );
  const lastCheckin = {};
  const trainedTodayCheckin = {};
  for (const c of checkins) {
    if (!lastCheckin[c.student_id]) lastCheckin[c.student_id] = c.checkin_date;
    // checkin_date nasce do relógio UTC do servidor: à noite no Brasil ele
    // pode estar um dia à frente — por isso ">=" hoje conta como hoje.
    if (c.checkin_date >= today && toBool(c.workout_done)) {
      trainedTodayCheckin[c.student_id] = true;
    }
  }
  const charges = await query(
    `SELECT student_id, description, amount_cents, due_date FROM charges
     WHERE trainer_id = $1 AND status = 'pending' AND due_date IS NOT NULL`,
    [trainerId]
  );
  const chargesByStudent = {};
  for (const c of charges) {
    (chargesByStudent[c.student_id] = chargesByStudent[c.student_id] || []).push({
      description: c.description,
      amountCents: c.amount_cents,
      dueDate: String(c.due_date).slice(0, 10),
    });
  }
  const renewalRows = await query(
    `SELECT * FROM mp_subscriptions
     WHERE user_type = 'student' AND kind = 'plano'
       AND user_id IN (SELECT id FROM students WHERE trainer_id = $1)
     ORDER BY created_at DESC, id DESC`,
    [trainerId]
  ).catch(() => []);
  const renewalByStudent = {};
  for (const r of renewalRows) {
    if (!renewalByStudent[r.user_id]) renewalByStudent[r.user_id] = r;
  }
  return students.map((s) => {
    const lastActivity = [lastSession[s.id], lastCheckin[s.id]]
      .filter(Boolean).sort().pop() || null;
    const sub = renewalByStudent[s.id] || null;
    return {
      autoRenewMode: renewal.renewalMode(sub),
      autoRenewNextCharge: sub && sub.next_charge_at ? spDateStr(sub.next_charge_at) : null,
      autoRenewLastChargeStatus: sub ? sub.last_charge_status || null : null,
      planGraceUntil: s.plan_grace_until ? spDateStr(s.plan_grace_until) : null,
      id: s.id,
      name: s.name,
      phone: s.phone || null,
      active: toBool(s.active),
      planPaidUntil: s.plan_paid_until ? spDateStr(s.plan_paid_until) : null,
      latestWorkoutName: latestWorkout[s.id] || null,
      trainedToday: Boolean(trainedTodaySession[s.id] || trainedTodayCheckin[s.id]),
      lastActivityDate: lastActivity,
      createdDate: spDateStr(s.created_at),
      chargesDue: chargesByStudent[s.id] || [],
    };
  });
}

// Gera os avisos do dia na caixa do aluno, sem duplicar no mesmo dia
// (UNIQUE student_id+kind+notice_date + ON CONFLICT DO NOTHING).
async function ensureStudentNotices(trainerId, items, today) {
  for (const it of items) {
    await run(
      `INSERT INTO student_notices
         (student_id, trainer_id, kind, notice_date, title, body, read_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,NULL,$7)
       ON CONFLICT (student_id, kind, notice_date) DO NOTHING`,
      [it.studentId, trainerId, it.kind, today, it.studentTitle, it.studentBody, nowIso()]
    );
  }
}

const REMINDER_CRITERION =
  'Como a lista é montada: "treino de hoje" é o treino mais recente do aluno ' +
  '(a ficha não tem dia da semana) quando ele ainda não treinou hoje; ' +
  '"vencimento" usa a validade do Plano do Aluno e cobranças pendentes; ' +
  '"sumido" é quem está sem treino e sem check-in há vários dias.';

// GET /api/reminders — lista de hoje do personal, com texto pronto.
router.get('/reminders', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const today = spDateStr();
    const config = await loadReminderConfig(req.auth.userId);
    const students = await loadReminderStudents(req.auth.userId, today);
    const items = reminders.computeReminders(students, today, config);
    await ensureStudentNotices(req.auth.userId, items, today);
    return res.json({ today, config, criterion: REMINDER_CRITERION, items });
  } catch (err) {
    return next(err);
  }
});

// PUT /api/reminders/config — liga/desliga cada tipo e ajusta os prazos.
router.put('/reminders/config', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const config = reminders.normalizeConfig(req.body || {});
    await run(
      `INSERT INTO reminder_settings
         (trainer_id, treino_hoje, vencimento, sumido, vencimento_dias, sumido_dias, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (trainer_id) DO UPDATE SET
         treino_hoje = EXCLUDED.treino_hoje, vencimento = EXCLUDED.vencimento,
         sumido = EXCLUDED.sumido, vencimento_dias = EXCLUDED.vencimento_dias,
         sumido_dias = EXCLUDED.sumido_dias, updated_at = EXCLUDED.updated_at`,
      [
        req.auth.userId,
        config.treinoHoje ? 1 : 0, config.vencimento ? 1 : 0, config.sumido ? 1 : 0,
        config.vencimentoDias, config.sumidoDias, nowIso(),
      ]
    );
    return res.json({ ok: true, config });
  } catch (err) {
    return next(err);
  }
});

// POST /api/reminders/phone {studentId, phone} — telefone do aluno para o
// botão de WhatsApp. Guardado só com dígitos e DDI (ex.: 5531999998888).
router.post('/reminders/phone', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const { studentId, phone } = req.body || {};
    const student = await studentOfTrainer(studentId, req.auth.userId);
    if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
    const normalized = reminders.normalizePhone(phone);
    if (!normalized) {
      return bad(res, 400, 'VALIDATION',
        'Telefone inválido. Digite DDD + número, por exemplo (31) 99999-8888.');
    }
    await run('UPDATE students SET phone = $1 WHERE id = $2', [normalized, student.id]);
    return res.json({ ok: true, studentId: student.id, phone: normalized });
  } catch (err) {
    return next(err);
  }
});

function noticePublic(n) {
  return {
    id: n.id,
    kind: n.kind,
    date: n.notice_date,
    title: n.title,
    body: n.body,
    read: n.read_at != null,
    createdAt: n.created_at,
  };
}

// GET /api/notices — caixa de avisos do aluno (gera os de hoje pelos
// mesmos gatilhos, respeitando a configuração do personal).
router.get('/notices', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType !== 'student') {
      return bad(res, 403, 'FORBIDDEN', 'A caixa de avisos é do aluno.');
    }
    const student = req.auth.user;
    const today = spDateStr();
    const config = await loadReminderConfig(student.trainer_id);
    const all = await loadReminderStudents(student.trainer_id, today);
    const mine = all.filter((s) => Number(s.id) === Number(student.id));
    const items = reminders.computeReminders(mine, today, config);
    await ensureStudentNotices(student.trainer_id, items, today);
    const rows = await query(
      `SELECT * FROM student_notices WHERE student_id = $1
       ORDER BY notice_date DESC, id DESC LIMIT 30`,
      [student.id]
    );
    return res.json({
      notices: rows.map(noticePublic),
      unread: rows.filter((r) => !r.read_at).length,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/notices/read — marca todos os avisos como lidos.
router.post('/notices/read', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType !== 'student') {
      return bad(res, 403, 'FORBIDDEN', 'A caixa de avisos é do aluno.');
    }
    const r = await run(
      'UPDATE student_notices SET read_at = $1 WHERE student_id = $2 AND read_at IS NULL',
      [nowIso(), req.auth.userId]
    );
    return res.json({ ok: true, marked: r.changes });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- saúde
// Saúde e relógio do aluno (2026-12-27): registro rápido, importação CSV
// e Bluetooth do navegador. Validação/CSV em health.js (puro/testável).

function healthPublic(h) {
  const num = (v) => (v == null ? null : Number(v));
  return {
    id: h.id,
    studentId: h.student_id,
    date: h.record_date,
    weightKg: num(h.weight_kg),
    steps: num(h.steps),
    sleepHours: num(h.sleep_hours),
    heartRate: num(h.heart_rate),
    waistCm: num(h.waist_cm),
    chestCm: num(h.chest_cm),
    armCm: num(h.arm_cm),
    thighCm: num(h.thigh_cm),
    origem: h.origem,
    createdAt: h.created_at,
  };
}

async function insertHealthRecord(studentId, record, origem) {
  const inserted = await run(
    `INSERT INTO health_records
       (student_id, record_date, weight_kg, steps, sleep_hours, heart_rate,
        waist_cm, chest_cm, arm_cm, thigh_cm, origem, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [
      studentId, record.date, record.weightKg, record.steps, record.sleepHours,
      record.heartRate, record.waistCm, record.chestCm, record.armCm,
      record.thighCm, origem, nowIso(),
    ]
  );
  return inserted.lastID;
}

// POST /api/health — aluno registra os próprios números.
router.post('/health', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType !== 'student') {
      return bad(res, 403, 'FORBIDDEN', 'Quem registra a saúde é o próprio aluno.');
    }
    const origem = ['manual', 'csv', 'bluetooth'].includes((req.body || {}).origem)
      ? req.body.origem : 'manual';
    const { record, error } = health.validateHealthRecord(req.body || {}, spDateStr());
    if (error) return bad(res, 400, 'VALIDATION', error);
    const id = await insertHealthRecord(req.auth.userId, record, origem);
    const row = await get('SELECT * FROM health_records WHERE id = $1', [id]);
    return res.status(201).json(healthPublic(row));
  } catch (err) {
    return next(err);
  }
});

// POST /api/health/import {csv} — importa arquivo CSV do aluno e devolve o
// relatório (quantas linhas entraram, quantas foram ignoradas e por quê).
// Reimportar o mesmo arquivo não duplica: linha de CSV com a mesma data
// atualiza o registro de CSV daquele dia.
router.post('/health/import', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType !== 'student') {
      return bad(res, 403, 'FORBIDDEN', 'Quem importa o arquivo é o próprio aluno.');
    }
    const csv = String((req.body || {}).csv || '');
    if (!csv.trim()) return bad(res, 400, 'VALIDATION', 'Envie o conteúdo do arquivo CSV.');
    if (csv.length > 500000) {
      return bad(res, 400, 'VALIDATION', 'Arquivo muito grande. Envie um CSV menor.');
    }
    const { records, skipped } = health.parseHealthCsv(csv, spDateStr());
    let imported = 0;
    let updated = 0;
    for (const record of records.slice(0, 1000)) {
      const existing = await get(
        `SELECT id FROM health_records
         WHERE student_id = $1 AND record_date = $2 AND origem = 'csv'
         ORDER BY id DESC`,
        [req.auth.userId, record.date]
      );
      if (existing) {
        await run(
          `UPDATE health_records SET weight_kg = $1, steps = $2, sleep_hours = $3,
             heart_rate = $4, waist_cm = $5, chest_cm = $6, arm_cm = $7, thigh_cm = $8
           WHERE id = $9`,
          [
            record.weightKg, record.steps, record.sleepHours, record.heartRate,
            record.waistCm, record.chestCm, record.armCm, record.thighCm, existing.id,
          ]
        );
        updated += 1;
      } else {
        await insertHealthRecord(req.auth.userId, record, 'csv');
        imported += 1;
      }
    }
    return res.json({
      ok: true,
      imported,
      updated,
      skipped: skipped.length,
      skippedDetail: skipped.slice(0, 20),
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/health?studentId= — aluno vê os seus; personal vê os dos alunos dele.
router.get('/health', requireAuth, async (req, res, next) => {
  try {
    const { studentId } = req.query;
    let targetStudentId;
    if (req.auth.userType === 'trainer') {
      if (!studentId) return bad(res, 400, 'VALIDATION', 'Informe o aluno (studentId).');
      const student = await studentOfTrainer(studentId, req.auth.userId);
      if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
      targetStudentId = student.id;
    } else {
      targetStudentId = req.auth.userId;
      if (studentId && Number(studentId) !== req.auth.userId) {
        return bad(res, 403, 'FORBIDDEN', 'Você só pode ver os seus próprios registros de saúde.');
      }
    }
    const rows = await query(
      `SELECT * FROM health_records WHERE student_id = $1
       ORDER BY record_date DESC, id DESC LIMIT 180`,
      [targetStudentId]
    );
    return res.json(rows.map(healthPublic));
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/health/:id — aluno apaga um registro próprio.
router.delete('/health/:id', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType !== 'student') {
      return bad(res, 403, 'FORBIDDEN', 'Quem apaga o registro é o próprio aluno.');
    }
    const r = await run(
      'DELETE FROM health_records WHERE id = $1 AND student_id = $2',
      [req.params.id, req.auth.userId]
    );
    if (!r.changes) return bad(res, 404, 'NOT_FOUND', 'Registro não encontrado.');
    return res.json({ ok: true, message: 'Registro apagado.' });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- financeiro

// GET /api/finance — totais e cobranças do personal.
router.get('/finance', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const trainerId = req.auth.userId;
    const receivedRow = await get(
      "SELECT COALESCE(SUM(amount_cents),0) AS total FROM charges WHERE trainer_id = $1 AND status = 'paid'",
      [trainerId]
    );
    const receivableRow = await get(
      "SELECT COALESCE(SUM(amount_cents),0) AS total FROM charges WHERE trainer_id = $1 AND status = 'pending'",
      [trainerId]
    );
    const overdueRow = await get(
      "SELECT COALESCE(SUM(amount_cents),0) AS total, COUNT(*) AS n FROM charges WHERE trainer_id = $1 AND status = 'pending' AND due_date IS NOT NULL AND due_date < $2",
      [trainerId, todayStr()]
    );
    const rows = await query(
      `SELECT c.*, s.name AS student_name FROM charges c
       JOIN students s ON s.id = c.student_id
       WHERE c.trainer_id = $1 ORDER BY c.created_at DESC`,
      [trainerId]
    );
    return res.json({
      totals: {
        receivedCents: Number(receivedRow.total),
        receivableCents: Number(receivableRow.total),
        overdueCents: Number(overdueRow.total),
        overdueCount: Number(overdueRow.n),
      },
      charges: rows.map(chargePublic),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/charges — cria cobrança (só registro; o pagamento é recebido fora, via Pix).
router.post('/charges', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const { studentId, description, amountCents, method, dueDate } = req.body || {};
    const erro = camposObrigatorios(req.body || {}, ['studentId', 'description', 'amountCents', 'method']);
    if (erro) return bad(res, 400, 'VALIDATION', erro);
    const student = await studentOfTrainer(studentId, req.auth.userId);
    if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
    let methodNorm = String(method).toLowerCase();
    if (methodNorm === 'card' || methodNorm === 'credit' || methodNorm === 'cartão') methodNorm = 'cartao';
    if (!FEES[methodNorm]) {
      return bad(res, 400, 'VALIDATION', 'Método inválido. Use "pix" ou "cartao".');
    }
    if (!Number.isInteger(amountCents) || amountCents <= 0) {
      return bad(res, 400, 'VALIDATION', 'O valor (amountCents) deve ser um número inteiro maior que zero.');
    }
    const inserted = await run(
      `INSERT INTO charges (trainer_id, student_id, description, amount_cents, method, status, due_date, paid_at, created_at)
       VALUES ($1,$2,$3,$4,$5,'pending',$6,NULL,$7) RETURNING id`,
      [req.auth.userId, student.id, description, amountCents, methodNorm, dueDate || null, nowIso()]
    );
    const row = await get(
      `SELECT c.*, s.name AS student_name FROM charges c JOIN students s ON s.id = c.student_id WHERE c.id = $1`,
      [inserted.lastID]
    );
    return res.status(201).json(chargePublic(row));
  } catch (err) {
    return next(err);
  }
});

// POST /api/charges/:id/mark-paid
router.post('/charges/:id/mark-paid', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const charge = await get(
      'SELECT * FROM charges WHERE id = $1 AND trainer_id = $2',
      [req.params.id, req.auth.userId]
    );
    if (!charge) return bad(res, 404, 'NOT_FOUND', 'Cobrança não encontrada.');
    await run("UPDATE charges SET status = 'paid', paid_at = $1 WHERE id = $2", [nowIso(), charge.id]);
    const row = await get(
      `SELECT c.*, s.name AS student_name FROM charges c JOIN students s ON s.id = c.student_id WHERE c.id = $1`,
      [charge.id]
    );
    return res.json(chargePublic(row));
  } catch (err) {
    return next(err);
  }
});

// POST /api/charges/:id/mark-pending
router.post('/charges/:id/mark-pending', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const charge = await get(
      'SELECT * FROM charges WHERE id = $1 AND trainer_id = $2',
      [req.params.id, req.auth.userId]
    );
    if (!charge) return bad(res, 404, 'NOT_FOUND', 'Cobrança não encontrada.');
    await run("UPDATE charges SET status = 'pending', paid_at = NULL WHERE id = $1", [charge.id]);
    const row = await get(
      `SELECT c.*, s.name AS student_name FROM charges c JOIN students s ON s.id = c.student_id WHERE c.id = $1`,
      [charge.id]
    );
    return res.json(chargePublic(row));
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- planos

// POST /api/events {event, utm} — só eventos públicos da landing.
// Qualquer outro campo enviado é ignorado (sem dado pessoal).
router.post('/events', async (req, res) => {
  const { event, utm } = req.body || {};
  if (!PUBLIC_EVENTS.has(event)) {
    return bad(res, 400, 'VALIDATION', 'Evento inválido.');
  }
  await trackEvent(event, { utm });
  return res.status(202).json({ ok: true });
});

// GET /api/owner/metrics — contagem de eventos (total e 7 dias) e cadastros
// por origem, só para o dono. Sem nome/e-mail/CPF.
router.get('/owner/metrics', requireAuth, requireOwner, async (req, res, next) => {
  try {
    const rows = await query(
      'SELECT event_name, utm_source, created_at FROM analytics_events ORDER BY id DESC LIMIT 10000'
    );
    const weekAgo = Date.now() - 7 * 86400000;
    const events = {};
    const signupBySource = {};
    for (const r of rows) {
      const e = events[r.event_name] || (events[r.event_name] = { total: 0, last7d: 0 });
      e.total += 1;
      if (new Date(r.created_at).getTime() >= weekAgo) e.last7d += 1;
      if (r.event_name === 'signup_done') {
        const src = r.utm_source || 'direto/sem-origem';
        signupBySource[src] = (signupBySource[src] || 0) + 1;
      }
    }
    return res.json({ events, signupBySource, sampledEvents: rows.length, generatedAt: nowIso() });
  } catch (err) {
    return next(err);
  }
});

// GET /api/plans — público: planos do personal, plano do aluno, ficha
// avulsa, preços, limites, recursos e taxas por cobrança.
router.get('/plans', (req, res) => {
  return res.json({
    plans: PLAN_LIST.map((p) => ({
      id: p.id,
      name: p.name,
      priceCents: p.priceCents,
      priceLabel: p.priceLabel,
      studentLimit: p.studentLimit,
      description: p.description,
      features: p.features || [],
    })),
    studentPlan: {
      id: STUDENT_PLAN.id,
      name: STUDENT_PLAN.name,
      priceCents: STUDENT_PLAN.priceCents,
      priceLabel: STUDENT_PLAN.priceLabel,
      description: STUDENT_PLAN.description,
      features: STUDENT_PLAN.features,
    },
    fichaAvulsa: {
      id: FICHA_AVULSA.id,
      name: FICHA_AVULSA.name,
      priceCents: FICHA_AVULSA.priceCents,
      priceLabel: FICHA_AVULSA.priceLabel,
      trainerSharePct: FICHA_AVULSA.trainerSharePct,
      platformSharePct: FICHA_AVULSA.platformSharePct,
      description: FICHA_AVULSA.description,
    },
    fees: FEES,
    trialDays: 21,
  });
});

// GET /api/config — público: chave Pix do dono para pagamento da assinatura
// (configurada pelas variáveis de ambiente OWNER_PIX_KEY / OWNER_PIX_NAME).
router.get('/config', (req, res) => {
  return res.json({
    pixKey: process.env.OWNER_PIX_KEY || null,
    pixName: process.env.OWNER_PIX_NAME || null,
    mercadoPagoEnabled: mercadoPagoEnabled(),
    // Public Key não é segredo: é a chave do formulário de cartão dentro
    // do app (MercadoPago.js). O Access Token nunca sai do servidor/cofre.
    mercadoPagoPublicKey: mercadoPago.publicKey() || null,
  });
});

// GET /api/subscription — situação da assinatura do personal.
router.get('/subscription', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const trainer = req.auth.user;
    const active = await countActiveStudents(trainer.id);
    const entitlement = getEntitlement(trainer, active);
    const pending = await get(
      "SELECT * FROM subscription_requests WHERE trainer_id = $1 AND status = 'pending' ORDER BY created_at DESC",
      [trainer.id]
    );
    const pendingCheckout = pending ? await get(
      `SELECT * FROM trainer_mercado_pago_payments
       WHERE request_id = $1 ORDER BY created_at DESC`, [pending.id]) : null;
    const savedCards = await savedCardsFor('trainer', trainer.id);
    return res.json({
      mercadoPagoEnabled: mercadoPagoEnabled(),
      mercadoPagoPublicKey: mercadoPago.publicKey() || null,
      pendingCheckout: pendingCheckout ? { status: pendingCheckout.status, checkoutUrl: pendingCheckout.checkout_url || null } : null,
      pendingPayment: attemptPublic(pendingCheckout),
      savedCards,
      plan: entitlement.plan,
      planName: entitlement.planName,
      // Com pedido pendente, o status é 'pending' para a tela mostrar a chave Pix.
      status: pending ? 'pending' : entitlement.status,
      trialUntil: trainer.trial_until,
      planPaidUntil: trainer.plan_paid_until || null,
      trialDaysLeft: entitlement.trialDaysLeft,
      blocked: entitlement.blocked,
      needsCpf: !trainer.cpf,
      cpfMasked: trainer.cpf ? maskCpf(trainer.cpf) : null,
      studentLimit: entitlement.studentLimit,
      activeStudents: active,
      features: entitlement.features,
      pendingRequest: pending
        ? { id: pending.id, plan: pending.plan, amountCents: pending.amount_cents, createdAt: pending.created_at }
        : null,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/subscription/request {plan} — só um pedido pendente por vez.
router.post('/subscription/request', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const { plan } = req.body || {};
    if (!plan || !PLANS[plan]) {
      return bad(res, 400, 'VALIDATION', 'Plano inválido. Use "essencial", "pro" ou "academia".');
    }
    const existing = await get(
      "SELECT id FROM subscription_requests WHERE trainer_id = $1 AND status = 'pending'",
      [req.auth.userId]
    );
    if (existing) {
      return bad(res, 409, 'PENDING_EXISTS', 'Você já tem um pedido de assinatura pendente aguardando liberação.');
    }
    const inserted = await run(
      `INSERT INTO subscription_requests (trainer_id, plan, amount_cents, status, created_at, decided_at)
       VALUES ($1,$2,$3,'pending',$4,NULL) RETURNING id`,
      [req.auth.userId, plan, PLANS[plan].priceCents, nowIso()]
    );
    const row = await get('SELECT * FROM subscription_requests WHERE id = $1', [inserted.lastID]);
    return res.status(201).json({
      id: row.id,
      trainerId: row.trainer_id,
      plan: row.plan,
      amountCents: row.amount_cents,
      status: row.status,
      createdAt: row.created_at,
    });
  } catch (err) {
    return next(err);
  }
});

async function createTrainerRequest(trainer, plan) {
  const existing = await get(
    "SELECT * FROM subscription_requests WHERE trainer_id = $1 AND status = 'pending' ORDER BY created_at DESC",
    [trainer.id]);
  if (existing) return { conflict: existing.plan !== plan, request: existing };
  const inserted = await run(
    `INSERT INTO subscription_requests (trainer_id, plan, amount_cents, status, created_at, decided_at)
     VALUES ($1,$2,$3,'pending',$4,NULL) RETURNING id`,
    [trainer.id, plan, PLANS[plan].priceCents, nowIso()]);
  return { request: await get('SELECT * FROM subscription_requests WHERE id = $1', [inserted.lastID]) };
}
function trainerRequestPublic(r){return{id:r.id,trainerId:r.trainer_id,plan:r.plan,amountCents:r.amount_cents,status:r.status,createdAt:r.created_at};}
async function approveTrainerRequest(requestId){
  const decidedAt=nowIso(); let result=null;
  await withTransaction(async(tx)=>{
    const request=await tx.get('SELECT * FROM subscription_requests WHERE id=$1',[requestId]);
    if(!request){result={found:false};return;}
    if(request.status==='approved'){result={found:true,alreadyApproved:true,request};return;}
    if(request.status!=='pending'){result={found:true,conflict:true,request};return;}
    const upd=await tx.run("UPDATE subscription_requests SET status='approved',decided_at=$1 WHERE id=$2 AND status='pending'",[decidedAt,request.id]);
    if(!upd.changes){result={found:true,alreadyApproved:true,request};return;}
    const trainer=await tx.get('SELECT * FROM trainers WHERE id=$1',[request.trainer_id]);
    const base=trainer&&trainer.plan_paid_until&&new Date(trainer.plan_paid_until)>new Date()?new Date(trainer.plan_paid_until).getTime():Date.now();
    const planPaidUntil=new Date(base+30*86400000).toISOString();
    await tx.run('UPDATE trainers SET plan=$1,plan_paid_until=$2 WHERE id=$3',[request.plan,planPaidUntil,request.trainer_id]);
    result={found:true,approved:true,request:{...request,status:'approved',decided_at:decidedAt},planPaidUntil,decidedAt};
  });
  if(result&&result.approved) await trackEvent('plan_paid',{trainerId:result.request.trainer_id,plan:result.request.plan,amountCents:result.request.amount_cents});
  return result;
}
async function refundTrainerRequest(requestId){
  const decidedAt=nowIso(); let result=null;
  await withTransaction(async(tx)=>{
    const request=await tx.get('SELECT * FROM subscription_requests WHERE id=$1',[requestId]);
    if(!request){result={found:false};return;}
    if(request.status==='refunded'){result={found:true,alreadyRefunded:true,request};return;}
    if(request.status!=='approved'){result={found:true,conflict:true,request};return;}
    const upd=await tx.run("UPDATE subscription_requests SET status='refunded',decided_at=$1 WHERE id=$2 AND status='approved'",[decidedAt,request.id]);
    if(!upd.changes){result={found:true,alreadyRefunded:true,request};return;}
    const trainer=await tx.get('SELECT * FROM trainers WHERE id=$1',[request.trainer_id]);
    if(trainer&&trainer.plan_paid_until){
      const reduced=new Date(trainer.plan_paid_until).getTime()-30*86400000;
      await tx.run('UPDATE trainers SET plan_paid_until=$1 WHERE id=$2',[reduced>Date.now()?new Date(reduced).toISOString():null,request.trainer_id]);
    }
    result={found:true,refunded:true,request,decidedAt};
  });
  return result;
}
// POST /api/subscription/checkout {plan} — Mercado Pago do personal.
router.post('/subscription/checkout', requireAuth, requireTrainer, async (req,res,next)=>{
  try{
    const plan=(req.body||{}).plan;
    if(!plan||!PLANS[plan]) return bad(res,400,'VALIDATION','Plano inválido. Use "essencial", "pro" ou "academia".');
    const created=await createTrainerRequest(req.auth.user,plan);
    if(created.conflict) return bad(res,409,'PENDING_EXISTS','Você já tem outro plano aguardando pagamento.');
    const request=created.request;
    const reusable=await get(`SELECT * FROM trainer_mercado_pago_payments WHERE request_id=$1 AND status IN ('created','pending','in_process') AND checkout_url IS NOT NULL ORDER BY created_at DESC`,[request.id]);
    if(reusable) return res.json({request:trainerRequestPublic(request),checkoutUrl:reusable.checkout_url,provider:'mercado_pago'});
    if(!mercadoPago.isConfigured()){
      const waiting=await get(`SELECT * FROM trainer_mercado_pago_payments WHERE request_id=$1 AND status IN ('awaiting_link','created','pending','in_process') ORDER BY created_at DESC`,[request.id]);
      if(!waiting){
        const externalReference=`tt-trainer-request-${request.id}-${crypto.randomUUID()}`; const now=nowIso();
        await run(`INSERT INTO trainer_mercado_pago_payments (request_id,trainer_id,external_reference,status,amount_cents,created_at,updated_at) VALUES ($1,$2,$3,'awaiting_link',$4,$5,$6)`,[request.id,req.auth.user.id,externalReference,request.amount_cents,now,now]);
      }
      return res.status(202).json({request:trainerRequestPublic(request),checkoutUrl:null,checkoutPending:true,provider:'mercado_pago',message:'Pedido criado. O link de pagamento aparece nesta tela em até cerca de 10 minutos.'});
    }
    const externalReference=`tt-trainer-request-${request.id}-${crypto.randomUUID()}`; const now=nowIso();
    const inserted=await run(`INSERT INTO trainer_mercado_pago_payments (request_id,trainer_id,external_reference,status,amount_cents,created_at,updated_at) VALUES ($1,$2,$3,'created',$4,$5,$6) RETURNING id`,[request.id,req.auth.user.id,externalReference,request.amount_cents,now,now]);
    let preference;
    try{preference=await mercadoPago.createPreference({request,trainer:req.auth.user,externalReference,baseUrl:mercadoPago.publicBaseUrl(req)});}
    catch(_){await run("UPDATE trainer_mercado_pago_payments SET status='failed',updated_at=$1 WHERE id=$2",[nowIso(),inserted.lastID]);return bad(res,502,'MP_API_ERROR','Não consegui abrir o pagamento agora. Tente de novo ou use o Pix manual.');}
    const checkoutUrl=preference.init_point||preference.sandbox_init_point||null;
    if(!checkoutUrl){await run("UPDATE trainer_mercado_pago_payments SET status='failed',updated_at=$1 WHERE id=$2",[nowIso(),inserted.lastID]);return bad(res,502,'MP_API_ERROR','O Mercado Pago não devolveu o link de pagamento. Use o Pix manual.');}
    await run(`UPDATE trainer_mercado_pago_payments SET preference_id=$1,checkout_url=$2,updated_at=$3 WHERE id=$4`,[preference.id?String(preference.id):null,checkoutUrl,nowIso(),inserted.lastID]);
    return res.status(201).json({request:trainerRequestPublic(request),checkoutUrl,provider:'mercado_pago'});
  }catch(err){return next(err);}
});

// ------------------------------------------------- plano do aluno e ficha avulsa
// Mesmo fluxo manual da assinatura do personal: o aluno pede a liberação,
// paga via Pix fora do app (chave do dono em /api/config) e o dono libera
// no Painel do dono. A ficha avulsa também pode ser registrada pelo
// personal que vendeu (Felipe é o primeiro canal), mas quem libera o
// crédito é sempre o dono após confirmar o Pix — assim ninguém gera
// crédito grátis e a divisão 70/30 fica registrada para o repasse.

async function createStudentRequest(student, kind) {
  const amountCents = kind === 'plano' ? STUDENT_PLAN.priceCents : FICHA_AVULSA.priceCents;
  // Um pedido pendente por aluno, de qualquer tipo: a tela do aluno mostra
  // um único pagamento pendente (chave Pix + valor). Com dois pedidos
  // (plano + avulsa) o mais antigo ficava invisível para o aluno, que
  // podia pagar o valor errado ou achar que o pedido sumiu.
  const existing = await get(
    `SELECT * FROM student_subscription_requests
     WHERE student_id = $1 AND status = 'pending' ORDER BY created_at DESC`,
    [student.id]
  );
  if (existing) return { conflict: true, request: existing };
  const inserted = await run(
    `INSERT INTO student_subscription_requests
       (student_id, trainer_id, kind, amount_cents, status, created_at, decided_at)
     VALUES ($1,$2,$3,$4,'pending',$5,NULL) RETURNING id`,
    [student.id, student.trainer_id, kind, amountCents, nowIso()]
  );
  if (kind === 'ficha_avulsa') {
    const split = fichaAvulsaSplit(amountCents);
    await run(
      `INSERT INTO ficha_sales
         (student_id, trainer_id, request_id, amount_cents, trainer_share_cents,
          platform_share_cents, status, created_at, decided_at)
       VALUES ($1,$2,$3,$4,$5,$6,'pending',$7,NULL)`,
      [
        student.id,
        student.trainer_id,
        inserted.lastID,
        split.amountCents,
        split.trainerShareCents,
        split.platformShareCents,
        nowIso(),
      ]
    );
  }
  const row = await get('SELECT * FROM student_subscription_requests WHERE id = $1', [inserted.lastID]);
  return { request: row };
}

function studentRequestPublic(r) {
  return {
    id: r.id,
    studentId: r.student_id,
    trainerId: r.trainer_id,
    kind: r.kind,
    amountCents: r.amount_cents,
    status: r.status,
    createdAt: r.created_at,
  };
}

// Aprova um pedido do aluno uma única vez, venha a confirmação do dono
// (Pix manual) ou do Mercado Pago (webhook consultado na API). A troca
// pending -> approved é condicional: aviso repetido não soma 30 dias nem
// credita ficha de novo.
async function approveStudentRequest(requestId) {
  const decidedAt = nowIso();
  let result = null;
  await withTransaction(async (tx) => {
    const request = await tx.get(
      'SELECT * FROM student_subscription_requests WHERE id = $1',
      [requestId]
    );
    if (!request) {
      result = { found: false };
      return;
    }
    if (request.status === 'approved') {
      result = { found: true, alreadyApproved: true, request };
      return;
    }
    if (request.status !== 'pending') {
      result = { found: true, conflict: true, request };
      return;
    }
    const updated = await tx.run(
      "UPDATE student_subscription_requests SET status = 'approved', decided_at = $1 WHERE id = $2 AND status = 'pending'",
      [decidedAt, request.id]
    );
    if (!updated.changes) {
      result = { found: true, alreadyApproved: true, request };
      return;
    }
    const student = await tx.get('SELECT * FROM students WHERE id = $1', [request.student_id]);
    let planPaidUntil = student ? student.plan_paid_until || null : null;
    if (request.kind === 'plano') {
      const base =
        student && student.plan_paid_until && new Date(student.plan_paid_until) > new Date()
          ? new Date(student.plan_paid_until).getTime()
          : Date.now();
      planPaidUntil = new Date(base + 30 * 86400000).toISOString();
      await tx.run('UPDATE students SET plan_paid_until = $1 WHERE id = $2', [
        planPaidUntil,
        request.student_id,
      ]);
    } else {
      await tx.run(
        `INSERT INTO ficha_credits (student_id, trainer_id, source, status, created_at, request_id)
         VALUES ($1,$2,'avulsa','available',$3,$4)`,
        [request.student_id, request.trainer_id, decidedAt, request.id]
      );
      await tx.run(
        "UPDATE ficha_sales SET status = 'approved', decided_at = $1 WHERE request_id = $2",
        [decidedAt, request.id]
      );
    }
    result = {
      found: true,
      approved: true,
      request: { ...request, status: 'approved', decided_at: decidedAt },
      student,
      planPaidUntil,
      decidedAt,
    };
  });
  if (result && result.approved) {
    await trackEvent('ficha_sold', {
      trainerId: result.request.trainer_id,
      plan: result.request.kind,
      amountCents: result.request.kind === 'plano'
        ? STUDENT_PLAN.priceCents
        : fichaAvulsaSplit(FICHA_AVULSA.priceCents).platformShareCents,
    });
  }
  return result;
}

// Estorno/contestação depois da aprovação: tira o benefício daquele pedido.
// Plano perde 30 dias; ficha ainda disponível é retirada. Se a ficha já foi
// usada, a venda fica marcada como estornada para o dono tratar o repasse.
async function refundStudentRequest(requestId) {
  const decidedAt = nowIso();
  let result = null;
  await withTransaction(async (tx) => {
    const request = await tx.get(
      'SELECT * FROM student_subscription_requests WHERE id = $1',
      [requestId]
    );
    if (!request) {
      result = { found: false };
      return;
    }
    if (request.status === 'refunded') {
      result = { found: true, alreadyRefunded: true, request };
      return;
    }
    if (request.status !== 'approved') {
      result = { found: true, conflict: true, request };
      return;
    }
    const updated = await tx.run(
      "UPDATE student_subscription_requests SET status = 'refunded', decided_at = $1 WHERE id = $2 AND status = 'approved'",
      [decidedAt, request.id]
    );
    if (!updated.changes) {
      result = { found: true, alreadyRefunded: true, request };
      return;
    }
    if (request.kind === 'plano') {
      const student = await tx.get('SELECT * FROM students WHERE id = $1', [request.student_id]);
      if (student && student.plan_paid_until) {
        const reduced = new Date(student.plan_paid_until).getTime() - 30 * 86400000;
        const planPaidUntil = reduced > Date.now() ? new Date(reduced).toISOString() : null;
        await tx.run('UPDATE students SET plan_paid_until = $1 WHERE id = $2', [
          planPaidUntil,
          request.student_id,
        ]);
      }
    } else {
      await tx.run(
        "UPDATE ficha_credits SET status = 'revoked' WHERE request_id = $1 AND status = 'available'",
        [request.id]
      );
      await tx.run(
        "UPDATE ficha_sales SET status = 'refunded', decided_at = $1 WHERE request_id = $2",
        [decidedAt, request.id]
      );
    }
    result = { found: true, refunded: true, request, decidedAt };
  });
  return result;
}


// Processa um pagamento já consultado na API do Mercado Pago. Nunca confia
// no corpo do webhook nem no retorno do navegador: valor, moeda e pedido
// precisam bater com a tentativa guardada no banco.
async function processMercadoPagoPayment(payment) {
  if (!payment || !payment.id || !payment.external_reference) {
    return { ignored: true, reason: 'missing_reference' };
  }
  let attempt = await get(
    'SELECT * FROM mercado_pago_payments WHERE external_reference = $1',
    [String(payment.external_reference)]
  );
  let attemptTable = 'mercado_pago_payments';
  if (!attempt) {
    attempt = await get(
      'SELECT * FROM trainer_mercado_pago_payments WHERE external_reference = $1',
      [String(payment.external_reference)]);
    attemptTable = 'trainer_mercado_pago_payments';
  }
  if (!attempt) return { ignored: true, reason: 'unknown_reference' };
  const amounts = mercadoPago.paymentAmounts(payment);
  const status = String(payment.status || 'unknown');
  const now = nowIso();
  await run(
    `UPDATE ${attemptTable}
     SET payment_id = $1, status = $2, fee_cents = $3, net_cents = $4,
         method = $5, updated_at = $6, card_token = NULL,
         status_detail = $7,
         approved_at = CASE WHEN $8 = 'approved' AND approved_at IS NULL THEN $9 ELSE approved_at END
     WHERE id = $10`,
    [
      String(payment.id),
      status,
      amounts.feeCents,
      amounts.netCents,
      mercadoPago.paymentMethod(payment),
      now,
      payment.status_detail ? String(payment.status_detail) : null,
      status,
      now,
      attempt.id,
    ]
  );
  if (payment.currency_id && payment.currency_id !== 'BRL') {
    return { ignored: true, reason: 'currency', attemptId: attempt.id };
  }
  if (amounts.grossCents !== Number(attempt.amount_cents)) {
    return { ignored: true, reason: 'amount', attemptId: attempt.id };
  }
  if (status === 'approved') {
    const approval = attemptTable === 'trainer_mercado_pago_payments' ? await approveTrainerRequest(attempt.request_id) : await approveStudentRequest(attempt.request_id);
    return { processed: true, status, attemptId: attempt.id, approval };
  }
  if (['refunded', 'charged_back', 'cancelled'].includes(status)) {
    const refund = attemptTable === 'trainer_mercado_pago_payments' ? await refundTrainerRequest(attempt.request_id) : await refundStudentRequest(attempt.request_id);
    return { processed: true, status, attemptId: attempt.id, refund };
  }
  if (status === 'rejected' && attemptTable === 'mercado_pago_payments') {
    await failRenewalConsentForRequest(attempt.request_id);
  }
  // pending/in_process/rejected: pedido continua pendente para nova
  // tentativa ou Pix manual. Recusado nunca libera.
  return { processed: true, status, attemptId: attempt.id };
}

// Reconciliação ao voltar do checkout: se o webhook atrasar (Render
// dormindo), o TT consulta os pagamentos conhecidos do aluno na API.
async function reconcileStudentMercadoPago(studentId) {
  if (!mercadoPago.isConfigured()) return { checked: 0 };
  const attempts = await query(
    `SELECT * FROM mercado_pago_payments
     WHERE student_id = $1 AND payment_id IS NOT NULL
       AND status IN ('created','pending','in_process','approved')
     ORDER BY created_at DESC LIMIT 5`,
    [studentId]
  );
  let checked = 0;
  for (const attempt of attempts) {
    try {
      const payment = await mercadoPago.getPayment(attempt.payment_id);
      await processMercadoPagoPayment(payment);
      checked += 1;
    } catch (_) { /* webhook continua sendo a fonte principal */ }
  }
  return { checked };
}

// GET /api/student/subscription — situação do plano e das fichas do aluno.
router.get('/student/subscription', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType !== 'student') {
      return bad(res, 403, 'FORBIDDEN', 'Apenas o aluno vê a própria assinatura.');
    }
    const student = req.auth.user;
    const ficha = await studentFichaStatus(student);
    const pendingCheckout = ficha.pendingRequest ? await get(
      `SELECT * FROM mercado_pago_payments
       WHERE request_id = $1 ORDER BY created_at DESC`, [ficha.pendingRequest.id]) : null;
    const savedCards = await savedCardsFor('student', student.id);
    const renewalSub = await latestRenewal(student.id);
    return res.json({
      ...ficha,
      renewal: renewalPublic(renewalSub),
      paymentHistory: await studentPaymentHistory(student.id),
      pendingCheckout: pendingCheckout ? { status: pendingCheckout.status, checkoutUrl: pendingCheckout.checkout_url || null } : null,
      pendingPayment: attemptPublic(pendingCheckout),
      savedCards,
      mercadoPagoEnabled: mercadoPagoEnabled(),
      mercadoPagoPublicKey: mercadoPago.publicKey() || null,
      studentPlan: {
        priceCents: STUDENT_PLAN.priceCents,
        priceLabel: STUDENT_PLAN.priceLabel,
        features: STUDENT_PLAN.features,
      },
      fichaAvulsa: {
        priceCents: FICHA_AVULSA.priceCents,
        priceLabel: FICHA_AVULSA.priceLabel,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/student/subscription/request {kind: 'plano'|'ficha_avulsa'}
router.post('/student/subscription/request', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType !== 'student') {
      return bad(res, 403, 'FORBIDDEN', 'Apenas o aluno pede a própria assinatura.');
    }
    if (!req.auth.user.cpf) {
      return bad(res, 403, 'CPF_REQUIRED', 'Complete seu CPF para assinar ou comprar ficha. Usamos o CPF só para identificar sua conta (uma conta por CPF).');
    }
    const kind = (req.body || {}).kind;
    if (kind !== 'plano' && kind !== 'ficha_avulsa') {
      return bad(res, 400, 'VALIDATION', 'Tipo inválido. Use "plano" ou "ficha_avulsa".');
    }
    const { request, conflict } = await createStudentRequest(req.auth.user, kind);
    if (conflict) {
      return bad(res, 409, 'PENDING_EXISTS', 'Você já tem um pedido aguardando liberação.');
    }
    return res.status(201).json(studentRequestPublic(request));
  } catch (err) {
    return next(err);
  }
});

// POST /api/student/subscription/checkout {kind} — cria/reaproveita o
// pedido pendente e abre o Checkout Pro (Pix ou cartão na tela segura do
// Mercado Pago). Sem chave configurada, responde 503 e o Pix manual segue.
router.post('/student/subscription/checkout', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType !== 'student') {
      return bad(res, 403, 'FORBIDDEN', 'Apenas o aluno paga a própria assinatura.');
    }
    if (!req.auth.user.cpf) {
      return bad(res, 403, 'CPF_REQUIRED', 'Complete seu CPF para assinar ou comprar ficha. Usamos o CPF só para identificar sua conta (uma conta por CPF).');
    }
    const kind = (req.body || {}).kind;
    if (kind !== 'plano' && kind !== 'ficha_avulsa') {
      return bad(res, 400, 'VALIDATION', 'Tipo inválido. Use "plano" ou "ficha_avulsa".');
    }
    const created = await createStudentRequest(req.auth.user, kind);
    const request = created.request;
    if (!request || request.kind !== kind) {
      return bad(res, 409, 'PENDING_EXISTS', 'Você já tem outro pedido aguardando pagamento.');
    }
    const reusable = await get(
      `SELECT * FROM mercado_pago_payments
       WHERE request_id = $1 AND status IN ('created','pending','in_process')
         AND checkout_url IS NOT NULL
       ORDER BY created_at DESC`,
      [request.id]
    );
    if (reusable) {
      return res.json({
        request: studentRequestPublic(request),
        checkoutUrl: reusable.checkout_url,
        provider: 'mercado_pago',
      });
    }
    if (!mercadoPago.isConfigured()) {
      // Modo Muse: pedido fica aguardando a próxima rodada criar o link
      // com a chave guardada no cofre. Nenhuma chave mora no Render.
      const waiting = await get(
        `SELECT * FROM mercado_pago_payments WHERE request_id = $1
           AND status IN ('awaiting_link','created','pending','in_process')
         ORDER BY created_at DESC`, [request.id]);
      if (!waiting) {
        const externalReference = `tt-student-request-${request.id}-${crypto.randomUUID()}`;
        const now = nowIso();
        await run(
          `INSERT INTO mercado_pago_payments
             (request_id, student_id, external_reference, status, amount_cents, created_at, updated_at)
           VALUES ($1,$2,$3,'awaiting_link',$4,$5,$6)`,
          [request.id, req.auth.user.id, externalReference, request.amount_cents, now, now]);
      }
      return res.status(202).json({
        request: studentRequestPublic(request), checkoutUrl: null,
        checkoutPending: true, provider: 'mercado_pago',
        message: 'Pedido criado. O link de pagamento aparece nesta tela em até cerca de 10 minutos.',
      });
    }
    const externalReference = `tt-student-request-${request.id}-${crypto.randomUUID()}`;
    const now = nowIso();
    const inserted = await run(
      `INSERT INTO mercado_pago_payments
         (request_id, student_id, external_reference, status, amount_cents, created_at, updated_at)
       VALUES ($1,$2,$3,'created',$4,$5,$6) RETURNING id`,
      [request.id, req.auth.user.id, externalReference, request.amount_cents, now, now]
    );
    let preference;
    try {
      preference = await mercadoPago.createPreference({
        request,
        student: req.auth.user,
        externalReference,
        baseUrl: mercadoPago.publicBaseUrl(req),
      });
    } catch (err) {
      await run(
        "UPDATE mercado_pago_payments SET status = 'failed', updated_at = $1 WHERE id = $2",
        [nowIso(), inserted.lastID]
      );
      return bad(res, 502, 'MP_API_ERROR', 'Não consegui abrir o pagamento agora. Tente de novo ou use o Pix manual.');
    }
    const checkoutUrl = preference.init_point || preference.sandbox_init_point || null;
    if (!checkoutUrl) {
      await run(
        "UPDATE mercado_pago_payments SET status = 'failed', updated_at = $1 WHERE id = $2",
        [nowIso(), inserted.lastID]
      );
      return bad(res, 502, 'MP_API_ERROR', 'O Mercado Pago não devolveu o link de pagamento. Use o Pix manual.');
    }
    await run(
      `UPDATE mercado_pago_payments
       SET preference_id = $1, checkout_url = $2, updated_at = $3 WHERE id = $4`,
      [preference.id ? String(preference.id) : null, checkoutUrl, nowIso(), inserted.lastID]
    );
    return res.status(201).json({
      request: studentRequestPublic(request),
      checkoutUrl,
      provider: 'mercado_pago',
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/student/subscription/payment-status — ao voltar do Mercado
// Pago, confere na API (não confia no retorno) e devolve a situação atual.
router.post('/student/subscription/payment-status', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType !== 'student') {
      return bad(res, 403, 'FORBIDDEN', 'Apenas o aluno vê o próprio pagamento.');
    }
    await reconcileStudentMercadoPago(req.auth.user.id);
    const student = await get('SELECT * FROM students WHERE id = $1', [req.auth.user.id]);
    const ficha = await studentFichaStatus(student || req.auth.user);
    const lastPayment = await get(
      `SELECT status, method, amount_cents, fee_cents, net_cents, approved_at
       FROM mercado_pago_payments WHERE student_id = $1 ORDER BY created_at DESC`,
      [req.auth.user.id]
    );
    return res.json({
      ...ficha,
      mercadoPagoEnabled: mercadoPagoEnabled(),
      lastPayment: lastPayment
        ? {
            status: lastPayment.status,
            method: lastPayment.method,
            amountCents: lastPayment.amount_cents,
            feeCents: lastPayment.fee_cents,
            netCents: lastPayment.net_cents,
            approvedAt: lastPayment.approved_at,
          }
        : null,
    });
  } catch (err) {
    return next(err);
  }
});


// ------------------------------------------------ pagamento dentro do app
// Igual aos concorrentes: a pessoa paga sem sair do TT. Pix mostra QR Code
// e copia-e-cola na própria tela; cartão pode ficar salvo (tokenizado pelo
// MercadoPago.js no navegador, número nunca passa pelo servidor) para a
// pessoa pagar a mensalidade quando quiser, confirmando o código de
// segurança. NÃO há cobrança automática/recorrente.
// Quem chama o Mercado Pago: o servidor, se o Access Token estiver no
// Render; senão a rodada da Muse com a chave do cofre (até ~10 minutos).

function attemptPublic(row) {
  if (!row) return null;
  return {
    status: row.status,
    payMethod: row.pay_method || null,
    pixQrCode: row.pix_qr_code || null,
    pixQrBase64: row.pix_qr_base64 || null,
    pixExpiresAt: row.pix_expires_at || null,
    cardLast4: row.card_last4 || null,
    cardBrand: row.card_brand || null,
    statusDetail: row.status_detail || null,
    checkoutUrl: row.checkout_url || null,
  };
}

function savedCardPublic(row) {
  return {
    id: row.id, cardId: row.card_id, last4: row.last4 || null,
    brand: row.brand || null, expMonth: row.exp_month || null,
    expYear: row.exp_year || null,
  };
}

async function savedCardsFor(userType, userId) {
  const rows = await query(
    `SELECT * FROM mp_saved_cards WHERE user_type = $1 AND user_id = $2
     ORDER BY created_at DESC`, [userType, userId]);
  return rows.map(savedCardPublic);
}

function cleanCardMeta(body) {
  const last4 = String((body && body.cardLast4) || '').replace(/\D/g, '').slice(-4);
  const brand = String((body && body.cardBrand) || '').slice(0, 30) || null;
  return { cardLast4: last4.length === 4 ? last4 : null, cardBrand: brand };
}

async function createTransparentAttempt({ table, ownerColumn, ownerId, request, method, body, payer }) {
  if (method === 'pix') {
    const live = await get(
      `SELECT * FROM ${table} WHERE request_id = $1 AND pay_method = 'pix'
         AND status IN ('pending','in_process') AND pix_qr_code IS NOT NULL
       ORDER BY created_at DESC`, [request.id]);
    if (live && (!live.pix_expires_at || new Date(live.pix_expires_at) > new Date())) {
      return { attempt: live, reused: true };
    }
    const waiting = await get(
      `SELECT * FROM ${table} WHERE request_id = $1 AND pay_method = 'pix'
         AND status = 'awaiting_transparent' ORDER BY created_at DESC`, [request.id]);
    if (waiting) return { attempt: waiting, reused: true };
  }
  const externalReference = `tt-${table === 'trainer_mercado_pago_payments' ? 'trainer' : 'student'}-request-${request.id}-${crypto.randomUUID()}`;
  const now = nowIso();
  const meta = cleanCardMeta(body);
  const inserted = await run(
    `INSERT INTO ${table}
       (request_id, ${ownerColumn}, external_reference, status, amount_cents,
        pay_method, card_token, payer_email, payer_name, payer_cpf,
        card_last4, card_brand, payment_method_id, issuer_id,
        save_card, customer_id, saved_card_id, created_at, updated_at)
     VALUES ($1,$2,$3,'awaiting_transparent',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
     RETURNING id`,
    [request.id, ownerId, externalReference, request.amount_cents, method,
     method === 'card' ? String(body.cardToken || '') : null,
     payer.email, payer.name || null, payer.cpf || null,
     meta.cardLast4, meta.cardBrand,
     body.paymentMethodId ? String(body.paymentMethodId).slice(0, 40) : null,
     body.issuerId ? String(body.issuerId).slice(0, 40) : null,
     body.saveCard === true || body.savedCardId ? 1 : 0,
     body.customerId ? String(body.customerId).slice(0, 80) : null,
     body.savedCardId ? String(body.savedCardId).slice(0, 80) : null,
     now, now]);
  const attempt = await get(`SELECT * FROM ${table} WHERE id = $1`, [inserted.lastID]);
  return { attempt, reused: false };
}

async function attachPixData(table, externalReference, payment) {
  const td = (payment.point_of_interaction && payment.point_of_interaction.transaction_data) || {};
  await run(
    `UPDATE ${table} SET payment_id = $1, status = $2, pix_qr_code = $3,
       pix_qr_base64 = $4, pix_expires_at = $5, method = 'pix', updated_at = $6
     WHERE external_reference = $7`,
    [payment.id ? String(payment.id) : null, String(payment.status || 'pending'),
     td.qr_code || null, td.qr_code_base64 || null,
     payment.date_of_expiration || null, nowIso(), externalReference]);
}

async function chargeTransparentDirect({ table, attempt, request, payer, req }) {
  if (!mercadoPago.canChargeDirect()) return null;
  const baseUrl = mercadoPago.publicBaseUrl(req);
  try {
    if (attempt.pay_method === 'pix') {
      const payment = await mercadoPago.createPayment(
        mercadoPago.buildPixPayment({ request, payer, externalReference: attempt.external_reference, baseUrl }),
        { idempotencyKey: attempt.external_reference });
      await attachPixData(table, attempt.external_reference, payment);
      return { charged: true, status: payment.status };
    }
    // Cartão: cobrança única desta mensalidade/ficha. Se a pessoa pediu
    // para salvar (ou pagou com cartão salvo), liga o pagamento ao
    // customer do Mercado Pago e o cartão fica salvo para a próxima vez.
    let customerId = attempt.customer_id || null;
    if (!customerId && Number(attempt.save_card)) {
      const customer = await mercadoPago.ensureCustomer(payer);
      customerId = customer && customer.id ? String(customer.id) : null;
      if (customerId) {
        await run(`UPDATE ${table} SET customer_id = $1 WHERE id = $2`, [customerId, attempt.id]);
      }
    }
    const payment = await mercadoPago.createPayment(
      mercadoPago.buildCardPayment({ request, payer, externalReference: attempt.external_reference, baseUrl,
        cardToken: attempt.card_token, paymentMethodId: attempt.payment_method_id,
        issuerId: attempt.issuer_id, customerId }),
      { idempotencyKey: attempt.external_reference });
    await run(`UPDATE ${table} SET card_token = NULL WHERE id = $1`, [attempt.id]);
    await processMercadoPagoPayment(payment);
    if (customerId) {
      const cards = await mercadoPago.listCustomerCards(customerId).catch(() => []);
      const owner = table === 'trainer_mercado_pago_payments'
        ? { userType: 'trainer', userId: attempt.trainer_id }
        : { userType: 'student', userId: attempt.student_id };
      for (const card of cards) await upsertSavedCard(owner.userType, owner.userId, customerId, card);
    }
    return { charged: true, status: payment.status };
  } catch (err) {
    await run(`UPDATE ${table} SET status = 'failed', status_detail = $1, card_token = NULL, updated_at = $2 WHERE id = $3`,
      [err.mpMessage || 'mp_error', nowIso(), attempt.id]);
    return { charged: false, error: err.mpMessage || 'mp_error' };
  }
}

async function upsertSavedCard(userType, userId, customerId, card) {
  if (!card || !card.id) return;
  const now = nowIso();
  const brand = (card.payment_method && (card.payment_method.id || card.payment_method.name)) || null;
  const existing = await get(
    'SELECT id FROM mp_saved_cards WHERE user_type = $1 AND user_id = $2 AND card_id = $3',
    [userType, userId, String(card.id)]);
  if (existing) {
    await run(`UPDATE mp_saved_cards SET customer_id = $1, last4 = $2, brand = $3,
      exp_month = $4, exp_year = $5, updated_at = $6 WHERE id = $7`,
      [String(customerId), card.last_four_digits || null, brand,
       card.expiration_month || null, card.expiration_year || null, now, existing.id]);
  } else {
    await run(`INSERT INTO mp_saved_cards
      (user_type, user_id, customer_id, card_id, last4, brand, exp_month, exp_year, created_at, updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [userType, userId, String(customerId), String(card.id), card.last_four_digits || null,
       brand, card.expiration_month || null, card.expiration_year || null, now, now]);
  }
}

function validatePayBody(body) {
  const method = body && body.method;
  if (method !== 'pix' && method !== 'card') return 'Escolha Pix ou cartão.';
  if (method === 'card' && !String(body.cardToken || '').trim()) {
    return 'Preencha os dados do cartão para continuar.';
  }
  return null;
}

// ------------------------------------------------ renovação automática
// OPCIONAL, só do Plano do Aluno (R$ 29,90 a cada 30 dias), ordem do
// Flavio em 2026-12-27. O aluno escolhe na hora de pagar com cartão:
// "Renovar todo mês no meu cartão" ou "Pagar só este mês". Sem escolha
// explícita, nada renova. A assinatura (preapproval) no Mercado Pago é
// criada/cancelada/conferida pela rodada da Muse com a chave do cofre
// (ou pelo servidor, se o Access Token estiver no Render). Sem link de
// pagamento, sem número completo de cartão no TT: só bandeira, últimos 4
// dígitos, aceite com data/hora e token temporário até criar a assinatura.

async function latestRenewal(studentId) {
  return get(
    `SELECT * FROM mp_subscriptions
     WHERE user_type = 'student' AND user_id = $1 AND kind = 'plano'
     ORDER BY created_at DESC, id DESC`,
    [studentId]
  );
}

function renewalPublic(sub) {
  if (!sub) return { mode: 'manual', status: null };
  return {
    mode: renewal.renewalMode(sub),
    status: sub.status,
    amountCents: sub.amount_cents,
    nextChargeAt: sub.next_charge_at || null,
    consentAt: sub.consent_at || null,
    cancelledAt: sub.cancelled_at || null,
    cardBrand: sub.card_brand || null,
    cardLast4: sub.card_last4 || null,
    lastChargeStatus: sub.last_charge_status || null,
    lastChargeAt: sub.last_charge_at || null,
    retryAttempt: Number(sub.retry_attempt || 0),
    nextRetryAt: sub.next_retry_at || null,
    graceUntil: sub.grace_until || null,
  };
}

// Histórico de pagamentos do aluno: pagamentos avulsos/manuais + cobranças
// da renovação automática. Só valor, data e situação — sem dado de cartão
// além de bandeira/últimos 4 quando houver.
async function studentPaymentHistory(studentId) {
  const manual = await query(
    `SELECT mp.status, mp.amount_cents, mp.method, mp.pay_method,
            mp.card_brand, mp.card_last4, mp.approved_at, mp.created_at,
            ssr.kind
     FROM mercado_pago_payments mp
     JOIN student_subscription_requests ssr ON ssr.id = mp.request_id
     WHERE mp.student_id = $1
       AND mp.status IN ('approved','rejected','refunded','charged_back','cancelled')
     ORDER BY mp.created_at DESC LIMIT 20`,
    [studentId]
  ).catch(() => []);
  const charges = await query(
    `SELECT status, amount_cents, debit_date, processed_at, created_at
     FROM mp_renewal_charges WHERE student_id = $1
     ORDER BY created_at DESC LIMIT 20`,
    [studentId]
  ).catch(() => []);
  const items = [
    ...manual.map((m) => ({
      kind: m.kind,
      origin: 'manual',
      status: m.status,
      amountCents: m.amount_cents,
      method: m.pay_method || m.method || null,
      cardBrand: m.card_brand || null,
      cardLast4: m.card_last4 || null,
      date: m.approved_at || m.created_at,
    })),
    ...charges.map((c) => ({
      kind: 'plano',
      origin: 'renovacao_automatica',
      status: c.status,
      amountCents: c.amount_cents,
      method: 'card',
      cardBrand: null,
      cardLast4: null,
      date: c.processed_at || c.debit_date || c.created_at,
    })),
  ];
  items.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  return items.slice(0, 20);
}

// Registra o aceite explícito. Se já existe renovação ativa, não duplica.
// requestId liga o aceite ao pagamento do primeiro mês: a assinatura só é
// criada depois que esse pagamento aprovar. Na reativação (requestId
// null), a primeira cobrança é no vencimento do plano ou na ativação.
async function createRenewalConsent({ student, body, requestId }) {
  const existing = await latestRenewal(student.id);
  if (existing && renewal.isRenewalActive(existing.status)) return existing;
  const meta = cleanCardMeta(body || {});
  const now = nowIso();
  const externalReference = `tt-student-renewal-${student.id}-${crypto.randomUUID()}`;
  const inserted = await run(
    `INSERT INTO mp_subscriptions
       (user_type, user_id, kind, amount_cents, external_reference, status,
        card_last4, card_brand, payer_email, card_token, consent_at,
        request_id, created_at, updated_at)
     VALUES ('student',$1,'plano',$2,$3,'pending_creation',$4,$5,$6,$7,$8,$9,$10,$11)
     RETURNING id`,
    [student.id, renewal.RENEWAL_AMOUNT_CENTS, externalReference,
     meta.cardLast4, meta.cardBrand, student.email,
     String((body || {}).renewalCardToken || ''), now,
     requestId || null, now, now]
  );
  return get('SELECT * FROM mp_subscriptions WHERE id = $1', [inserted.lastID]);
}

// Cria a assinatura no Mercado Pago direto do servidor, quando o Access
// Token está no Render. Sem token no servidor, quem cria é a rodada da
// Muse com a chave do cofre — o aceite fica pending_creation até lá.
async function tryCreateRenewalDirect(sub, req) {
  if (!sub || sub.status !== 'pending_creation' || !sub.card_token) return sub;
  if (!mercadoPago.canChargeDirect()) return sub;
  if (sub.request_id) {
    const request = await get(
      'SELECT status FROM student_subscription_requests WHERE id = $1',
      [sub.request_id]);
    if (!request || request.status !== 'approved') return sub;
  }
  const student = await get('SELECT * FROM students WHERE id = $1', [sub.user_id]);
  const startDate = renewal.firstChargeAt(student && student.plan_paid_until);
  try {
    const preapproval = await mercadoPago.createPreapproval(
      mercadoPago.buildPreapproval({
        request: { kind: 'plano', amount_cents: sub.amount_cents },
        payer: { email: sub.payer_email },
        externalReference: sub.external_reference,
        baseUrl: mercadoPago.publicBaseUrl(req),
        cardToken: sub.card_token,
        startDate,
      }),
      { idempotencyKey: sub.external_reference });
    await run(
      `UPDATE mp_subscriptions
       SET preapproval_id = $1, status = 'active', card_token = NULL,
           next_charge_at = $2, updated_at = $3
       WHERE id = $4 AND status = 'pending_creation'`,
      [preapproval.id ? String(preapproval.id) : null,
       (preapproval.next_payment_date || startDate.toISOString()),
       nowIso(), sub.id]);
  } catch (err) {
    await run(
      `UPDATE mp_subscriptions SET last_charge_status = 'creation_failed',
         updated_at = $1 WHERE id = $2`,
      [nowIso(), sub.id]).catch(() => null);
  }
  return latestRenewal(sub.user_id);
}

// Pagamento do primeiro mês recusado/falho: o aceite morre junto, sem
// criar assinatura e sem guardar token.
async function failRenewalConsentForRequest(requestId) {
  await run(
    `UPDATE mp_subscriptions
     SET status = 'failed', card_token = NULL, updated_at = $1
     WHERE request_id = $2 AND status = 'pending_creation'`,
    [nowIso(), requestId]).catch(() => null);
}

// Cancelamento imediato no TT: vale na hora, o aluno usa até o fim do mês
// já pago e nenhuma cobrança nova nasce. A rodada confirma o cancelamento
// no Mercado Pago (ou o servidor cancela direto, se tiver a chave). Se uma
// cobrança daquele ciclo já tiver sido aprovada antes do cancelamento, o
// mês pago é respeitado e só não há cobrança seguinte.
async function cancelRenewal(student) {
  const sub = await latestRenewal(student.id);
  if (!sub || !renewal.isRenewalActive(sub.status)) return sub;
  const now = nowIso();
  await run(
    `UPDATE mp_subscriptions
     SET status = 'cancelled', cancel_requested = 1, cancelled_at = $1,
         card_token = NULL, updated_at = $2
     WHERE id = $3`,
    [now, now, sub.id]);
  if (sub.preapproval_id && mercadoPago.canChargeDirect()) {
    try {
      await mercadoPago.cancelPreapproval(sub.preapproval_id);
      await run(
        'UPDATE mp_subscriptions SET cancel_requested = 0, updated_at = $1 WHERE id = $2',
        [nowIso(), sub.id]);
    } catch (_) { /* rodada confirma depois */ }
  }
  return latestRenewal(student.id);
}

// Processa uma cobrança da renovação conferida no Mercado Pago pela
// rodada (ordem assinada). Idempotente por authorized_payment_id: repetir
// a conferência nunca soma 30 dias duas vezes nem cobra de novo.
async function processRenewalCharge(cmd) {
  const ref = String(cmd.externalReference || '');
  const sub = await get(
    'SELECT * FROM mp_subscriptions WHERE external_reference = $1', [ref]);
  if (!sub) return { ok: false, reason: 'unknown_subscription' };
  const charge = cmd.charge || {};
  const authorizedId = String(charge.id || '');
  if (!authorizedId) return { ok: false, reason: 'missing_charge' };
  const payment = cmd.payment || null;
  const paymentStatus = payment ? String(payment.status || '') : null;
  const chargeStatus = String(charge.status || 'scheduled');
  const now = nowIso();
  const existing = await get(
    'SELECT * FROM mp_renewal_charges WHERE authorized_payment_id = $1',
    [authorizedId]);
  const amounts = payment ? mercadoPago.paymentAmounts(payment) : {};
  if (!existing) {
    await run(
      `INSERT INTO mp_renewal_charges
         (subscription_id, student_id, authorized_payment_id, payment_id,
          status, amount_cents, fee_cents, net_cents, debit_date,
          retry_attempt, next_retry_at, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [sub.id, sub.user_id, authorizedId,
       payment && payment.id ? String(payment.id) : null,
       paymentStatus || chargeStatus, sub.amount_cents,
       amounts.feeCents != null ? amounts.feeCents : null,
       amounts.netCents != null ? amounts.netCents : null,
       charge.debit_date || null, Number(charge.retry_attempt || 0),
       charge.next_retry_date || null, now, now]);
  } else {
    await run(
      `UPDATE mp_renewal_charges
       SET payment_id = COALESCE($1, payment_id), status = $2,
           fee_cents = COALESCE($3, fee_cents),
           net_cents = COALESCE($4, net_cents),
           retry_attempt = $5, next_retry_at = $6, updated_at = $7
       WHERE id = $8`,
      [payment && payment.id ? String(payment.id) : null,
       paymentStatus || chargeStatus,
       amounts.feeCents != null ? amounts.feeCents : null,
       amounts.netCents != null ? amounts.netCents : null,
       Number(charge.retry_attempt || 0), charge.next_retry_date || null,
       now, existing.id]);
  }
  const row = await get(
    'SELECT * FROM mp_renewal_charges WHERE authorized_payment_id = $1',
    [authorizedId]);
  const student = await get('SELECT * FROM students WHERE id = $1', [sub.user_id]);

  if (paymentStatus === 'approved') {
    if (amounts.grossCents != null && amounts.grossCents !== Number(sub.amount_cents)) {
      return { ok: false, reason: 'amount', externalReference: ref };
    }
    if (row.processed_at) {
      return { ok: true, status: 'approved', alreadyProcessed: true, externalReference: ref };
    }
    const extended = renewal.extendedPaidUntil(student && student.plan_paid_until);
    await withTransaction(async (tx) => {
      const upd = await tx.run(
        `UPDATE mp_renewal_charges SET status = 'approved', processed_at = $1,
           updated_at = $2 WHERE id = $3 AND processed_at IS NULL`,
        [now, now, row.id]);
      if (!upd.changes) return;
      await tx.run(
        'UPDATE students SET plan_paid_until = $1, plan_grace_until = NULL WHERE id = $2',
        [extended.toISOString(), sub.user_id]);
      await tx.run(
        `UPDATE mp_subscriptions
         SET last_charge_status = 'approved', last_charge_at = $1,
             next_charge_at = $2, grace_until = NULL, retry_attempt = 0,
             next_retry_at = NULL,
             status = CASE WHEN status = 'cancelled' THEN 'cancelled' ELSE 'active' END,
             updated_at = $3
         WHERE id = $4`,
        [now, extended.toISOString(), now, sub.id]);
    });
    return { ok: true, status: 'approved', externalReference: ref,
             planPaidUntil: extended.toISOString() };
  }

  if (['refunded', 'charged_back'].includes(paymentStatus) && row.processed_at) {
    const reduced = student && student.plan_paid_until
      ? new Date(new Date(student.plan_paid_until).getTime() - 30 * 86400000)
      : null;
    await withTransaction(async (tx) => {
      await tx.run(
        `UPDATE mp_renewal_charges SET status = $1, processed_at = NULL,
           updated_at = $2 WHERE id = $3`,
        [paymentStatus, now, row.id]);
      await tx.run(
        'UPDATE students SET plan_paid_until = $1 WHERE id = $2',
        [reduced && reduced > new Date() ? reduced.toISOString() : null,
         sub.user_id]);
      await tx.run(
        `UPDATE mp_subscriptions SET last_charge_status = $1, updated_at = $2
         WHERE id = $3`,
        [paymentStatus, now, sub.id]);
    });
    return { ok: true, status: paymentStatus, refunded: true, externalReference: ref };
  }

  // Recusada ou em nova tentativa (recycling): o Mercado Pago tenta de
  // novo sozinho; o aluno ganha 5 dias de graça depois do vencimento.
  if (chargeStatus === 'recycling' || paymentStatus === 'rejected' ||
      chargeStatus === 'processed') {
    const grace = renewal.graceUntil(student && student.plan_paid_until);
    const pastDue = Boolean(grace && grace <= new Date());
    await run(
      'UPDATE students SET plan_grace_until = $1 WHERE id = $2',
      [grace ? grace.toISOString() : null, sub.user_id]).catch(() => null);
    await run(
      `UPDATE mp_subscriptions
       SET last_charge_status = $1, last_charge_at = $2,
           retry_attempt = $3, next_retry_at = $4, grace_until = $5,
           status = CASE WHEN status = 'cancelled' THEN 'cancelled'
                         WHEN $6 THEN 'past_due' ELSE status END,
           updated_at = $7
       WHERE id = $8`,
      [chargeStatus === 'recycling' ? 'recycling' : 'rejected', now,
       Number(charge.retry_attempt || 0), charge.next_retry_date || null,
       grace ? grace.toISOString() : null, pastDue ? 1 : 0, now, sub.id])
      .catch(() => null);
    return { ok: true, status: 'rejected', pastDue, externalReference: ref,
             graceUntil: grace ? grace.toISOString() : null };
  }

  return { ok: true, status: chargeStatus, externalReference: ref };
}

// POST /api/subscription/pay — plano do personal dentro do app, sem link.
router.post('/subscription/pay', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const body = req.body || {};
    if (!body.plan || !PLANS[body.plan]) return bad(res, 400, 'VALIDATION', 'Plano inválido.');
    const invalid = validatePayBody(body);
    if (invalid) return bad(res, 400, 'VALIDATION', invalid);
    const created = await createTrainerRequest(req.auth.user, body.plan);
    if (created.conflict) return bad(res, 409, 'PENDING_EXISTS', 'Você já tem outro plano aguardando pagamento.');
    const request = created.request;
    const payer = { email: req.auth.user.email, name: req.auth.user.name, cpf: req.auth.user.cpf };
    const { attempt } = await createTransparentAttempt({
      table: 'trainer_mercado_pago_payments', ownerColumn: 'trainer_id',
      ownerId: req.auth.user.id, request, method: body.method, body, payer });
    const direct = await chargeTransparentDirect({ table: 'trainer_mercado_pago_payments',
      attempt, request, payer, req });
    const fresh = await get('SELECT * FROM trainer_mercado_pago_payments WHERE id = $1', [attempt.id]);
    return res.status(202).json({
      request: trainerRequestPublic(request),
      payment: attemptPublic(fresh),
      savedCards: await savedCardsFor('trainer', req.auth.user.id),
      message: direct && direct.charged
        ? (body.method === 'pix' ? 'Pix gerado. Pague pelo QR Code ou copia-e-cola aqui na tela.' : 'Pagamento enviado. A confirmação aparece nesta tela.')
        : (body.method === 'pix'
          ? 'Gerando seu Pix aqui dentro do app. Ele aparece nesta tela em até cerca de 10 minutos.'
          : 'Processando seu cartão. A confirmação aparece nesta tela em até cerca de 10 minutos.'),
    });
  } catch (err) { return next(err); }
});

// POST /api/student/subscription/pay — plano/ficha do aluno dentro do app.
router.post('/student/subscription/pay', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType !== 'student') return bad(res, 403, 'FORBIDDEN', 'Apenas o aluno paga a própria assinatura.');
    if (!req.auth.user.cpf) return bad(res, 403, 'CPF_REQUIRED', 'Complete seu CPF para assinar ou comprar ficha.');
    const body = req.body || {};
    if (body.kind !== 'plano' && body.kind !== 'ficha_avulsa') return bad(res, 400, 'VALIDATION', 'Tipo inválido.');
    const invalid = validatePayBody(body);
    if (invalid) return bad(res, 400, 'VALIDATION', invalid);
    // Renovação automática: só com escolha explícita, só no cartão e só
    // no Plano do Aluno. Pix continua manual; ficha avulsa é compra única.
    if (body.autoRenew === true && body.method !== 'card') {
      return bad(res, 400, 'VALIDATION',
        'Renovação automática só funciona no cartão. No Pix, você paga todo mês quando quiser.');
    }
    const renewalInvalid = renewal.validateAutoRenewChoice(body, body.kind);
    if (renewalInvalid) return bad(res, 400, 'VALIDATION', renewalInvalid);
    const created = await createStudentRequest(req.auth.user, body.kind);
    const request = created.request;
    if (!request || request.kind !== body.kind) return bad(res, 409, 'PENDING_EXISTS', 'Você já tem outro pedido aguardando pagamento.');
    const payer = { email: req.auth.user.email, name: req.auth.user.name, cpf: req.auth.user.cpf };
    const { attempt } = await createTransparentAttempt({
      table: 'mercado_pago_payments', ownerColumn: 'student_id',
      ownerId: req.auth.user.id, request, method: body.method, body, payer });
    let renewalSub = null;
    if (body.autoRenew === true) {
      renewalSub = await createRenewalConsent({
        student: req.auth.user, body, requestId: request.id });
    }
    const direct = await chargeTransparentDirect({ table: 'mercado_pago_payments',
      attempt, request, payer, req });
    if (renewalSub) {
      const freshRequest = await get(
        'SELECT status FROM student_subscription_requests WHERE id = $1',
        [request.id]);
      if (freshRequest && freshRequest.status === 'approved') {
        renewalSub = await tryCreateRenewalDirect(renewalSub, req);
      } else if (direct && !direct.charged) {
        await failRenewalConsentForRequest(request.id);
        renewalSub = await latestRenewal(req.auth.user.id);
      }
    }
    const fresh = await get('SELECT * FROM mercado_pago_payments WHERE id = $1', [attempt.id]);
    return res.status(202).json({
      request: studentRequestPublic(request),
      payment: attemptPublic(fresh),
      renewal: renewalPublic(renewalSub || await latestRenewal(req.auth.user.id)),
      savedCards: await savedCardsFor('student', req.auth.user.id),
      message: direct && direct.charged
        ? (body.method === 'pix' ? 'Pix gerado. Pague pelo QR Code ou copia-e-cola aqui na tela.' : 'Pagamento enviado. A confirmação aparece nesta tela.')
        : (body.method === 'pix'
          ? 'Gerando seu Pix aqui dentro do app. Ele aparece nesta tela em até cerca de 10 minutos.'
          : 'Processando seu cartão. A confirmação aparece nesta tela em até cerca de 10 minutos.'),
    });
  } catch (err) { return next(err); }
});

// POST /api/student/subscription/cancel-renewal — botão "Cancelar
// renovação": cancela na hora, sem falar com ninguém. Usa o plano até o
// fim do mês já pago; nenhuma cobrança nova depois.
router.post('/student/subscription/cancel-renewal', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType !== 'student') return bad(res, 403, 'FORBIDDEN', 'Apenas o aluno cancela a própria renovação.');
    const student = await get('SELECT * FROM students WHERE id = $1', [req.auth.user.id]);
    const sub = await cancelRenewal(student || req.auth.user);
    return res.json({
      renewal: renewalPublic(sub),
      planPaidUntil: student ? student.plan_paid_until || null : null,
      message: 'Renovação automática cancelada. Você usa o plano até o fim do mês já pago e não será cobrado de novo.',
    });
  } catch (err) { return next(err); }
});

// POST /api/student/subscription/reactivate-renewal {cardToken, savedCardId,
// cardBrand, cardLast4} — botão "Voltar a renovar automaticamente": novo
// aceite explícito, confirmando o código de segurança do cartão salvo.
router.post('/student/subscription/reactivate-renewal', requireAuth, async (req, res, next) => {
  try {
    if (req.auth.userType !== 'student') return bad(res, 403, 'FORBIDDEN', 'Apenas o aluno ativa a própria renovação.');
    if (!req.auth.user.cpf) return bad(res, 403, 'CPF_REQUIRED', 'Complete seu CPF para ativar a renovação automática.');
    const body = req.body || {};
    if (!String(body.cardToken || '').trim()) {
      return bad(res, 400, 'VALIDATION', 'Confirme o código de segurança do cartão para voltar a renovar automaticamente.');
    }
    const existing = await latestRenewal(req.auth.user.id);
    if (existing && renewal.isRenewalActive(existing.status)) {
      return bad(res, 409, 'RENEWAL_ACTIVE', 'Sua renovação automática já está ativa.');
    }
    let sub = await createRenewalConsent({
      student: req.auth.user,
      body: { ...body, renewalCardToken: body.cardToken },
      requestId: null,
    });
    sub = await tryCreateRenewalDirect(sub, req);
    const student = await get('SELECT * FROM students WHERE id = $1', [req.auth.user.id]);
    const firstCharge = renewal.firstChargeAt(student && student.plan_paid_until);
    return res.status(202).json({
      renewal: renewalPublic(sub),
      nextChargeAt: firstCharge.toISOString(),
      message: 'Renovação automática ativada: R$ 29,90 a cada 30 dias no seu cartão. Você pode cancelar quando quiser nesta tela.',
    });
  } catch (err) { return next(err); }
});

// POST /api/subscription/remove-card {cardId} — apaga o cartão salvo.
// Sem cobrança automática, remover só tira o atalho da próxima mensalidade.
router.post('/subscription/remove-card', requireAuth, async (req, res, next) => {
  try {
    const userType = req.auth.userType === 'student' ? 'student' : 'trainer';
    const cardId = String((req.body || {}).cardId || '');
    const row = await get(
      'SELECT * FROM mp_saved_cards WHERE user_type = $1 AND user_id = $2 AND card_id = $3',
      [userType, req.auth.user.id, cardId]);
    if (!row) return bad(res, 404, 'NOT_FOUND', 'Cartão salvo não encontrado.');
    if (mercadoPago.canChargeDirect()) {
      await mercadoPago.deleteCustomerCard(row.customer_id, row.card_id).catch(() => null);
    }
    await run('DELETE FROM mp_saved_cards WHERE id = $1', [row.id]);
    return res.json({ savedCards: await savedCardsFor(userType, req.auth.user.id),
      message: 'Cartão removido.' });
  } catch (err) { return next(err); }
});

// POST /api/muse/payments/sync — rodada da Muse, ordem assinada Ed25519.
// Comandos: attach_checkout e process_payment. Responde tentativas a
// conferir, sem dado pessoal. Nonce único evita repetir uma ordem capturada.
router.post('/muse/payments/sync', async (req, res, next) => {
  try {
    const { payload, signature } = req.body || {};
    if (!musePayments.verifySignedPayload(payload, signature)) {
      return bad(res, 401, 'INVALID_SIGNATURE', 'Assinatura inválida.');
    }
    try {
      await run('INSERT INTO muse_payment_nonces (nonce, created_at) VALUES ($1,$2)',
        [String(payload.nonce), nowIso()]);
    } catch (_) { return bad(res, 409, 'NONCE_REUSED', 'Ordem já usada.'); }
    const results = [];
    for (const cmd of payload.commands.slice(0, 50)) {
      if (cmd.type === 'attach_checkout') {
        const url = String(cmd.checkoutUrl || '');
        if (!/^https:\/\/(www\.)?mercadopago\.com(\.br)?\//.test(url)) {
          results.push({ type: cmd.type, ok: false, reason: 'url' }); continue;
        }
        let upd = await run(
          `UPDATE mercado_pago_payments SET preference_id=$1, checkout_url=$2,
             status='created', updated_at=$3
           WHERE external_reference=$4 AND status IN ('awaiting_link','created')`,
          [cmd.preferenceId ? String(cmd.preferenceId) : null, url, nowIso(), String(cmd.externalReference || '')]);
        if (!upd.changes) upd = await run(
          `UPDATE trainer_mercado_pago_payments SET preference_id=$1, checkout_url=$2,
             status='created', updated_at=$3
           WHERE external_reference=$4 AND status IN ('awaiting_link','created')`,
          [cmd.preferenceId ? String(cmd.preferenceId) : null, url, nowIso(), String(cmd.externalReference || '')]);
        results.push({ type: cmd.type, ok: Boolean(upd.changes), externalReference: cmd.externalReference });
      } else if (cmd.type === 'attach_pix' && cmd.payment) {
        // Pix transparente criado pela rodada: QR/copia-e-cola vão para a
        // tela do TT, sem link externo.
        let table = 'mercado_pago_payments';
        let found = await get(`SELECT id FROM ${table} WHERE external_reference = $1`, [String(cmd.externalReference || '')]);
        if (!found) { table = 'trainer_mercado_pago_payments';
          found = await get(`SELECT id FROM ${table} WHERE external_reference = $1`, [String(cmd.externalReference || '')]); }
        if (found) await attachPixData(table, String(cmd.externalReference), cmd.payment);
        results.push({ type: cmd.type, ok: Boolean(found), externalReference: cmd.externalReference });
      } else if (cmd.type === 'fail_attempt') {
        let upd = await run(
          `UPDATE mercado_pago_payments SET status='failed', status_detail=$1, card_token=NULL, updated_at=$2
           WHERE external_reference=$3 AND status='awaiting_transparent'`,
          [String(cmd.detail || 'mp_error').slice(0, 200), nowIso(), String(cmd.externalReference || '')]);
        if (!upd.changes) upd = await run(
          `UPDATE trainer_mercado_pago_payments SET status='failed', status_detail=$1, card_token=NULL, updated_at=$2
           WHERE external_reference=$3 AND status='awaiting_transparent'`,
          [String(cmd.detail || 'mp_error').slice(0, 200), nowIso(), String(cmd.externalReference || '')]);
        results.push({ type: cmd.type, ok: Boolean(upd.changes), externalReference: cmd.externalReference });
      } else if (cmd.type === 'attach_saved_card' && cmd.card) {
        let table = 'mercado_pago_payments';
        let attempt = await get(`SELECT * FROM ${table} WHERE external_reference = $1`, [String(cmd.externalReference || '')]);
        if (!attempt) { table = 'trainer_mercado_pago_payments';
          attempt = await get(`SELECT * FROM ${table} WHERE external_reference = $1`, [String(cmd.externalReference || '')]); }
        if (attempt && cmd.customerId) {
          const owner = table === 'trainer_mercado_pago_payments'
            ? { userType: 'trainer', userId: attempt.trainer_id }
            : { userType: 'student', userId: attempt.student_id };
          await upsertSavedCard(owner.userType, owner.userId, cmd.customerId, cmd.card);
          await run(`UPDATE ${table} SET customer_id = $1, saved_card_id = $2 WHERE id = $3`,
            [String(cmd.customerId), String(cmd.card.id), attempt.id]);
        }
        results.push({ type: cmd.type, ok: Boolean(attempt), externalReference: cmd.externalReference });
      } else if (cmd.type === 'process_payment' && cmd.payment) {
        const out = await processMercadoPagoPayment(cmd.payment);
        results.push({ type: cmd.type, ok: !out.ignored, status: out.status || null,
          reason: out.reason || null, externalReference: cmd.payment.external_reference || null,
          approved: Boolean(out.approval && out.approval.approved),
          alreadyApproved: Boolean(out.approval && out.approval.alreadyApproved),
          refunded: Boolean(out.refund && out.refund.refunded) });
      } else if (cmd.type === 'attach_preapproval') {
        // Assinatura de renovação criada pela rodada no Mercado Pago.
        const upd = await run(
          `UPDATE mp_subscriptions
           SET preapproval_id = $1, status = 'active', card_token = NULL,
               next_charge_at = COALESCE($2, next_charge_at), updated_at = $3
           WHERE external_reference = $4 AND status = 'pending_creation'`,
          [cmd.preapprovalId ? String(cmd.preapprovalId) : null,
           cmd.nextChargeAt || null, nowIso(),
           String(cmd.externalReference || '')]);
        results.push({ type: cmd.type, ok: Boolean(upd.changes),
          externalReference: cmd.externalReference });
      } else if (cmd.type === 'fail_renewal_creation') {
        const upd = await run(
          `UPDATE mp_subscriptions
           SET status = 'failed', card_token = NULL,
               last_charge_status = 'creation_failed', updated_at = $1
           WHERE external_reference = $2 AND status = 'pending_creation'`,
          [nowIso(), String(cmd.externalReference || '')]);
        results.push({ type: cmd.type, ok: Boolean(upd.changes),
          externalReference: cmd.externalReference });
      } else if (cmd.type === 'renewal_cancelled') {
        const upd = await run(
          `UPDATE mp_subscriptions SET cancel_requested = 0, updated_at = $1
           WHERE external_reference = $2 AND status = 'cancelled'`,
          [nowIso(), String(cmd.externalReference || '')]);
        results.push({ type: cmd.type, ok: Boolean(upd.changes),
          externalReference: cmd.externalReference });
      } else if (cmd.type === 'renewal_status') {
        // Situação da assinatura no MP (ativa/pausada) e próxima cobrança.
        const mpStatus = String(cmd.preapprovalStatus || '');
        const upd = await run(
          `UPDATE mp_subscriptions
           SET next_charge_at = COALESCE($1, next_charge_at),
               status = CASE
                 WHEN status = 'cancelled' THEN 'cancelled'
                 WHEN $2 = 'paused' THEN 'past_due'
                 WHEN $2 = 'authorized' AND status IN ('past_due','pending_creation')
                   THEN 'active'
                 ELSE status END,
               updated_at = $3
           WHERE external_reference = $4`,
          [cmd.nextChargeAt || null, mpStatus, nowIso(),
           String(cmd.externalReference || '')]);
        results.push({ type: cmd.type, ok: Boolean(upd.changes),
          externalReference: cmd.externalReference });
      } else if (cmd.type === 'process_renewal') {
        const out = await processRenewalCharge(cmd);
        results.push({ type: cmd.type, ...out });
      } else results.push({ type: cmd.type || null, ok: false, reason: 'unknown' });
    }
    const attempts = await query(
      `SELECT * FROM (
         SELECT mp.external_reference, mp.preference_id, mp.payment_id, mp.status,
                mp.amount_cents, mp.checkout_url, mp.created_at, ssr.kind, ssr.status AS request_status,
                mp.pay_method, mp.card_token, mp.payer_email, mp.payer_name, mp.payer_cpf,
                mp.payment_method_id, mp.issuer_id, mp.preapproval_id, mp.pix_qr_code, mp.save_card, mp.customer_id, mp.saved_card_id
         FROM mercado_pago_payments mp
         JOIN student_subscription_requests ssr ON ssr.id = mp.request_id
         WHERE ssr.status = 'pending' OR mp.status = 'approved'
         UNION ALL
         SELECT mp.external_reference, mp.preference_id, mp.payment_id, mp.status,
                mp.amount_cents, mp.checkout_url, mp.created_at, ('trainer_' || sr.plan) AS kind, sr.status AS request_status,
                mp.pay_method, mp.card_token, mp.payer_email, mp.payer_name, mp.payer_cpf,
                mp.payment_method_id, mp.issuer_id, mp.preapproval_id, mp.pix_qr_code, mp.save_card, mp.customer_id, mp.saved_card_id
         FROM trainer_mercado_pago_payments mp
         JOIN subscription_requests sr ON sr.id = mp.request_id
         WHERE sr.status = 'pending' OR mp.status = 'approved'
       ) attempts ORDER BY created_at DESC LIMIT 50`);
    // Assinaturas de renovação automática para a rodada criar, cancelar
    // e conferir no Mercado Pago com a chave do cofre. O token temporário
    // só sai quando o primeiro mês já aprovou (ou reativação sem pedido).
    const subscriptionRows = await query(
      `SELECT sub.*, ssr.status AS request_status, st.plan_paid_until
       FROM mp_subscriptions sub
       LEFT JOIN student_subscription_requests ssr ON ssr.id = sub.request_id
       LEFT JOIN students st ON st.id = sub.user_id
       WHERE sub.user_type = 'student' AND sub.kind = 'plano'
         AND (sub.status IN ('pending_creation','active','past_due')
              OR sub.cancel_requested = 1)
       ORDER BY sub.created_at DESC LIMIT 50`).catch(() => []);
    const subscriptions = subscriptionRows.map((s) => ({
      externalReference: s.external_reference,
      status: s.status,
      amountCents: s.amount_cents,
      payerEmail: s.payer_email || null,
      preapprovalId: s.preapproval_id || null,
      cancelRequested: Boolean(Number(s.cancel_requested)),
      cardToken: s.status === 'pending_creation' &&
        (!s.request_id || s.request_status === 'approved')
        ? s.card_token || null : null,
      firstPaymentApproved: !s.request_id || s.request_status === 'approved',
      startDate: renewal.firstChargeAt(s.plan_paid_until).toISOString(),
      nextChargeAt: s.next_charge_at || null,
    }));
    return res.json({ ok: true, results, subscriptions,
      attempts: attempts.map(a => ({
        externalReference: a.external_reference, preferenceId: a.preference_id,
        paymentId: a.payment_id, status: a.status, amountCents: a.amount_cents,
        hasCheckoutUrl: Boolean(a.checkout_url), kind: a.kind,
        requestStatus: a.request_status, createdAt: a.created_at,
        payMethod: a.pay_method || null, cardToken: a.card_token || null,
        payerEmail: a.payer_email || null, payerName: a.payer_name || null,
        payerCpf: a.payer_cpf || null, paymentMethodId: a.payment_method_id || null,
        issuerId: a.issuer_id || null, preapprovalId: a.preapproval_id || null,
        saveCard: Boolean(Number(a.save_card)), customerId: a.customer_id || null,
        savedCardId: a.saved_card_id || null,
        hasPixQr: Boolean(a.pix_qr_code) })) });
  } catch (err) { return next(err); }
});

// POST /api/webhooks/mercado-pago — aviso assinado do Mercado Pago.
// Valida a assinatura, consulta o pagamento na API e só então libera.
router.post('/webhooks/mercado-pago', async (req, res, next) => {
  try {
    if (!mercadoPago.isConfigured()) {
      return bad(res, 503, 'MP_NOT_CONFIGURED', 'Pagamento automático não configurado.');
    }
    const dataId = (req.query && (req.query['data.id'] || req.query.data_id))
      || (req.body && req.body.data && req.body.data.id)
      || null;
    const type = (req.body && (req.body.type || req.body.topic))
      || (req.query && (req.query.type || req.query.topic))
      || null;
    if (!dataId) return res.status(200).json({ ok: true, ignored: true });
    const valid = mercadoPago.verifyWebhookSignature({
      signature: req.headers['x-signature'],
      requestId: req.headers['x-request-id'],
      dataId: String(dataId),
      secret: mercadoPago.webhookSecret(),
    });
    if (!valid) {
      return bad(res, 401, 'INVALID_SIGNATURE', 'Assinatura do aviso inválida.');
    }
    if (type && type !== 'payment') {
      return res.status(200).json({ ok: true, ignored: true });
    }
    const payment = await mercadoPago.getPayment(dataId);
    const result = await processMercadoPagoPayment(payment);
    return res.status(200).json({ ok: true, ...result, approval: undefined, refund: undefined });
  } catch (err) {
    return next(err);
  }
});

// POST /api/trainer/students/:id/ficha-avulsa — o personal registra a venda
// da ficha avulsa para o aluno dele. O crédito só entra quando o dono
// confirmar o Pix e liberar no painel (divisão 70/30 registrada na venda).
router.post('/trainer/students/:id/ficha-avulsa', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const student = await studentOfTrainer(req.params.id, req.auth.userId);
    if (!student) return bad(res, 404, 'NOT_FOUND', 'Aluno não encontrado.');
    if (!student.cpf) {
      return bad(res, 403, 'CPF_REQUIRED', 'Este aluno ainda não completou o CPF. Peça para ele entrar no app e completar o CPF antes de vender a ficha.');
    }
    const { request, conflict } = await createStudentRequest(student, 'ficha_avulsa');
    if (conflict) {
      return bad(res, 409, 'PENDING_EXISTS', 'Este aluno já tem uma ficha avulsa aguardando liberação.');
    }
    const split = fichaAvulsaSplit();
    return res.status(201).json({
      ...studentRequestPublic(request),
      studentName: student.name,
      trainerShareCents: split.trainerShareCents,
      platformShareCents: split.platformShareCents,
      message:
        'Venda registrada. O aluno paga via Pix para a plataforma e, ao liberar, você recebe 70% do valor.',
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/trainer/ficha-sales — vendas de ficha avulsa do personal e quanto
// ele tem a receber (70% das vendas liberadas ainda sem baixa de repasse;
// payout_at marca o que já foi repassado, em até 2 dias úteis da liberação).
router.get('/trainer/ficha-sales', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const rows = await query(
      `SELECT fs.*, s.name AS student_name FROM ficha_sales fs
       JOIN students s ON s.id = fs.student_id
       WHERE fs.trainer_id = $1 ORDER BY fs.created_at DESC`,
      [req.auth.userId]
    );
    const approved = rows.filter((r) => r.status === 'approved');
    const unpaid = approved.filter((r) => !r.payout_at);
    const paidOut = approved.filter((r) => r.payout_at);
    return res.json({
      sales: rows.map((r) => ({
        id: r.id,
        studentId: r.student_id,
        studentName: r.student_name,
        amountCents: r.amount_cents,
        trainerShareCents: r.trainer_share_cents,
        platformShareCents: r.platform_share_cents,
        status: r.status,
        createdAt: r.created_at,
        decidedAt: r.decided_at,
        payoutAt: r.payout_at || null,
        payoutDueAt: r.status === 'approved' && !r.payout_at ? payoutDueAt(r.decided_at) : null,
      })),
      totals: {
        approvedCount: approved.length,
        // A receber: só o que ainda não teve baixa de repasse.
        trainerShareCents: unpaid.reduce((a, r) => a + Number(r.trainer_share_cents), 0),
        paidOutCents: paidOut.reduce((a, r) => a + Number(r.trainer_share_cents), 0),
        pendingCount: rows.filter((r) => r.status === 'pending').length,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- academia
// Gestão da academia (plano Academia): o gerente vincula personais à sua
// academia pelo e-mail da conta deles e acompanha a equipe — alunos ativos,
// recebido e a receber de cada personal. Vincular exige plano Academia ativo
// ou período de teste (acesso total). Cada personal continua com seu próprio
// login e vê só os próprios alunos; o gerente vê apenas os totais da equipe.

function gymCanManage(trainer, activeStudents) {
  const ent = getEntitlement(trainer, activeStudents || 0);
  return ent.status === 'owner' || ent.status === 'trial' || (ent.status === 'paid' && ent.plan === 'academia');
}

async function gymMemberStats(trainerId) {
  const studentsRow = await get(
    "SELECT COUNT(*) AS n FROM students WHERE trainer_id = $1 AND active = $2",
    [trainerId, true]
  );
  const receivedRow = await get(
    "SELECT COALESCE(SUM(amount_cents),0) AS total FROM charges WHERE trainer_id = $1 AND status = 'paid'",
    [trainerId]
  );
  const receivableRow = await get(
    "SELECT COALESCE(SUM(amount_cents),0) AS total FROM charges WHERE trainer_id = $1 AND status = 'pending'",
    [trainerId]
  );
  return {
    activeStudents: Number(studentsRow ? studentsRow.n : 0),
    receivedCents: Number(receivedRow ? receivedRow.total : 0),
    receivableCents: Number(receivableRow ? receivableRow.total : 0),
  };
}

// GET /api/gym — situação da academia do personal logado.
router.get('/gym', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const me = req.auth.user;
    const active = await countActiveStudents(me.id);
    const canManage = gymCanManage(me, active);
    const members = await query(
      'SELECT * FROM trainers WHERE gym_manager_id = $1 ORDER BY name ASC',
      [me.id]
    );
    if (members.length > 0) {
      const withStats = [];
      for (const m of members) {
        const stats = await gymMemberStats(m.id);
        withStats.push({ id: m.id, name: m.name, email: m.email, gym: m.gym || null, ...stats });
      }
      return res.json({
        role: 'manager',
        canManage,
        members: withStats,
        totals: {
          personals: withStats.length,
          activeStudents: withStats.reduce((a, m) => a + m.activeStudents, 0),
          receivedCents: withStats.reduce((a, m) => a + m.receivedCents, 0),
          receivableCents: withStats.reduce((a, m) => a + m.receivableCents, 0),
        },
      });
    }
    if (me.gym_manager_id) {
      const manager = await get('SELECT * FROM trainers WHERE id = $1', [me.gym_manager_id]);
      return res.json({
        role: 'member',
        canManage,
        manager: manager
          ? { id: manager.id, name: manager.name, email: manager.email, gym: manager.gym || null }
          : null,
        members: [],
      });
    }
    return res.json({ role: 'none', canManage, manager: null, members: [] });
  } catch (err) {
    return next(err);
  }
});

// POST /api/gym/link {email} — gerente vincula um personal à sua academia.
router.post('/gym/link', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const me = req.auth.user;
    const active = await countActiveStudents(me.id);
    if (!gymCanManage(me, active)) {
      return bad(res, 403, 'PLAN_REQUIRED', 'Vincular personais exige o plano Academia ativo (ou o período de teste).');
    }
    const email = String((req.body || {}).email || '').trim().toLowerCase();
    if (!email) return bad(res, 400, 'VALIDATION', 'Informe o e-mail do personal.');
    if (email === String(me.email).toLowerCase()) {
      return bad(res, 400, 'VALIDATION', 'Você não pode vincular a sua própria conta.');
    }
    const target = await get('SELECT * FROM trainers WHERE LOWER(email) = $1', [email]);
    if (!target) {
      return bad(res, 404, 'NOT_FOUND', 'Nenhum personal encontrado com esse e-mail. Ele precisa criar a conta primeiro.');
    }
    if (toBool(target.is_owner)) {
      return bad(res, 400, 'VALIDATION', 'A conta do dono da plataforma não pode ser vinculada a uma academia.');
    }
    if (target.gym_manager_id) {
      return bad(res, 409, 'ALREADY_LINKED', 'Esse personal já está vinculado a outra academia.');
    }
    const ownMembers = await get('SELECT COUNT(*) AS n FROM trainers WHERE gym_manager_id = $1', [target.id]);
    if (Number(ownMembers.n) > 0) {
      return bad(res, 409, 'IS_MANAGER', 'Esse personal já gerencia uma academia e não pode ser vinculado como membro.');
    }
    await run('UPDATE trainers SET gym_manager_id = $1 WHERE id = $2', [me.id, target.id]);
    const stats = await gymMemberStats(target.id);
    return res.status(201).json({
      id: target.id, name: target.name, email: target.email, gym: target.gym || null, ...stats,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/gym/unlink {trainerId} — gerente desvincula um personal.
router.post('/gym/unlink', requireAuth, requireTrainer, async (req, res, next) => {
  try {
    const trainerId = Number((req.body || {}).trainerId);
    if (!trainerId) return bad(res, 400, 'VALIDATION', 'Informe o personal.');
    const target = await get('SELECT * FROM trainers WHERE id = $1', [trainerId]);
    if (!target || Number(target.gym_manager_id) !== Number(req.auth.userId)) {
      return bad(res, 404, 'NOT_FOUND', 'Esse personal não está vinculado à sua academia.');
    }
    await run('UPDATE trainers SET gym_manager_id = NULL WHERE id = $1', [trainerId]);
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------- dono (owner)

// GET /api/owner/subscriptions — pedidos pendentes e assinaturas ativas.
router.get('/owner/subscriptions', requireAuth, requireOwner, async (req, res, next) => {
  try {
    const pendingRows = await query(
      `SELECT sr.*, t.name AS trainer_name, t.email AS trainer_email, t.gym AS gym
       FROM subscription_requests sr JOIN trainers t ON t.id = sr.trainer_id
       WHERE sr.status = 'pending' ORDER BY sr.created_at ASC`
    );
    const activeRows = await query(
      `SELECT sr.*, t.name AS trainer_name, t.email AS trainer_email, t.gym AS gym,
              t.plan_paid_until AS plan_paid_until
       FROM subscription_requests sr JOIN trainers t ON t.id = sr.trainer_id
       WHERE sr.status = 'approved' ORDER BY sr.decided_at DESC`
    );
    const now = new Date();
    const active = activeRows
      .filter((r) => r.plan_paid_until && new Date(r.plan_paid_until) > now)
      .map((r) => ({
        id: r.id,
        trainerName: r.trainer_name,
        trainerEmail: r.trainer_email,
        gym: r.gym || null,
        plan: r.plan,
        amountCents: r.amount_cents,
        createdAt: r.created_at,
        decidedAt: r.decided_at,
        planPaidUntil: r.plan_paid_until,
      }));

    // Pedidos dos alunos: plano R$ 29,90/mês e ficha avulsa R$ 79,90.
    const studentPendingRows = await query(
      `SELECT ssr.*, s.name AS student_name, s.email AS student_email,
              t.name AS trainer_name
       FROM student_subscription_requests ssr
       JOIN students s ON s.id = ssr.student_id
       JOIN trainers t ON t.id = ssr.trainer_id
       WHERE ssr.status = 'pending' ORDER BY ssr.created_at ASC`
    );
    const studentActiveRows = await query(
      `SELECT s.id, s.name AS student_name, s.email AS student_email,
              s.plan_paid_until, t.name AS trainer_name
       FROM students s JOIN trainers t ON t.id = s.trainer_id
       WHERE s.plan_paid_until IS NOT NULL ORDER BY s.plan_paid_until DESC`
    );
    const studentActive = studentActiveRows
      .filter((r) => r.plan_paid_until && new Date(r.plan_paid_until) > now)
      .map((r) => ({
        studentId: r.id,
        studentName: r.student_name,
        studentEmail: r.student_email,
        trainerName: r.trainer_name,
        amountCents: STUDENT_PLAN.priceCents,
        planPaidUntil: r.plan_paid_until,
      }));

    // Fichas avulsas: vendas e quanto repassar a cada personal (70%).
    const saleRows = await query(
      `SELECT fs.*, s.name AS student_name, t.name AS trainer_name
       FROM ficha_sales fs
       JOIN students s ON s.id = fs.student_id
       JOIN trainers t ON t.id = fs.trainer_id
       ORDER BY fs.created_at DESC`
    );
    const approvedSales = saleRows.filter((r) => r.status === 'approved');
    // A repassar = liberada e ainda sem baixa (payout_at). Sem isso, o
    // painel seguia cobrando o mesmo repasse depois de pago.
    const unpaidSales = approvedSales.filter((r) => !r.payout_at);
    const paidOutSales = approvedSales.filter((r) => r.payout_at);
    const owedByTrainer = {};
    for (const r of unpaidSales) {
      const key = r.trainer_id;
      if (!owedByTrainer[key]) {
        owedByTrainer[key] = {
          trainerId: r.trainer_id,
          trainerName: r.trainer_name,
          sales: 0,
          trainerShareCents: 0,
          platformShareCents: 0,
        };
      }
      owedByTrainer[key].sales += 1;
      owedByTrainer[key].trainerShareCents += Number(r.trainer_share_cents);
      owedByTrainer[key].platformShareCents += Number(r.platform_share_cents);
    }

    const mercadoPagoRows = await query(
      `SELECT mp.*, s.name AS student_name, ssr.kind AS kind
       FROM mercado_pago_payments mp
       JOIN students s ON s.id = mp.student_id
       JOIN student_subscription_requests ssr ON ssr.id = mp.request_id
       ORDER BY mp.created_at DESC LIMIT 50`
    );
    const mercadoPagoApproved = mercadoPagoRows.filter((r) => r.status === 'approved');

    return res.json({
      mercadoPagoEnabled: mercadoPagoEnabled(),
      mercadoPagoPayments: {
        payments: mercadoPagoRows.map((r) => ({
          id: r.id,
          studentName: r.student_name,
          kind: r.kind,
          status: r.status,
          method: r.method,
          amountCents: r.amount_cents,
          feeCents: r.fee_cents,
          netCents: r.net_cents,
          createdAt: r.created_at,
          approvedAt: r.approved_at,
        })),
        totals: {
          approvedCount: mercadoPagoApproved.length,
          grossCents: mercadoPagoApproved.reduce((a, r) => a + Number(r.amount_cents || 0), 0),
          feeCents: mercadoPagoApproved.reduce((a, r) => a + Number(r.fee_cents || 0), 0),
          netCents: mercadoPagoApproved.reduce((a, r) => a + Number(r.net_cents || 0), 0),
        },
      },
      pending: pendingRows.map((r) => ({
        id: r.id,
        trainerName: r.trainer_name,
        trainerEmail: r.trainer_email,
        gym: r.gym || null,
        plan: r.plan,
        amountCents: r.amount_cents,
        createdAt: r.created_at,
      })),
      active,
      studentPending: studentPendingRows.map((r) => ({
        id: r.id,
        studentId: r.student_id,
        studentName: r.student_name,
        studentEmail: r.student_email,
        trainerName: r.trainer_name,
        kind: r.kind,
        amountCents: r.amount_cents,
        createdAt: r.created_at,
      })),
      studentActive,
      fichaSales: {
        sales: saleRows.map((r) => ({
          id: r.id,
          studentName: r.student_name,
          trainerName: r.trainer_name,
          amountCents: r.amount_cents,
          trainerShareCents: r.trainer_share_cents,
          platformShareCents: r.platform_share_cents,
          status: r.status,
          createdAt: r.created_at,
          decidedAt: r.decided_at,
          payoutAt: r.payout_at || null,
          payoutDueAt: r.status === 'approved' && !r.payout_at ? payoutDueAt(r.decided_at) : null,
        })),
        totals: {
          approvedCount: approvedSales.length,
          grossCents: approvedSales.reduce((a, r) => a + Number(r.amount_cents), 0),
          // A repassar (sem baixa) x já repassado: nunca somar os dois.
          trainerShareCents: unpaidSales.reduce((a, r) => a + Number(r.trainer_share_cents), 0),
          paidOutCents: paidOutSales.reduce((a, r) => a + Number(r.trainer_share_cents), 0),
          platformShareCents: approvedSales.reduce((a, r) => a + Number(r.platform_share_cents), 0),
          pendingCount: saleRows.filter((r) => r.status === 'pending').length,
        },
        owedByTrainer: Object.values(owedByTrainer),
      },
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/owner/subscriptions/:id/release — aprova: plano + 30 dias pagos.
router.post('/owner/subscriptions/:id/release', requireAuth, requireOwner, async (req, res, next) => {
  try {
    const result = await approveTrainerRequest(req.params.id);
    if (!result.found) return bad(res, 404, 'NOT_FOUND', 'Pedido não encontrado.');
    if (!result.approved) return bad(res, 409, 'ALREADY_DECIDED', 'Este pedido já foi decidido.');
    return res.json({ id: result.request.id, status: 'approved', plan: result.request.plan,
      planPaidUntil: result.planPaidUntil, decidedAt: result.decidedAt });
  } catch (err) { return next(err); }
});
// POST /api/owner/subscriptions/:id/reject
router.post('/owner/subscriptions/:id/reject', requireAuth, requireOwner, async (req, res, next) => {
  try {
    const request = await get('SELECT * FROM subscription_requests WHERE id = $1', [req.params.id]);
    if (!request) return bad(res, 404, 'NOT_FOUND', 'Pedido não encontrado.');
    if (request.status !== 'pending') {
      return bad(res, 409, 'ALREADY_DECIDED', 'Este pedido já foi decidido.');
    }
    const decidedAt = nowIso();
    await run(
      "UPDATE subscription_requests SET status = 'rejected', decided_at = $1 WHERE id = $2",
      [decidedAt, request.id]
    );
    return res.json({ id: request.id, status: 'rejected', decidedAt });
  } catch (err) {
    return next(err);
  }
});

// POST /api/owner/student-requests/:id/release — aprova o pedido do aluno:
// 'plano' soma 30 dias ao plano do aluno; 'ficha_avulsa' credita 1 ficha
// extra e marca a venda como aprovada (divisão 70/30 registrada).
router.post('/owner/student-requests/:id/release', requireAuth, requireOwner, async (req, res, next) => {
  try {
    const result = await approveStudentRequest(req.params.id);
    if (!result.found) return bad(res, 404, 'NOT_FOUND', 'Pedido não encontrado.');
    if (!result.approved) {
      return bad(res, 409, 'ALREADY_DECIDED', 'Este pedido já foi decidido.');
    }
    return res.json({
      id: result.request.id,
      status: 'approved',
      kind: result.request.kind,
      studentId: result.request.student_id,
      planPaidUntil: result.planPaidUntil,
      decidedAt: result.decidedAt,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/owner/student-requests/:id/reject
router.post('/owner/student-requests/:id/reject', requireAuth, requireOwner, async (req, res, next) => {
  try {
    const request = await get(
      'SELECT * FROM student_subscription_requests WHERE id = $1',
      [req.params.id]
    );
    if (!request) return bad(res, 404, 'NOT_FOUND', 'Pedido não encontrado.');
    if (request.status !== 'pending') {
      return bad(res, 409, 'ALREADY_DECIDED', 'Este pedido já foi decidido.');
    }
    const decidedAt = nowIso();
    await withTransaction(async (tx) => {
      await tx.run(
        "UPDATE student_subscription_requests SET status = 'rejected', decided_at = $1 WHERE id = $2",
        [decidedAt, request.id]
      );
      await tx.run(
        "UPDATE ficha_sales SET status = 'rejected', decided_at = $1 WHERE request_id = $2",
        [decidedAt, request.id]
      );
    });
    return res.json({ id: request.id, status: 'rejected', kind: request.kind, decidedAt });
  } catch (err) {
    return next(err);
  }
});

// POST /api/owner/ficha-sales/:id/mark-paid-out — baixa do repasse: o dono
// confirma que já enviou os 70% ao personal (Pix fora do app, em até 2 dias
// úteis da liberação). A venda sai do "a repassar" e não é paga duas vezes.
router.post('/owner/ficha-sales/:id/mark-paid-out', requireAuth, requireOwner, async (req, res, next) => {
  try {
    const sale = await get('SELECT * FROM ficha_sales WHERE id = $1', [req.params.id]);
    if (!sale) return bad(res, 404, 'NOT_FOUND', 'Venda de ficha não encontrada.');
    if (sale.status !== 'approved') {
      return bad(res, 409, 'NOT_APPROVED', 'Só venda liberada tem repasse para dar baixa.');
    }
    if (sale.payout_at) {
      return bad(res, 409, 'ALREADY_PAID_OUT', 'Este repasse já teve baixa.');
    }
    const payoutAt = nowIso();
    await run('UPDATE ficha_sales SET payout_at = $1 WHERE id = $2', [payoutAt, sale.id]);
    return res.json({
      id: sale.id,
      status: sale.status,
      trainerShareCents: sale.trainer_share_cents,
      payoutAt,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/owner/ficha-sales/:id/undo-paid-out — desfaz uma baixa dada por
// engano; a venda volta para o "a repassar".
router.post('/owner/ficha-sales/:id/undo-paid-out', requireAuth, requireOwner, async (req, res, next) => {
  try {
    const sale = await get('SELECT * FROM ficha_sales WHERE id = $1', [req.params.id]);
    if (!sale) return bad(res, 404, 'NOT_FOUND', 'Venda de ficha não encontrada.');
    if (!sale.payout_at) {
      return bad(res, 409, 'NOT_PAID_OUT', 'Este repasse ainda não teve baixa.');
    }
    await run('UPDATE ficha_sales SET payout_at = NULL WHERE id = $1', [sale.id]);
    return res.json({ id: sale.id, status: sale.status, payoutAt: null });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
