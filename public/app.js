/* TT Training — SPA vanilla JS. API em /api (contrato em docs do projeto). */
'use strict';

const API = '/api';
const GROUPS = ['Peitoral','Costas','Quadríceps','Posterior de coxa','Glúteos','Ombros','Bíceps','Tríceps','Abdômen','Panturrilha','Mobilidade'];
const PLANS_FALLBACK = [
  { id:'essencial', name:'Essencial', priceCents:3900, priceLabel:'R$ 39/mês', studentLimit:25, features:['Até 25 alunos ativos','Catálogo completo: 504 exercícios em vídeo','IA que ajuda você, personal, a montar treino e dieta','Assistente TT, dieta, chat e check-in','Financeiro com cobranças'] },
  { id:'pro', name:'Pro', priceCents:5900, priceLabel:'R$ 59/mês', studentLimit:60, features:['Até 60 alunos ativos','Tudo do Essencial','Catálogo completo: 504 exercícios em vídeo','IA que ajuda você, personal, a montar treino e dieta'] },
  { id:'academia', name:'Academia', priceCents:9900, priceLabel:'R$ 99+/mês', studentLimit:null, features:['Alunos ilimitados','Tudo do Pro','Gestão da academia e da equipe de personais'] },
];
// Academia é "a partir de" (R$ 99+/mês), nunca preço fechado. O priceLabel
// vem do servidor (/api/plans) ou do fallback acima — fonte única de exibição.
function planPriceLabel(plan) {
  if (plan && plan.priceLabel) return plan.priceLabel;
  if (plan && plan.id === 'academia') return 'R$ 99+/mês';
  return plan ? 'R$ ' + Math.round((plan.priceCents||0)/100) + '/mês' : '';
}
function planPriceShort(plan) { return planPriceLabel(plan).replace('/mês',''); }

/* Instrumentação fase 1: UTM de origem + eventos públicos da landing.
   Sem nome/e-mail/CPF — só nome do evento e UTM sanitizada no servidor. */
function captureUtm() {
  try {
    const params = new URLSearchParams(location.search);
    const hashQuery = (location.hash.split('?')[1] || '');
    const hashParams = new URLSearchParams(hashQuery);
    const get = (k) => params.get(k) || hashParams.get(k) || '';
    const utm = {
      source: get('utm_source'), medium: get('utm_medium'),
      campaign: get('utm_campaign'), content: get('utm_content'),
    };
    if (utm.source || utm.medium || utm.campaign || utm.content) {
      localStorage.setItem('tt_utm', JSON.stringify(utm));
      return utm;
    }
  } catch(_) {}
  return getUtm();
}
function getUtm() {
  try { return JSON.parse(localStorage.getItem('tt_utm') || '{}') || {}; } catch(_) { return {}; }
}
function trackEventClient(event) {
  try {
    fetch(API + '/events', {
      method: 'POST', keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event, utm: getUtm() }),
    }).catch(() => {});
  } catch(_) {}
}
function trackOncePerSession(event) {
  try {
    const key = 'tt_evt_' + event;
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, '1');
  } catch(_) {}
  trackEventClient(event);
}
window.scrollToRegister = function() {
  trackEventClient('cta_trial_click');
  const block = document.getElementById('register-block');
  if (block) block.scrollIntoView({ behavior:'smooth', block:'start' });
  setTimeout(() => { const el = document.getElementById('reg-name'); if (el) el.focus({ preventScroll:true }); }, 400);
};
window.scrollToLogin = function() {
  const el = document.getElementById('login-email');
  if (el) { el.scrollIntoView({ behavior:'smooth', block:'center' }); setTimeout(() => el.focus({ preventScroll:true }), 400); }
};

const CPF_NOTICE = 'Usamos o CPF só para identificar sua conta (uma conta por CPF). Ele nunca aparece inteiro para outras pessoas.';
function maskCpfInput(v) {
  const d = String(v||'').replace(/\D/g,'').slice(0,11);
  if (d.length <= 3) return d;
  if (d.length <= 6) return d.slice(0,3)+'.'+d.slice(3);
  if (d.length <= 9) return d.slice(0,3)+'.'+d.slice(3,6)+'.'+d.slice(6);
  return d.slice(0,3)+'.'+d.slice(3,6)+'.'+d.slice(6,9)+'-'+d.slice(9);
}
function bindCpfMask(el) { if (el) el.addEventListener('input', () => { el.value = maskCpfInput(el.value); }); }
const state = {
  token: localStorage.getItem('tt_token') || null,
  user: null,            // {id,name,email,role:'trainer'|'student',gym,isOwner,...}
  route: '',
  exercises: [],         // cache biblioteca
  students: [],
  templates: [],
  plans: [],
  subscription: null,
  entitlement: null,
  builder: null,         // treino em montagem
  exec: null,            // execução em andamento
  timer: null,           // {left, total, interval}
};


/* ---------------- ícones SVG (linha, traço consistente) ----------------
   Emoji não é ícone de interface: toda a UI usa este conjunto. */
const ICON_PATHS = {
  home:'<path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9v11.5h13V9"/><path d="M9.8 20.5v-5.8h4.4v5.8"/>',
  users:'<circle cx="9" cy="8" r="3.6"/><path d="M2.8 20c.8-3.3 3.3-5.2 6.2-5.2s5.4 1.9 6.2 5.2"/><path d="M15.8 4.9a3.6 3.6 0 0 1 0 6.4"/><path d="M17.6 15.2c1.9.7 3.2 2.3 3.7 4.8"/>',
  chat:'<path d="M20.5 11.8a8.4 8.4 0 0 1-12.2 7.4L3.5 20.7l1.6-4.6a8.4 8.4 0 1 1 15.4-4.3z"/>',
  bot:'<rect x="4" y="8.5" width="16" height="11.5" rx="3.5"/><path d="M12 8.5V4.8"/><circle cx="12" cy="3.4" r="1.1"/><path d="M8.8 13.4h.01M15.2 13.4h.01" stroke-width="2.6"/><path d="M9.4 16.8h5.2"/>',
  dumbbell:'<path d="M6.8 6.8v10.4M3.8 9.3v5.4M17.2 6.8v10.4M20.2 9.3v5.4M6.8 12h10.4"/>',
  clipboard:'<rect x="5.8" y="4.5" width="12.4" height="16.5" rx="2.4"/><path d="M9.2 4.8a2.9 2.9 0 0 1 5.6 0"/><path d="M9.4 11.2h5.2M9.4 15h5.2"/>',
  zap:'<path d="M13.2 2.5 4.4 13.8h5.9l-1.1 7.7 8.9-11.3h-5.9l1-7.7z"/>',
  sparkles:'<path d="M11.5 3.5 13.2 8.6l5.1 1.7-5.1 1.7-1.7 5.1-1.7-5.1-5.1-1.7 5.1-1.7 1.7-5.1z"/><path d="M18.6 14.8l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9.9-2.6z"/>',
  utensils:'<path d="M6.5 2.8v6.4M4 2.8v3.7a2.5 2.5 0 0 0 5 0V2.8M6.5 9.2v12"/><path d="M17.5 2.8c1.7 2.6 1.7 6.4 0 9.2v9M17.5 2.8V21"/>',
  wallet:'<circle cx="12" cy="12" r="8.8"/><path d="M12 6.2v11.6"/><path d="M14.9 8.7c-.5-.9-1.6-1.4-2.9-1.4-1.6 0-2.9.9-2.9 2.1 0 2.9 5.8 1.6 5.8 4 0 1.2-1.3 2.2-2.9 2.2-1.3 0-2.5-.6-3-1.6"/>',
  building:'<rect x="5.5" y="3" width="13" height="18" rx="1.5"/><path d="M9.2 7h.01M12 7h.01M14.8 7h.01M9.2 10.6h.01M12 10.6h.01M14.8 10.6h.01" stroke-width="2.4"/><path d="M10 21v-4.2h4V21"/>',
  star:'<path d="m12 3.4 2.6 5.4 5.9.8-4.3 4.1 1.1 5.9-5.3-2.8-5.3 2.8 1.1-5.9L3.5 9.6l5.9-.8L12 3.4z"/>',
  key:'<circle cx="8" cy="15.5" r="4.6"/><path d="m11.3 12.2 8.4-8.4M16.4 6.9l2.9 2.9M13.7 9.6l2.3 2.3"/>',
  chart:'<path d="M3.5 3.8v16.7h17"/><path d="M8 16.8v-5M12.4 16.8V8.2M16.8 16.8v-8.4"/>',
  clipboardCheck:'<rect x="5.8" y="4.5" width="12.4" height="16.5" rx="2.4"/><path d="M9.2 4.8a2.9 2.9 0 0 1 5.6 0"/><path d="m9.3 14.2 2 2 3.6-4.2"/>',
  crown:'<path d="M3.5 18.5h17"/><path d="M4.5 18 3 7.8l5.6 4.2L12 5l3.4 7 5.6-4.2L19.5 18z"/>',
  play:'<path d="M7.5 4.8v14.4L19 12 7.5 4.8z" fill="currentColor" stroke="none"/>',
  check:'<path d="M20 6.5 9.5 17 4 11.5"/>',
  checkCircle:'<circle cx="12" cy="12" r="8.8"/><path d="m8.4 12.4 2.5 2.5 4.8-5.3"/>',
  x:'<path d="M6 6l12 12M18 6 6 18"/>',
  swap:'<path d="m16.8 3.2 3.7 3.7-3.7 3.7M20.5 6.9H8.5M7.2 20.8l-3.7-3.7 3.7-3.7M3.5 17.1h12"/>',
  flame:'<path d="M12 21.6c4 0 6.9-2.7 6.9-6.6 0-2.9-1.7-5-3.3-6.8C14.2 6.6 13 5 12.6 2.6c-2.8 1.9-4.5 4.3-4.5 7.1 0 .7.1 1.3.3 1.9-.7-.6-1.3-1.4-1.7-2.3C5.6 11 5.1 13 5.1 15c0 3.9 2.9 6.6 6.9 6.6z"/>',
  search:'<circle cx="11" cy="11" r="6.8"/><path d="m20.5 20.5-4.7-4.7"/>',
  alert:'<path d="M12 3.8 21.5 20h-19L12 3.8z"/><path d="M12 10v4.2M12 17.2h.01" stroke-width="2.4"/>',
  clock:'<circle cx="12" cy="12" r="8.8"/><path d="M12 7.2V12l3.2 2"/>',
  trendingDown:'<path d="m3.5 7.5 5.6 5.6 3.8-3.8 7.6 7.6"/><path d="M20.5 11.2v5.7h-5.7"/>',
  eye:'<path d="M2.8 12S6 5.4 12 5.4 21.2 12 21.2 12 18 18.6 12 18.6 2.8 12 2.8 12z"/><circle cx="12" cy="12" r="3.2"/>',
  gift:'<rect x="3.8" y="8" width="16.4" height="4" rx="1"/><path d="M5.5 12v8.2h13V12M12 8v12.2"/><path d="M12 8a2.6 2.6 0 1 1 2.6-2.6C14.6 7 12 8 12 8zM12 8a2.6 2.6 0 1 0-2.6-2.6C9.4 7 12 8 12 8z"/>',
  rocket:'<path d="M12 15.5c4.8-1.6 7.3-6 7.6-12.2C13.4 3.6 9 6.1 7.4 10.9L4.2 14l3.3.4.4 3.3 3.1-3.2z"/><circle cx="13.8" cy="8.2" r="1.9"/><path d="M5.6 15.4c-1 .4-1.9 1.6-2.1 3.6 2-.2 3.2-1.1 3.6-2.1"/>',
  download:'<path d="M12 3.5v11M7.4 10.4 12 15l4.6-4.6"/><path d="M4 17.5V19a1.8 1.8 0 0 0 1.8 1.8h12.4A1.8 1.8 0 0 0 20 19v-1.5"/>',
  gem:'<path d="M7 3.8h10l3.6 5L12 20.4 3.4 8.8 7 3.8z"/><path d="M3.4 8.8h17.2M12 20.4 8.6 8.8 12 3.8l3.4 5L12 20.4"/>',
  sprout:'<path d="M12 21.5v-8.3"/><path d="M12 13.2c0-3.4-2.6-5.6-6.8-5.6 0 4.2 2.2 6.4 6.8 5.6z"/><path d="M12 11.2c0-3.2 2.4-5.2 6.4-5.2 0 4-2 6-6.4 5.2z"/>',
  heartPulse:'<path d="M12 20.6S3.8 15.6 3.8 9.9A4.5 4.5 0 0 1 12 6.6a4.5 4.5 0 0 1 8.2 3.3c0 5.7-8.2 10.7-8.2 10.7z"/><path d="M6.5 12h3l1.4-2.6 2.2 4.6 1.4-2h3"/>',
  female:'<circle cx="12" cy="8" r="5"/><path d="M12 13v8.2M8.8 18h6.4"/>',
  activity:'<path d="M3 12h4l2.4-6.4 4.2 12 2.4-5.6h5"/>',
  droplet:'<path d="M12 3.4S5.8 10 5.8 14.6a6.2 6.2 0 0 0 12.4 0C18.2 10 12 3.4 12 3.4z"/>',
  moon:'<path d="M20.4 14.8A8.6 8.6 0 1 1 9.2 3.6a7 7 0 0 0 11.2 11.2z"/>',
  info:'<circle cx="12" cy="12" r="8.8"/><path d="M12 11.2v5M12 7.8h.01" stroke-width="2.4"/>',
  chevronRight:'<path d="m9.5 5.5 6.5 6.5-6.5 6.5"/>',
  chevronLeft:'<path d="m14.5 5.5-6.5 6.5 6.5 6.5"/>',
  chevronUp:'<path d="m5.5 14.5 6.5-6.5 6.5 6.5"/>',
  chevronDown:'<path d="m5.5 9.5 6.5 6.5 6.5-6.5"/>',
  grip:'<path d="M9 5.5h.01M15 5.5h.01M9 12h.01M15 12h.01M9 18.5h.01M15 18.5h.01" stroke-width="2.7"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  bell:'<path d="M6 16.5v-5a6 6 0 0 1 12 0v5l1.6 3.2H4.4L6 16.5z"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/>',
  bluetooth:'<path d="m7 8 10 8-5 4V4l5 4L7 16"/>',
  wifiOff:'<path d="m4 4 16 16"/><path d="M8.5 16.5a5 5 0 0 1 7 0M5.6 13a9.4 9.4 0 0 1 3.2-2.2M12 20h.01" stroke-width="2.2"/><path d="M10.7 5.1A16 16 0 0 1 21 9.5M3 9.5a16 16 0 0 1 4-2.7"/>',
};
function icon(name, cls) {
  const paths = ICON_PATHS[name] || '';
  return `<svg class="ico${cls ? ' ' + cls : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}
const chev = () => `<span class="chev">${icon('chevronRight')}</span>`;

const $ = s => document.querySelector(s);
const view = () => $('#view');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const brl = cents => (Number(cents||0)/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
const maskPix = k => { const s = String(k||''); return s.length > 4 ? '•••• •••• ' + s.slice(-4) : '••••'; };
/* Copiar sem mentir sucesso: em webview (WhatsApp/Instagram) o clipboard
   pode falhar calado e o aluno colava vazio no banco achando que copiou a
   chave Pix. Só confirma após copiar de verdade; se falhar, mostra o texto
   selecionável para copiar na mão. */
window.copyText = async function(text, okMsg) {
  const value = String(text || '');
  try {
    if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error('sem clipboard');
    await navigator.clipboard.writeText(value);
    toast(okMsg || 'Copiado!');
    return;
  } catch (_) { /* tenta o caminho antigo abaixo */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand && document.execCommand('copy');
    ta.remove();
    if (ok) { toast(okMsg || 'Copiado!'); return; }
    throw new Error('copy falhou');
  } catch (_) {
    openModal(`<h3>Copie manualmente</h3>
      <p class="muted">Não foi possível copiar automaticamente neste navegador. Toque e segure no texto abaixo para copiar:</p>
      <textarea readonly rows="3" style="width:100%;margin-top:10px" onclick="this.select()">${esc(value)}</textarea>
      <div class="btn-row"><button class="btn btn-block" onclick="closeModal()">Entendi</button></div>`);
  }
};
const fmtDate = d => d ? new Date(d).toLocaleDateString('pt-BR') : '—';
const fmtDateTime = d => d ? new Date(d).toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}) : '—';
const initials = n => (n||'?').trim().split(/\s+/).slice(0,2).map(w=>w[0]).join('').toUpperCase();
const isTrainer = () => state.user && state.user.role !== 'student';
/* maxLoadByExercise vem da API como lista [{name, maxLoadKg}] — aceita
   também o formato objeto antigo, para nunca mostrar "[object Object]". */
function evoRecords(evo) {
  const raw = evo && evo.maxLoadByExercise;
  if (Array.isArray(raw)) return raw.map(r => ({ name: r.name, maxLoadKg: r.maxLoadKg }));
  if (raw && typeof raw === 'object') return Object.entries(raw).map(([name, v]) => ({ name, maxLoadKg: (v && v.maxLoadKg != null) ? v.maxLoadKg : v }));
  return [];
}
function starsHtml(rating) {
  if (!rating) return '';
  return `<span class="fb-stars" aria-label="Nota ${rating} de 5">${[1,2,3,4,5].map(n => `<span class="${n <= rating ? 'on' : ''}">${icon('star')}</span>`).join('')}</span>`;
}
function feedbackCardHtml(f) {
  return `<div class="kv" style="align-items:flex-start"><span>${fmtDate(f.createdAt)}${f.workoutName ? ' · ' + esc(f.workoutName) : ''}${f.comment ? `<br><span class="small">“${esc(f.comment)}”</span>` : ''}</span>
    <b style="flex-direction:column;align-items:flex-end;gap:2px">${starsHtml(f.rating)}${f.effort ? `<span class="small muted">esforço ${f.effort}/10</span>` : ''}</b></div>`;
}
const ytId = url => {
  if (!url) return null;
  const m = String(url).match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/);
  return m ? m[1] : null;
};
const ytEmbed = ex => {
  const id = ex.videoId || ytId(ex.youtubeUrl);
  return id ? `https://www.youtube-nocookie.com/embed/${id}` : null;
};

/* ---------------- offline-first: rascunhos e fila de sincronização ----------------
   O maior motivo de reclamação contra MFIT/Tecnofit é perder treino sem
   internet e o cronômetro parar ao trocar de app. Aqui o progresso do treino,
   o rascunho do montador e o descanso sobrevivem a troca de app, bloqueio de
   tela e queda de conexão — tudo em localStorage, sincronizado depois. */
const lsGet = (k, fb) => { try { const v = localStorage.getItem(k); return v == null ? fb : JSON.parse(v); } catch(_) { return fb; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch(_) {} };
const lsDel = k => { try { localStorage.removeItem(k); } catch(_) {} };

/* progresso da execução do treino (séries feitas, reps e cargas) */
const execDraftKey = wid => 'tt_exec_' + wid;
function saveExecDraft() {
  if (!state.exec) return;
  lsSet(execDraftKey(state.exec.workoutId), {
    workoutId: state.exec.workoutId, items: state.exec.items,
    clientActionId: state.exec.clientActionId || null, savedAt: Date.now(),
  });
}
function loadExecDraft(wid) { return lsGet(execDraftKey(wid), null); }
function clearExecDraft(wid) { lsDel(execDraftKey(wid)); }

/* descanso: guardamos o instante de término (relógio), não um contador em
   memória — assim ele continua certo mesmo com o app em segundo plano. */
const TIMER_KEY = 'tt_rest_timer';
function persistTimer(endAt, itemIdx, workoutId, seconds) { lsSet(TIMER_KEY, { endAt, itemIdx, workoutId, seconds }); }
function readPersistedTimer() { return lsGet(TIMER_KEY, null); }
function clearPersistedTimer() { lsDel(TIMER_KEY); }

/* sessões concluídas sem internet entram na fila e são enviadas depois.
   Cada ação tem um id único (clientActionId, ver tt-offline.js): o
   servidor reconhece o reenvio e não grava o treino duas vezes. */
const PENDING_KEY = 'tt_pending_sessions';
function queuePendingSession(payload) {
  const { queue, action } = window.TTOffline.enqueue(lsGet(PENDING_KEY, []), {
    ...payload, queuedAt: new Date().toISOString(),
  });
  lsSet(PENDING_KEY, queue);
  return action;
}
function pendingSessionsCount() { return lsGet(PENDING_KEY, []).length; }
let flushingPending = false;
async function flushPendingSessions() {
  if (!state.token || flushingPending) return;
  const q = lsGet(PENDING_KEY, []);
  if (!q.length) return;
  flushingPending = true;
  try {
    const { remaining, sent } = await window.TTOffline.flush(q, (p) =>
      apiPost('/sessions', {
        workoutId: p.workoutId, logs: p.logs, feedback: p.feedback || null,
        clientActionId: p.clientActionId, finishedAt: p.finishedAt || p.queuedAt,
      }));
    lsSet(PENDING_KEY, remaining);
    if (sent > 0) toast(sent === 1 ? 'Treino enviado ao servidor.' : sent + ' treinos enviados ao servidor.');
  } finally {
    flushingPending = false;
  }
}

/* Cache do treino no aparelho (item 6): ao abrir o treino com internet,
   guardamos ficha, exercícios, séries, reps e descanso. Sem internet, a
   tela de execução abre daqui — o texto funciona, o vídeo pode não tocar. */
const workoutCacheKey = wid => 'tt_workout_cache_' + wid;
function cacheWorkout(w, exercises) {
  if (!w || !w.id) return;
  lsSet(workoutCacheKey(w.id), { workout: w, exercises: exercises || [], savedAt: Date.now() });
}
function loadCachedWorkout(wid) { return lsGet(workoutCacheKey(wid), null); }
function cacheMyWorkouts(workouts) {
  lsSet('tt_my_workouts', { workouts: workouts || [], savedAt: Date.now() });
  (workouts || []).forEach(w => {
    const prev = loadCachedWorkout(w.id);
    cacheWorkout(w, prev ? prev.exercises : []);
  });
}
function loadCachedMyWorkouts() {
  const c = lsGet('tt_my_workouts', null);
  return c && Array.isArray(c.workouts) ? c.workouts : [];
}
/* Perfil guardado no aparelho: sem internet o app abre já logado e mostra
   o treino guardado, em vez de cair na tela de login. */
function cacheUser(user) { if (user) lsSet('tt_user', user); }
function loadCachedUser() { return lsGet('tt_user', null); }

/* rascunho do montador: o treino em construção não se perde se a aba fechar */
const BUILDER_DRAFT_KEY = 'tt_builder_draft';
function saveBuilderDraft() {
  if (!state.builder || state.builder.id) return;
  lsSet(BUILDER_DRAFT_KEY, { studentId: state.builder.studentId, name: state.builder.name, items: state.builder.items });
}
function loadBuilderDraft() { return lsGet(BUILDER_DRAFT_KEY, null); }
function clearBuilderDraft() { lsDel(BUILDER_DRAFT_KEY); }

/* ---------------- PWA: instalar o app na tela inicial ---------------- */
let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  const btn = document.getElementById('install-app-btn');
  if (btn) btn.style.display = '';
});
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').then((reg) => {
      // Checa atualização toda vez que o app abre e recarrega quando
      // uma versão nova assume, para ninguém ficar preso na versão velha.
      reg.update().catch(() => {});
      let reloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloading) return;
        reloading = true;
        window.location.reload();
      });
    }).catch(() => {});
  });
}
window.installApp = async function() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice.catch(() => null);
    deferredInstallPrompt = null;
    if (choice && choice.outcome === 'accepted') { toast('App instalado! Procure o ícone TT Training na tela inicial.'); return; }
    if (choice && choice.outcome === 'dismissed') return;
  }
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  openModal(`<h3 class="title-ico"><span class="ico-chip">${icon('download')}</span>Baixar o app TT Training</h3>
    <p class="muted">O app instala direto do navegador, sem loja e sem custo. Depois de instalar, ele abre em tela cheia com o ícone na tela inicial, como um aplicativo normal.</p>
    ${isIOS
      ? `<p style="margin-top:12px"><b>No iPhone (Safari):</b><br>1. Toque em <b>Compartilhar</b> (o quadrado com a seta).<br>2. Toque em <b>Adicionar à Tela de Início</b>.<br>3. Toque em <b>Adicionar</b>.</p>`
      : `<p style="margin-top:12px"><b>No Android (Chrome):</b><br>1. Toque nos <b>três pontinhos ⋮</b> no canto superior.<br>2. Toque em <b>Instalar app</b> ou <b>Adicionar à tela inicial</b>.<br>3. Confirme em <b>Instalar</b>.</p>`}
    <p class="small muted" style="margin-top:12px">Se o botão "Instalar app" não aparecer no menu, atualize a página e tente de novo — o navegador só oferece a instalação depois de carregar o app por completo.</p>
    <div class="btn-row"><button class="btn btn-block" onclick="closeModal()">Entendi</button></div>`);
};

/* ---------------- API ---------------- */
async function api(path, opts = {}) {
  const res = await fetch(API + path, {
    ...opts,
    headers: { 'Content-Type':'application/json', ...(state.token ? { Authorization:'Bearer '+state.token } : {}), ...(opts.headers||{}) },
  });
  let data = null;
  try { data = await res.json(); } catch(e) {}
  if (res.status === 401 && !path.startsWith('/auth/login')) { logout(true); throw new Error('Sessão expirada. Faça login novamente.'); }
  if (!res.ok) {
    const err = new Error((data && (data.message || data.error)) || `Erro ${res.status}`);
    err.status = res.status; err.code = data && (data.error || data.code); err.data = data;
    throw err;
  }
  return data;
}
const apiGet = p => api(p);
const apiPost = (p, body) => api(p, { method:'POST', body: JSON.stringify(body||{}) });
const apiPut = (p, body) => api(p, { method:'PUT', body: JSON.stringify(body||{}) });
const apiDel = p => api(p, { method:'DELETE' });

function handleApiError(e, fallback='Não foi possível concluir. Tente novamente.') {
  if (e.code === 'SUBSCRIPTION_REQUIRED') {
    toast(e.message || 'Seu teste terminou. Escolha um plano para continuar.', 'err');
    if (location.hash !== '#/assinatura') location.hash = '#/assinatura';
    return;
  }
  if (e.code === 'CPF_REQUIRED') {
    toast(e.message || 'Complete seu CPF para continuar.', 'err');
    renderCompleteCpf();
    return;
  }
  if (e.code === 'LIMIT_REACHED' || /limite/i.test(e.message||'')) {
    showLimitModal(e.message || 'Você atingiu o limite do seu plano.');
    return;
  }
  if (e.code === 'FICHA_REQUIRED') {
    showPlanModal(e.message, e.code);
    return;
  }
  toast(e.message || fallback, 'err');
}
function showPlanModal(msg, code) {
  const title = 'Aluno sem ficha disponível';
  openModal(`<h3 class="title-ico"><span class="ico-chip tone-gold">${icon('star')}</span>${title}</h3>
    <p class="muted">${esc(msg || '')}</p>
    <div class="btn-row"><button class="btn btn-ghost" style="flex:1" onclick="closeModal()">Agora não</button>
    <button class="btn" style="flex:1" onclick="goAssinatura()">Ver Assinatura</button></div>`);
}
function upsellCard(title, text) {
  return `<div class="card" style="border-color:rgba(255,46,62,.45)">
    <h3 class="title-ico"><span class="ico-chip tone-gold">${icon('star')}</span>${esc(title)}</h3>
    <p class="small muted" style="margin-top:8px">${esc(text)}</p>
    <div class="btn-row"><a class="btn btn-sm" href="#/assinatura" onclick="goAssinatura(event)">Ver Assinatura</a></div></div>`;
}

function logout(silent) {
  stopChatPoll();
  assistantMsgs = [];
  state.token = null; state.user = null; state.exercises = []; state.students = [];
  localStorage.removeItem('tt_token');
  lsDel('tt_user');
  renderChrome();
  if (!silent) toast('Você saiu da conta.');
  location.hash = '#/login';
}

/* ---------------- toast / modal ---------------- */
function toast(msg, type='ok') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  $('#toast-wrap').appendChild(el);
  setTimeout(() => el.remove(), 4200);
}
function openModal(html) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="modal-back" onclick="if(event.target===this)closeModal()"><div class="modal">${html}</div></div>`;
}
function closeModal() { $('#modal-root').innerHTML = ''; }
window.goAssinatura = function(event) {
  if (event) event.preventDefault();
  closeModal();
  if (location.hash === '#/assinatura') route();
  else location.hash = '#/assinatura';
};
function confirmModal(title, text, okLabel, onOk) {
  window.__confirmOk = onOk;
  openModal(`<h3>${esc(title)}</h3><p class="muted">${esc(text)}</p>
    <div class="btn-row"><button class="btn btn-ghost" style="flex:1" onclick="closeModal()">Cancelar</button>
    <button class="btn" style="flex:1" onclick="closeModal();window.__confirmOk&&window.__confirmOk()">${esc(okLabel)}</button></div>`);
}
function showLimitModal(msg) {
  openModal(`<h3>Limite do plano atingido</h3><p class="muted">${esc(msg)}</p>
    <p class="small muted" style="margin-top:8px">Faça upgrade do seu plano para continuar.</p>
    <div class="btn-row"><button class="btn btn-ghost" style="flex:1" onclick="closeModal()">Agora não</button>
    <button class="btn" style="flex:1" onclick="goAssinatura()">Ver Assinatura</button></div>`);
}

/* ---------------- chrome / navegação ---------------- */
const NAV_TRAINER = [
  { hash:'#/resumo', icon:'home', label:'Resumo' },
  { hash:'#/alunos', icon:'users', label:'Alunos' },
  { hash:'#/lembretes', icon:'bell', label:'Lembretes' },
  { hash:'#/chat', icon:'chat', label:'Chat' },
  { hash:'#/assistente', icon:'bot', label:'Assistente' },
  { hash:'#/biblioteca', icon:'dumbbell', label:'Exercícios' },
  { hash:'#/montador', icon:'clipboard', label:'Montar' },
  { hash:'#/ia', icon:'zap', label:'IA' },
  { hash:'#/modelos', icon:'sparkles', label:'Modelos' },
  { hash:'#/dieta', icon:'utensils', label:'Dieta' },
  { hash:'#/anamnese', icon:'clipboardCheck', label:'Anamnese' },
  { hash:'#/financeiro', icon:'wallet', label:'Financeiro' },
  { hash:'#/academia', icon:'building', label:'Academia' },
  { hash:'#/assinatura', icon:'star', label:'Assinatura' },
];
const NAV_STUDENT = [
  { hash:'#/home', icon:'home', label:'Início' },
  { hash:'#/chat', icon:'chat', label:'Chat' },
  { hash:'#/assistente', icon:'bot', label:'Assistente' },
  { hash:'#/dieta', icon:'utensils', label:'Dieta' },
  { hash:'#/biblioteca', icon:'dumbbell', label:'Exercícios' },
  { hash:'#/evolucao', icon:'chart', label:'Evolução' },
  { hash:'#/saude', icon:'heartPulse', label:'Saúde' },
  { hash:'#/anamnese', icon:'clipboard', label:'Anamnese' },
  { hash:'#/avaliacoes', icon:'clipboardCheck', label:'Avaliações' },
  { hash:'#/assinatura', icon:'star', label:'Assinatura' },
];
function navItems() {
  const items = isTrainer() ? [...NAV_TRAINER] : [...NAV_STUDENT];
  if (isTrainer() && state.user && state.user.isOwner) items.push({ hash:'#/assinaturas', icon:'key', label:'Assinaturas' });
  return items;
}
function renderChrome() {
  const logged = !!state.user;
  $('#topbar').classList.toggle('hidden', !logged);
  $('#sidebar').classList.toggle('hidden', !logged);
  $('#bottomnav').classList.toggle('hidden', !logged);
  if (!logged) return;
  $('#side-user').textContent = `${state.user.name||''}${state.user.gym ? ' · ' + state.user.gym : ''}`;
  const planName = (state.subscription && state.subscription.plan && state.subscription.plan.name) || state.user.planName || state.user.plan || '';
  $('#top-plan').classList.toggle('hidden', !planName);
  $('#top-plan').textContent = planName;
  $('#top-owner').classList.toggle('hidden', !(state.user && state.user.isOwner));
  const items = navItems();
  const chatBadge = '<span class="nav-badge" data-chat-badge style="display:none"></span>';
  $('#side-nav').innerHTML = items.map(i => `<a href="${i.hash}" data-nav="${i.hash}">${icon(i.icon)}<span>${i.label}</span>${i.hash === '#/chat' ? chatBadge : ''}</a>`).join('');
  $('#bottomnav').innerHTML = items.map(i => `<a href="${i.hash}" data-nav="${i.hash}"><span class="nav-ico-wrap">${icon(i.icon)}${i.hash === '#/chat' ? chatBadge : ''}</span><span>${i.label}</span></a>`).join('');
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('active', a.dataset.nav === '#/' + state.route.split('/')[1]));
  refreshChatBadge();
}

/* Selo de mensagens não lidas no item Chat do menu. */
async function refreshChatBadge() {
  if (!state.user) return;
  try {
    const u = await apiGet('/chat/unread');
    const n = u.total || 0;
    document.querySelectorAll('[data-chat-badge]').forEach(el => {
      el.style.display = n > 0 ? '' : 'none';
      el.textContent = n > 99 ? '99+' : String(n);
    });
  } catch(_) { /* sem selo se a leitura falhar */ }
}
$('#top-logout').addEventListener('click', () => logout());
$('#side-logout').addEventListener('click', () => logout());

/* ---------------- roteador ---------------- */
window.addEventListener('hashchange', route);
document.addEventListener('click', (event) => {
  const link = event.target.closest && event.target.closest('[data-nav]');
  if (link && link.getAttribute('href') === location.hash) { event.preventDefault(); route(); }
});
async function route() {
  stopChatPoll();
  const hash = location.hash || '#/login';
  const [pathOnly, queryString] = hash.replace(/^#\//, '').split('?');
  const parts = pathOnly.split('/');
  state.query = new URLSearchParams(queryString || '');
  const page = parts[0] || 'login';
  state.route = parts.join('/');
  if (state.token && !state.user) {
    try {
      const me = await apiGet('/auth/me');
      // /auth/me devolve {user, entitlement} (personal) ou {user, trainer} (aluno):
      // é preciso desembrulhar o usuário, senão nome, plano e dono somem.
      state.user = me.user || me;
      state.entitlement = me.entitlement || null;
      cacheUser(state.user);
    } catch(e) {
      // Sem internet (erro de rede, sem status): abre com o perfil guardado
      // no aparelho e o treino em cache. Sessão expirada (401) já fez logout.
      const cached = !e.status ? loadCachedUser() : null;
      if (!cached) return;
      state.user = cached;
      state.offlineBoot = true;
    }
  }
  if (!state.user && page !== 'login') { location.hash = '#/login'; return; }
  if (state.user && page === 'login') { location.hash = isTrainer() ? '#/resumo' : '#/home'; return; }
  // Personal: sem CPF completa antes da gestão (dono pode ir ao painel);
  // teste vencido sem plano vai direto para a tela de planos.
  if (state.user && isTrainer()) {
    if (!state.subscription) { try { state.subscription = await apiGet('/subscription'); } catch(_) {} }
    const subStatus = state.subscription && state.subscription.status;
    if (state.user.needsCpf && page !== 'assinaturas') { renderChrome(); renderCompleteCpf(); return; }
    if ((subStatus === 'blocked' || subStatus === 'pending' && state.entitlement && state.entitlement.blocked) && page !== 'assinatura' && page !== 'assinaturas') {
      location.hash = '#/assinatura'; return;
    }
  }
  renderChrome();
  view().classList.remove('view-enter'); void view().offsetWidth; view().classList.add('view-enter');
  flushPendingSessions().catch(() => {});
  window.scrollTo(0,0);
  const pages = {
    login: renderLogin, resumo: renderResumo, alunos: renderAlunos, aluno: renderAluno,
    biblioteca: renderBiblioteca, exercicio: renderExercicio, montador: renderMontador,
    modelos: renderModelos, home: renderHomeAluno, execucao: renderExecucao,
    evolucao: renderEvolucao, avaliacoes: renderAvaliacoes, financeiro: renderFinanceiro,
    assinatura: renderAssinatura, assinaturas: renderAssinaturas, academia: renderAcademia,
    chat: renderChat, assistente: renderAssistente, ia: renderAI, dieta: renderDieta,
    anamnese: renderAnamnese, lembretes: renderLembretes, saude: renderSaude,
  };
  const fn = pages[page] || renderLogin;
  try { await fn(parts[1]); } catch(e) { handleApiError(e); }
}

/* ---------------- AUTH ---------------- */
let authRole = 'trainer';
function renderLogin() {
  renderChrome();
  view().innerHTML = `
  <div class="auth-wrap">
    <img src="logo.webp" alt="TT Training" class="auth-logo">
    <div class="auth-brand">TT <span>TRAINING</span></div>
    <p class="auth-tag">A plataforma do personal trainer.<br>Treinos, alunos e cobranças em um só lugar.</p>
    <div class="hero-feats">
      <div class="feat-card"><div class="ico-chip">${icon('dumbbell')}</div><div class="feat-txt">504 exercícios</div><div class="feat-sub">todos com vídeo</div></div>
      <div class="feat-card"><div class="ico-chip tone-violet">${icon('sparkles')}</div><div class="feat-txt">5 modelos prontos</div><div class="feat-sub">aplicar em 1 toque</div></div>
      <div class="feat-card"><div class="ico-chip tone-green">${icon('wallet')}</div><div class="feat-txt">Financeiro</div><div class="feat-sub">cobranças e Pix</div></div>
    </div>
    <div class="role-toggle">
      <button id="role-trainer" class="${authRole==='trainer'?'active':''}" onclick="setAuthRole('trainer')">Sou Personal</button>
      <button id="role-student" class="${authRole==='student'?'active':''}" onclick="setAuthRole('student')">Sou Aluno</button>
    </div>
    ${authRole === 'trainer' ? `
    <section class="offer" aria-label="Oferta para personal trainers">
      <div class="eyebrow">Para personal trainers</div>
      <h2>21 dias grátis, tudo liberado.<br>Depois, a partir de R$ 39/mês.</h2>
      <p>Sem cartão no cadastro e sem taxa de adesão. Durante os 21 dias, alunos ilimitados e todos os recursos liberados. Depois, todos os planos têm os mesmos recursos — o que muda é o limite de alunos.</p>
      <div class="plans">
        ${PLANS_FALLBACK.map(plan => `<div class="plan"><div class="pname">${esc(plan.name)}</div><div class="pprice">${esc(planPriceShort(plan))}<small>/mês</small></div><div class="plimit">${plan.studentLimit ? 'até ' + plan.studentLimit + ' alunos ativos' : 'alunos ilimitados + equipe'}</div></div>`).join('')}
      </div>
      <button type="button" class="btn btn-block" onclick="scrollToRegister()">Começar meus 21 dias grátis</button>
      <p class="already">Já tem conta? <button type="button" onclick="scrollToLogin()">Entrar</button></p>
      <p class="fine">Catálogo completo com 504 vídeos, IA que ajuda você, personal, a montar treino e dieta, Assistente TT, anamnese, feedback pós-treino, chat e check-in — liberados já no teste. Pagamento depois do teste, no cartão dentro do app ou via Pix. No dia 22, sem assinatura, a gestão bloqueia, mas seus dados e alunos ficam guardados e o aluno segue executando o treino que já tem. Seus alunos também podem assinar fichas: Plano do Aluno R$ 29,90/mês ou ficha avulsa R$ 79,90 (você fica com 70% da avulsa).</p>
    </section>` : ''}
    <div class="card">
      <h3 id="auth-title">Entrar</h3>
      <form id="login-form">
        <label for="login-email">E-mail</label>
        <input id="login-email" type="email" required autocomplete="email" placeholder="voce@email.com">
        <label for="login-password">Senha</label>
        <input id="login-password" type="password" required autocomplete="current-password" placeholder="Sua senha">
        <div class="btn-row"><button class="btn btn-block" type="submit">Entrar</button></div>
      </form>
      <div id="register-block">
        <div class="auth-divider">Ainda não tem conta?</div>
        <form id="register-form">
          <label for="reg-name">Nome completo</label>
          <input id="reg-name" required placeholder="Ex.: Felipe Torres">
          <label for="reg-email">E-mail</label>
          <input id="reg-email" type="email" required placeholder="voce@email.com">
          <label for="reg-cpf">CPF</label>
          <input id="reg-cpf" required inputmode="numeric" autocomplete="off" placeholder="000.000.000-00">
          <p class="small muted" style="margin-top:6px">${CPF_NOTICE}</p>
          <label for="reg-gym">Academia</label>
          <input id="reg-gym" required placeholder="Ex.: Diamond Health">
          <label for="reg-password">Senha</label>
          <input id="reg-password" type="password" required minlength="6" autocomplete="new-password" placeholder="Mínimo 6 caracteres">
          <div class="btn-row"><button class="btn btn-outline btn-block" type="submit">Criar conta de personal — 21 dias grátis, depois escolha seu plano</button></div>
        </form>
      </div>
      <p class="small muted" style="margin-top:14px">Aluno: use o e-mail e a senha temporária enviados pelo seu personal. Na primeira entrada, você precisará trocar a senha.</p>
    </div>
    <div class="btn-row"><button id="install-app-btn" class="btn btn-outline btn-block" type="button" onclick="installApp()">${icon('download')} Baixar o app</button></div>
    <p class="small muted" style="text-align:center;margin-top:8px">Instala direto do navegador, sem loja. Abre em tela cheia, como aplicativo.</p>
  </div>`;
  $('#register-block').style.display = authRole === 'trainer' ? '' : 'none';
  $('#login-form').addEventListener('submit', onLogin);
  bindCpfMask($('#reg-cpf'));
  $('#register-form').addEventListener('submit', onRegisterTrainer);
  captureUtm();
  trackOncePerSession('page_view');
  $('#register-form').addEventListener('focusin', () => trackOncePerSession('signup_start'));
}
window.setAuthRole = r => { authRole = r; renderLogin(); };

async function onLogin(e) {
  e.preventDefault();
  const email = $('#login-email').value.trim();
  const password = $('#login-password').value;
  const btn = e.target.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    const data = await apiPost('/auth/login', { email, password });
    state.token = data.token; localStorage.setItem('tt_token', data.token);
    state.user = data.user; cacheUser(state.user);
    if (data.mustChangePassword) { renderChangePassword(true); return; }
    if (state.user.needsCpf && !isTrainer()) { renderCompleteCpf(); return; }
    try { state.subscription = await apiGet('/subscription'); } catch(_) {}
    toast('Bem-vindo(a), ' + (state.user.name||'') + '!');
    location.hash = isTrainer() ? '#/resumo' : '#/home';
  } catch(err) { toast(err.message || 'E-mail ou senha inválidos.', 'err'); }
  finally { btn.disabled = false; }
}
async function onRegisterTrainer(e) {
  e.preventDefault();
  const body = { name: $('#reg-name').value.trim(), email: $('#reg-email').value.trim(), cpf: $('#reg-cpf').value, password: $('#reg-password').value, gym: $('#reg-gym').value.trim(), utm: getUtm() };
  const btn = e.target.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    const data = await apiPost('/auth/register-trainer', body);
    state.token = data.token; localStorage.setItem('tt_token', data.token);
    state.user = data.user; cacheUser(state.user);
    toast('Conta criada! Você tem 21 dias grátis. Depois, escolha seu plano para continuar.');
    location.hash = '#/resumo';
  } catch(err) { toast(err.message || 'Não foi possível criar a conta.', 'err'); }
  finally { btn.disabled = false; }
}
function renderCompleteCpf() {
  renderChrome();
  const isOwner = state.user && state.user.isOwner;
  view().innerHTML = `
  <div class="auth-wrap">
    <img src="logo.webp" alt="TT Training" class="auth-logo">
    <div class="auth-brand">TT <span>TRAINING</span></div>
    <h2 style="text-align:center;margin-top:16px">Complete seu CPF</h2>
    <p class="muted" style="text-align:center">Agora cada conta é identificada pelo CPF: uma conta por CPF, sem contas duplicadas.</p>
    <div class="card">
      <form id="cpf-form">
        <label for="cpf-input">CPF</label>
        <input id="cpf-input" required inputmode="numeric" autocomplete="off" placeholder="000.000.000-00">
        <p class="small muted" style="margin-top:8px">${CPF_NOTICE}</p>
        <div class="btn-row"><button class="btn btn-block" type="submit">Salvar CPF e continuar</button></div>
      </form>
      ${isOwner ? '<div class="btn-row"><a class="btn btn-ghost btn-block" href="#/assinaturas">Ir ao Painel do dono</a></div>' : ''}
      ${!isTrainer() ? '<div class="btn-row"><a class="btn btn-ghost btn-block" href="#/home">Treinar agora e completar depois</a></div>' : ''}
    </div>
  </div>`;
  bindCpfMask($('#cpf-input'));
  $('#cpf-form').addEventListener('submit', async ev => {
    ev.preventDefault();
    try {
      const data = await apiPost('/auth/complete-cpf', { cpf: $('#cpf-input').value });
      if (data.user) state.user = data.user;
      state.subscription = null;
      toast('CPF cadastrado. Obrigado!');
      location.hash = isTrainer() ? '#/resumo' : '#/home';
      route();
    } catch(err) { toast(err.message || 'Não foi possível salvar o CPF.', 'err'); }
  });
}
function renderChangePassword(forced) {
  view().innerHTML = `
  <div class="auth-wrap">
    <img src="logo.webp" alt="TT Training" class="auth-logo">
    <div class="auth-brand">TT <span>TRAINING</span></div>
    <h2 style="text-align:center;margin-top:16px">Troque sua senha</h2>
    <p class="muted" style="text-align:center">Por segurança, crie uma senha nova antes de continuar.</p>
    <div class="card">
      <form id="change-form">
        <label for="cur-pass">Senha atual (temporária)</label>
        <input id="cur-pass" type="password" required autocomplete="current-password">
        <label for="new-pass">Nova senha</label>
        <input id="new-pass" type="password" required minlength="6" autocomplete="new-password" placeholder="Mínimo 6 caracteres">
        <label for="new-pass2">Confirme a nova senha</label>
        <input id="new-pass2" type="password" required minlength="6" autocomplete="new-password">
        <div class="btn-row"><button class="btn btn-block" type="submit">Salvar nova senha e entrar</button></div>
      </form>
      ${forced ? '' : '<div class="btn-row"><button class="btn btn-ghost btn-block" onclick="location.hash=\'#/home\'">Voltar</button></div>'}
    </div>
  </div>`;
  $('#change-form').addEventListener('submit', async ev => {
    ev.preventDefault();
    const currentPassword = $('#cur-pass').value, newPassword = $('#new-pass').value;
    if (newPassword !== $('#new-pass2').value) { toast('As senhas novas não coincidem.', 'err'); return; }
    try {
      await apiPost('/auth/change-password', { currentPassword, newPassword });
      toast('Senha alterada com sucesso!');
      location.hash = isTrainer() ? '#/resumo' : '#/home';
    } catch(err) { toast(err.message || 'Não foi possível trocar a senha.', 'err'); }
  });
}

/* ---------------- RESUMO (personal) ---------------- */
async function renderResumo() {
  if (!isTrainer()) { location.hash = '#/home'; return; }
  view().innerHTML = `<div class="skel" style="height:96px;margin-bottom:14px"></div>
  <div class="skel" style="height:64px;margin-bottom:14px"></div>
  <div class="grid grid-3"><div class="skel" style="height:84px"></div><div class="skel" style="height:84px"></div><div class="skel" style="height:84px"></div></div>`;
  let ov = null;
  try { ov = await apiGet('/trainer/overview'); } catch(e) { handleApiError(e); ov = {}; }
  try { state.subscription = await apiGet('/subscription'); } catch(_) {}
  let fin = null, ownerSubs = null;
  try { fin = await apiGet('/finance'); } catch(_) {}
  // Logout durante os awaits acima zera state.user e já pintou a landing:
  // sem este retorno, state.user.isOwner quebrava (toast de erro sobre a
  // landing) e, com guard sozinho, o resumo pintaria por cima dela.
  if (!state.user) return;
  if (state.user?.isOwner) { try { ownerSubs = await apiGet('/owner/subscriptions'); } catch(_) {} }
  if (!state.user) return;
  const plan = (state.subscription && state.subscription.plan) || {};
  const trial = ov.trialDaysLeft ?? state.subscription?.trialDaysLeft;
  /* Lista de atenção: o que precisa de ação hoje, num só lugar. */
  const attention = [];
  if ((ov.overdueCharges ?? 0) > 0) attention.push({ icon:'alert', cls:'red', t:`${ov.overdueCharges} cobrança(s) vencida(s)`, s:'Alguns alunos estão com pagamento atrasado.', href:'#/financeiro' });
  if (state.user?.isOwner && ownerSubs && (ownerSubs.pending||[]).length > 0) attention.push({ icon:'key', cls:'red', t:`${ownerSubs.pending.length} pedido(s) de plano aguardando`, s:'Confirme o Pix e libere o plano.', href:'#/assinaturas' });
  // Pedido de aluno (Plano R$ 29,90 / ficha avulsa R$ 79,90) também espera
  // liberação manual: sem este alerta, a 1ª ficha paga ficava invisível na
  // tela inicial do dono e estourava a promessa de liberar no mesmo dia útil.
  if (state.user?.isOwner && ownerSubs && (ownerSubs.studentPending||[]).length > 0) attention.push({ icon:'key', cls:'red', t:`${ownerSubs.studentPending.length} pedido(s) de aluno aguardando`, s:'Confirme o Pix e libere o Plano do Aluno ou a ficha avulsa.', href:'#/assinaturas' });
  if (state.user?.isOwner && ownerSubs && ((ownerSubs.fichaSales||{}).totals||{}).trainerShareCents > 0) attention.push({ icon:'wallet', cls:'red', t:`Repasse de ficha a fazer: ${brl(ownerSubs.fichaSales.totals.trainerShareCents)}`, s:'70% do personal, em até 2 dias úteis da liberação. Dê baixa no Painel do dono.', href:'#/assinaturas' });
  if (trial != null && trial > 0 && trial <= 5) attention.push({ icon:'clock', cls:'', t:`Seu teste grátis termina em ${trial} dia(s)`, s:'Escolha um plano para não perder o acesso.', href:'#/assinatura' });
  if (ov.studentLimit && (ov.activeStudents ?? 0) >= ov.studentLimit) attention.push({ icon:'users', cls:'', t:'Seu plano atingiu o limite de alunos', s:'Faça upgrade para cadastrar mais alunos.', href:'#/assinatura' });
  if ((ov.activeStudents ?? 0) > 0 && (ov.workoutsThisWeek ?? 0) === 0) attention.push({ icon:'trendingDown', cls:'', t:'Nenhum treino concluído nesta semana', s:'Confira se seus alunos estão treinando.', href:'#/alunos' });
  view().innerHTML = `
  <div class="hero-card">
    <div class="eyebrow">Painel do personal</div>
    <h1>Olá, ${esc((state.user?.name||'personal').split(' ')[0])} 👋</h1>
    <p>${esc(state.user?.gym||'TT Training')}</p>
    ${trial != null && trial > 0 ? `<div class="trial-chip">
      <div class="trial-row"><span class="lbl">${icon('gift')} Teste grátis</span><b>${trial} dia(s) restante(s)</b></div>
      <div class="trial-bar"><i style="width:${Math.max(4, Math.min(100, Math.round(trial/21*100)))}%"></i></div>
    </div>` : ''}
  </div>
  <div class="quick-grid">
    <button class="quick-card" onclick="openAddStudent()"><span class="ico-chip">${icon('users')}</span><span class="q-body"><span class="q-t">Novo aluno</span><span class="q-s">Cadastrar e liberar acesso</span></span><span class="q-chev">${icon('chevronRight')}</span></button>
    <a class="quick-card" href="#/montador"><span class="ico-chip tone-neutral">${icon('clipboard')}</span><span class="q-body"><span class="q-t">Montar treino</span><span class="q-s">Do zero, com a biblioteca</span></span><span class="q-chev">${icon('chevronRight')}</span></a>
    <a class="quick-card" href="#/ia"><span class="ico-chip tone-gold">${icon('zap')}</span><span class="q-body"><span class="q-t">Montar com IA</span><span class="q-s">Treino gerado em segundos</span></span><span class="q-chev">${icon('chevronRight')}</span></a>
    <a class="quick-card" href="#/modelos"><span class="ico-chip tone-violet">${icon('sparkles')}</span><span class="q-body"><span class="q-t">Modelos prontos</span><span class="q-s">5 treinos validados</span></span><span class="q-chev">${icon('chevronRight')}</span></a>
    <a class="quick-card" href="#/dieta"><span class="ico-chip tone-green">${icon('utensils')}</span><span class="q-body"><span class="q-t">Dieta</span><span class="q-s">Planos alimentares e aderência</span></span><span class="q-chev">${icon('chevronRight')}</span></a>
    <a class="quick-card" href="#/financeiro"><span class="ico-chip tone-info">${icon('wallet')}</span><span class="q-body"><span class="q-t">Financeiro</span><span class="q-s">Cobranças e recebimentos</span></span><span class="q-chev">${icon('chevronRight')}</span></a>
  </div>
  ${state.user?.isOwner ? `<a class="quick-card owner" href="#/assinaturas" style="margin-bottom:14px"><span class="ico-chip tone-gold">${icon('crown')}</span><span class="q-body"><span class="q-t">Painel do dono — Assinaturas</span><span class="q-s">Liberar planos após confirmar o Pix</span></span><span class="q-chev">${icon('chevronRight')}</span></a>` : ''}
  ${attention.length ? `<div class="card"><h3 class="title-ico"><span class="ico-chip tone-gold" style="width:38px;height:38px;border-radius:12px">${icon('eye')}</span>Precisa da sua atenção</h3>
    ${attention.map(a => `<div class="attention-item ${a.cls}" onclick="location.hash='${a.href}'">
      <div class="attention-ico">${icon(a.icon)}</div>
      <div class="grow"><div class="t">${a.t}</div><div class="s">${a.s}</div></div>
      ${chev()}</div>`).join('')}
  </div>` : ''}
  ${trial != null && trial > 0 ? `<div class="card" style="border-color:rgba(255,46,62,.45)"><h3 class="title-ico"><span class="ico-chip" style="width:38px;height:38px;border-radius:12px">${icon('gift')}</span>Teste grátis: ${trial} dia(s) restante(s)</h3><p class="small muted" style="margin-top:8px">Durante o teste os alunos são ilimitados e todos os recursos estão liberados. Quando os 21 dias terminarem, escolha um plano para continuar usando a gestão — seus dados ficam guardados.</p></div>` : ''}
  ${(ov.activeStudents ?? 0) === 0 ? `<div class="card" style="border-color:var(--red)">
    <h3 class="title-ico"><span class="ico-chip" style="width:38px;height:38px;border-radius:12px">${icon('rocket')}</span>Comece por aqui</h3>
    <p class="small muted" style="margin:8px 0 4px">Sua conta está pronta. Em 3 passos você já vende o primeiro treino:</p>
    <p class="feat"><b>1.</b> Cadastre seu primeiro aluno</p>
    <p class="feat"><b>2.</b> Aplique um modelo pronto ou monte o treino dele</p>
    <p class="feat"><b>3.</b> Acompanhe a evolução e cobre pelo Financeiro</p>
    <div class="btn-row"><button class="btn btn-block" onclick="openAddStudent()">${icon('plus')} Cadastrar primeiro aluno</button></div>
    <div class="btn-row"><a class="btn btn-ghost" style="flex:1" href="#/modelos">Ver modelos prontos</a><a class="btn btn-ghost" style="flex:1" href="#/biblioteca">Ver 504 exercícios</a></div>
  </div>` : ''}
  <div class="grid grid-3">
    <div class="card stat stat-card"><div class="num">${ov.activeStudents ?? '—'}</div><div class="lbl">Alunos ativos</div></div>
    <div class="card stat stat-card"><div class="num">${ov.workoutsThisWeek ?? '—'}</div><div class="lbl">Treinos na semana</div></div>
    <div class="card stat stat-card"><div class="num ok">${brl(ov.receivedCents)}</div><div class="lbl">Recebido</div></div>
    <div class="card stat stat-card"><div class="num">${brl(ov.receivableCents)}</div><div class="lbl">A receber</div></div>
    <div class="card stat stat-card"><div class="num ${ov.overdueCharges ? 'red' : ''}">${ov.overdueCharges ?? '—'}</div><div class="lbl">Cobranças vencidas</div></div>
    <div class="card stat stat-card"><div class="num" style="font-size:20px">${esc(plan.name || state.subscription?.planName || ov.plan || 'Teste grátis')}</div><div class="lbl">Plano atual</div></div>
  </div>
  <div class="btn-row">
    <a class="btn" href="#/alunos">Ver alunos</a>
    <a class="btn btn-ghost" href="#/montador">Montar treino</a>
    <a class="btn btn-ghost" href="#/assinatura">Assinatura</a>
  </div>
  <div class="btn-row"><button class="btn btn-outline btn-block" type="button" onclick="installApp()">${icon('download')} Baixar o app</button></div>`;
}

/* ---------------- ALUNOS ---------------- */
let studentsQuery = '';
async function loadStudents() { state.students = await apiGet('/students'); }
async function renderAlunos() {
  if (!isTrainer()) { location.hash = '#/home'; return; }
  view().innerHTML = `<h1>Alunos</h1><p class="muted">Carregando…</p>`;
  try { await loadStudents(); } catch(e) { handleApiError(e); }
  const q = studentsQuery.toLowerCase();
  const list = state.students.filter(s => !q || (s.name||'').toLowerCase().includes(q) || (s.email||'').toLowerCase().includes(q));
  const active = state.students.filter(s => s.active !== false);
  view().innerHTML = `
  <div class="page-head"><div><h1>Alunos</h1><p>${active.length} aluno(s) ativo(s)</p></div>
  <button class="btn btn-sm" onclick="openAddStudent()">${icon('plus')} Novo aluno</button></div>
  <input class="search" id="stu-search" type="search" placeholder="Buscar por nome ou e-mail…" value="${esc(studentsQuery)}">
  ${list.length === 0 ? `<div class="empty"><div class="big">${icon('users')}</div><h3>${state.students.length===0?'Nenhum aluno ainda':'Nenhum aluno encontrado'}</h3><p>${state.students.length===0?'Cadastre seu primeiro aluno e monte o treino dele.':'Tente outro termo de busca.'}</p><div class="btn-row" style="justify-content:center"><button class="btn" onclick="openAddStudent()">${icon('plus')} Cadastrar aluno</button></div></div>`
  : list.map(s => `<div class="list-item" onclick="location.hash='#/aluno/${s.id}'">
      <div class="avatar">${esc(initials(s.name))}</div>
      <div class="grow"><div class="t">${esc(s.name)}</div><div class="s">${esc(s.email||'')}</div></div>
      ${s.planStatus === 'paid' ? '<span class="badge badge-ok">Plano do Aluno</span>' : ''}
      ${s.active === false ? '<span class="badge">Inativo</span>' : '<span class="badge badge-ok">Ativo</span>'}
      ${chev()}</div>`).join('')}`;
  $('#stu-search').addEventListener('input', e => { studentsQuery = e.target.value; renderAlunos(); const el = $('#stu-search'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); });
}
window.openAddStudent = function() {
  openModal(`<h3>Novo aluno</h3>
  <form id="add-student-form">
    <label for="ns-name">Nome completo</label><input id="ns-name" required placeholder="Ex.: Maria Silva">
    <label for="ns-email">E-mail</label><input id="ns-email" type="email" required placeholder="aluno@email.com">
    <label for="ns-cpf">CPF do aluno</label><input id="ns-cpf" required inputmode="numeric" autocomplete="off" placeholder="000.000.000-00">
    <p class="small muted" style="margin-top:6px">${CPF_NOTICE}</p>
    <label for="ns-pass">Senha temporária</label>
    <div style="display:flex;gap:8px"><input id="ns-pass" required value="${esc(genTempPassword())}"><button type="button" class="btn btn-ghost btn-sm" onclick="document.getElementById('ns-pass').value=genTempPassword()">Gerar</button></div>
    <p class="small muted" style="margin-top:8px">O aluno entra com essa senha e troca no primeiro acesso. <b>Anote-a: ela só aparece agora.</b></p>
    <div class="btn-row"><button class="btn btn-ghost" style="flex:1" type="button" onclick="closeModal()">Cancelar</button>
    <button class="btn" style="flex:1" type="submit">Cadastrar</button></div>
  </form>`);
  bindCpfMask($('#ns-cpf'));
  $('#add-student-form').addEventListener('submit', async e => {
    e.preventDefault();
    const name = $('#ns-name').value.trim(), email = $('#ns-email').value.trim(), tempPassword = $('#ns-pass').value;
    try {
      const created = await apiPost('/students', { name, email, tempPassword, cpf: $('#ns-cpf').value });
      closeModal();
      await loadStudents();
      openModal(`<h3 class="title-ico"><span class="ico-chip tone-green">${icon('checkCircle')}</span>Aluno cadastrado!</h3>
        <p>Envie estes dados ao aluno <b>${esc(name)}</b>:</p>
        <div class="card" style="margin-top:12px">
          <div class="kv"><span>E-mail</span><b>${esc(email)}</b></div>
          <div class="kv"><span>Senha temporária</span><b class="red">${esc(tempPassword)}</b></div>
        </div>
        <p class="small muted">A senha só é mostrada esta vez. O aluno será obrigado a trocá-la no primeiro login.</p>
        <div class="btn-row">
          <button class="btn btn-ghost" style="flex:1" onclick="copyText('TT Training — acesso do aluno\\nE-mail: ${esc(email)}\\nSenha temporária: ${esc(tempPassword)}','Dados copiados!')">Copiar dados</button>
          <button class="btn" style="flex:1" onclick="closeModal();location.hash='#/aluno/${created.id||created.student?.id||''}'">Ver ficha</button>
        </div>`);
      toast('Aluno cadastrado com sucesso!');
      renderAlunos();
    } catch(err) { handleApiError(err); }
  });
};
window.genTempPassword = function() {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  let p = 'tt-';
  for (let i=0;i<6;i++) p += chars[Math.floor(Math.random()*chars.length)];
  return p;
};

/* ficha do aluno */
async function renderAluno(id) {
  if (!isTrainer()) { location.hash = '#/home'; return; }
  if (!id) { location.hash = '#/alunos'; return; }
  view().innerHTML = `<h1>Aluno</h1><p class="muted">Carregando…</p>`;
  let s, workouts = [], evo = null, assessments = [], charges = [], ckData = null, dietAdh = null, feedbacks = [], anamResp = [], healthRecords = [];
  try {
    s = await apiGet('/students/' + id);
    [workouts, assessments] = await Promise.all([
      apiGet('/workouts?studentId=' + id).catch(()=>[]),
      apiGet('/assessments?studentId=' + id).catch(()=>[]),
    ]);
    try { evo = await apiGet('/evolution/' + id); } catch(_) {}
    try { ckData = await apiGet('/checkins?studentId=' + id); } catch(_) {}
    try { dietAdh = await apiGet('/diet/adherence?studentId=' + id + '&days=7'); } catch(_) {}
    try { feedbacks = await apiGet('/feedback?studentId=' + id + '&limit=5'); } catch(_) {}
    try { anamResp = await apiGet('/anamnesis/responses?studentId=' + id); } catch(_) {}
    try { const fin = await apiGet('/finance'); charges = (fin.charges||[]).filter(c => String(c.studentId) === String(id)); } catch(_) {}
    try { healthRecords = await apiGet('/health?studentId=' + id); } catch(_) {}
  } catch(e) { handleApiError(e); return; }
  const last = assessments[0]; // API devolve da mais nova para a mais antiga
  view().innerHTML = `
  <a href="#/alunos" class="back-link">${icon('chevronLeft')} Voltar para alunos</a>
  <div class="card" style="margin-top:12px">
    <div style="display:flex;gap:14px;align-items:center">
      <div class="avatar" style="width:56px;height:56px;font-size:22px">${esc(initials(s.name))}</div>
      <div class="grow"><h2>${esc(s.name)}</h2><div class="muted small">${esc(s.email||'')}${s.phone ? ' · WhatsApp ' + esc(fmtPhone(s.phone)) : ' · sem WhatsApp cadastrado (cadastre em Lembretes)'}</div>
      ${s.active === false ? '<span class="badge">Inativo</span>' : '<span class="badge badge-ok">Ativo</span>'}</div>
    </div>
    <div class="btn-row">
      <a class="btn btn-sm" href="#/montador?studentId=${s.id}">${icon('plus')} Novo treino</a>
      <a class="btn btn-sm" href="#/chat/${s.id}">${icon('chat')} Conversar</a>
      <a class="btn btn-ghost btn-sm" href="#/evolucao?studentId=${s.id}">Evolução</a>
      <a class="btn btn-ghost btn-sm" href="#/avaliacoes?studentId=${s.id}">Avaliações</a>
      ${s.active === false
        ? `<button class="btn btn-ghost btn-sm" onclick="toggleStudent('${s.id}',true)">Reativar</button>`
        : `<button class="btn btn-ghost btn-sm" onclick="toggleStudent('${s.id}',false)">Desativar</button>`}
    </div>
  </div>
  <h3 style="margin:16px 0 8px">Plano e ficha do aluno</h3>
  <div class="card">
    <div class="kv"><span>Plano do Aluno (R$ 29,90/mês)</span><b>${s.planStatus === 'paid' ? 'Ativo até ' + fmtDate(s.planPaidUntil) : 'Sem plano'}</b></div>
    <div class="kv"><span>Renovação do aluno</span><b>${s.renewalMode === 'automatica' ? 'Automática no cartão' + (s.renewal && s.renewal.nextChargeAt ? ' · próxima em ' + fmtDate(s.renewal.nextChargeAt) : '') : s.renewalMode === 'cancelada' ? 'Cancelada pelo aluno' : 'Manual (paga quando quiser)'}</b></div>
    <div class="kv"><span>Ficha mensal deste ciclo</span><b>${s.ficha && s.ficha.monthlyFichaAvailable ? 'Disponível' : s.planStatus === 'paid' ? 'Já usada' + (s.ficha && s.ficha.monthlyFichaNextAt ? ' · próxima em ' + fmtDate(s.ficha.monthlyFichaNextAt) : '') : '—'}</b></div>
    <div class="kv"><span>Créditos de ficha disponíveis</span><b>${s.ficha ? s.ficha.creditsAvailable : 0}</b></div>
    ${s.ficha && s.ficha.pendingRequest ? `<div class="kv"><span>Pedido aguardando liberação</span><b>${s.ficha.pendingRequest.kind === 'plano' ? 'Plano do Aluno' : 'Ficha avulsa'} · ${brl(s.ficha.pendingRequest.amountCents)}</b></div>` : ''}
    <p class="small muted" style="margin-top:8px">Vídeos, dieta e dicas são livres. Sem pacote mensal ou ficha avulsa, o aluno executa o treino que já tem, mas não recebe ficha nova. A ficha avulsa custa R$ 79,90 e você fica com 70% da venda.</p>
    <div class="btn-row"><button class="btn btn-ghost btn-sm" onclick="sellFichaAvulsa('${s.id}','${esc(s.name)}')">${icon('zap')} Vender ficha avulsa (R$ 79,90)</button></div>
  </div>
  <h3 style="margin:16px 0 8px">Treinos</h3>
  ${workouts.length === 0 ? `<div class="card muted small">Nenhum treino montado ainda. <a href="#/montador?studentId=${s.id}">Montar o primeiro treino</a> ou aplicar um <a href="#/modelos">modelo pronto</a>.</div>`
    : workouts.map(w => `<div class="list-item" onclick="location.hash='#/montador/${w.id}'">
      <div class="grow"><div class="t">${esc(w.name)}</div><div class="s">${(w.items||[]).length} exercício(s)${w.createdAt ? ' · ' + fmtDate(w.createdAt) : ''}</div></div>${chev()}</div>`).join('')}
  <h3 style="margin:16px 0 8px">Evolução</h3>
  <div class="card">
    ${evoRecords(evo).length
      ? evoRecords(evo).slice(0,6).map(r => `<div class="kv"><span>${esc(r.name)}</span><b>${esc(String(r.maxLoadKg))} kg</b></div>`).join('')
      : '<p class="muted small">Sem registros de carga ainda.</p>'}
    ${last ? `<div class="kv"><span>Último peso</span><b>${esc(String(last.weightKg))} kg · ${fmtDate(last.createdAt)}</b></div>` : ''}
  </div>
  <h3 style="margin:16px 0 8px">Check-in diário</h3>
  <div class="card">
    ${ckData
      ? `<div class="kv"><span>Sequência atual</span><b>${icon('flame')} ${ckData.streak} dia(s) seguidos</b></div>
      ${(ckData.checkins||[]).slice(0,7).map(c => `<div class="kv"><span>${fmtDate(c.date)}${c.mood ? ' · ' + esc(c.mood) : ''}</span><b>${c.workoutDone ? icon('check') + ' Treinou' : '— sem treino'}${c.waterGlasses != null ? ' · ' + icon('droplet') + ' ' + c.waterGlasses + ' copos' : ''}${c.sleepHours != null ? ' · ' + icon('moon') + ' ' + c.sleepHours + 'h' : ''}</b></div>`).join('') || '<p class="muted small">Sem check-ins ainda.</p>'}`
      : '<p class="muted small">Sem check-ins ainda.</p>'}
  </div>
  <h3 style="margin:16px 0 8px">Feedback dos treinos</h3>
  <div class="card">
    ${feedbacks.length ? feedbacks.map(feedbackCardHtml).join('')
      : '<p class="muted small">Nenhum feedback ainda. Ao finalizar o treino, o aluno avalia nota, esforço e pode comentar.</p>'}
  </div>
  <h3 style="margin:16px 0 8px">Anamnese</h3>
  <div class="card">
    ${anamResp.length ? anamResp.slice(0,3).map(r => r.status === 'answered'
        ? r.questions.map((q, i) => `<div class="kv" style="align-items:flex-start"><span>${esc(q.label)}</span><b style="max-width:55%">${esc((r.answers || [])[i] || '—')}</b></div>`).join('')
        : `<div class="kv"><span>${esc(r.templateName)}</span><b>Aguardando resposta</b></div>`).join('<hr style="border:none;border-top:1px solid var(--border);margin:8px 0">')
      : '<p class="muted small">Nenhuma anamnese enviada para este aluno.</p>'}
    <div class="btn-row"><a class="btn btn-ghost btn-sm" href="#/anamnese">${icon('clipboardCheck')} Modelos e envio</a></div>
  </div>
  <h3 style="margin:16px 0 8px">Saúde e relógio</h3>
  <div class="card">
    ${healthRecords.length
      ? healthRecords.slice(0, 7).map(r => `<div class="kv" style="align-items:flex-start"><span>${fmtDate(r.date + 'T12:00:00')}<br><span class="small muted">${esc(healthRecordText(r))}</span></span><b class="small muted">${r.origem === 'csv' ? 'arquivo' : r.origem === 'bluetooth' ? 'Bluetooth' : 'manual'}</b></div>`).join('')
      : '<p class="muted small">Sem registros de saúde ainda. O aluno registra peso, passos, sono, batimentos e medidas na tela Saúde do app dele, ou importa o arquivo do relógio/balança.</p>'}
  </div>
  <h3 style="margin:16px 0 8px">Cobranças</h3>
  <div class="card">
    ${charges.length === 0 ? '<p class="muted small">Nenhuma cobrança para este aluno.</p>'
      : charges.map(c => `<div class="kv"><span>${esc(c.description)} · ${fmtDate(c.dueDate)}</span><b>${brl(c.amountCents)} ${chargeBadge(c)}</b></div>`).join('')}
    <div class="btn-row"><a class="btn btn-ghost btn-sm" href="#/financeiro">Nova cobrança</a></div>
  </div>
  <h3 style="margin:16px 0 8px">Dieta</h3>
  <div class="card">
    ${dietAdh && dietAdh.plan
      ? `<div class="kv"><span>Plano alimentar</span><b>${esc(dietAdh.plan.name)}</b></div>
      <div class="kv"><span>Aderência (7 dias)</span><b>${dietAdh.summary.adherencePct != null ? dietAdh.summary.adherencePct + '% · ' + dietAdh.summary.doneMeals + ' de ' + dietAdh.summary.totalMeals + ' refeições' : 'Sem registros ainda'}</b></div>
      ${(dietAdh.days||[]).slice(0,7).map(d => `<div class="kv"><span>${fmtDate(d.date)}</span><b>${d.checked === 0 ? '— sem registro' : d.done + ' de ' + d.meals + ' refeições feitas'}</b></div>`).join('')}`
      : '<p class="muted small">Nenhum plano alimentar atribuído a este aluno.</p>'}
    <div class="btn-row"><a class="btn btn-ghost btn-sm" href="#/dieta">${icon('utensils')} Ver planos e atribuir</a></div>
  </div>`;
}
window.sellFichaAvulsa = function(id, name) {
  confirmModal('Vender ficha avulsa',
    `Registrar a venda de uma ficha avulsa (R$ 79,90) para ${name}? O aluno paga direto para a TT Training, no cartão dentro do app ou via Pix (você não coleta esse valor); no cartão o crédito libera sozinho após a confirmação, no Pix o dono libera no mesmo dia útil e você recebe 70% (R$ 55,93) repassados pela plataforma em até 2 dias úteis após a liberação.`,
    'Registrar venda', async () => {
      try { await apiPost(`/trainer/students/${id}/ficha-avulsa`); toast('Venda registrada! Aguardando o pagamento e a liberação.'); route(); }
      catch(e) { handleApiError(e); }
    });
};
window.toggleStudent = function(id, reactivate) {
  const action = reactivate ? 'reativar' : 'desativar';
  confirmModal(reactivate ? 'Reativar aluno' : 'Desativar aluno',
    `Tem certeza que deseja ${action} este aluno? ${reactivate ? '' : 'Ele não poderá mais acessar os treinos.'}`,
    reactivate ? 'Reativar' : 'Desativar', async () => {
      try { await apiPost(`/students/${id}/${reactivate ? 'reactivate' : 'deactivate'}`); toast(reactivate ? 'Aluno reativado!' : 'Aluno desativado.'); route(); }
      catch(e) { handleApiError(e); }
    });
};
function chargeBadge(c) {
  const st = (c.status||'').toLowerCase();
  if (st === 'paid' || st === 'pago') return '<span class="badge badge-ok">Pago</span>';
  const overdue = c.dueDate && new Date(c.dueDate) < new Date() && st !== 'paid';
  if (overdue) return '<span class="badge badge-warn">Vencido</span>';
  return '<span class="badge">Pendente</span>';
}

/* ---------------- LEMBRETES (personal) ----------------
   Lista automática de hoje com texto pronto. O envio no WhatsApp é de
   1 toque do personal: abre o WhatsApp com a mensagem escrita. Envio
   automático exigiria a API oficial paga do WhatsApp, que não temos —
   a tela diz isso com todas as letras, sem fingir automação. */
const REMINDER_KINDS = {
  treino_hoje: { label: 'Treino de hoje', cls: 'badge-ok', icon: 'dumbbell' },
  vencendo: { label: 'Vencendo', cls: 'badge-warn', icon: 'clock' },
  vencido: { label: 'Vencido', cls: 'badge-red', icon: 'alert' },
  sumido: { label: 'Aluno sumido', cls: 'badge-warn', icon: 'eye' },
};
function fmtPhone(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  const local = d.startsWith('55') ? d.slice(2) : d;
  if (local.length === 11) return `(${local.slice(0, 2)}) ${local.slice(2, 7)}-${local.slice(7)}`;
  if (local.length === 10) return `(${local.slice(0, 2)}) ${local.slice(2, 6)}-${local.slice(6)}`;
  return phone || '';
}
async function renderLembretes() {
  if (!isTrainer()) { location.hash = '#/home'; return; }
  view().innerHTML = `<h1>Lembretes</h1><p class="muted">Carregando…</p>`;
  let data;
  try { data = await apiGet('/reminders'); } catch(e) { handleApiError(e); return; }
  const cfg = data.config || {};
  const items = data.items || [];
  const toggle = (id, label, desc, checked) => `
    <label class="reminder-toggle" for="${id}">
      <span><b>${label}</b><span class="small muted">${desc}</span></span>
      <input type="checkbox" id="${id}" ${checked ? 'checked' : ''}>
    </label>`;
  view().innerHTML = `
  <div class="page-head"><div><h1 class="title-ico"><span class="ico-chip tone-gold">${icon('bell')}</span>Lembretes de hoje</h1>
  <p>Quem precisa de uma mensagem hoje, com o texto já pronto.</p></div></div>
  <div class="offline-note">${icon('info')}<span><b>Como funciona:</b> toque em "Enviar no WhatsApp" e a conversa abre com a mensagem escrita — é só conferir e enviar. O envio é seu, de 1 toque: <b>não é automático</b>. Enviar sozinho pelo WhatsApp exige a API oficial paga e um acesso que ainda não temos. O aluno também recebe o aviso na caixa de avisos dentro do app.</span></div>
  <div class="card">
    <h3>O que lembrar</h3>
    ${toggle('rc-treino', 'Treino de hoje', 'Aluno com treino pronto que ainda não treinou hoje', cfg.treinoHoje)}
    ${toggle('rc-vencimento', 'Vencimento', 'Plano do Aluno e cobranças vencendo ou vencidos', cfg.vencimento)}
    ${toggle('rc-sumido', 'Aluno sumido', 'Sem treino e sem check-in há vários dias', cfg.sumido)}
    <div class="grid grid-2">
      <div><label for="rc-venc-dias">Avisar vencimento com quantos dias de antecedência?</label>
      <input id="rc-venc-dias" type="number" min="0" max="30" value="${cfg.vencimentoDias ?? 3}"></div>
      <div><label for="rc-sumido-dias">Sumido depois de quantos dias sem atividade?</label>
      <input id="rc-sumido-dias" type="number" min="1" max="60" value="${cfg.sumidoDias ?? 5}"></div>
    </div>
    <div class="btn-row"><button class="btn btn-sm" onclick="saveReminderConfig()">Salvar ajustes</button></div>
    <p class="small muted" style="margin-top:10px">${esc(data.criterion || '')}</p>
  </div>
  <h3 class="section-title">${items.length} lembrete(s) para hoje</h3>
  ${items.length === 0 ? `<div class="empty"><div class="big">${icon('checkCircle')}</div><h3>Nada para cobrar hoje</h3><p>Nenhum aluno com treino pendente, vencimento próximo ou sumido. Bom trabalho!</p></div>`
  : items.map((it, i) => {
    const meta = REMINDER_KINDS[it.kind] || REMINDER_KINDS.treino_hoje;
    return `<div class="card reminder-card">
      <div style="display:flex;gap:10px;align-items:flex-start">
        <div class="avatar">${esc(initials(it.studentName))}</div>
        <div class="grow"><div class="t" style="font-weight:800">${esc(it.studentName)}</div>
        <div class="s small muted">${esc(it.detail)}</div></div>
        <span class="badge ${meta.cls}">${icon(meta.icon)} ${meta.label}</span>
      </div>
      <p class="reminder-msg">${esc(it.message)}</p>
      ${it.whatsappUrl ? `
        <div class="btn-row">
          <a class="btn btn-ok" style="flex:1" href="${esc(it.whatsappUrl)}" target="_blank" rel="noopener">${icon('chat')} Enviar no WhatsApp</a>
          <button class="btn btn-ghost btn-sm" onclick="copyText(decodeURIComponent('${encodeURIComponent(it.message).replace(/'/g,'%27')}'),'Mensagem copiada!')">Copiar texto</button>
        </div>
        <details class="reminder-phone-edit"><summary class="small muted">WhatsApp ${esc(fmtPhone(it.phone))} · alterar número</summary>
          <div class="phone-row"><input id="rem-phone-${i}" type="tel" inputmode="tel" value="${esc(fmtPhone(it.phone))}" placeholder="(31) 99999-8888">
          <button class="btn btn-ghost btn-sm" onclick="saveReminderPhone('${it.studentId}','rem-phone-${i}')">Salvar</button></div>
        </details>`
      : `
        <div class="offline-note" style="margin:12px 0 0">${icon('alert')}<span>Este aluno ainda não tem telefone cadastrado. Cadastre o WhatsApp dele para liberar o botão de envio.</span></div>
        <div class="phone-row"><input id="rem-phone-${i}" type="tel" inputmode="tel" placeholder="WhatsApp do aluno: (31) 99999-8888">
        <button class="btn btn-sm" onclick="saveReminderPhone('${it.studentId}','rem-phone-${i}')">Salvar telefone</button></div>
        <div class="btn-row"><button class="btn btn-ghost btn-sm" onclick="copyText(decodeURIComponent('${encodeURIComponent(it.message).replace(/'/g,'%27')}'),'Mensagem copiada!')">Copiar texto</button></div>`}
    </div>`;
  }).join('')}`;
}
window.saveReminderConfig = async function() {
  try {
    await apiPut('/reminders/config', {
      treinoHoje: $('#rc-treino').checked,
      vencimento: $('#rc-vencimento').checked,
      sumido: $('#rc-sumido').checked,
      vencimentoDias: Number($('#rc-venc-dias').value),
      sumidoDias: Number($('#rc-sumido-dias').value),
    });
    toast('Ajustes de lembretes salvos!');
    route();
  } catch(e) { handleApiError(e); }
};
window.saveReminderPhone = async function(studentId, inputId) {
  const input = document.getElementById(inputId);
  const phone = input ? input.value.trim() : '';
  if (!phone) { toast('Digite o telefone do aluno com DDD.', 'err'); return; }
  try {
    await apiPost('/reminders/phone', { studentId, phone });
    toast('Telefone salvo! Agora é só tocar em Enviar no WhatsApp.');
    route();
  } catch(e) { handleApiError(e); }
};

/* ---------------- SAÚDE E RELÓGIO (aluno) ----------------
   Registro rápido + importação de arquivo + Bluetooth onde o navegador
   permite. Leitura automática de Apple Health/Google Fit exige app
   nativo nas lojas — a tela declara isso, sem prometer o que não há. */
const HEALTH_METRICS = [
  ['weightKg', 'Peso', 'kg'], ['steps', 'Passos', ''],
  ['sleepHours', 'Sono', 'h'], ['heartRate', 'Batimentos', 'bpm'],
];
let healthMetric = 'weightKg';
let healthOrigem = 'manual';
function healthChartHtml(records, metric, unit) {
  const pts = records.filter(r => r[metric] != null)
    .slice().sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id - b.id)
    .slice(-30);
  if (pts.length < 2) {
    return '<p class="muted small">Registre em pelo menos 2 dias para ver o gráfico aqui.</p>';
  }
  const vals = pts.map(p => Number(p[metric]));
  const min = Math.min(...vals), max = Math.max(...vals);
  const span = (max - min) || 1;
  const W = 320, H = 120, PAD = 14;
  const x = i => PAD + (i / (pts.length - 1)) * (W - PAD * 2);
  const y = v => H - PAD - ((v - min) / span) * (H - PAD * 2);
  const line = pts.map((p, i) => `${x(i).toFixed(1)},${y(Number(p[metric])).toFixed(1)}`).join(' ');
  const fmt = v => String(v).replace('.', ',');
  return `<svg class="health-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfico de ${esc(metric)}">
    <polyline points="${line}" fill="none" stroke="var(--red-hi)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
    ${pts.map((p, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(Number(p[metric])).toFixed(1)}" r="3.5" fill="var(--red-hi)"/>`).join('')}
  </svg>
  <div class="kv"><span>${fmtDate(pts[0].date)} · ${fmt(vals[0])}${unit}</span><b>${fmtDate(pts[pts.length - 1].date)} · ${fmt(vals[vals.length - 1])}${unit}</b></div>
  <p class="small muted">Menor: ${fmt(min)}${unit} · Maior: ${fmt(max)}${unit} · ${pts.length} registro(s)</p>`;
}
function healthRecordText(r) {
  const parts = [];
  const fmt = v => String(v).replace('.', ',');
  if (r.weightKg != null) parts.push(fmt(r.weightKg) + ' kg');
  if (r.steps != null) parts.push(Number(r.steps).toLocaleString('pt-BR') + ' passos');
  if (r.sleepHours != null) parts.push(fmt(r.sleepHours) + 'h de sono');
  if (r.heartRate != null) parts.push(r.heartRate + ' bpm');
  if (r.waistCm != null) parts.push('cintura ' + fmt(r.waistCm) + ' cm');
  if (r.chestCm != null) parts.push('peito ' + fmt(r.chestCm) + ' cm');
  if (r.armCm != null) parts.push('braço ' + fmt(r.armCm) + ' cm');
  if (r.thighCm != null) parts.push('coxa ' + fmt(r.thighCm) + ' cm');
  return parts.join(' · ');
}
const HEALTH_CSV_TEMPLATE = 'data;peso;passos;sono;batimentos;cintura;peito;braco;coxa\n27/12/2026;82,5;8500;7,5;68;84;102;38;60\n';
async function renderSaude() {
  if (isTrainer()) {
    view().innerHTML = `<div class="empty"><div class="big">${icon('heartPulse')}</div>
    <h3>Saúde é a tela do aluno</h3><p>O aluno registra peso, passos, sono e medidas aqui. Você vê os registros na ficha de cada aluno, em Alunos.</p>
    <div class="btn-row" style="justify-content:center"><a class="btn" href="#/alunos">Ver alunos</a></div></div>`;
    return;
  }
  view().innerHTML = `<h1>Saúde e relógio</h1><p class="muted">Carregando…</p>`;
  let records = [];
  try { records = await apiGet('/health'); } catch(e) { handleApiError(e); return; }
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  const metric = HEALTH_METRICS.find(m => m[0] === healthMetric) || HEALTH_METRICS[0];
  const btSupported = typeof navigator !== 'undefined' && !!navigator.bluetooth;
  const field = (id, label, ph, step) => `<div><label for="${id}">${label}</label>
    <input id="${id}" type="number" inputmode="decimal" min="0" step="${step || 'any'}" placeholder="${ph}"></div>`;
  view().innerHTML = `
  <div class="page-head"><div><h1 class="title-ico"><span class="ico-chip tone-green">${icon('heartPulse')}</span>Saúde e relógio</h1>
  <p>Seu peso, passos, sono, batimentos e medidas — seu personal acompanha na sua ficha.</p></div></div>
  <div class="card">
    <h3>Registrar hoje</h3>
    <p class="small muted">Preencha só o que você mediu. Leva menos de 1 minuto.</p>
    <form id="health-form">
      <label for="h-date">Data</label><input id="h-date" type="date" value="${today}" max="${today}">
      <div class="grid grid-2">
        ${field('h-weight', 'Peso (kg)', 'Ex.: 82,5', '0.1')}
        ${field('h-steps', 'Passos no dia', 'Ex.: 8500', '1')}
        ${field('h-sleep', 'Sono (horas)', 'Ex.: 7,5', '0.1')}
        ${field('h-heart', 'Batimentos (bpm)', 'Ex.: 68', '1')}
        ${field('h-waist', 'Cintura (cm)', 'Ex.: 84', '0.1')}
        ${field('h-chest', 'Peito (cm)', 'Ex.: 102', '0.1')}
        ${field('h-arm', 'Braço (cm)', 'Ex.: 38', '0.1')}
        ${field('h-thigh', 'Coxa (cm)', 'Ex.: 60', '0.1')}
      </div>
      <div class="btn-row"><button class="btn btn-block" type="submit">${icon('check')} Salvar registro</button></div>
    </form>
  </div>
  <div class="card">
    <h3>Seu gráfico</h3>
    <div class="mood-row" style="margin-top:10px">${HEALTH_METRICS.map(m =>
      `<button type="button" class="chip ${m[0] === healthMetric ? 'active' : ''}" onclick="setHealthMetric('${m[0]}')">${m[1]}</button>`).join('')}</div>
    <div style="margin-top:12px">${healthChartHtml(records, metric[0], metric[2])}</div>
  </div>
  <div class="card">
    <h3 class="title-ico"><span class="ico-chip tone-info" style="width:38px;height:38px;border-radius:12px">${icon('download')}</span>Importar arquivo (CSV)</h3>
    <p class="small muted" style="margin-top:8px">Seu relógio, balança ou aplicativo exporta um arquivo CSV? Importe aqui. Aceita separador <b>;</b> ou <b>,</b>, com ou sem cabeçalho. Exemplo de linha:</p>
    <pre class="health-example">data;peso;passos;sono;batimentos
27/12/2026;82,5;8500;7,5;68</pre>
    <div class="btn-row">
      <button class="btn btn-ghost btn-sm" onclick="downloadHealthTemplate()">${icon('download')} Baixar modelo</button>
    </div>
    <label for="h-csv-file">Arquivo CSV</label>
    <input id="h-csv-file" type="file" accept=".csv,text/csv,text/plain">
    <label for="h-csv-text">Ou cole o conteúdo aqui</label>
    <textarea id="h-csv-text" rows="4" placeholder="data;peso;passos;sono;batimentos&#10;27/12/2026;82,5;8500;7,5;68"></textarea>
    <div class="btn-row"><button class="btn btn-sm" onclick="importHealthCsv()">Importar</button></div>
    <div id="h-csv-report"></div>
  </div>
  <div class="card">
    <h3 class="title-ico"><span class="ico-chip tone-violet" style="width:38px;height:38px;border-radius:12px">${icon('bluetooth')}</span>Relógio ou balança Bluetooth</h3>
    ${btSupported
      ? `<p class="small muted" style="margin-top:8px">Conecte um sensor de batimentos ou balança Bluetooth: o valor lido preenche o formulário acima e você confere antes de salvar.</p>
         <div class="btn-row"><button class="btn btn-ghost btn-sm" onclick="connectHealthBluetooth()">${icon('bluetooth')} Conectar Bluetooth</button></div>
         <p class="small muted" id="h-bt-status"></p>`
      : `<p class="small muted" style="margin-top:8px">Este navegador não permite conectar Bluetooth por aqui (comum no iPhone). Sem problema: registre na mão ou importe o arquivo — a tela funciona do mesmo jeito.</p>`}
  </div>
  <div class="offline-note">${icon('info')}<span><b>Para ser transparente:</b> ler sozinho os dados do Apple Health ou do Google Fit exige um aplicativo nativo nas lojas, que ainda não temos. Hoje é registro rápido aqui, importação de arquivo e Bluetooth onde o navegador permite.</span></div>
  <h3 class="section-title">Histórico</h3>
  ${records.length === 0 ? `<div class="empty"><div class="big">${icon('heartPulse')}</div><h3>Nenhum registro ainda</h3><p>Registre seu peso de hoje para começar a acompanhar.</p></div>`
  : records.slice(0, 30).map(r => `<div class="card" style="padding:14px 18px">
      <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start">
        <div><b>${fmtDate(r.date + 'T12:00:00')}</b>
        <span class="badge">${r.origem === 'csv' ? 'arquivo' : r.origem === 'bluetooth' ? 'Bluetooth' : 'manual'}</span>
        <div class="small muted" style="margin-top:4px">${esc(healthRecordText(r))}</div></div>
        <button class="icon-btn" aria-label="Apagar registro" onclick="deleteHealthRecord('${r.id}')">${icon('x')}</button>
      </div></div>`).join('')}`;
  $('#health-form').addEventListener('submit', async e => {
    e.preventDefault();
    const num = id => { const v = $(id).value; return v === '' ? null : Number(String(v).replace(',', '.')); };
    try {
      await apiPost('/health', {
        date: $('#h-date').value, origem: healthOrigem,
        weightKg: num('#h-weight'), steps: num('#h-steps'),
        sleepHours: num('#h-sleep'), heartRate: num('#h-heart'),
        waistCm: num('#h-waist'), chestCm: num('#h-chest'),
        armCm: num('#h-arm'), thighCm: num('#h-thigh'),
      });
      healthOrigem = 'manual';
      toast('Registro de saúde salvo!');
      route();
    } catch(err) { handleApiError(err); }
  });
}
window.setHealthMetric = function(metric) { healthMetric = metric; route(); };
window.deleteHealthRecord = function(id) {
  confirmModal('Apagar registro', 'Apagar este registro de saúde? Não dá para desfazer.',
    'Apagar', async () => {
      try { await apiDel('/health/' + id); toast('Registro apagado.'); route(); }
      catch(e) { handleApiError(e); }
    });
};
window.downloadHealthTemplate = function() {
  const blob = new Blob([HEALTH_CSV_TEMPLATE], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'modelo-saude-tt-training.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast('Modelo baixado! Preencha e importe aqui.');
};
window.importHealthCsv = async function() {
  const file = $('#h-csv-file').files && $('#h-csv-file').files[0];
  let csv = $('#h-csv-text').value.trim();
  if (file) { try { csv = await file.text(); } catch(_) {} }
  if (!csv) { toast('Escolha o arquivo CSV ou cole o conteúdo.', 'err'); return; }
  try {
    const r = await apiPost('/health/import', { csv });
    const report = $('#h-csv-report');
    const detail = (r.skippedDetail || []).slice(0, 5)
      .map(s => `Linha ${s.line}: ${esc(s.reason)}`).join('<br>');
    if (report) report.innerHTML = `<div class="offline-note" style="margin-top:12px">${icon('checkCircle')}<span>
      <b>Importação pronta:</b> ${r.imported} registro(s) novo(s)${r.updated ? `, ${r.updated} atualizado(s)` : ''}, ${r.skipped} linha(s) ignorada(s).
      ${detail ? '<br>' + detail : ''}</span></div>`;
    toast('Arquivo importado!');
    setTimeout(() => route(), 1600);
  } catch(e) { handleApiError(e); }
};
window.connectHealthBluetooth = async function() {
  const status = $('#h-bt-status');
  const say = msg => { if (status) status.textContent = msg; };
  if (!navigator.bluetooth) { say('Este navegador não permite Bluetooth aqui.'); return; }
  try {
    say('Procurando aparelho Bluetooth… escolha seu relógio ou balança na lista.');
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: ['heart_rate'] }, { services: ['weight_scale'] }],
      optionalServices: ['heart_rate', 'weight_scale'],
    });
    const server = await device.gatt.connect();
    let connected = false;
    try {
      const svc = await server.getPrimaryService('heart_rate');
      const ch = await svc.getCharacteristic('heart_rate_measurement');
      await ch.startNotifications();
      connected = true;
      say('Conectado a ' + (device.name || 'sensor de batimentos') + '. Lendo batimentos…');
      ch.addEventListener('characteristicvaluechanged', ev => {
        const v = ev.target.value;
        const flags = v.getUint8(0);
        const bpm = (flags & 1) ? v.getUint16(1, true) : v.getUint8(1);
        const input = $('#h-heart');
        if (input && bpm) { input.value = bpm; healthOrigem = 'bluetooth'; say('Batimentos lidos: ' + bpm + ' bpm. Confira e toque em Salvar registro.'); }
      });
    } catch(_) { /* sem serviço de batimentos: tenta balança */ }
    try {
      const svc = await server.getPrimaryService('weight_scale');
      const ch = await svc.getCharacteristic('weight_measurement');
      await ch.startNotifications();
      connected = true;
      say('Conectado a ' + (device.name || 'balança') + '. Suba na balança…');
      ch.addEventListener('characteristicvaluechanged', ev => {
        const v = ev.target.value;
        const flags = v.getUint8(0);
        const raw = v.getUint16(1, true);
        const kg = (flags & 1) ? raw * 0.01 * 0.453592 : raw * 0.005;
        const input = $('#h-weight');
        if (input && kg > 0) { input.value = kg.toFixed(1); healthOrigem = 'bluetooth'; say('Peso lido: ' + kg.toFixed(1).replace('.', ',') + ' kg. Confira e toque em Salvar registro.'); }
      });
    } catch(_) { /* sem balança */ }
    if (!connected) say('Conectou, mas não achei batimentos nem peso nesse aparelho. Registre na mão ou importe o arquivo.');
  } catch(e) {
    say('Não foi possível conectar (' + (e && e.name === 'NotFoundError' ? 'nenhum aparelho escolhido' : 'Bluetooth indisponível ou recusado') + '). A tela continua funcionando: registre na mão ou importe o arquivo.');
  }
};

/* ---------------- VÍDEO PRÓPRIO DO PERSONAL ----------------
   O personal envia o próprio vídeo do exercício (MP4/WebM até 20 MB,
   cerca de 60 segundos). Vale só para ele e os alunos dele. O aluno
   baixa com um toque (nunca sozinho) e o vídeo fica guardado neste
   aparelho (Cache Storage): sem internet ele toca de verdade aqui
   dentro. Vídeo do YouTube continua precisando de internet. */
const OWN_VIDEO_CACHE = 'tt-videos-v1';
const OWN_VIDEO_MAX_BYTES = 20 * 1024 * 1024;
const fmtMB = bytes => (Number(bytes || 0) / 1048576).toFixed(1).replace('.', ',') + ' MB';
function ownVideoTrainerId() {
  return isTrainer() ? state.user.id : state.user.trainerId;
}
function ownVideoCacheKey(exerciseId, updatedAt) {
  return '/tt-own-video/' + ownVideoTrainerId() + '/' + exerciseId +
    '?v=' + encodeURIComponent(updatedAt || '');
}
async function cachedOwnVideo(exerciseId, updatedAt) {
  try {
    if (!window.caches) return null;
    const cache = await caches.open(OWN_VIDEO_CACHE);
    const hit = await cache.match(ownVideoCacheKey(exerciseId, updatedAt));
    if (hit) return await hit.blob();
    // Sem a versão exata (ex.: app reabriu offline sem os metadados),
    // qualquer cópia guardada deste exercício serve para tocar.
    const prefix = '/tt-own-video/' + ownVideoTrainerId() + '/' + exerciseId;
    for (const req of await cache.keys()) {
      if (new URL(req.url).pathname === prefix) {
        const found = await cache.match(req);
        if (found) return await found.blob();
      }
    }
    return null;
  } catch(_) { return null; }
}
async function fetchOwnVideoBlob(exerciseId, onProgress) {
  const res = await fetch(API + '/exercise-videos/' + exerciseId + '/file', {
    headers: state.token ? { Authorization: 'Bearer ' + state.token } : {},
  });
  if (!res.ok) {
    let msg = 'Não foi possível baixar o vídeo.';
    try { const d = await res.json(); msg = d.message || msg; } catch(_) {}
    throw new Error(msg);
  }
  const total = Number(res.headers.get('Content-Length')) || 0;
  if (!res.body || !res.body.getReader) return res.blob();
  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    if (onProgress) onProgress(received, total);
  }
  return new Blob(chunks, { type: res.headers.get('Content-Type') || 'video/mp4' });
}
async function downloadOwnVideo(ex, onProgress) {
  const existing = await cachedOwnVideo(ex.id, ex.ownVideo && ex.ownVideo.updatedAt);
  if (existing) return existing;
  const blob = await fetchOwnVideoBlob(ex.id, onProgress);
  if (window.caches) {
    const cache = await caches.open(OWN_VIDEO_CACHE);
    // Apaga versão antiga do mesmo exercício para não gastar espaço à toa.
    const keys = await cache.keys();
    const prefix = '/tt-own-video/' + ownVideoTrainerId() + '/' + ex.id;
    for (const req of keys) {
      if (new URL(req.url).pathname === prefix) await cache.delete(req);
    }
    await cache.put(ownVideoCacheKey(ex.id, ex.ownVideo && ex.ownVideo.updatedAt),
      new Response(blob, { headers: { 'Content-Type': blob.type || 'video/mp4' } }));
  }
  return blob;
}
function ownVideoBoxHtml(ex, boxId) {
  const size = ex.ownVideo ? fmtMB(ex.ownVideo.sizeBytes) : '';
  return `<div class="own-video" id="${boxId}">
    <div class="own-video-head">${icon('play')}<span><b>Vídeo do seu personal</b>
    <span class="small muted">${size}${ex.ownVideo && ex.ownVideo.durationSeconds ? ' · ' + Math.round(ex.ownVideo.durationSeconds) + 's' : ''} · baixa uma vez e toca sem internet</span></span></div>
    <button class="btn btn-block" onclick="playOwnVideo('${ex.id}','${boxId}')">${icon('play')} Assistir vídeo do personal</button>
    <p class="small muted own-video-status" id="${boxId}-status"></p>
  </div>`;
}
window.playOwnVideo = async function(exerciseId, boxId) {
  const box = document.getElementById(boxId);
  const status = document.getElementById(boxId + '-status');
  const say = msg => { if (status) status.textContent = msg; };
  try {
    const ex = state.exercises.find(x => String(x.id) === String(exerciseId)) || { id: exerciseId, ownVideo: {} };
    let blob = await cachedOwnVideo(exerciseId, ex.ownVideo && ex.ownVideo.updatedAt);
    if (blob) say('Tocando do aparelho, sem gastar internet.');
    else if (!navigator.onLine) {
      say('Este vídeo ainda não foi baixado neste aparelho e você está sem internet. Com internet, toque em "Baixar treino para usar sem internet".');
      toast('Vídeo não baixado ainda. Baixe com internet para tocar offline.', 'err');
      return;
    } else {
      say('Baixando o vídeo do personal para este aparelho…');
      blob = await downloadOwnVideo({ ...ex, id: exerciseId }, (got, total) => {
        if (total) say('Baixando… ' + Math.round(got / total * 100) + '% (' + fmtMB(got) + ' de ' + fmtMB(total) + ')');
      });
      say('Baixado! Da próxima vez toca sem internet.');
    }
    const url = URL.createObjectURL(blob);
    if (box) {
      box.innerHTML = `<video class="own-video-player" src="${url}" controls autoplay playsinline preload="auto"></video>
        <p class="small muted">Vídeo do seu personal, guardado neste aparelho — toca sem internet.</p>`;
      const v = box.querySelector('video');
      if (v) v.play().catch(() => {});
    }
  } catch(e) {
    say(e.message || 'Não foi possível carregar o vídeo.');
    toast(e.message || 'Não foi possível carregar o vídeo.', 'err');
  }
};
window.deleteOwnVideoDownloads = async function() {
  try {
    if (window.caches) await caches.delete(OWN_VIDEO_CACHE);
    toast('Downloads de vídeo apagados deste aparelho.');
    route();
  } catch(_) { toast('Não foi possível apagar os downloads.', 'err'); }
};
/* Upload do personal: valida tipo, tamanho e duração na tela antes de
   enviar; o servidor valida de novo. */
window.uploadOwnVideo = async function(exerciseId) {
  const input = document.getElementById('own-video-file');
  const status = document.getElementById('own-video-upload-status');
  const btn = document.getElementById('own-video-upload-btn');
  const say = msg => { if (status) status.textContent = msg; };
  const file = input && input.files && input.files[0];
  if (!file) { say('Escolha o arquivo de vídeo primeiro.'); return; }
  if (!['video/mp4', 'video/webm'].includes(file.type)) {
    say('Formato não aceito: envie um vídeo MP4 ou WebM (o formato que a câmera do celular grava).');
    toast('Formato não aceito. Envie MP4 ou WebM.', 'err');
    return;
  }
  if (file.size > OWN_VIDEO_MAX_BYTES) {
    say('Vídeo muito grande (' + fmtMB(file.size) + '). O limite é 20 MB: grave um vídeo mais curto (cerca de 60 segundos) ou diminua a qualidade da câmera.');
    toast('Vídeo maior que 20 MB.', 'err');
    return;
  }
  if (btn) btn.disabled = true;
  try {
    say('Conferindo o vídeo…');
    const duration = await new Promise(resolve => {
      const v = document.createElement('video');
      const url = URL.createObjectURL(file);
      const done = val => { URL.revokeObjectURL(url); resolve(val); };
      v.preload = 'metadata';
      v.onloadedmetadata = () => done(Number.isFinite(v.duration) ? v.duration : null);
      v.onerror = () => done(null);
      setTimeout(() => done(null), 8000);
      v.src = url;
    });
    if (duration != null && duration > 90) {
      say('Vídeo longo demais (' + Math.round(duration) + 's). Grave um vídeo curto, de cerca de 60 segundos (máximo 90), para o aluno baixar sem gastar muita internet.');
      toast('Vídeo longo demais.', 'err');
      return;
    }
    say('Enviando ' + fmtMB(file.size) + '… não feche esta tela.');
    const dataBase64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    const r = await apiPost('/exercise-videos', {
      exerciseId, mime: file.type, dataBase64, durationSeconds: duration,
    });
    state.exercises = [];
    toast(r.message || 'Vídeo próprio salvo!');
    route();
  } catch(e) {
    say(e.message || 'Não foi possível enviar o vídeo.');
    handleApiError(e);
  } finally {
    if (btn) btn.disabled = false;
  }
};
window.removeOwnVideo = function(exerciseId) {
  confirmModal('Remover vídeo próprio',
    'Remover seu vídeo deste exercício? Ele volta ao vídeo padrão para você e seus alunos. Quem já baixou continua com a cópia no aparelho até apagar os downloads.',
    'Remover', async () => {
      try {
        const r = await apiDel('/exercise-videos/' + exerciseId);
        state.exercises = [];
        toast(r.message || 'Vídeo removido.');
        route();
      } catch(e) { handleApiError(e); }
    });
};

/* ---------------- BIBLIOTECA ---------------- */
let libQuery = '', libGroup = '';
async function loadExercises() {
  if (!state.exercises.length) state.exercises = await apiGet('/exercises');
}
async function renderBiblioteca() {
  view().innerHTML = `<h1>Biblioteca de exercícios</h1><p class="muted">Carregando…</p>`;
  try { await loadExercises(); } catch(e) { handleApiError(e); }
  const q = libQuery.toLowerCase();
  const list = state.exercises.filter(ex =>
    (!libGroup || ex.group === libGroup) &&
    (!q || (ex.name||'').toLowerCase().includes(q) || (ex.channel||'').toLowerCase().includes(q)));
  view().innerHTML = `
  <div class="page-head"><div><h1>Biblioteca</h1><p>${state.exercises.length} exercícios · vídeos com crédito do canal</p></div>
  ${isTrainer() ? `<button class="btn btn-sm" onclick="openCreateExercise()">${icon('plus')} Criar exercício</button>` : ''}</div>
  <div class="sticky-tools">
  <input class="search" id="lib-search" type="search" placeholder="Buscar exercício ou canal…" value="${esc(libQuery)}">
  <div class="chips">
    <button class="chip ${!libGroup?'active':''}" onclick="setLibGroup('')">Todos</button>
    ${GROUPS.map(g => `<button class="chip ${libGroup===g?'active':''}" onclick="setLibGroup('${g}')">${g}</button>`).join('')}
  </div>
  </div>
  ${list.length === 0 ? `<div class="empty"><div class="big">${icon('search')}</div><h3>Nenhum exercício encontrado</h3><p>Tente outro termo ou outro grupo muscular.</p></div>`
  : list.map(ex => `<div class="list-item" onclick="location.hash='#/exercicio/${ex.id}'">
      <div class="grow"><div class="t">${esc(ex.name)}</div><div class="s">${esc(ex.group||'')} · ${esc(ex.type||'')} · ${esc(ex.channel||'')}</div></div>
      ${ex.shorts ? '<span class="badge">Shorts</span>' : ''}${chev()}</div>`).join('')}`;
  const sEl = $('#lib-search');
  sEl.addEventListener('input', e => { libQuery = e.target.value; renderBiblioteca(); const el = $('#lib-search'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); });
}
window.setLibGroup = g => { libGroup = g; renderBiblioteca(); };

window.openCreateExercise = function() {
  openModal(`<h3>Criar exercício próprio</h3>
  <form id="create-ex-form">
    <label for="ce-name">Nome do exercício</label><input id="ce-name" required placeholder="Ex.: Supino reto com barra">
    <label for="ce-group">Grupo muscular</label>
    <select id="ce-group">${GROUPS.map(g=>`<option>${g}</option>`).join('')}</select>
    <label for="ce-type">Tipo</label>
    <select id="ce-type"><option value="força">Força</option><option value="isométrico">Isométrico</option><option value="mobilidade">Mobilidade</option><option value="cardio">Cardio</option></select>
    <label for="ce-url">Link do vídeo no YouTube</label><input id="ce-url" type="url" required placeholder="https://www.youtube.com/watch?v=...">
    <p class="small muted">O vídeo será exibido com o crédito do canal de origem.</p>
    <div class="btn-row"><button class="btn btn-ghost" style="flex:1" type="button" onclick="closeModal()">Cancelar</button>
    <button class="btn" style="flex:1" type="submit">Criar exercício</button></div>
  </form>`);
  $('#create-ex-form').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await apiPost('/exercises', { name: $('#ce-name').value.trim(), group: $('#ce-group').value, type: $('#ce-type').value, youtubeUrl: $('#ce-url').value.trim() });
      state.exercises = []; closeModal(); toast('Exercício criado!'); renderBiblioteca();
    } catch(err) { handleApiError(err); }
  });
};

/* ficha do exercício */
async function renderExercicio(id) {
  view().innerHTML = `<h1>Exercício</h1><p class="muted">Carregando…</p>`;
  let ex;
  try { ex = await apiGet('/exercises/' + id); } catch(e) { handleApiError(e); return; }
  if (!state.exercises.some(x => String(x.id) === String(ex.id))) state.exercises.push(ex);
  const embed = ytEmbed(ex);
  view().innerHTML = `
  <a href="#/biblioteca" class="back-link">${icon('chevronLeft')} Voltar para a biblioteca</a>
  <h1 style="margin-top:12px">${esc(ex.name)}</h1>
  <p><span class="badge">${esc(ex.group||'')}</span> <span class="badge">${esc(ex.type||'')}</span> ${ex.shorts ? '<span class="badge">Shorts</span>' : ''} ${ex.ownVideo ? '<span class="badge badge-ok">Vídeo do personal</span>' : ''}</p>
  ${ex.ownVideo ? ownVideoBoxHtml(ex, 'own-video-exercicio')
    : embed ? `<div class="video-wrap"><iframe src="${embed}" title="${esc(ex.videoTitle||ex.name)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe></div>
      <p class="small muted">Vídeo do YouTube: precisa de internet para tocar.${isTrainer() ? ' Envie seu próprio vídeo abaixo e ele passa a tocar até sem internet para seus alunos.' : ''}</p>`
    : '<div class="card muted">Vídeo indisponível para este exercício.</div>'}
  ${ex.ownVideo ? '' : `<p class="credit">Vídeo: <b>${esc(ex.videoTitle||ex.name)}</b><br>Canal: <b>${esc(ex.channel||'—')}</b>${ex.youtubeUrl ? ` · <a href="${esc(ex.youtubeUrl)}" target="_blank" rel="noopener">abrir no YouTube</a>` : ''}</p>`}
  ${isTrainer() ? `
  <div class="card">
    <h3 class="title-ico"><span class="ico-chip" style="width:38px;height:38px;border-radius:12px">${icon('play')}</span>Seu vídeo neste exercício</h3>
    <p class="small muted" style="margin-top:8px">${ex.ownVideo
      ? 'Seu vídeo já está valendo para você e seus alunos, no lugar do vídeo padrão. O aluno baixa uma vez e ele <b>toca sem internet</b> no aparelho dele.'
      : 'Grave você fazendo o exercício e envie aqui: ele substitui o vídeo padrão na sua página e na dos seus alunos, e o aluno pode baixar para <b>tocar sem internet</b>.'}
      Limite: <b>MP4 ou WebM, até 20 MB</b>, cerca de <b>60 segundos</b> como referência (máximo 90).</p>
    <label for="own-video-file">${ex.ownVideo ? 'Trocar por outro vídeo' : 'Arquivo de vídeo do celular'}</label>
    <input id="own-video-file" type="file" accept="video/mp4,video/webm">
    <p class="small muted" id="own-video-upload-status"></p>
    <div class="btn-row">
      <button class="btn btn-sm" id="own-video-upload-btn" onclick="uploadOwnVideo('${ex.id}')">${icon('download')} ${ex.ownVideo ? 'Enviar novo vídeo' : 'Enviar meu vídeo'}</button>
      ${ex.ownVideo ? `<button class="btn btn-ghost btn-sm" onclick="removeOwnVideo('${ex.id}')">Remover meu vídeo</button>` : ''}
    </div>
  </div>
  <div class="btn-row">
      <button class="btn btn-ghost" onclick="openSwapVideo('${ex.id}')">Trocar vídeo do YouTube</button>
      <a class="btn" href="#/montador?addExercise=${ex.id}">Adicionar ao treino</a>
    </div>` : ''}`;
}
window.openSwapVideo = function(id) {
  openModal(`<h3>Trocar vídeo</h3>
  <form id="swap-form">
    <label for="swap-url">Novo link do YouTube</label>
    <input id="swap-url" type="url" required placeholder="https://www.youtube.com/watch?v=...">
    <p class="small muted">O crédito do canal será atualizado conforme o novo vídeo.</p>
    <div class="btn-row"><button class="btn btn-ghost" style="flex:1" type="button" onclick="closeModal()">Cancelar</button>
    <button class="btn" style="flex:1" type="submit">Salvar vídeo</button></div>
  </form>`);
  $('#swap-form').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await apiPut('/exercises/' + id + '/video', { youtubeUrl: $('#swap-url').value.trim() });
      state.exercises = []; closeModal(); toast('Vídeo trocado!'); route();
    } catch(err) { handleApiError(err); }
  });
};

/* ---------------- MONTADOR DE TREINO ---------------- */
function newBuilder(studentId) {
  return { id: null, studentId: studentId || '', name: '', items: [] };
}
let bGroup = ''; // filtro de grupo muscular no montador

/* HTML da lista de exercícios do treino em montagem (re-render parcial:
   adicionar, mover ou remover não recarrega a tela inteira — a busca e a
   rolagem ficam onde estavam, ao contrário do que acontece no Trainerize). */
function builderItemsHtml() {
  const b = state.builder;
  const exById = Object.fromEntries(state.exercises.map(x => [String(x.id), x]));
  return `
  <h3 class="section-title">Exercícios do treino <span class="builder-count">(${b.items.length})</span></h3>
  ${b.items.length === 0 ? `<div class="empty"><div class="big">${icon('dumbbell')}</div><h3>Treino vazio</h3><p>Busque um exercício abaixo e toque em “Adicionar”.</p></div>` : ''}
  <div id="builder-items">
  ${b.items.map((it, i) => { const ex = exById[String(it.exerciseId)] || { name:'Exercício removido', group:'', channel:'' }; return `
    <div class="builder-item" id="builder-item-${i}" data-idx="${i}" draggable="true">
      <span class="drag-handle" title="Arrastar para reordenar">${icon('grip')}</span>
      <div class="grow">
        <b>${i+1}. ${esc(ex.name)}</b> <span class="muted small">${esc(ex.group||'')} · ${esc(ex.channel||'')}</span>
        <div class="mini">
          <div><label>Séries</label><input type="number" min="1" max="10" value="${it.sets}" data-i="${i}" data-f="sets"></div>
          <div><label>Reps</label><input type="number" min="1" max="100" value="${it.reps}" data-i="${i}" data-f="reps"></div>
          <div><label>Descanso (s)</label><input type="number" min="0" max="600" step="15" value="${it.restSeconds}" data-i="${i}" data-f="restSeconds"></div>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:6px">
        <button class="icon-btn" title="Subir" onclick="moveBuilderItem(${i},-1)" ${i===0?'disabled':''}>${icon('chevronUp')}</button>
        <button class="icon-btn" title="Descer" onclick="moveBuilderItem(${i},1)" ${i===b.items.length-1?'disabled':''}>${icon('chevronDown')}</button>
        <button class="icon-btn" title="Remover" onclick="removeBuilderItem(${i})">${icon('x')}</button>
      </div>
    </div>`; }).join('')}
  </div>`;
}
function bindBuilderItems() {
  document.querySelectorAll('#builder-items input').forEach(inp => inp.addEventListener('change', e => {
    state.builder.items[+e.target.dataset.i][e.target.dataset.f] = Number(e.target.value) || 0;
    saveBuilderDraft();
  }));
  /* Arrastar para reordenar (mouse/desktop). No toque continuam os botões ↑ ↓. */
  let dragIdx = null;
  document.querySelectorAll('#builder-items .builder-item').forEach(el => {
    el.addEventListener('dragstart', () => { dragIdx = +el.dataset.idx; el.classList.add('dragging'); });
    el.addEventListener('dragend', () => { dragIdx = null; document.querySelectorAll('.builder-item').forEach(x => x.classList.remove('dragging','drag-over')); });
    el.addEventListener('dragover', e => { e.preventDefault(); el.classList.add('drag-over'); });
    el.addEventListener('dragleave', () => el.classList.remove('drag-over'));
    el.addEventListener('drop', e => {
      e.preventDefault();
      const to = +el.dataset.idx;
      if (dragIdx == null || dragIdx === to) return;
      const [moved] = state.builder.items.splice(dragIdx, 1);
      state.builder.items.splice(to, 0, moved);
      renderBuilderItems(); saveBuilderDraft();
    });
  });
}
function renderBuilderItems() {
  const sec = $('#builder-section');
  if (!sec) return;
  sec.innerHTML = builderItemsHtml();
  bindBuilderItems();
}
async function renderMontador(id) {
  if (!isTrainer()) { location.hash = '#/home'; return; }
  const params = state.query || new URLSearchParams();
  let draftRestored = false;
  if (!state.builder || (id && state.builder.id !== id) || (!id && params.get('studentId') && state.builder.studentId !== params.get('studentId'))) {
    state.builder = newBuilder(params.get('studentId') || '');
    if (id) {
      try {
        const w = await apiGet('/workouts/' + id);
        state.builder = { id: w.id, studentId: w.studentId, name: w.name, items: (w.items||[]).map(it => ({ exerciseId: it.exerciseId, sets: it.sets, reps: it.reps, restSeconds: it.restSeconds })) };
      } catch(e) { handleApiError(e); }
    } else if (!params.get('studentId')) {
      // Treino em construção salvo no aparelho: restaura o rascunho em vez
      // de começar do zero (o Tecnofit perde exercícios no meio da montagem).
      const d = loadBuilderDraft();
      if (d && Array.isArray(d.items) && d.items.length) {
        state.builder = { id: null, studentId: d.studentId || '', name: d.name || '', items: d.items };
        draftRestored = true;
      }
    }
  }
  const addEx = params.get('addExercise');
  try { await loadStudents(); await loadExercises(); } catch(e) { handleApiError(e); }
  if (addEx && !state.builder.items.some(i => String(i.exerciseId) === String(addEx))) {
    const ex = state.exercises.find(x => String(x.id) === String(addEx));
    if (ex) { state.builder.items.push({ exerciseId: ex.id, sets: 3, reps: 10, restSeconds: 60 }); toast(ex.name + ' adicionado ao treino.'); }
  }
  const b = state.builder;
  const exById = Object.fromEntries(state.exercises.map(x => [String(x.id), x]));
  view().innerHTML = `
  <div class="page-head"><div><h1>${b.id ? 'Editar treino' : 'Montar treino'}</h1><p>Escolha o aluno, adicione exercícios e defina séries, reps e descanso.</p></div>
  ${b.id ? `<button class="btn btn-ghost btn-sm" onclick="deleteWorkout('${b.id}')">Excluir</button>` : ''}</div>
  <div class="card">
    <label for="b-student">Aluno</label>
    <select id="b-student"><option value="">Selecione o aluno…</option>
      ${state.students.filter(s=>s.active!==false).map(s=>`<option value="${s.id}" ${String(b.studentId)===String(s.id)?'selected':''}>${esc(s.name)}</option>`).join('')}</select>
    <label for="b-name">Nome do treino</label>
    <input id="b-name" placeholder="Ex.: Treino A — Peito e Tríceps" value="${esc(b.name)}">
  </div>
  <div id="builder-section">${builderItemsHtml()}</div>
  <h3 class="section-title">Adicionar exercício</h3>
  <div class="sticky-tools">
    <input class="search" id="b-search" type="search" placeholder="Buscar na biblioteca…" value="">
    <div class="chips" id="b-chips">
      <button class="chip ${!bGroup?'active':''}" data-group="">Todos</button>
      ${GROUPS.map(g => `<button class="chip ${bGroup===g?'active':''}" data-group="${g}">${g}</button>`).join('')}
    </div>
  </div>
  <div id="b-results"></div>
  <div class="btn-row" style="position:sticky;bottom:76px;background:var(--bg);padding:12px 0">
    <button class="btn" style="flex:1" onclick="saveBuilder()">Salvar treino</button>
    <a class="btn btn-ghost" href="#/ia${b.studentId ? '?studentId='+b.studentId : ''}">${icon('zap')} Montar com IA</a>
    ${b.id ? `<button class="btn btn-ghost" onclick="duplicateWorkout('${b.id}')">Duplicar</button><button class="btn btn-ghost" onclick="openBulkAssign()">Aplicar a outros</button>` : ''}
    <button class="btn btn-ghost" onclick="cancelBuilder()">Cancelar</button>
  </div>`;
  $('#b-student').addEventListener('change', e => { state.builder.studentId = e.target.value; saveBuilderDraft(); });
  $('#b-name').addEventListener('input', e => { state.builder.name = e.target.value; saveBuilderDraft(); });
  bindBuilderItems();
  const renderResults = q => {
    const qq = (q||'').toLowerCase();
    const res = state.exercises.filter(ex =>
      (!bGroup || ex.group === bGroup) &&
      (!qq || ex.name.toLowerCase().includes(qq) || (ex.channel||'').toLowerCase().includes(qq))).slice(0, 20);
    $('#b-results').innerHTML = res.map(ex => `<div class="list-item" onclick="addBuilderExercise('${ex.id}')">
      <div class="grow"><div class="t">${esc(ex.name)}</div><div class="s">${esc(ex.group||'')} · ${esc(ex.channel||'')}</div></div>
      <span class="badge">+ Adicionar</span></div>`).join('') || '<p class="muted small">Nenhum exercício encontrado.</p>';
  };
  window.setBuilderGroup = g => {
    bGroup = g;
    document.querySelectorAll('#b-chips .chip').forEach(c => c.classList.toggle('active', c.dataset.group === g));
    renderResults(($('#b-search')||{}).value || '');
  };
  document.querySelectorAll('#b-chips .chip').forEach(c => c.addEventListener('click', () => window.setBuilderGroup(c.dataset.group)));
  renderResults('');
  $('#b-search').addEventListener('input', e => renderResults(e.target.value));
  if (draftRestored) toast('Rascunho do treino restaurado.');
}
window.addBuilderExercise = function(exId) {
  const ex = state.exercises.find(x => String(x.id) === String(exId));
  if (!ex) return;
  state.builder.items.push({ exerciseId: ex.id, sets: 3, reps: 10, restSeconds: 60 });
  saveBuilderDraft();
  renderBuilderItems();
  toast(ex.name + ' adicionado.');
  const el = document.getElementById('builder-item-' + (state.builder.items.length - 1));
  if (el) { el.classList.add('added-flash'); el.scrollIntoView({ behavior:'smooth', block:'nearest' }); }
};
window.moveBuilderItem = function(i, dir) {
  const items = state.builder.items, j = i + dir;
  if (j < 0 || j >= items.length) return;
  [items[i], items[j]] = [items[j], items[i]];
  renderBuilderItems(); saveBuilderDraft();
};
window.removeBuilderItem = function(i) { state.builder.items.splice(i, 1); renderBuilderItems(); saveBuilderDraft(); };
window.cancelBuilder = function() { clearBuilderDraft(); state.builder = null; location.hash = '#/alunos'; };
/* Aplicar o treino em montagem a outros alunos de uma vez (cópia para cada um). */
window.openBulkAssign = function() {
  const b = state.builder;
  if (!b || !b.id) return;
  const others = state.students.filter(s => s.active !== false && String(s.id) !== String(b.studentId));
  openModal(`<h3>Aplicar treino a outros alunos</h3>
  <p class="small muted">Uma cópia de “${esc(b.name)}” será criada para cada aluno selecionado.</p>
  ${others.length === 0 ? '<p class="muted">Não há outros alunos ativos.</p>' : others.map(s => `<label class="check-toggle" style="margin:8px 0"><input type="checkbox" value="${s.id}" class="bulk-student"> ${esc(s.name)}</label>`).join('')}
  <div class="btn-row"><button class="btn btn-ghost" style="flex:1" onclick="closeModal()">Cancelar</button>
  <button class="btn" style="flex:1" onclick="bulkAssignSubmit()" ${others.length?'':'disabled'}>Aplicar</button></div>`);
};
window.bulkAssignSubmit = async function() {
  const ids = [...document.querySelectorAll('.bulk-student:checked')].map(el => el.value);
  if (!ids.length) { toast('Selecione ao menos um aluno.', 'err'); return; }
  const b = state.builder;
  let ok = 0;
  for (const sid of ids) {
    try { await apiPost('/workouts', { studentId: sid, name: b.name, items: b.items }); ok++; }
    catch(e) { /* segue para os demais; o erro aparece no final se nenhum der certo */ }
  }
  closeModal();
  if (ok > 0) toast(`Treino aplicado a ${ok} aluno(s)!`);
  else toast('Não foi possível aplicar o treino.', 'err');
};
window.saveBuilder = async function() {
  const b = state.builder;
  if (!b.studentId) { toast('Selecione o aluno do treino.', 'err'); return; }
  if (!b.name.trim()) { toast('Dê um nome ao treino.', 'err'); return; }
  if (!b.items.length) { toast('Adicione ao menos um exercício.', 'err'); return; }
  const body = { studentId: b.studentId, name: b.name.trim(), items: b.items };
  try {
    if (b.id) { await apiPut('/workouts/' + b.id, body); toast('Treino atualizado!'); }
    else { const w = await apiPost('/workouts', body); b.id = w.id; toast('Treino salvo!'); }
    clearBuilderDraft();
    state.builder = null;
    location.hash = '#/aluno/' + b.studentId;
  } catch(e) { handleApiError(e); }
};
window.duplicateWorkout = async function(id) {
  try { const w = await apiPost('/workouts/' + id + '/duplicate'); toast('Treino duplicado!'); state.builder = null; location.hash = '#/montador/' + (w.id || ''); }
  catch(e) { handleApiError(e); }
};
window.deleteWorkout = function(id) {
  confirmModal('Excluir treino', 'Tem certeza? O treino será removido e não poderá ser recuperado.', 'Excluir', async () => {
    try { await apiDel('/workouts/' + id); state.builder = null; toast('Treino excluído.'); location.hash = '#/alunos'; }
    catch(e) { handleApiError(e); }
  });
};

/* ---------------- MODELOS PRONTOS ---------------- */
const MODEL_META = {
  hipertrofia: { icon:'dumbbell', goal:'Hipertrofia', division:'4x/semana — A/B', description:'A — Peito/Tríceps · B — Costas/Bíceps · A — Pernas · B — Ombros/Abdômen. 5–6 exercícios por treino, 3–4 séries de 8–12 reps, descanso 60–90 s.' },
  emagrecimento: { icon:'flame', goal:'Emagrecimento', division:'3x/semana — Full body', description:'Corpo inteiro com ênfase alternada. 6–8 exercícios, 3 séries de 12–15 reps, descanso 45–60 s, ritmo acelerado.' },
  iniciante: { icon:'sprout', goal:'Iniciante', division:'3x/semana — Full body', description:'Mesmos treinos com progressão de carga. 6 exercícios, 2–3 séries de 10–12 reps, descanso 60–90 s, máquinas e halteres.' },
  feminino: { icon:'female', goal:'Feminino', division:'4x/semana — Glúteos e pernas', description:'A — Pernas/Glúteos · B — Superior + Abdômen. 6 exercícios, 3–4 séries de 10–15 reps, descanso 60 s.' },
  terceira: { icon:'heartPulse', goal:'Terceira idade', division:'3x/semana — Full body, baixo impacto', description:'Mobilidade, equilíbrio e força funcional. 6 exercícios, 2–3 séries de 10–15 reps, descanso 90 s, sem impacto.' },
};
async function renderModelos() {
  if (!isTrainer()) { location.hash = '#/home'; return; }
  view().innerHTML = `<h1>Modelos prontos</h1><p class="muted">Carregando…</p>`;
  try { state.templates = await apiGet('/templates'); await loadStudents(); } catch(e) { handleApiError(e); }
  view().innerHTML = `
  <div class="page-head"><div><h1>Modelos prontos</h1><p>5 treinos validados — aplique a um aluno em um toque.</p></div>
  <a class="btn btn-sm" href="#/ia">${icon('zap')} Montar com IA</a></div>
  ${state.templates.length === 0 ? `<div class="empty"><div class="big">${icon('sparkles')}</div><h3>Nenhum modelo disponível</h3><p>Os modelos ainda não foram carregados no servidor.</p></div>` : ''}
  <div class="grid grid-2">
  ${state.templates.map(t => {
    const key = (t.goal||t.name||'').toLowerCase();
    const meta = MODEL_META[Object.keys(MODEL_META).find(k => key.includes(k)) ] || { icon:'sparkles', goal:t.goal||'', division:t.division||'', description:t.description||'' };
    return `<div class="card">
      <div class="ico-chip tone-violet" style="margin-bottom:12px">${icon(meta.icon || 'sparkles')}</div>
      <h3>${esc(t.name)}</h3>
      <p class="small"><b>${esc(meta.division || t.division || '')}</b></p>
      <p class="small muted">${esc(meta.description || t.description || '')}</p>
      <p class="small muted">${(t.workouts||[]).length} treino(s) · ${(t.workouts||[]).reduce((n,w)=>n+(w.items||[]).length,0)} exercícios no total</p>
      <div class="btn-row"><button class="btn btn-sm" onclick="openApplyTemplate('${t.id}','${esc(t.name)}')">Aplicar a um aluno</button></div>
    </div>`; }).join('')}
  </div>`;
}
window.openApplyTemplate = function(tid, tname) {
  const actives = state.students.filter(s => s.active !== false);
  openModal(`<h3>Aplicar “${esc(tname)}”</h3>
  <form id="apply-form">
    <label for="ap-student">Aluno</label>
    <select id="ap-student">${actives.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('') || '<option value="">Nenhum aluno ativo</option>'}</select>
    <p class="small muted">Os treinos do modelo serão criados para o aluno escolhido.</p>
    <div class="btn-row"><button class="btn btn-ghost" style="flex:1" type="button" onclick="closeModal()">Cancelar</button>
    <button class="btn" style="flex:1" type="submit" ${actives.length?'':'disabled'}>Aplicar modelo</button></div>
  </form>`);
  $('#apply-form').addEventListener('submit', async e => {
    e.preventDefault();
    const studentId = $('#ap-student').value;
    try {
      const res = await apiPost(`/templates/${tid}/apply`, { studentId });
      closeModal();
      const n = res.created ?? res.workouts?.length ?? res.count ?? 'vários';
      toast(`Modelo aplicado! ${n} treino(s) criado(s) para o aluno.`);
      location.hash = '#/aluno/' + studentId;
    } catch(err) { handleApiError(err); }
  });
};

/* ---------------- IA QUE MONTA O TREINO ---------------- */
// Form → prévia gerada pela IA → revisão (trocar exercício, ajustar séries/
// reps/descanso, remover, adicionar) → aplicar ao aluno. A geração é do
// motor por regras em server/ai_workout.js (custo zero, sem API externa).
const AI_GOALS = [
  { id:'hipertrofia', label:'Hipertrofia', icon:'dumbbell' },
  { id:'emagrecimento', label:'Emagrecimento', icon:'flame' },
  { id:'iniciante', label:'Iniciante', icon:'sprout' },
  { id:'feminino', label:'Feminino', icon:'female' },
  { id:'terceira', label:'Terceira idade', icon:'heartPulse' },
];
const AI_LEVELS = ['iniciante', 'intermediário', 'avançado'];
const AI_DAYS = [2, 3, 4, 5, 6];
const AI_MINUTES = [30, 45, 60, 75];
const AI_EQUIPMENT = [
  { id:'academia', label:'Academia completa' },
  { id:'halteres', label:'Halteres em casa' },
  { id:'corporal', label:'Peso corporal' },
];
const AI_RESTRICTIONS = [
  { id:'joelho', label:'Joelho' },
  { id:'lombar', label:'Lombar' },
  { id:'ombro', label:'Ombro' },
];
const AI_FOCUS = ['', 'Glúteos', 'Peitoral', 'Costas', 'Quadríceps', 'Bíceps'];
// Voz zoeira das IAs que montam treino e dieta: só microcopy (carregamento,
// apresentação, sucesso) — o conteúdo do treino/dieta continua sério.
const AI_FUNNY = {
  loadingWorkout: [
    'Consultando os deuses da hipertrofia…',
    'Negociando com a preguiça do aluno…',
    'Separando os exercícios que fazem chorar (de alegria)…',
    'Montando o treino e fingindo que foi fácil…',
  ],
  loadingDiet: [
    'Consultando os deuses da marmita…',
    'Pesando o frango com a balança da justiça…',
    'Negociando com a vontade de pizza do aluno…',
    'Montando o prato e fingindo que foi fácil…',
  ],
  previewWorkout: [
    'Pronto. Agora a parte difícil é o aluno aparecer na academia.',
    'Treino montado. A preguiça que lute.',
    'Pronto! Se o aluno reclamar, fala que foi a IA. Eu aguento.',
  ],
  previewDiet: [
    'Plano montado. Agora é o aluno e a marmita, sem desculpa.',
    'Pronto. O frango já foi avisado.',
    'Dieta pronta! Se o aluno reclamar do brócolis, fala que foi a IA.',
  ],
  appliedWorkout: [
    'Treino aplicado! Agora é com o aluno e a gravidade.',
    'Aplicado! A preguiça perdeu essa rodada.',
  ],
  appliedDiet: [
    'Plano no ar! Que comece a era da marmita.',
    'Aplicado! O aluno que lute (com o brócolis).',
  ],
};
const aiFunnyLast = {};
function aiFunny(kind) {
  const lines = AI_FUNNY[kind] || [];
  if (!lines.length) return '';
  let idx = Math.floor(Math.random() * lines.length);
  if (lines.length > 1 && idx === aiFunnyLast[kind]) idx = (idx + 1) % lines.length;
  aiFunnyLast[kind] = idx;
  return lines[idx];
}
let aiForm = { studentId:'', goal:'hipertrofia', level:'iniciante', days:3, minutes:60, equipment:'academia', restrictions:[], focus:'' };
let aiResult = null;
let aiBusy = false;

function bindChipRow(sel, onPick, multi) {
  document.querySelectorAll(sel + ' .chip').forEach(c => c.addEventListener('click', () => {
    if (multi) {
      c.classList.toggle('active');
      onPick(c.dataset.v, c.classList.contains('active'));
    } else {
      document.querySelectorAll(sel + ' .chip').forEach(x => x.classList.remove('active'));
      c.classList.add('active');
      onPick(c.dataset.v);
    }
  }));
}

async function renderAI() {
  if (!isTrainer()) { location.hash = '#/home'; return; }
  const params = state.query || new URLSearchParams();
  if (params.get('studentId') && !aiForm.studentId) aiForm.studentId = params.get('studentId');
  view().innerHTML = `<h1 class="title-ico"><span class="ico-chip tone-gold">${icon('zap')}</span>Montar com IA</h1><p class="muted">Carregando…</p>`;
  try { await loadStudents(); await loadExercises(); } catch(e) { handleApiError(e); }
  if (aiResult) return renderAIPreview();
  const f = aiForm;
  const actives = state.students.filter(s => s.active !== false);
  view().innerHTML = `
  <div class="page-head"><div><h1 class="title-ico"><span class="ico-chip tone-gold">${icon('zap')}</span>Montar com IA</h1><p>A IA monta o treino completo do aluno em segundos — você revisa, ajusta e aplica.</p></div></div>
  <div class="card">
    <label for="ai-student">Aluno</label>
    <select id="ai-student"><option value="">Selecione o aluno…</option>
      ${actives.map(s=>`<option value="${s.id}" ${String(f.studentId)===String(s.id)?'selected':''}>${esc(s.name)}</option>`).join('')}</select>
    <label>Objetivo</label>
    <div class="chips" id="ai-goal-chips">${AI_GOALS.map(g=>`<button class="chip ${f.goal===g.id?'active':''}" data-v="${g.id}">${icon(g.icon)} ${g.label}</button>`).join('')}</div>
    <label>Nível do aluno</label>
    <div class="chips" id="ai-level-chips">${AI_LEVELS.map(l=>`<button class="chip ${f.level===l?'active':''}" data-v="${l}">${l[0].toUpperCase()+l.slice(1)}</button>`).join('')}</div>
    <label>Dias por semana</label>
    <div class="chips" id="ai-days-chips">${AI_DAYS.map(d=>`<button class="chip ${f.days===d?'active':''}" data-v="${d}">${d}x</button>`).join('')}</div>
    <label>Duração da sessão</label>
    <div class="chips" id="ai-min-chips">${AI_MINUTES.map(m=>`<button class="chip ${f.minutes===m?'active':''}" data-v="${m}">${m} min</button>`).join('')}</div>
    <label>Equipamento disponível</label>
    <div class="chips" id="ai-eq-chips">${AI_EQUIPMENT.map(e=>`<button class="chip ${f.equipment===e.id?'active':''}" data-v="${e.id}">${e.label}</button>`).join('')}</div>
    <label>Restrições (toque para marcar)</label>
    <div class="chips" id="ai-restr-chips">${AI_RESTRICTIONS.map(r=>`<button class="chip ${f.restrictions.includes(r.id)?'active':''}" data-v="${r.id}">${r.label}</button>`).join('')}</div>
    <label for="ai-focus">Foco extra (opcional)</label>
    <select id="ai-focus">
      <option value="">Sem foco extra</option>
      ${AI_FOCUS.filter(Boolean).map(g=>`<option value="${g}" ${f.focus===g?'selected':''}>${g}</option>`).join('')}
    </select>
    <div class="btn-row"><button class="btn btn-block" id="ai-generate" onclick="generateAI()">${icon('sparkles')} Gerar treino com IA</button></div>
    <p class="small muted" style="margin-top:10px">A IA usa o catálogo de 504 exercícios com vídeo, respeita as restrições do aluno e evita repetir o mesmo exercício em dias seguidos. Você revisa tudo antes de aplicar.</p>
  </div>
  <div class="btn-row"><a class="btn btn-ghost" href="#/montador">Montar do zero</a><a class="btn btn-ghost" href="#/modelos">Ver modelos prontos</a></div>`;
  bindChipRow('#ai-goal-chips', v => { aiForm.goal = v; });
  bindChipRow('#ai-level-chips', v => { aiForm.level = v; });
  bindChipRow('#ai-days-chips', v => { aiForm.days = Number(v); });
  bindChipRow('#ai-min-chips', v => { aiForm.minutes = Number(v); });
  bindChipRow('#ai-eq-chips', v => { aiForm.equipment = v; });
  bindChipRow('#ai-restr-chips', (v, on) => {
    aiForm.restrictions = on
      ? [...aiForm.restrictions, v]
      : aiForm.restrictions.filter(r => r !== v);
  }, true);
  $('#ai-student').addEventListener('change', e => { aiForm.studentId = e.target.value; });
  $('#ai-focus').addEventListener('change', e => { aiForm.focus = e.target.value; });
}

window.generateAI = async function() {
  const f = aiForm;
  const studentId = ($('#ai-student') || {}).value || f.studentId;
  if (!studentId) { toast('Selecione o aluno.', 'err'); return; }
  f.studentId = studentId;
  f.focus = ($('#ai-focus') || {}).value || '';
  if (aiBusy) return;
  aiBusy = true;
  const btn = $('#ai-generate');
  if (btn) { btn.classList.add('loading'); btn.disabled = true; btn.textContent = aiFunny('loadingWorkout'); }
  try {
    aiResult = await apiPost('/ai/workout', {
      studentId, goal: f.goal, level: f.level, daysPerWeek: f.days,
      sessionMinutes: f.minutes, equipment: f.equipment,
      restrictions: f.restrictions, focus: f.focus,
    });
    renderAIPreview();
    toast(aiFunny('previewWorkout'));
  } catch(e) { handleApiError(e); }
  finally { aiBusy = false; }
};

function renderAIPreview() {
  const r = aiResult;
  const student = state.students.find(s => String(s.id) === String(r.studentId));
  const exById = Object.fromEntries(state.exercises.map(x => [String(x.id), x]));
  view().innerHTML = `
  <div class="btn-row" style="margin-top:0"><button class="btn btn-ghost btn-sm" onclick="aiResult=null;renderAI()">${icon('chevronLeft')} Voltar e gerar outro</button></div>
  <div class="page-head" style="margin-top:12px"><div><h1 class="title-ico"><span class="ico-chip tone-gold">${icon('zap')}</span>Treino gerado pela IA</h1>
  <p>${esc(student ? student.name : '')} · ${esc(r.goalLabel || '')} · ${r.daysPerWeek}x por semana · ${r.sessionMinutes} min por sessão · ${esc(r.equipmentLabel || '')}</p>
  <p class="small" style="color:var(--gold,#FFC95C);font-weight:600">${esc(aiFunny('previewWorkout'))}</p></div></div>
  ${r.warnings && r.warnings.length ? `<div class="card warn-card"><h3>${icon('alert')} Ajustes feitos pela IA</h3>${r.warnings.map(w=>`<p class="small muted">${esc(w)}</p>`).join('')}</div>` : ''}
  ${r.workouts.map((w, wi) => `
    <div class="card">
      <div class="ai-workout-head"><div><h3>${esc(w.name)}</h3><p class="small muted">${w.items.length} exercícios · ${esc(r.prescription.sets)} séries de ${esc(r.prescription.reps)} reps · descanso ${r.prescription.restSeconds}s</p></div>
      <button class="btn btn-ghost btn-sm" onclick="aiAddExercise(${wi})">${icon('plus')} Exercício</button></div>
      ${w.cardio ? `<div class="ai-cardio">${icon('activity')}<span>${esc(w.cardio)}</span></div>` : ''}
      ${w.items.map((it, ii) => { const ex = exById[String(it.exerciseId)] || {}; return `
        <div class="builder-item">
          <div class="grow">
            <b>${ii+1}. ${esc(it.name || ex.name || 'Exercício')}</b> <span class="muted small">${esc(it.group || '')}${ex.channel ? ' · ' + esc(ex.channel) : ''}</span>
            ${it.youtubeUrl ? `<div class="ai-item-video"><a href="${esc(it.youtubeUrl)}" target="_blank" rel="noopener">${icon('play')} Ver vídeo</a></div>` : ''}
            <div class="mini">
              <div><label>Séries</label><input type="text" value="${esc(it.sets)}" data-w="${wi}" data-i="${ii}" data-f="sets"></div>
              <div><label>Reps</label><input type="text" value="${esc(it.reps)}" data-w="${wi}" data-i="${ii}" data-f="reps"></div>
              <div><label>Descanso (s)</label><input type="number" min="0" max="600" step="15" value="${it.restSeconds}" data-w="${wi}" data-i="${ii}" data-f="restSeconds"></div>
            </div>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px">
            <button class="icon-btn" title="Trocar exercício" onclick="aiSwapExercise(${wi},${ii})">${icon('swap')}</button>
            <button class="icon-btn" title="Remover" onclick="aiRemoveItem(${wi},${ii})">${icon('x')}</button>
          </div>
        </div>`; }).join('')}
    </div>`).join('')}
  <div class="btn-row" style="position:sticky;bottom:76px;background:var(--bg);padding:12px 0">
    <button class="btn" style="flex:1" id="ai-apply" onclick="applyAI()">Aplicar ${r.workouts.length} treino(s) ao aluno</button>
    <button class="btn btn-ghost" onclick="aiResult=null;renderAI()">Gerar outro</button>
  </div>`;
  document.querySelectorAll('#view input[data-w]').forEach(inp => inp.addEventListener('change', e => {
    const { w, i, f } = e.target.dataset;
    aiResult.workouts[+w].items[+i][f] = f === 'restSeconds' ? (Number(e.target.value) || 0) : e.target.value;
  }));
}

window.aiSwapExercise = function(wi, ii) {
  const item = aiResult.workouts[wi].items[ii];
  const inWorkout = new Set(aiResult.workouts[wi].items.map(x => String(x.exerciseId)));
  const alts = state.exercises.filter(ex => ex.group === item.group && !inWorkout.has(String(ex.id))).slice(0, 30);
  openModal(`<h3>Trocar exercício</h3><p class="small muted">Alternativas de ${esc(item.group)}:</p>
    ${alts.length === 0 ? '<p class="muted">Sem alternativas neste grupo.</p>' : alts.map(ex => `<div class="list-item" onclick="aiDoSwap(${wi},${ii},${ex.id})"><div class="grow"><div class="t">${esc(ex.name)}</div><div class="s">${esc(ex.channel||'')}</div></div>${chev()}</div>`).join('')}`);
};
window.aiDoSwap = function(wi, ii, exId) {
  const ex = state.exercises.find(x => String(x.id) === String(exId));
  if (!ex) return;
  const item = aiResult.workouts[wi].items[ii];
  item.exerciseId = ex.id; item.name = ex.name; item.group = ex.group;
  item.type = ex.type; item.youtubeUrl = ex.youtubeUrl; item.videoId = ex.videoId;
  closeModal(); renderAIPreview(); toast(ex.name + ' entrou no lugar.');
};
window.aiRemoveItem = function(wi, ii) {
  aiResult.workouts[wi].items.splice(ii, 1);
  renderAIPreview();
};
window.aiAddExercise = function(wi) {
  const w = aiResult.workouts[wi];
  const inWorkout = new Set(w.items.map(x => String(x.exerciseId)));
  openModal(`<h3>Adicionar exercício ao ${esc(w.name)}</h3>
    <input class="search" id="ai-add-search" type="search" placeholder="Buscar exercício…">
    <div id="ai-add-list"></div>`);
  const renderList = q => {
    const qq = (q || '').toLowerCase();
    const res = state.exercises.filter(ex => !inWorkout.has(String(ex.id)) && (!qq || ex.name.toLowerCase().includes(qq))).slice(0, 20);
    $('#ai-add-list').innerHTML = res.map(ex => `<div class="list-item" onclick="aiDoAdd(${wi},${ex.id})"><div class="grow"><div class="t">${esc(ex.name)}</div><div class="s">${esc(ex.group||'')} · ${esc(ex.channel||'')}</div></div><span class="badge">+ Adicionar</span></div>`).join('') || '<p class="muted small">Nenhum exercício encontrado.</p>';
  };
  renderList('');
  $('#ai-add-search').addEventListener('input', e => renderList(e.target.value));
};
window.aiDoAdd = function(wi, exId) {
  const ex = state.exercises.find(x => String(x.id) === String(exId));
  if (!ex) return;
  const p = aiResult.prescription;
  aiResult.workouts[wi].items.push({ exerciseId: ex.id, name: ex.name, group: ex.group, type: ex.type, videoId: ex.videoId, youtubeUrl: ex.youtubeUrl, sets: p.sets, reps: p.reps, restSeconds: p.restSeconds });
  closeModal(); renderAIPreview(); toast(ex.name + ' adicionado.');
};
window.applyAI = async function() {
  const r = aiResult;
  if (!r || aiBusy) return;
  const empty = r.workouts.findIndex(w => !w.items.length);
  if (empty >= 0) { toast(`O ${r.workouts[empty].name} ficou sem exercícios. Adicione ao menos um.`, 'err'); return; }
  aiBusy = true;
  const btn = $('#ai-apply');
  if (btn) { btn.classList.add('loading'); btn.disabled = true; }
  let ok = 0;
  for (const w of r.workouts) {
    try {
      await apiPost('/workouts', { studentId: r.studentId, name: w.name, items: w.items.map(it => ({ exerciseId: it.exerciseId, sets: it.sets, reps: it.reps, restSeconds: it.restSeconds })) });
      ok++;
    } catch(e) { /* segue para os demais; o resumo aparece no final */ }
  }
  aiBusy = false;
  if (ok === r.workouts.length) {
    toast(`${ok} treino(s) aplicado(s) ao aluno! ${aiFunny('appliedWorkout')}`);
    const sid = r.studentId;
    aiResult = null;
    location.hash = '#/aluno/' + sid;
  } else if (ok > 0) {
    toast(`${ok} de ${r.workouts.length} treino(s) aplicado(s). Verifique os demais.`, 'err');
    renderAIPreview();
  } else {
    toast('Não foi possível aplicar os treinos.', 'err');
    renderAIPreview();
  }
};

/* ---------------- DIETA ---------------- */
// Plano alimentar do personal para o aluno, com check-in por refeição.
const DIET_GOALS = [
  { id:'emagrecimento', label:'Emagrecimento' },
  { id:'hipertrofia', label:'Hipertrofia' },
  { id:'manutencao', label:'Manutenção' },
  { id:'personalizado', label:'Personalizado' },
];
const DIET_STATUS = [
  { id:'feita', label:'Feita', icon:'check', cls:'done' },
  { id:'nao_feita', label:'Não feita', icon:'x', cls:'missed' },
  { id:'substituida', label:'Substituída', icon:'swap', cls:'swapped' },
];
const DIET_NOTE = 'Este plano alimentar é uma sugestão do seu personal e não substitui o acompanhamento de um nutricionista. Os valores de calorias e macros são aproximados.';
let dietFoods = [];
let dietPlansCache = null;   // {templates, plans} do personal
let dietEditor = null;       // plano em edição {id, name, goal, targetKcal, meals:[{name, items:[{food, grams}]}]}
let dietAIShow = false;      // formulário da IA que monta a dieta aberto
let dietAIResult = null;     // prévia gerada pela IA (sem salvar)
let dietAIBusy = false;
let dietAIForm = { studentId:'', goal:'emagrecimento', sex:'feminino', weightKg:'', heightCm:'', age:'', activity:'moderado', mealsPerDay:5, restrictions:[], avoid:'' };
const DIET_AI_ACTIVITY = [
  { id:'sedentario', label:'Sedentário' }, { id:'leve', label:'Leve (1–3x/sem)' },
  { id:'moderado', label:'Moderado (3–5x/sem)' }, { id:'alto', label:'Alto (6–7x/sem)' },
  { id:'atleta', label:'Atleta' },
];
const DIET_AI_RESTRICTIONS = [
  { id:'sem_lactose', label:'Sem lactose' }, { id:'vegetariano', label:'Vegetariano' },
  { id:'vegano', label:'Vegano' }, { id:'sem_gluten', label:'Sem glúten' },
];


async function loadDietFoods() {
  if (!dietFoods.length) {
    const data = await apiGet('/foods');
    dietFoods = data.foods || [];
  }
}
function dietFoodByName(name) {
  const norm = s => String(s||'').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'').trim();
  const n = norm(name);
  return dietFoods.find(f => norm(f.name) === n);
}
function dietItemMacros(foodName, grams) {
  const f = dietFoodByName(foodName);
  if (!f) return null;
  const k = Number(grams||0)/100;
  const r1 = v => Math.round(v*10)/10;
  return { kcal:r1(f.kcal*k), protein:r1(f.protein*k), carbs:r1(f.carbs*k), fat:r1(f.fat*k) };
}
function dietSumMacros(list) {
  const t = { kcal:0, protein:0, carbs:0, fat:0 };
  for (const m of list) { if (!m) continue; t.kcal+=m.kcal||0; t.protein+=m.protein||0; t.carbs+=m.carbs||0; t.fat+=m.fat||0; }
  const r1 = v => Math.round(v*10)/10;
  return { kcal:r1(t.kcal), protein:r1(t.protein), carbs:r1(t.carbs), fat:r1(t.fat) };
}
function dietPlanTotals(plan) {
  const meals = (plan.meals||[]).map(m => dietSumMacros((m.items||[]).map(it => dietItemMacros(it.food, it.grams))));
  return dietSumMacros(meals);
}
function dietMacroGrid(t, targetKcal) {
  return `<div class="macro-grid">
    <div class="macro"><div class="num">${Math.round(t.kcal)}</div><div class="lbl">kcal${targetKcal ? ' / ' + targetKcal : ''}</div></div>
    <div class="macro"><div class="num">${t.protein}g</div><div class="lbl">Proteína</div></div>
    <div class="macro"><div class="num">${t.carbs}g</div><div class="lbl">Carbo</div></div>
    <div class="macro"><div class="num">${t.fat}g</div><div class="lbl">Gordura</div></div>
  </div>`;
}

async function renderDieta() {
  if (isTrainer()) return renderDietaTrainer();
  return renderDietaAluno();
}

async function renderDietaTrainer() {
  if (dietEditor) return renderDietaEditor();
  if (dietAIResult) return renderDietaAIPreview();
  if (dietAIShow) return renderDietaAIForm();
  view().innerHTML = `<h1 class="title-ico"><span class="ico-chip tone-green">${icon('utensils')}</span>Dieta</h1><p class="muted">Carregando…</p>`;
  try {
    await loadDietFoods();
    await loadStudents();
    dietPlansCache = await apiGet('/diet/plans');
  } catch(e) { handleApiError(e); return; }
  const { templates, plans } = dietPlansCache;
  const studentById = Object.fromEntries(state.students.map(s => [String(s.id), s]));
  view().innerHTML = `
  <div class="page-head"><div><h1 class="title-ico"><span class="ico-chip tone-green">${icon('utensils')}</span>Dieta</h1><p>Planos alimentares para seus alunos, com check-in por refeição e aderência.</p></div></div>
  <div class="diet-note">${icon('info')}<span>${DIET_NOTE}</span></div>
  <div class="card">
    <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start">
      <div><h3>${icon('zap')} Montar com IA</h3><p class="small muted">Informe objetivo, peso, altura e rotina do aluno: a IA calcula a meta e monta o plano em segundos. Você revisa e ajusta antes de aplicar.</p></div>
    </div>
    <div class="btn-row"><button class="btn" onclick="dietAIShow=true;renderDietaTrainer()">${icon('sparkles')} Montar dieta com IA</button></div>
  </div>
  <h3 class="section-title">Modelos prontos</h3>
  <p class="section-sub">Toque em "Usar modelo" para copiar o modelo e ajustar para um aluno.</p>
  ${templates.map(t => `<div class="card">
      <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start">
        <div><h3>${esc(t.name)}</h3><p class="small muted">${esc(t.description||'')}</p></div>
        <span class="badge badge-red">${Math.round(t.totals.kcal)} kcal</span>
      </div>
      ${dietMacroGrid(t.totals, t.targetKcal)}
      <p class="small muted">${t.meals.length} refeições · ${t.meals.map(m=>esc(m.name)).join(' · ')}</p>
      <div class="btn-row"><button class="btn btn-sm" onclick="dietUseTemplate('${t.id}')">Usar modelo</button></div>
    </div>`).join('')}
  <h3 class="section-title">Meus planos</h3>
  <div class="btn-row" style="margin-top:0;margin-bottom:12px"><button class="btn" onclick="dietNewPlan()">${icon('plus')} Novo plano do zero</button></div>
  ${plans.length === 0 ? '<p class="muted small">Você ainda não criou nenhum plano. Use um modelo pronto ou crie um do zero.</p>'
    : plans.map(p => `<div class="card">
      <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start">
        <div><h3>${esc(p.name)}</h3><p class="small muted">${esc((DIET_GOALS.find(g=>g.id===p.goal)||{}).label||p.goal)} · ${p.meals.length} refeições</p></div>
        <span class="badge badge-red">${Math.round(p.totals.kcal)} kcal</span>
      </div>
      ${dietMacroGrid(p.totals, p.targetKcal)}
      <p class="small muted">${(p.assignedStudentIds||[]).length ? 'Atribuído a: ' + (p.assignedStudentIds||[]).map(id => esc((studentById[String(id)]||{}).name || 'Aluno')).join(', ') : 'Ainda não atribuído a nenhum aluno.'}</p>
      <div class="btn-row">
        <button class="btn btn-sm" onclick="dietEditPlan(${p.id})">Editar</button>
        <button class="btn btn-ghost btn-sm" onclick="dietOpenAssign(${p.id})">Atribuir a aluno</button>
        <button class="btn btn-ghost btn-sm" onclick="dietDelete(${p.id})">Excluir</button>
      </div>
    </div>`).join('')}`;
}

function dietMealTotalsText(m) {
  const t = dietSumMacros((m.items||[]).map(it => dietItemMacros(it.food, it.grams)));
  return `${Math.round(t.kcal)} kcal · P ${t.protein}g · C ${t.carbs}g · G ${t.fat}g`;
}
function dietTotalsCard(ed, totals) {
  const target = ed.targetKcal || Math.round(totals.kcal);
  return `<div class="card" style="border-color:var(--red)"><h3>Totais do dia</h3>${dietMacroGrid(totals, target)}
    <p class="small muted">Meta: ${target} kcal · ${totals.kcal ? Math.round(totals.kcal/target*100) + '% da meta' : ''}</p></div>`;
}
function dietRefreshTotals() {
  const ed = dietEditor;
  if (!ed) return;
  const totals = dietPlanTotals(ed);
  const box = $('#diet-totals');
  if (box) box.innerHTML = dietTotalsCard(ed, totals);
  ed.meals.forEach((m, mi) => {
    const el = document.getElementById('diet-meal-totals-' + mi);
    if (el) el.textContent = dietMealTotalsText(m);
  });
}
window.dietField = function(el) {
  const d = el.dataset;
  if (d.f === 'name') dietEditor.name = el.value;
  else if (d.f === 'target') dietEditor.targetKcal = Number(el.value) || 0;
  else if (d.f === 'mealName') dietEditor.meals[+d.m].name = el.value;
  else if (d.f === 'food') dietEditor.meals[+d.m].items[+d.i].food = el.value;
  else if (d.f === 'grams') dietEditor.meals[+d.m].items[+d.i].grams = Number(el.value) || 0;
  dietRefreshTotals();
};
window.dietSetGoal = function(g) { dietEditor.goal = g; renderDietaEditor(); };
window.dietAddMeal = function() { dietEditor.meals.push({ name:'Refeição ' + (dietEditor.meals.length+1), items:[{ food:'', grams:100 }] }); renderDietaEditor(); };
window.dietRemoveMeal = function(mi) {
  if (dietEditor.meals.length <= 1) { toast('O plano precisa de ao menos uma refeição.', 'err'); return; }
  dietEditor.meals.splice(mi, 1); renderDietaEditor();
};
window.dietAddItem = function(mi) { dietEditor.meals[mi].items.push({ food:'', grams:100 }); renderDietaEditor(); };
window.dietRemoveItem = function(mi, ii) {
  if (dietEditor.meals[mi].items.length <= 1) { toast('A refeição precisa de ao menos um alimento.', 'err'); return; }
  dietEditor.meals[mi].items.splice(ii, 1); renderDietaEditor();
};
window.dietUseTemplate = function(tplId) {
  const tpl = (dietPlansCache.templates||[]).find(t => t.id === tplId);
  if (!tpl) return;
  dietEditor = {
    id: null, name: tpl.name, goal: tpl.goal, targetKcal: tpl.targetKcal,
    meals: JSON.parse(JSON.stringify(tpl.meals)).map(m => ({ name: m.name, items: m.items.map(it => ({ food: it.food, grams: it.grams })) })),
  };
  renderDietaEditor();
};
window.dietEditPlan = function(planId) {
  const p = (dietPlansCache.plans||[]).find(x => String(x.id) === String(planId));
  if (!p) return;
  dietEditor = {
    id: p.id, name: p.name, goal: p.goal, targetKcal: p.targetKcal,
    meals: JSON.parse(JSON.stringify(p.meals)).map(m => ({ name: m.name, items: m.items.map(it => ({ food: it.food, grams: it.grams })) })),
  };
  renderDietaEditor();
};
window.dietNewPlan = function() {
  dietEditor = { id: null, name: '', goal: 'personalizado', targetKcal: 0,
    meals: [{ name: 'Café da manhã', items: [{ food: '', grams: 100 }] }] };
  renderDietaEditor();
};
window.dietSave = async function() {
  const body = { name: dietEditor.name, goal: dietEditor.goal, targetKcal: dietEditor.targetKcal || undefined, meals: dietEditor.meals };
  try {
    if (dietEditor.id) await apiPut('/diet/plans/' + dietEditor.id, body);
    else await apiPost('/diet/plans', body);
    dietPlansCache = null; dietEditor = null;
    toast('Plano alimentar salvo!');
    renderDietaTrainer();
  } catch(e) { handleApiError(e); }
};
window.dietOpenAssign = async function(planId) {
  try { await loadStudents(); } catch(e) { handleApiError(e); return; }
  const actives = state.students.filter(s => s.active !== false);
  if (!actives.length) { toast('Cadastre um aluno primeiro.', 'err'); return; }
  openModal(`<h3>Atribuir plano</h3><p class="small muted">Escolha o aluno que vai receber este plano alimentar. Se ele já tiver um plano, será substituído.</p>
    <label for="diet-assign-student">Aluno</label>
    <select id="diet-assign-student">${actives.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select>
    <div class="btn-row"><button class="btn btn-ghost" style="flex:1" onclick="closeModal()">Cancelar</button>
    <button class="btn" style="flex:1" onclick="dietDoAssign(${planId})">Atribuir plano</button></div>`);
};
window.dietDoAssign = async function(planId) {
  const studentId = ($('#diet-assign-student')||{}).value;
  if (!studentId) { toast('Selecione o aluno.', 'err'); return; }
  try {
    await apiPost('/diet/assign', { planId, studentId });
    closeModal(); toast('Plano atribuído ao aluno!');
    dietPlansCache = null; renderDietaTrainer();
  } catch(e) { handleApiError(e); }
};
window.dietDelete = function(planId) {
  const p = (dietPlansCache.plans||[]).find(x => String(x.id) === String(planId));
  const name = p ? p.name : 'este plano';
  confirmModal('Excluir plano', `Excluir o plano "${name}"? Alunos com esse plano ficarão sem plano alimentar.`, 'Excluir', async () => {
    try { await apiDel('/diet/plans/' + planId); dietPlansCache = null; toast('Plano excluído.'); renderDietaTrainer(); }
    catch(e) { handleApiError(e); }
  });
};

function renderDietaEditor() {
  const ed = dietEditor;
  const totals = dietPlanTotals(ed);
  view().innerHTML = `
  <div class="btn-row" style="margin-top:0"><button class="btn btn-ghost btn-sm" onclick="dietEditor=null;renderDietaTrainer()">${icon('chevronLeft')} Voltar para planos</button></div>
  <div class="page-head" style="margin-top:12px"><div><h1>${ed.id ? 'Editar plano' : 'Novo plano alimentar'}</h1><p>Monte as refeições com alimentos da base. Os macros são calculados na hora.</p></div></div>
  <div class="card">
    <label for="diet-name">Nome do plano</label>
    <input id="diet-name" type="text" placeholder="Ex.: Emagrecimento — Ana" value="${esc(ed.name)}" data-f="name" oninput="dietField(this)">
    <label>Objetivo</label>
    <div class="chips">${DIET_GOALS.map(g=>`<button class="chip ${ed.goal===g.id?'active':''}" onclick="dietSetGoal('${g.id}')">${g.label}</button>`).join('')}</div>
    <label for="diet-target">Meta diária (kcal)</label>
    <input id="diet-target" type="number" min="800" max="6000" step="50" placeholder="Ex.: 2000 (vazio = total do plano)" value="${ed.targetKcal || ''}" data-f="target" oninput="dietField(this)">
  </div>
  <div id="diet-totals">${dietTotalsCard(ed, totals)}</div>
  <datalist id="diet-foods-list">${dietFoods.map(f=>`<option value="${esc(f.name)}">`).join('')}</datalist>
  ${ed.meals.map((m, mi) => `
    <div class="card">
      <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start">
        <input type="text" value="${esc(m.name)}" data-f="mealName" data-m="${mi}" oninput="dietField(this)" style="font-weight:700" aria-label="Nome da refeição">
        <button class="icon-btn" title="Remover refeição" onclick="dietRemoveMeal(${mi})">${icon('x')}</button>
      </div>
      <div id="diet-meal-totals-${mi}" class="small muted" style="margin-top:6px">${dietMealTotalsText(m)}</div>
      ${(m.items||[]).map((it, ii) => `
        <div class="food-row">
          <input type="text" list="diet-foods-list" placeholder="Buscar alimento…" value="${esc(it.food)}" data-f="food" data-m="${mi}" data-i="${ii}" oninput="dietField(this)" aria-label="Alimento">
          <input type="number" min="1" max="2000" step="1" value="${it.grams}" data-f="grams" data-m="${mi}" data-i="${ii}" oninput="dietField(this)" aria-label="Gramas"> g
          <button class="icon-btn" title="Remover alimento" onclick="dietRemoveItem(${mi},${ii})">${icon('x')}</button>
        </div>`).join('')}
      <div class="btn-row"><button class="btn btn-ghost btn-sm" onclick="dietAddItem(${mi})">${icon('plus')} Adicionar alimento</button></div>
    </div>`).join('')}
  <div class="btn-row"><button class="btn btn-ghost" onclick="dietAddMeal()">${icon('plus')} Adicionar refeição</button></div>
  <div class="btn-row" style="position:sticky;bottom:76px;background:var(--bg);padding:12px 0">
    <button class="btn" style="flex:1" onclick="dietSave()">${ed.id ? 'Salvar alterações' : 'Criar plano'}</button>
    <button class="btn btn-ghost" onclick="dietEditor=null;renderDietaTrainer()">Cancelar</button>
  </div>`;
}

/* ---- IA que monta a dieta: formulário -> prévia -> salvar/atribuir ---- */
async function renderDietaAIForm() {
  view().innerHTML = `<h1 class="title-ico"><span class="ico-chip tone-green">${icon('utensils')}</span>Montar dieta com IA</h1><p class="muted">Carregando…</p>`;
  try { await loadDietFoods(); await loadStudents(); } catch(e) { handleApiError(e); return; }
  const f = dietAIForm;
  const actives = state.students.filter(s => s.active !== false);
  view().innerHTML = `
  <div class="btn-row" style="margin-top:0"><button class="btn btn-ghost btn-sm" onclick="dietAIShow=false;renderDietaTrainer()">${icon('chevronLeft')} Voltar para planos</button></div>
  <div class="page-head" style="margin-top:12px"><div><h1 class="title-ico"><span class="ico-chip tone-green">${icon('zap')}</span>Montar dieta com IA</h1>
  <p>A IA calcula a meta de calorias e macros do aluno e monta o plano com alimentos da base. Você revisa, troca o que quiser e só então aplica.</p></div></div>
  <div class="diet-note">${icon('info')}<span>${DIET_NOTE}</span></div>
  <div class="card">
    <label for="dai-student">Aluno</label>
    <select id="dai-student"><option value="">Selecione o aluno…</option>
      ${actives.map(s=>`<option value="${s.id}" ${String(f.studentId)===String(s.id)?'selected':''}>${esc(s.name)}</option>`).join('')}</select>
    <label>Objetivo</label>
    <div class="chips" id="dai-goal-chips">${DIET_GOALS.filter(g=>g.id!=='personalizado').map(g=>`<button class="chip ${f.goal===g.id?'active':''}" data-v="${g.id}">${g.label}</button>`).join('')}</div>
    <label>Sexo</label>
    <div class="chips" id="dai-sex-chips">
      <button class="chip ${f.sex==='feminino'?'active':''}" data-v="feminino">Feminino</button>
      <button class="chip ${f.sex==='masculino'?'active':''}" data-v="masculino">Masculino</button>
    </div>
    <div class="mini">
      <div><label for="dai-weight">Peso (kg)</label><input id="dai-weight" type="number" min="30" max="300" step="0.5" placeholder="Ex.: 70" value="${esc(f.weightKg)}"></div>
      <div><label for="dai-height">Altura (cm)</label><input id="dai-height" type="number" min="120" max="230" step="1" placeholder="Ex.: 165" value="${esc(f.heightCm)}"></div>
      <div><label for="dai-age">Idade</label><input id="dai-age" type="number" min="10" max="100" step="1" placeholder="Ex.: 32" value="${esc(f.age)}"></div>
    </div>
    <label>Nível de atividade</label>
    <div class="chips" id="dai-activity-chips">${DIET_AI_ACTIVITY.map(a=>`<button class="chip ${f.activity===a.id?'active':''}" data-v="${a.id}">${a.label}</button>`).join('')}</div>
    <label>Refeições por dia</label>
    <div class="chips" id="dai-meals-chips">${[3,4,5,6].map(n=>`<button class="chip ${f.mealsPerDay===n?'active':''}" data-v="${n}">${n} refeições</button>`).join('')}</div>
    <label>Restrições (toque para marcar)</label>
    <div class="chips" id="dai-restr-chips">${DIET_AI_RESTRICTIONS.map(r=>`<button class="chip ${f.restrictions.includes(r.id)?'active':''}" data-v="${r.id}">${r.label}</button>`).join('')}</div>
    <label for="dai-avoid">Alimentos a evitar (opcional, separados por vírgula)</label>
    <input id="dai-avoid" type="text" placeholder="Ex.: banana, atum, brócolis" value="${esc(f.avoid)}">
    <div class="btn-row"><button class="btn btn-block" id="dai-generate" onclick="generateDietAI()">${icon('sparkles')} Gerar dieta com IA</button></div>
    <p class="small muted" style="margin-top:10px">A meta usa a fórmula de Mifflin-St Jeor com o nível de atividade e o ajuste do objetivo. Nada vai pro aluno sem a sua aprovação.</p>
  </div>`;
  bindChipRow('#dai-goal-chips', v => { dietAIForm.goal = v; });
  bindChipRow('#dai-sex-chips', v => { dietAIForm.sex = v; });
  bindChipRow('#dai-activity-chips', v => { dietAIForm.activity = v; });
  bindChipRow('#dai-meals-chips', v => { dietAIForm.mealsPerDay = Number(v); });
  bindChipRow('#dai-restr-chips', (v, on) => {
    dietAIForm.restrictions = on
      ? [...dietAIForm.restrictions, v]
      : dietAIForm.restrictions.filter(r => r !== v);
  }, true);
  $('#dai-student').addEventListener('change', e => { dietAIForm.studentId = e.target.value; });
}

window.generateDietAI = async function() {
  const f = dietAIForm;
  const studentId = ($('#dai-student') || {}).value || f.studentId;
  if (!studentId) { toast('Selecione o aluno.', 'err'); return; }
  f.studentId = studentId;
  f.weightKg = ($('#dai-weight') || {}).value || '';
  f.heightCm = ($('#dai-height') || {}).value || '';
  f.age = ($('#dai-age') || {}).value || '';
  f.avoid = ($('#dai-avoid') || {}).value || '';
  if (!f.weightKg || !f.heightCm || !f.age) { toast('Informe peso, altura e idade do aluno.', 'err'); return; }
  if (dietAIBusy) return;
  dietAIBusy = true;
  const btn = $('#dai-generate');
  if (btn) { btn.classList.add('loading'); btn.disabled = true; btn.textContent = aiFunny('loadingDiet'); }
  try {
    dietAIResult = await apiPost('/ai/diet', {
      studentId, goal: f.goal, sex: f.sex,
      weightKg: Number(f.weightKg), heightCm: Number(f.heightCm), age: Number(f.age),
      activity: f.activity, mealsPerDay: f.mealsPerDay, restrictions: f.restrictions,
      avoidFoods: f.avoid.split(',').map(x => x.trim()).filter(Boolean),
    });
    renderDietaAIPreview();
    toast(aiFunny('previewDiet'));
  } catch(e) { handleApiError(e); if (btn) { btn.classList.remove('loading'); btn.disabled = false; } }
  finally { dietAIBusy = false; }
};

function dietAIMealTotalsText(m) {
  const t = dietSumMacros((m.items||[]).map(it => dietItemMacros(it.food, it.grams)));
  return `${Math.round(t.kcal)} kcal · P ${t.protein}g · C ${t.carbs}g · G ${t.fat}g`;
}
function renderDietaAIPreview() {
  const r = dietAIResult;
  const totals = dietPlanTotals(r);
  view().innerHTML = `
  <div class="btn-row" style="margin-top:0"><button class="btn btn-ghost btn-sm" onclick="dietAIResult=null;renderDietaTrainer()">${icon('chevronLeft')} Voltar e gerar outro</button></div>
  <div class="page-head" style="margin-top:12px"><div><h1 class="title-ico"><span class="ico-chip tone-green">${icon('zap')}</span>Dieta gerada pela IA</h1>
  <p>${esc(r.studentName || '')} · ${esc(r.goalLabel || '')} · meta de ${r.targetKcal} kcal/dia · ${r.meals.length} refeições</p>
  <p class="small" style="color:var(--gold);font-weight:600">${esc(aiFunny('previewDiet'))}</p></div></div>
  <div class="diet-note">${icon('info')}<span>${DIET_NOTE}</span></div>
  <div class="card" style="border-color:var(--red)"><h3>Totais do dia</h3>${dietMacroGrid(totals, r.targetKcal)}
    <p class="small muted">Meta de macros: P ${r.macrosTarget.protein}g · C ${r.macrosTarget.carbs}g · G ${r.macrosTarget.fat}g · gasto estimado ${r.tdee} kcal/dia (basal ${r.bmr})</p>
    <label for="dai-plan-name">Nome do plano</label>
    <input id="dai-plan-name" type="text" value="${esc(r.name)}">
  </div>
  ${r.warnings && r.warnings.length ? `<div class="card warn-card"><h3>${icon('alert')} Ajustes feitos pela IA</h3>${r.warnings.map(w=>`<p class="small muted">${esc(w)}</p>`).join('')}</div>` : ''}
  <datalist id="diet-foods-list">${dietFoods.map(f=>`<option value="${esc(f.name)}">`).join('')}</datalist>
  ${r.meals.map((m, mi) => `
    <div class="card">
      <h3>${esc(m.name)}</h3>
      <div id="dai-meal-totals-${mi}" class="small muted" style="margin-top:6px">${dietAIMealTotalsText(m)}</div>
      ${(m.items||[]).map((it, ii) => `
        <div class="food-row">
          <input type="text" list="diet-foods-list" value="${esc(it.food)}" data-m="${mi}" data-i="${ii}" onchange="dietAIItemFood(this)" aria-label="Alimento">
          <input type="number" min="1" max="2000" step="5" value="${it.grams}" data-m="${mi}" data-i="${ii}" onchange="dietAIItemGrams(this)" aria-label="Gramas"> g
          <button class="icon-btn" title="Trocar alimento" onclick="dietAISwap(${mi},${ii})">${icon('swap')}</button>
          <button class="icon-btn" title="Remover alimento" onclick="dietAIRemoveItem(${mi},${ii})">${icon('x')}</button>
        </div>`).join('')}
    </div>`).join('')}
  <div class="btn-row" style="position:sticky;bottom:76px;background:var(--bg);padding:12px 0">
    <button class="btn" style="flex:1" id="dai-apply" onclick="applyDietAI(true)">Salvar e atribuir ao aluno</button>
    <button class="btn btn-ghost" onclick="applyDietAI(false)">Só salvar</button>
    <button class="btn btn-ghost" onclick="dietAIToEditor()">Ajustar no editor</button>
  </div>`;
}
function dietAIRefreshTotals() {
  const r = dietAIResult;
  if (!r) return;
  renderDietaAIPreview();
}
window.dietAIItemFood = function(el) {
  const { m, i } = el.dataset;
  dietAIResult.meals[+m].items[+i].food = el.value;
  dietAIRefreshTotals();
};
window.dietAIItemGrams = function(el) {
  const { m, i } = el.dataset;
  dietAIResult.meals[+m].items[+i].grams = Number(el.value) || 0;
  dietAIRefreshTotals();
};
window.dietAIRemoveItem = function(mi, ii) {
  if (dietAIResult.meals[mi].items.length <= 1) { toast('A refeição precisa de ao menos um alimento.', 'err'); return; }
  dietAIResult.meals[mi].items.splice(ii, 1);
  renderDietaAIPreview();
};
window.dietAISwap = function(mi, ii) {
  const item = dietAIResult.meals[mi].items[ii];
  openModal(`<h3>Trocar alimento</h3><p class="small muted">No lugar de ${esc(item.food)} (${item.grams} g):</p>
    <input class="search" id="dai-swap-search" type="search" placeholder="Buscar alimento…">
    <div id="dai-swap-list"></div>`);
  const renderList = q => {
    const qq = (q || '').toLowerCase();
    const res = dietFoods.filter(f => f.name !== item.food && (!qq || f.name.toLowerCase().includes(qq))).slice(0, 20);
    $('#dai-swap-list').innerHTML = res.map(f => `<div class="list-item" onclick="dietAIDoSwap(${mi},${ii},'${esc(f.name).replace(/'/g, "\\'")}')"><div class="grow"><div class="t">${esc(f.name)}</div><div class="s">${f.kcal} kcal · P ${f.protein}g · C ${f.carbs}g · G ${f.fat}g (100 g)</div></div>${chev()}</div>`).join('') || '<p class="muted small">Nenhum alimento encontrado.</p>';
  };
  renderList('');
  $('#dai-swap-search').addEventListener('input', e => renderList(e.target.value));
};
window.dietAIDoSwap = function(mi, ii, foodName) {
  dietAIResult.meals[mi].items[ii].food = foodName;
  closeModal(); renderDietaAIPreview(); toast(foodName + ' entrou no lugar.');
};
window.dietAIToEditor = function() {
  const r = dietAIResult;
  dietEditor = {
    id: null, name: ($('#dai-plan-name') || {}).value || r.name, goal: r.goal, targetKcal: r.targetKcal,
    meals: r.meals.map(m => ({ name: m.name, items: m.items.map(it => ({ food: it.food, grams: it.grams })) })),
  };
  dietAIResult = null; dietAIShow = false;
  renderDietaEditor();
};
window.applyDietAI = async function(assign) {
  const r = dietAIResult;
  if (!r || dietAIBusy) return;
  const name = (($('#dai-plan-name') || {}).value || r.name).trim();
  dietAIBusy = true;
  const btn = $('#dai-apply');
  if (btn) { btn.classList.add('loading'); btn.disabled = true; }
  try {
    const plan = await apiPost('/diet/plans', {
      name, goal: r.goal, targetKcal: r.targetKcal,
      meals: r.meals.map(m => ({ name: m.name, items: m.items.map(it => ({ food: it.food, grams: it.grams })) })),
    });
    if (assign) await apiPost('/diet/assign', { planId: plan.id, studentId: r.studentId });
    dietAIResult = null; dietAIShow = false; dietPlansCache = null;
    toast(assign ? `Plano atribuído ao aluno! ${aiFunny('appliedDiet')}` : 'Plano alimentar salvo!');
    renderDietaTrainer();
  } catch(e) { handleApiError(e); renderDietaAIPreview(); }
  finally { dietAIBusy = false; }
};

async function renderDietaAluno() {
  view().innerHTML = `<h1 class="title-ico"><span class="ico-chip tone-green">${icon('utensils')}</span>Dieta</h1><p class="muted">Carregando…</p>`;
  let data = null;
  try { data = await apiGet('/diet/me'); } catch(e) { handleApiError(e); return; }
  const plan = data.plan;
  if (!plan) {
    view().innerHTML = `
    <div class="page-head"><div><h1 class="title-ico"><span class="ico-chip tone-green">${icon('utensils')}</span>Dieta</h1><p>Seu plano alimentar, montado pelo seu personal.</p></div></div>
    <div class="empty"><div class="big">${icon('utensils')}</div><h3>Nenhum plano alimentar ainda</h3><p>Seu personal ainda não montou um plano alimentar para você. Fale com ele!</p>
    <div class="btn-row" style="justify-content:center"><a class="btn" href="#/chat">${icon('chat')} Falar com o personal</a></div></div>
    <div class="diet-note">${icon('info')}<span>${DIET_NOTE}</span></div>`;
    return;
  }
  const byMeal = {};
  (data.today||[]).forEach(c => { byMeal[c.mealIndex] = c.status; });
  const goalLabel = (DIET_GOALS.find(g=>g.id===plan.goal)||{}).label || '';
  view().innerHTML = `
  <div class="page-head"><div><h1 class="title-ico"><span class="ico-chip tone-green">${icon('utensils')}</span>${esc(plan.name)}</h1><p>${esc(goalLabel)} · Plano alimentar de hoje · ${plan.meals.length} refeições</p></div></div>
  <div class="card" style="border-color:var(--red)"><h3>Totais do dia</h3>${dietMacroGrid(plan.totals, plan.targetKcal)}</div>
  ${plan.meals.map((m, mi) => {
    const st = byMeal[mi];
    return `<div class="card">
      <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start">
        <div><h3>${esc(m.name)}</h3><p class="small muted">${Math.round(m.totals.kcal)} kcal · P ${m.totals.protein}g · C ${m.totals.carbs}g · G ${m.totals.fat}g</p></div>
        ${st ? `<span class="badge ${st === 'feita' ? 'badge-ok' : st === 'substituida' ? 'badge-warn' : ''}">${st === 'feita' ? icon('check') + ' Feita' : st === 'substituida' ? icon('swap') + ' Substituída' : icon('x') + ' Não feita'}</span>` : ''}
      </div>
      ${m.items.map(it => `<div class="kv"><span>${esc(it.food)}</span><b>${it.grams} g · ${it.macros ? Math.round(it.macros.kcal) + ' kcal' : '—'}</b></div>`).join('')}
      <div class="meal-status">
        ${DIET_STATUS.map(s => `<button class="chip ${st === s.id ? s.cls : ''}" onclick="dietCheckin(${mi},'${s.id}')">${icon(s.icon)} ${s.label}</button>`).join('')}
      </div>
    </div>`;
  }).join('')}
  <div class="diet-note">${icon('info')}<span>${DIET_NOTE}</span></div>
  <div class="btn-row"><a class="btn btn-ghost" href="#/chat">${icon('chat')} Perguntar ao personal</a></div>`;
}
window.dietCheckin = async function(mealIndex, status) {
  try {
    await apiPost('/diet/checkin', { mealIndex, status });
    const labels = { feita: 'Refeição marcada como feita!', nao_feita: 'Refeição marcada como não feita.', substituida: 'Refeição marcada como substituída.' };
    toast(labels[status] || 'Check-in registrado!');
    renderDietaAluno();
  } catch(e) { handleApiError(e); }
};

/* Caixa de avisos do aluno: mesmos gatilhos dos lembretes do personal,
   gerados no servidor sem duplicar no mesmo dia. A notificação do
   navegador (Notification API) só avisa com o app aberto/recente — sem
   prometer push garantido com o app fechado. */
window.markNoticesRead = async function() {
  try { await apiPost('/notices/read', {}); route(); }
  catch(e) { handleApiError(e); }
};
window.askNotificationPermission = async function() {
  if (typeof Notification === 'undefined') {
    toast('Este navegador não tem notificação por aqui. Os avisos continuam nesta tela.', 'err');
    return;
  }
  try {
    const perm = await Notification.requestPermission();
    if (perm === 'granted') {
      toast('Notificação permitida neste aparelho!');
      new Notification('TT Training', { body: 'Pronto! Avisos de treino e vencimento aparecem aqui quando você abrir o app.' });
    } else {
      toast('Notificação não permitida. Os avisos continuam na tela inicial do app.', 'err');
    }
    route();
  } catch(_) { toast('Não foi possível pedir a permissão agora.', 'err'); }
};
function maybeNotifyNotices(notices) {
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const unread = (notices || []).filter(n => !n.read);
    if (!unread.length) return;
    const key = 'tt_notice_notified_' + unread.map(n => n.id).join('-');
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, '1');
    new Notification('TT Training — ' + unread[0].title, { body: unread[0].body });
  } catch(_) {}
}

/* ---------------- HOME DO ALUNO ---------------- */
async function renderHomeAluno() {
  view().innerHTML = `<div class="skel" style="height:150px;margin-bottom:14px"></div>
  <div class="skel" style="height:120px;margin-bottom:14px"></div>
  <div class="grid grid-2"><div class="skel" style="height:84px"></div><div class="skel" style="height:84px"></div></div>`;
  let workouts = [], sessions = [], evo = null;
  const sid = state.user.id;
  let offlineHome = false;
  try {
    workouts = await apiGet('/workouts?studentId=' + sid);
    cacheMyWorkouts(workouts);
  } catch(_) {
    // Sem internet: mostra os treinos guardados no aparelho.
    workouts = loadCachedMyWorkouts();
    offlineHome = workouts.length > 0;
  }
  sessions = await apiGet('/sessions?studentId=' + sid).catch(()=>[]);
  try { evo = await apiGet('/evolution/' + sid); } catch(_) {}
  let ck = null;
  try { ck = await apiGet('/checkins?studentId=' + sid); } catch(_) {}
  let stuSub = null;
  try { stuSub = await apiGet('/student/subscription'); } catch(_) {}
  let anamPending = [];
  try { anamPending = (await apiGet('/anamnesis/responses')).filter(r => r.status === 'pending'); } catch(_) {}
  let notices = [], noticesUnread = 0;
  try {
    const nd = await apiGet('/notices');
    notices = nd.notices || []; noticesUnread = nd.unread || 0;
  } catch(_) {}
  maybeNotifyNotices(notices);
  const today = workouts[0];
  const records = evoRecords(evo);
  const totalSets = today ? (today.items||[]).reduce((n, it) => n + (Number(it.sets)||0), 0) : 0;
  const pendingSync = pendingSessionsCount();
  const streak = ck ? ck.streak || 0 : 0;
  const checkinDone = !!(ck && ck.today);
  view().innerHTML = `
  ${state.user.needsCpf ? `<div class="card" style="border-color:#E50914"><h3>Complete seu CPF</h3><p class="small muted">Agora cada conta é identificada pelo CPF (uma conta por CPF). Complete para assinar o Plano do Aluno ou comprar ficha. ${CPF_NOTICE}</p><div class="btn-row"><button class="btn btn-sm" onclick="renderCompleteCpf()">Completar CPF</button></div></div>` : ''}
  ${anamPending.length ? `<div class="card" style="border-color:rgba(255,46,62,.45)"><h3 class="title-ico"><span class="ico-chip">${icon('clipboardCheck')}</span>Anamnese para responder</h3><p class="small muted" style="margin-top:6px">Seu personal enviou: ${anamPending.map(r => esc(r.templateName)).join(', ')}. Leva menos de 2 minutos.</p><div class="btn-row"><a class="btn btn-sm" href="#/anamnese">Responder agora</a></div></div>` : ''}
  ${pendingSync > 0 ? `<div class="offline-note">${icon('clock')}<span>${pendingSync} treino(s) concluído(s) sem internet — será(ão) enviado(s) ao seu personal quando a conexão voltar.</span></div>` : ''}
  ${offlineHome ? `<div class="offline-note">${icon('wifiOff')}<span>Sem internet: mostrando os treinos guardados neste aparelho. O treino em texto funciona; os vídeos podem não tocar.</span></div>` : ''}
  ${notices.length ? `<div class="card" style="border-color:rgba(255,176,32,.45)">
    <h3 class="title-ico"><span class="ico-chip tone-gold" style="width:38px;height:38px;border-radius:12px">${icon('bell')}</span>Avisos${noticesUnread ? ` (${noticesUnread} novo(s))` : ''}</h3>
    ${notices.slice(0, 5).map(n => `<div class="notice-item"><div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start"><b>${esc(n.title)}${n.read ? '' : ' <span class="badge badge-warn">novo</span>'}</b><span class="small muted" style="flex-shrink:0">${fmtDate(n.date + 'T12:00:00')}</span></div><p class="small muted" style="margin-top:3px">${esc(n.body)}</p></div>`).join('')}
    <div class="btn-row">
      ${noticesUnread ? '<button class="btn btn-ghost btn-sm" onclick="markNoticesRead()">Marcar como lidos</button>' : ''}
      ${typeof Notification !== 'undefined' && Notification.permission !== 'granted'
        ? '<button class="btn btn-ghost btn-sm" onclick="askNotificationPermission()">Permitir notificação neste aparelho</button>' : ''}
    </div>
    <p class="small muted" style="margin-top:8px">A notificação do navegador avisa quando você abre o app. Não é uma promessa de aviso com o app fechado — para isso seria preciso um serviço de push, que ainda não temos.</p>
  </div>` : ''}
  ${today ? `<div class="hero-workout">
      <div class="hero-eyebrow">Treino de hoje</div>
      <h2>${esc(today.name)}</h2>
      <div class="hero-sub">${(today.items||[]).length} exercícios · ${totalSets} séries</div>
      <div class="btn-row"><a class="btn btn-white btn-block" href="#/execucao/${today.id}">${icon('play')} Começar treino</a></div>
      <div class="hero-meta">
        <span class="pill">${icon('flame')} ${streak} dia(s) de sequência</span>
        <span class="pill">${checkinDone ? icon('checkCircle') + ' Check-in de hoje feito' : icon('clipboardCheck') + ' Check-in de hoje pendente'}</span>
      </div>
    </div>` : `<div class="empty"><div class="big">${icon('dumbbell')}</div><h3>Nenhum treino por aqui ainda</h3><p>Seu personal ainda não montou um treino para você. Fale com ele!</p><div class="btn-row" style="justify-content:center"><a class="btn" href="#/chat">${icon('chat')} Falar com o personal</a></div></div>`}
  ${workouts.length > 1 ? `<h3 class="section-title">Próximos treinos</h3>
    ${workouts.slice(1).map(w => `<div class="list-item" onclick="location.hash='#/execucao/${w.id}'">
      <div class="grow"><div class="t">${esc(w.name)}</div><div class="s">${(w.items||[]).length} exercícios</div></div>${chev()}</div>`).join('')}` : ''}
  ${stuSub && stuSub.planStatus !== 'paid' ? upsellCard('Plano do Aluno: R$ 29,90/mês', 'Pacote mensal de ficha: 1 ficha nova por mês com o seu personal. Vídeos, dieta e dicas já são livres no app. Uma ficha avulsa custa cerca de R$ 100 no mercado — ou compre só a ficha por R$ 79,90.') : ''}
  ${checkinCard(ck)}
  <h3 class="section-title">Seu progresso</h3>
  <div class="grid grid-2">
    <div class="card stat stat-card"><div class="num">${sessions.length}</div><div class="lbl">Treinos concluídos</div></div>
    <div class="card stat stat-card"><div class="num">${records.length}</div><div class="lbl">Recordes de carga</div></div>
  </div>
  ${records.length ? `<div class="card">${records.slice(0,5).map(r => `<div class="kv"><span>${esc(r.name)}</span><b>${esc(String(r.maxLoadKg))} kg</b></div>`).join('')}
    <div class="btn-row"><a class="btn btn-ghost btn-sm" href="#/evolucao">Ver evolução completa</a></div></div>` : ''}`;
  const ckForm = $('#checkin-form');
  if (ckForm) ckForm.addEventListener('submit', async e => {
    e.preventDefault();
    const body = {
      workoutDone: $('#ck-workout').checked,
      waterGlasses: $('#ck-water').value === '' ? null : Number($('#ck-water').value),
      sleepHours: $('#ck-sleep').value === '' ? null : Number($('#ck-sleep').value),
      mood: checkinMood || null,
    };
    try {
      const saved = await apiPost('/checkins', body);
      toast(`Check-in registrado! ${saved.streak} dia(s) seguidos.`);
      route();
    } catch(err) { handleApiError(err); }
  });
}

/* ---------------- EXECUÇÃO DO TREINO ---------------- */
async function renderExecucao(workoutId) {
  view().innerHTML = `<h1>Treino</h1><p class="muted">Carregando…</p>`;
  let w;
  let offlineExec = false;
  let cachedExercises = [];
  try {
    w = await apiGet('/workouts/' + workoutId);
    await loadExercises();
    // Guarda ficha + exercícios usados neste aparelho para abrir offline.
    const needed = new Set((w.items || []).map(it => String(it.exerciseId)));
    cacheWorkout(w, state.exercises.filter(x => needed.has(String(x.id))));
  } catch(e) {
    const cached = loadCachedWorkout(workoutId);
    if (!cached || !cached.workout) { handleApiError(e); return; }
    w = cached.workout;
    cachedExercises = cached.exercises || [];
    offlineExec = true;
  }
  const exById = Object.fromEntries(
    [...cachedExercises, ...state.exercises].map(x => [String(x.id), x]));
  state.exec = {
    workoutId: w.id, studentId: w.studentId || state.user.id,
    clientActionId: window.TTOffline.newActionId(),
    items: (w.items||[]).map(it => ({ ...it, sets: Array.from({length: it.sets||3}, () => ({ reps: it.reps, loadKg: '', done: false })) })),
  };
  // Rascunho salvo no aparelho: se o aluno saiu no meio do treino (ou ficou
  // sem internet), as séries já feitas voltam marcadas — nada se perde.
  // O id da ação também volta: concluir e reenviar não duplica no servidor.
  const draft = loadExecDraft(w.id);
  if (draft && draft.clientActionId) state.exec.clientActionId = draft.clientActionId;
  if (draft && Array.isArray(draft.items) && draft.items.length === state.exec.items.length) {
    state.exec.items.forEach((it, i) => {
      const d = draft.items[i];
      if (!d || !Array.isArray(d.sets)) return;
      it.sets.forEach((s, j) => { const ds = d.sets[j]; if (ds) { s.reps = ds.reps; s.loadKg = ds.loadKg; s.done = !!ds.done; } });
    });
  }
  saveExecDraft();
  const totalSets = state.exec.items.reduce((n,i)=>n+i.sets.length,0);
  // Vídeos próprios do personal neste treino: baixáveis para tocar offline.
  const ownVideoExercises = [...new Map(state.exec.items
    .map(it => exById[String(it.exerciseId)])
    .filter(ex => ex && ex.ownVideo)
    .map(ex => [String(ex.id), ex])).values()];
  state.exec.ownVideoExercises = ownVideoExercises;
  const ownVideoTotal = ownVideoExercises.reduce((n, ex) => n + (ex.ownVideo.sizeBytes || 0), 0);
  view().innerHTML = `
  <a href="#/home" class="back-link">${icon('chevronLeft')} Voltar</a>
  <h1 style="margin-top:12px">${esc(w.name)}</h1>
  <p class="muted small">${state.exec.items.length} exercícios · ${totalSets} séries no total</p>
  ${offlineExec || !navigator.onLine ? `<div class="offline-note" style="margin-top:12px">${icon('wifiOff')}<span>Sem internet: treino em texto funciona. Vídeo do YouTube pode não tocar; <b>vídeo do seu personal já baixado toca normalmente</b>. Marque as séries e conclua — tudo fica guardado neste aparelho e envia sozinho quando a internet voltar.</span></div>` : ''}
  ${ownVideoExercises.length ? `<div class="card" style="border-color:rgba(43,217,107,.4)">
    <h3 class="title-ico"><span class="ico-chip tone-green" style="width:38px;height:38px;border-radius:12px">${icon('download')}</span>Vídeos do seu personal</h3>
    <p class="small muted" style="margin-top:8px">${ownVideoExercises.length} vídeo(s) próprio(s) neste treino · <b>${fmtMB(ownVideoTotal)}</b> no total. Baixe com internet (de preferência no Wi-Fi) e eles tocam sem internet. Nada baixa sozinho: só quando você tocar.</p>
    <p class="small" id="own-video-download-status">Conferindo o que já está neste aparelho…</p>
    <div class="progress" style="margin-top:8px"><i id="own-video-download-bar" style="width:0%"></i></div>
    <div class="btn-row">
      <button class="btn btn-sm" id="own-video-download-btn" onclick="downloadWorkoutVideos()">${icon('download')} Baixar treino para usar sem internet (${fmtMB(ownVideoTotal)})</button>
      <button class="btn btn-ghost btn-sm" onclick="deleteOwnVideoDownloads()">Apagar downloads</button>
    </div>
  </div>` : ''}
  <div class="progress"><i id="exec-progress" style="width:0%"></i></div>
  <p class="small muted"><span id="exec-done-count">0</span> de ${totalSets} séries concluídas</p>
  <div id="exec-items">
  ${state.exec.items.map((it, i) => {
    const ex = exById[String(it.exerciseId)] || { name:'Exercício', group:'', channel:'', videoTitle:'' };
    const embed = ytEmbed(ex);
    return `<div class="card" id="exec-item-${i}">
      <h3>${i+1}. ${esc(ex.name)}</h3>
      <p class="small muted">${esc(ex.group||'')} · ${esc(ex.type||'')} · ${ex.ownVideo ? 'Vídeo do seu personal' : 'Vídeo: ' + esc(ex.channel||'—') + ' (YouTube, precisa de internet)'}</p>
      ${ex.ownVideo ? ownVideoBoxHtml(ex, 'own-video-exec-' + i)
        : embed ? `<div class="video-wrap"><iframe src="${embed}" title="${esc(ex.videoTitle||ex.name)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe></div>` : ''}
      ${it.sets.map((s, j) => `<div class="set-row${s.done ? ' set-done' : ''}" id="set-${i}-${j}">
          <span class="set-label">Série ${j+1}</span>
          <input type="number" min="0" placeholder="reps" value="${s.reps}" onchange="updateExecSet(${i},${j},'reps',this.value)">
          <input type="number" min="0" step="0.5" placeholder="carga (kg)" value="${s.loadKg}" onchange="updateExecSet(${i},${j},'loadKg',this.value)">
          <button class="btn btn-sm${s.done ? ' btn-ok' : ''}" style="min-width:86px" onclick="toggleExecSet(${i},${j})">${s.done ? 'Feita ✓' : 'Concluir'}</button>
        </div>`).join('')}
      <div class="timer-box">
        <div class="timer-label">${icon('clock')} Descanso</div>
        <div class="timer" id="timer-${i}">--:--</div>
        <div class="timer-btns">
          <button class="btn btn-sm" onclick="startRest(${it.restSeconds||60}, ${i})">Descansar ${it.restSeconds||60}s</button>
          <button class="btn btn-ghost btn-sm" onclick="startRest(60, ${i})">60s</button>
          <button class="btn btn-ghost btn-sm" onclick="startRest(90, ${i})">90s</button>
          <button class="btn btn-ghost btn-sm" onclick="startRest(120, ${i})">120s</button>
        </div>
        <div class="timer-btns">
          <button class="btn btn-ghost btn-sm" onclick="addRestSeconds(30)">+30s</button>
          <button class="btn btn-ghost btn-sm" onclick="restartRest()">Reiniciar</button>
          <button class="btn btn-ghost btn-sm" onclick="skipRest()">Pular</button>
        </div>
      </div>
    </div>`; }).join('')}
  </div>
  <div class="btn-row" style="position:sticky;bottom:76px;background:var(--bg);padding:12px 0">
    <button class="btn btn-block" onclick="finishSession()">${icon('check')} Finalizar treino</button>
  </div>`;
  updateExecProgress();
  resumeTimer();
  refreshOwnVideoDownloadStatus();
}
/* Mostra quanto dos vídeos do personal já está guardado neste aparelho. */
async function refreshOwnVideoDownloadStatus() {
  const status = document.getElementById('own-video-download-status');
  const bar = document.getElementById('own-video-download-bar');
  if (!status || !state.exec || !state.exec.ownVideoExercises) return;
  const list = state.exec.ownVideoExercises;
  let downloaded = 0, downloadedBytes = 0;
  for (const ex of list) {
    const blob = await cachedOwnVideo(ex.id, ex.ownVideo.updatedAt);
    if (blob) { downloaded += 1; downloadedBytes += blob.size; }
  }
  const total = list.reduce((n, ex) => n + (ex.ownVideo.sizeBytes || 0), 0);
  if (bar) bar.style.width = (total ? Math.round(downloadedBytes / total * 100) : 0) + '%';
  status.textContent = downloaded === list.length
    ? 'Pronto: ' + downloaded + ' de ' + list.length + ' vídeo(s) guardado(s) neste aparelho (' + fmtMB(downloadedBytes) + '). Tocam sem internet.'
    : downloaded + ' de ' + list.length + ' vídeo(s) neste aparelho (' + fmtMB(downloadedBytes) + ' de ' + fmtMB(total) + '). Toque em baixar para guardar o restante.';
}
window.downloadWorkoutVideos = async function() {
  const list = (state.exec && state.exec.ownVideoExercises) || [];
  const status = document.getElementById('own-video-download-status');
  const bar = document.getElementById('own-video-download-bar');
  const btn = document.getElementById('own-video-download-btn');
  if (!list.length) return;
  if (!navigator.onLine) {
    toast('Sem internet agora. Conecte e toque em baixar de novo.', 'err');
    return;
  }
  const total = list.reduce((n, ex) => n + (ex.ownVideo.sizeBytes || 0), 0);
  let doneBytes = 0;
  if (btn) btn.disabled = true;
  try {
    for (const ex of list) {
      const already = await cachedOwnVideo(ex.id, ex.ownVideo.updatedAt);
      if (already) { doneBytes += already.size; continue; }
      await downloadOwnVideo(ex, (got) => {
        const pct = total ? Math.round((doneBytes + got) / total * 100) : 0;
        if (bar) bar.style.width = pct + '%';
        if (status) status.textContent = 'Baixando ' + ex.name + '… ' + pct + '% (' + fmtMB(doneBytes + got) + ' de ' + fmtMB(total) + ')';
      });
      doneBytes += ex.ownVideo.sizeBytes || 0;
    }
    toast('Treino baixado! Os vídeos do seu personal tocam sem internet.');
  } catch(e) {
    toast(e.message || 'O download parou. Toque em baixar para continuar.', 'err');
  } finally {
    if (btn) btn.disabled = false;
    refreshOwnVideoDownloadStatus();
  }
};
window.updateExecSet = function(i, j, field, value) {
  state.exec.items[i].sets[j][field] = field === 'loadKg' ? value : Number(value);
  saveExecDraft();
};
window.toggleExecSet = function(i, j) {
  const s = state.exec.items[i].sets[j];
  s.done = !s.done;
  const row = document.getElementById(`set-${i}-${j}`);
  row.classList.toggle('set-done', s.done);
  const btn = row.querySelector('button');
  btn.textContent = s.done ? 'Feita ✓' : 'Concluir';
  btn.classList.toggle('btn-ok', s.done);
  updateExecProgress();
  saveExecDraft();
  if (s.done) {
    const next = state.exec.items[i].sets[j+1];
    if (next) document.getElementById(`set-${i}-${j+1}`)?.scrollIntoView({ behavior:'smooth', block:'center' });
  }
};
function updateExecProgress() {
  if (!state.exec) return;
  const all = state.exec.items.flatMap(i => i.sets);
  const done = all.filter(s => s.done).length;
  const el = $('#exec-progress'); if (el) el.style.width = (all.length ? Math.round(done/all.length*100) : 0) + '%';
  const c = $('#exec-done-count'); if (c) c.textContent = done;
}
function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.25, 0.5].forEach(t => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination);
      o.frequency.value = 880; o.type = 'sine';
      g.gain.setValueAtTime(0.2, ctx.currentTime + t);
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.2);
    });
  } catch(_) {}
}
/* Cronômetro de descanso grande e simples, pelo horário real: guardamos
   o instante de término, então trocar de tela/app, bloquear o celular ou
   perder a internet não atrasa nem adianta. Ao terminar: som + vibração
   quando o aparelho permite. */
function timerDisplay(itemIdx, text) {
  const el = document.getElementById('timer-' + itemIdx);
  if (el) el.textContent = text;
}
function finishRest(itemIdx) {
  stopRest();
  timerDisplay(itemIdx, '00:00');
  beep();
  if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
  toast('Descanso terminado! Bora pra próxima série.');
}
function tickRest() {
  const t = state.timer;
  if (!t) return;
  const left = window.TTOffline.timerLeftSeconds(t.endAt, Date.now());
  timerDisplay(t.itemIdx, window.TTOffline.formatClock(left));
  if (left <= 0) finishRest(t.itemIdx);
}
window.startRest = function(seconds, itemIdx) {
  const total = Math.max(1, Math.round(Number(seconds) || 60));
  if (state.timer && state.timer.interval) clearInterval(state.timer.interval);
  const endAt = Date.now() + total * 1000;
  persistTimer(endAt, itemIdx, state.exec ? state.exec.workoutId : null, total);
  state.timer = { endAt, itemIdx, seconds: total, interval: setInterval(tickRest, 250) };
  tickRest();
};
window.addRestSeconds = function(extra) {
  const t = state.timer;
  if (!t) { toast('Comece um descanso primeiro, depois some o tempo.', 'err'); return; }
  t.endAt += extra * 1000;
  t.seconds += extra;
  persistTimer(t.endAt, t.itemIdx, state.exec ? state.exec.workoutId : null, t.seconds);
  tickRest();
  toast('+' + extra + ' segundos de descanso.');
};
window.restartRest = function() {
  const t = state.timer;
  if (!t) { toast('Comece um descanso primeiro para reiniciar.', 'err'); return; }
  window.startRest(t.seconds, t.itemIdx);
};
window.skipRest = function() {
  const t = state.timer;
  if (!t) return;
  const itemIdx = t.itemIdx;
  stopRest();
  timerDisplay(itemIdx, '--:--');
  toast('Descanso pulado. Bora pra próxima série!');
};
/* Ao voltar para a tela de execução, retoma um descanso que estava correndo. */
function resumeTimer() {
  if (state.timer) { tickRest(); return; }
  const t = readPersistedTimer();
  if (!t || !state.exec || String(t.workoutId) !== String(state.exec.workoutId)) return;
  const left = window.TTOffline.timerLeftSeconds(t.endAt, Date.now());
  if (left <= 0) {
    clearPersistedTimer();
    toast('Seu descanso terminou enquanto você estava fora.');
    return;
  }
  window.startRest(left, t.itemIdx);
  if (state.timer && t.seconds) state.timer.seconds = t.seconds;
}
window.stopRest = function() {
  if (state.timer && state.timer.interval) clearInterval(state.timer.interval);
  state.timer = null;
  clearPersistedTimer();
};
/* Voltou para o app: recalcula na hora pelo relógio (e apita se já acabou). */
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.timer) tickRest();
});
/* Feedback pós-treino: nota 1-5, esforço 1-10 e comentário — vai junto da
   sessão (inclusive na fila offline) e o personal vê na ficha do aluno. */
let fbRating = 0, fbEffort = 0;
window.setFbRating = function(n) {
  fbRating = fbRating === n ? 0 : n;
  document.querySelectorAll('[data-fb-rating]').forEach(b => b.classList.toggle('active', Number(b.dataset.fbRating) <= fbRating));
};
window.setFbEffort = function(n) {
  fbEffort = fbEffort === n ? 0 : n;
  document.querySelectorAll('[data-fb-effort]').forEach(b => b.classList.toggle('active', Number(b.dataset.fbEffort) === fbEffort));
  const lbl = $('#fb-effort-label');
  if (lbl) lbl.textContent = fbEffort ? fbEffort + ' de 10' : 'toque para marcar';
};
window.finishSession = function() {
  const logs = [];
  state.exec.items.forEach(it => it.sets.forEach((s, j) => {
    if (s.done) logs.push({ exerciseId: it.exerciseId, setNumber: j+1, reps: Number(s.reps)||0, loadKg: Number(s.loadKg)||0 });
  }));
  if (!logs.length) { toast('Marque ao menos uma série como concluída.', 'err'); return; }
  fbRating = 0; fbEffort = 0;
  openModal(`<h3 class="title-ico"><span class="ico-chip">${icon('checkCircle')}</span>Treino concluído!</h3>
    <p class="muted small">Como foi? Seu personal vê esse feedback na sua ficha. Pode pular se quiser.</p>
    <label style="margin-top:14px">Nota do treino</label>
    <div class="mood-row">${[1,2,3,4,5].map(n => `<button type="button" class="mood-chip fb-star" data-fb-rating="${n}" onclick="setFbRating(${n})" aria-label="Nota ${n}">${icon('star')}</button>`).join('')}</div>
    <label style="margin-top:14px">Esforço percebido · <span id="fb-effort-label">toque para marcar</span></label>
    <div class="mood-row">${[1,2,3,4,5,6,7,8,9,10].map(n => `<button type="button" class="mood-chip fb-effort" data-fb-effort="${n}" onclick="setFbEffort(${n})">${n}</button>`).join('')}</div>
    <label for="fb-comment" style="margin-top:14px">Comentário (opcional)</label>
    <textarea id="fb-comment" rows="2" maxlength="1000" placeholder="Ex.: dor no ombro no supino, carga leve hoje…"></textarea>
    <div class="btn-row">
      <button class="btn btn-ghost" style="flex:1" onclick="submitFinish(null)">Pular</button>
      <button class="btn" style="flex:1" onclick="submitFinish('feedback')">Enviar e finalizar</button>
    </div>`);
};
window.submitFinish = async function(mode) {
  const logs = [];
  state.exec.items.forEach(it => it.sets.forEach((s, j) => {
    if (s.done) logs.push({ exerciseId: it.exerciseId, setNumber: j+1, reps: Number(s.reps)||0, loadKg: Number(s.loadKg)||0 });
  }));
  let feedback = null;
  if (mode === 'feedback') {
    const comment = ($('#fb-comment') && $('#fb-comment').value.trim()) || null;
    if (fbRating || fbEffort || comment) {
      feedback = { rating: fbRating || null, effort: fbEffort || null, comment };
    }
  }
  closeModal();
  // Id único da ação: se a resposta se perder e a fila reenviar, o
  // servidor reconhece o mesmo id e não grava o treino duas vezes.
  const payload = {
    workoutId: state.exec.workoutId, logs, feedback,
    clientActionId: state.exec.clientActionId || window.TTOffline.newActionId(),
    finishedAt: new Date().toISOString(),
  };
  try {
    await apiPost('/sessions', payload);
    stopRest();
    clearExecDraft(state.exec.workoutId);
    toast('Treino finalizado! Parabéns!');
    location.hash = isTrainer() ? '#/resumo' : '#/home';
  } catch(e) {
    // Sem internet (ou servidor fora): o treino fica guardado no aparelho e
    // é enviado sozinho quando a conexão voltar — nada se perde.
    if (!e.status || e.status >= 500) {
      queuePendingSession(payload);
      stopRest();
      clearExecDraft(state.exec.workoutId);
      toast('Sem conexão — treino salvo no aparelho e será enviado quando a internet voltar.', 'err');
      location.hash = isTrainer() ? '#/resumo' : '#/home';
    } else { handleApiError(e); }
  }
};

/* ---------------- EVOLUÇÃO / PROGRESSO ----------------
   Medidas e cargas em números + gráfico simples de barras (sem foto por
   enquanto: o storage grátis não comporta). */
function barChartHtml(points, unit) {
  // points: [{date, value}] em ordem cronológica
  const pts = points.slice(-12);
  if (!pts.length) return '<p class="muted small">Sem registros ainda.</p>';
  const max = Math.max(...pts.map(p => Number(p.value) || 0), 1);
  const min = Math.min(...pts.map(p => Number(p.value) || 0));
  // Escala com respiro: barra mínima visível mesmo com variação pequena.
  const floor = Math.max(0, min - (max - min || max * 0.1) * 0.6);
  const span = (max - floor) || 1;
  return `<div class="bar-chart">${pts.map(p => `<div class="bar" style="height:${Math.max(8, Math.round((Number(p.value) - floor) / span * 100))}%"><span>${esc(String(p.value))}${unit}</span></div>`).join('')}</div>
  <div class="bar-labels">${pts.map(p => `<span>${fmtDate(p.date).slice(0,5)}</span>`).join('')}</div>`;
}
function deltaHtml(first, last, unit, invert) {
  if (first == null || last == null || first === last) return '';
  const d = Math.round((last - first) * 10) / 10;
  const good = invert ? d < 0 : d > 0;
  return ` <span class="badge ${good ? 'badge-ok' : 'badge-warn'}">${d > 0 ? '+' : ''}${String(d).replace('.', ',')} ${unit}</span>`;
}
async function renderEvolucao() {
  const params = state.query || new URLSearchParams();
  const sid = params.get('studentId') || state.user.id;
  const isSelf = String(sid) === String(state.user.id) && !isTrainer();
  view().innerHTML = `<h1>Evolução</h1><p class="muted">Carregando…</p>`;
  let evo = null, studentName = '';
  try {
    evo = await apiGet('/evolution/' + sid);
    if (isTrainer()) { const s = await apiGet('/students/' + sid); studentName = s.name; }
  } catch(e) { handleApiError(e); }
  const records = evoRecords(evo);
  const hist = (evo && evo.weightHistory) || [];
  const measures = (evo && evo.measuresHistory) || [];
  const loadHist = (evo && evo.loadHistory) || [];
  const fb = (evo && evo.feedback) || { recent: [] };
  const MEASURE_FIELDS = [
    ['weightKg', 'Peso', 'kg', false], ['bodyFat', '% de gordura', '%', true],
    ['waistCm', 'Cintura', 'cm', true], ['chestCm', 'Peito', 'cm', false],
    ['armCm', 'Braço', 'cm', false], ['thighCm', 'Coxa', 'cm', false], ['hipCm', 'Quadril', 'cm', true],
  ];
  const measureRows = MEASURE_FIELDS.map(([key, label, unit, invert]) => {
    const vals = measures.filter(m => m[key] != null);
    if (!vals.length) return '';
    const first = vals[0][key], last = vals[vals.length - 1][key];
    return `<div class="kv"><span>${label}</span><b>${String(last).replace('.', ',')} ${unit}${vals.length > 1 ? deltaHtml(first, last, unit, invert) : ''}</b></div>`;
  }).join('');
  view().innerHTML = `
  ${isTrainer() ? `<a href="#/aluno/${sid}" class="back-link">${icon('chevronLeft')} Voltar para a ficha</a>` : ''}
  <h1 style="margin-top:12px">Evolução${studentName ? ' — ' + esc(studentName) : ''}</h1>
  <div class="grid grid-2">
    <div class="card stat stat-card"><div class="num">${evo ? evo.sessions : 0}</div><div class="lbl">Treinos concluídos</div></div>
    <div class="card stat stat-card"><div class="num">${fb.avgRating != null ? String(fb.avgRating).replace('.', ',') : '—'}</div><div class="lbl">Nota média dos treinos${fb.avgEffort != null ? ' · esforço ' + String(fb.avgEffort).replace('.', ',') + '/10' : ''}</div></div>
  </div>
  <h3 style="margin:16px 0 8px">Peso</h3>
  <div class="card">
    ${hist.length === 0 ? '<p class="muted small">Sem avaliações com peso registradas.</p>'
      : barChartHtml(hist.map(h => ({ date: h.date, value: h.weightKg })), ' kg')}
  </div>
  <h3 style="margin:16px 0 8px">Medidas</h3>
  <div class="card">
    ${measureRows || '<p class="muted small">Sem medidas registradas. O personal registra peso e circunferências na avaliação física.</p>'}
  </div>
  <h3 style="margin:16px 0 8px">Progresso de carga</h3>
  ${loadHist.length === 0 ? `<div class="card"><p class="muted small">Registre a carga em pelo menos 2 treinos do mesmo exercício para ver o gráfico de progresso.</p></div>`
    : loadHist.map(s => `<div class="card"><h3>${esc(s.name)}</h3>
        ${barChartHtml(s.points.map(p => ({ date: p.date, value: p.loadKg })), ' kg')}
        <div class="kv" style="margin-top:8px"><span>De ${esc(String(s.points[0].loadKg))} kg para ${esc(String(s.points[s.points.length-1].loadKg))} kg</span><b>${deltaHtml(s.points[0].loadKg, s.points[s.points.length-1].loadKg, 'kg', false)}</b></div>
      </div>`).join('')}
  <h3 style="margin:16px 0 8px">Maior carga por exercício</h3>
  <div class="card">
    ${records.length === 0 ? '<p class="muted small">Nenhum recorde registrado ainda. Conclua um treino marcando as cargas.</p>'
      : records.map(r => `<div class="kv"><span>${esc(r.name)}</span><b>${esc(String(r.maxLoadKg))} kg</b></div>`).join('')}
  </div>
  <h3 style="margin:16px 0 8px">Feedback dos treinos</h3>
  <div class="card">
    ${fb.recent && fb.recent.length ? fb.recent.map(feedbackCardHtml).join('')
      : '<p class="muted small">Nenhum feedback ainda. Ao finalizar o treino, o aluno avalia nota, esforço e pode comentar.</p>'}
  </div>
  <div class="btn-row"><a class="btn btn-ghost" href="#/avaliacoes${isTrainer() ? '?studentId='+sid : ''}">Ver avaliações</a></div>`;
}

/* ---------------- AVALIAÇÕES ---------------- */
async function renderAvaliacoes() {
  const params = state.query || new URLSearchParams();
  const sid = params.get('studentId') || state.user.id;
  const isSelf = String(sid) === String(state.user.id);
  view().innerHTML = `<h1>Avaliações</h1><p class="muted">Carregando…</p>`;
  let list = [], studentName = '';
  try {
    list = await apiGet('/assessments?studentId=' + sid);
    if (!isSelf) { const s = await apiGet('/students/' + sid); studentName = s.name; }
    if (!isTrainer()) await loadStudents().catch(()=>{});
  } catch(e) { handleApiError(e); }
  view().innerHTML = `
  ${!isSelf ? `<a href="#/aluno/${sid}" class="back-link">${icon('chevronLeft')} Voltar para a ficha</a>` : ''}
  <div class="page-head"><div><h1>Avaliações${studentName ? ' — ' + esc(studentName) : ''}</h1><p>Avaliação física e medidas.</p></div></div>
  ${isTrainer() ? `<div class="card"><h3>Nova avaliação</h3>
    <form id="assess-form">
      <div class="grid grid-2">
        <div><label for="as-weight">Peso (kg)</label><input id="as-weight" type="number" step="0.1" min="20" max="300" required placeholder="Ex.: 82,5"></div>
        <div><label for="as-height">Altura (cm)</label><input id="as-height" type="number" min="100" max="230" required placeholder="Ex.: 178"></div>
        <div><label for="as-fat">% de gordura</label><input id="as-fat" type="number" step="0.1" min="0" max="70" placeholder="Ex.: 18,5"></div>
        <div><label for="as-waist">Cintura (cm)</label><input id="as-waist" type="number" step="0.1" min="30" max="250" placeholder="Ex.: 84"></div>
        <div><label for="as-chest">Peito (cm)</label><input id="as-chest" type="number" step="0.1" min="30" max="250" placeholder="Ex.: 102"></div>
        <div><label for="as-arm">Braço (cm)</label><input id="as-arm" type="number" step="0.1" min="10" max="100" placeholder="Ex.: 38"></div>
        <div><label for="as-thigh">Coxa (cm)</label><input id="as-thigh" type="number" step="0.1" min="20" max="150" placeholder="Ex.: 60"></div>
        <div><label for="as-hip">Quadril (cm)</label><input id="as-hip" type="number" step="0.1" min="30" max="250" placeholder="Ex.: 98"></div>
      </div>
      <p class="small muted" style="margin-top:8px">Medidas são opcionais — preencha as que você mediu. Elas aparecem no gráfico de progresso do aluno.</p>
      <label for="as-notes">Observações</label><textarea id="as-notes" rows="3" placeholder="Ex.: ganho de massa magra, ajuste de dieta…"></textarea>
      <div class="btn-row"><button class="btn" type="submit">Salvar avaliação</button></div>
    </form></div>` : ''}
  <h3 style="margin:16px 0 8px">Histórico</h3>
  ${list.length === 0 ? `<div class="empty"><div class="big">${icon('clipboardCheck')}</div><h3>Nenhuma avaliação ainda</h3><p>Registre a primeira avaliação para acompanhar a evolução.</p></div>` : ''}
  ${[...list].reverse().map(a => `<div class="card">
      <div style="display:flex;justify-content:space-between"><b>${fmtDate(a.date||a.createdAt)}</b><span class="badge">${a.weightKg} kg</span></div>
      <div class="kv"><span>Altura</span><b>${a.heightCm ? a.heightCm + ' cm' : '—'}</b></div>
      <div class="kv"><span>% gordura</span><b>${a.bodyFat != null ? a.bodyFat + '%' : '—'}</b></div>
      ${a.heightCm && a.weightKg ? `<div class="kv"><span>IMC</span><b>${(a.weightKg / Math.pow(a.heightCm/100, 2)).toFixed(1)}</b></div>` : ''}
      ${[['waistCm','Cintura'],['chestCm','Peito'],['armCm','Braço'],['thighCm','Coxa'],['hipCm','Quadril']].filter(([k]) => a[k] != null).map(([k,label]) => `<div class="kv"><span>${label}</span><b>${a[k]} cm</b></div>`).join('')}
      ${a.notes ? `<p class="small muted" style="margin-top:8px">${esc(a.notes)}</p>` : ''}
    </div>`).join('')}`;
  const form = $('#assess-form');
  if (form) form.addEventListener('submit', async e => {
    e.preventDefault();
    const numOrUndef = id => $(id).value ? Number($(id).value) : undefined;
    const body = { studentId: sid, weightKg: Number($('#as-weight').value), heightCm: Number($('#as-height').value), bodyFat: numOrUndef('#as-fat'), waistCm: numOrUndef('#as-waist'), chestCm: numOrUndef('#as-chest'), armCm: numOrUndef('#as-arm'), thighCm: numOrUndef('#as-thigh'), hipCm: numOrUndef('#as-hip'), notes: $('#as-notes').value.trim() || undefined };
    try { await apiPost('/assessments', body); toast('Avaliação salva!'); route(); }
    catch(err) { handleApiError(err); }
  });
}

/* ---------------- FINANCEIRO ---------------- */
async function renderFinanceiro() {
  if (!isTrainer()) { location.hash = '#/home'; return; }
  view().innerHTML = `<h1>Financeiro</h1><p class="muted">Carregando…</p>`;
  let fin = { totals:{}, charges:[] };
  try { fin = await apiGet('/finance'); await loadStudents(); } catch(e) { handleApiError(e); }
  const t = fin.totals || {};
  const charges = fin.charges || [];
  const stuName = id => (state.students.find(s => String(s.id) === String(id)) || {}).name || 'Aluno';
  view().innerHTML = `
  <div class="page-head"><div><h1>Financeiro</h1><p>Recebimentos e cobranças dos seus alunos.</p></div>
  <button class="btn btn-sm" onclick="openNewCharge()">${icon('plus')} Nova cobrança</button></div>
  <div class="grid grid-3">
    <div class="card stat stat-card"><div class="num ok">${brl(t.receivedCents ?? t.received ?? 0)}</div><div class="lbl">Recebido</div></div>
    <div class="card stat stat-card"><div class="num">${brl(t.receivableCents ?? t.receivable ?? 0)}</div><div class="lbl">A receber</div></div>
    <div class="card stat stat-card"><div class="num ${t.overdueCents ? 'red' : ''}">${brl(t.overdueCents ?? t.overdue ?? 0)}</div><div class="lbl">Vencido</div></div>
  </div>
  <p class="small muted">Taxas repassadas ao aluno na cobrança: Pix 1% + R$ 1,99 · cartão 4,99% + R$ 1,99.</p>
  <h3 style="margin:16px 0 8px">Cobranças</h3>
  ${charges.length === 0 ? `<div class="empty"><div class="big">${icon('wallet')}</div><h3>Nenhuma cobrança ainda</h3><p>Crie a primeira cobrança para um aluno.</p><div class="btn-row" style="justify-content:center"><button class="btn" onclick="openNewCharge()">${icon('plus')} Nova cobrança</button></div></div>` : ''}
  ${charges.map(c => `<div class="card">
      <div style="display:flex;justify-content:space-between;gap:10px">
        <div><b>${esc(c.description)}</b><div class="small muted">${esc(stuName(c.studentId))} · vencimento ${fmtDate(c.dueDate)} · ${c.method === 'card' || c.method === 'cartao' ? 'Cartão' : 'Pix'}</div></div>
        <div style="text-align:right"><b>${brl(c.amountCents)}</b><br>${chargeBadge(c)}</div>
      </div>
      <div class="btn-row">
        ${(c.status||'').toLowerCase() === 'paid' || (c.status||'').toLowerCase() === 'pago'
          ? `<button class="btn btn-ghost btn-sm" onclick="markCharge('${c.id}','mark-pending')">Voltar para pendente</button>`
          : `<button class="btn btn-sm" onclick="markCharge('${c.id}','mark-paid')">Marcar como paga</button>`}
      </div>
    </div>`).join('')}`;
}
window.openNewCharge = function() {
  const actives = state.students.filter(s => s.active !== false);
  openModal(`<h3>Nova cobrança</h3>
  <form id="charge-form">
    <label for="ch-student">Aluno</label>
    <select id="ch-student">${actives.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('') || '<option value="">Nenhum aluno ativo</option>'}</select>
    <label for="ch-desc">Descrição</label><input id="ch-desc" required placeholder="Ex.: Mensalidade — dezembro">
    <label for="ch-amount">Valor (R$)</label><input id="ch-amount" type="number" step="0.01" min="0.01" required placeholder="Ex.: 150,00">
    <label for="ch-method">Método</label>
    <select id="ch-method"><option value="pix">Pix (taxa 1% + R$ 1,99)</option><option value="card">Cartão (taxa 4,99% + R$ 1,99)</option></select>
    <label for="ch-due">Vencimento</label><input id="ch-due" type="date" required value="${new Date().toISOString().slice(0,10)}">
    <div class="btn-row"><button class="btn btn-ghost" style="flex:1" type="button" onclick="closeModal()">Cancelar</button>
    <button class="btn" style="flex:1" type="submit" ${actives.length?'':'disabled'}>Criar cobrança</button></div>
  </form>`);
  $('#charge-form').addEventListener('submit', async e => {
    e.preventDefault();
    const amountCents = Math.round(Number($('#ch-amount').value) * 100);
    try {
      await apiPost('/charges', { studentId: $('#ch-student').value, description: $('#ch-desc').value.trim(), amountCents, method: $('#ch-method').value, dueDate: $('#ch-due').value });
      closeModal(); toast('Cobrança criada!'); route();
    } catch(err) { handleApiError(err); }
  });
};
window.markCharge = async function(id, action) {
  try { await apiPost(`/charges/${id}/${action}`); toast(action === 'mark-paid' ? 'Cobrança marcada como paga!' : 'Cobrança voltou para pendente.'); route(); }
  catch(e) { handleApiError(e); }
};

/* ---------------- PAGAMENTO DENTRO DO APP ----------------
   Igual aos concorrentes: Pix com QR/copia-e-cola na própria tela e
   cartão cadastrado uma vez, salvo para a próxima mensalidade.
   Plano do Aluno no cartão: o aluno escolhe renovar todo mês
   automaticamente (cancela quando quiser) ou pagar só este mês.
   Pix e planos do personal continuam manuais, sem cobrança automática.
   O número do cartão nunca passa pelo TT: o MercadoPago.js tokeniza. */
const CARD_BRANDS = ['Visa', 'Mastercard', 'Elo', 'Amex'];
let mpSdkPromise = null;
function loadMpSdk() {
  if (window.MercadoPago) return Promise.resolve(window.MercadoPago);
  if (!mpSdkPromise) {
    mpSdkPromise = new Promise((resolve, reject) => {
      const sc = document.createElement('script');
      sc.src = 'https://sdk.mercadopago.com/js/v2';
      sc.onload = () => resolve(window.MercadoPago);
      sc.onerror = () => reject(new Error('Não consegui carregar o pagamento seguro. Confira a internet e tente de novo.'));
      document.head.appendChild(sc);
    });
  }
  return mpSdkPromise;
}
function brandLabel(brand) {
  const b = String(brand || '').toLowerCase();
  if (b.includes('visa')) return 'Visa';
  if (b.includes('master')) return 'Mastercard';
  if (b.includes('elo')) return 'Elo';
  if (b.includes('amex') || b.includes('american')) return 'Amex';
  if (b.includes('hiper')) return 'Hipercard';
  return brand ? String(brand) : 'Cartão';
}
function pendingPaymentHtml(pay, reopenCall) {
  if (!pay) return '';
  if (pay.payMethod === 'pix' && pay.pixQrCode) {
    return `<div class="pay-qr">
      ${pay.pixQrBase64 ? `<img alt="QR Code Pix" src="data:image/png;base64,${esc(pay.pixQrBase64)}">` : ''}
      <p class="small muted">Aponte a câmera do banco para o QR Code ou copie o código Pix:</p>
      <div class="btn-row"><button class="btn btn-sm" onclick="copyText('${esc(pay.pixQrCode)}','Código Pix copiado! Cole no app do seu banco.')">Copiar código Pix</button>
      <button class="btn btn-ghost btn-sm" onclick="route()">Já paguei, atualizar</button></div>
    </div>`;
  }
  if (pay.status === 'awaiting_transparent') {
    return `<div class="pay-status"><p class="small"><b>${pay.payMethod === 'card' ? 'Processando seu cartão…' : 'Gerando seu Pix…'}</b></p>
      <p class="small muted">Aparece aqui nesta tela em até cerca de 10 minutos. Você não sai do app.</p>
      <div class="btn-row"><button class="btn btn-ghost btn-sm" onclick="route()">Atualizar agora</button></div></div>`;
  }
  if (pay.status === 'failed' || pay.status === 'rejected') {
    return `<div class="pay-status"><p class="small"><b>Pagamento não aprovado.</b></p>
      <p class="small muted">Nada foi cobrado. Tente de novo com Pix ou outro cartão.</p>
      <div class="btn-row"><button class="btn btn-sm" onclick="${reopenCall}">Pagar aqui no app</button></div></div>`;
  }
  if (pay.payMethod === 'card') {
    return `<div class="pay-status"><p class="small"><b>Cartão ${esc(brandLabel(pay.cardBrand))}${pay.cardLast4 ? ' •••• ' + esc(pay.cardLast4) : ''} em confirmação…</b></p>
      <div class="btn-row"><button class="btn btn-ghost btn-sm" onclick="route()">Atualizar agora</button></div></div>`;
  }
  return '';
}
function savedCardsHtml(cards) {
  if (!cards || !cards.length) return '';
  return `<div class="card">
    <h3>Cartão salvo</h3>
    <p class="small muted">Pague a próxima mensalidade quando quiser, só confirmando o código de segurança. Quem escolheu renovação automática é cobrado a cada 30 dias e pode cancelar na aba Assinatura.</p>
    ${cards.map(c => `<div class="kv"><span>${esc(brandLabel(c.brand))} •••• ${esc(c.last4 || '••••')}${c.expMonth ? ` · vence ${String(c.expMonth).padStart(2, '0')}/${c.expYear}` : ''}</span>
      <button class="btn btn-ghost btn-sm" onclick="removeSavedCard('${esc(c.cardId)}')">Remover</button></div>`).join('')}
  </div>`;
}
window.removeSavedCard = async function(cardId) {
  try {
    await apiPost('/subscription/remove-card', { cardId });
    toast('Cartão removido.');
    route();
  } catch (e) { handleApiError(e); }
};

/* target: {type:'trainer', plan, label, amountCents}
          {type:'student', kind, label, amountCents} */
window.openPayPanel = async function(target) {
  const cfg = await apiGet('/config').catch(() => ({}));
  const subPath = target.type === 'trainer' ? '/subscription' : '/student/subscription';
  const sub = await apiGet(subPath).catch(() => ({}));
  const saved = sub.savedCards || [];
  const publicKey = cfg.mercadoPagoPublicKey || sub.mercadoPagoPublicKey || null;
  window.__payTarget = target;
  window.__paySaved = saved;
  const isStudentPlan = target.type === 'student' && target.kind === 'plano';
  window.__payIsStudentPlan = isStudentPlan;
  openModal(`
    <h3>Pagar ${esc(target.label)}</h3>
    <p class="muted">${brl(target.amountCents)} por 30 dias. Você paga aqui dentro do app.${isStudentPlan ? ' No cartão, você escolhe se quer renovar todo mês ou pagar só este mês.' : ' Você paga quando quiser, sem cobrança automática.'}</p>
    <div class="pay-tabs" role="tablist">
      <button class="pay-tab on" id="pay-tab-pix" onclick="payTab('pix')">Pix</button>
      <button class="pay-tab" id="pay-tab-card" onclick="payTab('card')">Cartão</button>
    </div>
    <div id="pay-pane-pix">
      <p class="small muted">Geramos o QR Code e o código copia-e-cola aqui na tela. A liberação é automática após a confirmação.${isStudentPlan ? ' No Pix não há renovação automática: você paga todo mês quando quiser, com lembrete do app.' : ''}</p>
      <div id="pay-pix-result"></div>
      <div class="btn-row"><button class="btn btn-block" id="pay-pix-btn" onclick="payWithPix(this)">Gerar Pix de ${brl(target.amountCents)}</button></div>
    </div>
    <div id="pay-pane-card" class="hidden">
      <p class="small muted">Aceitamos ${CARD_BRANDS.join(', ')} (crédito). Cadastre uma vez e salve para a próxima mensalidade.</p>
      ${isStudentPlan ? `<div class="pay-renew-choice" id="pay-renew-choice">
        <p class="small"><b>Como você quer pagar os próximos meses?</b></p>
        <label class="pay-saved"><input type="radio" name="pay-auto-renew" value="auto">
          <span><b>Renovar todo mês no meu cartão</b> — a cada 30 dias cobramos ${brl(target.amountCents)} neste cartão. Você pode cancelar quando quiser na aba Assinatura, sem falar com ninguém.</span></label>
        <label class="pay-saved"><input type="radio" name="pay-auto-renew" value="manual">
          <span><b>Pagar só este mês</b> — nada é cobrado depois. No mês que vem você paga de novo se quiser, com lembrete do app.</span></label>
      </div>` : ''}
      ${saved.length ? `<div id="pay-saved-box">
        ${saved.map((c, i) => `<label class="pay-saved"><input type="radio" name="pay-saved-card" value="${esc(c.cardId)}" ${i === 0 ? 'checked' : ''}>
          <span><b>${esc(brandLabel(c.brand))} •••• ${esc(c.last4 || '••••')}</b>${c.expMonth ? ` · vence ${String(c.expMonth).padStart(2, '0')}/${c.expYear}` : ''}</span></label>`).join('')}
        <label class="pay-saved"><input type="radio" name="pay-saved-card" value=""> <span>Usar outro cartão</span></label>
        <div id="pay-cvv-box">
          <label for="pay-cvv">Código de segurança do cartão salvo</label>
          <div id="pay-cvv" class="mp-field"></div>
          <div class="btn-row"><button class="btn btn-block" id="pay-saved-btn" onclick="payWithSavedCard(this)">Pagar ${brl(target.amountCents)} agora</button></div>
        </div>
      </div>` : ''}
      <div id="pay-new-card-box" class="${saved.length ? 'hidden' : ''}">
        ${publicKey ? `<form id="pay-card-form">
          <label for="pay-card-number">Número do cartão</label>
          <div id="pay-card-number" class="mp-field"></div>
          <div class="pay-grid">
            <div><label for="pay-card-exp">Validade</label><div id="pay-card-exp" class="mp-field"></div></div>
            <div><label for="pay-card-cvv">Código de segurança</label><div id="pay-card-cvv" class="mp-field"></div></div>
          </div>
          <label for="pay-card-name">Nome impresso no cartão</label>
          <input id="pay-card-name" autocomplete="cc-name" placeholder="Como está no cartão">
          <label for="pay-card-email">E-mail</label>
          <input id="pay-card-email" type="email" autocomplete="email" value="${esc(state.user?.email || '')}">
          <label for="pay-card-doc">CPF do titular</label>
          <input id="pay-card-doc" inputmode="numeric" placeholder="000.000.000-00">
          <select id="pay-card-issuer" class="hidden"></select>
          <select id="pay-card-installments" class="hidden"></select>
          <select id="pay-card-doc-type" class="hidden"></select>
          <label class="pay-save"><input type="checkbox" id="pay-save-card" checked>
            <span>Salvar este cartão para pagar a próxima mensalidade quando eu quiser.${isStudentPlan ? ' A cobrança automática só acontece se você escolher "Renovar todo mês" acima.' : ' <b>Sem cobrança automática.</b>'}</span></label>
          <div class="btn-row"><button class="btn btn-block" type="submit" id="pay-card-btn">Pagar ${brl(target.amountCents)} agora</button></div>
          <p class="small muted">Os dados do cartão vão direto para o Mercado Pago, em campos seguros. O TT Training não guarda o número do seu cartão.</p>
        </form>` : `<p class="small"><b>Cartão dentro do app quase pronto.</b></p>
          <p class="small muted">Falta ligar a chave pública do Mercado Pago no servidor. Enquanto isso, pague pelo Pix aqui na tela ou pelo Pix manual abaixo.</p>`}
      </div>
    </div>
    <div class="btn-row"><button class="btn btn-ghost btn-block" onclick="closeModal()">Fechar</button></div>`);
  if (publicKey) initPayCardForm(publicKey, target, saved);
};
window.payTab = function(which) {
  $('#pay-tab-pix').classList.toggle('on', which === 'pix');
  $('#pay-tab-card').classList.toggle('on', which === 'card');
  $('#pay-pane-pix').classList.toggle('hidden', which !== 'pix');
  $('#pay-pane-card').classList.toggle('hidden', which !== 'card');
};
async function submitPay(body) {
  const target = window.__payTarget;
  const path = target.type === 'trainer' ? '/subscription/pay' : '/student/subscription/pay';
  const payload = target.type === 'trainer'
    ? { plan: target.plan, ...body }
    : { kind: target.kind, ...body };
  return apiPost(path, payload);
}
window.payWithPix = async function(btn) {
  btn.disabled = true;
  btn.textContent = 'Gerando seu Pix…';
  try {
    const out = await submitPay({ method: 'pix' });
    const box = $('#pay-pix-result');
    if (out.payment && out.payment.pixQrCode) {
      box.innerHTML = pendingPaymentHtml(out.payment, '');
      btn.classList.add('hidden');
    } else {
      box.innerHTML = `<p class="small"><b>${esc(out.message || 'Gerando seu Pix…')}</b></p>`;
      btn.textContent = 'Pix em geração — veja em Assinatura';
      setTimeout(() => { closeModal(); route(); }, 1600);
    }
    toast(out.message || 'Pix solicitado!');
  } catch (e) {
    btn.disabled = false;
    btn.textContent = 'Gerar Pix';
    handleApiError(e);
  }
};
let payMp = null;
// Escolha da renovação no Plano do Aluno: nenhuma opção vem marcada.
// Retorna 'auto', 'manual' ou null (ainda não escolheu).
function payRenewChoice() {
  if (!window.__payIsStudentPlan) return 'manual';
  const picked = document.querySelector('input[name="pay-auto-renew"]:checked');
  return picked ? picked.value : null;
}
async function initPayCardForm(publicKey, target, saved) {
  try {
    const MercadoPago = await loadMpSdk();
    payMp = new MercadoPago(publicKey, { locale: 'pt-BR' });
    if (saved.length) {
      const cvv = payMp.fields.create('securityCode', { placeholder: 'CVV' });
      cvv.mount('pay-cvv');
      window.__payCvvField = cvv;
      document.querySelectorAll('input[name="pay-saved-card"]').forEach(r => {
        r.addEventListener('change', () => {
          const useSaved = Boolean(document.querySelector('input[name="pay-saved-card"]:checked')?.value);
          $('#pay-cvv-box').classList.toggle('hidden', !useSaved);
          $('#pay-new-card-box').classList.toggle('hidden', useSaved);
        });
      });
    }
    const form = $('#pay-card-form');
    if (!form) return;
    const cardForm = payMp.cardForm({
      amount: String(target.amountCents / 100),
      iframe: true,
      form: {
        id: 'pay-card-form',
        cardNumber: { id: 'pay-card-number', placeholder: '0000 0000 0000 0000' },
        expirationDate: { id: 'pay-card-exp', placeholder: 'MM/AA' },
        securityCode: { id: 'pay-card-cvv', placeholder: 'CVV' },
        cardholderName: { id: 'pay-card-name', placeholder: 'Nome no cartão' },
        issuer: { id: 'pay-card-issuer' },
        installments: { id: 'pay-card-installments' },
        identificationType: { id: 'pay-card-doc-type' },
        identificationNumber: { id: 'pay-card-doc', placeholder: 'CPF' },
        cardholderEmail: { id: 'pay-card-email', placeholder: 'E-mail' },
      },
      callbacks: {
        onFormMounted: (err) => { if (err) toast('Confira os dados do cartão.', 'err'); },
        onSubmit: async (event) => {
          event.preventDefault();
          const btn = $('#pay-card-btn');
          btn.disabled = true;
          btn.textContent = 'Processando pagamento…';
          try {
            const choice = payRenewChoice();
            if (!choice) throw new Error('Escolha como quer pagar os próximos meses: renovar todo mês no cartão ou pagar só este mês.');
            const data = cardForm.getCardFormData();
            if (!data.token) throw new Error('Confira os dados do cartão e tente de novo.');
            let renewalCardToken = null;
            if (choice === 'auto') {
              // Segundo token, só para a assinatura de renovação. Se não
              // der para gerar, nada é cobrado e a pessoa escolhe de novo.
              const renewalToken = await payMp.fields.createCardToken({
                cardholderName: $('#pay-card-name')?.value || '',
                identificationType: 'CPF',
                identificationNumber: ($('#pay-card-doc')?.value || '').replace(/\D/g, ''),
              }).catch(() => null);
              if (!renewalToken || !renewalToken.id || renewalToken.id === data.token) {
                throw new Error('Não consegui ativar a renovação automática com este cartão. Nada foi cobrado. Confira os dados ou escolha "Pagar só este mês".');
              }
              renewalCardToken = renewalToken.id;
            }
            const out = await submitPay({
              method: 'card', cardToken: data.token,
              paymentMethodId: data.paymentMethodId || null,
              issuerId: data.issuerId || null,
              cardBrand: data.paymentMethodId || null,
              saveCard: Boolean($('#pay-save-card')?.checked) || choice === 'auto',
              autoRenew: choice === 'auto',
              renewalCardToken,
            });
            toast(out.message || 'Pagamento enviado!');
            closeModal();
            route();
          } catch (e) {
            btn.disabled = false;
            btn.textContent = 'Pagar agora';
            handleApiError(e);
          }
        },
      },
    });
    window.__payCardForm = cardForm;
  } catch (e) {
    const box = $('#pay-new-card-box');
    if (box) box.innerHTML = `<p class="small"><b>Não consegui abrir o formulário seguro do cartão.</b></p>
      <p class="small muted">${esc(e.message || '')} Você pode pagar pelo Pix aqui na tela.</p>`;
  }
}
window.payWithSavedCard = async function(btn) {
  const cardId = document.querySelector('input[name="pay-saved-card"]:checked')?.value;
  if (!cardId) { toast('Escolha o cartão salvo.', 'err'); return; }
  btn.disabled = true;
  btn.textContent = 'Processando pagamento…';
  try {
    const choice = payRenewChoice();
    if (!choice) throw new Error('Escolha como quer pagar os próximos meses: renovar todo mês no cartão ou pagar só este mês.');
    const token = await payMp.fields.createCardToken({ cardId });
    if (!token || !token.id) throw new Error('Confira o código de segurança e tente de novo.');
    let renewalCardToken = null;
    if (choice === 'auto') {
      const renewalToken = await payMp.fields.createCardToken({ cardId }).catch(() => null);
      if (!renewalToken || !renewalToken.id || renewalToken.id === token.id) {
        throw new Error('Não consegui ativar a renovação automática com este cartão. Nada foi cobrado. Confira o código de segurança ou escolha "Pagar só este mês".');
      }
      renewalCardToken = renewalToken.id;
    }
    const saved = (window.__paySaved || []).find(c => String(c.cardId) === String(cardId)) || {};
    const out = await submitPay({
      method: 'card', cardToken: token.id, savedCardId: cardId,
      cardBrand: saved.brand || null, cardLast4: saved.last4 || null,
      saveCard: true,
      autoRenew: choice === 'auto',
      renewalCardToken,
    });
    toast(out.message || 'Pagamento enviado!');
    closeModal();
    route();
  } catch (e) {
    btn.disabled = false;
    btn.textContent = 'Pagar agora';
    handleApiError(e);
  }
};


/* ---------------- ASSINATURA ---------------- */
async function renderAssinatura() {
  state.exercises = []; // plano pode ter mudado: recarrega o catálogo no próximo acesso
  if (!isTrainer()) return renderAssinaturaAluno();
  view().innerHTML = `<h1>Assinatura</h1><p class="muted">Carregando…</p>`;
  let plans = [], sub = null, cfg = {};
  try {
    plans = await apiGet('/plans').catch(() => PLANS_FALLBACK);
    sub = await apiGet('/subscription');
    state.subscription = sub;
    cfg = await apiGet('/config').catch(() => ({}));
  } catch(e) { handleApiError(e); plans = PLANS_FALLBACK; }
  if (!plans || !plans.length) plans = PLANS_FALLBACK;
  const curId = sub?.plan?.id || sub?.planId || (sub?.plan && sub.plan.name) || '';
  const statusLabel = sub?.status === 'trial' ? 'Em teste grátis' : sub?.status === 'paid' || sub?.status === 'active' ? 'Ativa (paga)' : sub?.status === 'pending' ? 'Aguardando liberação' : sub?.status === 'owner' ? 'Dono' : 'Bloqueada — escolha um plano';
  const daysLeft = sub?.trialDaysLeft ?? sub?.trialUntil ? Math.max(0, Math.ceil((new Date(sub.trialUntil) - Date.now())/86400000)) : null;
  view().innerHTML = `
  <div class="page-head"><div><h1>Assinatura</h1><p>Seu plano e como fazer upgrade.</p></div></div>
  <div class="card transparency">
    <h3>${icon('gem')} Preço claro, sem surpresa</h3>
    <p class="small muted">Essencial e Pro têm valor fechado na tabela; Academia é a partir de R$ 99+/mês, conforme o tamanho da equipe. Sem taxa de adesão e sem cobrança escondida. Você começa com 21 dias grátis, com tudo liberado. Depois do teste, escolha um plano para continuar: todos têm os mesmos recursos liberados (catálogo completo com 504 vídeos, IA que ajuda você, personal, a montar treino e dieta, Assistente TT, montador, modelos, chat e check-in). O que muda é o limite de alunos: Essencial até 25, Pro até 60 e Academia ilimitado, com gestão da equipe.</p>
  </div>
  ${sub?.blocked ? `<div class="card" style="border-color:#E50914">
    <h3>Seu teste grátis terminou</h3>
    <p class="small muted">Sua conta está bloqueada até você assinar um plano. Seus dados e os dos seus alunos estão guardados — e seus alunos continuam conseguindo treinar. Escolha um plano abaixo e pague no cartão dentro do app (libera sozinho após a confirmação) ou via Pix e solicite a liberação.</p>
  </div>` : ''}
  <div class="card">
    <div class="kv"><span>Plano atual</span><b>${esc(sub?.plan?.name || sub?.planName || sub?.plan || 'Sem plano ativo')}</b></div>
    <div class="kv"><span>Status</span><b>${esc(statusLabel)}</b></div>
    ${daysLeft != null ? `<div class="kv"><span>Dias restantes do teste</span><b class="red">${daysLeft} dia(s)</b></div>` : ''}
    ${sub?.trialUntil ? `<div class="kv"><span>Teste até</span><b>${fmtDate(sub.trialUntil)}</b></div>` : ''}
    ${sub?.planPaidUntil ? `<div class="kv"><span>Plano pago até</span><b>${fmtDate(sub.planPaidUntil)}</b></div>` : ''}
    <div class="kv"><span>Alunos ativos</span><b>${sub?.activeStudents ?? '—'} / ${sub?.studentLimit == null ? 'ilimitado' : sub.studentLimit}</b></div>
    ${sub?.cpfMasked ? `<div class="kv"><span>CPF da conta</span><b>${esc(sub.cpfMasked)}</b></div>` : ''}
  </div>
  <h3 style="margin:16px 0 8px">Planos</h3>
  ${sub?.status === 'pending' || sub?.pendingRequest ? `<div class="card" style="border-color:#E50914">
    <h3>Pagamento pendente</h3>
    <p class="small muted">Sua solicitação foi enviada${sub?.pendingRequest ? ` — plano ${esc(sub.pendingRequest.plan === 'essencial' ? 'Essencial' : sub.pendingRequest.plan === 'pro' ? 'Pro' : sub.pendingRequest.plan === 'academia' ? 'Academia' : sub.pendingRequest.plan)} (${brl(sub.pendingRequest.amountCents)})` : ''}.</p>
    ${pendingPaymentHtml(sub.pendingPayment, `openPayPanel({type:'trainer',plan:'${sub.pendingRequest.plan}',label:'plano',amountCents:${sub.pendingRequest.amountCents}})`)}
    ${!sub.pendingPayment || sub.pendingPayment.status === 'failed' || sub.pendingPayment.status === 'rejected' ? `<div class="btn-row"><button class="btn btn-sm" onclick="openPayPanel({type:'trainer',plan:'${sub.pendingRequest.plan}',label:'plano',amountCents:${sub.pendingRequest.amountCents}})">Pagar aqui no app — Pix ou cartão</button></div>` : ''}
    <p class="small muted"><b>Ou pague pelo Pix manual:</b></p>
    ${cfg.pixKey ? `<div class="kv"><span>Chave Pix</span><b>${esc(maskPix(cfg.pixKey))}</b></div>
    ${cfg.pixName ? `<div class="kv"><span>Nome</span><b>${esc(cfg.pixName)}</b></div>` : ''}
    <p class="small muted">A chave aparece oculta por segurança — toque em copiar para usar o número completo no pagamento.</p>
    <div class="btn-row"><button class="btn btn-sm" onclick="copyText('${esc(cfg.pixKey)}','Chave Pix copiada! Confira os últimos 4 dígitos no banco.')">Copiar chave Pix</button></div>`
    : `<p class="small muted">A chave Pix ainda não foi configurada pelo dono da plataforma. Aguarde o contato dele.</p>`}
    <p class="small muted">Pagando aqui no app, a liberação é automática após a confirmação. No Pix manual, o dono confirma e libera seu plano.</p>
  </div>` : ''}
  ${savedCardsHtml(sub?.savedCards)}
  <div class="grid grid-2">
  ${plans.map(p => {
    const isCurrent = String(curId) === String(p.id) || (sub?.plan?.name && sub.plan.name === p.name);
    return `<div class="card plan-card ${isCurrent?'current':''}">
      ${isCurrent ? '<span class="badge badge-red">Plano atual</span>' : ''}
      <h3 style="margin-top:8px">${esc(p.name)}</h3>
      <div class="plan-price">${esc(planPriceShort(p))}<span>/mês</span></div>
      <p class="small muted">${p.studentLimit ? 'Até ' + p.studentLimit + ' alunos' : 'Alunos ilimitados'}${p.id === 'academia' ? ' · valor inicial, conforme a equipe' : ''}</p>
      ${(p.features||[]).map(f=>`<div class="feat">${esc(f)}</div>`).join('')}
      ${!isCurrent ? `<div class="btn-row"><button class="btn btn-sm" onclick="requestPlan('${p.id}','${esc(p.name)}',${p.priceCents})">Assinar ${esc(p.name)}</button></div>` : ''}
    </div>`; }).join('')}
  </div>
  <div class="card">
    <h3>${icon('zap')} Ganhe também com o aluno</h3>
    <p class="small muted">Seu aluno pode assinar o <b>Plano do Aluno (R$ 29,90/mês)</b> direto no app dele: é o pacote mensal de ficha, com 1 ficha nova por mês. Vídeos, dieta e dicas já são livres para ele. E você pode vender <b>ficha avulsa por R$ 79,90</b> na tela de cada aluno — você fica com <b>70% da venda (R$ 55,93)</b> e a TT Training com 30%. Uma ficha no mercado custa cerca de R$ 100, então é fácil de fechar. O aluno paga direto para a TT Training — você não coleta esse valor; na ficha avulsa, seus 70% (R$ 55,93) são repassados pela plataforma em até 2 dias úteis após a liberação. O Plano do Aluno é a mensalidade do app/ficha no sistema e não substitui a sua consultoria, que você continua cobrando do seu jeito.</p>
  </div>
  <div class="card">
    <h3>Como funciona o pagamento</h3>
    <p class="small muted">1. Toque em “Assinar” no plano desejado.<br>
    2. Pague aqui dentro do app: Pix com QR Code ou cartão (Visa, Mastercard, Elo, Amex). Você paga a mensalidade quando quiser — sem cobrança automática. O Pix manual continua como reserva.<br>
    3. Após a confirmação, seu plano libera sozinho por 30 dias. Se salvar o cartão, na próxima vez é só confirmar o código de segurança.<br>
    Taxas de cobrança aos seus alunos: Pix 1% + R$ 1,99 · cartão 4,99% + R$ 1,99.</p>
  </div>`;
}
window.requestPlan = function(planId, planName, priceCents) {
  openPayPanel({ type: 'trainer', plan: planId, label: 'plano ' + planName, amountCents: priceCents });
};
/* Renovação automática opcional do Plano do Aluno: status, botão
   cancelar, botão voltar a renovar e histórico. Cancelar vale na hora e
   o plano continua até o fim do mês já pago. */
function renewalCardHtml(sub) {
  const r = sub.renewal || { mode: 'manual' };
  const paid = sub.planStatus === 'paid';
  const cardLabel = r.cardLast4
    ? `${esc(brandLabel(r.cardBrand))} •••• ${esc(r.cardLast4)}` : null;
  let body = '';
  if (r.mode === 'automatica') {
    const refused = ['recycling', 'rejected'].includes(r.lastChargeStatus);
    body = `
      <div class="kv"><span>Renovação automática</span><b>Ativa — ${brl(r.amountCents || 2990)} a cada 30 dias</b></div>
      ${r.nextChargeAt ? `<div class="kv"><span>Próxima cobrança</span><b>${fmtDate(r.nextChargeAt)}</b></div>` : ''}
      ${cardLabel ? `<div class="kv"><span>Cartão da renovação</span><b>${cardLabel}</b></div>` : ''}
      ${r.status === 'pending_creation' ? '<p class="small muted">Estamos ativando sua renovação automática. A confirmação aparece nesta tela em até cerca de 10 minutos.</p>' : ''}
      ${refused ? `<p class="small"><b>Seu cartão recusou a última cobrança.</b></p>
        <p class="small muted">Vamos tentar de novo automaticamente${r.nextRetryAt ? ` (próxima tentativa em ${fmtDate(r.nextRetryAt)})` : ''}.${sub.inGrace && sub.planGraceUntil ? ` Sua ficha nova segue liberada na graça até ${fmtDate(sub.planGraceUntil)}.` : ''} Confira o limite do cartão ou pague pelo Pix para não ficar sem ficha nova.</p>` : ''}
      <p class="small muted">Você pode cancelar quando quiser, sem falar com ninguém. Cancelando, você usa o plano até o fim do mês já pago e não é cobrado de novo.</p>
      <div class="btn-row"><button class="btn btn-ghost btn-sm" onclick="cancelRenewal(this)">Cancelar renovação</button></div>`;
  } else if (r.mode === 'cancelada') {
    body = `
      <div class="kv"><span>Renovação automática</span><b>Cancelada${r.cancelledAt ? ' em ' + fmtDate(r.cancelledAt) : ''}</b></div>
      <p class="small muted">${paid && sub.planPaidUntil ? `Você usa o plano até ${fmtDate(sub.planPaidUntil)} e não será cobrado de novo. ` : ''}Se mudar de ideia, volte a renovar automaticamente confirmando o código de segurança do cartão salvo.</p>
      ${reactivateRenewalHtml(sub, 'Voltar a renovar automaticamente')}`;
  } else {
    body = `
      <div class="kv"><span>Renovação automática</span><b>Desligada — você paga todo mês quando quiser</b></div>
      <p class="small muted">Quer parar de lembrar de pagar? Ative a renovação automática de ${brl(2990)} a cada 30 dias no cartão salvo. Você cancela quando quiser nesta tela.</p>
      ${reactivateRenewalHtml(sub, 'Ativar renovação automática')}`;
  }
  const history = (sub.paymentHistory || []).map((h) => {
    const statusLabel = h.status === 'approved' ? 'Aprovado'
      : h.status === 'rejected' ? 'Recusado'
      : ['refunded', 'charged_back'].includes(h.status) ? 'Estornado'
      : h.status === 'recycling' ? 'Tentando de novo'
      : h.status === 'scheduled' ? 'Agendado' : esc(h.status || '');
    const origin = h.origin === 'renovacao_automatica' ? 'renovação automática'
      : h.method === 'pix' ? 'Pix' : 'cartão';
    return `<div class="kv"><span>${fmtDate(h.date)} · ${h.kind === 'plano' ? 'Plano do Aluno' : 'Ficha avulsa'} (${origin})</span><b>${brl(h.amountCents)} · ${statusLabel}</b></div>`;
  }).join('');
  return `<div class="card">
    <h3>Renovação do Plano do Aluno</h3>
    ${body}
    ${history ? `<h3 style="margin-top:14px">Histórico de pagamentos</h3>${history}` : ''}
  </div>`;
}
function reactivateRenewalHtml(sub, label) {
  const saved = sub.savedCards || [];
  if (!saved.length) {
    return `<div class="btn-row"><button class="btn btn-sm" onclick="requestStudentPlan('plano')">${label}</button></div>
      <p class="small muted">Você escolhe a renovação automática na hora de pagar com cartão.</p>`;
  }
  const c = saved[0];
  return `<div id="reactivate-box">
    <p class="small muted">Cartão salvo: <b>${esc(brandLabel(c.brand))} •••• ${esc(c.last4 || '••••')}</b>. Confirme o código de segurança para ativar:</p>
    <label for="reactivate-cvv">Código de segurança</label>
    <div id="reactivate-cvv" class="mp-field"></div>
    <div class="btn-row"><button class="btn btn-sm" onclick="reactivateRenewal(this, '${esc(c.cardId)}')">${label}</button></div>
  </div>`;
}
async function initReactivateCvv(sub) {
  const box = document.getElementById('reactivate-cvv');
  if (!box || !(sub.savedCards || []).length) return;
  const cfg = await apiGet('/config').catch(() => ({}));
  const publicKey = cfg.mercadoPagoPublicKey || sub.mercadoPagoPublicKey;
  if (!publicKey) return;
  try {
    const MercadoPago = await loadMpSdk();
    payMp = new MercadoPago(publicKey, { locale: 'pt-BR' });
    const cvv = payMp.fields.create('securityCode', { placeholder: 'CVV' });
    cvv.mount('reactivate-cvv');
  } catch (_) { /* botão avisa se não der */ }
}
window.cancelRenewal = function(btn) {
  confirmModal('Cancelar renovação automática?',
    'Você usa o plano até o fim do mês já pago e não será cobrado de novo. Pode voltar a renovar quando quiser nesta tela.',
    'Sim, cancelar renovação', async () => {
      btn.disabled = true;
      try {
        const out = await apiPost('/student/subscription/cancel-renewal', {});
        toast(out.message || 'Renovação automática cancelada.');
        route();
      } catch (e) { btn.disabled = false; handleApiError(e); }
    });
};
window.reactivateRenewal = async function(btn, cardId) {
  btn.disabled = true;
  btn.textContent = 'Ativando…';
  try {
    if (!payMp) throw new Error('Aguarde o campo seguro carregar e tente de novo.');
    const token = await payMp.fields.createCardToken({ cardId });
    if (!token || !token.id) throw new Error('Confira o código de segurança e tente de novo.');
    const out = await apiPost('/student/subscription/reactivate-renewal', {
      cardToken: token.id, savedCardId: cardId,
    });
    toast(out.message || 'Renovação automática ativada!');
    route();
  } catch (e) {
    btn.disabled = false;
    btn.textContent = 'Voltar a renovar automaticamente';
    handleApiError(e);
  }
};

/* ---------------- ASSINATURA DO ALUNO ---------------- */
async function renderAssinaturaAluno() {
  view().innerHTML = `<h1>Assinatura</h1><p class="muted">Carregando…</p>`;
  let sub = null, cfg = {};
  try {
    // Voltou do Mercado Pago: confere na API antes de mostrar o resultado.
    if (state.query && state.query.get('pagamento')) {
      await apiPost('/student/subscription/payment-status').catch(() => null);
    }
    sub = await apiGet('/student/subscription');
    cfg = await apiGet('/config').catch(() => ({}));
  } catch(e) { handleApiError(e); return; }
  const mpEnabled = Boolean(sub.mercadoPagoEnabled || cfg.mercadoPagoEnabled);
  const paymentReturn = state.query ? state.query.get('pagamento') : null;
  const paid = sub.planStatus === 'paid';
  const pending = sub.pendingRequest;
  view().innerHTML = `
  <div class="page-head"><div><h1>Assinatura</h1><p>Seu plano e suas fichas.</p></div></div>
  ${paymentReturn === 'aprovado' ? '<div class="card"><h3>Pagamento recebido</h3><p class="small muted">Estamos confirmando com o Mercado Pago. Se o plano ou a ficha ainda não aparecer liberado, aguarde alguns instantes e atualize esta tela.</p></div>' : ''}
  ${paymentReturn === 'pendente' ? '<div class="card"><h3>Pagamento aguardando</h3><p class="small muted">Assim que o Mercado Pago confirmar, seu plano ou sua ficha libera sozinho.</p></div>' : ''}
  ${paymentReturn === 'recusado' ? '<div class="card"><h3>Pagamento não aprovado</h3><p class="small muted">Nada foi liberado. Você pode tentar de novo ou usar o Pix manual.</p></div>' : ''}
  <div class="card">
    <div class="kv"><span>Plano do Aluno</span><b>${paid ? 'Ativo até ' + fmtDate(sub.planPaidUntil) : 'Sem plano'}${sub.inGrace && sub.planGraceUntil ? ' · graça até ' + fmtDate(sub.planGraceUntil) : ''}</b></div>
    <div class="kv"><span>Ficha mensal deste ciclo</span><b>${sub.monthlyFichaAvailable ? 'Disponível' : paid ? 'Já usada' + (sub.monthlyFichaNextAt ? ' · próxima em ' + fmtDate(sub.monthlyFichaNextAt) : '') : '—'}</b></div>
    <div class="kv"><span>Créditos de ficha disponíveis</span><b>${sub.creditsAvailable}</b></div>
  </div>
  ${pending ? `<div class="card" style="border-color:#E50914">
    <h3>Pagamento pendente</h3>
    <p class="small muted">Seu pedido de ${pending.kind === 'plano' ? 'Plano do Aluno' : 'ficha avulsa'} (${brl(pending.amountCents)}) foi enviado. Não pague este valor ao seu personal.</p>
    ${pendingPaymentHtml(sub.pendingPayment, `openPayPanel({type:'student',kind:'${pending.kind}',label:'${pending.kind === 'plano' ? 'Plano do Aluno' : 'ficha avulsa'}',amountCents:${pending.amountCents}})`)}
    ${!sub.pendingPayment || sub.pendingPayment.status === 'failed' || sub.pendingPayment.status === 'rejected' ? `<div class="btn-row"><button class="btn btn-sm" onclick="openPayPanel({type:'student',kind:'${pending.kind}',label:'${pending.kind === 'plano' ? 'Plano do Aluno' : 'ficha avulsa'}',amountCents:${pending.amountCents}})">Pagar aqui no app — Pix ou cartão</button></div>` : ''}
    <p class="small muted"><b>Ou pague pelo Pix manual:</b></p>
    ${cfg.pixKey ? `<div class="kv"><span>Chave Pix</span><b>${esc(maskPix(cfg.pixKey))}</b></div>
    ${cfg.pixName ? `<div class="kv"><span>Nome</span><b>${esc(cfg.pixName)}</b></div>` : ''}
    <p class="small muted">A chave aparece oculta por segurança — toque em copiar para usar o número completo no pagamento.</p>
    <div class="btn-row"><button class="btn btn-sm" onclick="copyText('${esc(cfg.pixKey)}','Chave Pix copiada! Confira os últimos 4 dígitos no banco.')">Copiar chave Pix</button></div>`
    : `<p class="small muted">A chave Pix ainda não foi configurada. Fale com seu personal.</p>`}
    <p class="small muted">Depois do pagamento, a liberação é feita pela plataforma.</p>
  </div>` : ''}
  ${savedCardsHtml(sub.savedCards)}
  ${renewalCardHtml(sub)}
  <div class="grid grid-2">
    <div class="card plan-card ${paid ? 'current' : ''}">
      ${paid ? '<span class="badge badge-red">Plano atual</span>' : ''}
      <h3 style="margin-top:8px">Plano do Aluno</h3>
      <div class="plan-price">${brl(sub.studentPlan.priceCents)}<span>/mês</span></div>
      ${(sub.studentPlan.features||[]).map(f=>`<div class="feat">${esc(f)}</div>`).join('')}
      <p class="small muted">Uma ficha avulsa custa cerca de R$ 100 no mercado. Aqui, por R$ 29,90, você tem ficha nova todo mês. Vídeos, dieta e dicas do Assistente TT já são livres no app.</p>
      <div class="btn-row"><button class="btn btn-sm" onclick="requestStudentPlan('plano')">${paid ? 'Renovar por mais 30 dias' : 'Assinar agora'}</button></div>
    </div>
    <div class="card plan-card">
      <h3 style="margin-top:8px">Ficha avulsa</h3>
      <div class="plan-price">${brl(sub.fichaAvulsa.priceCents)}<span>/ficha</span></div>
      <div class="feat">1 ficha extra, fora do ciclo mensal</div>
      <div class="feat">Montada pelo seu personal</div>
      <p class="small muted">Sem assinatura: pagou, seu personal monta a ficha nova.</p>
      <div class="btn-row"><button class="btn btn-sm" onclick="requestStudentPlan('ficha_avulsa')">Comprar ficha avulsa</button></div>
    </div>
  </div>
  <div class="card">
    <h3>Como funciona o pagamento</h3>
    <p class="small muted">1. Toque em assinar ou comprar a ficha.<br>
    2. Pague aqui dentro do app: Pix com QR Code ou cartão (Visa, Mastercard, Elo, Amex). No cartão do Plano do Aluno você escolhe: renovar todo mês automaticamente (cancela quando quiser nesta tela) ou pagar só este mês. No Pix, você paga todo mês quando quiser. Não pague este valor ao seu personal.<br>
    3. Após a confirmação, seu plano ou crédito de ficha libera sozinho. Se salvar o cartão, na próxima vez é só confirmar o código de segurança. O Pix manual continua como reserva.</p>
  </div>`;
  initReactivateCvv(sub);
}
window.requestStudentPlan = function(kind) {
  const isPlano = kind === 'plano';
  openPayPanel({ type: 'student', kind,
    label: isPlano ? 'Plano do Aluno' : 'ficha avulsa',
    amountCents: isPlano ? 2990 : 7990 });
};

/* ---------------- ASSINATURAS (dono) ---------------- */
async function renderAssinaturas() {
  if (!isTrainer() || !state.user?.isOwner) { toast('Acesso restrito ao dono da plataforma.', 'err'); location.hash = '#/resumo'; return; }
  view().innerHTML = `<h1>Assinaturas</h1><p class="muted">Carregando…</p>`;
  let data = { pending: [], active: [] };
  try { data = await apiGet('/owner/subscriptions'); } catch(e) { handleApiError(e); }
  if (!state.user) return; // saiu durante a carga: landing já está na tela
  const pending = data.pending || [], active = data.active || [];
  const studentPending = data.studentPending || [], studentActive = data.studentActive || [];
  const fichaSales = data.fichaSales || { sales: [], totals: {}, owedByTrainer: [] };
  const mpPayments = data.mercadoPagoPayments || { payments: [], totals: {} };
  view().innerHTML = `
  <div class="page-head"><div><h1>Assinaturas</h1><p>Libere os planos após confirmar o Pix.</p></div></div>
  <h3 style="margin:16px 0 8px">Mercado Pago</h3>
  <div class="card">
    <div class="kv"><span>Pagamento automático</span><b>${data.mercadoPagoEnabled ? 'Ligado' : 'Ligado via Muse, conferência nas rodadas'}</b></div>
    <div class="kv"><span>Pagamentos aprovados</span><b>${mpPayments.totals.approvedCount || 0}</b></div>
    <div class="kv"><span>Valor bruto</span><b>${brl(mpPayments.totals.grossCents || 0)}</b></div>
    <div class="kv"><span>Taxas</span><b>${brl(mpPayments.totals.feeCents || 0)}</b></div>
    <div class="kv"><span>Valor líquido</span><b>${brl(mpPayments.totals.netCents || 0)}</b></div>
    ${(mpPayments.payments||[]).slice(0,10).map(pay => `<div class="kv"><span>${esc(pay.studentName || 'Aluno')} · ${pay.kind === 'plano' ? 'Plano do Aluno' : 'Ficha avulsa'} · ${esc(pay.status)}</span><b>${brl(pay.amountCents || 0)}${pay.netCents != null ? ' · líquido ' + brl(pay.netCents) : ''}</b></div>`).join('')}
  </div>
  <h3 style="margin:16px 0 8px">Pedidos pendentes (${pending.length})</h3>
  ${pending.length === 0 ? '<div class="card muted small">Nenhum pedido pendente no momento.</div>' : ''}
  ${pending.map(s => `<div class="card">
      <b>${esc(s.trainerName || s.name || 'Personal')}</b> <span class="muted small">· ${esc(s.gym || s.academia || '')}</span>
      <div class="kv"><span>Plano</span><b>${esc(s.planName || s.plan || '')}</b></div>
      <div class="kv"><span>Valor</span><b>${brl(s.priceCents ?? s.amountCents ?? 0)}</b></div>
      <div class="kv"><span>Solicitado em</span><b>${fmtDateTime(s.createdAt || s.requestedAt)}</b></div>
      <div class="btn-row">
        <button class="btn btn-sm" onclick="ownerSubAction('${s.id}','release')">Liberar</button>
        <button class="btn btn-ghost btn-sm" onclick="ownerSubAction('${s.id}','reject')">Recusar</button>
      </div>
    </div>`).join('')}
  <h3 style="margin:16px 0 8px">Pedidos de alunos (${studentPending.length})</h3>
  ${studentPending.length === 0 ? '<div class="card muted small">Nenhum pedido de aluno pendente.</div>' : ''}
  ${studentPending.map(s => `<div class="card">
      <b>${esc(s.studentName || 'Aluno')}</b> <span class="muted small">· aluno de ${esc(s.trainerName || '')}</span>
      <div class="kv"><span>Pedido</span><b>${s.kind === 'plano' ? 'Plano do Aluno (R$ 29,90/mês)' : 'Ficha avulsa (R$ 79,90)'}</b></div>
      <div class="kv"><span>Valor</span><b>${brl(s.amountCents ?? 0)}</b></div>
      <div class="kv"><span>Solicitado em</span><b>${fmtDateTime(s.createdAt)}</b></div>
      <div class="btn-row">
        <button class="btn btn-sm" onclick="ownerStudentAction('${s.id}','release')">Liberar</button>
        <button class="btn btn-ghost btn-sm" onclick="ownerStudentAction('${s.id}','reject')">Recusar</button>
      </div>
    </div>`).join('')}
  <h3 style="margin:16px 0 8px">Alunos assinantes (${studentActive.length})</h3>
  ${studentActive.length === 0 ? '<div class="card muted small">Nenhum aluno assinante ainda.</div>' : ''}
  ${studentActive.map(s => `<div class="card">
      <b>${esc(s.studentName || 'Aluno')}</b> <span class="muted small">· aluno de ${esc(s.trainerName || '')}</span>
      <div class="kv"><span>Plano do Aluno</span><b>${brl(s.amountCents ?? 2990)}/mês</b></div>
      <div class="kv"><span>Vencimento</span><b>${fmtDate(s.planPaidUntil)}</b></div>
    </div>`).join('')}
  <h3 style="margin:16px 0 8px">Fichas avulsas vendidas</h3>
  <div class="card">
    <div class="kv"><span>Vendas liberadas</span><b>${fichaSales.totals.approvedCount || 0}</b></div>
    <div class="kv"><span>Total vendido</span><b>${brl(fichaSales.totals.grossCents || 0)}</b></div>
    <div class="kv"><span>A repassar aos personais (70%, sem baixa)</span><b>${brl(fichaSales.totals.trainerShareCents || 0)}</b></div>
    <div class="kv"><span>Já repassado aos personais</span><b>${brl(fichaSales.totals.paidOutCents || 0)}</b></div>
    <div class="kv"><span>Parte da TT Training (30%)</span><b>${brl(fichaSales.totals.platformShareCents || 0)}</b></div>
    ${(fichaSales.owedByTrainer||[]).map(o => `<div class="kv"><span>${esc(o.trainerName)} · ${o.sales} venda(s) sem baixa</span><b>repassar ${brl(o.trainerShareCents)}</b></div>`).join('')}
    <p class="small muted">Repasse em até 2 dias úteis após a liberação. Depois de enviar o Pix ao personal, dê baixa na venda abaixo para ela sair do "a repassar".</p>
  </div>
  ${(fichaSales.sales||[]).slice(0,10).map(s => `<div class="card">
      <b>${esc(s.studentName || 'Aluno')}</b> <span class="muted small">· vendido por ${esc(s.trainerName || '')}</span>
      <div class="kv"><span>Valor</span><b>${brl(s.amountCents)} · personal ${brl(s.trainerShareCents)} · TT ${brl(s.platformShareCents)}</b></div>
      <div class="kv"><span>Status</span><b>${s.status === 'approved' ? 'Liberada' : s.status === 'rejected' ? 'Recusada' : 'Aguardando Pix'}</b></div>
      ${s.status === 'approved' ? `<div class="kv"><span>Repasse ao personal</span><b>${s.payoutAt ? 'Feito em ' + fmtDate(s.payoutAt) : 'Pendente' + (s.payoutDueAt ? ' · até ' + fmtDate(s.payoutDueAt) : '')}</b></div>
      <div class="btn-row">${s.payoutAt
        ? `<button class="btn btn-ghost btn-sm" onclick="ownerPayoutAction('${s.id}','undo-paid-out')">Desfazer baixa</button>`
        : `<button class="btn btn-sm" onclick="ownerPayoutAction('${s.id}','mark-paid-out')">Marcar repasse feito (${brl(s.trainerShareCents)})</button>`}</div>` : ''}
    </div>`).join('')}
  <h3 style="margin:16px 0 8px">Assinaturas ativas (${active.length})</h3>
  ${active.length === 0 ? '<div class="card muted small">Nenhuma assinatura ativa.</div>' : ''}
  ${active.map(s => `<div class="card">
      <b>${esc(s.trainerName || s.name || 'Personal')}</b> <span class="muted small">· ${esc(s.gym || s.academia || '')}</span>
      <div class="kv"><span>Plano</span><b>${esc(s.planName || s.plan || '')}</b></div>
      <div class="kv"><span>Vencimento</span><b>${fmtDate(s.planPaidUntil || s.expiresAt)}</b></div>
    </div>`).join('')}`;
}
window.ownerStudentAction = function(id, action) {
  confirmModal(action === 'release' ? 'Liberar pedido do aluno' : 'Recusar pedido do aluno',
    action === 'release' ? 'Confirme que o Pix foi recebido antes de liberar o plano ou o crédito de ficha.' : 'O aluno verá que o pedido foi recusado.',
    action === 'release' ? 'Liberar' : 'Recusar', async () => {
      try { await apiPost(`/owner/student-requests/${id}/${action}`); toast(action === 'release' ? 'Pedido liberado!' : 'Pedido recusado.'); route(); }
      catch(e) { handleApiError(e); }
    });
};
window.ownerPayoutAction = function(id, action) {
  const done = action === 'mark-paid-out';
  confirmModal(done ? 'Marcar repasse feito' : 'Desfazer baixa do repasse',
    done ? 'Confirme que você já enviou os 70% ao personal via Pix. A venda sai do "a repassar".' : 'A venda volta para o "a repassar". Use só se a baixa foi dada por engano.',
    done ? 'Repasse feito' : 'Desfazer', async () => {
      try { await apiPost(`/owner/ficha-sales/${id}/${action}`); toast(done ? 'Baixa registrada!' : 'Baixa desfeita.'); route(); }
      catch(e) { handleApiError(e); }
    });
};
window.ownerSubAction = function(id, action) {
  confirmModal(action === 'release' ? 'Liberar assinatura' : 'Recusar assinatura',
    action === 'release' ? 'Confirme que o Pix foi recebido antes de liberar o plano.' : 'O personal será avisado de que o pedido foi recusado.',
    action === 'release' ? 'Liberar' : 'Recusar', async () => {
      try { await apiPost(`/owner/subscriptions/${id}/${action}`); toast(action === 'release' ? 'Assinatura liberada!' : 'Pedido recusado.'); route(); }
      catch(e) { handleApiError(e); }
    });
};

/* ---------------- ACADEMIA (gestão da academia) ---------------- */
async function renderAcademia() {
  if (!isTrainer()) { location.hash = '#/home'; return; }
  view().innerHTML = `<h1>Academia</h1><p class="muted">Carregando…</p>`;
  let data = { role: 'none', canManage: false, manager: null, members: [], totals: null };
  try { data = await apiGet('/gym'); } catch(e) { handleApiError(e); }
  const members = data.members || [];
  const totals = data.totals || { personals: 0, activeStudents: 0, receivedCents: 0, receivableCents: 0 };

  if (data.role === 'member' && data.manager) {
    view().innerHTML = `
    <div class="page-head"><div><h1>Academia</h1><p>Você faz parte de uma academia.</p></div></div>
    <div class="card">
      <b class="title-ico"><span class="ico-chip tone-neutral" style="width:38px;height:38px;border-radius:12px">${icon('building')}</span>${esc(data.manager.gym || 'Academia')}</b>
      <div class="kv"><span>Gerente</span><b>${esc(data.manager.name || '')}</b></div>
      <div class="kv"><span>E-mail do gerente</span><b>${esc(data.manager.email || '')}</b></div>
      <p class="small muted" style="margin-top:8px">Seus alunos e treinos continuam só seus. O gerente da academia acompanha apenas os totais da equipe.</p>
    </div>`;
    return;
  }

  const linkForm = data.canManage ? `
    <div class="card" style="border-color:var(--red)">
      <h3>Vincular personal</h3>
      <p class="small muted" style="margin:6px 0 10px">Digite o e-mail da conta do personal. Ele precisa já ter criado a conta no TT Training.</p>
      <div class="btn-row">
        <input class="search" id="gym-email" type="email" placeholder="E-mail do personal…" style="flex:1">
        <button class="btn" onclick="gymLink()">Vincular</button>
      </div>
    </div>` : '';

  if (data.role === 'manager' || (data.canManage && members.length === 0)) {
    view().innerHTML = `
    <div class="page-head"><div><h1>Academia</h1><p>Sua equipe de personais em um só lugar.</p></div></div>
    <div class="grid grid-3">
      <div class="card stat stat-card"><div class="num">${totals.personals}</div><div class="lbl">Personais na equipe</div></div>
      <div class="card stat stat-card"><div class="num">${totals.activeStudents}</div><div class="lbl">Alunos ativos na equipe</div></div>
      <div class="card stat stat-card"><div class="num ok">${brl(totals.receivedCents)}</div><div class="lbl">Recebido pela equipe</div></div>
      <div class="card stat stat-card"><div class="num">${brl(totals.receivableCents)}</div><div class="lbl">A receber pela equipe</div></div>
    </div>
    ${linkForm}
    <h3 style="margin:16px 0 8px">Personais (${members.length})</h3>
    ${members.length === 0 ? '<div class="card muted small">Nenhum personal vinculado ainda. Vincule o primeiro pelo e-mail acima.</div>' : ''}
    ${members.map(m => `<div class="card">
        <b>${esc(m.name || 'Personal')}</b> <span class="muted small">· ${esc(m.email || '')}${m.gym ? ' · ' + esc(m.gym) : ''}</span>
        <div class="kv"><span>Alunos ativos</span><b>${m.activeStudents ?? 0}</b></div>
        <div class="kv"><span>Recebido</span><b>${brl(m.receivedCents || 0)}</b></div>
        <div class="kv"><span>A receber</span><b>${brl(m.receivableCents || 0)}</b></div>
        <div class="btn-row"><button class="btn btn-ghost btn-sm" onclick="gymUnlink(${m.id}, '${esc(m.name || 'esse personal')}')">Desvincular</button></div>
      </div>`).join('')}`;
    return;
  }

  view().innerHTML = `
  <div class="page-head"><div><h1>Academia</h1><p>Gestão da academia no plano Academia.</p></div></div>
  <div class="card">
    <h3 class="title-ico"><span class="ico-chip tone-neutral" style="width:38px;height:38px;border-radius:12px">${icon('building')}</span>O que é a gestão da academia?</h3>
    <p class="small muted" style="margin:8px 0">Com o plano <b>Academia (a partir de R$ 99+/mês)</b>, a academia paga uma assinatura só e o gerente vincula os personais da equipe pelo e-mail de cada um. O gerente acompanha quantos alunos cada personal tem e quanto a equipe já recebeu e ainda tem a receber — e cada personal continua com seu próprio login, vendo só os próprios alunos.</p>
    <p class="small muted">Você ainda não tem o plano Academia ativo. Ative o plano para vincular sua equipe.</p>
    <div class="btn-row"><a class="btn" href="#/assinatura">Ver plano Academia</a></div>
  </div>`;
}
window.gymLink = async function() {
  const email = ($('#gym-email') || {}).value || '';
  if (!email.trim()) { toast('Digite o e-mail do personal.', 'err'); return; }
  try {
    const m = await apiPost('/gym/link', { email: email.trim() });
    toast(`${m.name || 'Personal'} vinculado à sua academia!`);
    route();
  } catch(e) { handleApiError(e); }
};
window.gymUnlink = function(id, name) {
  confirmModal('Desvincular personal',
    `${name} deixará de fazer parte da sua academia. Os alunos e treinos dele continuam com ele.`,
    'Desvincular', async () => {
      try { await apiPost('/gym/unlink', { trainerId: id }); toast('Personal desvinculado.'); route(); }
      catch(e) { handleApiError(e); }
    });
};

/* ---------------- CHAT ---------------- */
let chatPoll = null;
function stopChatPoll() { if (chatPoll) { clearInterval(chatPoll); chatPoll = null; } }

async function renderChat(studentId) {
  stopChatPoll();
  if (isTrainer() && !studentId) return renderChatList();
  return renderChatConversation(isTrainer() ? studentId : state.user.id);
}

async function renderChatList() {
  if (!isTrainer()) { location.hash = '#/home'; return; }
  view().innerHTML = `<h1>Chat</h1><p class="muted">Carregando…</p>`;
  let convs = [];
  try { convs = await apiGet('/chat'); } catch(e) { handleApiError(e); }
  view().innerHTML = `
  <div class="page-head"><div><h1>Chat</h1><p>Converse com seus alunos.</p></div></div>
  ${convs.length === 0 ? `<div class="empty"><div class="big">${icon('chat')}</div><h3>Nenhum aluno ainda</h3><p>Cadastre um aluno para conversar com ele por aqui.</p><div class="btn-row" style="justify-content:center"><button class="btn" onclick="openAddStudent()">${icon('plus')} Cadastrar aluno</button></div></div>` : ''}
  ${convs.map(c => `<div class="list-item" onclick="location.hash='#/chat/${c.student.id}'">
      <div class="avatar">${esc(initials(c.student.name))}</div>
      <div class="grow"><div class="t">${esc(c.student.name)} ${c.unread ? `<span class="nav-badge">${c.unread}</span>` : ''}</div>
      <div class="s">${c.lastMessage ? esc(c.lastMessage.body) : 'Nenhuma mensagem ainda'}</div></div>
      ${chev()}</div>`).join('')}`;
}

async function renderChatConversation(sid) {
  let student = null, trainerName = 'Personal';
  try {
    if (isTrainer()) student = await apiGet('/students/' + sid);
    else { const me = await apiGet('/auth/me'); trainerName = (me.trainer && me.trainer.name) || 'Personal'; }
  } catch(e) { handleApiError(e); return; }
  view().innerHTML = `
  ${isTrainer() ? `<a href="#/chat" class="back-link">${icon('chevronLeft')} Voltar para conversas</a>` : ''}
  <div class="page-head" style="margin-top:12px"><div><h1 class="title-ico"><span class="ico-chip">${icon('chat')}</span>${isTrainer() ? esc(student.name) : esc(trainerName)}</h1><p>${isTrainer() ? esc(student.email||'') : 'Converse com seu personal'}</p></div></div>
  <div class="chat-box" id="chat-box"><p class="muted small" style="text-align:center">Carregando…</p></div>
  <div class="chat-input-row">
    <input id="chat-input" type="text" maxlength="1000" placeholder="Escreva sua mensagem…" autocomplete="off">
    <button class="btn" id="chat-send">Enviar</button>
  </div>`;
  const load = async (scroll) => {
    try {
      const msgs = await apiGet('/chat/' + sid);
      const box = $('#chat-box');
      if (!box) return;
      box.innerHTML = msgs.length === 0
        ? `<div class="empty"><div class="big">${icon('chat')}</div><h3>Nenhuma mensagem ainda</h3><p>Comece a conversa aqui.</p></div>`
        : msgs.map(m => {
            const mine = (isTrainer() && m.senderType === 'trainer') || (!isTrainer() && m.senderType === 'student');
            return `<div class="msg ${mine ? 'mine' : 'theirs'}"><div>${esc(m.body)}</div><div class="msg-time">${fmtDateTime(m.createdAt)}${mine ? (m.read ? ' · ✓✓' : ' · ✓') : ''}</div></div>`;
          }).join('');
      if (scroll) box.scrollTop = box.scrollHeight;
      await apiPost('/chat/' + sid + '/read', {}).catch(()=>{});
      refreshChatBadge();
    } catch(e) { /* mantém o que está na tela */ }
  };
  await load(true);
  chatPoll = setInterval(() => load(false), 10000);
  const send = async () => {
    const input = $('#chat-input');
    if (!input) return;
    const body = (input.value || '').trim();
    if (!body) return;
    input.value = '';
    try { await apiPost('/chat/' + sid, { body }); await load(true); }
    catch(e) { handleApiError(e); }
  };
  $('#chat-send').addEventListener('click', send);
  $('#chat-input').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); send(); } });
}

/* ---------------- CHECK-IN DIÁRIO (aluno) ---------------- */
/* ---------------- ANAMNESE CUSTOMIZÁVEL ----------------
   Personal cria modelos de questionário, salva e envia para o aluno;
   aluno responde no app e o personal lê na ficha / nesta tela. */
const ANAM_TYPES = [
  ['texto', 'Texto livre'], ['sim_nao', 'Sim ou não'],
  ['escolha', 'Escolha (opções)'], ['numero', 'Número'],
];
let anamDraft = null; // {id?, name, questions:[{label,type,optionsText}]}
let anamResponsesCache = [];

function anamQuestionField(q, i, answer) {
  const name = `anam-q-${i}`;
  if (q.type === 'sim_nao') {
    return `<div class="mood-row">${['Sim', 'Não'].map(o => `<button type="button" class="mood-chip ${answer === o ? 'active' : ''}" data-anam-choice="${i}" data-value="${o}" onclick="setAnamChoice(${i},'${o}')">${o}</button>`).join('')}</div>
    <input type="hidden" id="${name}" value="${esc(answer || '')}">`;
  }
  if (q.type === 'escolha') {
    return `<div class="mood-row">${(q.options || []).map(o => `<button type="button" class="mood-chip ${answer === o ? 'active' : ''}" data-anam-choice="${i}" data-value="${esc(o)}" onclick="setAnamChoice(${i},this.dataset.value)">${esc(o)}</button>`).join('')}</div>
    <input type="hidden" id="${name}" value="${esc(answer || '')}">`;
  }
  if (q.type === 'numero') {
    return `<input id="${name}" type="number" step="any" inputmode="decimal" placeholder="Sua resposta em número" value="${esc(answer || '')}">`;
  }
  return `<textarea id="${name}" rows="2" maxlength="2000" placeholder="Sua resposta">${esc(answer || '')}</textarea>`;
}
window.setAnamChoice = function(i, value) {
  const hidden = document.getElementById('anam-q-' + i);
  if (hidden) hidden.value = value;
  document.querySelectorAll(`[data-anam-choice="${i}"]`).forEach(b => b.classList.toggle('active', b.dataset.value === value));
};

async function renderAnamnese() {
  view().innerHTML = `<h1>Anamnese</h1><p class="muted">Carregando…</p>`;
  if (isTrainer()) return renderAnamneseTrainer();
  let responses = [];
  try { responses = await apiGet('/anamnesis/responses'); } catch(e) { handleApiError(e); }
  anamResponsesCache = responses;
  const pending = responses.filter(r => r.status === 'pending');
  const answered = responses.filter(r => r.status === 'answered');
  view().innerHTML = `
  <div class="page-head"><div><h1>Anamnese</h1><p>Questionários do seu personal para conhecer você melhor.</p></div></div>
  ${pending.length === 0 && answered.length === 0 ? `<div class="empty"><div class="big">${icon('clipboard')}</div><h3>Nenhuma anamnese por aqui</h3><p>Quando seu personal enviar um questionário, ele aparece nesta tela.</p></div>` : ''}
  ${pending.map(r => `<div class="card" style="border-color:rgba(255,46,62,.45)">
      <h3>${esc(r.templateName)}</h3>
      <p class="small muted">Enviada em ${fmtDate(r.createdAt)} · ${r.questions.length} pergunta(s)</p>
      <form onsubmit="return submitAnamnese(event,'${r.id}')">
        ${r.questions.map((q, i) => `<label style="margin-top:14px">${i + 1}. ${esc(q.label)}</label>${anamQuestionField(q, i, '')}`).join('')}
        <div class="btn-row"><button class="btn btn-block" type="submit">${icon('check')} Enviar respostas</button></div>
      </form>
    </div>`).join('')}
  ${answered.length ? `<h3 style="margin:16px 0 8px">Já respondidas</h3>` + answered.map(r => anamAnsweredCard(r)).join('') : ''}`;
}
function anamAnsweredCard(r) {
  return `<div class="card">
    <div style="display:flex;justify-content:space-between;gap:10px"><b>${esc(r.templateName)}</b><span class="badge badge-ok">Respondida</span></div>
    ${r.studentName ? `<div class="small muted">${esc(r.studentName)} · ${fmtDate(r.answeredAt || r.createdAt)}</div>` : `<div class="small muted">${fmtDate(r.answeredAt || r.createdAt)}</div>`}
    ${r.questions.map((q, i) => `<div class="kv" style="align-items:flex-start"><span>${esc(q.label)}</span><b style="max-width:55%">${esc((r.answers || [])[i] || '—')}</b></div>`).join('')}
  </div>`;
}
window.submitAnamnese = async function(ev, responseId) {
  ev.preventDefault();
  const r = anamResponsesCache.find(x => String(x.id) === String(responseId));
  if (!r) return false;
  const answers = r.questions.map((q, i) => {
    const el = document.getElementById('anam-q-' + i);
    return el ? el.value.trim() : '';
  });
  if (answers.some(a => a === '')) { toast('Responda todas as perguntas.', 'err'); return false; }
  try {
    await apiPost(`/anamnesis/responses/${responseId}/answer`, { answers });
    toast('Anamnese enviada! Seu personal já pode ver.');
    route();
  } catch(e) { handleApiError(e); }
  return false;
};

async function renderAnamneseTrainer() {
  let templates = [], responses = [];
  try {
    templates = await apiGet('/anamnesis/templates');
    responses = await apiGet('/anamnesis/responses');
    await loadStudents().catch(() => {});
  } catch(e) { handleApiError(e); }
  const pending = responses.filter(r => r.status === 'pending');
  const answered = responses.filter(r => r.status === 'answered');
  view().innerHTML = `
  <div class="page-head"><div><h1>Anamnese</h1><p>Monte seus questionários, salve como modelo e envie para os alunos responderem no app.</p></div></div>
  <div class="btn-row" style="margin-top:0;margin-bottom:12px">
    <button class="btn" onclick="anamNewTemplate()">${icon('plus')} Novo modelo</button>
    <button class="btn btn-ghost" onclick="anamStarterTemplate()">${icon('sparkles')} Modelo inicial pronto</button>
  </div>
  <div id="anam-editor"></div>
  <h3 style="margin:16px 0 8px">Meus modelos</h3>
  ${templates.length === 0 ? `<div class="card muted small">Nenhum modelo ainda. Crie o primeiro ou use o modelo inicial pronto e ajuste as perguntas.</div>`
    : templates.map(t => `<div class="card">
        <div style="display:flex;justify-content:space-between;gap:10px"><b>${esc(t.name)}</b><span class="badge">${t.questions.length} pergunta(s)</span></div>
        <p class="small muted" style="margin-top:6px">${t.questions.map(q => esc(q.label)).join(' · ')}</p>
        <div class="btn-row">
          <button class="btn btn-sm" onclick="anamAssignModal('${t.id}')">${icon('check')} Enviar para aluno</button>
          <button class="btn btn-ghost btn-sm" onclick="anamEditTemplate('${t.id}')">Editar</button>
          <button class="btn btn-ghost btn-sm" onclick="anamDeleteTemplate('${t.id}','${esc(t.name)}')">Excluir</button>
        </div>
      </div>`).join('')}
  ${pending.length ? `<h3 style="margin:16px 0 8px">Aguardando resposta</h3>` + pending.map(r => `<div class="card"><div class="kv"><span>${esc(r.studentName || 'Aluno')} · ${esc(r.templateName)}</span><b>${fmtDate(r.createdAt)}</b></div></div>`).join('') : ''}
  ${answered.length ? `<h3 style="margin:16px 0 8px">Respondidas</h3>` + answered.map(r => anamAnsweredCard(r)).join('') : ''}`;
  window.__anamTemplates = templates;
}
window.anamStarterTemplate = function() {
  anamDraft = {
    id: null, name: 'Anamnese inicial',
    questions: [
      { label: 'Qual é o seu objetivo principal?', type: 'escolha', optionsText: 'Emagrecer, Ganhar massa, Condicionamento, Saúde' },
      { label: 'Você tem alguma lesão, dor ou limitação?', type: 'texto', optionsText: '' },
      { label: 'Toma algum medicamento contínuo?', type: 'sim_nao', optionsText: '' },
      { label: 'Quantos dias por semana consegue treinar?', type: 'numero', optionsText: '' },
      { label: 'Já treinou antes? Por quanto tempo?', type: 'texto', optionsText: '' },
      { label: 'Como está seu sono e sua alimentação hoje?', type: 'texto', optionsText: '' },
    ],
  };
  renderAnamEditor();
};
window.anamNewTemplate = function() {
  anamDraft = { id: null, name: '', questions: [{ label: '', type: 'texto', optionsText: '' }] };
  renderAnamEditor();
};
window.anamEditTemplate = function(id) {
  const t = (window.__anamTemplates || []).find(x => String(x.id) === String(id));
  if (!t) return;
  anamDraft = {
    id: t.id, name: t.name,
    questions: t.questions.map(q => ({ label: q.label, type: q.type, optionsText: (q.options || []).join(', ') })),
  };
  renderAnamEditor();
};
function readAnamEditor() {
  if (!anamDraft) return;
  const nameEl = $('#anam-name');
  if (nameEl) anamDraft.name = nameEl.value;
  anamDraft.questions.forEach((q, i) => {
    const label = document.getElementById('anam-label-' + i);
    const type = document.getElementById('anam-type-' + i);
    const options = document.getElementById('anam-options-' + i);
    if (label) q.label = label.value;
    if (type) q.type = type.value;
    if (options) q.optionsText = options.value;
  });
}
function renderAnamEditor() {
  const box = $('#anam-editor');
  if (!box || !anamDraft) return;
  box.innerHTML = `<div class="card" style="border-color:rgba(255,46,62,.45)">
    <h3>${anamDraft.id ? 'Editar modelo' : 'Novo modelo de anamnese'}</h3>
    <label for="anam-name">Nome do modelo</label>
    <input id="anam-name" maxlength="120" placeholder="Ex.: Anamnese inicial, Check-in mensal…" value="${esc(anamDraft.name)}">
    ${anamDraft.questions.map((q, i) => `<div class="card" style="margin-top:12px">
      <label for="anam-label-${i}">Pergunta ${i + 1}</label>
      <input id="anam-label-${i}" maxlength="300" placeholder="Ex.: Você tem alguma lesão?" value="${esc(q.label)}">
      <div class="grid grid-2" style="margin-top:8px">
        <div><label for="anam-type-${i}">Tipo de resposta</label>
          <select id="anam-type-${i}" onchange="readAnamEditor();renderAnamEditor()">${ANAM_TYPES.map(([v, l]) => `<option value="${v}" ${q.type === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        ${q.type === 'escolha' ? `<div><label for="anam-options-${i}">Opções (separadas por vírgula)</label>
          <input id="anam-options-${i}" placeholder="Ex.: Emagrecer, Ganhar massa" value="${esc(q.optionsText || '')}"></div>` : ''}
      </div>
      ${anamDraft.questions.length > 1 ? `<div class="btn-row"><button class="btn btn-ghost btn-sm" onclick="anamRemoveQuestion(${i})">Remover pergunta</button></div>` : ''}
    </div>`).join('')}
    <div class="btn-row">
      <button class="btn btn-ghost" style="flex:1" onclick="anamAddQuestion()">${icon('plus')} Adicionar pergunta</button>
    </div>
    <div class="btn-row">
      <button class="btn btn-ghost" style="flex:1" onclick="anamDraft=null;renderAnamEditor()">Cancelar</button>
      <button class="btn" style="flex:1" onclick="anamSaveTemplate()">${icon('check')} Salvar modelo</button>
    </div>
  </div>`;
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
window.readAnamEditor = readAnamEditor;
window.renderAnamEditor = renderAnamEditor;
window.anamAddQuestion = function() {
  readAnamEditor();
  anamDraft.questions.push({ label: '', type: 'texto', optionsText: '' });
  renderAnamEditor();
};
window.anamRemoveQuestion = function(i) {
  readAnamEditor();
  anamDraft.questions.splice(i, 1);
  renderAnamEditor();
};
window.anamSaveTemplate = async function() {
  readAnamEditor();
  const name = (anamDraft.name || '').trim();
  if (!name) { toast('Dê um nome ao modelo.', 'err'); return; }
  const questions = anamDraft.questions.map(q => ({
    label: (q.label || '').trim(),
    type: q.type,
    options: q.type === 'escolha' ? (q.optionsText || '').split(',').map(o => o.trim()).filter(Boolean) : undefined,
  }));
  if (questions.some(q => !q.label)) { toast('Preencha todas as perguntas.', 'err'); return; }
  if (questions.some(q => q.type === 'escolha' && (!q.options || q.options.length < 2))) {
    toast('Pergunta de escolha precisa de pelo menos 2 opções.', 'err'); return;
  }
  try {
    if (anamDraft.id) await apiPut('/anamnesis/templates/' + anamDraft.id, { name, questions });
    else await apiPost('/anamnesis/templates', { name, questions });
    anamDraft = null;
    toast('Modelo de anamnese salvo!');
    route();
  } catch(e) { handleApiError(e); }
};
window.anamDeleteTemplate = function(id, name) {
  confirmModal('Excluir modelo', `Excluir o modelo "${name}"? Respostas já enviadas continuam salvas.`, 'Excluir', async () => {
    try { await apiDel('/anamnesis/templates/' + id); toast('Modelo excluído.'); route(); }
    catch(e) { handleApiError(e); }
  });
};
window.anamAssignModal = function(templateId) {
  const students = (state.students || []).filter(s => s.active !== false);
  if (!students.length) { toast('Cadastre um aluno primeiro.', 'err'); return; }
  openModal(`<h3 class="title-ico"><span class="ico-chip">${icon('clipboardCheck')}</span>Enviar anamnese</h3>
    <label for="anam-assign-student">Aluno</label>
    <select id="anam-assign-student">${students.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select>
    <p class="small muted" style="margin-top:8px">O aluno responde no app, na tela Anamnese.</p>
    <div class="btn-row">
      <button class="btn btn-ghost" style="flex:1" onclick="closeModal()">Cancelar</button>
      <button class="btn" style="flex:1" onclick="anamAssign('${templateId}')">Enviar</button>
    </div>`);
};
window.anamAssign = async function(templateId) {
  const studentId = $('#anam-assign-student').value;
  try {
    await apiPost('/anamnesis/assign', { templateId, studentId });
    closeModal();
    toast('Anamnese enviada para o aluno!');
    route();
  } catch(e) { handleApiError(e); }
};

const MOODS = ['Ótimo', 'Bem', 'Mais ou menos', 'Cansado', 'Mal'];
let checkinMood = '';
window.setCheckinMood = function(m) {
  checkinMood = checkinMood === m ? '' : m;
  document.querySelectorAll('.mood-chip').forEach(b => b.classList.toggle('active', b.dataset.mood === checkinMood));
};
function checkinCard(ck) {
  const streak = ck ? ck.streak || 0 : 0;
  const today = ck && ck.today ? ck.today : null;
  checkinMood = today ? (today.mood || '') : '';
  return `
  <div class="card" style="border-color:var(--red)">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px">
      <div><h3 class="title-ico"><span class="ico-chip tone-green" style="width:38px;height:38px;border-radius:12px">${icon('checkCircle')}</span>Check-in do dia</h3><p class="small muted">Registre como foi seu dia — vale para a sua sequência.</p></div>
      <div class="streak" title="Dias seguidos de check-in">${icon('flame')} ${streak} dia${streak === 1 ? '' : 's'}</div>
    </div>
    <form id="checkin-form">
      <div class="check-row" style="margin-top:10px">
        <label class="check-toggle"><input id="ck-workout" type="checkbox" ${today && today.workoutDone ? 'checked' : ''}> Treinei hoje</label>
      </div>
      <div class="grid grid-2">
        <div><label for="ck-water">Água (copos)</label><input id="ck-water" type="number" min="0" max="20" step="1" placeholder="Ex.: 8" value="${today && today.waterGlasses != null ? today.waterGlasses : ''}"></div>
        <div><label for="ck-sleep">Sono (horas)</label><input id="ck-sleep" type="number" min="0" max="24" step="0.5" placeholder="Ex.: 7,5" value="${today && today.sleepHours != null ? today.sleepHours : ''}"></div>
      </div>
      <label>Como você está hoje?</label>
      <div class="mood-row">${MOODS.map(m => `<button type="button" class="mood-chip ${checkinMood === m ? 'active' : ''}" data-mood="${m}" onclick="setCheckinMood('${m}')">${m}</button>`).join('')}</div>
      <div class="btn-row"><button class="btn btn-block" type="submit">${today ? 'Atualizar check-in' : 'Registrar check-in'}</button></div>
    </form>
  </div>`;
}

/* ---------------- ASSISTENTE TT ---------------- */
// Respostas da base curada + catálogo, sem chamadas externas.
const ASSISTANT_GREETING = 'Olá! Eu sou o Assistente TT. Pode me contar sua situação — idade, peso, altura, objetivo, se está parado há tempo — que eu respondo pensando no seu caso. Também tiro dúvidas de exercícios, alimentação e do app.';
const ASSISTANT_CHIPS_STUDENT = [
  'Estou sedentário, por onde começo?',
  'Como executar o agachamento?',
  'O que comer antes do treino?',
  'Estou com dor muscular, e agora?',
  'Como funciona o check-in?',
  'Quantos dias devo treinar por semana?',
];
const ASSISTANT_CHIPS_TRAINER = [
  'Como executar o agachamento?',
  'Dica para progredir carga',
  'Exercícios de glúteos',
  'Como funciona o check-in?',
];
let assistantMsgs = [];
let assistantBusy = false;

function assistantMsgHtml(m) {
  if (m.from === 'user') return `<div class="msg mine"><div>${esc(m.text)}</div></div>`;
  let html = '<div class="msg theirs">';
  if (m.exercise) {
    html += `<div><b>${esc(m.exercise.name)}</b> <span class="muted small">· ${esc(m.exercise.group||'')}${m.exercise.type ? ' · ' + esc(m.exercise.type) : ''}</span></div>`;
  }
  html += `<div style="margin-top:6px">${esc(m.text).replace(/\n\n/g, '<br><br>').replace(/\n/g, '<br>')}</div>`;
  if (m.exercise && m.exercise.youtubeUrl) {
    html += `<div style="margin-top:8px"><a href="${esc(m.exercise.youtubeUrl)}" target="_blank" rel="noopener">${icon('play')} Assistir ao vídeo no YouTube</a> · <a href="#/exercicio/${m.exercise.id}">Ver exercício no app</a></div>`;
  }
  if (m.variants && m.variants.length) {
    html += `<div class="small muted" style="margin-top:8px">Também na biblioteca: ${m.variants.map(v => esc(v)).join(', ')}</div>`;
  }
  if (m.suggestChat) {
    html += `<div class="btn-row"><a class="btn btn-sm" href="#/chat">${icon('chat')} Perguntar ao personal</a></div>`;
  }
  html += '</div>';
  return html;
}
function renderAssistantMsgs() {
  const box = $('#assistant-box');
  if (!box) return;
  box.innerHTML = assistantMsgs.map(assistantMsgHtml).join('');
  box.scrollTop = box.scrollHeight;
}
window.askAssistant = async function(q) {
  const text = String(q || '').trim();
  if (!text || assistantBusy) return;
  assistantBusy = true;
  assistantMsgs.push({ from: 'user', text });
  renderAssistantMsgs();
  const input = $('#assistant-input');
  if (input) input.value = '';
  try {
    const res = await apiPost('/assistant/ask', { question: text, history: assistantMsgs.slice(0, -1).slice(-12).map(m => ({ from: m.from, text: m.text })) });
    assistantMsgs.push({ from: 'assistant', text: res.answer, exercise: res.exercise || null, variants: res.variants || [], suggestChat: !!res.suggestChat });
  } catch(e) {
    assistantMsgs.push({ from: 'assistant', text: 'Não consegui responder agora. Tente de novo ou chama seu personal no chat.' });
  } finally { assistantBusy = false; }
  renderAssistantMsgs();
};
async function renderAssistente() {
  // Assistente TT livre para todos: só dá dicas de treino e dieta.
  const chips = isTrainer() ? ASSISTANT_CHIPS_TRAINER : ASSISTANT_CHIPS_STUDENT;
  view().innerHTML = `
  <div class="page-head"><div><h1 class="title-ico"><span class="ico-chip tone-violet">${icon('bot')}</span>Assistente TT</h1><p>${isTrainer() ? 'Dúvidas rápidas sobre exercícios e treino.' : 'Tire dúvidas sobre exercícios, treino e o app.'}</p></div></div>
  <div class="chat-box" id="assistant-box" style="max-height:52vh"></div>
  <div class="sugg-row">${chips.map(c => `<button class="chip" data-q="${esc(c)}" onclick="askAssistant(this.dataset.q)">${esc(c)}</button>`).join('')}</div>
  <div class="chat-input-row">
    <input id="assistant-input" type="text" maxlength="500" placeholder="Pergunte alguma coisa…" autocomplete="off">
    <button class="btn" id="assistant-send">Enviar</button>
  </div>`;
  if (assistantMsgs.length === 0) {
    // Memória: restaura a conversa salva no servidor; sem histórico, saudação.
    try {
      const h = await apiGet('/assistant/history');
      if (h && Array.isArray(h.messages) && h.messages.length) {
        assistantMsgs = h.messages.map(m => ({ from: m.from, text: m.text }));
      }
    } catch(_) {}
    if (assistantMsgs.length === 0) assistantMsgs.push({ from: 'assistant', text: ASSISTANT_GREETING });
  }
  renderAssistantMsgs();
  const send = () => { const inp = $('#assistant-input'); if (inp) askAssistant(inp.value); };
  $('#assistant-send').addEventListener('click', send);
  $('#assistant-input').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); send(); } });
}

/* ---------------- init ---------------- */
window.addEventListener('online', () => flushPendingSessions().catch(() => {}));
route();
