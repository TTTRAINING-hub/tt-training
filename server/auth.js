// auth.js — Autenticação por token do TT Training.
//
// Sessão = token aleatório (crypto.randomBytes 32, hex) gravado na tabela
// auth_sessions, válido por 30 dias, enviado como `Authorization: Bearer <token>`.
// Não há JWT nem segredo de sessão envolvido na validação: o token é a chave.

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { get, run } = require('./db');
const { getEntitlement } = require('./plans');

const SESSION_DAYS = 30;

function hashPassword(password) {
  return bcrypt.hashSync(password, 10);
}

function verifyPassword(password, hash) {
  if (!password || !hash) return false;
  try {
    return bcrypt.compareSync(password, hash);
  } catch {
    return false;
  }
}

// Cria uma sessão e devolve o token.
async function createSession(userType, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
  await run(
    'INSERT INTO auth_sessions (token, user_type, user_id, expires_at) VALUES ($1,$2,$3,$4)',
    [token, userType, userId, expiresAt]
  );
  return token;
}

async function destroySession(token) {
  await run('DELETE FROM auth_sessions WHERE token = $1', [token]);
}

function toBool(v) {
  return v === true || v === 1 || v === '1' || v === 't';
}


// Rotas que um personal bloqueado (teste vencido, sem plano) ou sem CPF
// ainda pode acessar: ver a própria conta, completar o CPF, ver os planos
// e pedir liberação. O dono nunca é bloqueado por assinatura e o Painel
// do dono (/owner/*) nunca é bloqueado por falta de CPF.
const TRAINER_ALLOWLIST = [
  '/auth/me',
  '/auth/change-password',
  '/auth/complete-cpf',
  '/subscription',
  '/subscription/request',
];
function requestPath(req) {
  return (req.originalUrl || req.url || '').split('?')[0].replace(/^\/api/, '');
}
function trainerGate(req, res, user) {
  const path = requestPath(req);
  const allowed =
    TRAINER_ALLOWLIST.includes(path) || path.startsWith('/owner/');
  if (allowed) return null;
  const ent = getEntitlement(user, 0);
  if (ent.blocked) {
    return res.status(403).json({
      error: 'SUBSCRIPTION_REQUIRED',
      message:
        'Seu teste grátis de 21 dias terminou. Escolha um plano e solicite a liberação para continuar usando a gestão. Seus dados e os dos seus alunos estão guardados.',
    });
  }
  if (!user.cpf) {
    return res.status(403).json({
      error: 'CPF_REQUIRED',
      message:
        'Complete seu CPF para continuar. Usamos o CPF só para identificar sua conta (uma conta por CPF).',
    });
  }
  return null;
}

// Middleware: exige um token válido. Preenche req.auth = { userType, userId, user }.
async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
    if (!token) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Faça login para continuar.' });
    }
    const session = await get('SELECT * FROM auth_sessions WHERE token = $1', [token]);
    if (!session) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Sessão inválida. Faça login novamente.' });
    }
    if (new Date(session.expires_at) <= new Date()) {
      await destroySession(token);
      return res.status(401).json({ error: 'SESSION_EXPIRED', message: 'Sua sessão expirou. Faça login novamente.' });
    }
    const table = session.user_type === 'trainer' ? 'trainers' : 'students';
    const user = await get(`SELECT * FROM ${table} WHERE id = $1`, [session.user_id]);
    if (!user) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Usuário não encontrado.' });
    }
    req.auth = { userType: session.user_type, userId: session.user_id, user, token };
    // Trava no servidor: personal sem plano ativo (ou sem CPF) não usa a
    // gestão. Aluno nunca é bloqueado aqui: ele continua executando o
    // treino que já tem, mesmo se o personal estiver bloqueado.
    if (session.user_type === 'trainer') {
      const denied = trainerGate(req, res, user);
      if (denied) return denied;
    }
    return next();
  } catch (err) {
    return next(err);
  }
}

// Middleware: exige personal trainer autenticado.
function requireTrainer(req, res, next) {
  if (!req.auth || req.auth.userType !== 'trainer') {
    return res.status(403).json({ error: 'FORBIDDEN', message: 'Acesso restrito a personal trainers.' });
  }
  return next();
}

// Middleware: exige o dono do sistema (primeiro personal cadastrado).
function requireOwner(req, res, next) {
  if (!req.auth || req.auth.userType !== 'trainer' || !toBool(req.auth.user.is_owner)) {
    return res.status(403).json({ error: 'FORBIDDEN', message: 'Acesso restrito ao dono do sistema.' });
  }
  return next();
}

module.exports = {
  hashPassword,
  verifyPassword,
  createSession,
  destroySession,
  requireAuth,
  requireTrainer,
  requireOwner,
};
