// ai_diet.js — IA que monta a dieta (motor por regras, custo zero).
//
// Mesmo padrão da IA que monta o treino (ai_workout.js): sem API externa,
// sem chave. Calcula a meta de calorias/macros (Mifflin-St Jeor + fator de
// atividade + ajuste por objetivo) e monta as refeições escolhendo alimentos
// da base local (server/data/foods.json), respeitando restrições. Gera sem
// salvar: o personal revisa, ajusta no editor e só então aplica ao aluno.
// O plano nunca substitui um nutricionista — isso é avisado na tela.

'use strict';

const diet = require('./diet');

// ------------------------------------------------------------------ metas

const GOALS = {
  emagrecimento: { label: 'Emagrecimento', kcalFactor: 0.8, proteinPerKg: 2.2, fatPerKg: 0.7 },
  hipertrofia: { label: 'Hipertrofia', kcalFactor: 1.12, proteinPerKg: 2.0, fatPerKg: 0.9 },
  manutencao: { label: 'Manutenção', kcalFactor: 1.0, proteinPerKg: 1.8, fatPerKg: 0.8 },
};
const ACTIVITY = {
  sedentario: { label: 'Sedentário', factor: 1.2 },
  leve: { label: 'Leve (1–3x/semana)', factor: 1.375 },
  moderado: { label: 'Moderado (3–5x/semana)', factor: 1.55 },
  alto: { label: 'Alto (6–7x/semana)', factor: 1.725 },
  atleta: { label: 'Atleta / trabalho físico', factor: 1.9 },
};
const RESTRICTIONS = {
  sem_lactose: 'Sem lactose',
  vegetariano: 'Vegetariano',
  vegano: 'Vegano',
  sem_gluten: 'Sem glúten',
};

// Minúsculas, sem acento — para casar nomes de alimentos digitados.
function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// ------------------------------------------------------------------ alimentos
// Pools por papel na refeição. Cada entrada: [nome na base, gramas mín, máx].
// A classificação é por nome (a base guarda só macros), igual ao ai_workout.

const POOLS = {
  proteinMain: [
    ['Peito de frango grelhado', 80, 300], ['Carne patinho grelhado', 80, 280],
    ['Tilápia grelhada', 100, 300], ['Frango desfiado cozido', 80, 300],
    ['Carne moída (patinho) refogada', 80, 280], ['Atum em água (lata)', 80, 200],
    ['Sardinha grelhada', 80, 200], ['Lombo de porco grelhado', 80, 280],
    ['Salmão grelhado', 80, 220], ['Camarão cozido', 80, 250],
    ['Tofu', 100, 300], ['Proteína de soja texturizada', 30, 80],
    ['Ovo inteiro', 50, 200],
  ],
  proteinBreakfast: [
    ['Ovo inteiro', 50, 200], ['Queijo minas frescal', 30, 90],
    ['Queijo cottage', 50, 150], ['Ricota', 40, 120],
    ['Iogurte grego natural', 100, 250], ['Iogurte natural', 120, 300],
    ['Peito de peru', 40, 100], ['Tofu', 80, 200],
  ],
  proteinSnack: [
    ['Whey protein', 30, 60], ['Iogurte grego natural', 100, 300],
    ['Iogurte natural', 120, 340], ['Queijo cottage', 50, 200],
    ['Ricota', 40, 150], ['Ovo inteiro', 50, 150],
    ['Leite integral', 150, 400], ['Leite desnatado', 150, 350],
    ['Bebida de soja', 150, 350], ['Tofu', 80, 200],
  ],
  carbMain: [
    ['Arroz branco cozido', 80, 500], ['Arroz integral cozido', 80, 500],
    ['Batata-doce cozida', 100, 500], ['Batata inglesa cozida', 100, 500],
    ['Mandioca cozida', 80, 450], ['Macarrão cozido', 80, 450],
    ['Macarrão integral cozido', 80, 450], ['Quinoa cozida', 80, 450],
    ['Mandioquinha cozida', 100, 500], ['Inhame cozido', 100, 500],
    ['Abóbora cozida', 100, 500], ['Milho verde cozido', 80, 400],
  ],
  carbBreakfast: [
    ['Pão de forma integral', 25, 150], ['Pão francês', 50, 150],
    ['Tapioca (goma)', 40, 200], ['Cuscuz de milho', 80, 350],
    ['Aveia em flocos', 20, 80], ['Granola', 20, 80],
  ],
  legume: [
    ['Feijão carioca cozido', 60, 300], ['Feijão preto cozido', 60, 300],
    ['Feijão fradinho cozido', 60, 300], ['Lentilha cozida', 60, 300],
    ['Grão-de-bico cozido', 60, 300], ['Ervilha cozida', 60, 250],
    ['Soja cozida', 60, 200],
  ],
  fruit: [
    ['Banana prata', 80, 200], ['Maçã', 100, 200], ['Mamão', 100, 250],
    ['Morango', 100, 250], ['Abacaxi', 100, 250], ['Laranja', 100, 250],
    ['Manga', 100, 200], ['Kiwi', 80, 180], ['Pera', 100, 200],
    ['Uva', 80, 200], ['Goiaba', 80, 200], ['Tangerina', 80, 200],
    ['Melancia', 150, 350],
  ],
  veg: [
    ['Brócolis cozido', 60, 200], ['Cenoura crua', 50, 150],
    ['Alface', 40, 120], ['Tomate', 50, 150], ['Couve refogada', 50, 150],
    ['Abobrinha cozida', 60, 200], ['Couve-flor cozida', 60, 200],
    ['Beterraba cozida', 60, 180], ['Vagem cozida', 60, 180],
    ['Espinafre cozido', 50, 150], ['Pepino', 50, 150],
    ['Chuchu cozido', 60, 200], ['Berinjela cozida', 60, 200],
    ['Repolho cru', 50, 150],
  ],
  fat: [
    ['Azeite de oliva', 5, 15], ['Pasta de amendoim', 15, 45],
    ['Castanha-do-pará', 10, 30], ['Amendoim torrado', 15, 45],
    ['Abacate', 50, 150], ['Nozes', 10, 35], ['Amêndoas', 10, 35],
    ['Semente de chia', 10, 30], ['Linhaça', 10, 30],
  ],
};

// Alimentos removidos por restrição (nomes canônicos da base).
const MEATS = [
  'Peito de frango grelhado', 'Frango desfiado cozido', 'Carne patinho grelhado',
  'Carne moída (patinho) refogada', 'Tilápia grelhada', 'Salmão grelhado',
  'Atum em água (lata)', 'Sardinha grelhada', 'Lombo de porco grelhado',
  'Camarão cozido', 'Peito de peru', 'Presunto',
];
const DAIRY = [
  'Iogurte natural', 'Iogurte grego natural', 'Queijo minas frescal',
  'Queijo cottage', 'Ricota', 'Queijo muçarela', 'Leite integral',
  'Leite desnatado', 'Requeijão', 'Manteiga', 'Whey protein',
];
const ANIMAL = [...MEATS, ...DAIRY, 'Ovo inteiro', 'Clara de ovo', 'Mel'];
const GLUTEN = [
  'Pão francês', 'Pão de forma integral', 'Macarrão cozido',
  'Macarrão integral cozido', 'Aveia em flocos', 'Granola',
];
const BANNED_BY_RESTRICTION = {
  sem_lactose: DAIRY,
  vegetariano: MEATS,
  vegano: ANIMAL,
  sem_gluten: GLUTEN,
};

// Avisos de restrição com a voz zoeira da casa (claros, mas engraçados).
const RESTRICTION_LINES = {
  sem_lactose: 'Tirei os laticínios do plano. A lactose que lute.',
  vegetariano: 'Nada de carne no plano — a proteína vem do ovo, do tofu e das leguminosas, que também sabem trabalhar.',
  vegano: 'Plano 100% vegetal: tofu e leguminosas assumiram o turno da proteína.',
  sem_gluten: 'Glúten ficou de fora. O pãozinho vai ter que superar.',
};

// ------------------------------------------------------------------ refeições
// Estrutura por número de refeições: nome, fatia das calorias do dia e
// papéis (slots) de cada refeição.

const MEAL_PLANS = {
  3: [
    { name: 'Café da manhã', share: 0.3, slots: ['proteinBreakfast', 'carbBreakfast', 'fruit', 'fat'] },
    { name: 'Almoço', share: 0.4, slots: ['proteinMain', 'carbMain', 'legume', 'veg', 'fat'] },
    { name: 'Jantar', share: 0.3, slots: ['proteinMain', 'carbMain', 'veg', 'veg'] },
  ],
  4: [
    { name: 'Café da manhã', share: 0.25, slots: ['proteinBreakfast', 'carbBreakfast', 'fruit', 'fat'] },
    { name: 'Almoço', share: 0.35, slots: ['proteinMain', 'carbMain', 'legume', 'veg', 'fat'] },
    { name: 'Lanche da tarde', share: 0.15, slots: ['proteinSnack', 'fruit'] },
    { name: 'Jantar', share: 0.25, slots: ['proteinMain', 'carbMain', 'veg'] },
  ],
  5: [
    { name: 'Café da manhã', share: 0.22, slots: ['proteinBreakfast', 'carbBreakfast', 'fruit', 'fat'] },
    { name: 'Lanche da manhã', share: 0.1, slots: ['proteinSnack', 'fruit'] },
    { name: 'Almoço', share: 0.33, slots: ['proteinMain', 'carbMain', 'legume', 'veg', 'fat'] },
    { name: 'Lanche da tarde', share: 0.12, slots: ['proteinSnack', 'carbBreakfast'] },
    { name: 'Jantar', share: 0.23, slots: ['proteinMain', 'carbMain', 'veg'] },
  ],
  6: [
    { name: 'Café da manhã', share: 0.2, slots: ['proteinBreakfast', 'carbBreakfast', 'fruit', 'fat'] },
    { name: 'Lanche da manhã', share: 0.1, slots: ['proteinSnack', 'fruit'] },
    { name: 'Almoço', share: 0.3, slots: ['proteinMain', 'carbMain', 'legume', 'veg', 'fat'] },
    { name: 'Lanche da tarde', share: 0.12, slots: ['proteinSnack', 'carbBreakfast'] },
    { name: 'Jantar', share: 0.2, slots: ['proteinMain', 'carbMain', 'veg'] },
    { name: 'Ceia', share: 0.08, slots: ['proteinSnack', 'fat'] },
  ],
};

// Fatia inicial das calorias da refeição por papel (ponto de partida do
// ajuste fino de porções).
const SLOT_SHARE = {
  proteinMain: 0.38, proteinBreakfast: 0.35, proteinSnack: 0.55,
  carbMain: 0.42, carbBreakfast: 0.45, legume: 0.12, fruit: 0.2,
  veg: 0.04, fat: 0.06,
};
const PROTEIN_SLOTS = ['proteinMain', 'proteinBreakfast', 'proteinSnack'];
const CARB_SLOTS = ['carbMain', 'carbBreakfast', 'fruit', 'legume'];

// ------------------------------------------------------------------ validação

function validateInput(input) {
  if (!input || typeof input !== 'object') return 'Dados inválidos.';
  if (!GOALS[input.goal]) return 'Objetivo inválido. Use emagrecimento, hipertrofia ou manutenção.';
  const sex = norm(input.sex);
  if (!['masculino', 'feminino', 'm', 'f'].includes(sex)) return 'Sexo inválido. Use masculino ou feminino.';
  const weight = Number(input.weightKg);
  if (!Number.isFinite(weight) || weight < 30 || weight > 300) return 'Peso deve ser de 30 a 300 kg.';
  const height = Number(input.heightCm);
  if (!Number.isFinite(height) || height < 120 || height > 230) return 'Altura deve ser de 120 a 230 cm.';
  const age = Number(input.age);
  if (!Number.isInteger(age) || age < 10 || age > 100) return 'Idade deve ser de 10 a 100 anos.';
  if (!ACTIVITY[input.activity]) return 'Nível de atividade inválido.';
  const meals = Number(input.mealsPerDay);
  if (!Number.isInteger(meals) || meals < 3 || meals > 6) return 'Refeições por dia deve ser de 3 a 6.';
  if (input.restrictions !== undefined && !Array.isArray(input.restrictions)) return 'Restrições inválidas.';
  for (const r of input.restrictions || []) {
    if (!RESTRICTIONS[r]) return `Restrição inválida: ${r}.`;
  }
  if (input.avoidFoods !== undefined && !Array.isArray(input.avoidFoods)) return 'Alimentos a evitar inválidos.';
  if ((input.avoidFoods || []).length > 20) return 'No máximo 20 alimentos a evitar.';
  return null;
}

// ------------------------------------------------------------------ geração

// Semente simples a partir das entradas: mesmo aluno/objetivo gera o mesmo
// plano (previsível), alunos diferentes ganham variedade de alimentos.
function seedFrom(input) {
  const s = [input.goal, input.sex, input.weightKg, input.heightCm, input.age,
    input.activity, input.mealsPerDay, (input.restrictions || []).join(',')].join('|');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

function clampGrams(g, min, max) {
  return Math.min(max, Math.max(min, g));
}

function generate(input) {
  const goal = GOALS[input.goal];
  const sex = norm(input.sex).startsWith('f') ? 'feminino' : 'masculino';
  const weight = Number(input.weightKg);
  const height = Number(input.heightCm);
  const age = Number(input.age);
  const mealsPerDay = Number(input.mealsPerDay);
  const restrictions = input.restrictions || [];
  const warnings = [];

  // Meta calórica: Mifflin-St Jeor + atividade + ajuste do objetivo.
  const bmr = Math.round(10 * weight + 6.25 * height - 5 * age + (sex === 'masculino' ? 5 : -161));
  const tdee = Math.round(bmr * ACTIVITY[input.activity].factor);
  let targetKcal = Math.round((tdee * goal.kcalFactor) / 10) * 10;
  // Piso de segurança: nunca montar plano abaixo de 1200 kcal.
  if (targetKcal < 1200) {
    targetKcal = 1200;
    warnings.push('A meta calculada ficou abaixo de 1200 kcal e foi ajustada para o piso de segurança. Para déficit maior, o aluno precisa de acompanhamento de nutricionista.');
  }
  if (targetKcal > 6000) targetKcal = 6000;

  // Macros-alvo: proteína e gordura por kg; o resto é carboidrato.
  let proteinTarget = Math.round(goal.proteinPerKg * weight);
  const proteinCap = Math.floor((targetKcal * 0.35) / 4);
  if (proteinTarget > proteinCap) proteinTarget = proteinCap;
  let fatTarget = Math.round(goal.fatPerKg * weight);
  const fatCap = Math.floor((targetKcal * 0.35) / 9);
  if (fatTarget > fatCap) fatTarget = fatCap;
  let carbsTarget = Math.round((targetKcal - proteinTarget * 4 - fatTarget * 9) / 4);
  if (carbsTarget < 80) {
    // Protege o mínimo de carboidrato tirando da gordura.
    fatTarget = Math.max(30, Math.floor((targetKcal - proteinTarget * 4 - 80 * 4) / 9));
    carbsTarget = Math.round((targetKcal - proteinTarget * 4 - fatTarget * 9) / 4);
  }

  // Alimentos proibidos: restrições + lista do personal.
  const banned = new Set();
  for (const r of restrictions) {
    for (const name of BANNED_BY_RESTRICTION[r] || []) banned.add(norm(name));
    if (RESTRICTION_LINES[r]) warnings.push(RESTRICTION_LINES[r]);
  }
  const foods = diet.foodsPublic();
  const foodByNorm = new Map(foods.map((f) => [norm(f.name), f]));
  // "Evitar frango" tira todas as variações de frango da base, não só uma:
  // bane o alimento casado e qualquer outro que compartilhe a palavra
  // distintiva dele (ignorando preparo/genéricos como "cozido" ou "peito").
  const GENERIC_TOKENS = new Set(['de', 'da', 'do', 'em', 'cozido', 'cozida', 'grelhado',
    'grelhada', 'refogado', 'refogada', 'desfiado', 'inteiro', 'natural', 'integral',
    'forma', 'peito', 'cru', 'cruz', 'crua', 'torrado', 'torrada', 'frescal']);
  for (const raw of input.avoidFoods || []) {
    const n = norm(raw);
    if (!n) continue;
    const hits = foods.filter((f) => norm(f.name) === n || norm(f.name).includes(n));
    if (!hits.length) {
      warnings.push(`Não encontrei "${String(raw).trim()}" na base de alimentos, então ele não entrou no plano de qualquer forma.`);
      continue;
    }
    const tokens = new Set();
    for (const hit of hits) {
      banned.add(norm(hit.name));
      for (const tok of norm(hit.name).split(' ')) {
        if (tok.length > 3 && !GENERIC_TOKENS.has(tok)) tokens.add(tok);
      }
    }
    for (const f of foods) {
      const parts = norm(f.name).split(' ');
      if (parts.some((tok) => tokens.has(tok))) banned.add(norm(f.name));
    }
  }

  const seed = seedFrom(input);
  const usedCount = new Map();
  // Escolhe do pool rodando a partir da semente, preferindo alimento ainda
  // não usado no dia (variedade) e respeitando os proibidos.
  function pick(slot, mealIdx) {
    let pool = (POOLS[slot] || []).filter(([name]) => !banned.has(norm(name)));
    if (!pool.length) return null;
    if (PROTEIN_SLOTS.includes(slot)) {
      const dense = pool.filter(([name]) => (foodByNorm.get(norm(name)) || {}).protein >= 10);
      if (dense.length >= 2) pool = dense;
    }
    const start = (seed + mealIdx * 7 + slot.length * 13) % pool.length;
    for (let k = 0; k < pool.length; k++) {
      const cand = pool[(start + k) % pool.length];
      if (!usedCount.get(cand[0])) {
        usedCount.set(cand[0], 1);
        return cand;
      }
    }
    const cand = pool[start];
    usedCount.set(cand[0], (usedCount.get(cand[0]) || 0) + 1);
    return cand;
  }

  // Monta as refeições com porções iniciais pela fatia de calorias do papel.
  // Metas muito altas (atleta em hipertrofia) ganham um carboidrato extra
  // no almoço e no jantar, senão as porções travam no teto antes da meta.
  const plan = MEAL_PLANS[mealsPerDay].map((m) => ({ ...m, slots: [...m.slots] }));
  if (targetKcal > 3400) {
    for (const m of plan) {
      if (m.name === 'Almoço' || m.name === 'Jantar') m.slots.push('carbMain');
    }
  }
  const meals = plan.map((m, mi) => {
    const mealKcal = targetKcal * m.share;
    const shareSum = m.slots.reduce((acc, s) => acc + (SLOT_SHARE[s] || 0.1), 0);
    const items = [];
    for (const slot of m.slots) {
      const cand = pick(slot, mi);
      if (!cand) {
        warnings.push(`Sem alimento disponível para um item do ${m.name} com essas restrições — revise o plano no editor.`);
        continue;
      }
      const [name, min, max] = cand;
      const food = foodByNorm.get(norm(name));
      const slotKcal = mealKcal * ((SLOT_SHARE[slot] || 0.1) / shareSum);
      const grams = clampGrams((slotKcal / food.kcal) * 100, min, max);
      items.push({ food: name, grams: Math.round(grams), slot, min, max });
    }
    return { name: m.name, items };
  });

  // Ajuste fino iterativo: primeiro a proteína (porções dos papéis de
  // proteína), depois as calorias (porções dos papéis de carboidrato).
  const allItems = meals.flatMap((m) => m.items);
  function totalsNow() {
    return diet.enrichPlan({ name: 'x', goal: input.goal, targetKcal, meals }).totals;
  }
  function scaleSlots(slots, factor) {
    for (const it of allItems) {
      if (!slots.includes(it.slot)) continue;
      it.grams = clampGrams(it.grams * factor, it.min, it.max);
    }
  }
  for (let i = 0; i < 140; i++) {
    const t = totalsNow();
    const pErr = proteinTarget - t.protein;
    const kErr = targetKcal - t.kcal;
    if (Math.abs(pErr) <= proteinTarget * 0.03 && Math.abs(kErr) <= targetKcal * 0.015) break;
    if (Math.abs(pErr) > proteinTarget * 0.03 && t.protein > 0) {
      scaleSlots(PROTEIN_SLOTS, 1 + (pErr / t.protein) * 0.5);
    }
    const t2 = totalsNow();
    const kErr2 = targetKcal - t2.kcal;
    if (Math.abs(kErr2) > targetKcal * 0.015 && t2.kcal > 0) {
      // Carboidrato absorve a diferença; se travar nos limites, gordura ajuda.
      const before = allItems.map((it) => it.grams);
      scaleSlots(CARB_SLOTS, 1 + (kErr2 / t2.kcal) * 0.6);
      const moved = allItems.some((it, idx) => it.grams !== before[idx]);
      if (!moved) scaleSlots(['fat'], 1 + (kErr2 / t2.kcal) * 0.8);
    }
  }
  // Fase 2: aproxima a gordura da meta trocando calorias com o carboidrato
  // (sobe a gordura e tira o equivalente do carbo, mantendo o total).
  for (let i = 0; i < 40; i++) {
    const t = totalsNow();
    const fErr = fatTarget - t.fat;
    if (Math.abs(fErr) <= fatTarget * 0.12) break;
    if (t.fat <= 0) break;
    const before = allItems.map((it) => it.grams);
    scaleSlots(['fat'], 1 + (fErr / t.fat) * 0.7);
    if (allItems.every((it, idx) => it.grams === before[idx])) break;
    const t2 = totalsNow();
    const kErr = targetKcal - t2.kcal;
    if (Math.abs(kErr) > targetKcal * 0.015 && t2.kcal > 0) {
      scaleSlots(CARB_SLOTS, 1 + (kErr / t2.kcal) * 0.8);
    }
  }
  // Trim final: fecha as calorias mexendo em carbo/gordura/fruta/leguminosa
  // e, se ainda sobrar diferença com a proteína folgada, na proteína também.
  for (let i = 0; i < 60; i++) {
    const t = totalsNow();
    const kErr = targetKcal - t.kcal;
    if (Math.abs(kErr) <= targetKcal * 0.015) break;
    const before = allItems.map((it) => it.grams);
    scaleSlots([...CARB_SLOTS, 'fat'], 1 + (kErr / t.kcal) * 0.6);
    const moved = allItems.some((it, idx) => it.grams !== before[idx]);
    if (!moved && t.protein > proteinTarget * 0.92) {
      scaleSlots(PROTEIN_SLOTS, 1 + (kErr / t.kcal) * 0.6);
    }
  }
  // Arredonda para múltiplos de 5g (quantidade de cozinha de verdade).
  for (const it of allItems) {
    it.grams = clampGrams(Math.round(it.grams / 5) * 5, it.min, it.max);
    delete it.slot; delete it.min; delete it.max;
  }

  const enriched = diet.enrichPlan({
    name: `Dieta IA — ${goal.label} ${targetKcal} kcal`,
    goal: input.goal,
    targetKcal,
    meals,
  });
  const t = enriched.totals;
  if (Math.abs(t.kcal - targetKcal) > targetKcal * 0.07) {
    warnings.push(`O plano fechou em ${Math.round(t.kcal)} kcal para uma meta de ${targetKcal} kcal — ajuste as porções no editor antes de aplicar.`);
  }
  if (t.protein < proteinTarget * 0.85) {
    warnings.push(`A proteína fechou em ${t.protein}g para uma meta de ${proteinTarget}g — considere reforçar uma fonte de proteína no editor.`);
  }

  return {
    goal: input.goal,
    goalLabel: goal.label,
    sex,
    weightKg: weight,
    heightCm: height,
    age,
    activity: input.activity,
    activityLabel: ACTIVITY[input.activity].label,
    mealsPerDay,
    restrictions,
    bmr,
    tdee,
    targetKcal,
    macrosTarget: { protein: proteinTarget, carbs: carbsTarget, fat: fatTarget },
    name: enriched.name,
    meals: enriched.meals,
    totals: enriched.totals,
    warnings,
  };
}

module.exports = { GOALS, ACTIVITY, RESTRICTIONS, validateInput, generate };
