// health.js — Saúde e relógio (item 7, 2026-12-27): validação de registro
// e leitura de arquivo CSV. Módulo puro e testável, sem banco.
//
// Leitura automática de Apple Health/Google Fit exige app nativo nas
// lojas; aqui o aluno registra rápido, importa arquivo CSV (exportado de
// relógio/balança/app) ou conecta Bluetooth onde o navegador permite.

const FIELDS = [
  // [chave na API, coluna no banco, mínimo, máximo, inteiro?]
  ['weightKg', 'weight_kg', 20, 400, false],
  ['steps', 'steps', 0, 200000, true],
  ['sleepHours', 'sleep_hours', 0, 24, false],
  ['heartRate', 'heart_rate', 30, 230, true],
  ['waistCm', 'waist_cm', 30, 300, false],
  ['chestCm', 'chest_cm', 30, 300, false],
  ['armCm', 'arm_cm', 10, 120, false],
  ['thighCm', 'thigh_cm', 20, 200, false],
];
const FIELD_KEYS = FIELDS.map((f) => f[0]);

const LABELS = {
  weightKg: 'Peso (kg)', steps: 'Passos', sleepHours: 'Sono (horas)',
  heartRate: 'Batimentos (bpm)', waistCm: 'Cintura (cm)',
  chestCm: 'Peito (cm)', armCm: 'Braço (cm)', thighCm: 'Coxa (cm)',
};

function parseNumber(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
  // Aceita "82,5" e "82.5".
  const n = Number(String(raw).trim().replace(/\s/g, '').replace(',', '.'));
  return n;
}

// Normaliza uma data para 'AAAA-MM-DD'. Aceita AAAA-MM-DD e DD/MM/AAAA.
function normalizeDate(raw) {
  const s = String(raw || '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return validDate(m[1], m[2], m[3]);
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
  if (m) return validDate(m[3], m[2].padStart(2, '0'), m[1].padStart(2, '0'));
  return null;
}
function validDate(y, mo, d) {
  const date = new Date(`${y}-${mo}-${d}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  // Rejeita 31/02 e afins (o Date "corrige" sozinho).
  if (date.toISOString().slice(0, 10) !== `${y}-${mo}-${d}`) return null;
  return `${y}-${mo}-${d}`;
}

// Valida um registro {date, weightKg, steps, ...}. Retorna
// { record } ou { error: 'mensagem em português simples' }.
function validateHealthRecord(input, today) {
  const b = input && typeof input === 'object' ? input : {};
  const date = normalizeDate(b.date || today);
  if (!date) return { error: 'Data inválida. Use dia/mês/ano, por exemplo 27/12/2026.' };
  if (today && date > today) return { error: 'Não dá para registrar uma data no futuro.' };
  const record = { date };
  let filled = 0;
  for (const [key, , min, max, inteiro] of FIELDS) {
    const raw = b[key];
    if (raw === undefined || raw === null || raw === '') { record[key] = null; continue; }
    const n = parseNumber(raw);
    if (Number.isNaN(n) || n < min || n > max) {
      return { error: `${LABELS[key]} fora do esperado (de ${min} a ${max}). Confira o valor.` };
    }
    record[key] = inteiro ? Math.round(n) : Math.round(n * 10) / 10;
    filled += 1;
  }
  if (!filled) return { error: 'Preencha pelo menos um valor: peso, passos, sono, batimentos ou uma medida.' };
  return { record };
}

// Apelidos de coluna aceitos no CSV (sem acento, minúsculo).
const COLUMN_ALIASES = {
  data: 'date', date: 'date', dia: 'date',
  peso: 'weightKg', peso_kg: 'weightKg', weight: 'weightKg', weightkg: 'weightKg',
  passos: 'steps', steps: 'steps',
  sono: 'sleepHours', sono_horas: 'sleepHours', sleep: 'sleepHours', sleephours: 'sleepHours',
  batimentos: 'heartRate', bpm: 'heartRate', heartrate: 'heartRate', frequencia: 'heartRate',
  cintura: 'waistCm', waist: 'waistCm',
  peito: 'chestCm', chest: 'chestCm',
  braco: 'armCm', arm: 'armCm',
  coxa: 'thighCm', thigh: 'thighCm',
};
const DEFAULT_COLUMNS = ['date', 'weightKg', 'steps', 'sleepHours', 'heartRate'];

function normalizeHeaderCell(cell) {
  return String(cell || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

// Lê CSV tolerante: separador ';' ou ',', com ou sem cabeçalho,
// decimal com vírgula quando o separador é ';'.
// Retorna { records, skipped: [{line, reason}] }.
function parseHealthCsv(text, today) {
  const lines = String(text || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l, i) => ({ raw: l, line: i + 1 }))
    .filter((l) => l.raw.trim() !== '');
  if (!lines.length) return { records: [], skipped: [{ line: 0, reason: 'Arquivo vazio.' }] };

  const first = lines[0].raw;
  const delimiter = (first.match(/;/g) || []).length >= (first.match(/,/g) || []).length && first.includes(';')
    ? ';' : ',';

  let columns = DEFAULT_COLUMNS;
  let start = 0;
  const headerCells = first.split(delimiter).map(normalizeHeaderCell);
  const mapped = headerCells.map((c) => COLUMN_ALIASES[c] || null);
  if (mapped.some(Boolean)) {
    columns = mapped;
    start = 1;
  }

  const records = [];
  const skipped = [];
  for (let i = start; i < lines.length; i += 1) {
    const cells = lines[i].raw.split(delimiter).map((c) => c.trim().replace(/^"|"$/g, ''));
    const obj = {};
    columns.forEach((col, idx) => {
      if (col && cells[idx] !== undefined && cells[idx] !== '') obj[col] = cells[idx];
    });
    if (!obj.date) {
      skipped.push({ line: lines[i].line, reason: 'Sem data.' });
      continue;
    }
    const { record, error } = validateHealthRecord(obj, today);
    if (error) skipped.push({ line: lines[i].line, reason: error });
    else records.push(record);
  }
  return { records, skipped };
}

const CSV_TEMPLATE = [
  'data;peso;passos;sono;batimentos;cintura;peito;braco;coxa',
  '27/12/2026;82,5;8500;7,5;68;84;102;38;60',
  '28/12/2026;82,1;10200;8;66;;;;',
].join('\n') + '\n';

module.exports = {
  FIELDS,
  FIELD_KEYS,
  LABELS,
  parseNumber,
  normalizeDate,
  validateHealthRecord,
  parseHealthCsv,
  CSV_TEMPLATE,
};
