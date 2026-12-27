const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const mp = require('./mercado_pago');

test('fica desligado sem as duas chaves secretas', () => {
  assert.equal(mp.isConfigured({}), false);
  assert.equal(mp.isConfigured({ MERCADO_PAGO_ACCESS_TOKEN: 'x' }), false);
  assert.equal(mp.isConfigured({
    MERCADO_PAGO_ACCESS_TOKEN: 'x',
    MERCADO_PAGO_WEBHOOK_SECRET: 'y',
  }), true);
});

test('monta preferência do Plano do Aluno com valor e retorno certos', () => {
  const pref = mp.buildPreference({
    request: { id: 7, kind: 'plano', amount_cents: 2990 },
    student: { name: 'Aluno Teste', email: 'aluno@teste.local' },
    externalReference: 'tt-student-request-7-abc',
    baseUrl: 'https://tt-training.onrender.com',
  });
  assert.equal(pref.items[0].unit_price, 29.9);
  assert.equal(pref.items[0].currency_id, 'BRL');
  assert.equal(pref.external_reference, 'tt-student-request-7-abc');
  assert.equal(
    pref.notification_url,
    'https://tt-training.onrender.com/api/webhooks/mercado-pago?source_news=webhooks'
  );
  assert.match(pref.back_urls.success, /pagamento=aprovado/);
});

test('monta preferência da ficha avulsa por R$ 79,90', () => {
  const pref = mp.buildPreference({
    request: { id: 8, kind: 'ficha_avulsa', amount_cents: 7990 },
    student: { name: 'Aluno Teste', email: 'aluno@teste.local' },
    externalReference: 'tt-student-request-8-abc',
    baseUrl: 'https://tt-training.onrender.com',
  });
  assert.equal(pref.items[0].unit_price, 79.9);
  assert.match(pref.items[0].title, /Ficha avulsa/);
});

test('valida assinatura do webhook e recusa assinatura falsa', () => {
  const secret = 'segredo-de-teste';
  const dataId = '123456';
  const requestId = 'req-1';
  const ts = '1798340000';
  const manifest = `id:${dataId};request-id:${requestId};ts:${ts};`;
  const v1 = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  assert.equal(mp.verifyWebhookSignature({
    signature: `ts=${ts},v1=${v1}`,
    requestId,
    dataId,
    secret,
  }), true);
  assert.equal(mp.verifyWebhookSignature({
    signature: `ts=${ts},v1=${'0'.repeat(64)}`,
    requestId,
    dataId,
    secret,
  }), false);
});

test('extrai bruto, taxa e líquido do pagamento', () => {
  assert.deepEqual(mp.paymentAmounts({
    transaction_amount: 29.9,
    fee_details: [{ amount: 0.3 }],
    transaction_details: { net_received_amount: 29.6 },
  }), { grossCents: 2990, feeCents: 30, netCents: 2960 });
});

test('cria preferência pela API com token só no servidor e idempotência', async () => {
  let seen = null;
  const fetchImpl = async (url, opts) => {
    seen = { url, opts };
    return {
      ok: true,
      json: async () => ({ id: 'pref-1', init_point: 'https://mp.local/checkout' }),
    };
  };
  const out = await mp.createPreference({
    request: { id: 7, kind: 'plano', amount_cents: 2990 },
    student: { name: 'Aluno', email: 'a@teste.local' },
    externalReference: 'tt-student-request-7-abc',
    baseUrl: 'https://tt-training.onrender.com',
  }, {
    env: { MERCADO_PAGO_ACCESS_TOKEN: 'token-de-teste' },
    fetchImpl,
  });
  assert.equal(out.init_point, 'https://mp.local/checkout');
  assert.equal(seen.url, 'https://api.mercadopago.com/checkout/preferences');
  assert.equal(seen.opts.headers.Authorization, 'Bearer token-de-teste');
  assert.equal(seen.opts.headers['X-Idempotency-Key'], 'tt-student-request-7-abc');
});

test('monta preferência do plano do personal com valor certo', () => {
  const pref = mp.buildPreference({
    request: { id: 9, plan: 'pro', amount_cents: 5900 },
    trainer: { name: 'Personal Teste', email: 'personal@teste.local' },
    externalReference: 'tt-trainer-request-9-abc',
    baseUrl: 'https://tt-training.onrender.com',
  });
  assert.equal(pref.items[0].unit_price, 59);
  assert.match(pref.items[0].title, /Plano Pro do personal/);
  assert.equal(pref.metadata.kind, 'trainer_pro');
});

test('monta Pix transparente com QR dentro do app', () => {
  const body = mp.buildPixPayment({
    request: { id: 3, plan: 'essencial', amount_cents: 3900 },
    payer: { name: 'Flavio Teste', email: 'f@teste.local', cpf: '52998224725' },
    externalReference: 'tt-trainer-request-3-x',
    baseUrl: 'https://tt-training.onrender.com',
  });
  assert.equal(body.payment_method_id, 'pix');
  assert.equal(body.transaction_amount, 39);
  assert.equal(body.payer.identification.type, 'CPF');
});

test('cartão é cobrança única, sem recorrência, e pode salvar no customer', () => {
  const body = mp.buildCardPayment({
    request: { id: 4, kind: 'plano', amount_cents: 2990 },
    payer: { name: 'Aluno Teste', email: 'a@teste.local' },
    externalReference: 'tt-student-request-4-x',
    baseUrl: 'https://tt-training.onrender.com',
    cardToken: 'token-do-navegador',
    paymentMethodId: 'visa',
    customerId: 'cust-1',
  });
  assert.equal(body.token, 'token-do-navegador');
  assert.equal(body.installments, 1);
  assert.deepEqual(body.payer, { type: 'customer', id: 'cust-1' });
  assert.equal(body.auto_recurring, undefined);
});

test('public key é separada do access token', () => {
  assert.equal(mp.publicKey({ MERCADO_PAGO_PUBLIC_KEY: 'APP_USR-publica' }), 'APP_USR-publica');
  assert.equal(mp.canChargeDirect({ MERCADO_PAGO_ACCESS_TOKEN: 'x' }), true);
  assert.equal(mp.canChargeDirect({}), false);
});
