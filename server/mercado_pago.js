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
  verifyWebhookSignature,
  paymentAmounts,
  paymentMethod,
  centsToReais,
  reaisToCents,
};
