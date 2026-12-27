// seed.js — Criação das tabelas e semeadura inicial do TT Training.
//
// Idempotente: pode rodar a cada inicialização do servidor. Os exercícios do
// catálogo e os modelos de treino (5) vêm dos arquivos JSON em ./data.
// Exercício do catálogo já presente (mesmo nome, sem dono) não é duplicado;
// os que faltam são inseridos — com o id do JSON se estiver livre, ou com
// id automático se um exercício criado por personal já ocupou aquele id.
// Substituições de vídeo por personal (exercise_overrides) nunca são tocadas.

const fs = require('fs');
const path = require('path');
const { isPostgres, exec, query, get, run } = require('./db');

const DATA_DIR = path.join(__dirname, 'data');

// Tipos por dialeto.
const ID = () => (isPostgres ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT');
const BOOL = () => (isPostgres ? 'BOOLEAN' : 'INTEGER');
const TS = () => (isPostgres ? 'TIMESTAMPTZ' : 'TEXT');

const DDL = `
CREATE TABLE IF NOT EXISTS trainers (
  id ${ID()},
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  gym TEXT,
  is_owner ${BOOL()} NOT NULL DEFAULT ${isPostgres ? 'FALSE' : '0'},
  cpf TEXT,
  plan TEXT NOT NULL DEFAULT 'none',
  trial_until ${TS()} NOT NULL,
  plan_paid_until ${TS()},
  gym_manager_id INTEGER REFERENCES trainers(id),
  utm_source TEXT,
  utm_medium TEXT,
  utm_campaign TEXT,
  utm_content TEXT,
  created_at ${TS()} NOT NULL
);

CREATE TABLE IF NOT EXISTS analytics_events (
  id ${ID()},
  event_name TEXT NOT NULL,
  trainer_id INTEGER REFERENCES trainers(id),
  utm_source TEXT,
  utm_medium TEXT,
  utm_campaign TEXT,
  utm_content TEXT,
  plan TEXT,
  amount_cents INTEGER,
  created_at ${TS()} NOT NULL
);

CREATE TABLE IF NOT EXISTS students (
  id ${ID()},
  trainer_id INTEGER NOT NULL REFERENCES trainers(id),
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  cpf TEXT,
  must_change_password ${BOOL()} NOT NULL DEFAULT ${isPostgres ? 'FALSE' : '0'},
  active ${BOOL()} NOT NULL DEFAULT ${isPostgres ? 'TRUE' : '1'},
  created_at ${TS()} NOT NULL
);

CREATE TABLE IF NOT EXISTS exercises (
  id ${ID()},
  name TEXT NOT NULL,
  group_name TEXT NOT NULL,
  type TEXT,
  video_title TEXT,
  channel TEXT,
  youtube_url TEXT,
  video_id TEXT,
  shorts ${BOOL()} NOT NULL DEFAULT ${isPostgres ? 'FALSE' : '0'},
  note TEXT,
  created_by_trainer_id INTEGER REFERENCES trainers(id)
);

CREATE TABLE IF NOT EXISTS exercise_overrides (
  trainer_id INTEGER NOT NULL REFERENCES trainers(id),
  exercise_id INTEGER NOT NULL REFERENCES exercises(id),
  youtube_url TEXT,
  video_id TEXT,
  video_title TEXT,
  PRIMARY KEY (trainer_id, exercise_id)
);

CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  goal TEXT,
  frequency TEXT,
  division TEXT,
  description TEXT,
  data TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workouts (
  id ${ID()},
  trainer_id INTEGER NOT NULL REFERENCES trainers(id),
  student_id INTEGER NOT NULL REFERENCES students(id),
  name TEXT NOT NULL,
  template_id TEXT REFERENCES templates(id),
  created_at ${TS()} NOT NULL
);

CREATE TABLE IF NOT EXISTS workout_items (
  id ${ID()},
  workout_id INTEGER NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,
  exercise_id INTEGER NOT NULL REFERENCES exercises(id),
  position INTEGER NOT NULL DEFAULT 0,
  sets TEXT,
  reps TEXT,
  rest_seconds INTEGER
);

CREATE TABLE IF NOT EXISTS sessions (
  id ${ID()},
  student_id INTEGER NOT NULL REFERENCES students(id),
  workout_id INTEGER NOT NULL REFERENCES workouts(id),
  started_at ${TS()} NOT NULL,
  finished_at ${TS()}
);

CREATE TABLE IF NOT EXISTS session_logs (
  id ${ID()},
  session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  exercise_id INTEGER NOT NULL REFERENCES exercises(id),
  set_number INTEGER NOT NULL,
  reps INTEGER,
  load_kg REAL
);

CREATE TABLE IF NOT EXISTS assessments (
  id ${ID()},
  student_id INTEGER NOT NULL REFERENCES students(id),
  weight_kg REAL,
  height_cm REAL,
  body_fat REAL,
  notes TEXT,
  created_at ${TS()} NOT NULL
);

CREATE TABLE IF NOT EXISTS charges (
  id ${ID()},
  trainer_id INTEGER NOT NULL REFERENCES trainers(id),
  student_id INTEGER NOT NULL REFERENCES students(id),
  description TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  method TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  due_date TEXT,
  paid_at ${TS()},
  created_at ${TS()} NOT NULL
);

CREATE TABLE IF NOT EXISTS subscription_requests (
  id ${ID()},
  trainer_id INTEGER NOT NULL REFERENCES trainers(id),
  plan TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at ${TS()} NOT NULL,
  decided_at ${TS()}
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token TEXT PRIMARY KEY,
  user_type TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  expires_at ${TS()} NOT NULL
);

-- Chat entre personal e aluno: uma conversa por aluno, com o personal dono.
-- sender_type: 'trainer' ou 'student'. read_at NULL = ainda não lida.
CREATE TABLE IF NOT EXISTS messages (
  id ${ID()},
  trainer_id INTEGER NOT NULL REFERENCES trainers(id),
  student_id INTEGER NOT NULL REFERENCES students(id),
  sender_type TEXT NOT NULL,
  body TEXT NOT NULL,
  read_at ${TS()},
  created_at ${TS()} NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages (trainer_id, student_id, created_at);

-- Check-in diário do aluno: um registro por dia (upsert por student_id + data).
CREATE TABLE IF NOT EXISTS checkins (
  id ${ID()},
  student_id INTEGER NOT NULL REFERENCES students(id),
  checkin_date TEXT NOT NULL,
  workout_done ${BOOL()} NOT NULL DEFAULT ${isPostgres ? 'FALSE' : '0'},
  water_glasses INTEGER,
  sleep_hours REAL,
  mood TEXT,
  created_at ${TS()} NOT NULL,
  UNIQUE (student_id, checkin_date)
);
CREATE INDEX IF NOT EXISTS idx_checkins_student_date ON checkins (student_id, checkin_date);

-- Dieta: planos alimentares do personal (data = JSON {meals:[{name, items:[{food, grams}]}]}).
CREATE TABLE IF NOT EXISTS diet_plans (
  id ${ID()},
  trainer_id INTEGER NOT NULL REFERENCES trainers(id),
  name TEXT NOT NULL,
  goal TEXT NOT NULL DEFAULT 'personalizado',
  target_kcal INTEGER,
  data TEXT NOT NULL,
  created_at ${TS()} NOT NULL
);

-- Atribuição do plano ao aluno: um plano ativo por aluno (upsert por student_id).
CREATE TABLE IF NOT EXISTS diet_assignments (
  id ${ID()},
  trainer_id INTEGER NOT NULL REFERENCES trainers(id),
  student_id INTEGER NOT NULL REFERENCES students(id),
  plan_id INTEGER NOT NULL REFERENCES diet_plans(id),
  created_at ${TS()} NOT NULL,
  UNIQUE (student_id)
);

-- Check-in de refeição: um registro por aluno/dia/refeição (upsert).
-- status: 'feita' | 'nao_feita' | 'substituida'.
CREATE TABLE IF NOT EXISTS diet_checkins (
  id ${ID()},
  student_id INTEGER NOT NULL REFERENCES students(id),
  plan_id INTEGER NOT NULL REFERENCES diet_plans(id),
  checkin_date TEXT NOT NULL,
  meal_index INTEGER NOT NULL,
  status TEXT NOT NULL,
  created_at ${TS()} NOT NULL,
  UNIQUE (student_id, checkin_date, meal_index)
);
CREATE INDEX IF NOT EXISTS idx_diet_checkins_student_date ON diet_checkins (student_id, checkin_date);

-- Monetização do aluno (2026-12-14): plano do aluno R$ 29,90/mês (1 ficha
-- por mês + dieta + assistente) e ficha avulsa R$ 79,90 vendida pelo
-- personal (divisão 70% personal / 30% TT Training). Pagamento manual via
-- Pix com liberação pelo dono, igual à assinatura do personal.
-- kind: 'plano' | 'ficha_avulsa'. status: 'pending' | 'approved' | 'rejected'.
CREATE TABLE IF NOT EXISTS student_subscription_requests (
  id ${ID()},
  student_id INTEGER NOT NULL REFERENCES students(id),
  trainer_id INTEGER NOT NULL REFERENCES trainers(id),
  kind TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at ${TS()} NOT NULL,
  decided_at ${TS()}
);
CREATE INDEX IF NOT EXISTS idx_student_sub_requests_student
  ON student_subscription_requests (student_id, status);

-- Créditos de ficha do aluno. source: 'mensal' (pacote mensal do aluno) |
-- 'avulsa' (comprada). Não existe ficha grátis ('inicial' foi removido).
-- status: 'available' | 'used'. Consumir um crédito abre uma janela de
-- 7 dias (students.ficha_window_until) para montar os treinos A/B/C da
-- mesma ficha sem consumir de novo.
CREATE TABLE IF NOT EXISTS ficha_credits (
  id ${ID()},
  student_id INTEGER NOT NULL REFERENCES students(id),
  trainer_id INTEGER NOT NULL REFERENCES trainers(id),
  source TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'available',
  created_at ${TS()} NOT NULL,
  used_at ${TS()},
  workout_id INTEGER REFERENCES workouts(id)
);
CREATE INDEX IF NOT EXISTS idx_ficha_credits_student
  ON ficha_credits (student_id, status);

-- Vendas de ficha avulsa com a divisão registrada (70/30), para o dono
-- saber quanto repassar a cada personal. status acompanha o pedido.
-- payout_at = quando o dono repassou os 70% ao personal (baixa manual no
-- Painel do dono; sem baixa, o valor segue "a repassar" e pode ser pago
-- duas vezes por engano). Prazo prometido: até 2 dias úteis da liberação.
CREATE TABLE IF NOT EXISTS ficha_sales (
  id ${ID()},
  student_id INTEGER NOT NULL REFERENCES students(id),
  trainer_id INTEGER NOT NULL REFERENCES trainers(id),
  request_id INTEGER REFERENCES student_subscription_requests(id),
  amount_cents INTEGER NOT NULL,
  trainer_share_cents INTEGER NOT NULL,
  platform_share_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at ${TS()} NOT NULL,
  decided_at ${TS()},
  payout_at ${TS()}
);
CREATE INDEX IF NOT EXISTS idx_ficha_sales_trainer
  ON ficha_sales (trainer_id, status);

-- Pagamentos Mercado Pago (Checkout Pro) do Plano do Aluno e da ficha
-- avulsa. Uma linha por tentativa de checkout; o pedido interno continua
-- em student_subscription_requests. external_reference liga a cobrança ao
-- pedido sem expor dado pessoal. payment_id é único: aviso repetido do
-- webhook não libera duas vezes. Valores em centavos; taxa/líquido vêm da
-- consulta do pagamento na API depois da aprovação.
CREATE TABLE IF NOT EXISTS mercado_pago_payments (
  id ${ID()},
  request_id INTEGER NOT NULL REFERENCES student_subscription_requests(id),
  student_id INTEGER NOT NULL REFERENCES students(id),
  external_reference TEXT UNIQUE NOT NULL,
  preference_id TEXT,
  payment_id TEXT UNIQUE,
  checkout_url TEXT,
  status TEXT NOT NULL DEFAULT 'created',
  amount_cents INTEGER NOT NULL,
  fee_cents INTEGER,
  net_cents INTEGER,
  method TEXT,
  created_at ${TS()} NOT NULL,
  updated_at ${TS()} NOT NULL,
  approved_at ${TS()},
  pay_method TEXT,
  card_token TEXT,
  payer_email TEXT,
  payer_name TEXT,
  payer_cpf TEXT,
  pix_qr_code TEXT,
  pix_qr_base64 TEXT,
  pix_expires_at TEXT,
  card_last4 TEXT,
  card_brand TEXT,
  preapproval_id TEXT,
  status_detail TEXT,
  payment_method_id TEXT,
  issuer_id TEXT,
  save_card INTEGER NOT NULL DEFAULT 0,
  customer_id TEXT,
  saved_card_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_mp_payments_request
  ON mercado_pago_payments (request_id, status);
CREATE INDEX IF NOT EXISTS idx_mp_payments_student
  ON mercado_pago_payments (student_id, status);

CREATE TABLE IF NOT EXISTS trainer_mercado_pago_payments (
  id ${ID()},
  request_id INTEGER NOT NULL REFERENCES subscription_requests(id),
  trainer_id INTEGER NOT NULL REFERENCES trainers(id),
  external_reference TEXT UNIQUE NOT NULL,
  preference_id TEXT,
  payment_id TEXT UNIQUE,
  checkout_url TEXT,
  status TEXT NOT NULL DEFAULT 'created',
  amount_cents INTEGER NOT NULL,
  fee_cents INTEGER,
  net_cents INTEGER,
  method TEXT,
  created_at ${TS()} NOT NULL,
  updated_at ${TS()} NOT NULL,
  approved_at ${TS()},
  pay_method TEXT,
  card_token TEXT,
  payer_email TEXT,
  payer_name TEXT,
  payer_cpf TEXT,
  pix_qr_code TEXT,
  pix_qr_base64 TEXT,
  pix_expires_at TEXT,
  card_last4 TEXT,
  card_brand TEXT,
  preapproval_id TEXT,
  status_detail TEXT,
  payment_method_id TEXT,
  issuer_id TEXT,
  save_card INTEGER NOT NULL DEFAULT 0,
  customer_id TEXT,
  saved_card_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_trainer_mp_payments_request
  ON trainer_mercado_pago_payments (request_id, status);

CREATE TABLE IF NOT EXISTS muse_payment_nonces (
  nonce TEXT PRIMARY KEY,
  created_at ${TS()} NOT NULL
);

-- Renovação automática OPCIONAL do Plano do Aluno (2026-12-27): só existe
-- com escolha explícita do aluno na hora de pagar com cartão. É uma
-- assinatura (preapproval) no Mercado Pago criada/cancelada/conferida pela
-- rodada da Muse com a chave do cofre — nenhuma chave mora no Render e
-- não há link de pagamento. Guardamos só bandeira/últimos 4 dígitos, o
-- aceite (consent_at) e o token temporário até a assinatura ser criada
-- (apagado em seguida). Número completo de cartão nunca entra no TT.
CREATE TABLE IF NOT EXISTS mp_subscriptions (
  id ${ID()},
  user_type TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  plan TEXT,
  amount_cents INTEGER NOT NULL,
  external_reference TEXT UNIQUE NOT NULL,
  preapproval_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending_creation',
  card_last4 TEXT,
  card_brand TEXT,
  payer_email TEXT,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  last_payment_id TEXT,
  card_token TEXT,
  consent_at ${TS()},
  cancelled_at ${TS()},
  next_charge_at ${TS()},
  last_charge_status TEXT,
  last_charge_at ${TS()},
  retry_attempt INTEGER NOT NULL DEFAULT 0,
  next_retry_at ${TS()},
  grace_until ${TS()},
  request_id INTEGER,
  created_at ${TS()} NOT NULL,
  updated_at ${TS()} NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mp_subscriptions_user
  ON mp_subscriptions (user_type, user_id, status);

-- Cada cobrança da renovação automática: authorized_payment_id único =
-- idempotência por ciclo. A mesma cobrança nunca libera 30 dias duas
-- vezes, mesmo se a rodada repetir a conferência.
CREATE TABLE IF NOT EXISTS mp_renewal_charges (
  id ${ID()},
  subscription_id INTEGER NOT NULL REFERENCES mp_subscriptions(id),
  student_id INTEGER NOT NULL REFERENCES students(id),
  authorized_payment_id TEXT UNIQUE NOT NULL,
  payment_id TEXT,
  status TEXT NOT NULL DEFAULT 'scheduled',
  amount_cents INTEGER NOT NULL,
  fee_cents INTEGER,
  net_cents INTEGER,
  debit_date ${TS()},
  retry_attempt INTEGER NOT NULL DEFAULT 0,
  next_retry_at ${TS()},
  processed_at ${TS()},
  created_at ${TS()} NOT NULL,
  updated_at ${TS()} NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mp_renewal_charges_student
  ON mp_renewal_charges (student_id, created_at);

-- Cartão salvo para pagar quando quiser (sem cobrança automática): a
-- pessoa escolhe pagar a mensalidade, confirma com o código de segurança
-- e pronto. Guardamos só últimos 4 dígitos, bandeira e validade.
CREATE TABLE IF NOT EXISTS mp_saved_cards (
  id ${ID()},
  user_type TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  customer_id TEXT NOT NULL,
  card_id TEXT NOT NULL,
  last4 TEXT,
  brand TEXT,
  exp_month INTEGER,
  exp_year INTEGER,
  created_at ${TS()} NOT NULL,
  updated_at ${TS()} NOT NULL,
  UNIQUE (user_type, user_id, card_id)
);
CREATE INDEX IF NOT EXISTS idx_mp_saved_cards_user
  ON mp_saved_cards (user_type, user_id);

-- Memória do Assistente TT: conversa persistida por usuário (personal ou
-- aluno), para ele lembrar do contexto entre sessões. role: 'user' |
-- 'assistant'. Só texto da conversa, sem dado identificável além do dono.
CREATE TABLE IF NOT EXISTS assistant_messages (
  id ${ID()},
  user_type TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at ${TS()} NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assistant_messages_user
  ON assistant_messages (user_type, user_id, id);

-- Feedback pós-treino estruturado (2026-12-22, inspirado no Treino.io):
-- um por sessão concluída. rating 1-5 (nota), effort 1-10 (esforço/RPE),
-- comment livre. O personal vê na ficha do aluno e na evolução.
CREATE TABLE IF NOT EXISTS workout_feedbacks (
  id ${ID()},
  session_id INTEGER NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES students(id),
  trainer_id INTEGER NOT NULL REFERENCES trainers(id),
  workout_id INTEGER REFERENCES workouts(id),
  rating INTEGER,
  effort INTEGER,
  comment TEXT,
  created_at ${TS()} NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_feedbacks_student
  ON workout_feedbacks (student_id, created_at);

-- Anamnese customizável com modelos salvos (2026-12-22): o personal cria o
-- questionário (questions = JSON [{label, type, options?}], type:
-- 'texto'|'sim_nao'|'escolha'|'numero'), atribui a um aluno e o aluno
-- responde. A resposta guarda snapshot das perguntas para o histórico não
-- mudar se o modelo for editado/apagado depois.
CREATE TABLE IF NOT EXISTS anamnesis_templates (
  id ${ID()},
  trainer_id INTEGER NOT NULL REFERENCES trainers(id),
  name TEXT NOT NULL,
  questions TEXT NOT NULL,
  created_at ${TS()} NOT NULL,
  updated_at ${TS()}
);
CREATE INDEX IF NOT EXISTS idx_anamnesis_templates_trainer
  ON anamnesis_templates (trainer_id);

CREATE TABLE IF NOT EXISTS anamnesis_responses (
  id ${ID()},
  template_id INTEGER REFERENCES anamnesis_templates(id) ON DELETE SET NULL,
  trainer_id INTEGER NOT NULL REFERENCES trainers(id),
  student_id INTEGER NOT NULL REFERENCES students(id),
  template_name TEXT NOT NULL,
  questions TEXT NOT NULL,
  answers TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at ${TS()} NOT NULL,
  answered_at ${TS()}
);
CREATE INDEX IF NOT EXISTS idx_anamnesis_responses_student
  ON anamnesis_responses (student_id, status);
CREATE INDEX IF NOT EXISTS idx_anamnesis_responses_trainer
  ON anamnesis_responses (trainer_id, status);

-- Lembretes (2026-12-27): configuração do personal (liga/desliga cada tipo
-- e os prazos) e caixa de avisos do aluno dentro do app. Um aviso por
-- aluno/tipo/dia (UNIQUE) — abrir a tela de novo no mesmo dia não duplica.
-- O envio no WhatsApp é de 1 toque do personal (wa.me com texto pronto);
-- envio automático exigiria a API oficial paga, que não temos.
CREATE TABLE IF NOT EXISTS reminder_settings (
  trainer_id INTEGER PRIMARY KEY REFERENCES trainers(id),
  treino_hoje INTEGER NOT NULL DEFAULT 1,
  vencimento INTEGER NOT NULL DEFAULT 1,
  sumido INTEGER NOT NULL DEFAULT 1,
  vencimento_dias INTEGER NOT NULL DEFAULT 3,
  sumido_dias INTEGER NOT NULL DEFAULT 5,
  updated_at ${TS()}
);

CREATE TABLE IF NOT EXISTS student_notices (
  id ${ID()},
  student_id INTEGER NOT NULL REFERENCES students(id),
  trainer_id INTEGER NOT NULL REFERENCES trainers(id),
  kind TEXT NOT NULL,
  notice_date TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  read_at ${TS()},
  created_at ${TS()} NOT NULL,
  UNIQUE (student_id, kind, notice_date)
);
CREATE INDEX IF NOT EXISTS idx_student_notices_student
  ON student_notices (student_id, notice_date);

-- Saúde e relógio (2026-12-27): registro rápido do aluno (peso, passos,
-- sono, batimentos, medidas). origem: 'manual' | 'csv' | 'bluetooth'.
-- Leitura automática de Apple Health/Google Fit exige app nativo; aqui é
-- registro manual + importação de arquivo + Bluetooth do navegador.
CREATE TABLE IF NOT EXISTS health_records (
  id ${ID()},
  student_id INTEGER NOT NULL REFERENCES students(id),
  record_date TEXT NOT NULL,
  weight_kg REAL,
  steps INTEGER,
  sleep_hours REAL,
  heart_rate INTEGER,
  waist_cm REAL,
  chest_cm REAL,
  arm_cm REAL,
  thigh_cm REAL,
  origem TEXT NOT NULL DEFAULT 'manual',
  created_at ${TS()} NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_health_records_student
  ON health_records (student_id, record_date);

-- Vídeo próprio do personal (2026-12-27): arquivo MP4/WebM enviado pelo
-- personal para um exercício, valendo só para ele e os alunos dele (igual
-- ao override de YouTube, mas é o vídeo dele). Os bytes ficam no banco
-- (base64), que é o armazenamento durável atual sem custo novo: o disco
-- do plano gratuito do Render não garante permanência após deploy ou
-- reinício, então arquivo em disco sumiria. Limite de 20 MB por vídeo.
CREATE TABLE IF NOT EXISTS exercise_videos (
  id ${ID()},
  trainer_id INTEGER NOT NULL REFERENCES trainers(id),
  exercise_id INTEGER NOT NULL REFERENCES exercises(id),
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  duration_seconds REAL,
  data_base64 TEXT NOT NULL,
  created_at ${TS()} NOT NULL,
  updated_at ${TS()},
  UNIQUE (trainer_id, exercise_id)
);
CREATE INDEX IF NOT EXISTS idx_exercise_videos_trainer
  ON exercise_videos (trainer_id, exercise_id);
`;

function loadJson(file) {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8'));
}

// Semeia exercícios e modelos a partir dos JSONs. Idempotente: exercício do
// catálogo já presente (mesmo nome, sem dono) é pulado; os que faltam entram
// com o id do JSON se livre, senão com id automático (um exercício criado por
// personal pode ter ocupado o id). Nada existente é alterado ou apagado.
async function seedCatalog() {
  const exercises = loadJson('exercises.json');
  const templates = loadJson('templates.json');

  const existing = await query('SELECT id, name, group_name, created_by_trainer_id FROM exercises');
  const takenIds = new Set(existing.map((r) => Number(r.id)));
  // Chave nome+grupo: o catálogo tem nomes repetidos em grupos diferentes
  // (ex.: Agachamento búlgaro em Quadríceps e Glúteos) e todos devem entrar.
  const catalogKeys = new Set(
    existing.filter((r) => r.created_by_trainer_id == null).map((r) => r.name + '|' + r.group_name)
  );

  const insertWithId = isPostgres
    ? `INSERT INTO exercises (id, name, group_name, type, video_title, channel, youtube_url, video_id, shorts, note, created_by_trainer_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL) ON CONFLICT (id) DO NOTHING`
    : `INSERT OR IGNORE INTO exercises (id, name, group_name, type, video_title, channel, youtube_url, video_id, shorts, note, created_by_trainer_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL)`;
  const insertAutoId = `INSERT INTO exercises (name, group_name, type, video_title, channel, youtube_url, video_id, shorts, note, created_by_trainer_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL)`;

  for (const ex of exercises) {
    if (catalogKeys.has(ex.name + '|' + ex.group)) continue;
    const fields = [
      ex.name,
      ex.group,
      ex.type || null,
      ex.videoTitle || null,
      ex.channel || null,
      ex.youtubeUrl || null,
      ex.videoId || null,
      Boolean(ex.shorts),
      ex.note || null,
    ];
    if (ex.id != null && !takenIds.has(Number(ex.id))) {
      await run(insertWithId, [ex.id, ...fields]);
      takenIds.add(Number(ex.id));
    } else {
      await run(insertAutoId, fields);
    }
    catalogKeys.add(ex.name + '|' + ex.group);
  }

  // Mantém a sequência de ids do Postgres acima do maior id semeado.
  if (isPostgres) {
    await exec(
      `SELECT setval(pg_get_serial_sequence('exercises','id'), (SELECT MAX(id) FROM exercises))`
    );
  }

  const insertTemplate = isPostgres
    ? `INSERT INTO templates (id, name, goal, frequency, division, description, data)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING`
    : `INSERT OR IGNORE INTO templates (id, name, goal, frequency, division, description, data)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`;

  for (const tpl of templates) {
    await run(insertTemplate, [
      tpl.id,
      tpl.name,
      tpl.goal || null,
      tpl.frequency || null,
      tpl.division || null,
      tpl.description || null,
      JSON.stringify(tpl),
    ]);
  }

  const exCount = await get('SELECT COUNT(*) AS n FROM exercises');
  const tplCount = await get('SELECT COUNT(*) AS n FROM templates');
  return { exercises: Number(exCount.n), templates: Number(tplCount.n) };
}

async function seed() {
  await exec(DDL);
  // Migração idempotente para bancos já criados: vínculo do personal com a
  // academia que o gerencia (plano Academia). Ignora se a coluna já existe.
  try {
    await exec('ALTER TABLE trainers ADD COLUMN gym_manager_id INTEGER REFERENCES trainers(id)');
  } catch (_) { /* coluna já existe */ }
  // Monetização do aluno: plano pago do aluno e janela da ficha em montagem.
  try {
    await exec(`ALTER TABLE students ADD COLUMN plan_paid_until ${TS()}`);
  } catch (_) { /* coluna já existe */ }
  try {
    await exec(`ALTER TABLE students ADD COLUMN ficha_window_until ${TS()}`);
  } catch (_) { /* coluna já existe */ }
  // CPF único por conta (2026-12-14): uma conta por CPF. Coluna nova nas
  // tabelas existentes + índice único parcial (contas antigas sem CPF não
  // colidem; a unicidade entre personal e aluno é conferida na aplicação).
  try {
    await exec('ALTER TABLE trainers ADD COLUMN cpf TEXT');
  } catch (_) { /* coluna já existe */ }
  try {
    await exec('ALTER TABLE students ADD COLUMN cpf TEXT');
  } catch (_) { /* coluna já existe */ }
  // Pagamento dentro do app (2026-12-27): Pix transparente e cartão salvo
  // recorrente. Colunas novas nas tentativas já existentes. Idempotente.
  for (const table of ['mercado_pago_payments', 'trainer_mercado_pago_payments']) {
    try {
      await exec(`ALTER TABLE ${table} ADD COLUMN save_card INTEGER NOT NULL DEFAULT 0`);
    } catch (_) { /* coluna já existe */ }
    for (const col of ['pay_method', 'card_token', 'payer_email', 'payer_name',
      'payer_cpf', 'pix_qr_code', 'pix_qr_base64', 'pix_expires_at',
      'card_last4', 'card_brand', 'preapproval_id', 'status_detail',
      'payment_method_id', 'issuer_id', 'customer_id', 'saved_card_id']) {
      try {
        await exec(`ALTER TABLE ${table} ADD COLUMN ${col} TEXT`);
      } catch (_) { /* coluna já existe */ }
    }
  }
  await exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_trainers_cpf ON trainers (cpf) WHERE cpf IS NOT NULL'
  );
  await exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_students_cpf ON students (cpf) WHERE cpf IS NOT NULL'
  );
  // Sem ficha grátis (correção do Flavio, 2026-12-14): remove créditos
  // iniciais ainda não usados concedidos pela versão anterior. Crédito
  // pago/avulso e ficha já entregue (status 'used') não são tocados.
  // Idempotente: rodar de novo não apaga mais nada.
  await run(
    "DELETE FROM ficha_credits WHERE source = 'inicial' AND status = 'available'"
  );
  // Progresso com medidas (2026-12-22): circunferências na avaliação física,
  // em números (sem foto — storage grátis não comporta por enquanto).
  for (const col of ['waist_cm', 'chest_cm', 'arm_cm', 'thigh_cm', 'hip_cm']) {
    try {
      await exec(`ALTER TABLE assessments ADD COLUMN ${col} REAL`);
    } catch (_) { /* coluna já existe */ }
  }
  // Instrumentação fase 1 (rodada 02): UTM de origem no cadastro do personal.
  // Sem nome/e-mail/CPF em evento; tabela analytics_events criada no DDL acima.
  for (const col of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content']) {
    try {
      await exec(`ALTER TABLE trainers ADD COLUMN ${col} TEXT`);
    } catch (_) { /* coluna já existe */ }
  }
  await exec(
    'CREATE INDEX IF NOT EXISTS idx_analytics_events_name ON analytics_events (event_name)'
  );
  await exec(
    'CREATE INDEX IF NOT EXISTS idx_analytics_events_created ON analytics_events (created_at)'
  );
  // Baixa do repasse da ficha avulsa (2026-12-26): payout_at marca quando
  // os 70% foram repassados ao personal. Idempotente.
  try {
    await exec(`ALTER TABLE ficha_sales ADD COLUMN payout_at ${TS()}`);
  } catch (_) { /* coluna já existe */ }
  // Crédito de ficha ligado ao pedido que o gerou (Mercado Pago): permite
  // retirar só aquele crédito se o pagamento for estornado. Idempotente.
  try {
    await exec(
      'ALTER TABLE ficha_credits ADD COLUMN request_id INTEGER REFERENCES student_subscription_requests(id)'
    );
  } catch (_) { /* coluna já existe */ }
  await exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_ficha_credits_request ON ficha_credits (request_id) WHERE request_id IS NOT NULL'
  );
  // Lembretes/offline (2026-12-27): telefone do aluno para o botão de
  // WhatsApp (wa.me) e id da ação offline na sessão — reenvio da fila do
  // aparelho reconhece o mesmo id e não grava o treino duas vezes.
  try {
    await exec('ALTER TABLE students ADD COLUMN phone TEXT');
  } catch (_) { /* coluna já existe */ }
  try {
    await exec('ALTER TABLE sessions ADD COLUMN client_action_id TEXT');
  } catch (_) { /* coluna já existe */ }
  // Renovação automática opcional (2026-12-27): graça de 5 dias do aluno
  // quando a cobrança automática recusa + colunas novas da assinatura.
  try {
    await exec(`ALTER TABLE students ADD COLUMN plan_grace_until ${TS()}`);
  } catch (_) { /* coluna já existe */ }
  for (const col of ['card_token', 'last_charge_status']) {
    try {
      await exec(`ALTER TABLE mp_subscriptions ADD COLUMN ${col} TEXT`);
    } catch (_) { /* coluna já existe */ }
  }
  for (const col of ['consent_at', 'cancelled_at', 'next_charge_at',
    'last_charge_at', 'next_retry_at', 'grace_until']) {
    try {
      await exec(`ALTER TABLE mp_subscriptions ADD COLUMN ${col} ${TS()}`);
    } catch (_) { /* coluna já existe */ }
  }
  try {
    await exec('ALTER TABLE mp_subscriptions ADD COLUMN retry_attempt INTEGER NOT NULL DEFAULT 0');
  } catch (_) { /* coluna já existe */ }
  try {
    await exec('ALTER TABLE mp_subscriptions ADD COLUMN request_id INTEGER');
  } catch (_) { /* coluna já existe */ }
  await exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_client_action ON sessions (client_action_id) WHERE client_action_id IS NOT NULL'
  );
  return seedCatalog();
}

module.exports = { seed, seedCatalog };
