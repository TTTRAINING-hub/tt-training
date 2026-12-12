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
  plan TEXT NOT NULL DEFAULT 'free',
  trial_until ${TS()} NOT NULL,
  plan_paid_until ${TS()},
  gym_manager_id INTEGER REFERENCES trainers(id),
  created_at ${TS()} NOT NULL
);

CREATE TABLE IF NOT EXISTS students (
  id ${ID()},
  trainer_id INTEGER NOT NULL REFERENCES trainers(id),
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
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
  return seedCatalog();
}

module.exports = { seed, seedCatalog };
