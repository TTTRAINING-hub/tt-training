// diet.js — Módulo de dieta v1 do TT Training (custo zero).
//
// Base de alimentos brasileira (TACO/Unicamp, valores aproximados por 100g),
// 3 modelos prontos de plano alimentar e cálculo de macros. Sem API externa.
// Um nutricionista real pode plugar depois; o plano nunca substitui um
// nutricionista — isso é avisado na tela do plano.

'use strict';

const fs = require('fs');
const path = require('path');

const FOODS_FILE = path.join(__dirname, 'data', 'foods.json');
const raw = JSON.parse(fs.readFileSync(FOODS_FILE, 'utf8'));
const FOODS = raw.foods;
const FOODS_NOTE = raw.note || 'Valores aproximados.';

// Nome normalizado (sem acento, minúsculas) para casar o alimento digitado.
function normName(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const FOOD_BY_NAME = new Map(FOODS.map((f) => [normName(f.name), f]));

function round1(n) {
  return Math.round(n * 10) / 10;
}

// Macros de um item (alimento + gramas). Devolve null se o alimento não existe.
function computeItemMacros(foodName, grams) {
  const f = FOOD_BY_NAME.get(normName(foodName));
  if (!f) return null;
  const k = Number(grams) / 100;
  return {
    kcal: round1(f.kcal * k),
    protein: round1(f.protein * k),
    carbs: round1(f.carbs * k),
    fat: round1(f.fat * k),
  };
}

function sumMacros(list) {
  const t = { kcal: 0, protein: 0, carbs: 0, fat: 0 };
  for (const m of list) {
    if (!m) continue;
    t.kcal += m.kcal || 0;
    t.protein += m.protein || 0;
    t.carbs += m.carbs || 0;
    t.fat += m.fat || 0;
  }
  t.kcal = round1(t.kcal);
  t.protein = round1(t.protein);
  t.carbs = round1(t.carbs);
  t.fat = round1(t.fat);
  return t;
}

// Enriquecimento: cada item ganha macros calculadas; cada refeição e o plano
// ganham totais. Não altera os dados originais.
function enrichMeal(meal) {
  const items = (meal.items || []).map((it) => ({
    food: it.food,
    grams: it.grams,
    macros: computeItemMacros(it.food, it.grams),
  }));
  return { name: meal.name, items, totals: sumMacros(items.map((i) => i.macros)) };
}

function enrichPlan(plan) {
  const meals = (plan.meals || []).map(enrichMeal);
  return {
    id: plan.id || null,
    trainerId: plan.trainerId || null,
    name: plan.name,
    goal: plan.goal,
    targetKcal: plan.targetKcal,
    description: plan.description || null,
    templateId: plan.templateId || null,
    assignedStudentIds: plan.assignedStudentIds || null,
    meals,
    totals: sumMacros(meals.map((m) => m.totals)),
    createdAt: plan.createdAt || null,
  };
}

// ------------------------------------------------------------------ modelos

const GOALS = {
  emagrecimento: 'Emagrecimento',
  hipertrofia: 'Hipertrofia',
  manutencao: 'Manutenção',
  personalizado: 'Personalizado',
};

const DIET_TEMPLATES = [
  {
    id: 'tpl-emagrecimento',
    name: 'Emagrecimento',
    goal: 'emagrecimento',
    targetKcal: 1600,
    description: 'Déficit calórico com bastante proteína para preservar massa magra.',
    meals: [
      {
        name: 'Café da manhã',
        items: [
          { food: 'Pão de forma integral', grams: 50 },
          { food: 'Ovo inteiro', grams: 100 },
          { food: 'Café preto', grams: 200 },
        ],
      },
      {
        name: 'Lanche da manhã',
        items: [
          { food: 'Iogurte natural', grams: 170 },
          { food: 'Banana prata', grams: 100 },
        ],
      },
      {
        name: 'Almoço',
        items: [
          { food: 'Arroz branco cozido', grams: 150 },
          { food: 'Feijão carioca cozido', grams: 100 },
          { food: 'Peito de frango grelhado', grams: 150 },
          { food: 'Alface', grams: 50 },
          { food: 'Tomate', grams: 50 },
          { food: 'Azeite de oliva', grams: 5 },
        ],
      },
      {
        name: 'Lanche da tarde',
        items: [
          { food: 'Tapioca (goma)', grams: 80 },
          { food: 'Queijo minas frescal', grams: 30 },
        ],
      },
      {
        name: 'Jantar',
        items: [
          { food: 'Batata-doce cozida', grams: 150 },
          { food: 'Tilápia grelhada', grams: 150 },
          { food: 'Brócolis cozido', grams: 100 },
        ],
      },
    ],
  },
  {
    id: 'tpl-hipertrofia',
    name: 'Hipertrofia',
    goal: 'hipertrofia',
    targetKcal: 2800,
    description: 'Superávit calórico com alta proteína para ganho de massa muscular.',
    meals: [
      {
        name: 'Café da manhã',
        items: [
          { food: 'Pão de forma integral', grams: 100 },
          { food: 'Ovo inteiro', grams: 150 },
          { food: 'Aveia em flocos', grams: 20 },
          { food: 'Banana prata', grams: 100 },
        ],
      },
      {
        name: 'Lanche da manhã',
        items: [
          { food: 'Whey protein', grams: 30 },
          { food: 'Pão de forma integral', grams: 50 },
        ],
      },
      {
        name: 'Almoço',
        items: [
          { food: 'Arroz branco cozido', grams: 150 },
          { food: 'Feijão carioca cozido', grams: 150 },
          { food: 'Carne patinho grelhado', grams: 200 },
          { food: 'Batata inglesa cozida', grams: 150 },
        ],
      },
      {
        name: 'Pré-treino',
        items: [
          { food: 'Tapioca (goma)', grams: 100 },
          { food: 'Frango desfiado cozido', grams: 100 },
        ],
      },
      {
        name: 'Jantar',
        items: [
          { food: 'Macarrão cozido', grams: 150 },
          { food: 'Carne moída (patinho) refogada', grams: 150 },
          { food: 'Brócolis cozido', grams: 100 },
        ],
      },
      {
        name: 'Ceia',
        items: [
          { food: 'Iogurte natural', grams: 200 },
          { food: 'Granola', grams: 30 },
        ],
      },
    ],
  },
  {
    id: 'tpl-manutencao',
    name: 'Manutenção',
    goal: 'manutencao',
    targetKcal: 2200,
    description: 'Equilíbrio para manter o peso e a energia do dia a dia.',
    meals: [
      {
        name: 'Café da manhã',
        items: [
          { food: 'Pão francês', grams: 50 },
          { food: 'Ovo inteiro', grams: 100 },
          { food: 'Café preto', grams: 200 },
        ],
      },
      {
        name: 'Lanche da manhã',
        items: [
          { food: 'Iogurte natural', grams: 170 },
          { food: 'Mamão', grams: 150 },
        ],
      },
      {
        name: 'Almoço',
        items: [
          { food: 'Arroz branco cozido', grams: 250 },
          { food: 'Feijão carioca cozido', grams: 100 },
          { food: 'Peito de frango grelhado', grams: 180 },
          { food: 'Alface', grams: 50 },
          { food: 'Tomate', grams: 50 },
          { food: 'Azeite de oliva', grams: 5 },
        ],
      },
      {
        name: 'Lanche da tarde',
        items: [
          { food: 'Tapioca (goma)', grams: 60 },
          { food: 'Queijo minas frescal', grams: 30 },
          { food: 'Banana prata', grams: 100 },
        ],
      },
      {
        name: 'Jantar',
        items: [
          { food: 'Batata-doce cozida', grams: 150 },
          { food: 'Tilápia grelhada', grams: 150 },
          { food: 'Brócolis cozido', grams: 100 },
          { food: 'Cenoura crua', grams: 50 },
        ],
      },
      {
        name: 'Ceia',
        items: [
          { food: 'Leite integral', grams: 200 },
          { food: 'Aveia em flocos', grams: 20 },
          { food: 'Castanha-do-pará', grams: 15 },
        ],
      },
    ],
  },
];

function templatesPublic() {
  return DIET_TEMPLATES.map((t) =>
    enrichPlan({ ...t, templateId: t.id, trainerId: null })
  );
}

// ------------------------------------------------------------------ validação

// Valida e normaliza o corpo de criação/edição de plano.
// Devolve { plan } ou { error }.
function validatePlanInput(body) {
  const name = String((body || {}).name || '').trim();
  if (name.length < 2 || name.length > 80) {
    return { error: 'O nome do plano deve ter entre 2 e 80 caracteres.' };
  }
  const goal = String((body || {}).goal || 'personalizado');
  if (!GOALS[goal]) return { error: 'Objetivo inválido.' };
  const mealsRaw = (body || {}).meals;
  if (!Array.isArray(mealsRaw) || mealsRaw.length < 1 || mealsRaw.length > 8) {
    return { error: 'O plano precisa ter de 1 a 8 refeições.' };
  }
  const meals = [];
  for (const m of mealsRaw) {
    const mealName = String((m || {}).name || '').trim();
    if (mealName.length < 1 || mealName.length > 40) {
      return { error: 'Cada refeição precisa de um nome (até 40 caracteres).' };
    }
    const itemsRaw = (m || {}).items;
    if (!Array.isArray(itemsRaw) || itemsRaw.length < 1 || itemsRaw.length > 12) {
      return { error: `A refeição "${mealName}" precisa ter de 1 a 12 alimentos.` };
    }
    const items = [];
    for (const it of itemsRaw) {
      const food = String((it || {}).food || '').trim();
      const grams = Number((it || {}).grams);
      if (!food) return { error: `Informe o alimento em "${mealName}".` };
      if (!FOOD_BY_NAME.has(normName(food))) {
        return { error: `Alimento não encontrado na base: "${food}".` };
      }
      if (!Number.isFinite(grams) || grams < 1 || grams > 2000) {
        return { error: `Quantidade inválida para "${food}" (1 a 2000 g).` };
      }
      // Guarda o nome canônico da base (com acentos e maiúsculas certos).
      items.push({ food: FOOD_BY_NAME.get(normName(food)).name, grams: Math.round(grams) });
    }
    meals.push({ name: mealName, items });
  }
  const enriched = enrichPlan({ name, goal, meals });
  let targetKcal = Number((body || {}).targetKcal);
  if (!Number.isFinite(targetKcal) || targetKcal <= 0) targetKcal = Math.round(enriched.totals.kcal);
  if (targetKcal < 800 || targetKcal > 6000) {
    return { error: 'A meta diária deve ser de 800 a 6000 kcal.' };
  }
  return { plan: { name, goal, targetKcal, meals } };
}

// Linha do banco -> plano público (sem macros; o enriquecimento é feito na rota).
function planPublic(row, assignedStudentIds) {
  let data = { meals: [] };
  try {
    data = JSON.parse(row.data || '{"meals":[]}');
  } catch (_) {
    data = { meals: [] };
  }
  return {
    id: row.id,
    trainerId: row.trainer_id,
    name: row.name,
    goal: row.goal,
    targetKcal: row.target_kcal,
    meals: data.meals || [],
    assignedStudentIds: assignedStudentIds || null,
    createdAt: row.created_at,
  };
}

function foodsPublic() {
  return FOODS.map((f) => ({
    name: f.name,
    kcal: f.kcal,
    protein: f.protein,
    carbs: f.carbs,
    fat: f.fat,
    unit: f.unit || null,
  }));
}

module.exports = {
  FOODS_NOTE,
  GOALS,
  MEAL_STATUSES: ['feita', 'nao_feita', 'substituida'],
  computeItemMacros,
  enrichMeal,
  enrichPlan,
  templatesPublic,
  validatePlanInput,
  planPublic,
  foodsPublic,
};
