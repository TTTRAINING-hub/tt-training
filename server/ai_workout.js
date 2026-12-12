// ai_workout.js — IA que monta o treino (motor por regras, custo zero).
//
// Sem API externa, sem chave: usa o catálogo de 504 exercícios e monta a
// divisão por frequência, séries/reps/descanso por objetivo, respeitando
// equipamento, nível e restrições do aluno. Um LLM real pode plugar depois
// no lugar de generate(), mantendo o mesmo contrato de entrada/saída.

'use strict';

// Minúsculas, sem acento, sem pontuação — para casar nomes do catálogo.
function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ------------------------------------------------------------------ metas

const GOALS = {
  hipertrofia: { label: 'Hipertrofia', sets: '3–4', reps: '8–12', restSeconds: 75 },
  emagrecimento: { label: 'Emagrecimento', sets: '3', reps: '12–15', restSeconds: 45 },
  iniciante: { label: 'Iniciante', sets: '2–3', reps: '10–15', restSeconds: 75 },
  feminino: { label: 'Feminino', sets: '3–4', reps: '10–15', restSeconds: 60 },
  terceira: { label: 'Terceira idade', sets: '2', reps: '12–15', restSeconds: 90 },
};
const LEVELS = ['iniciante', 'intermediário', 'avançado'];
const EQUIPMENT_LABELS = {
  academia: 'Academia completa',
  halteres: 'Halteres em casa',
  corporal: 'Peso corporal',
};
const EQUIPMENT_ALLOWED = {
  academia: ['maquina', 'barra', 'halter', 'cabo', 'corporal'],
  halteres: ['halter', 'corporal'],
  corporal: ['corporal'],
};

// ------------------------------------------------------------------ classificação
// O catálogo não guarda equipamento/nível, então a classificação é por nome
// (regras por palavra-chave + uma tabela de exceções por id). Cobertura
// verificada contra os 504 exercícios do catálogo.

// Exceções por id (nome ambíguo ou sem palavra-chave de equipamento).
const EQUIPMENT_OVERRIDE = {
  18: 'maquina', // Remada cavalinho
  20: 'barra', // Remada T
  28: 'barra', // Agachamento frontal
  32: 'halter', // Agachamento búlgaro
  36: 'halter', // Agachamento sumô
  45: 'barra', // Levantamento terra romeno
  47: 'maquina', // Glute-ham raise (GHR)
  48: 'barra', // Terra sumô
  49: 'barra', // Elevação pélvica (hip thrust)
  54: 'halter', // Elevação pélvica unilateral
  56: 'halter', // Agachamento búlgaro (glúteos)
  60: 'barra', // Terra romeno
  67: 'halter', // Desenvolvimento Arnold
  69: 'cabo', // Face pull
  72: 'halter', // Elevação lateral sentado
  76: 'barra', // Rosca Scott
  77: 'halter', // Rosca concentrada
  78: 'halter', // Rosca martelo
  79: 'barra', // Rosca inversa
  81: 'barra', // Rosca 21
  82: 'halter', // Rosca no banco inclinado
  86: 'halter', // Tríceps coice
  90: 'barra', // Supino fechado
  104: 'halter', // Giro russo com peso
  106: 'maquina', // Panturrilha sentado
};

function classifyEquipment(ex) {
  if (EQUIPMENT_OVERRIDE[ex.id]) return EQUIPMENT_OVERRIDE[ex.id];
  const n = ' ' + norm(ex.name) + ' ';
  if (/maquina|smith|leg press|peck deck|hack|cadeira|mesa flexora/.test(n)) return 'maquina';
  if (n.includes(' barra fixa ')) return 'corporal';
  if (/polia|cabo|crossover|pulldown/.test(n)) return 'cabo';
  if (/halter/.test(n)) return 'halter';
  if (/barra/.test(n)) return 'barra';
  if (/flexao|prancha|abdominal|mergulho|quatro apoios|isometric[oa]|alongamento|mobilidade|gato vaca|remada invertida|hiperextensao|elevacao de pernas suspenso|dead bug|canivete|bicicleta|crunch|obliquo|infra|supra|afundo reverso|passada/.test(n)) return 'corporal';
  return ex.type === 'mobilidade' || ex.type === 'isométrico' ? 'corporal' : 'halter';
}

const ADVANCED_PATTERNS = [
  /barra fixa/, /flexao nordica/, /glute-ham/, /terra/, /agachamento livre/,
  /agachamento frontal/, /remada curvada/, /bulgaro/, /afundo/, /passada/,
  /hack/, /elevacao de pernas suspenso/, /arnold/, /rosca 21/, /stiff/,
];
const BEGINNER_PATTERNS = [
  /maquina/, /cadeira/, /mesa flexora/, /peck deck/, /crossover/, /puxada/,
  /polia baixa/, /remada invertida/, /hiperextensao/, /crunch/, /prancha/,
  /alongamento/, /mobilidade/, /isometrico/, /sentado/, /concentrada/,
  /quatro apoios/, /mergulho/, /flexao inclinada/, /supino reto na maquina/,
  /panturrilha sentado/, /abdominal/, /gato vaca/, /rotacao toracica/,
];

// 0 = iniciante, 1 = intermediário, 2 = avançado.
function classifyLevel(ex) {
  const n = norm(ex.name);
  if (ADVANCED_PATTERNS.some((re) => re.test(n))) return 2;
  if (BEGINNER_PATTERNS.some((re) => re.test(n))) return 0;
  return 1;
}
function levelOk(ex, level) {
  return classifyLevel(ex) <= LEVELS.indexOf(level);
}

// Composto primeiro na ordem do treino; isolado depois.
const COMPOUND_PATTERNS = [
  /supino/, /agachamento/, /leg press/, /remada/, /puxada/, /terra/,
  /desenvolvimento/, /flexao/, /passada/, /afundo/, /bulgaro/, /hack/,
  /levantamento/, /barra fixa/, /pullover/, /elevacao pelvica/, /stiff/,
];
function isCompound(ex) {
  return COMPOUND_PATTERNS.some((re) => re.test(norm(ex.name)));
}

// ------------------------------------------------------------------ restrições
// Quando um exercício é proibido, o motor escolhe outro do mesmo grupo —
// nunca deixa o treino com buraco sem avisar (o aviso vai em `warnings`).
const BANS = {
  // Joelho: só vale para pernas/glúteos/posterior (a panturrilha no leg
  // press, por exemplo, não é o leg press 45° de quadríceps).
  joelho: {
    groups: ['Quadríceps', 'Glúteos', 'Posterior de coxa'],
    patterns: [/agachamento livre/, /agachamento frontal/, /leg press/, /passada/, /afundo/, /bulgaro/, /agachamento hack/],
  },
  lombar: {
    groups: null,
    patterns: [/terra/, /stiff/, /remada curvada/, /hiperextensao/],
  },
  ombro: {
    groups: null,
    patterns: [/desenvolvimento/, /elevacao lateral/, /remada alta/, /arnold/],
  },
};
function isBanned(ex, restrictions) {
  const n = norm(ex.name);
  for (const r of restrictions || []) {
    const ban = BANS[r];
    if (!ban) continue;
    if (ban.groups && !ban.groups.includes(ex.group_name)) continue;
    if (ban.patterns.some((re) => re.test(n))) return true;
  }
  return false;
}

// ------------------------------------------------------------------ divisões
// Cada dia é uma lista de slots [grupo, papel]: 'c' = composto, 'i' =
// isolado, 'core' = abdômen/mobilidade (sempre por último no dia).
const SPLITS = {
  2: [
    { name: 'Treino A — Corpo inteiro', focus: 'Corpo inteiro', slots: [['Quadríceps', 'c'], ['Peitoral', 'c'], ['Costas', 'c'], ['Ombros', 'i'], ['Bíceps', 'i'], ['Tríceps', 'i'], ['Abdômen', 'core']] },
    { name: 'Treino B — Corpo inteiro', focus: 'Corpo inteiro', slots: [['Posterior de coxa', 'c'], ['Glúteos', 'c'], ['Peitoral', 'i'], ['Costas', 'i'], ['Quadríceps', 'i'], ['Ombros', 'c'], ['Abdômen', 'core']] },
  ],
  3: [
    { name: 'Treino A — Peito e Tríceps', focus: 'Peito e Tríceps', slots: [['Peitoral', 'c'], ['Peitoral', 'c'], ['Peitoral', 'i'], ['Tríceps', 'i'], ['Tríceps', 'i'], ['Abdômen', 'core']] },
    { name: 'Treino B — Costas e Bíceps', focus: 'Costas e Bíceps', slots: [['Costas', 'c'], ['Costas', 'c'], ['Costas', 'i'], ['Bíceps', 'i'], ['Bíceps', 'i'], ['Abdômen', 'core']] },
    { name: 'Treino C — Pernas e Glúteos', focus: 'Pernas e Glúteos', slots: [['Quadríceps', 'c'], ['Quadríceps', 'i'], ['Posterior de coxa', 'c'], ['Glúteos', 'c'], ['Glúteos', 'i'], ['Panturrilha', 'i']] },
  ],
  4: [
    { name: 'Treino A — Peito e Tríceps', focus: 'Peito e Tríceps', slots: [['Peitoral', 'c'], ['Peitoral', 'c'], ['Peitoral', 'i'], ['Tríceps', 'i'], ['Tríceps', 'i'], ['Abdômen', 'core']] },
    { name: 'Treino B — Costas e Bíceps', focus: 'Costas e Bíceps', slots: [['Costas', 'c'], ['Costas', 'c'], ['Costas', 'i'], ['Bíceps', 'i'], ['Bíceps', 'i'], ['Abdômen', 'core']] },
    { name: 'Treino C — Pernas', focus: 'Pernas', slots: [['Quadríceps', 'c'], ['Quadríceps', 'c'], ['Posterior de coxa', 'c'], ['Glúteos', 'c'], ['Panturrilha', 'i'], ['Abdômen', 'core']] },
    { name: 'Treino D — Ombros e Abdômen', focus: 'Ombros e Abdômen', slots: [['Ombros', 'c'], ['Ombros', 'c'], ['Ombros', 'i'], ['Bíceps', 'i'], ['Tríceps', 'i'], ['Abdômen', 'core']] },
  ],
  5: [
    { name: 'Treino A — Peito', focus: 'Peito', slots: [['Peitoral', 'c'], ['Peitoral', 'c'], ['Peitoral', 'i'], ['Peitoral', 'i'], ['Tríceps', 'i'], ['Abdômen', 'core']] },
    { name: 'Treino B — Costas', focus: 'Costas', slots: [['Costas', 'c'], ['Costas', 'c'], ['Costas', 'i'], ['Bíceps', 'i'], ['Bíceps', 'i'], ['Abdômen', 'core']] },
    { name: 'Treino C — Pernas', focus: 'Pernas', slots: [['Quadríceps', 'c'], ['Quadríceps', 'c'], ['Posterior de coxa', 'c'], ['Glúteos', 'c'], ['Panturrilha', 'i'], ['Abdômen', 'core']] },
    { name: 'Treino D — Ombros e Braços', focus: 'Ombros e Braços', slots: [['Ombros', 'c'], ['Ombros', 'c'], ['Ombros', 'i'], ['Bíceps', 'i'], ['Tríceps', 'i'], ['Abdômen', 'core']] },
    { name: 'Treino E — Glúteos e Abdômen', focus: 'Glúteos e Abdômen', slots: [['Glúteos', 'c'], ['Glúteos', 'c'], ['Glúteos', 'i'], ['Quadríceps', 'i'], ['Posterior de coxa', 'i'], ['Abdômen', 'core']] },
  ],
  6: [
    { name: 'Treino A — Push (empurrar)', focus: 'Push', slots: [['Peitoral', 'c'], ['Peitoral', 'c'], ['Ombros', 'c'], ['Tríceps', 'i'], ['Tríceps', 'i'], ['Abdômen', 'core']] },
    { name: 'Treino B — Pull (puxar)', focus: 'Pull', slots: [['Costas', 'c'], ['Costas', 'c'], ['Costas', 'i'], ['Bíceps', 'i'], ['Bíceps', 'i'], ['Abdômen', 'core']] },
    { name: 'Treino C — Pernas', focus: 'Pernas', slots: [['Quadríceps', 'c'], ['Quadríceps', 'c'], ['Posterior de coxa', 'c'], ['Glúteos', 'c'], ['Panturrilha', 'i'], ['Abdômen', 'core']] },
    { name: 'Treino D — Push (empurrar)', focus: 'Push', slots: [['Peitoral', 'c'], ['Peitoral', 'c'], ['Ombros', 'c'], ['Tríceps', 'i'], ['Tríceps', 'i'], ['Abdômen', 'core']] },
    { name: 'Treino E — Pull (puxar)', focus: 'Pull', slots: [['Costas', 'c'], ['Costas', 'c'], ['Costas', 'i'], ['Bíceps', 'i'], ['Bíceps', 'i'], ['Abdômen', 'core']] },
    { name: 'Treino F — Pernas', focus: 'Pernas', slots: [['Quadríceps', 'c'], ['Quadríceps', 'c'], ['Posterior de coxa', 'c'], ['Glúteos', 'c'], ['Panturrilha', 'i'], ['Abdômen', 'core']] },
  ],
};

// Iniciante com 3x/semana treina o corpo inteiro nos 3 dias.
const FULL_BODY_3 = [
  { name: 'Treino A — Corpo inteiro', focus: 'Corpo inteiro', slots: [['Quadríceps', 'c'], ['Peitoral', 'c'], ['Costas', 'c'], ['Ombros', 'i'], ['Abdômen', 'core']] },
  { name: 'Treino B — Corpo inteiro', focus: 'Corpo inteiro', slots: [['Posterior de coxa', 'c'], ['Glúteos', 'c'], ['Peitoral', 'i'], ['Costas', 'i'], ['Abdômen', 'core']] },
  { name: 'Treino C — Corpo inteiro', focus: 'Corpo inteiro', slots: [['Quadríceps', 'i'], ['Peitoral', 'c'], ['Costas', 'c'], ['Bíceps', 'i'], ['Tríceps', 'i'], ['Abdômen', 'core']] },
];

function dayPlansFor(goal, days) {
  if (days === 3 && goal === 'iniciante') return FULL_BODY_3;
  return SPLITS[days];
}

// ------------------------------------------------------------------ foco

const FOCUS_MAP = {
  gluteo: 'Glúteos', gluteos: 'Glúteos', peito: 'Peitoral', costas: 'Costas',
  pernas: 'Quadríceps', braco: 'Bíceps', ombro: 'Ombros', ombros: 'Ombros',
  abdomen: 'Abdômen', triceps: 'Tríceps', biceps: 'Bíceps',
};
const ALL_GROUPS = ['Peitoral', 'Costas', 'Quadríceps', 'Posterior de coxa', 'Glúteos', 'Ombros', 'Bíceps', 'Tríceps', 'Abdômen', 'Panturrilha', 'Mobilidade'];
function normalizeFocus(f) {
  if (!f) return '';
  const n = norm(f);
  if (FOCUS_MAP[n]) return FOCUS_MAP[n];
  return ALL_GROUPS.find((g) => norm(g) === n) || '';
}

// ------------------------------------------------------------------ montagem

// Ajusta a quantidade de slots à duração da sessão (30 min → 5, 45 → 6,
// 60 → 7, 75 → 8). Ao cortar, tira isolados do fim e nunca o core; ao
// completar, repete isolados dos grupos principais do dia.
function fitSlots(slots, target) {
  const out = slots.map((s) => ({ ...s }));
  while (out.length > target) {
    let idx = -1;
    for (let i = out.length - 1; i >= 0; i--) {
      if (out[i].role === 'i') { idx = i; break; }
    }
    if (idx === -1) idx = out.length - 1;
    if (out[idx].role === 'core' && out.filter((s) => s.role === 'core').length === 1 && out.length > 1) {
      idx = out.findIndex((s) => s.role !== 'core');
      if (idx === -1) break;
    }
    out.splice(idx, 1);
  }
  const mainGroups = [...new Set(out.map((s) => s.group))].filter((g) => g !== 'Abdômen' && g !== 'Mobilidade');
  let gi = 0;
  while (out.length < target && mainGroups.length) {
    const g = mainGroups[gi % mainGroups.length];
    // Insere antes do core final (abdômen/mobilidade fecha o treino).
    const insertAt = out.length && out[out.length - 1].role === 'core' ? out.length - 1 : out.length;
    out.splice(insertAt, 0, { group: g, role: 'i' });
    gi++;
  }
  return out;
}

function equipmentOk(ex, equipment) {
  return EQUIPMENT_ALLOWED[equipment].includes(classifyEquipment(ex));
}

// Escolhe um exercício do grupo para o slot: composto primeiro para 'c',
// isolado primeiro para 'i'/'core'; sem repetir no treino e, se possível,
// sem repetir o exercício do dia anterior. Retorna null se não houver
// nenhum candidato (o slot é removido com aviso).
function pickExercise(slot, exercises, opts) {
  const { equipment, level, restrictions, used, prevUsed, allowLevelRelax } = opts;
  const inGroup = exercises.filter((e) => e.group_name === slot.group);
  const tries = [
    (e) => equipmentOk(e, equipment) && levelOk(e, level) && !isBanned(e, restrictions),
  ];
  if (allowLevelRelax) {
    tries.push((e) => equipmentOk(e, equipment) && !isBanned(e, restrictions));
  }
  for (const ok of tries) {
    const pool = inGroup.filter(ok);
    if (!pool.length) continue;
    const fresh = pool.filter((e) => !used.has(e.id));
    if (!fresh.length) continue;
    const notYesterday = fresh.filter((e) => !prevUsed.has(e.id));
    const list = notYesterday.length ? notYesterday : fresh;
    const byRole = slot.role === 'c'
      ? list.filter(isCompound)
      : list.filter((e) => !isCompound(e));
    const picked = byRole[0] || list[0];
    if (picked) return picked;
  }
  return null;
}

// ------------------------------------------------------------------ validação

function validateInput(input) {
  if (!input || typeof input !== 'object') return 'Dados inválidos.';
  if (!GOALS[input.goal]) return 'Objetivo inválido. Use hipertrofia, emagrecimento, iniciante, feminino ou terceira idade.';
  if (!LEVELS.includes(input.level)) return 'Nível inválido. Use iniciante, intermediário ou avançado.';
  const days = Number(input.daysPerWeek);
  if (!Number.isInteger(days) || days < 2 || days > 6) return 'Dias por semana deve ser de 2 a 6.';
  if (![30, 45, 60, 75].includes(Number(input.sessionMinutes))) return 'Duração da sessão deve ser 30, 45, 60 ou 75 minutos.';
  if (!EQUIPMENT_ALLOWED[input.equipment]) return 'Equipamento inválido. Use academia, halteres ou corporal.';
  if (input.restrictions !== undefined && !Array.isArray(input.restrictions)) return 'Restrições inválidas.';
  for (const r of input.restrictions || []) {
    if (!BANS[r]) return `Restrição inválida: ${r}.`;
  }
  if (input.focus && !normalizeFocus(input.focus)) return 'Foco inválido.';
  return null;
}

// ------------------------------------------------------------------ geração

function generate(input, exercises) {
  const goal = GOALS[input.goal];
  const level = input.level;
  const days = Number(input.daysPerWeek);
  const minutes = Number(input.sessionMinutes);
  const equipment = input.equipment;
  const restrictions = input.restrictions || [];
  const focus = normalizeFocus(input.focus) || (input.goal === 'feminino' ? 'Glúteos' : '');
  const target = { 30: 5, 45: 6, 60: 7, 75: 8 }[minutes];
  const warnings = [];
  const plans = dayPlansFor(input.goal, days);

  const workouts = [];
  let prevUsed = new Set();
  for (const plan of plans) {
    let slots = plan.slots.map(([group, role]) => ({ group, role }));
    // Terceira idade: mobilidade abre cada treino.
    if (input.goal === 'terceira') slots.unshift({ group: 'Mobilidade', role: 'core' });
    slots = fitSlots(slots, target);
    // Foco extra: troca um isolado do dia pelo grupo de foco, sem mudar a
    // quantidade de exercícios.
    if (focus && !slots.some((s) => s.group === focus)) {
      for (let i = slots.length - 1; i >= 0; i--) {
        if (slots[i].role === 'i') { slots[i] = { group: focus, role: 'i' }; break; }
      }
    }

    const used = new Set();
    const items = [];
    for (const slot of slots) {
      const picked = pickExercise(slot, exercises, {
        equipment,
        level,
        restrictions,
        used,
        prevUsed,
        // Terceira idade nunca relaxa o nível (segurança primeiro).
        allowLevelRelax: input.goal !== 'terceira',
      });
      if (!picked) {
        warnings.push(`Sem exercício de ${slot.group} disponível para este aluno no ${plan.name} — o exercício foi removido.`);
        continue;
      }
      used.add(picked.id);
      items.push({
        exerciseId: picked.id,
        name: picked.name,
        group: picked.group_name,
        type: picked.type || null,
        videoId: picked.video_id || null,
        youtubeUrl: picked.youtube_url || null,
        sets: goal.sets,
        reps: goal.reps,
        restSeconds: goal.restSeconds,
      });
    }
    if (items.length < 3) {
      warnings.push(`O ${plan.name} ficou com poucos exercícios (${items.length}). Revise o equipamento ou as restrições.`);
    }
    workouts.push({
      name: plan.name,
      focus: plan.focus,
      cardio: input.goal === 'emagrecimento'
        ? 'Finalize com 10–15 min de esteira ou bike em ritmo moderado.'
        : null,
      items,
    });
    prevUsed = used;
  }

  // Avisos de restrição com a voz zoeira da casa (claros, mas engraçados).
  const RESTRICTION_LINES = {
    joelho: 'Troquei os exercícios pesados de perna por opções mais leves. Seu joelho mandou agradecer.',
    lombar: 'Tirei os levantamentos pesados que castigam a lombar. Ela agradece em silêncio.',
    ombro: 'Desenvolvimento e elevação lateral saíram do plano. Seu ombro ganhou folga.',
  };
  for (const r of restrictions) {
    if (RESTRICTION_LINES[r]) warnings.unshift(RESTRICTION_LINES[r]);
  }

  return {
    goal: input.goal,
    goalLabel: goal.label,
    level,
    daysPerWeek: days,
    sessionMinutes: minutes,
    equipment,
    equipmentLabel: EQUIPMENT_LABELS[equipment],
    restrictions,
    focus,
    prescription: { sets: goal.sets, reps: goal.reps, restSeconds: goal.restSeconds },
    workouts,
    warnings,
  };
}

module.exports = {
  GOALS, LEVELS, EQUIPMENT_LABELS, EQUIPMENT_ALLOWED, BANS,
  norm, classifyEquipment, classifyLevel, isCompound, isBanned,
  normalizeFocus, validateInput, generate,
};
