// mercado_pago.js — Checkout Pro do Mercado Pago para Plano do Aluno e
// ficha avulsa. Sem SDK: usa fetch nativo do Node 20.
//
// Segurança:
// - MERCADO_PAGO_ACCESS_TOKEN e MERCADO_PAGO_WEBHOOK_SECRET só existem no
//   servidor (variáveis secretas do Render). Nunca vão para o navegador.
// - O retorno do navegador nunca libera nada. A liberação acontece depois
//   do webhook assinado + consulta do pagamento na API do Mercado Pago.
// - Sem as duas chaves, o recurso fica desligado e o Pix manual continua.

const crypto = require('crypto');

const API_BASE = 'https://api.mercadopago.com';

function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function accessToken(env = process.env) {
  return clean(env.MERCADO_PAGO_ACCESS_TOKEN);
}

function webhookSecret(env = process.env) {
  return clean(env.MERCADO_PAGO_WEBHOOK_SECRET);
}

function isConfigured(env = process.env) {
  return Boolean(accessToken(env) && webhookSecret(env));
}

// Public Key não é segredo: ela vai para o navegador para o MercadoPago.js
// tokenizar o cartão dentro do TT. Sem ela, o formulário de cartão não abre.
function publicKey(env = process.env) {
  return clean(env.MERCADO_PAGO_PUBLIC_KEY);
}

// Cobrar direto do servidor só precisa do Access Token; o segredo do
// webhook serve para validar o aviso. Sem token no Render, quem cobra é a
// rodada da Muse com a chave do cofre (mesmo caminho, até ~10 minutos).
function canChargeDirect(env = process.env) {
  return Boolean(accessToken(env));
}

function publicBaseUrl(req, env = process.env) {
  const configured = clean(env.PUBLIC_BASE_URL) || clean(env.RENDER_EXTERNAL_URL);
  if (configured) return configured.replace(/\/+$/, '');
  if (!req) return '';
  const proto = clean(req.headers && req.headers['x-forwarded-proto']).split(',')[0].trim()
    || req.protocol
    || 'https';
  const host = clean(req.headers && (req.headers['x-forwarded-host'] || req.headers.host));
  return host ? `${proto}://${host}` : '';
}

function centsToReais(cents) {
  return Math.round(Number(cents)) / 100;
}

function reaisToCents(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

function buildPreference({ request, student, trainer, externalReference, baseUrl }) {
  const payer = trainer || student || {};
  const isTrainerPlan = Boolean(request.plan);
  const isPlan = request.kind === 'plano';
  const planName = request.plan ? request.plan[0].toUpperCase() + request.plan.slice(1) : '';
  const title = isTrainerPlan
    ? `TT Training — Plano ${planName} do personal (30 dias)`
    : isPlan ? 'TT Training — Plano do Aluno (30 dias)' : 'TT Training — Ficha avulsa';
  const description = isTrainerPlan
    ? `Plano ${planName} para personal trainer, por 30 dias.`
    : isPlan ? '1 ficha nova por mês com o seu personal, por 30 dias.' : '1 ficha extra montada pelo seu personal.';
  const returnUrl = `${baseUrl}/#/assinatura`;
  return {
    items: [{
      id: isTrainerPlan ? `tt-personal-${request.plan}-30d` : isPlan ? 'tt-plano-aluno-30d' : 'tt-ficha-avulsa',
      title,
      description,
      quantity: 1,
      currency_id: 'BRL',
      unit_price: centsToReais(request.amount_cents),
    }],
    payer: {
      name: payer.name || undefined,
      email: payer.email || undefined,
    },
    external_reference: externalReference,
    notification_url: `${baseUrl}/api/webhooks/mercado-pago?source_news=webhooks`,
    back_urls: {
      success: `${returnUrl}?pagamento=aprovado`,
      pending: `${returnUrl}?pagamento=pendente`,
      failure: `${returnUrl}?pagamento=recusado`,
    },
    auto_return: 'approved',
    statement_descriptor: 'TT TRAINING',
    metadata: {
      request_id: String(request.id),
      kind: isTrainerPlan ? `trainer_${request.plan}` : request.kind,
    },
  };
}


function paymentTitle(request) {
  if (request.plan) {
    const planName = request.plan[0].toUpperCase() + request.plan.slice(1);
    return `TT Training — Plano ${planName} do personal`;
  }
  return request.kind === 'plano'
    ? 'TT Training — Plano do Aluno'
    : 'TT Training — Ficha avulsa';
}

function payerPayload(payer) {
  const out = { email: payer.email };
  const digits = String(payer.cpf || '').replace(/\D/g, '');
  if (digits.length === 11) out.identification = { type: 'CPF', number: digits };
  if (payer.name) {
    const parts = String(payer.name).trim().split(/\s+/);
    out.first_name = parts[0];
    if (parts.length > 1) out.last_name = parts.slice(1).join(' ');
  }
  return out;
}

// Pix transparente: QR Code e copia-e-cola aparecem dentro do TT.
function buildPixPayment({ request, payer, externalReference, baseUrl }) {
  return {
    transaction_amount: centsToReais(request.amount_cents),
    description: paymentTitle(request),
    payment_method_id: 'pix',
    external_reference: externalReference,
    notification_url: `${baseUrl}/api/webhooks/mercado-pago?source_news=webhooks`,
    payer: payerPayload(payer),
  };
}

// Cartão avulso (ficha): token gerado no navegador pelo MercadoPago.js;
// número do cartão nunca passa pelo nosso servidor.
function buildCardPayment({ request, payer, externalReference, baseUrl, cardToken, paymentMethodId, issuerId, customerId }) {
  return {
    transaction_amount: centsToReais(request.amount_cents),
    description: paymentTitle(request),
    token: cardToken,
    installments: 1,
    payment_method_id: paymentMethodId || undefined,
    issuer_id: issuerId ? String(issuerId) : undefined,
    external_reference: externalReference,
    notification_url: `${baseUrl}/api/webhooks/mercado-pago?source_news=webhooks`,
    statement_descriptor: 'TT TRAINING',
    // Com customer, o cartão fica salvo no Mercado Pago para a próxima
    // mensalidade (a pessoa paga quando quiser, sem cobrança automática).
    payer: customerId ? { type: 'customer', id: String(customerId) } : payerPayload(payer),
  };
}

// Renovação automática OPCIONAL do Plano do Aluno (preapproval sem
// plano): só nasce com escolha explícita do aluno. A primeira cobrança é
// no vencimento do mês já pago (startDate) e depois a cada 30 dias. Quem
// cria/cancela/confere é a rodada da Muse com a chave do cofre (ou o
// servidor, se o Access Token estiver no Render). Sem link de pagamento.
function buildPreapproval({ request, payer, externalReference, baseUrl, cardToken, startDate }) {
  const autoRecurring = {
    frequency: 30,
    frequency_type: 'days',
    transaction_amount: centsToReais(request.amount_cents),
    currency_id: 'BRL',
  };
  if (startDate) autoRecurring.start_date = new Date(startDate).toISOString();
  return {
    reason: 'TT Training — Plano do Aluno (renovação automática)'.slice(0, 60),
    external_reference: externalReference,
    payer_email: payer.email,
    card_token_id: cardToken,
    auto_recurring: autoRecurring,
    back_url: `${baseUrl}/#/assinatura`,
    status: 'authorized',
  };
}

async function mpRequest(path, { method = 'GET', body, idempotencyKey, env = process.env, fetchImpl = fetch } = {}) {
  const token = accessToken(env);
  if (!token) {
    const err = new Error('Mercado Pago não configurado.');
    err.code = 'MP_NOT_CONFIGURED';
    throw err;
  }
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  if (idempotencyKey) headers['X-Idempotency-Key'] = idempotencyKey;
  // MERCADO_PAGO_API_BASE existe só para teste local com servidor simulado;
  // em produção fica vazio e vale a API oficial acima.
  const apiBase = clean(env.MERCADO_PAGO_API_BASE) || API_BASE;
  const response = await fetchImpl(`${apiBase}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await response.json(); } catch (_) { data = null; }
  if (!response.ok) {
    const err = new Error('O Mercado Pago recusou a operação.');
    err.code = 'MP_API_ERROR';
    err.status = response.status;
    err.mpMessage = data && (data.message || data.error) ? String(data.message || data.error) : null;
    throw err;
  }
  return data;
}

async function createPreference(args, opts = {}) {
  return mpRequest('/checkout/preferences', {
    method: 'POST',
    body: buildPreference(args),
    idempotencyKey: args.externalReference,
    ...opts,
  });
}

async function getPayment(paymentId, opts = {}) {
  return mpRequest(`/v1/payments/${encodeURIComponent(String(paymentId))}`, opts);
}

async function createPayment(body, { idempotencyKey, ...opts } = {}) {
  return mpRequest('/v1/payments', { method: 'POST', body, idempotencyKey, ...opts });
}

async function createPreapproval(body, { idempotencyKey, ...opts } = {}) {
  return mpRequest('/preapproval', { method: 'POST', body, idempotencyKey, ...opts });
}

async function cancelPreapproval(preapprovalId, opts = {}) {
  return mpRequest(`/preapproval/${encodeURIComponent(String(preapprovalId))}`, {
    method: 'PUT', body: { status: 'cancelled' }, ...opts,
  });
}

async function getPreapproval(preapprovalId, opts = {}) {
  return mpRequest(`/preapproval/${encodeURIComponent(String(preapprovalId))}`, opts);
}

async function searchCustomer(email, opts = {}) {
  const data = await mpRequest(`/v1/customers/search?email=${encodeURIComponent(email)}`, opts);
  const results = (data && data.results) || [];
  return results[0] || null;
}

async function createCustomer(payer, opts = {}) {
  return mpRequest('/v1/customers', {
    method: 'POST',
    body: {
      email: payer.email,
      first_name: payer.name ? String(payer.name).trim().split(/\s+/)[0] : undefined,
      identification: payer.cpf && String(payer.cpf).replace(/\D/g, '').length === 11
        ? { type: 'CPF', number: String(payer.cpf).replace(/\D/g, '') } : undefined,
    },
    ...opts,
  });
}

async function ensureCustomer(payer, opts = {}) {
  const found = await searchCustomer(payer.email, opts);
  if (found && found.id) return found;
  try {
    return await createCustomer(payer, opts);
  } catch (err) {
    const again = await searchCustomer(payer.email, opts);
    if (again && again.id) return again;
    throw err;
  }
}

async function listCustomerCards(customerId, opts = {}) {
  const data = await mpRequest(`/v1/customers/${encodeURIComponent(String(customerId))}/cards`, opts);
  return Array.isArray(data) ? data : [];
}

async function deleteCustomerCard(customerId, cardId, opts = {}) {
  return mpRequest(
    `/v1/customers/${encodeURIComponent(String(customerId))}/cards/${encodeURIComponent(String(cardId))}`,
    { method: 'DELETE', ...opts });
}

// Assinatura oficial do webhook: x-signature = "ts=...,v1=...";
// manifest = "id:<data.id>;request-id:<x-request-id>;ts:<ts>;"
function verifyWebhookSignature({ signature, requestId, dataId, secret }) {
  if (!signature || !requestId || !dataId || !secret) return false;
  const parts = {};
  for (const piece of String(signature).split(',')) {
    const idx = piece.indexOf('=');
    if (idx < 1) continue;
    parts[piece.slice(0, idx).trim()] = piece.slice(idx + 1).trim();
  }
  if (!parts.ts || !parts.v1) return false;
  const manifest = `id:${dataId};request-id:${requestId};ts:${parts.ts};`;
  const expected = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(parts.v1);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function paymentAmounts(payment) {
  const grossCents = reaisToCents(payment && payment.transaction_amount);
  const feeDetails = payment && Array.isArray(payment.fee_details) ? payment.fee_details : [];
  let feeCents = feeDetails.length
    ? feeDetails.reduce((sum, fee) => sum + (reaisToCents(fee && fee.amount) || 0), 0)
    : null;
  let netCents = reaisToCents(
    payment && payment.transaction_details && payment.transaction_details.net_received_amount
  );
  if (feeCents == null && grossCents != null && netCents != null) {
    feeCents = Math.max(0, grossCents - netCents);
  }
  if (netCents == null && grossCents != null && feeCents != null) {
    netCents = grossCents - feeCents;
  }
  return { grossCents, feeCents, netCents };
}

function paymentMethod(payment) {
  if (!payment) return null;
  return payment.payment_method_id || payment.payment_type_id || null;
}

module.exports = {
  API_BASE,
  accessToken,
  webhookSecret,
  isConfigured,
  publicBaseUrl,
  buildPreference,
  createPreference,
  getPayment,
  publicKey,
  canChargeDirect,
  paymentTitle,
  buildPixPayment,
  buildCardPayment,
  buildPreapproval,
  createPayment,
  createPreapproval,
  cancelPreapproval,
  getPreapproval,
  searchCustomer,
  createCustomer,
  ensureCustomer,
  listCustomerCards,
  deleteCustomerCard,
  verifyWebhookSignature,
  paymentAmounts,
  paymentMethod,
  centsToReais,
  reaisToCents,
};
