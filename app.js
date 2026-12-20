'use strict';
const $ = q => document.querySelector(q);
const eur = n => new Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'EUR' }).format(Number.isFinite(+n) ? +n : 0);
const num = x => Number(String(x ?? 0).replace(',', '.')) || 0;
const escapeHtml = x => String(x ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

// URL da Aplicação Web (Web App) do Google Apps Script ligado ao teu Google Sheets.
const FEEDBACK_ENDPOINT = 'https://script.google.com/macros/s/AKfycbztO71UD4M4ZaJQVVjgeghpePB4st7YhgPQFNW8xILJR9X2Yb8kC_CZZGgXMDvpKKBHMA/exec';

const APP_VERSION = '11.4.4';

const SHIFT_OPTIONS = [
  { value: '0', label: 'Turno Normal' },
  { value: '1', label: '1° Turno' },
  { value: '2', label: '2° Turno' },
  { value: '3', label: '3° Turno' },
  { value: '4', label: '4° Turno' },
  { value: '5', label: '5° Turno' }
];
const VALID_SHIFTS = [0, 1, 2, 3, 4, 5];
const shiftLabel = v => (+v === 0 ? 'Turno Normal' : `${+v}° Turno`);
const shiftDivisor = v => (+v <= 2 ? 40 : (+v === 3 || +v === 4) ? 37.5 : 33);
const MEAL_ALLOWANCE_PER_DAY = 8.5;
const MEAL_EXEMPT_PER_DAY = 6.15;
const MEAL_TAXABLE_PER_DAY = Math.round((MEAL_ALLOWANCE_PER_DAY - MEAL_EXEMPT_PER_DAY) * 100) / 100; // 2,35 €
const MEAL_DAY_OPTIONS = [
  { value: '1', label: '1 dia' },
  { value: '2', label: '2 dias' },
  { value: '3', label: '3 dias' },
  { value: '4', label: '4 dias' },
  { value: 'all', label: 'Todos os dias' }
];

const DEFAULT_RULES = { schedules: [], tax: [[[0, 0, 0, 0, 0, 0, 0, 0]], [[0, 0, 0, 0, 0, 0, 0, 0]]], holidays: {} };

let state;
try { state = JSON.parse(localStorage.getItem('meusalario_v1') || '{}'); } catch { state = {}; }
if (!state || typeof state !== 'object') state = {};

state.settings = {
  base: '1000',
  seniority: '0',
  shift: '1',
  mealAllowance: 'false',
  mealAllowanceDays: 'all',
  marital: '0',
  depend: '0',
  youth: 'false',
  youthYear: '1',
  snowEffect: 'true',
  ...(state.settings && typeof state.settings === 'object' ? state.settings : {})
};
if (!VALID_SHIFTS.includes(+state.settings.shift)) {
  state.settings.shift = '1';
}
if (!['1', '2', '3', '4', 'all'].includes(String(state.settings.mealAllowanceDays))) {
  state.settings.mealAllowanceDays = 'all';
}
if (!['true', 'false'].includes(String(state.settings.snowEffect))) {
  state.settings.snowEffect = 'true';
}
state.days = (state.days && typeof state.days === 'object') ? state.days : {};
state.suggestions = (state.suggestions && typeof state.suggestions === 'object') ? state.suggestions : {};
if (!state.settings.interfaceTheme) state.settings.interfaceTheme = state.settings.darkMode === 'true' ? 'dark' : 'modern';
state.bankUsage = Array.isArray(state.bankUsage) ? state.bankUsage : [];
state.bankManual = Array.isArray(state.bankManual) ? state.bankManual : [];
state.vacationAllowance = (state.vacationAllowance && typeof state.vacationAllowance === 'object') ? state.vacationAllowance : {};
state.appFeedback = Array.isArray(state.appFeedback) ? state.appFeedback : [];

let calendarAnnual = false, multiSelect = false, selectedDays = new Set();
let prevExtraOpen = false;
let compareShiftA = state.settings.shift;
let compareShiftB = state.settings.shift === '3' ? '1' : '3';
let compareDetailsOpen = false;
let aiChatOpen = false;
let santaIntroPlayed = false;
let copyToastTimer = null;
const AI_SESSION_KEY = 'meusalario_ai_chat_v1';
const INITIAL_AI_FOLLOW_UPS = ['Resumo do mês', 'Rendimento anual', 'Julho vs agosto', 'Feriados do mês'];
const INITIAL_AI_MESSAGES = [
  {
    role: 'bot',
    text: 'Olá! Sou o assistente do Meu Salário. Pergunta por qualquer mês, rendimento anual, compara dois períodos ou simula metas.'
  }
];
let aiFollowUps = [...INITIAL_AI_FOLLOW_UPS];
let aiMessages = INITIAL_AI_MESSAGES.map(m => ({ ...m }));

function loadAiSession() {
  try {
    const raw = sessionStorage.getItem(AI_SESSION_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.messages) && parsed.messages.length) {
      aiMessages = parsed.messages.filter(m => m && (m.role === 'user' || m.role === 'bot') && typeof m.text === 'string');
    }
    if (Array.isArray(parsed?.followUps) && parsed.followUps.length) {
      aiFollowUps = parsed.followUps.filter(x => typeof x === 'string').slice(0, 6);
    }
  } catch {}
}

function saveAiSession() {
  try {
    sessionStorage.setItem(AI_SESSION_KEY, JSON.stringify({
      messages: aiMessages.slice(-40),
      followUps: aiFollowUps.slice(0, 6)
    }));
  } catch {}
}

loadAiSession();

function resetAiChat() {
  aiFollowUps = [...INITIAL_AI_FOLLOW_UPS];
  aiMessages = INITIAL_AI_MESSAGES.map(m => ({ ...m }));
  try { sessionStorage.removeItem(AI_SESSION_KEY); } catch {}
  renderAiAssistant();
}

if (state.settings.senior !== undefined && state.settings.seniority === '0') {
  state.settings.seniority = String(num(state.settings.senior) / 42.81);
}

let rules = DEFAULT_RULES, tab = 'home', month = new Date(), annualMode = 'elapsed';
month.setDate(1);

const save = () => {
  try { localStorage.setItem('meusalario_v1', JSON.stringify(state)); } catch {}
};

// Passagem única do Pai Natal no trenó animado (SVG) apenas a meio do ecrã (2x) ao entrar na aplicação.
function playHeaderSantaIntro() {
  if (santaIntroPlayed) return;
  santaIntroPlayed = true;

  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reducedMotion) return;

  if (!document.getElementById('ms-santa-style')) {
    const st = document.createElement('style');
    st.id = 'ms-santa-style';
    st.textContent = `
      @keyframes msSantaMidScreenFly {
        0% {
          transform: translate3d(-240px, 10px, 0) scale(2);
          opacity: 0;
        }
        10% {
          opacity: 1;
        }
        25% {
          transform: translate3d(calc(25vw - 50px), -8px, 0) scale(2);
        }
        50% {
          transform: translate3d(calc(50vw - 78px), 9px, 0) scale(2);
          opacity: 1;
        }
        75% {
          transform: translate3d(calc(75vw - 105px), -8px, 0) scale(2);
        }
        90% {
          opacity: 1;
        }
        100% {
          transform: translate3d(calc(100vw + 90px), 6px, 0) scale(2);
          opacity: 0;
        }
      }
      @keyframes msReindeerLegA {
        0%, 100% { transform: rotate(-18deg); }
        50% { transform: rotate(22deg); }
      }
      @keyframes msReindeerLegB {
        0%, 100% { transform: rotate(20deg); }
        50% { transform: rotate(-18deg); }
      }
      @keyframes msSleighBob {
        0%, 100% { transform: translateY(0px) rotate(-1deg); }
        50% { transform: translateY(-2.5px) rotate(1.2deg); }
      }
      @keyframes msSparkleTwinkle {
        0%, 100% { opacity: 0.25; transform: scale(0.75); }
        50% { opacity: 1; transform: scale(1.25); }
      }
      .ms-reindeer-leg-a {
        transform-box: fill-box;
        transform-origin: top center;
        animation: msReindeerLegA 0.34s ease-in-out infinite;
      }
      .ms-reindeer-leg-b {
        transform-box: fill-box;
        transform-origin: top center;
        animation: msReindeerLegB 0.34s ease-in-out infinite;
      }
      .ms-sleigh-bob {
        transform-box: fill-box;
        transform-origin: center;
        animation: msSleighBob 0.7s ease-in-out infinite;
      }
      .ms-sparkle {
        transform-box: fill-box;
        transform-origin: center;
        animation: msSparkleTwinkle 0.65s ease-in-out infinite;
      }
    `;
    document.head.appendChild(st);
  }

  const midSleigh = document.createElement('div');
  midSleigh.setAttribute('aria-hidden', 'true');
  midSleigh.style.cssText = `
    position:fixed;
    top:50%;
    left:0;
    margin-top:-20px;
    width:156px;
    height:40px;
    pointer-events:none;
    user-select:none;
    z-index:995;
    filter:drop-shadow(0 6px 14px rgba(0,0,0,.35));
    animation:msSantaMidScreenFly 4.2s cubic-bezier(.22,.61,.36,1) 1 forwards;
  `;

  midSleigh.innerHTML = `
    <svg viewBox="0 0 160 44" width="156" height="40" fill="none" xmlns="http://www.w3.org/2000/svg">
      <!-- Estrelinhas de rasto -->
      <circle class="ms-sparkle" cx="10" cy="14" r="2" fill="#ffe066"/>
      <circle class="ms-sparkle" cx="22" cy="27" r="1.6" fill="#ffffff" style="animation-delay:.2s"/>
      <circle class="ms-sparkle" cx="33" cy="11" r="1.8" fill="#ffd43b" style="animation-delay:.4s"/>

      <g class="ms-sleigh-bob">
        <!-- Trenó -->
        <path d="M40 33H88C93.5 33 97 29.5 98 25" stroke="#ffd43b" stroke-width="2.2" stroke-linecap="round"/>
        <path d="M50 33V29M82 33V29" stroke="#ffd43b" stroke-width="2" stroke-linecap="round"/>
        <path d="M43 19H87C87 25.5 82 29.5 75 29.5H52C46.5 29.5 43 25.2 43 19Z" fill="#d92638"/>
        <path d="M43 19C41.5 16.5 41.5 14 43 12.5" stroke="#ffd43b" stroke-width="2.2" stroke-linecap="round"/>

        <!-- Saco de presentes -->
        <path d="M51 19C49.5 14.5 52.5 11 57 11C61.5 11 64.5 14.5 63 19H51Z" fill="#c89b3c"/>

        <!-- Pai Natal -->
        <circle cx="71" cy="12" r="4.6" fill="#ffd8b8"/>
        <path d="M67.2 13.2C67.2 16.4 69 18.2 71 18.2C73 18.2 74.8 16.4 74.8 13.2H67.2Z" fill="#ffffff"/>
        <path d="M66.2 10.5C67.5 6.3 73.8 5.8 77.2 9.5L74.5 10.6C72.2 8.7 69.2 8.9 66.2 10.5Z" fill="#d92638"/>
        <circle cx="77.8" cy="9.8" r="2" fill="#ffffff"/>
        <path d="M65.5 19.5H76.5L75.2 25.5H66.8L65.5 19.5Z" fill="#d92638"/>
        <path d="M74.5 20.5L82 17.5" stroke="#d92638" stroke-width="2.6" stroke-linecap="round"/>
        <circle cx="82.6" cy="17.2" r="1.8" fill="#ffffff"/>

        <!-- Corda até à rena -->
        <path d="M83 17.2L115 16.5" stroke="#ffe8a3" stroke-width="1.3" stroke-dasharray="2.5 1.5"/>

        <!-- Rena -->
        <g class="ms-reindeer-leg-b">
          <path d="M119 24L116 33" stroke="#7c4724" stroke-width="2.3" stroke-linecap="round"/>
          <path d="M129 24L132 33" stroke="#7c4724" stroke-width="2.3" stroke-linecap="round"/>
        </g>
        <g class="ms-reindeer-leg-a">
          <path d="M121 24L123 33" stroke="#9a5b32" stroke-width="2.4" stroke-linecap="round"/>
          <path d="M131 24L129 33" stroke="#9a5b32" stroke-width="2.4" stroke-linecap="round"/>
        </g>
        <ellipse cx="125" cy="20.5" rx="8.5" ry="4.6" fill="#9a5b32"/>
        <path d="M116.8 19.2L113.5 17.5" stroke="#9a5b32" stroke-width="2.4" stroke-linecap="round"/>
        <circle cx="134.5" cy="15.5" r="4.2" fill="#9a5b32"/>
        <!-- Nariz vermelho da rena -->
        <circle cx="138.8" cy="15.8" r="1.7" fill="#ff3b30"/>
        <!-- Chifres -->
        <path d="M133.5 11.8L131.5 7.5M132.4 9.5L130 9.2M135.5 11.8L137.5 7.2M136.4 9.4L139 9" stroke="#f3d59b" stroke-width="1.5" stroke-linecap="round"/>
      </g>
    </svg>
  `;

  const cleanupMid = () => {
    midSleigh.remove();
  };

  midSleigh.addEventListener('animationend', cleanupMid, { once: true });
  setTimeout(cleanupMid, 4600);
  document.body.appendChild(midSleigh);
}

// Efeito de neve leve sobre o ecrã, sem bloquear interações.
let snowTimer = null;

function stopSnow() {
  if (snowTimer) {
    clearInterval(snowTimer);
    snowTimer = null;
  }
  const layer = document.getElementById('ms-snow-layer');
  if (layer) layer.remove();
}

function spawnFlake(layer) {
  const flake = document.createElement('span');
  const size = 4 + Math.random() * 6;
  const startLeft = Math.random() * 100;
  const drift = (Math.random() - 0.5) * 90;
  const duration = 6.5 + Math.random() * 6.5;
  const opacity = 0.45 + Math.random() * 0.45;

  flake.textContent = '❄';
  flake.style.cssText = `
    position:absolute;
    top:-24px;
    left:${startLeft.toFixed(2)}%;
    font-size:${size.toFixed(1)}px;
    line-height:1;
    color:#ffffff;
    opacity:${opacity.toFixed(2)};
    text-shadow:0 1px 4px rgba(15,35,65,.35);
    pointer-events:none;
    user-select:none;
    will-change:transform,opacity;
    animation:msSnowFall ${duration.toFixed(2)}s linear forwards;
    --ms-drift:${drift.toFixed(1)}px;
  `;

  flake.addEventListener('animationend', () => flake.remove(), { once: true });
  layer.appendChild(flake);
}

function syncSnowEffect() {
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const enabled = state.settings.snowEffect === 'true' && !reducedMotion;
  if (!enabled) {
    stopSnow();
    return;
  }

  let styleEl = document.getElementById('ms-snow-style');
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = 'ms-snow-style';
    styleEl.textContent = `
      @keyframes msSnowFall {
        0% {
          transform: translate3d(0, 0, 0) rotate(0deg);
        }
        50% {
          transform: translate3d(calc(var(--ms-drift, 20px) * 0.6), 50vh, 0) rotate(180deg);
        }
        100% {
          transform: translate3d(var(--ms-drift, 20px), 105vh, 0) rotate(360deg);
        }
      }
    `;
    document.head.appendChild(styleEl);
  }

  let layer = document.getElementById('ms-snow-layer');
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'ms-snow-layer';
    layer.setAttribute('aria-hidden', 'true');
    layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:990;overflow:hidden';
    document.body.appendChild(layer);
    for (let i = 0; i < 14; i++) {
      setTimeout(() => {
        if (document.getElementById('ms-snow-layer')) spawnFlake(layer);
      }, i * 260);
    }
  }

  if (!snowTimer) {
    snowTimer = setInterval(() => {
      const currentLayer = document.getElementById('ms-snow-layer');
      if (!currentLayer || currentLayer.childElementCount > 45) return;
      spawnFlake(currentLayer);
    }, 550);
  }
}

const key = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const mk = (y, m) => `${y}-${String(m).padStart(2, '0')}`;
const weekday = d => (d.getDay() + 6) % 7 + 1;

function rest(d) {
  const s = +state.settings.shift, w = weekday(d);
  if (s === 0 || s === 3) return w === 6 || w === 7; // Turno Normal e 3° Turno: folga sábado e domingo
  return s === 5 ? (w === 2 || w === 3) : s === 4 ? (w === 4 || w === 5) : (w === 6 || w === 7);
}

// Calendário específico da fábrica: a Segunda-feira de Páscoa substitui a Sexta-feira Santa.
function easterSunday(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k + 7) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const monthIdx = Math.floor((h + l - 7 * m + 114) / 31) - 1, day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, monthIdx, day);
}

function factoryHolidays(source) {
  const holidays = { ...(source || {}) };
  const years = new Set(Object.keys(holidays).map(k => Number(k.slice(0, 4))).filter(Number.isInteger));
  for (let y = 2024; y <= 2040; y++) years.add(y);
  for (const year of years) {
    if (year < 1900 || year > 2100) continue;
    const easter = easterSunday(year), friday = new Date(easter), monday = new Date(easter);
    friday.setDate(easter.getDate() - 2);
    monday.setDate(easter.getDate() + 1);
    delete holidays[key(friday)];
    holidays[key(monday)] = 'Segunda-feira de Páscoa';
  }
  return holidays;
}

function schedule(d) {
  const s = +state.settings.shift, w = weekday(d);
  if (s === 0) {
    if (w >= 1 && w <= 5) {
      return { shift: 0, weekday: w, start: 8, end: 17.5, breakHours: 1.5, night: 0 };
    }
    return null;
  }
  if (s === 3) {
    if (w >= 1 && w <= 4) {
      return { shift: 3, weekday: w, start: 23, end: 30, breakHours: 0, night: 7 };
    }
    if (w === 5) {
      return { shift: 3, weekday: w, start: 23, end: 32.5, breakHours: 0, night: 8 };
    }
    return null;
  }
  return Array.isArray(rules?.schedules) ? rules.schedules.find(x => x.shift === s && x.weekday === w) : null;
}

function shiftJourneyWindow(d) {
  const s = +state.settings.shift, w = weekday(d);
  if (rules?.holidays?.[key(d)]) return null;
  const sh = schedule(d);
  if (s === 5) {
    if (w === 4 || w === 5) return { start: 23, end: 30, breakHours: 0 };
    if (w === 6 || w === 7) return { start: 19.5, end: 30, breakHours: 0 };
    return null;
  }
  if (s === 4) {
    if (rest(d)) return null;
    if (sh && sh.end > sh.start) return { start: sh.start, end: sh.end, breakHours: sh.breakHours || 0 };
    if (w === 6 || w === 7) return { start: 19.5, end: 30, breakHours: 0 };
    if (w >= 1 && w <= 3) return { start: 23, end: 30, breakHours: 0 };
    return null;
  }
  if (s === 3) {
    if (rest(d)) return null;
    if (sh && sh.end > sh.start) return { start: sh.start, end: sh.end, breakHours: sh.breakHours || 0 };
    if (w >= 1 && w <= 4) return { start: 23, end: 30, breakHours: 0 };
    if (w === 5) return { start: 23, end: 32.5, breakHours: 0 };
    return null;
  }
  if (rest(d) || !sh || sh.end <= sh.start) return null;
  return { start: sh.start, end: sh.end, breakHours: sh.breakHours || 0 };
}

function absenceOverlapInWindow(entryOriginDate, entry, winStart, winEnd) {
  if (!entry || entry.status !== 'Falta' || rules?.holidays?.[key(entryOriginDate)]) return 0;
  if (entry.absenceScope === 'Horas') {
    let a = hval(entry.absenceStart), dur = num(entry.absenceDuration);
    if (!Number.isFinite(a) || dur <= 0) return 0;
    const sh0 = schedule(entryOriginDate);
    if (sh0 && sh0.start >= 19 && a < 12) a += 24;
    return Math.max(0, Math.min(winEnd, a + dur) - Math.max(winStart, a));
  }
  if (entry.absenceFullMode === 'Jornada de trabalho') {
    const jw = shiftJourneyWindow(entryOriginDate);
    if (!jw || jw.end <= jw.start) return 0;
    const overlap = Math.max(0, Math.min(winEnd, jw.end) - Math.max(winStart, jw.start));
    if (overlap <= 0) return 0;
    const totalLen = Math.max(0.25, jw.end - jw.start);
    const breakDed = (jw.breakHours || 0) * (overlap / totalLen);
    return Math.max(0, overlap - breakDed);
  }
  const sh = schedule(entryOriginDate);
  if (!sh || sh.end <= sh.start) return 0;
  const overlap = Math.max(0, Math.min(winEnd, sh.end) - Math.max(winStart, sh.start));
  if (overlap <= 0) return 0;
  let ded = 0;
  if (sh.end > 24 && sh.shift !== 3) {
    ded += Math.max(0, Math.min(Math.min(winEnd, sh.end), 24.5) - Math.max(Math.max(winStart, sh.start), 24));
  }
  if (sh.breakHours) {
    const daySpan = Math.max(0.25, Math.min(24, sh.end) - Math.max(0, sh.start));
    const inDayOverlap = Math.max(0, Math.min(Math.min(winEnd, 24), sh.end) - Math.max(Math.max(winStart, 0), sh.start));
    if (daySpan > 0 && inDayOverlap > 0) ded += (sh.breakHours * (inDayOverlap / daySpan));
  }
  return Math.max(0, overlap - ded);
}

const clock = h => `${String(Math.floor(h) % 24).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;

function hval(v) {
  if (!/^\d\d:\d\d$/.test(v || '')) return NaN;
  const [h, m] = v.split(':').map(Number);
  return h < 24 && m < 60 ? h + m / 60 : NaN;
}

const night = t => {
  const h = ((t % 24) + 24) % 24;
  return h >= 22 || h < 7;
};

function nightSegments(start, duration, breakStart, breakEnd) {
  let n = 0;
  for (let t = 0; t < duration - 1e-8; t += 0.25) {
    const size = Math.min(0.25, duration - t), mid = t + size / 2;
    if (mid >= breakStart && mid < breakEnd) continue;
    if (night(start + mid)) n += size;
  }
  return n;
}

function dayEntries(k) {
  const old = state.days[k];
  if (!old) return [];
  if (Array.isArray(old)) return old;
  if (Array.isArray(old.entries)) return old.entries;
  return old.status && old.status !== 'Normal' ? [old] : [];
}

function baseEntry(k) {
  return dayEntries(k).find(e => ['Falta', 'Férias', 'FHD', 'Falta com retribuição'].includes(e.status)) || { status: 'Normal' };
}

function supplements(k) {
  return dayEntries(k).filter(e => e.status === 'Trabalho suplementar');
}

function paidAbsenceWindow(d, e) {
  const sh = schedule(d);
  if (!sh || rest(d) || e.status !== 'Falta com retribuição') return null;
  if (e.absenceScope !== 'Horas') return [sh.start, sh.end];
  let start = hval(e.absenceStart), duration = num(e.absenceDuration);
  if (!Number.isFinite(start) || duration <= 0) return null;
  if (start < sh.start && sh.start >= 19 && start < 12) start += 24;
  return [Math.max(sh.start, start), Math.min(sh.end, start + duration)];
}

function isJourneyAbsence(e){return e?.status==='Falta'&&e.absenceScope!=='Horas'&&e.absenceFullMode==='Jornada de trabalho';}
function jornadaHours(d){
 const w=weekday(d),shift=+state.settings.shift;
 if([0,1,2].includes(shift))return w<=5?8:0;
 if(shift===3)return w<=4?6.5:w===5?9:0;
 if(shift===4)return w<=3?6.5:w>=6?9:0;
 if(shift===5)return w===4||w===5?6.5:w>=6?10:0;
 return 0;
}
function absenceHoursOnDate(d) {
  const prev = new Date(d);
  prev.setDate(prev.getDate() - 1);
  const kCurr = key(d), kPrev = key(prev);
  const eCurr = baseEntry(kCurr), ePrev = baseEntry(kPrev);
  let total = 0;
  if (eCurr.status === 'Falta') {
    total += isJourneyAbsence(eCurr) ? (shiftJourneyWindow(d)?jornadaHours(d):0) : absenceOverlapInWindow(d,eCurr,0,24);
  }
  if (ePrev.status === 'Falta' && !isJourneyAbsence(ePrev)) {
    total += absenceOverlapInWindow(prev, ePrev, 24, 48);
  }
  return Math.round(total * 100) / 100;
}

function mealAllowanceOnDate(d, e) {
  if (state.settings.mealAllowance !== 'true') return { days: 0, pay: 0, exemptPay: 0, taxablePay: 0 };
  const k = key(d), sh = schedule(d);
  if (!sh || rest(d) || rules?.holidays?.[k]) return { days: 0, pay: 0, exemptPay: 0, taxablePay: 0 };
  if (e.status === 'Férias' || e.status === 'Falta') return { days: 0, pay: 0, exemptPay: 0, taxablePay: 0 };
  const scheduled = Math.max(0.25, sh.end - sh.start - (sh.breakHours || 0));
  let missed = 0;
  if (e.status === 'Falta com retribuição') {
    const win = paidAbsenceWindow(d, e);
    if (win) missed += Math.max(0, win[1] - win[0]);
  }
  if (e.status === 'FHD') {
    missed += fhdHours(d);
  }
  const fraction = Math.max(0, Math.min(1, (scheduled - missed) / scheduled));
  const pay = Math.round(fraction * MEAL_ALLOWANCE_PER_DAY * 100) / 100;
  const exemptPay = Math.round(fraction * MEAL_EXEMPT_PER_DAY * 100) / 100;
  const taxablePay = Math.round((pay - exemptPay) * 100) / 100;
  return { days: fraction, pay, exemptPay, taxablePay };
}

function fhdIntervals(d) {
  const sh = schedule(d), entries = dayEntries(key(d)).filter(x => x.status === 'FHD');
  if (!sh || !entries.length) return [];
  const intervals = [];
  for (const e of entries) {
    if (e.fhdStart && e.fhdEnd) {
      let a = hval(e.fhdStart), b = hval(e.fhdEnd);
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      if (sh.start >= 19 && a < 12) a += 24;
      if (sh.start >= 19 && b < 12) b += 24;
      if (b <= a) b += 24;
      intervals.push([Math.max(sh.start, a), Math.min(sh.end, b)]);
    } else if (e.arrival) {
      let b = hval(e.arrival);
      if (Number.isFinite(b)) {
        if (sh.start >= 19 && b < 12) b += 24;
        intervals.push([sh.start, Math.min(sh.end, b)]);
      }
    }
  }
  return intervals.filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
}

function fhdHours(d) {
  const intervals = fhdIntervals(d);
  let total = 0, end = -Infinity;
  for (const [a, b] of intervals) {
    total += Math.max(0, b - Math.max(a, end));
    end = Math.max(end, b);
  }
  const sh = schedule(d);
  if (sh && sh.end > 24 && sh.shift !== 3) {
    const pauseStart = 24, pauseEnd = 24.5;
    let overlap = 0;
    for (const [a, b] of intervals) overlap += Math.max(0, Math.min(b, pauseEnd) - Math.max(a, pauseStart));
    total -= Math.min(0.5, overlap);
  }
  return Math.round(Math.max(0, total) * 100) / 100;
}

function fhdBalance() {
  return bankLedger().reduce((n, x) => n + x.hours, 0);
}

function applyDays(status, keys, details = {}) {
  const conflicts = keys.filter(k => dayEntries(k).length);
  if (conflicts.length) {
    return { ok: false, msg: 'Existem registos nos dias ' + conflicts.join(', ') + '. Edita-os individualmente ou limpa-os primeiro.' };
  }
  for (const k of keys) {
    const extraDetails = (status === 'Falta com retribuição' || status === 'Falta') ? details : {};
    const entry = status === 'Trabalho suplementar'
      ? {
          status: 'Trabalho suplementar',
          extraStart: details.extraStart || '23:00',
          duration: details.duration || '4',
          breakPunch: Boolean(details.breakPunch),
          payment: details.payment || 'Receber dinheiro'
        }
      : { status, ...extraDetails };
    state.days[k] = { entries: [entry] };
  }
  save();
  return { ok: true };
}

function regular(d, e, part="all") {
  const sh = schedule(d);
  if (!sh || rest(d)) return 0;
  const begin = sh.start;
  const jw = (e && e.status === 'Falta' && e.absenceFullMode === 'Jornada de trabalho') ? shiftJourneyWindow(d) : null;
  let n = 0;
  for (let t = begin; t < sh.end - 1e-8; t += 0.25) {
    const size = Math.min(0.25, sh.end - t), mid = t + size / 2, actual = new Date(d);
    if((part==="beforeMidnight"&&mid>=24)||(part==="afterMidnight"&&mid<24))continue;
    if (mid >= 24) actual.setDate(actual.getDate() + 1);
    const actualKey = key(actual), dayStatus = baseEntry(actualKey).status;
    const actualEntry=baseEntry(actualKey);
    // A falta por jornada pertence apenas à jornada iniciada no dia marcado.
    // Uma falta por dia civil atua somente nas horas desse dia civil.
    const civilMissing=actualEntry.status==='Falta'&&!isJourneyAbsence(actualEntry);
    if (rules?.holidays?.[actualKey] || civilMissing || !night(mid)) continue;
    if (jw && mid >= jw.start && mid < jw.end) continue;
    const paid = paidAbsenceWindow(d, e);
    if (paid && mid >= paid[0] && mid < paid[1]) continue;
    if (fhdIntervals(d).some(([a, b]) => mid >= a && mid < b)) continue;
    n += size;
  }
  if (sh.end > 24 && sh.shift !== 3) {
    const next = new Date(d);
    next.setDate(next.getDate() + 1);
    const pauseStart = Math.max(begin, 24), pauseEnd = Math.min(sh.end, 24.5);
    if (part !== 'beforeMidnight' && pauseEnd > pauseStart && !rules?.holidays?.[key(next)] && !(baseEntry(key(next)).status === 'Falta' && !isJourneyAbsence(baseEntry(key(next))))) {
      const paid = paidAbsenceWindow(d, e);
      let deducted = 0;
      for (let t = pauseStart; t < pauseEnd - 1e-8; t += 0.25) {
        const size = Math.min(0.25, pauseEnd - t), mid = t + size / 2;
        if (night(mid) && !(jw && mid >= jw.start && mid < jw.end) && !(paid && mid >= paid[0] && mid < paid[1]) && !fhdIntervals(d).some(([a, b]) => mid >= a && mid < b)) deducted += size;
      }
      n -= Math.min(n, deducted);
    }
  }
  return Math.max(0, Math.min(n, sh.night || 0));
}

function civilNightHours(d){
 const prev=new Date(d);prev.setDate(prev.getDate()-1);
 return Math.round((regular(d,baseEntry(key(d)),"beforeMidnight")+regular(prev,baseEntry(key(prev)),"afterMidnight"))*100)/100;
}
function supplement(d, e, rate) {
  if (e.status !== 'Trabalho suplementar') return { pay: 0, bank: 0, night: 0 };
  const start = hval(e.extraStart), duration = num(e.duration);
  if (!Number.isFinite(start) || duration <= 0 || duration > 24) return { pay: 0, bank: 0, night: 0 };
  const onRest = rest(d);
  let breakStart = Infinity, breakEnd = Infinity;
  if (onRest && e.breakPunch === true) {
    breakStart = +state.settings.shift >= 3 ? Math.max(0, duration - 0.5) : Math.max(0, (duration - 0.5) / 2);
    breakEnd = breakStart + 0.5;
  }
  let pay = 0, n = 0, worked = 0;
  for (let t = 0; t < duration - 1e-8; t += 0.25) {
    const size = Math.min(0.25, duration - t), mid = t + size / 2;
    if (mid >= breakStart && mid < breakEnd) continue;
    const elapsed = worked;
    const mult = onRest ? (+state.settings.shift >= 3 ? (elapsed < 1 ? 2.2 : 1.925) : 1.7) : (1.425 + (night(start + mid) ? 0.5 : 0));
    pay += size * mult * rate;
    worked += size;
    if (night(start + mid)) n += size;
  }
  return { pay: e.payment === 'Banco de horas' ? 0 : pay, bank: e.payment === 'Banco de horas' ? worked : 0, night: n };
}

function irsFor(gross) {
  const s=state.settings;
  const singleWithDependents=rules?.tax?.[0];
  const marriedSingleEarner=rules?.tax?.[1];
  if(!Array.isArray(singleWithDependents)||!Array.isArray(marriedSingleEarner))return 0;
  const marriedOne=+s.marital===1;
  const dependents=Math.max(0,Math.floor(num(s.depend)));
  // Fonte: Categoria A, Tabelas I, II e III, Continente 2026.
  // A tabela II usa os mesmos escalões da I; difere na dedução por dependente.
  const table=marriedOne?marriedSingleEarner:singleWithDependents;
  let row=table[0];
  for(const r of table)if(gross>=r[0])row=r;
  let rate=Number(row[2])||0;
  if(dependents>=3&&rate>0)rate=Math.max(0,rate-0.01);
  const deduction=row[3]===1?(Number(row[4])||0)*((Number(row[5])||0)-gross):(Number(row[5])||0);
  const perDependent=marriedOne?42.86:dependents>0&&+s.marital===0?34.29:21.43;
  return Math.round(Math.max(0,gross*rate-deduction-dependents*perDependent)*100)/100;
}

function effectiveTaxRateFor(gross) {
  if (!(gross > 0)) return 0;
  const raw = irsFor(gross);
  const adjusted = taxAfterYouth(raw, gross);
  return Math.max(0, Math.min(1, adjusted / gross));
}

function youthFactor() {
  if (state.settings.youth !== 'true') return 0;
  const year = +state.settings.youthYear;
  return year === 1 ? 1 : year <= 4 ? 0.75 : year <= 7 ? 0.5 : 0.25;
}

function taxAfterYouth(regularTax, gross) {
  if (state.settings.youth !== 'true') return regularTax;
  const fraction = youthFactor();
  const IAS2026 = 537.13, monthlyCap = 55 * IAS2026 / 14;
  return Math.max(0, regularTax * (1 - fraction * Math.min(1, monthlyCap / Math.max(1, gross))));
}

// Antigos salários base associados a meses de calendário (YYYY-MM).
state.previousSalaries = Array.isArray(state.previousSalaries) ? state.previousSalaries : [];

function normalizePreviousSalaries() {
  const seenMonths = new Set();
  const cleaned = [];
  for (const item of state.previousSalaries) {
    if (!item || typeof item !== 'object') continue;
    const baseVal = num(item.base);
    const shiftVal = VALID_SHIFTS.includes(+item.shift) ? +item.shift : 1;
    const senVal = Math.max(0, Math.min(4, Math.floor(num(item.seniority))));
    if (!(baseVal > 0)) continue;
    const rawMonths = Array.isArray(item.months) ? item.months : [];
    const validMonths = [];
    for (const ym of rawMonths) {
      if (typeof ym === 'string' && /^\d{4}-\d{2}$/.test(ym) && !seenMonths.has(ym)) {
        seenMonths.add(ym);
        validMonths.push(ym);
      }
    }
    validMonths.sort();
    if (validMonths.length) {
      const entry = {
        id: item.id || (String(Date.now()) + Math.random().toString(36).slice(2, 6)),
        base: String(baseVal),
        shift: String(shiftVal),
        seniority: String(senVal),
        months: validMonths
      };
      if (item.marital !== undefined && item.marital !== null && item.marital !== '') entry.marital = String(item.marital);
      if (item.depend !== undefined && item.depend !== null && item.depend !== '') entry.depend = String(item.depend);
      cleaned.push(entry);
    }
  }
  state.previousSalaries = cleaned;
}
normalizePreviousSalaries();

function currentSalaryProfile() {
  return {
    base: state.settings.base,
    shift: state.settings.shift,
    seniority: state.settings.seniority,
    marital: state.settings.marital,
    depend: state.settings.depend
  };
}

function previousSalaryForMonth(ym) {
  return state.previousSalaries.find(x => Array.isArray(x.months) && x.months.includes(ym)) || null;
}

function profileForCalendarMonth(ym) {
  const prev = previousSalaryForMonth(ym);
  if (prev) {
    return {
      base: prev.base,
      shift: prev.shift,
      seniority: prev.seniority,
      marital: prev.marital !== undefined ? prev.marital : state.settings.marital,
      depend: prev.depend !== undefined ? prev.depend : state.settings.depend
    };
  }
  return currentSalaryProfile();
}

function profileAt(day) {
  const d = typeof day === 'string' ? new Date(day + 'T12:00:00') : day;
  const ym = mk(d.getFullYear(), d.getMonth() + 1);
  return profileForCalendarMonth(ym);
}

function addPreviousSalary(base, shift, seniority, months, extraOpts = {}) {
  const baseVal = num(base), shiftVal = +shift, senVal = +seniority;
  if (!(baseVal > 0) || !VALID_SHIFTS.includes(shiftVal) || ![0, 1, 2, 3, 4].includes(senVal)) {
    return { ok: false, msg: 'Verifica o valor do salário base e as opções selecionadas.' };
  }
  const list = Array.isArray(months) ? [...new Set(months.filter(m => typeof m === 'string' && /^\d{4}-\d{2}$/.test(m)))].sort() : [];
  if (!list.length) return { ok: false, msg: 'Seleciona pelo menos um mês de calendário.' };
  const conflicts = [];
  for (const ym of list) {
    if (previousSalaryForMonth(ym)) conflicts.push(ym);
  }
  if (conflicts.length) {
    return { ok: false, msg: `Já existe um registo de base antigo para o(s) mês(es): ${conflicts.join(', ')}. Não é permitido criar mais do que um registo por mês.` };
  }
  const rec = {
    id: String(Date.now()) + Math.random().toString(36).slice(2, 6),
    base: String(baseVal),
    shift: String(shiftVal),
    seniority: String(senVal),
    months: list
  };
  if (extraOpts.marital !== undefined && extraOpts.marital !== '') rec.marital = String(extraOpts.marital);
  if (extraOpts.depend !== undefined && extraOpts.depend !== '') rec.depend = String(extraOpts.depend);
  state.previousSalaries.push(rec);
  save();
  return { ok: true };
}

function monthOptionList() {
  const now = new Date();
  const opts = [];
  for (let offset = 0; offset >= -11; offset--) {
    const d = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const ym = mk(d.getFullYear(), d.getMonth() + 1);
    const label = d.toLocaleDateString('pt-PT', { month: 'long', year: 'numeric' });
    const usedBy = previousSalaryForMonth(ym);
    opts.push({ ym, label, used: Boolean(usedBy) });
  }
  return opts;
}

function baseMonth(y, m, forcedShift = null) {
  const original = state.settings;
  try {
    const calMonthKey = `${y}-${String(m).padStart(2, '0')}`;
    const monthly = {
      ...profileForCalendarMonth(calMonthKey),
      ...(forcedShift !== null && VALID_SHIFTS.includes(+forcedShift) ? { shift: String(+forcedShift) } : {})
    };
    state.settings = { ...original, ...monthly };
    const base = num(monthly.base), seniority = num(monthly.seniority) * 42.81;
    let regularHours = 0, nightPay = 0, extra = 0, extraDays = 0, extraNight = 0, bank = 0, absence = 0, absenceHours = 0, scheduledHours = 0, shiftDed = 0, allWorkDays = 0, allWorkPay = 0, allMealExempt = 0, allMealTaxable = 0;
    const prevMonthDate = new Date(y, m - 2, 1);
    let prevHalfNightHours = 0, prevHalfNightPay = 0, currHalfNightHours = 0, currHalfNightPay = 0;
    const d = new Date(y, m - 2, 16), end = new Date(y, m - 1, 15);
    const monthlyShiftPay = +monthly.shift === 0 ? 0 : (base + seniority) * 0.1;
    const premium = +monthly.shift === 4 ? 125 : 0;

    for (; d <= end; d.setDate(d.getDate() + 1)) {
      const p = {
        ...profileAt(d),
        ...(forcedShift !== null && VALID_SHIFTS.includes(+forcedShift) ? { shift: String(+forcedShift) } : {})
      };
      state.settings = { ...original, ...p };
      const div = shiftDivisor(p.shift);
      const rate = (num(p.base) + num(p.seniority) * 42.81) * 12 / (div * 52);
      const k = key(d), e = baseEntry(k), sh = schedule(d), nh = regular(d, e);
      const dayNightPay = nh * rate * 0.5;
      regularHours += nh;
      nightPay += dayNightPay;
      if (d.getFullYear() === prevMonthDate.getFullYear() && d.getMonth() === prevMonthDate.getMonth()) {
        prevHalfNightHours += nh;
        prevHalfNightPay += dayNightPay;
      } else {
        currHalfNightHours += nh;
        currHalfNightPay += dayNightPay;
      }
      const meal = mealAllowanceOnDate(d, e);
      allWorkDays += meal.days;
      allWorkPay += meal.pay;
      allMealExempt += meal.exemptPay;
      allMealTaxable += meal.taxablePay;
      const prev = new Date(d);
      prev.setDate(prev.getDate() - 1);
      const prior = schedule(prev);
      const todayScheduled = sh ? Math.max(0, Math.min(24, sh.end) - Math.max(0, sh.start) - (sh.breakHours || 0)) : 0;
      const yesterdayAfterMidnight = prior ? Math.max(0, Math.min(48, prior.end) - Math.max(24, prior.start)) : 0;
      const breakHours = prior && prior.end > 24 && prior.shift !== 3 ? Math.min(0.5, yesterdayAfterMidnight) : 0;
      if (!rules?.holidays?.[k]) scheduledHours += todayScheduled + yesterdayAfterMidnight - breakHours;
      const missing = absenceHoursOnDate(d);
      if (missing > 0) {
        absenceHours += missing;
        absence += missing * rate;
      }
      const daySupplements = supplements(k);
      if (daySupplements.length) extraDays += 1;
      for (const entry of daySupplements) {
        const x = supplement(d, entry, rate);
        extra += x.pay;
        extraNight += x.night;
        bank += x.bank;
      }
    }
    state.settings = { ...original, ...monthly };
    const mealEnabled = original.mealAllowance === 'true';
    const mealDayMode = original.mealAllowanceDays || 'all';
    const fixedMealDays = ['1', '2', '3', '4'].includes(mealDayMode) ? Number(mealDayMode) : null;
    const mealDays = mealEnabled ? (fixedMealDays !== null ? fixedMealDays : allWorkDays) : 0;
    const mealPay = mealEnabled ? Math.round((fixedMealDays !== null ? fixedMealDays * MEAL_ALLOWANCE_PER_DAY : allWorkPay) * 100) / 100 : 0;
    const mealExemptPay = mealEnabled ? Math.round((fixedMealDays !== null ? fixedMealDays * MEAL_EXEMPT_PER_DAY : allMealExempt) * 100) / 100 : 0;
    const mealTaxablePay = mealEnabled ? Math.round((mealPay - mealExemptPay) * 100) / 100 : 0;
    shiftDed = Math.round(absence * 0.10 * 100) / 100;
    const suggestions = Math.max(0, Math.min(5, num(state.suggestions[mk(y, m)]))), suggestionPay = suggestions * 30;
    const gross = Math.max(0, base + seniority + monthlyShiftPay + premium + mealPay + nightPay + extra + suggestionPay - absence - shiftDed);
    return {
      base,
      seniority,
      shiftPay: monthlyShiftPay,
      premium,
      mealDays,
      mealPay,
      mealExemptPay,
      mealTaxablePay,
      regularHours,
      extraNight,
      nightPay,
      prevHalfNightHours,
      prevHalfNightPay,
      currHalfNightHours,
      currHalfNightPay,
      extra,
      extraDays,
      bank,
      absenceHours,
      absence,
      shiftDed,
      suggestions,
      suggestionPay,
      gross
    };
  } finally {
    state.settings = original;
  }
}

function calc(y = month.getFullYear(), m = month.getMonth() + 1, forcedShift = null) {
  const original = state.settings;
  const calMonthKey = `${y}-${String(m).padStart(2, '0')}`;
  const monthly = {
    ...profileForCalendarMonth(calMonthKey),
    ...(forcedShift !== null && VALID_SHIFTS.includes(+forcedShift) ? { shift: String(+forcedShift) } : {})
  };
  state.settings = { ...original, ...monthly };
  try {
    const c = baseMonth(y, m, forcedShift);
    let subsidy = 0;
    if (m === 7 || m === 11) {
      let total = 0;
      for (let i = 1; i <= 3; i++) {
        const d = new Date(y, m - 1 - i, 1);
        total += baseMonth(d.getFullYear(), d.getMonth() + 1, forcedShift).gross;
      }
      subsidy = total / 3;
    }
    const gross = c.gross + subsidy;
    const ss = Math.round(gross * 0.11 * 100) / 100;

    // Separa o IRS das horas noturnas entre a metade do mês anterior (16-fim) e a metade do mês atual (1-15).
    const prevDate = new Date(y, m - 2, 1);
    const prevY = prevDate.getFullYear(), prevM = prevDate.getMonth() + 1;
    const prevBase = baseMonth(prevY, prevM, forcedShift);
    const prevMonthlyProfile = {
      ...profileForCalendarMonth(`${prevY}-${String(prevM).padStart(2, '0')}`),
      ...(forcedShift !== null && VALID_SHIFTS.includes(+forcedShift) ? { shift: String(+forcedShift) } : {})
    };

    state.settings = { ...original, ...prevMonthlyProfile };
    const prevRate = effectiveTaxRateFor(prevBase.gross);

    state.settings = { ...original, ...monthly };
    const currGrossWithoutPrevNight = Math.max(0, c.gross - c.prevHalfNightPay);
    const currRate = effectiveTaxRateFor(currGrossWithoutPrevNight);

    const prevNightIrs = Math.round(c.prevHalfNightPay * prevRate * 100) / 100;
    const currNightIrs = Math.round(c.currHalfNightPay * currRate * 100) / 100;
    const nightIrs = Math.round((prevNightIrs + currNightIrs) * 100) / 100;

    // Subsídio de alimentação: apenas os 2,35 €/dia (mealTaxablePay) entram na base sujeita a IRS; os 6,15 €/dia (mealExemptPay) são isentos.
    const nonNightGross = Math.max(0, c.gross - c.nightPay - c.mealExemptPay);
    const baseNonNightIrs = taxAfterYouth(irsFor(nonNightGross), nonNightGross);
    const subsidyIrs = subsidy > 0 ? taxAfterYouth(irsFor(subsidy), subsidy) : 0;
    const irs = Math.round((baseNonNightIrs + nightIrs + subsidyIrs) * 100) / 100;

    return {
      ...c,
      subsidy,
      gross,
      ss,
      irs,
      prevNightIrs,
      currNightIrs,
      prevNightRatePct: Math.round(prevRate * 1000) / 10,
      currNightRatePct: Math.round(currRate * 1000) / 10,
      net: gross - ss - irs
    };
  } finally {
    state.settings = original;
  }
}

const row = (a, b) => `<div class="row"><span>${a}</span><strong>${b}</strong></div>`;
const monthBar = () => `<div class="month"><button data-move="-1">‹</button><b>${month.toLocaleDateString('pt-PT', { month: 'long', year: 'numeric' })}</b><button data-move="1">›</button></div>`;

// Obtém o logótipo real utilizado pela aplicação no DOM (ou recurso local logo.png/logo.svg), com fallback seguro.
function appLogoMarkup(sizePx = 24, extraStyle = '') {
  const header = document.querySelector('header');
  const existingImg = header?.querySelector('img') || document.querySelector('#appLogo img, .logo img, [data-logo] img');
  if (existingImg && existingImg.getAttribute('src')) {
    return `<img src="${escapeHtml(existingImg.getAttribute('src'))}" alt="Logótipo Meu Salário" style="width:${sizePx}px;height:${sizePx}px;object-fit:contain;border-radius:6px;flex-shrink:0;${extraStyle}">`;
  }
  const existingSvg = header?.querySelector('svg') || document.querySelector('#appLogo svg, .logo svg, [data-logo] svg');
  if (existingSvg) {
    const clone = existingSvg.cloneNode(true);
    clone.setAttribute('width', String(sizePx));
    clone.setAttribute('height', String(sizePx));
    clone.style.cssText = `width:${sizePx}px;height:${sizePx}px;flex-shrink:0;${extraStyle}`;
    return `<span style="display:inline-flex;align-items:center;justify-content:center;width:${sizePx}px;height:${sizePx}px;flex-shrink:0">${clone.outerHTML}</span>`;
  }
  return `<img src="logo.png" alt="Logótipo Meu Salário" onerror="this.onerror=null;this.replaceWith(Object.assign(document.createElement('span'),{textContent:'💶',style:'font-size:${sizePx}px;line-height:1'}))" style="width:${sizePx}px;height:${sizePx}px;object-fit:contain;border-radius:6px;flex-shrink:0;${extraStyle}">`;
}

// Mini popup temporário na parte inferior com o logótipo da app e aviso "Link copiado".
function showLinkCopiedToast() {
  if (!document.getElementById('ms-copy-toast-style')) {
    const st = document.createElement('style');
    st.id = 'ms-copy-toast-style';
    st.textContent = `
      @keyframes msCopyToastIn {
        0% { transform: translate(-50%, 18px); opacity: 0; }
        100% { transform: translate(-50%, 0); opacity: 1; }
      }
      @keyframes msCopyToastOut {
        0% { transform: translate(-50%, 0); opacity: 1; }
        100% { transform: translate(-50%, 14px); opacity: 0; }
      }
    `;
    document.head.appendChild(st);
  }

  if (copyToastTimer) {
    clearTimeout(copyToastTimer);
    copyToastTimer = null;
  }

  let toast = document.getElementById('ms-copy-link-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'ms-copy-link-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    document.body.appendChild(toast);
  }

  toast.style.cssText = `
    position:fixed;
    left:50%;
    bottom:22px;
    transform:translate(-50%, 0);
    z-index:1200;
    display:inline-flex;
    align-items:center;
    gap:10px;
    padding:10px 16px;
    border-radius:999px;
    background:var(--card,#172536);
    color:var(--ink,#e8f0fb);
    border:1px solid var(--line,#30445b);
    box-shadow:0 10px 28px rgba(0,0,0,.28);
    font-size:13.5px;
    font-weight:700;
    pointer-events:none;
    user-select:none;
    white-space:nowrap;
    animation:msCopyToastIn 0.22s ease-out forwards;
  `;
  toast.innerHTML = `${appLogoMarkup(22)}<span>Link copiado</span>`;

  copyToastTimer = setTimeout(() => {
    const el = document.getElementById('ms-copy-link-toast');
    if (!el) return;
    el.style.animation = 'msCopyToastOut 0.25s ease-in forwards';
    setTimeout(() => el.remove(), 260);
  }, 2200);
}

// Menu de navegação aberto ao clicar no logótipo em cima à esquerda / centro
const APP_PAGES = new Set(['raise','home', 'calendar', 'salary', 'compare', 'bank', 'vacations', 'simulator', 'annual', 'feedback', 'settings', 'about', 'share', 'install']);
function goPage(next) {
  if (!APP_PAGES.has(next)) return;
  if (tab !== next) {
    tab = next;
    history.pushState({ msPage: next }, '', '#' + next);
  }
  render();
  window.scrollTo(0, 0);
}
window.addEventListener('popstate', e => {
  tab = APP_PAGES.has(e.state?.msPage) ? e.state.msPage : 'home';
  document.getElementById('ms-logo-menu')?.remove();
  render();
});
if (!history.state?.msPage) history.replaceState({ msPage: 'home' }, '', '#home');
const APP_LINK = 'https://gundes.github.io';

async function copyLink() {
  let copied = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(APP_LINK);
      copied = true;
    }
  } catch {}
  if (!copied) {
    try {
      const ta = document.createElement('textarea');
      ta.value = APP_LINK;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      document.body.appendChild(ta);
      ta.select();
      copied = document.execCommand('copy');
      ta.remove();
    } catch {}
  }
  if (!copied) {
    prompt('Copia o link:', APP_LINK);
  }
  showLinkCopiedToast();
}

async function shareNative() {
  if (navigator.share) {
    try {
      await navigator.share({ title: 'Meu Salário', url: APP_LINK });
    } catch (e) {
      if (e.name !== 'AbortError') console.warn(e);
    }
  } else {
    await copyLink();
  }
}

function installView(){
 const standalone=window.matchMedia?.('(display-mode: standalone)').matches||navigator.standalone===true;
 return `<h1>Instalar aplicação</h1><div class="card"><h2>📲 Meu Salário no dispositivo</h2>${standalone?'<p>A aplicação já está instalada neste dispositivo.</p>':`<p>Instala a aplicação para aceder diretamente pelo ecrã principal.</p><button type="button" id="installPageButton" class="primary">Instalar aplicação</button><h3>iPhone / iPad</h3><p>No Safari, toca em Partilhar e escolhe <b>Adicionar ao ecrã principal</b>.</p><h3>Android</h3><p>No Chrome, abre o menu ⋮ e escolhe <b>Instalar aplicação</b> ou <b>Adicionar ao ecrã principal</b>.</p>`}</div>`;
}
function shareView() {
  const message = encodeURIComponent('Experimenta o Meu Salário: ' + APP_LINK);
  const tile = (icon, title, subtitle, id, href) => href
    ? `<a href="${href}" target="_blank" rel="noopener noreferrer" style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;text-align:center;min-height:108px;padding:13px 7px;border:1px solid var(--line,#dce5ee);border-radius:16px;background:var(--card,#fff);color:var(--ink,#243448);text-decoration:none"><span style="font-size:29px">${icon}</span><strong>${title}</strong><small style="opacity:.7">${subtitle}</small></a>`
    : `<button type="button" id="${id}" style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;min-height:108px;padding:13px 7px;border:1px solid var(--line,#dce5ee);border-radius:16px;background:var(--card,#fff);color:var(--ink,#243448);cursor:pointer"><span style="font-size:29px">${icon}</span><strong>${title}</strong><small style="opacity:.7">${subtitle}</small></button>`;
  return `<h1>Partilhar aplicação</h1><div class="card" style="text-align:center"><div style="font-size:40px">🔗</div><h2>Partilha o Meu Salário</h2><p class="muted">Escolhe como queres enviar a aplicação.</p><div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:18px 0 6px">
  ${tile('💬', 'WhatsApp', 'Enviar mensagem', null, 'https://wa.me/?text=' + message)}
  ${tile('✉️', 'SMS', 'Mensagem de texto', null, 'sms:?body=' + message)}
  ${tile('📋', 'Copiar link', 'Guardar endereço', 'copyLink')}
  ${tile('📲', 'Mais opções', 'Partilha do telemóvel', 'shareNative')}
  </div></div>`;
}

let installPromptEvent = null, installAsked = false;

window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  installPromptEvent = e;
  if (installAsked || window.matchMedia?.('(display-mode: standalone)').matches) return;
  installAsked = true;
  setTimeout(() => {
    if (!installPromptEvent) return;
    const box = document.createElement('div');
    box.id = 'ms-install';
    box.className = 'modal';
    box.innerHTML = '<div class="sheet"><h2>Instalar Meu Salário?</h2><button id="ms-install-yes" class="primary">Instalar</button><button id="ms-install-no" class="secondary">Agora não</button></div>';
    document.body.appendChild(box);
    box.querySelector('#ms-install-no').onclick = () => box.remove();
    box.querySelector('#ms-install-yes').onclick = async () => {
      box.remove();
      const promptEvent = installPromptEvent;
      installPromptEvent = null;
      if (promptEvent) {
        await promptEvent.prompt();
      }
    };
  }, 1000);
});

window.addEventListener('appinstalled', () => {
  installPromptEvent = null;
  document.getElementById('ms-install')?.remove();
});

function openMainMenu() {
  const existing = document.getElementById('ms-logo-menu');
  if (existing) {
    existing.remove();
    return;
  }

  const menuItems = [
    ['home', '🏠', 'Início'],
    ['calendar', '📅', 'Calendário'],
    ['salary', '💶', 'Salário'],
    ['compare', '⚖️', 'Comparar turnos'],
    ['bank', '🏦', 'Banco de horas'],
    ['vacations', '🏖️', 'Férias'],
    ['simulator', '⏱️', 'Simulador de suplementar'], ['raise','💶','Simulador de aumento salarial'],
    ['annual', '📊', 'Rendimento anual'],
    ['feedback', '💡', 'Sugestões para a app'],
    ['settings', '⚙️', 'Definições'],
    ['about', 'ℹ️', 'Acerca da aplicação'],
    ['share', '📤', 'Partilhar aplicação'], ['install', '📲', 'Instalar aplicação']
  ];

  const overlay = document.createElement('div');
  overlay.id = 'ms-logo-menu';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(10,20,35,.48);z-index:1100;display:flex;justify-content:flex-start;backdrop-filter:blur(2px)';
  overlay.innerHTML = `
    <div role="dialog" aria-modal="true" aria-label="Menu principal" style="width:min(300px,84vw);height:100%;background:var(--card,#fff);color:var(--ink,#1a3149);display:flex;flex-direction:column;box-shadow:6px 0 28px rgba(0,0,0,.22);overflow-y:auto">
      <div style="display:flex;align-items:center;justify-content:space-between;padding:18px 16px;background:var(--primary,#123d70);color:#fff">
        <div style="display:flex;align-items:center;gap:10px">
          ${appLogoMarkup(26)}
          <div>
            <strong style="display:block;font-size:16px">Meu Salário</strong>
            <small style="opacity:.82;font-size:11px">Menu de navegação</small>
          </div>
        </div>
        <button type="button" id="closeLogoMenu" aria-label="Fechar menu" style="border:0;background:rgba(255,255,255,.15);color:#fff;width:32px;height:32px;border-radius:10px;font-size:16px;cursor:pointer">✕</button>
      </div>
      <div style="padding:10px;display:flex;flex-direction:column;gap:4px">
        ${menuItems.map(([id, icon, label]) => {
          const active = tab === id;
          return `<button type="button" data-menu-tab="${id}" style="display:flex;align-items:center;gap:12px;width:100%;text-align:left;padding:12px 14px;border:0;border-radius:12px;font-size:14px;font-weight:${active ? '700' : '600'};cursor:pointer;background:${active ? 'var(--primary,#123d70)' : 'transparent'};color:${active ? '#fff' : 'var(--ink,#1a3149)'}">
            <span style="font-size:18px;width:24px;text-align:center">${icon}</span>
            <span>${label}</span>
          </button>`;
        }).join('')}
      </div>
    </div>`;

  document.body.appendChild(overlay);
  overlay.onclick = ev => { if (ev.target === overlay) overlay.remove(); };
  const closeBtn = overlay.querySelector('#closeLogoMenu');
  if (closeBtn) closeBtn.onclick = () => overlay.remove();

  overlay.querySelectorAll('[data-menu-tab]').forEach(btn => {
    btn.onclick = () => {
      overlay.remove();
      goPage(btn.dataset.menuTab);
    };
  });
}

function bindHeaderLogoMenu() {
  const h = document.querySelector('header');
  if (!h) return;
  h.style.cssText += ';display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:10px';

  let menu = h.querySelector('#ms-visible-menu');
  if (!menu) {
    menu = document.createElement('button');
    menu.id = 'ms-visible-menu';
    menu.type = 'button';
    h.prepend(menu);
  }
  menu.textContent = '☰ Menu';
  menu.setAttribute('aria-label', 'Abrir menu principal');
  menu.style.cssText = 'grid-column:1;justify-self:start;flex-shrink:0;padding:10px 14px;border:1px solid #ffffff55;border-radius:11px;background:#ffffff22;color:white;font-size:15px;font-weight:700;cursor:pointer';
  menu.onclick = openMainMenu;

  let logoWrap = h.querySelector('#ms-header-logo');
  if (!logoWrap) {
    logoWrap = document.createElement('div');
    logoWrap.id = 'ms-header-logo';
    h.appendChild(logoWrap);
  }
  logoWrap.style.cssText = 'grid-column:2;justify-self:center;display:flex;align-items:center;justify-content:center;cursor:pointer';
  logoWrap.innerHTML = appLogoMarkup(30);
  logoWrap.onclick = openMainMenu;

  let credit = h.querySelector('#ms-header-credit');
  if (!credit) {
    credit = document.createElement('span');
    credit.id = 'ms-header-credit';
    h.appendChild(credit);
  }
  credit.textContent = 'Powered by Helder';
  credit.style.cssText = 'grid-column:3;justify-self:end;display:block;text-align:right;color:white;font-size:12px;font-weight:600';

  for (const el of [...h.children]) {
    if (el !== menu && el !== logoWrap && el !== credit) el.style.display = 'none';
  }
}

function nightHoursByHalf(y = month.getFullYear(), m = month.getMonth() + 1) {
  const original = state.settings, prev = new Date(y, m - 2, 1);
  let first = 0, second = 0;
  try {
    for (let d = new Date(y, m - 2, 16), last = new Date(y, m - 1, 15); d <= last; d.setDate(d.getDate() + 1)) {
      state.settings = { ...original, ...profileAt(d) };
      const div = shiftDivisor(state.settings.shift);
      const rate = (num(state.settings.base) + num(state.settings.seniority) * 42.81) * 12 / (div * 52);
      let h = regular(d, baseEntry(key(d)));
      for (const e of supplements(key(d))) h += supplement(d, e, rate).night;
      if (d.getFullYear() === prev.getFullYear() && d.getMonth() === prev.getMonth()) first += h;
      else second += h;
    }
  } finally {
    state.settings = original;
  }
  return { first, second, total: first + second };
}

function home() {
  const c = calc();
  const vac = vacationStats(month.getFullYear());
  const bankSaldo = fhdBalance();
  const badges = [];
  if (month.getMonth() === 6) badges.push('Inclui Subsídio de férias');
  if (month.getMonth() === 10) badges.push('Inclui Subsídio de Natal');
  const activeBase = num(profileForCalendarMonth(mk(month.getFullYear(), month.getMonth() + 1)).base);
  const showBasePrompt = Math.abs(activeBase - 1000) < 1e-6;

  return `${monthBar()}
  <div class="card hero" data-tab="salary" role="button" tabindex="0" title="Ver detalhes do salário" style="cursor:pointer">
    <div class="muted">SALÁRIO LÍQUIDO</div>
    <div class="big">${eur(c.net)}</div>
    ${row('Bruto', eur(c.gross))}
    ${row('Descontos', eur(c.ss + c.irs))}
    ${badges.length ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">${badges.map(b => `<span style="background:rgba(255,255,255,.18);color:#fff;padding:3px 9px;border-radius:999px;font-size:11px;font-weight:600">${escapeHtml(b)}</span>`).join('')}</div>` : ''}
  </div>
  ${showBasePrompt ? `<button type="button" class="secondary" data-tab="settings" style="width:100%;margin:8px 0 10px;padding:11px 14px;font-weight:700;border-radius:12px">Clique aqui para alterar o seu base!</button>` : ''}
  <div class="grid">
    <div class="card">
      <span class="muted">🌙 Noturnas totais</span>
      <div class="metric">${(c.regularHours + c.extraNight).toFixed(2)} h</div>
      ${(() => {
        const n = nightHoursByHalf(), p = new Date(month.getFullYear(), month.getMonth(), 0);
        return `<div style="margin-top:9px;font-size:12px;line-height:1.7"><div>16–${String(p.getDate()).padStart(2, '0')}/${String(p.getMonth() + 1).padStart(2, '0')}: <b>${n.first.toFixed(2)} h</b></div><div>01–15/${String(month.getMonth() + 1).padStart(2, '0')}: <b>${n.second.toFixed(2)} h</b></div></div>`;
      })()}
    </div>
    <div class="card">
      <span class="muted">⏱ Suplementar</span>
      <div class="metric">${eur(c.extra)}</div>
    </div>
  </div>
  <div class="card">
    <b>Período de cálculo</b>
    <p>16 do mês anterior a 15 deste mês</p>
    ${state.settings.mealAllowance === 'true' && (c.mealPay > 0 || c.mealDays > 0) ? row('Subsídio alimentação (' + c.mealDays.toFixed(2).replace(/\.00$/, '') + ' d)', eur(c.mealPay)) : ''}
    ${row('Saldo banco de horas', bankSaldo.toFixed(2) + ' h')}
    ${row('Férias disponíveis (' + month.getFullYear() + ')', vac.left + ' dias')}
    ${c.suggestionPay > 0 ? row('Sugestões', eur(c.suggestionPay)) : ''}
    ${row('Regime / Turno', shiftLabel(state.settings.shift))}
  </div>
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px">
    <button class="primary" data-tab="calendar" style="margin:0">📅 Calendário</button>
    <button class="secondary ms-modern-blue-btn" data-tab="simulator" style="margin:0;font-weight:700">⏱️ Simular extra</button>
  </div>`;
}

function fmtSignedEur(val) {
  if (Math.abs(val) < 0.005) return '0,00 €';
  return (val > 0 ? '+' : '-') + eur(Math.abs(val));
}

function compareShiftsView() {
  const y = month.getFullYear(), m = month.getMonth() + 1;
  const sA = VALID_SHIFTS.includes(+compareShiftA) ? String(+compareShiftA) : state.settings.shift;
  const sB = VALID_SHIFTS.includes(+compareShiftB) ? String(+compareShiftB) : (sA === '3' ? '1' : '3');
  compareShiftA = sA;
  compareShiftB = sB;

  const a = calc(y, m, sA);
  const b = calc(y, m, sB);
  const netDiff = b.net - a.net;
  const grossDiff = b.gross - a.gross;
  const nightDiff = b.nightPay - a.nightPay;
  const shiftPayDiff = (b.shiftPay + b.premium) - (a.shiftPay + a.premium);
  const taxDiff = (b.ss + b.irs) - (a.ss + a.irs);

  const optsHtml = selectedVal => SHIFT_OPTIONS
    .map(o => `<option value="${o.value}" ${String(selectedVal) === o.value ? 'selected' : ''}>${o.label}</option>`)
    .join('');

  const detailRows = [
    ['Turno / Divisor', `${shiftLabel(sA)} (${shiftDivisor(sA)}h)`, `${shiftLabel(sB)} (${shiftDivisor(sB)}h)`, '—'],
    ['Salário base + Diut.', eur(a.base + a.seniority), eur(b.base + b.seniority), fmtSignedEur((b.base + b.seniority) - (a.base + a.seniority))],
    ['Subs. turno + Prémio', eur(a.shiftPay + a.premium), eur(b.shiftPay + b.premium), fmtSignedEur(shiftPayDiff)],
    ['Horas noturnas', `${(a.regularHours + a.extraNight).toFixed(2)} h`, `${(b.regularHours + b.extraNight).toFixed(2)} h`, `${((b.regularHours + b.extraNight) - (a.regularHours + a.extraNight) >= 0 ? '+' : '')}${((b.regularHours + b.extraNight) - (a.regularHours + a.extraNight)).toFixed(2)} h`],
    ['Valor noturnas', eur(a.nightPay), eur(b.nightPay), fmtSignedEur(nightDiff)],
    ['Trabalho suplementar', eur(a.extra), eur(b.extra), fmtSignedEur(b.extra - a.extra)],
    ['Subsídio alimentação', eur(a.mealPay), eur(b.mealPay), fmtSignedEur(b.mealPay - a.mealPay)],
    ['Subsídio (Férias/Natal)', eur(a.subsidy), eur(b.subsidy), fmtSignedEur(b.subsidy - a.subsidy)],
    ['Faltas + Aj. turno', `-${eur(a.absence + a.shiftDed)}`, `-${eur(b.absence + b.shiftDed)}`, fmtSignedEur((a.absence + a.shiftDed) - (b.absence + b.shiftDed))],
    ['Total Bruto', eur(a.gross), eur(b.gross), fmtSignedEur(grossDiff)],
    ['Segurança Social (11%)', eur(a.ss), eur(b.ss), fmtSignedEur(b.ss - a.ss)],
    ['Retenção IRS', eur(a.irs), eur(b.irs), fmtSignedEur(b.irs - a.irs)],
    ['Total Descontos', eur(a.ss + a.irs), eur(b.ss + b.irs), fmtSignedEur(taxDiff)],
    ['Salário Líquido', eur(a.net), eur(b.net), fmtSignedEur(netDiff)]
  ];

  return `${monthBar()}<h1>Comparar turnos</h1>
  <div class="card">
    <p class="muted" style="margin-top:0">Mantém o teu salário, configurações e ocorrências deste mês, comparando apenas os dois turnos escolhidos.</p>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
      <div>
        <label for="compareShiftA">Turno A (base)</label>
        <select id="compareShiftA">${optsHtml(sA)}</select>
      </div>
      <div>
        <label for="compareShiftB">Turno B (comparar)</label>
        <select id="compareShiftB">${optsHtml(sB)}</select>
      </div>
    </div>
  </div>
  <div class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
      <div>
        <div class="muted" style="font-size:12px">DIFERENÇA LÍQUIDA (${shiftLabel(sB)} vs ${shiftLabel(sA)})</div>
        <div style="font-size:26px;font-weight:800;color:${netDiff >= 0 ? '#0f6b4e' : '#a52720'}">${fmtSignedEur(netDiff)}</div>
      </div>
      <div style="text-align:right;font-size:13px;line-height:1.6">
        <div><b>${shiftLabel(sA)}:</b> ${eur(a.net)}</div>
        <div><b>${shiftLabel(sB)}:</b> ${eur(b.net)}</div>
      </div>
    </div>
    <div style="margin-top:12px;border-top:1px solid var(--line);padding-top:8px">
      ${row('Diferença no bruto', fmtSignedEur(grossDiff))}
      ${row('Diferença subs. turno / prémio', fmtSignedEur(shiftPayDiff))}
      ${row('Diferença horas noturnas', `${((b.regularHours + b.extraNight) - (a.regularHours + a.extraNight) >= 0 ? '+' : '')}${((b.regularHours + b.extraNight) - (a.regularHours + a.extraNight)).toFixed(2)} h (${fmtSignedEur(nightDiff)})`)}
      ${row('Diferença nos descontos', fmtSignedEur(taxDiff))}
    </div>
    <button type="button" id="toggleCompareDetails" class="secondary" style="width:100%;margin-top:12px;font-weight:700">${compareDetailsOpen ? '− Ocultar mais detalhes' : '+ Mais detalhes'}</button>
  </div>
  ${compareDetailsOpen ? `<div class="card">
    <h2>Comparação detalhada</h2>
    <div style="overflow-x:auto">
      <table style="width:100%;border-collapse:collapse;font-size:12.5px">
        <thead>
          <tr style="border-bottom:2px solid var(--line);text-align:left">
            <th style="padding:8px 4px">Rubrica</th>
            <th style="padding:8px 4px;text-align:right">${escapeHtml(shiftLabel(sA))}</th>
            <th style="padding:8px 4px;text-align:right">${escapeHtml(shiftLabel(sB))}</th>
            <th style="padding:8px 4px;text-align:right">Dif.</th>
          </tr>
        </thead>
        <tbody>
          ${detailRows.map(([label, vA, vB, diff]) => `<tr style="border-bottom:1px solid var(--line)">
            <td style="padding:8px 4px"><b>${escapeHtml(label)}</b></td>
            <td style="padding:8px 4px;text-align:right;white-space:nowrap">${escapeHtml(vA)}</td>
            <td style="padding:8px 4px;text-align:right;white-space:nowrap">${escapeHtml(vB)}</td>
            <td style="padding:8px 4px;text-align:right;white-space:nowrap;font-weight:700">${escapeHtml(diff)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
  </div>` : ''}`;
}

function dailyDetails() {
  const y = month.getFullYear(), m = month.getMonth() + 1, s = state.settings, div = shiftDivisor(s.shift);
  const rate = (num(s.base) + num(s.seniority) * 42.81) * 12 / (div * 52), rows = [];
  const d = new Date(y, m - 2, 16), end = new Date(y, m - 1, 15);
  for (; d <= end; d.setDate(d.getDate() + 1)) {
    const k = key(d), entry = baseEntry(k), nh = civilNightHours(d), meal = mealAllowanceOnDate(d, entry);
    let extra = 0, extraNight = 0, bank = 0;
    for (const e of supplements(k)) {
      const x = supplement(d, e, rate);
      extra += x.pay;
      extraNight += x.night;
      bank += x.bank;
    }
    const absence = absenceHoursOnDate(d);
    const paid = entry.status === 'Falta com retribuição';
    if (nh || extra || extraNight || bank || absence || paid || meal.pay || entry.status === 'FHD' || entry.status === 'Férias') {
      const label = d.toLocaleDateString('pt-PT', { day: '2-digit', month: '2-digit' });
      const lines = [
        `Noturnas regulares: ${nh.toFixed(2)} h (${eur(nh * rate * 0.5)})`,
        `Noturnas suplementares: ${extraNight.toFixed(2)} h`,
        `Suplementar pago: ${eur(extra)}`,
        `Banco de horas: ${bank.toFixed(2)} h`
      ];
      if (meal.pay) lines.push(`Subsídio de alimentação: ${eur(meal.pay)} (${meal.days.toFixed(2).replace(/\.00$/, '')} dia · isento ${eur(meal.exemptPay)} / sujeito IRS ${eur(meal.taxablePay)})`);
      if (absence) lines.push(`Falta: ${absence.toFixed(2)} h (−${eur(absence * rate)} de base)`);
      if (paid) lines.push('Falta com retribuição: mantém base, sem suplemento noturno nas horas de ausência');
      if (entry.status === 'FHD') lines.push('FHD: ' + (entry.fhdStart && entry.fhdEnd ? `${entry.fhdStart}–${entry.fhdEnd}` : 'entrada ' + (entry.arrival || '?')));
      if (entry.status === 'Férias') lines.push('Férias: dia completo');
      rows.push(`<details style="border-bottom:1px solid #dde5ee;padding:10px 0"><summary style="cursor:pointer;font-weight:650">${label} · ${nh.toFixed(2)} h noturnas · ${eur(extra)} extras</summary><div style="padding:10px 0;line-height:1.8;font-size:13px">${lines.join('<br>')}</div></details>`);
    }
  }
  return `<div class="card"><h2>Detalhe diário dos cálculos</h2><p>Jornadas de 16 do mês anterior a 15 deste mês. Toca num dia para ver os valores.</p><p>Valor hora: ${eur(rate)} · Suplemento noturno: 50%</p>${rows.join('') || '<p>Sem ocorrências ou horas noturnas neste período.</p>'}</div>`;
}

function salary() {
  const y = month.getFullYear(), m = month.getMonth() + 1;
  const c = calc(y, m);
  const prevRef = new Date(y, m - 2, 1);
  const prevEnd = new Date(y, m - 1, 0).getDate();
  const mmCurr = String(m).padStart(2, '0');
  const mmPrev = String(prevRef.getMonth() + 1).padStart(2, '0');
  const hasMeal = state.settings.mealAllowance === 'true' && (c.mealPay > 0 || c.mealDays > 0);

  return `${monthBar()}<h1>Detalhes do vencimento</h1>
  <div class="card">
    ${row('Salário base', eur(c.base))}
    ${c.seniority > 0 ? row('Diuturnidades', eur(c.seniority)) : ''}
    ${row('Subsídio de turno', +state.settings.shift === 0 ? 'Não aplicável (0,00 €)' : eur(c.shiftPay))}
    ${hasMeal ? row('Subsídio de alimentação (' + c.mealDays.toFixed(2).replace(/\.00$/, '') + ' d)', eur(c.mealPay)) : ''}
    ${hasMeal ? row('↳ Isento IRS (6,15 €/d) / Sujeito IRS (2,35 €/d)', `${eur(c.mealExemptPay)} / ${eur(c.mealTaxablePay)}`) : ''}
    ${row('Noturnas regulares (' + c.regularHours.toFixed(2) + ' h)', eur(c.nightPay))}
    ${row(`Noturnas 16–${prevEnd}/${mmPrev} (${c.prevHalfNightHours.toFixed(2)} h)`, eur(c.prevHalfNightPay))}
    ${row(`Noturnas 01–15/${mmCurr} (${c.currHalfNightHours.toFixed(2)} h)`, eur(c.currHalfNightPay))}
    ${c.extraNight > 0 ? row('Noturnas suplementares', c.extraNight.toFixed(2) + ' h') : ''}
    ${c.premium > 0 ? row('Prémio 4.º turno', eur(c.premium)) : ''}
    ${c.extra > 0 ? row('Trabalho suplementar pago', eur(c.extra)) : ''}
    ${c.suggestionPay > 0 ? row('Sugestões de melhoria', eur(c.suggestionPay)) : ''}
    ${(c.absenceHours > 0 || c.absence > 0) ? row('Faltas (' + c.absenceHours.toFixed(2) + ' h)', '-' + eur(c.absence)) : ''}
    ${c.shiftDed > 0 ? row('Ajuste subsídio de turno', '-' + eur(c.shiftDed)) : ''}
    ${c.subsidy ? row('Subsídio ' + (month.getMonth() === 6 ? 'de férias' : 'de Natal'), eur(c.subsidy)) : ''}
    ${row('Bruto', eur(c.gross))}
  </div>
  <div class="card">
    ${row('Segurança Social', eur(c.ss))}
    ${row(`IRS noturnas 16–${prevEnd}/${mmPrev} (~${c.prevNightRatePct}%)`, eur(c.prevNightIrs))}
    ${row(`IRS noturnas 01–15/${mmCurr} (~${c.currNightRatePct}%)`, eur(c.currNightIrs))}
    ${row('IRS total', eur(c.irs))}
    ${row('Líquido', eur(c.net))}
    ${row('Banco de horas no período', c.bank.toFixed(2) + ' h')}
  </div>
  <div style="margin-bottom:10px">
    <button type="button" class="secondary ms-modern-blue-btn" data-tab="annual" style="width:100%;margin:0;font-weight:700">📊 Rendimento anual</button>
  </div>
  ${dailyDetails()}`;
}

function simulatorView() {
  const s = state.settings, div = shiftDivisor(s.shift);
  const rate = (num(s.base) + num(s.seniority) * 42.81) * 12 / (div * 52);
  return `${monthBar()}<h1>Simulador de trabalho suplementar</h1>
  <div class="card">
    <p>Testa horas extras em dia útil ou folga sem alterar o calendário nem o salário guardado.</p>
    ${row('Regime atual', shiftLabel(s.shift))}
    ${row('Valor hora base', eur(rate))}
    <label>Dia do trabalho suplementar</label>
    <input id="simDate" type="date" value="${key(new Date(month.getFullYear(), month.getMonth(), 1))}">
    <label>Hora de entrada</label>
    <input id="simStart" type="time" value="23:00">
    <label>Duração total de presença (horas)</label>
    <input id="simDuration" type="text" inputmode="decimal" value="7">
    <label class="check"><input id="simPause" type="checkbox"> Descontar 30 minutos de pausa (em dia de folga)</label>
    <label>Destino</label>
    <select id="simPayment">
      <option>Receber dinheiro</option>
      <option>Banco de horas</option>
    </select>
    <button id="simulate" class="primary" type="button">Calcular simulação</button>
    <div id="simResult" aria-live="polite" style="margin-top:12px"></div>
  </div>`;
}

function vacationStats(y) {
  const allowance = Math.max(0, Math.min(365, num(state.vacationAllowance[y] ?? 22)));
  const days = Object.keys(state.days).filter(k => k.startsWith(y + '-') && dayEntries(k).some(e => e.status === 'Férias')).length;
  return { allowance, days, left: allowance - days };
}

function vacationsView() {
  const y = month.getFullYear();
  const stats = vacationStats(y);
  const vacDates = Object.keys(state.days)
    .filter(k => k.startsWith(y + '-') && dayEntries(k).some(e => e.status === 'Férias'))
    .sort();

  return `${monthBar()}<h1>Gestão de férias · ${y}</h1>
  <div class="card">
    ${row('Direito anual', stats.allowance + ' dias')}
    ${row('Dias marcados', stats.days + ' dias')}
    ${row('Dias disponíveis', stats.left + ' dias')}
    <label>Dias de férias atribuídos em ${y}</label>
    <select id="vacationAllowance">
      ${Array.from({ length: 41 }, (_, i) => `<option value="${i}" ${stats.allowance === i ? 'selected' : ''}>${i} dias</option>`).join('')}
    </select>
  </div>
  <div class="card">
    <h2>Dias marcados em ${y}</h2>
    ${vacDates.length
      ? vacDates.map(k => {
          const d = new Date(k + 'T12:00:00');
          return `<div class="row"><span>${d.toLocaleDateString('pt-PT', { weekday: 'short', day: '2-digit', month: 'long' })}</span><button type="button" data-day="${k}" class="secondary" style="padding:6px 10px;font-size:12px">Ver dia</button></div>`;
        }).join('')
      : '<p>Ainda não tens dias de férias marcados neste ano. Podes marcá-los diretamente no Calendário.</p>'}
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px">
      <button type="button" class="primary" data-tab="calendar" style="margin:0">📅 Calendário</button>
      <button type="button" class="secondary ms-modern-blue-btn" data-tab="bank" style="margin:0;font-weight:700">🏦 Banco de horas</button>
    </div>
  </div>`;
}

function bankLedger() {
  const rows = [];
  for (const k of Object.keys(state.days)) {
    for (const e of supplements(k)) {
      if (e.payment !== 'Banco de horas') continue;
      const d = new Date(k + 'T12:00:00'), p = profileAt(d), div = shiftDivisor(p.shift);
      const rate = (num(p.base) + num(p.seniority) * 42.81) * 12 / (div * 52);
      const previous = state.settings;
      state.settings = p;
      try {
        const x = supplement(d, e, rate);
        if (x.bank > 0) rows.push({ date: k, hours: x.bank, label: 'Trabalho suplementar' });
      } finally {
        state.settings = previous;
      }
    }
  }
  for (const k of Object.keys(state.days)) {
    if (dayEntries(k).some(e => e.status === 'FHD')) {
      const hours = fhdHours(new Date(k + 'T12:00:00'));
      if (hours > 0) rows.push({ date: k, hours: -hours, label: 'FHD' });
    }
  }
  for (const x of state.bankUsage) rows.push({ date: x.date, hours: -num(x.hours), label: x.note || 'FHD' });
  for (const x of state.bankManual) rows.push({ date: x.date, hours: num(x.hours), label: x.note || 'Adição manual' });
  rows.sort((a, b) => a.date.localeCompare(b.date));
  return rows;
}

function bankView() {
  const entries = bankLedger();
  const earned = entries.reduce((n, x) => n + Math.max(0, x.hours), 0);
  const used = entries.reduce((n, x) => n + Math.max(0, -x.hours), 0);
  return `<h1>Banco de horas</h1>
  <div class="card">
    ${row('Horas acumuladas', earned.toFixed(2) + ' h')}
    ${row('Saídas por FHD', used.toFixed(2) + ' h')}
    ${row('Saldo atual', (earned - used).toFixed(2) + ' h')}
  </div>
  <div class="card">
    <h3>Adicionar horas manualmente</h3>
    <p>Usa para registar saldo inicial ou entradas manuais. As saídas são descontadas quando marcas FHD no calendário.</p>
    <form id="bankManualForm">
      <label>Data</label>
      <input type="date" name="date" required>
      <label>Horas a adicionar</label>
      <input name="hours" type="number" min="0.25" max="999" step="0.25" required>
      <label>Observação</label>
      <input name="note" maxlength="120" placeholder="Ex.: Saldo inicial">
      <button class="primary" type="submit">+ Adicionar horas</button>
    </form>
  </div>
  <div class="card">
    <h3>Histórico de movimentos</h3>
    ${entries.slice().reverse().map(x => `<div class="row"><span>${x.date} · ${escapeHtml(x.label)}</span><b>${x.hours > 0 ? '+' : ''}${x.hours.toFixed(2)} h</b></div>`).join('') || '<p>Sem movimentos registados.</p>'}
    <h3 style="margin-top:14px">Adições manuais</h3>
    ${state.bankManual.map((x, i) => `<div class="row"><span>${x.date} · +${num(x.hours).toFixed(2)} h · ${escapeHtml(x.note || 'Adição manual')}</span><button type="button" data-remove-manual="${i}" class="ms-danger-btn">Eliminar</button></div>`).join('') || '<p>Sem adições manuais.</p>'}
  </div>
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px">
    <button type="button" class="secondary ms-modern-blue-btn" data-tab="calendar" style="margin:0;font-weight:700">📅 Calendário</button>
    <button type="button" class="secondary ms-modern-blue-btn" data-tab="vacations" style="margin:0;font-weight:700">🏖️ Gestão de férias</button>
  </div>`;
}

function feedbackView() {
  const listHtml = state.appFeedback.length
    ? state.appFeedback.slice().reverse().map(item => `
      <div class="row" style="flex-direction:column;align-items:flex-start;gap:4px">
        <div style="display:flex;justify-content:space-between;width:100%">
          <b>${escapeHtml(item.category)} · ${escapeHtml(item.area)}</b>
          <small class="muted">${escapeHtml(item.date)}</small>
        </div>
        <span style="font-size:13px">${escapeHtml(item.message)}</span>
      </div>`).join('')
    : '<p>Ainda não enviaste nenhuma sugestão.</p>';

  return `<h1>Sugestões para a app</h1>
  <div class="card">
    <p>Tens uma ideia para melhorar o <b>Meu Salário</b> ou encontraste algo a afinar? Envia a tua sugestão de forma totalmente anónima — não pedimos nem associamos qualquer contacto pessoal.</p>
    <form id="appFeedbackForm">
      <label>Tipo de sugestão</label>
      <select name="category">
        <option>Nova funcionalidade</option>
        <option>Melhoria de cálculo</option>
        <option>Design / Menus</option>
        <option>Correção de erro</option>
        <option>Outro</option>
      </select>
      <label>Área da aplicação</label>
      <select name="area">
        <option>Geral</option>
        <option>Turnos / Horários</option>
        <option>Salário / Descontos</option>
        <option>Calendário</option>
        <option>Banco de horas</option>
        <option>Férias</option>
        <option>Simulador</option>
      </select>
      <label>A tua sugestão</label>
      <textarea name="message" rows="4" maxlength="800" required placeholder="Descreve a tua ideia ou melhoria..." style="width:100%;border-radius:10px;padding:10px;resize:vertical"></textarea>
      <button class="primary" type="submit">Enviar sugestão anónima</button>
    </form>
    <div id="feedbackStatus" aria-live="polite" style="margin-top:10px"></div>
  </div>
  <div class="card">
    <h2>As tuas sugestões enviadas</h2>
    ${listHtml}
  </div>`;
}

function dayTileStyle(k) {
  const entries = dayEntries(k);
  const partialAbsence = entries.some(e => (e.status === 'Falta com retribuição' || e.status === 'Falta') && e.absenceScope === 'Horas');
  const extra = entries.filter(e => e.status === 'Trabalho suplementar');
  const extraHours = extra.reduce((n, e) => n + Math.max(0, num(e.duration) - (e.breakPunch === true ? 0.5 : 0)), 0);
  const partialExtra = extraHours > 0 && extraHours < 3;
  if (!partialAbsence && !partialExtra) return '';
  const left = partialAbsence ? '#ffabab' : '#e3e7eb';
  const right = partialExtra ? '#a8ceff' : '#e3e7eb';
  return `background:linear-gradient(135deg,${left} 0%,${left} 49.5%,${right} 50.5%,${right} 100%)!important;color:#16304a!important;`;
}

function dayTileClass(d, k) {
  const e = baseEntry(k), extra = supplements(k);
  if (e.status === 'Férias') return 'vacation';
  if (e.status === 'Falta' || e.status === 'Falta com retribuição') return 'absent';
  if (extra.length) return 'extra';
  return rules?.holidays?.[k] ? 'holiday' : rest(d) ? 'rest' : 'work';
}

function annualCalendar(y) {
  let result = '<div class="card"><h2>Calendário anual · ' + y + '</h2><div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px">';
  for (let m = 0; m < 12; m++) {
    const first = new Date(y, m, 1), offset = weekday(first) - 1, count = new Date(y, m + 1, 0).getDate();
    let days = '';
    for (let i = 0; i < offset; i++) days += '<span></span>';
    for (let n = 1; n <= count; n++) {
      const d = new Date(y, m, n), k = key(d), cls = dayTileClass(d, k);
      days += `<button type="button" class="day ${cls}" data-day="${k}" style="min-height:27px;font-size:11px;padding:0;${dayTileStyle(k)}${selectedDays.has(k) ? 'outline:3px solid #0a76d3;outline-offset:-2px;' : ''}">${n}</button>`;
    }
    result += `<div style="min-width:0"><b>${first.toLocaleDateString('pt-PT', { month: 'long' })}</b><div class="days" style="gap:2px">${days}</div></div>`;
  }
  return result + '</div></div>';
}

function calendar() {
  const y = month.getFullYear(), m = month.getMonth(), offset = weekday(new Date(y, m, 1)) - 1, count = new Date(y, m + 1, 0).getDate();
  let cells = '';
  for (let i = 0; i < offset; i++) cells += '<span class="day blank"></span>';
  for (let n = 1; n <= count; n++) {
    const d = new Date(y, m, n), k = key(d), cls = dayTileClass(d, k);
    cells += `<button type="button" class="day ${cls}" data-day="${k}" style="${dayTileStyle(k)}${selectedDays.has(k) ? 'outline:3px solid #0a76d3;outline-offset:-2px;' : ''}">${n}</button>`;
  }
  const countSuggestions = Math.max(0, Math.min(5, num(state.suggestions[mk(y, m + 1)])));
  return `${monthBar()}<h1>Calendário</h1>
  <div class="card">
    <label class="check"><input type="checkbox" id="multiMode" ${multiSelect ? 'checked' : ''}> Selecionar vários dias</label>
    ${multiSelect ? `<p>${selectedDays.size} dia(s) selecionado(s)</p>
      <select id="multiStatus">
        <option>Férias</option>
        <option>Falta</option>
        <option>Falta com retribuição</option>
        <option>Trabalho suplementar</option>
      </select>
      <div id="multiAbsenceBox" style="display:none">
        <label>Período da falta</label>
        <select id="multiAbsenceScope">
          <option value="Dia completo">Dia completo</option>
          <option value="Horas">Horas</option>
        </select>
        <div id="multiAbsenceFullModeWrap">
          <label>Tipo de dia completo</label>
          <select id="multiAbsenceFullMode">
            <option value="Dia civil">Dia civil</option>
            <option value="Jornada de trabalho">Jornada de trabalho</option>
          </select>
        </div>
        <div id="multiAbsenceHoursWrap" style="display:none">
          <label>Hora de início da falta</label>
          <input id="multiAbsenceStart" type="time">
          <label>Duração da falta (horas)</label>
          <input id="multiAbsenceDuration" inputmode="decimal" value="1">
        </div>
      </div>
      <div id="multiPaidFields" style="display:none">
        <label>Período da falta</label>
        <select id="multiPaidScope">
          <option>Dia completo</option>
          <option>Horas</option>
        </select>
        <div id="multiPaidHours" style="display:none">
          <label>Hora de início da falta</label>
          <input id="multiPaidStart" type="time">
          <label>Duração da falta (horas)</label>
          <input id="multiPaidDuration" inputmode="decimal" value="1">
        </div>
      </div>
      <div id="multiExtraFields" style="display:none">
        <label>Hora de início</label>
        <input id="multiExtraStart" type="time" value="23:00">
        <label>Duração total de presença (horas)</label>
        <input id="multiExtraDuration" inputmode="decimal" value="4">
        <label class="check"><input id="multiExtraPause" type="checkbox"> Descontar 30 minutos de pausa</label>
        <label>Destino</label>
        <select id="multiExtraPayment">
          <option>Receber dinheiro</option>
          <option>Banco de horas</option>
        </select>
      </div>
      <button type="button" class="primary" id="multiApply">Aplicar aos dias selecionados</button>
      <button type="button" class="secondary" id="multiClear">Limpar seleção</button>` : ''}
  </div>
  <div class="toggle">
    <button type="button" id="calendarMonthly" class="${!calendarAnnual ? 'active' : ''}">Mensal</button>
    <button type="button" id="calendarYearly" class="${calendarAnnual ? 'active' : ''}">Anual</button>
  </div>
  ${calendarAnnual ? annualCalendar(y) : `
    <p class="muted">Seleciona um dia para registar a ocorrência.</p>
    <div class="card">
      <div class="week">${['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'].map(x => `<span>${x}</span>`).join('')}</div>
      <div class="days">${cells}</div>
    </div>
    <div class="legend">${[['#e3e7eb', 'Trabalho'], ['#ffc988', 'Folga'], ['#fff09c', 'Feriado'], ['#ffabab', 'Falta'], ['#b9ebc7', 'Férias'], ['#a8ceff', 'Suplementar']].map(([c, t]) => `<span><i class="dot" style="background:${c}"></i>${t}</span>`).join('')}</div>
    <div class="card">
      <h2>⭐ Sugestões de melhoria implementadas (prémio)</h2>
      <div class="step">
        <button id="minus" aria-label="Retirar sugestão">−</button>
        <b id="suggestCount">${countSuggestions} / 5</b>
        <button id="plus" aria-label="Adicionar sugestão">+</button>
      </div>
      <div class="stars">${'★'.repeat(countSuggestions)}${'☆'.repeat(5 - countSuggestions)}</div>
      ${row('Prémio do mês', eur(countSuggestions * 30))}
    </div>`}
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:10px 0">
    <button type="button" class="secondary ms-modern-blue-btn" data-tab="vacations" style="margin:0;font-weight:700">🏖️ Gestão de férias</button>
    <button type="button" class="secondary ms-modern-blue-btn" data-tab="bank" style="margin:0;font-weight:700">🏦 Banco de horas</button>
  </div>
  <button id="resetMonth" type="button" class="ms-danger-btn" style="width:100%;padding:14px;border-radius:12px;margin:10px 0">Repor mês</button>`;
}

function annual() {
  const y = month.getFullYear(), max = annualMode === 'elapsed' ? month.getMonth() + 1 : 12;
  let gross = 0, net = 0, irs = 0, ss = 0;
  const rows = [];
  for (let m = 1; m <= max; m++) {
    const c = calc(y, m);
    gross += c.gross;
    net += c.net;
    irs += c.irs;
    ss += c.ss;
    rows.push(row(new Date(y, m - 1, 1).toLocaleDateString('pt-PT', { month: 'long' }), eur(c.net)));
  }
  if (annualMode === 'elapsed') rows.reverse();
  const details = rows.join('');
  return `${monthBar()}<h1>Rendimento anual</h1>
  <div class="toggle">
    <button data-mode="elapsed" class="${annualMode === 'elapsed' ? 'active' : ''}">Meses decorridos</button>
    <button data-mode="all" class="${annualMode === 'all' ? 'active' : ''}">Ano completo</button>
  </div>
  <div class="card">
    ${row('Bruto anual', eur(gross))}
    ${row('IRS anual', eur(irs))}
    ${row('Segurança Social', eur(ss))}
    ${row('Líquido anual', eur(net))}
  </div>
  <div class="card"><h2>Detalhe mensal</h2>${details || '<p>Sem meses decorridos.</p>'}</div>
  <p class="muted">Ano completo: projeção dos 12 meses com os registos atuais. Não é um extrato de pagamentos efetivos.</p>`;
}

function settings() {
  const s = state.settings;
  const options = (from, to, val) => Array.from({ length: to - from + 1 }, (_, i) => {
    const x = from + i;
    return `<option value="${x}" ${+val === x ? 'selected' : ''}>${x}</option>`;
  }).join('');
  const shiftOpts = val => SHIFT_OPTIONS.map(o => `<option value="${o.value}" ${String(val) === o.value ? 'selected' : ''}>${o.label}</option>`).join('');
  const mealDayOpts = val => MEAL_DAY_OPTIONS.map(o => `<option value="${o.value}" ${String(val) === o.value ? 'selected' : ''}>${o.label}</option>`).join('');
  const maritalOpts = val => ['Não casado', 'Casado (1 titular)', 'Casado (2 titulares)'].map((x, i) => `<option value="${i}" ${+val === i ? 'selected' : ''}>${x}</option>`).join('');

  const monthChoices = monthOptionList().map(item => {
    const disabledAttr = item.used ? 'disabled' : '';
    const suffix = item.used ? ' (já ocupado)' : '';
    return `<label class="check" style="margin:6px 0;opacity:${item.used ? '.5' : '1'}"><input type="checkbox" name="prevMonths" value="${escapeHtml(item.ym)}" ${disabledAttr}><span>${escapeHtml(item.label)}${escapeHtml(suffix)}</span></label>`;
  }).join('');

  const prevListHtml = (state.previousSalaries || []).length
    ? state.previousSalaries.map((x, i) => {
        const extras = [];
        if (+x.seniority !== +s.seniority) extras.push(`${escapeHtml(x.seniority)} diut.`);
        if (+x.shift !== +s.shift) extras.push(escapeHtml(shiftLabel(x.shift)));
        if (x.marital !== undefined && +x.marital !== +s.marital) extras.push('est. civil');
        if (x.depend !== undefined && +x.depend !== +s.depend) extras.push(`${escapeHtml(x.depend)} dep.`);
        const extraTxt = extras.length ? ` · <small class="muted">${extras.join(' · ')}</small>` : '';
        return `<div class="row" style="gap:10px;align-items:center"><span><b>${eur(num(x.base))}</b>${extraTxt}<br><small class="muted">Meses: ${escapeHtml((x.months || []).join(', '))}</small></span><button type="button" data-delete-prev="${i}" class="ms-danger-btn">Eliminar</button></div>`;
      }).join('')
    : '<p>Sem salários base antigos registados. Os meses sem registo usam o salário base atual.</p>';

  return `<h1>Definições</h1>
  <form id="settingsForm">
    <div class="card">
      <label>Salário base atual (€)</label>
      <input name="base" inputmode="decimal" value="${s.base}">
      <label>Número de diuturnidades (42,81 € cada)</label>
      <select name="seniority">${options(0, 4, s.seniority)}</select>
      <label>Turno</label>
      <select name="shift">${shiftOpts(s.shift)}</select>
      <label>Recebe subsídio de alimentação?</label>
      <select name="mealAllowance" id="mealAllowance">
        <option value="false" ${s.mealAllowance !== 'true' ? 'selected' : ''}>Não</option>
        <option value="true" ${s.mealAllowance === 'true' ? 'selected' : ''}>Sim</option>
      </select>
      <div id="mealDaysWrap" class="${s.mealAllowance === 'true' ? '' : 'hidden'}">
        <label>Quantos dias vai receber subsídio de alimentação?</label>
        <select name="mealAllowanceDays" id="mealAllowanceDays">${mealDayOpts(s.mealAllowanceDays)}</select>
      </div>
      <label>Situação fiscal</label>
      <select name="marital">${maritalOpts(s.marital)}</select>
      <label>Dependentes</label>
      <select name="depend">${options(0, 5, s.depend)}</select>
      <label>IRS Jovem</label>
      <select name="youth" id="youth">
        <option value="false" ${s.youth !== 'true' ? 'selected' : ''}>Não</option>
        <option value="true" ${s.youth === 'true' ? 'selected' : ''}>Sim</option>
      </select>
      <div id="youthFields">
        <label>Ano de IRS Jovem</label>
        <select name="youthYear">${options(1, 10, s.youthYear)}</select>
      </div>
    </div>
    <p>IRS Jovem: simulação de retenção, sujeita a elegibilidade e limite anual de isenção. Não equivale à liquidação final.</p>
    <button class="primary" type="submit" style="margin-bottom:14px">Guardar definições</button>
    <div class="card">
      <h2>Aparência</h2>
      <label for="interfaceTheme">Paleta de cores</label>
      <select name="interfaceTheme" id="interfaceTheme">
        <option value="modern" ${(!s.interfaceTheme || s.interfaceTheme === 'modern') ? 'selected' : ''}>Modern Finance</option>
        <option value="dark" ${s.interfaceTheme === 'dark' ? 'selected' : ''}>Dark Premium</option>
        <option value="emerald" ${s.interfaceTheme === 'emerald' ? 'selected' : ''}>Emerald Mint</option>
        <option value="ocean" ${s.interfaceTheme === 'ocean' ? 'selected' : ''}>Ocean Breeze</option>
        <option value="sunset" ${s.interfaceTheme === 'sunset' ? 'selected' : ''}>Sunset Amber</option>
        <option value="oled" ${s.interfaceTheme === 'oled' ? 'selected' : ''}>Midnight OLED</option>
      </select>
      <label class="check" style="margin-top:12px">
        <input type="checkbox" name="snowEffect" value="true" ${s.snowEffect === 'true' ? 'checked' : ''}>
        <span>❄️ Efeito de neve no ecrã</span>
      </label>
    </div>
  </form>
  <div class="card">
    <h2>Histórico salarial</h2>
    <div id="prevSalaryList">${prevListHtml}</div>
    <form id="prevSalaryForm" style="margin-top:12px">
      <label>Salário base antigo (€)</label>
      <input name="base" inputmode="decimal" value="${s.base}" required>
      <label>Meses</label>
      <div style="max-height:210px;overflow:auto;border:1px solid #c5d4e2;border-radius:10px;padding:8px 10px">${monthChoices}</div>
      <div style="margin:12px 0">
        <button type="button" id="togglePrevExtra" class="secondary" style="width:100%;font-weight:700">${prevExtraOpen ? '− Ocultar mais opções' : '+ Mais opções'}</button>
      </div>
      <div id="prevExtraPanel" class="${prevExtraOpen ? '' : 'hidden'}" style="border:1px solid var(--line);border-radius:12px;padding:12px;margin-bottom:12px">
        <label>Diuturnidades</label>
        <select name="seniority">${options(0, 4, s.seniority)}</select>
        <label>Turno</label>
        <select name="shift">${shiftOpts(s.shift)}</select>
        <label>Dependentes</label>
        <select name="depend">${options(0, 5, s.depend)}</select>
        <label>Estado civil</label>
        <select name="marital">${maritalOpts(s.marital)}</select>
      </div>
      <button class="primary" type="submit">Adicionar base antigo</button>
    </form>
  </div>
  <div class="card">
    <h2>Cópia de segurança</h2>
    <button id="export" class="secondary">Exportar registos (JSON)</button>
    <label>Importar registos</label>
    <input id="import" type="file" accept=".json,application/json">
  </div>
  <div class="card">
    <button type="button" id="resetAll" class="ms-danger-btn" style="width:100%;padding:14px;border-radius:12px">Repor aplicação</button>
  </div>`;
}

function periodOccurrences(y, m) {
  const faltas = [], fhd = [], ferias = [], extras = [];
  let fhdHoursTotal = 0;
  for (let d = new Date(y, m - 2, 16), end = new Date(y, m - 1, 15); d <= end; d.setDate(d.getDate() + 1)) {
    const k = key(d);
    const label = d.toLocaleDateString('pt-PT', { day: '2-digit', month: '2-digit' });
    const entry = baseEntry(k);
    if (entry.status === 'Falta') {
      const modeLabel = entry.absenceScope === 'Horas'
        ? `${num(entry.absenceDuration)}h`
        : (entry.absenceFullMode === 'Jornada de trabalho' ? 'Jornada de trabalho' : 'Dia civil');
      faltas.push(`${label} (Falta · ${modeLabel})`);
    } else if (entry.status === 'Falta com retribuição') {
      faltas.push(`${label} (${entry.status})`);
    }
    if (entry.status === 'FHD') faltas.push(`${label} (FHD)`);
    if (entry.status === 'Férias') ferias.push(label);
    const sups = supplements(k);
    if (sups.length) {
      const hrs = sups.reduce((acc, x) => acc + num(x.duration), 0);
      extras.push(`${label} (${hrs}h)`);
    }
    if (dayEntries(k).some(e => e.status === 'FHD')) {
      const fh = fhdHours(d);
      fhdHoursTotal += fh;
      fhd.push(`${label} (${fh.toFixed(2)}h)`);
    }
  }
  return { faltas, fhd, fhdHours: Math.round(fhdHoursTotal * 100) / 100, ferias, extras };
}

function periodHolidays(y, m) {
  const list = [];
  const weekdayShort = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  const original = state.settings;
  try {
    for (let d = new Date(y, m - 2, 16), end = new Date(y, m - 1, 15); d <= end; d.setDate(d.getDate() + 1)) {
      const k = key(d);
      if (!rules?.holidays?.[k]) continue;
      state.settings = { ...original, ...profileAt(d) };
      const isWorkDay = !rest(d) && Boolean(schedule(d));
      list.push({
        shortLabel: `${weekdayShort[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`,
        isWorkDay
      });
    }
  } finally {
    state.settings = original;
  }
  return list;
}

const MONTH_NAME_TOKENS = [
  ['janeiro', 1],
  ['fevereiro', 2],
  ['marco', 3],
  ['abril', 4],
  ['maio', 5],
  ['junho', 6],
  ['julho', 7],
  ['agosto', 8],
  ['setembro', 9],
  ['outubro', 10],
  ['novembro', 11],
  ['dezembro', 12]
];

function extractMentionedMonths(normalizedQuestion) {
  const q = normalizedQuestion;
  const baseRef = new Date(month.getFullYear(), month.getMonth(), 1);
  const matches = [];

  const relPatterns = [
    { re: /\b(mes passado|mes anterior|ultimo mes)\b/g, offset: -1 },
    { re: /\b(proximo mes|mes seguinte|mes que vem)\b/g, offset: 1 },
    { re: /\b(este mes|mes atual|neste mes)\b/g, offset: 0 }
  ];
  for (const { re, offset } of relPatterns) {
    let m;
    while ((m = re.exec(q)) !== null) {
      const d = new Date(baseRef.getFullYear(), baseRef.getMonth() + offset, 1);
      matches.push({ idx: m.index, y: d.getFullYear(), m: d.getMonth() + 1, explicit: true });
    }
  }

  for (const [name, mIdx] of MONTH_NAME_TOKENS) {
    const re = new RegExp(`\\b${name}(?:\\s+(?:de\\s+)?(20\\d{2}))?\\b`, 'g');
    let m;
    while ((m = re.exec(q)) !== null) {
      const y = m[1] ? Number(m[1]) : baseRef.getFullYear();
      matches.push({ idx: m.index, y, m: mIdx, explicit: true });
    }
  }

  matches.sort((a, b) => a.idx - b.idx);
  const unique = [];
  for (const item of matches) {
    if (!unique.some(u => u.y === item.y && u.m === item.m)) {
      unique.push({ y: item.y, m: item.m, explicit: true });
    }
  }
  return unique;
}

function aiActionButtonsHtml({ targetTab = null, tabLabel = '', targetMonth = null } = {}) {
  const allowed = ['salary', 'calendar', 'simulator', 'bank', 'vacations', 'annual', 'compare', 'settings'];
  const btns = [];
  if (targetMonth && targetMonth.explicit) {
    const mName = new Date(targetMonth.y, targetMonth.m - 1, 1).toLocaleDateString('pt-PT', { month: 'short', year: 'numeric' });
    btns.push(`<button type="button" data-ai-set-month="${targetMonth.y}-${String(targetMonth.m).padStart(2, '0')}" style="border:1px solid var(--primary,#123d70);border-radius:10px;padding:5px 10px;background:var(--card,#fff);color:var(--primary,#123d70);font-size:11.5px;font-weight:700;cursor:pointer">📅 Mudar para ${escapeHtml(mName)}</button>`);
  }
  if (targetTab && allowed.includes(targetTab)) {
    btns.push(`<button type="button" data-ai-nav="${targetTab}" style="border:0;border-radius:10px;padding:6px 11px;background:var(--primary,#123d70);color:#fff;font-size:11.5px;font-weight:700;cursor:pointer">${escapeHtml(tabLabel)}</button>`);
  }
  return btns.length ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">${btns.join('')}</div>` : '';
}

function fmtSignedHours(val) {
  if (Math.abs(val) < 0.005) return '0,00 h';
  return `${val > 0 ? '+' : ''}${val.toFixed(2).replace('.', ',')} h`;
}

// Regras de simulação de faltas na IA exclusivamente para 3.º, 4.º e 5.º turno (sem pausas; +30m refeição na hora de saída).
const SHIFT_ABSENCE_DAYS = {
  3: [
    { dayKey: 'segunda', label: 'Segunda', hours: 6.5, window: '23:00–06:00' },
    { dayKey: 'terca', label: 'Terça', hours: 6.5, window: '23:00–06:00' },
    { dayKey: 'quarta', label: 'Quarta', hours: 6.5, window: '23:00–06:00' },
    { dayKey: 'quinta', label: 'Quinta', hours: 6.5, window: '23:00–06:00' },
    { dayKey: 'sexta', label: 'Sexta', hours: 8.0, window: '23:00–08:30' }
  ],
  4: [
    { dayKey: 'sabado', label: 'Sábado', hours: 9.0, endTime: '09:30' },
    { dayKey: 'domingo', label: 'Domingo', hours: 9.0, endTime: '09:30' },
    { dayKey: 'segunda', label: 'Segunda', hours: 6.5, endTime: '06:00' },
    { dayKey: 'terca', label: 'Terça', hours: 6.5, endTime: '06:00' },
    { dayKey: 'quarta', label: 'Quarta', hours: 6.5, endTime: '06:00' }
  ],
  5: [
    { dayKey: 'quinta', label: 'Quinta', hours: 6.5, window: '23:00–06:00' },
    { dayKey: 'sexta', label: 'Sexta', hours: 6.5, window: '23:00–06:00' },
    { dayKey: 'sabado', label: 'Sábado', hours: 10.0, window: '19:30–06:00' },
    { dayKey: 'domingo', label: 'Domingo', hours: 10.0, window: '19:30–06:00' }
  ]
};

function detectShiftAbsenceDay(normalizedQ, shiftNum) {
  const options = SHIFT_ABSENCE_DAYS[shiftNum] || [];
  for (const opt of options) {
    const token = opt.dayKey === 'terca' ? /\bter(?:ca|ça)\b/ : new RegExp(`\\b${opt.dayKey}\\b`);
    if (token.test(normalizedQ)) return opt;
  }
  return null;
}

function isShiftAbsenceFollowUp(normalizedQ, shiftNum) {
  if (![3, 4, 5].includes(shiftNum)) return false;
  if (detectShiftAbsenceDay(normalizedQ, shiftNum)) return true;
  const prevBot = [...aiMessages].reverse().find(m => m.role === 'bot')?.text || '';
  const prevNorm = prevBot.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return prevNorm.includes('em que dia vai faltar') && /\b(segunda|terca|terça|quarta|quinta|sexta|sabado|sábado|domingo)\b/.test(normalizedQ);
}

function formatShiftAbsenceResult({ daysCount, dayOpt, shiftNum, monthLabel, rate, s, c, y, m, topAlert, target }) {
  const hoursPerDay = dayOpt.hours;
  const missedHours = Math.round(daysCount * hoursPerDay * 100) / 100;
  const lostBase = Math.round(missedHours * rate * 100) / 100;
  const monthlyShiftPay = shiftNum === 0 ? 0 : (num(s.base) + num(s.seniority) * 42.81) * 0.1;

  const workDaysInPeriod = (() => {
    let count = 0;
    for (let dIter = new Date(y, m - 2, 16), endIter = new Date(y, m - 1, 15); dIter <= endIter; dIter.setDate(dIter.getDate() + 1)) {
      if (!rest(dIter) && !rules?.holidays?.[key(dIter)] && schedule(dIter)) count += 1;
    }
    return count;
  })();
  const defaultHoursPerDay = Math.round((shiftDivisor(shiftNum) / 5) * 100) / 100;
  const periodHours = workDaysInPeriod * defaultHoursPerDay;
  const lostShift = periodHours > 0 ? Math.round((monthlyShiftPay * missedHours / periodHours) * 100) / 100 : 0;
  const lostMeal = s.mealAllowance === 'true' && s.mealAllowanceDays === 'all' && c.mealPay > 0 ? Math.round(daysCount * MEAL_ALLOWANCE_PER_DAY * 100) / 100 : 0;
  const totalLost = Math.round((lostBase + lostShift + lostMeal) * 100) / 100;

  aiFollowUps = ['Resumo do mês', 'Ocorrências do mês', 'Simular 3h extra', 'Rendimento anual'];
  const scheduleInfo = dayOpt.window ? ` (${dayOpt.window})` : (dayOpt.endTime ? ` (saída ${dayOpt.endTime})` : '');
  return `${topAlert}<b>Faltar ${daysCount} dia(s) (${dayOpt.label}${scheduleInfo} · ${shiftNum}° turno) em ${monthLabel}: -${eur(totalLost)} brutos.</b><br>• Base: -${eur(lostBase)} (${missedHours.toFixed(2)}h × ${eur(rate)})<br>• Desconto subsídio de turno: -${eur(lostShift)}${lostMeal ? `<br>• Alimentação: -${eur(lostMeal)}` : ''}${aiActionButtonsHtml({ targetTab: 'calendar', tabLabel: 'Ir para Calendário', targetMonth: target })}`;
}

// Respostas curtas, diretas e estruturadas em português de Portugal
function answerCalculationQuestion(question) {
  const rawQ = String(question || '').trim();
  const q = rawQ.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const mentioned = extractMentionedMonths(q);
  const target = mentioned[0] || { y: month.getFullYear(), m: month.getMonth() + 1, explicit: false };
  const y = target.y, m = target.m;
  const monthLabel = new Date(y, m - 1, 1).toLocaleDateString('pt-PT', { month: 'long', year: 'numeric' });
  const calKey = `${y}-${String(m).padStart(2, '0')}`;
  const activeProfile = profileForCalendarMonth(calKey);
  const s = { ...state.settings, ...activeProfile };
  const c = calc(y, m);
  const div = shiftDivisor(s.shift);
  const rate = (num(s.base) + num(s.seniority) * 42.81) * 12 / (div * 52);
  const bankSaldo = fhdBalance();
  const occ = periodOccurrences(y, m);

  const alerts = [];
  if (bankSaldo < -1e-8) alerts.push(`⚠️ Saldo banco negativo (${bankSaldo.toFixed(2)} h)`);
  if (c.extraDays >= 4) alerts.push(`⚠️ ${c.extraDays} dias com suplementar`);
  const topAlert = alerts.length ? `<b>${alerts.join(' · ')}</b><br>` : '';

  if (
    q.includes('helder') ||
    q.includes('pedro') ||
    q.includes('mario') ||
    q.includes('criador') ||
    q.includes('quem criou') ||
    q.includes('quem fez') ||
    q.includes('equipa') ||
    q.includes('autor') ||
    q.includes('desenvolveu')
  ) {
    aiFollowUps = ['Resumo do mês', 'Rendimento anual', 'Julho vs agosto', 'Feriados do mês'];
    if (q.includes('helder') && !q.includes('pedro') && !q.includes('mario')) {
      return `<b>Hélder</b> é o criador e programador responsável pelo desenvolvimento do <b>Meu Salário</b> (GitHub: <b>Gundes</b>).`;
    }
    if (q.includes('pedro') && !q.includes('helder') && !q.includes('mario')) {
      return `<b>Pedro</b> é o idealizador do <b>Meu Salário</b>, tendo concebido a ideia original da aplicação.`;
    }
    if (q.includes('mario') && !q.includes('helder') && !q.includes('pedro')) {
      return `<b>Mário</b> é o responsável pelos testes e validação prática do <b>Meu Salário</b>.`;
    }
    return `A aplicação <b>Meu Salário</b> foi criada e desenvolvida por <b>Hélder</b> (GitHub: <b>Gundes</b>), idealizada por <b>Pedro</b> e testada por <b>Mário</b>.`;
  }

  if (q.includes('rendimento anual') || /\banual\b/.test(q) || /\btotal do ano\b/.test(q) || /\bganhei este ano\b/.test(q) || /\bganhei em \d{4}\b/.test(q)) {
    const openYear = month.getFullYear();
    const maxM = annualMode === 'elapsed' ? month.getMonth() + 1 : 12;
    let annualGross = 0, annualNet = 0;
    for (let mIdx = 1; mIdx <= maxM; mIdx++) {
      const item = calc(openYear, mIdx);
      annualGross += item.gross;
      annualNet += item.net;
    }
    const modeLabel = annualMode === 'elapsed' ? 'meses decorridos' : 'ano completo';
    aiFollowUps = ['Resumo do mês', 'Julho vs agosto', 'Feriados do mês', 'Simular 3h extra'];
    return `${topAlert}<b>Rendimento anual (${openYear} · ${modeLabel}):</b><br>• <b>Total líquido anual:</b> ${eur(annualNet)}<br>• <b>Total bruto anual:</b> ${eur(annualGross)}${aiActionButtonsHtml({ targetTab: 'annual', tabLabel: 'Ver Rendimento Anual' })}`;
  }

  if (mentioned.length >= 2 || /\b(vs|versus|comparar|diferenca entre)\b/.test(q)) {
    const mA = mentioned[0] || { y: new Date(y, m - 2, 1).getFullYear(), m: new Date(y, m - 2, 1).getMonth() + 1, explicit: true };
    const mB = mentioned[1] || { y, m, explicit: true };
    const cA = calc(mA.y, mA.m);
    const cB = calc(mB.y, mB.m);
    const lblA = new Date(mA.y, mA.m - 1, 1).toLocaleDateString('pt-PT', { month: 'short', year: 'numeric' });
    const lblB = new Date(mB.y, mB.m - 1, 1).toLocaleDateString('pt-PT', { month: 'short', year: 'numeric' });
    const nightA = cA.regularHours + cA.extraNight;
    const nightB = cB.regularHours + cB.extraNight;
    aiFollowUps = ['Resumo do mês', 'Rendimento anual', 'Feriados do mês', 'Simular 3h extra'];
    return `${topAlert}<b>Comparação: ${lblA} vs ${lblB}</b><br>• <b>Líquido:</b> ${eur(cA.net)} → ${eur(cB.net)} (<b>${fmtSignedEur(cB.net - cA.net)}</b>)<br>• <b>Bruto:</b> ${eur(cA.gross)} → ${eur(cB.gross)} (<b>${fmtSignedEur(cB.gross - cA.gross)}</b>)<br>• <b>Noturnas:</b> ${nightA.toFixed(2)}h → ${nightB.toFixed(2)}h (<b>${fmtSignedHours(nightB - nightA)}</b> · ${fmtSignedEur(cB.nightPay - cA.nightPay)})<br>• <b>Suplementar:</b> ${eur(cA.extra)} → ${eur(cB.extra)} (<b>${fmtSignedEur(cB.extra - cA.extra)}</b>)<br>• <b>Faltas:</b> ${cA.absenceHours.toFixed(2)}h → ${cB.absenceHours.toFixed(2)}h (<b>${fmtSignedHours(cB.absenceHours - cA.absenceHours)}</b>)<br>• <b>Subsídios (Férias/Natal):</b> ${eur(cA.subsidy)} → ${eur(cB.subsidy)} (<b>${fmtSignedEur(cB.subsidy - cA.subsidy)}</b>)${aiActionButtonsHtml({ targetTab: 'salary', tabLabel: 'Ver Salário', targetMonth: mB })}`;
  }

  if (q.includes('chegar a') || q.includes('atingir') || q.includes('preciso de fazer') || q.includes('objetivo') || q.includes('meta')) {
    const goalMatch = q.match(/(\d{1,3}(?:[.\s]\d{3})*(?:[.,]\d{1,2})|\d+(?:[.,]\d{1,2})?)/);
    const goalNet = goalMatch ? num(goalMatch[1].replace(/\s/g, '').replace(/\.(?=\d{3})/g, '')) : 0;
    if (goalNet > 0) {
      const missingNet = Math.round((goalNet - c.net) * 100) / 100;
      if (missingNet <= 0) {
        aiFollowUps = ['Resumo do mês', 'Simular 3h extra', 'Julho vs agosto', 'Rendimento anual'];
        return `${topAlert}Já atingiste a meta em <b>${monthLabel}</b>: o líquido estimado é <b>${eur(c.net)}</b> (+${eur(Math.abs(missingNet))} acima de ${eur(goalNet)}).${aiActionButtonsHtml({ targetTab: 'salary', tabLabel: 'Ver Salário', targetMonth: target })}`;
      }
      const taxableBase = Math.max(0, c.gross - c.subsidy - c.mealExemptPay);
      const effIrs = effectiveTaxRateFor(taxableBase);
      const netFactor = Math.max(0.2, 1 - 0.11 - effIrs);
      const neededGross = missingNet / netFactor;
      const hoursDay = neededGross / (rate * 1.425);
      const hoursNight = neededGross / (rate * 1.925);
      const hoursRest = neededGross / (rate * (+s.shift >= 3 ? 1.925 : 1.7));
      aiFollowUps = ['Simular 3h extra', 'Resumo do mês', 'Como calculas o suplementar?', 'Rendimento anual'];
      return `${topAlert}<b>Meta de ${eur(goalNet)} líquidos em ${monthLabel}:</b><br>• <b>Falta líquido:</b> ${eur(missingNet)} (~<b>${eur(neededGross)}</b> brutos)<br>• <b>Dia útil (1,425x):</b> ~<b>${hoursDay.toFixed(1)} h</b><br>• <b>Noite útil (1,925x):</b> ~<b>${hoursNight.toFixed(1)} h</b><br>• <b>Folga:</b> ~<b>${hoursRest.toFixed(1)} h</b>${aiActionButtonsHtml({ targetTab: 'simulator', tabLabel: 'Abrir Simulador', targetMonth: target })}`;
    }
  }

  if (q.includes('media') || q.includes('mais horas') || q.includes('mais noturnas') || q.includes('mais suplementar') || q.includes('recorde') || q.includes('maior salario')) {
    const monthsData = [];
    for (let mIdx = 1; mIdx <= 12; mIdx++) {
      const item = calc(y, mIdx);
      monthsData.push({
        m: mIdx,
        name: new Date(y, mIdx - 1, 1).toLocaleDateString('pt-PT', { month: 'long' }),
        net: item.net,
        gross: item.gross,
        night: item.regularHours + item.extraNight,
        extraPay: item.extra
      });
    }
    const avgNet = monthsData.reduce((a, b) => a + b.net, 0) / 12;
    const avgNight = monthsData.reduce((a, b) => a + b.night, 0) / 12;
    const topNet = [...monthsData].sort((a, b) => b.net - a.net)[0];
    const topNight = [...monthsData].sort((a, b) => b.night - a.night)[0];
    const topExtra = [...monthsData].sort((a, b) => b.extraPay - a.extraPay)[0];
    aiFollowUps = ['Resumo do mês', 'Rendimento anual', 'Julho vs agosto', 'Feriados do mês'];
    return `${topAlert}<b>Médias e destaques de ${y}:</b><br>• <b>Média líquida:</b> ${eur(avgNet)} / mês<br>• <b>Média noturnas:</b> ${avgNight.toFixed(2)} h / mês<br>• <b>Maior líquido:</b> ${topNet.name} (${eur(topNet.net)})<br>• <b>Mais noturnas:</b> ${topNight.name} (${topNight.night.toFixed(2)} h)<br>• <b>Mais suplementar:</b> ${topExtra.name} (${eur(topExtra.extraPay)})${aiActionButtonsHtml({ targetTab: 'annual', tabLabel: 'Ver Anual' })}`;
  }

  if (q.includes('resumo') || q.includes('tudo deste mes') || q.includes('balanco')) {
    const hasMeal = s.mealAllowance === 'true' && (c.mealPay > 0 || c.mealDays > 0);
    aiFollowUps = ['Rendimento anual', 'Julho vs agosto', 'Feriados do mês', 'Perfil ativo'];
    const lines = [
      `${topAlert}<b>Resumo · ${monthLabel}</b>`,
      `• <b>Líquido:</b> ${eur(c.net)} (Bruto: ${eur(c.gross)})`,
      `• <b>Descontos:</b> SS ${eur(c.ss)} + IRS ${eur(c.irs)}`,
      `• <b>Noturnas:</b> ${(c.regularHours + c.extraNight).toFixed(2)} h (${eur(c.nightPay)})`
    ];
    if (c.extra > 0 || c.bank > 0) lines.push(`• <b>Suplementar:</b> ${eur(c.extra)} + ${c.bank.toFixed(2)} h banco`);
    if (hasMeal) lines.push(`• <b>Alimentação:</b> ${eur(c.mealPay)} (${c.mealDays.toFixed(2).replace(/\.00$/, '')} d)`);
    if (c.absenceHours > 0 || c.absence > 0) lines.push(`• <b>Faltas:</b> ${c.absenceHours.toFixed(2)} h (-${eur(c.absence + c.shiftDed)})`);
    if (occ.ferias.length) lines.push(`• <b>Dias de férias usados:</b> ${occ.ferias.length}`);
    if (occ.fhdHours > 0) lines.push(`• <b>Horas FHD usadas:</b> ${occ.fhdHours.toFixed(2)} h`);
    return `${lines.join('<br>')}${aiActionButtonsHtml({ targetTab: 'salary', tabLabel: 'Ver Detalhes', targetMonth: target })}`;
  }

  if (q.includes('perfil') || q.includes('escalao') || q.includes('irs jovem') || q.includes('diuturnidad') || q.includes('base ativo') || q.includes('historico')) {
    const prevReg = previousSalaryForMonth(calKey);
    const youthTxt = s.youth === 'true' ? `Sim (${s.youthYear}.º ano · ${Math.round(youthFactor() * 100)}% isenção até ao limite)` : 'Não';
    const maritalTxt = +s.marital === 1 ? 'Casado (1 titular)' : +s.marital === 2 ? 'Casado (2 titulares)' : 'Não casado';
    aiFollowUps = ['Resumo do mês', 'Valor/hora', 'Regras da app', 'Rendimento anual'];
    return `${topAlert}<b>Perfil ativo em ${monthLabel}:</b><br>• <b>Base:</b> ${eur(num(s.base))} (${prevReg ? 'histórico salarial' : 'definições atuais'})<br>• <b>Turno:</b> ${shiftLabel(s.shift)} (divisor ${div}h) | <b>Diut.:</b> ${s.seniority} (${eur(num(s.seniority) * 42.81)})<br>• <b>Fiscal:</b> ${maritalTxt}, ${s.depend} dep. | <b>IRS Jovem:</b> ${youthTxt}${aiActionButtonsHtml({ targetTab: 'settings', tabLabel: 'Abrir Definições', targetMonth: target })}`;
  }

  if (q.includes('regra') || q.includes('limite') || q.includes('multiplicador') || q.includes('como funciona')) {
    aiFollowUps = ['Resumo do mês', 'Feriados do mês', 'Simular 3h extra'];
    return `${topAlert}<b>Regras principais do Meu Salário:</b><br>• <b>Período:</b> dia 16 do mês anterior a dia 15 do mês atual.<br>• <b>Noturnas (22:00–07:00):</b> +50% sobre o valor/hora.<br>• <b>Suplementar:</b> 1,425x em dia útil (+0,5x noturno); 1,70x em folga (1.º/2.º/Normal) ou 2,20x na 1.ªh e 1,925x seguintes (3.º/4.º/5.º).<br>• <b>Alimentação:</b> 8,50 €/dia (6,15 € isentos + 2,35 € sujeitos a IRS).<br>• <b>Subsídios:</b> férias (julho) e Natal (novembro) = média bruta dos 3 meses anteriores.<br>• <b>Sugestões:</b> até 5/mês (30,00 € cada).`;
  }

  if (q.includes('feriado') || q.includes('pascoa')) {
    const hols = periodHolidays(y, m);
    aiFollowUps = ['Resumo do mês', 'Ocorrências do mês', 'Rendimento anual', 'Calendário'];
    if (!hols.length) {
      return `${topAlert}Sem feriados em ${monthLabel}.${aiActionButtonsHtml({ targetTab: 'calendar', tabLabel: 'Abrir Calendário', targetMonth: target })}`;
    }
    return `${topAlert}${hols.map(h => `• ${h.shortLabel} - ${h.isWorkDay ? 'Dia Util' : 'Folga'}`).join('<br>')}${aiActionButtonsHtml({ targetTab: 'calendar', tabLabel: 'Abrir Calendário', targetMonth: target })}`;
  }

  const shiftNum = +s.shift;
  if (q.includes('e se ') || q.includes('simular') || q.includes('se fizer') || q.includes('se faltar') || isShiftAbsenceFollowUp(q, shiftNum)) {
    const matchHours = q.match(/(\d+(?:[.,]\d+)?)\s*h/);
    const matchDays = q.match(/(\d+(?:[.,]\d+)?)\s*dia/);
    if (q.includes('faltar') || isShiftAbsenceFollowUp(q, shiftNum)) {
      const daysCount = matchDays ? num(matchDays[1]) : 1;
      if ([3, 4, 5].includes(shiftNum)) {
        const chosenDay = detectShiftAbsenceDay(q, shiftNum);
        const shiftOpts = SHIFT_ABSENCE_DAYS[shiftNum];
        if (!chosenDay) {
          aiFollowUps = shiftOpts.map(dOpt => `Faltar ${daysCount} dia(s) na ${dOpt.label}`);
          return `${topAlert}Para o <b>${shiftNum}° turno</b>, em que dia vai faltar?`;
        }
        return formatShiftAbsenceResult({
          daysCount,
          dayOpt: chosenDay,
          shiftNum,
          monthLabel,
          rate,
          s,
          c,
          y,
          m,
          topAlert,
          target
        });
      }
      const hoursPerDay = Math.round((div / 5) * 100) / 100;
      const missedHours = Math.round(daysCount * hoursPerDay * 100) / 100;
      const lostBase = Math.round(missedHours * rate * 100) / 100;
      const monthlyShiftPay = shiftNum === 0 ? 0 : (num(s.base) + num(s.seniority) * 42.81) * 0.1;
      const workDaysInPeriod = (() => {
        let count = 0;
        for (let dIter = new Date(y, m - 2, 16), endIter = new Date(y, m - 1, 15); dIter <= endIter; dIter.setDate(dIter.getDate() + 1)) {
          if (!rest(dIter) && !rules?.holidays?.[key(dIter)] && schedule(dIter)) count += 1;
        }
        return count;
      })();
      const periodHours = workDaysInPeriod * hoursPerDay;
      const lostShift = periodHours > 0 ? Math.round((monthlyShiftPay * missedHours / periodHours) * 100) / 100 : 0;
      const lostMeal = s.mealAllowance === 'true' && s.mealAllowanceDays === 'all' && c.mealPay > 0 ? Math.round(daysCount * MEAL_ALLOWANCE_PER_DAY * 100) / 100 : 0;
      const totalLost = Math.round((lostBase + lostShift + lostMeal) * 100) / 100;
      aiFollowUps = ['Resumo do mês', 'Ocorrências do mês', 'Simular 3h extra', 'Rendimento anual'];
      return `${topAlert}<b>Faltar ${daysCount} dia(s) em ${monthLabel}: -${eur(totalLost)} brutos.</b><br>• Base: -${eur(lostBase)} (${missedHours.toFixed(2)}h × ${eur(rate)})<br>• Desconto subsídio de turno: -${eur(lostShift)}${lostMeal ? `<br>• Alimentação: -${eur(lostMeal)}` : ''}${aiActionButtonsHtml({ targetTab: 'calendar', tabLabel: 'Ir para Calendário', targetMonth: target })}`;
    }
    const simH = matchHours ? num(matchHours[1]) : 3;
    const isRest = q.includes('folga');
    const mult = isRest ? (shiftNum >= 3 ? 1.925 : 1.7) : 1.425;
    const extraGross = Math.round(simH * rate * mult * 100) / 100;
    const baseWithoutSub = Math.max(0, c.gross - c.subsidy - c.mealExemptPay);
    const effRate = effectiveTaxRateFor(baseWithoutSub);
    const irsDelta = Math.round(extraGross * effRate * 100) / 100;
    const ssDelta = Math.round(extraGross * 0.11 * 100) / 100;
    const extraNet = Math.max(0, extraGross - irsDelta - ssDelta);
    aiFollowUps = ['E se faltar 1 dia?', 'Resumo do mês', 'Regras da app', 'Rendimento anual'];
    return `${topAlert}<b>+${simH}h extra em ${monthLabel} (${isRest ? 'folga' : 'dia útil'}):</b><br>• <b>Bruto:</b> +${eur(extraGross)} (${simH}h × ${eur(rate)} × ${mult}x)<br>• <b>Líquido aprox.:</b> +${eur(extraNet)} (após SS 11% e IRS ${(effRate * 100).toFixed(1).replace('.', ',')}%)<br>• <i>Nota: +0,5x se apanhar 22:00–07:00.</i>${aiActionButtonsHtml({ targetTab: 'simulator', tabLabel: 'Abrir Simulador', targetMonth: target })}`;
  }

  if (q.includes('ocorrencia') || q.includes('que dias') || q.includes('quantas faltas') || q.includes('quantos dias')) {
    aiFollowUps = ['Resumo do mês', 'Feriados do mês', 'Simular 3h extra', 'Rendimento anual'];
    return `${topAlert}<b>Ocorrências em ${monthLabel}:</b><br>• <b>Suplementar:</b> ${occ.extras.length ? occ.extras.join(', ') : 'nenhum'}<br>• <b>Faltas / FHD:</b> ${occ.faltas.length ? occ.faltas.join(', ') : 'nenhuma'}<br>• <b>Férias:</b> ${occ.ferias.length ? occ.ferias.join(', ') : 'nenhuma'}${aiActionButtonsHtml({ targetTab: 'calendar', tabLabel: 'Abrir Calendário', targetMonth: target })}`;
  }

  if (q.includes('como chegaste') || q.includes('como calculas') || q.includes('passo a passo') || q.includes('explica')) {
    if (q.includes('noturn')) {
      aiFollowUps = ['Como calculas o IRS?', 'Noturnas do mês', 'Feriados do mês', 'Resumo do mês'];
      return `${topAlert}<b>Cálculo das noturnas (${monthLabel}):</b><br>• <b>Salário base:</b> ${eur(c.base)} (${shiftLabel(s.shift)}, valor/hora ${eur(rate)})<br>• <b>Horas regulares:</b> ${c.regularHours.toFixed(2)} h × ${eur(rate)} × 0,5 = <b>${eur(c.nightPay)}</b>${aiActionButtonsHtml({ targetTab: 'salary', tabLabel: 'Ver Salário', targetMonth: target })}`;
    }
    if (q.includes('suplementar') || q.includes('extra')) {
      aiFollowUps = ['Simular 3h extra', 'Regras da app', 'Rendimento anual', 'Resumo do mês'];
      return `${topAlert}<b>Cálculo do suplementar (${monthLabel}):</b><br>• <b>Salário base:</b> ${eur(c.base)} (hora base ${eur(rate)})<br>• <b>Pago:</b> ${eur(c.extra)} (${c.extraDays} dia(s)) | <b>Banco:</b> ${c.bank.toFixed(2)} h${aiActionButtonsHtml({ targetTab: 'simulator', tabLabel: 'Abrir Simulador', targetMonth: target })}`;
    }
    const prevRef = new Date(y, m - 2, 1);
    const prevEnd = new Date(y, m - 1, 0).getDate();
    const mmCurr = String(m).padStart(2, '0');
    const mmPrev = String(prevRef.getMonth() + 1).padStart(2, '0');
    const hasMeal = s.mealAllowance === 'true' && (c.mealPay > 0 || c.mealDays > 0);
    const baseWithoutNight = Math.max(0, c.gross - c.subsidy - c.nightPay - c.mealExemptPay);
    const compParts = [`base ${eur(c.base)}`, shiftLabel(s.shift)];
    if (c.seniority > 0) compParts.push(`diuturnidades ${eur(c.seniority)}`);
    if (c.shiftPay > 0) compParts.push(`subs. turno ${eur(c.shiftPay)}`);
    if (c.premium > 0) compParts.push(`prémio 4.º turno ${eur(c.premium)}`);
    if (hasMeal) compParts.push(`alimentação sujeita a IRS ${eur(c.mealTaxablePay)} (isento ${eur(c.mealExemptPay)})`);
    if (c.extra > 0) compParts.push(`suplementar ${eur(c.extra)}`);
    if (c.suggestionPay > 0) compParts.push(`sugestões ${eur(c.suggestionPay)}`);
    if (c.absence > 0) compParts.push(`faltas -${eur(c.absence)}`);
    if (c.shiftDed > 0) compParts.push(`ajuste turno -${eur(c.shiftDed)}`);
    aiFollowUps = ['Resumo do mês', 'Perfil ativo', 'Rendimento anual'];
    return `${topAlert}<b>Passo a passo do IRS (${eur(c.irs)}) em ${monthLabel}:</b><br>1. <b>Base tributável sem noturnas (${eur(baseWithoutNight)}):</b> inclui ${compParts.join(' · ')}.<br>2. <b>Noturnas 16–${prevEnd}/${mmPrev} (${eur(c.prevHalfNightPay)}):</b> taxa ~${c.prevNightRatePct}% = <b>${eur(c.prevNightIrs)}</b>.<br>3. <b>Noturnas 01–15/${mmCurr} (${eur(c.currHalfNightPay)}):</b> taxa ~${c.currNightRatePct}% = <b>${eur(c.currNightIrs)}</b>.<br>4. <b>Total IRS:</b> <b>${eur(c.irs)}</b> | <b>SS (11%):</b> <b>${eur(c.ss)}</b>${aiActionButtonsHtml({ targetTab: 'salary', tabLabel: 'Ver Salário', targetMonth: target })}`;
  }

  if (q.includes('alimentacao') || q.includes('8,5') || q.includes('8.5') || q.includes('6,15') || q.includes('2,35')) {
    aiFollowUps = ['Resumo do mês', 'Como calculas o IRS?', 'Ocorrências do mês', 'Regras da app'];
    const modeLabel = MEAL_DAY_OPTIONS.find(o => o.value === s.mealAllowanceDays)?.label || 'Todos os dias';
    if (s.mealAllowance !== 'true') {
      return `${topAlert}<b>Subsídio de alimentação em ${monthLabel}: 0,00 €</b> (desativado nas Definições).${aiActionButtonsHtml({ targetTab: 'settings', tabLabel: 'Ativar nas Definições' })}`;
    }
    if (!(c.mealPay > 0 || c.mealDays > 0)) {
      return `${topAlert}<b>Subsídio de alimentação em ${monthLabel}: 0,00 €</b> (sem dias elegíveis neste período).${aiActionButtonsHtml({ targetTab: 'calendar', tabLabel: 'Abrir Calendário', targetMonth: target })}`;
    }
    return `${topAlert}<b>Subsídio de alimentação (${monthLabel}): ${eur(c.mealPay)}</b><br>• <b>Dias:</b> ${c.mealDays.toFixed(2).replace(/\.00$/, '')} d (modo: ${modeLabel})<br>• <b>Isento IRS (6,15 €/d):</b> ${eur(c.mealExemptPay)}<br>• <b>Sujeito IRS (2,35 €/d):</b> ${eur(c.mealTaxablePay)}${aiActionButtonsHtml({ targetTab: 'salary', tabLabel: 'Ver Salário', targetMonth: target })}`;
  }

  if (q.includes('turno normal') || q.includes('08:00') || q.includes('17:30') || q.includes('subsidio de turno') || q.includes('3° turno') || q.includes('3o turno') || q.includes('turno')) {
    aiFollowUps = ['Valor/hora', 'Perfil ativo', 'Feriados do mês', 'Resumo do mês'];
    return `${topAlert}<b>Turnos:</b><br>• <b>Turno Normal:</b> 08:00–17:30 (seg.–sex., 0,00 € subsídio)<br>• <b>3° Turno:</b> seg.–qui. 23:00–06:00 e sex. 23:00–08:30 (37,5h)<br>• <b>1° a 5° Turno:</b> +10% subsídio de turno (+125,00 € prémio no 4° Turno).${aiActionButtonsHtml({ targetTab: 'compare', tabLabel: 'Comparar Turnos', targetMonth: target })}`;
  }

  if (q.includes('valor hora') || q.includes('valor/hora') || q.includes('hora base')) {
    aiFollowUps = ['Resumo do mês', 'Simular 3h extra', 'Perfil ativo', 'Regras da app'];
    return `${topAlert}<b>Valor/hora em ${monthLabel}: ${eur(rate)}</b><br>• Fórmula: (${eur(num(s.base))} + ${eur(num(s.seniority) * 42.81)}) × 12 ÷ (${div}h × 52)${aiActionButtonsHtml({ targetTab: 'salary', tabLabel: 'Ver Salário', targetMonth: target })}`;
  }

  if (q.includes('noturn')) {
    aiFollowUps = ['Como calculas as noturnas?', 'Julho vs agosto', 'Feriados do mês', 'Resumo do mês'];
    return `${topAlert}<b>Noturnas em ${monthLabel}: ${(c.regularHours + c.extraNight).toFixed(2)} h (${eur(c.nightPay)})</b><br>• Regulares: <b>${c.regularHours.toFixed(2)} h</b> | Suplementares: <b>${c.extraNight.toFixed(2)} h</b>${aiActionButtonsHtml({ targetTab: 'salary', tabLabel: 'Ver Salário', targetMonth: target })}`;
  }

  if (q.includes('suplementar') || q.includes('extra')) {
    aiFollowUps = ['Simular 3h extra', 'Regras da app', 'Rendimento anual', 'Ocorrências do mês'];
    return `${topAlert}<b>Suplementar em ${monthLabel}:</b> <b>${eur(c.extra)}</b> pagos (${c.extraDays} dia(s)) + <b>${c.bank.toFixed(2)} h</b> em banco.${aiActionButtonsHtml({ targetTab: 'simulator', tabLabel: 'Abrir Simulador', targetMonth: target })}`;
  }

  if (q.includes('banco') || q.includes('fhd')) {
    aiFollowUps = ['Ocorrências do mês', 'Simular 3h extra', 'Rendimento anual', 'Resumo do mês'];
    return `${topAlert}<b>Banco de horas: ${bankSaldo.toFixed(2)} h</b><br>• Entram horas de suplementar marcadas para banco/manuais; saem horas com <b>FHD</b> no calendário.${aiActionButtonsHtml({ targetTab: 'bank', tabLabel: 'Abrir Banco de Horas' })}`;
  }

  if (q.includes('ferias') || q.includes('natal') || q.includes('subsidio') || q.includes('subiu')) {
    const vac = vacationStats(y);
    aiFollowUps = ['Resumo do mês', 'Julho vs agosto', 'Feriados do mês', 'Rendimento anual'];
    const subTxt = c.subsidy > 0
      ? `<b>Subsídio em ${monthLabel}: ${eur(c.subsidy)}</b> (média bruta dos 3 meses anteriores).`
      : `<b>Sem subsídio extra em ${monthLabel}</b> (pagos em julho e novembro).`;
    return `${topAlert}${subTxt}<br>• Férias ${y}: <b>${vac.left} dia(s)</b> disponíveis de ${vac.allowance}.${aiActionButtonsHtml({ targetTab: 'vacations', tabLabel: 'Abrir Férias', targetMonth: target })}`;
  }

  if (q.includes('irs') || q.includes('seguranca social') || q.includes('desconto') || q.includes('liquido') || q.includes('limpo') || q.includes('salario') || q.includes('bruto') || q.includes('recebi')) {
    aiFollowUps = ['Resumo do mês', 'Rendimento anual', 'Julho vs agosto', 'Como calculas o IRS?'];
    return `${topAlert}<b>Salário em ${monthLabel}:</b><br>• <b>Líquido:</b> ${eur(c.net)}<br>• <b>Bruto:</b> ${eur(c.gross)} | <b>SS:</b> ${eur(c.ss)} | <b>IRS:</b> ${eur(c.irs)}${aiActionButtonsHtml({ targetTab: 'salary', tabLabel: 'Ver Salário', targetMonth: target })}`;
  }

  if (q.includes('falta')) {
    aiFollowUps = ['Ocorrências do mês', 'E se faltar 1 dia?', 'Resumo do mês', 'Rendimento anual'];
    return `${topAlert}<b>Faltas em ${monthLabel}: ${c.absenceHours.toFixed(2)} h</b> (-${eur(c.absence)} base e -${eur(c.shiftDed)} subs. turno).${aiActionButtonsHtml({ targetTab: 'calendar', tabLabel: 'Abrir Calendário', targetMonth: target })}`;
  }

  aiFollowUps = ['Resumo do mês', 'Rendimento anual', 'Feriados do mês', 'Quem criou a app?'];
  return `Não consigo calcular esse pedido. Pergunta sobre salários, rendimento anual, comparação de meses, feriados, alimentação, metas, regras ou quem criou a app.`;
}

function renderAiAssistant() {
  saveAiSession();
  let root = document.getElementById('ms-ai-assistant');
  if (!root) {
    root = document.createElement('div');
    root.id = 'ms-ai-assistant';
    document.body.appendChild(root);
  }
  if (!aiChatOpen) {
    root.innerHTML = `<button type="button" id="openAiChat" aria-label="Abrir assistente IA de cálculos" style="position:fixed;right:16px;bottom:18px;z-index:999;border:0;border-radius:999px;padding:12px 16px;background:var(--primary,#123d70);color:#fff;font-weight:700;font-size:13px;box-shadow:0 6px 20px rgba(0,0,0,.22);cursor:pointer">🤖 Dúvidas IA</button>`;
    const btn = $('#openAiChat');
    if (btn) btn.onclick = () => { aiChatOpen = true; renderAiAssistant(); };
    return;
  }

  root.innerHTML = `
    <div style="position:fixed;right:14px;bottom:18px;width:min(360px,calc(100vw - 28px));max-height:72vh;display:flex;flex-direction:column;background:var(--card,#fff);color:var(--ink,#1a3149);border:1px solid var(--line,#dce4ee);border-radius:18px;box-shadow:0 12px 32px rgba(0,0,0,.25);z-index:1000;overflow:hidden">
      <div style="display:flex;justify-content:space-between;align-items:center;padding:12px 14px;background:var(--primary,#123d70);color:#fff">
        <strong style="font-size:14px">🤖 Assistente de Cálculos</strong>
        <div style="display:flex;align-items:center;gap:6px">
          <button type="button" id="clearAiChat" title="Limpar histórico da conversa" aria-label="Limpar histórico da conversa" style="border:0;background:rgba(255,255,255,.16);color:#fff;font-size:11px;font-weight:700;padding:5px 9px;border-radius:8px;cursor:pointer">🧹 Limpar</button>
          <button type="button" id="closeAiChat" aria-label="Fechar assistente IA" style="border:0;background:transparent;color:#fff;font-size:18px;cursor:pointer;line-height:1">✕</button>
        </div>
      </div>
      <div id="aiMsgList" style="padding:12px;overflow-y:auto;display:flex;flex-direction:column;gap:8px;max-height:320px;font-size:13px;line-height:1.55">
        ${aiMessages.map(m => `
          <div style="align-self:${m.role === 'user' ? 'flex-end' : 'flex-start'};max-width:88%;padding:9px 12px;border-radius:14px;background:${m.role === 'user' ? 'var(--primary,#123d70)' : 'var(--bg,#eaf1f8)'};color:${m.role === 'user' ? '#fff' : 'var(--ink,#1a3149)'}">
            ${m.role === 'user' ? escapeHtml(m.text) : m.text}
          </div>`).join('')}
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;padding:0 12px 8px">
        ${aiFollowUps.map(chip => `<button type="button" data-ai-chip="${escapeHtml(chip)}" style="border:1px solid var(--line,#dce4ee);background:var(--bg,#eaf1f8);color:var(--ink,#1a3149);border-radius:999px;padding:4px 9px;font-size:11px;cursor:pointer">${escapeHtml(chip)}</button>`).join('')}
      </div>
      <form id="aiChatForm" style="display:flex;gap:6px;padding:10px;border-top:1px solid var(--line,#dce4ee)">
        <input id="aiInput" type="text" placeholder="Pergunta ou simula..." required style="flex:1;margin:0;padding:9px 11px;border-radius:10px;border:1px solid var(--line,#dce4ee);font-size:13px">
        <button type="submit" class="primary" style="margin:0;padding:9px 13px;width:auto">Enviar</button>
      </form>
    </div>`;

  const clearBtn = $('#clearAiChat');
  if (clearBtn) clearBtn.onclick = resetAiChat;

  const closeBtn = $('#closeAiChat');
  if (closeBtn) closeBtn.onclick = () => { aiChatOpen = false; renderAiAssistant(); };

  root.querySelectorAll('[data-ai-set-month]').forEach(mBtn => {
    mBtn.onclick = () => {
      const [yy, mm] = String(mBtn.dataset.aiSetMonth || '').split('-').map(Number);
      if (yy > 2000 && mm >= 1 && mm <= 12) {
        month = new Date(yy, mm - 1, 1);
        render();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    };
  });

  root.querySelectorAll('[data-ai-nav]').forEach(navBtn => {
    navBtn.onclick = () => {
      const dest = navBtn.dataset.aiNav;
      if (['salary', 'calendar', 'simulator', 'bank', 'vacations', 'annual', 'compare', 'settings'].includes(dest)) {
        tab = dest;
        aiChatOpen = false;
        render();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    };
  });

  const list = $('#aiMsgList');
  if (list) list.scrollTop = list.scrollHeight;

  root.querySelectorAll('[data-ai-chip]').forEach(b => {
    b.onclick = () => {
      const q = b.dataset.aiChip;
      aiMessages.push({ role: 'user', text: q });
      aiMessages.push({ role: 'bot', text: answerCalculationQuestion(q) });
      renderAiAssistant();
    };
  });

  const form = $('#aiChatForm');
  if (form) {
    form.onsubmit = ev => {
      ev.preventDefault();
      const inp = $('#aiInput');
      const text = (inp?.value || '').trim();
      if (!text) return;
      aiMessages.push({ role: 'user', text });
      aiMessages.push({ role: 'bot', text: answerCalculationQuestion(text) });
      renderAiAssistant();
    };
  }
}

function showDay(k) {
  const d = new Date(k + 'T12:00:00'), sh = schedule(d), expected = rest(d) ? 'Folga' : sh ? clock(sh.start) : 'Sem horário';
  const box = document.createElement('div');
  box.className = 'modal';
  document.body.append(box);
  let editing = -1;

  function labelEntry(e) {
    if (e.status === 'FHD') return 'FHD · ' + (e.fhdStart && e.fhdEnd ? e.fhdStart + '–' + e.fhdEnd : 'entrada ' + (e.arrival || '?'));
    if (e.status === 'Falta') {
      if (e.absenceScope === 'Horas') return 'Falta · ' + (e.absenceDuration || '?') + ' h';
      const mode = e.absenceFullMode === 'Jornada de trabalho' ? 'Jornada de trabalho' : 'Dia civil';
      return 'Falta · Dia completo (' + mode + ')';
    }
    if (e.status === 'Falta com retribuição') return 'Falta com retribuição · ' + (e.absenceScope === 'Horas' ? (e.absenceDuration || '?') + ' h' : 'dia completo');
    if (e.status === 'Trabalho suplementar') return 'Trabalho suplementar · ' + (e.extraStart || '?') + ' · ' + (e.duration || '?') + ' h';
    return e.status;
  }

  function list() {
    const entries = dayEntries(k);
    return entries.length
      ? entries.map((e, i) => `<div class="row" style="flex-wrap:wrap;align-items:center;gap:8px"><span style="min-width:0;overflow-wrap:anywhere">${escapeHtml(labelEntry(e))}${e.note ? `<small style="display:block;opacity:.75">${escapeHtml(e.note)}</small>` : ''}</span><span><button type="button" data-edit="${i}" class="ms-day-edit-btn">✎ Editar</button> <button type="button" data-remove="${i}" class="ms-day-del-btn">✕ Eliminar</button></span></div>`).join('')
      : '<p>Sem ocorrências registadas.</p>';
  }

  function draw(form = false) {
    const entries = dayEntries(k), e = editing >= 0 ? entries[editing] || {} : {};
    box.innerHTML = `<div class="sheet" role="dialog" aria-modal="true"><h2>${d.toLocaleDateString('pt-PT', { day: 'numeric', month: 'long', year: 'numeric' })}</h2><p>Entrada prevista: ${expected}</p><h3>Registos do dia</h3>${list()}${form ? `<form id="dayForm"><label>Tipo de registo</label><select id="status" name="status">${['Falta', 'Falta com retribuição', 'Férias', 'FHD', 'Trabalho suplementar'].map(x => `<option ${x === e.status ? 'selected' : ''}>${x}</option>`).join('')}</select><div id="absenceBox"><label>Período da falta</label><select name="absenceScope" id="absenceScope"><option value="Dia completo" ${e.absenceScope !== 'Horas' ? 'selected' : ''}>Dia completo</option><option value="Horas" ${e.absenceScope === 'Horas' ? 'selected' : ''}>Horas</option></select><div id="absenceFullModeWrap"><label>Tipo de dia completo</label><select name="absenceFullMode" id="absenceFullMode"><option value="Dia civil" ${e.absenceFullMode !== 'Jornada de trabalho' ? 'selected' : ''}>Dia civil</option><option value="Jornada de trabalho" ${e.absenceFullMode === 'Jornada de trabalho' ? 'selected' : ''}>Jornada de trabalho</option></select></div><div id="absenceHoursWrap"><label>Hora de início da falta</label><input type="time" name="absenceStart" value="${escapeHtml(e.absenceStart || (!rest(d) && sh ? clock(sh.start) : ''))}"><label>Duração da falta (horas)</label><input name="absenceDuration" inputmode="decimal" value="${escapeHtml(e.absenceDuration || '1')}"></div></div><div id="paidAbsence"><label>Período da falta</label><select name="paidAbsenceScope" id="paidAbsenceScope"><option ${e.absenceScope !== 'Horas' ? 'selected' : ''}>Dia completo</option><option ${e.absenceScope === 'Horas' ? 'selected' : ''}>Horas</option></select><div id="paidHours"><label>Hora de início da falta</label><input type="time" name="paidAbsenceStart" value="${escapeHtml(e.absenceStart || (!rest(d) && sh ? clock(sh.start) : ''))}"><label>Duração da falta (horas)</label><input name="paidAbsenceDuration" inputmode="decimal" value="${escapeHtml(e.absenceDuration || '1')}"></div></div><div id="fhd"><label>Início das horas FHD</label><input type="time" name="fhdStart" value="${escapeHtml(e.fhdStart || (!rest(d) && sh ? clock(sh.start) : ''))}"><label>Fim das horas FHD</label><input type="time" name="fhdEnd" value="${escapeHtml(e.fhdEnd || e.arrival || '00:00')}"></div><div id="extra"><label>Hora de início</label><input type="time" name="extraStart" value="${escapeHtml(e.extraStart || '23:00')}"><label>Duração total de presença (horas)</label><input name="duration" inputmode="decimal" value="${escapeHtml(e.duration || '6,5')}"><label><input type="checkbox" name="breakPunch" ${e.breakPunch === true ? 'checked' : ''}> Descontar 30 minutos de pausa</label><label>Destino</label><select name="payment"><option ${e.payment !== 'Banco de horas' ? 'selected' : ''}>Receber dinheiro</option><option ${e.payment === 'Banco de horas' ? 'selected' : ''}>Banco de horas</option></select></div><label>Observações</label><textarea name="note" maxlength="500" rows="3" style="width:100%;border-radius:10px;padding:10px;resize:vertical">${escapeHtml(e.note || '')}</textarea><button class="primary" type="submit">Guardar registo</button><button class="secondary" type="button" id="back">Voltar</button></form>` : '<button class="primary" id="addEntry">+ Adicionar registo</button><button class="secondary" id="closeDay">Fechar</button>'}</div>`;

    box.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => { editing = Number(b.dataset.edit); draw(true); });
    box.querySelectorAll('[data-remove]').forEach(b => b.onclick = () => {
      const i = Number(b.dataset.remove);
      if (!confirm('Eliminar este registo?')) return;
      const a = dayEntries(k).slice();
      a.splice(i, 1);
      if (a.length) state.days[k] = { entries: a };
      else delete state.days[k];
      save();
      render();
      draw(false);
    });

    if (!form) {
      box.querySelector('#addEntry').onclick = () => { editing = -1; draw(true); };
      box.querySelector('#closeDay').onclick = () => box.remove();
      return;
    }

    const select = box.querySelector('#status');
    function fields() {
      const v = select.value;
      const isFalta = v === 'Falta';
      const absScopeVal = box.querySelector('#absenceScope').value;
      box.querySelector('#absenceBox').classList.toggle('hidden', !isFalta);
      box.querySelector('#absenceFullModeWrap').classList.toggle('hidden', !isFalta || absScopeVal !== 'Dia completo');
      box.querySelector('#absenceHoursWrap').classList.toggle('hidden', !isFalta || absScopeVal !== 'Horas');
      box.querySelector('#fhd').classList.toggle('hidden', v !== 'FHD');
      box.querySelector('#paidAbsence').classList.toggle('hidden', v !== 'Falta com retribuição');
      box.querySelector('#paidHours').classList.toggle('hidden', v !== 'Falta com retribuição' || box.querySelector('#paidAbsenceScope').value !== 'Horas');
      box.querySelector('#extra').classList.toggle('hidden', v !== 'Trabalho suplementar');
    }
    select.onchange = fields;
    box.querySelector('#absenceScope').onchange = fields;
    box.querySelector('#paidAbsenceScope').onchange = fields;
    fields();
    box.querySelector('#back').onclick = () => draw(false);

    box.querySelector('#dayForm').onsubmit = ev => {
      ev.preventDefault();
      const formEl = ev.target, a = Object.fromEntries(new FormData(formEl).entries());
      a.breakPunch = formEl.querySelector('[name=breakPunch]').checked;

      if (a.status === 'Falta') {
        if (a.absenceScope === 'Horas') {
          if (!Number.isFinite(hval(a.absenceStart)) || num(a.absenceDuration) <= 0 || num(a.absenceDuration) > 24) {
            return alert('Indica hora de início e duração válidas.');
          }
          delete a.absenceFullMode;
        } else {
          a.absenceScope = 'Dia completo';
          a.absenceFullMode = a.absenceFullMode === 'Jornada de trabalho' ? 'Jornada de trabalho' : 'Dia civil';
          delete a.absenceStart;
          delete a.absenceDuration;
        }
        delete a.paidAbsenceScope;
        delete a.paidAbsenceStart;
        delete a.paidAbsenceDuration;
      } else if (a.status === 'Falta com retribuição') {
        a.absenceScope = a.paidAbsenceScope || 'Dia completo';
        a.absenceStart = a.paidAbsenceStart;
        a.absenceDuration = a.paidAbsenceDuration;
        delete a.absenceFullMode;
        delete a.paidAbsenceScope;
        delete a.paidAbsenceStart;
        delete a.paidAbsenceDuration;
        if (a.absenceScope === 'Horas' && (!Number.isFinite(hval(a.absenceStart)) || num(a.absenceDuration) <= 0 || num(a.absenceDuration) > 24)) {
          return alert('Indica hora de início e duração válidas.');
        }
      } else {
        delete a.absenceScope;
        delete a.absenceFullMode;
        delete a.absenceStart;
        delete a.absenceDuration;
        delete a.paidAbsenceScope;
        delete a.paidAbsenceStart;
        delete a.paidAbsenceDuration;
      }

      if (a.status === 'FHD') {
        if (!Number.isFinite(hval(a.fhdStart)) || !Number.isFinite(hval(a.fhdEnd))) return alert('Indica o início e fim do FHD');
        const start = hval(a.fhdStart), end = hval(a.fhdEnd), sh0 = schedule(d);
        if (!sh0 || rest(d)) return alert('Não existe turno previsto neste dia.');
        let from = start, to = end;
        if (sh0.start >= 19 && from < 12) from += 24;
        if (sh0.start >= 19 && to < 12) to += 24;
        if (to <= from) to += 24;
        if (from < sh0.start - 1e-8 || to > sh0.end + 1e-8) return alert('O FHD deve ficar dentro do horário previsto.');
        const other = dayEntries(k).filter((x, i) => i !== editing && x.status === 'FHD');
        const windows = other.map(x => {
          let u = hval(x.fhdStart), v = hval(x.fhdEnd);
          if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
          if (sh0.start >= 19 && u < 12) u += 24;
          if (sh0.start >= 19 && v < 12) v += 24;
          if (v <= u) v += 24;
          return [u, v];
        }).filter(Boolean);
        if (windows.some(([u, v]) => from < v && to > u)) return alert('Os períodos FHD não podem sobrepor-se.');
        const originalEntries = state.days[k];
        const draft = dayEntries(k).slice();
        if (editing >= 0) draft[editing] = a;
        else draft.push(a);
        state.days[k] = { entries: draft };
        const newHours = fhdHours(d);
        if (originalEntries === undefined) delete state.days[k];
        else state.days[k] = originalEntries;
        if (newHours - fhdHours(d) > fhdBalance() + 1e-8) return alert('Saldo insuficiente no banco de horas.');
        delete a.arrival;
      }
      if (a.status === 'Trabalho suplementar' && (!Number.isFinite(hval(a.extraStart)) || num(a.duration) <= 0 || num(a.duration) > 24)) {
        return alert('Indica hora e duração válidas');
      }
      const entries = dayEntries(k).slice();
      if (!['Trabalho suplementar', 'FHD'].includes(a.status) && entries.some((x, i) => i !== editing && x.status !== 'Trabalho suplementar')) {
        return alert('Já existe uma ocorrência de dia inteiro ou FHD. Edita ou elimina essa ocorrência primeiro.');
      }
      if ((a.status === 'Férias' || a.status === 'Falta') && entries.some((x, i) => i !== editing)) {
        return alert('Férias e faltas são registos de dia inteiro. Elimina primeiro as outras ocorrências.');
      }
      if (entries.some((x, i) => i !== editing && ['Férias', 'Falta'].includes(x.status))) {
        return alert('Este dia está marcado como férias ou falta.');
      }
      if (a.status === 'FHD' && entries.some((x, i) => i !== editing && ['Férias', 'Falta', 'Falta com retribuição'].includes(x.status))) {
        return alert('FHD incompatível com uma falta ou férias neste dia.');
      }
      if (editing >= 0) entries[editing] = a;
      else entries.push(a);
      state.days[k] = { entries };
      save();
      render();
      editing = -1;
      draw(false);
    };
  }
  box.onclick = ev => { if (ev.target === box) box.remove(); };
  draw(false);
}

// Impacto líquido do suplementar: bruto extra - 11% Segurança Social - % efetiva de descontos de IRS no mês simulado.
function simulateExtra() {
  const day = $('#simDate').value, start = $('#simStart').value, duration = num($('#simDuration').value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(hval(start)) || duration <= 0 || duration > 24) {
    $('#simResult').textContent = 'Indica uma data, hora e duração válidas (até 24 horas).';
    return;
  }
  const d = new Date(day + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return;
  const s = state.settings, div = shiftDivisor(s.shift);
  const rate = (num(s.base) + num(s.seniority) * 42.81) * 12 / (div * 52);
  const payment = $('#simPayment').value;
  const result = supplement(d, { status: 'Trabalho suplementar', extraStart: start, duration: String(duration), breakPunch: $('#simPause').checked, payment }, rate);
  const grossDelta = result.pay;
  const monthSummary = calc(d.getFullYear(), d.getMonth() + 1);
  const taxableMonthBase = Math.max(0, monthSummary.gross - monthSummary.subsidy - monthSummary.mealExemptPay);
  const monthIrsRate = effectiveTaxRateFor(taxableMonthBase);
  const ssDelta = grossDelta > 0 ? Math.round(grossDelta * 0.11 * 100) / 100 : 0;
  const irsDelta = grossDelta > 0 ? Math.round(grossDelta * monthIrsRate * 100) / 100 : 0;
  const netDelta = Math.max(0, Math.round((grossDelta - ssDelta - irsDelta) * 100) / 100);
  const irsPctLabel = (monthIrsRate * 100).toFixed(1).replace('.', ',') + '%';
  $('#simResult').innerHTML =
    '<div class="row"><span>Tipo de dia</span><strong>' + (rest(d) ? 'Folga' : 'Trabalho') + '</strong></div>' +
    row('Horas noturnas', result.night.toFixed(2) + ' h') +
    row('Banco de horas', result.bank.toFixed(2) + ' h') +
    row('Valor bruto adicional', eur(grossDelta)) +
    row(`Impacto líquido aproximado (SS 11% + IRS ${irsPctLabel})`, eur(netDelta));
}

function resetAll() {
  if (!confirm('Repor toda a aplicação? Serão apagados os registos, histórico salarial, banco de horas, férias e definições. Esta ação não pode ser anulada.')) return;
  const answer = prompt('Para confirmar a reposição total, escreve REPOR:');
  if (answer !== 'REPOR') return;
  localStorage.removeItem('meusalario_v1');
  location.reload();
}

function resetMonth() {
  const y = month.getFullYear(), m = month.getMonth() + 1, prefix = mk(y, m) + '-';
  const count = Object.keys(state.days).filter(k => k.startsWith(prefix)).length;
  const suggestions = num(state.suggestions[mk(y, m)]);
  if (!count && !suggestions) {
    alert('Este mês já não tem registos para eliminar.');
    return;
  }
  if (!confirm(`Repor ${month.toLocaleDateString('pt-PT', { month: 'long', year: 'numeric' })}?\n\nSerão eliminados ${count} registo(s) do calendário e ${suggestions} sugestão(ões) de melhoria deste mês. Esta ação não pode ser anulada.`)) return;
  for (const k of Object.keys(state.days)) if (k.startsWith(prefix)) delete state.days[k];
  delete state.suggestions[mk(y, m)];
  save();
  render();
}

function applyInterface() {
  const theme = ['modern', 'dark', 'emerald', 'ocean', 'sunset', 'oled'].includes(state.settings.interfaceTheme) ? state.settings.interfaceTheme : 'modern';
  document.documentElement.setAttribute('data-salary-interface', theme);
  document.documentElement.removeAttribute('data-salary-layout');
  let el = document.getElementById('astra-interface-style');
  if (!el) {
    el = document.createElement('style');
    el.id = 'astra-interface-style';
    document.head.appendChild(el);
  }
  el.textContent = `
 :root{--bg:#eaf1f8;--card:#fff;--ink:#1a3149;--muted:#677c8e;--primary:#123d70;--hero2:#246caa;--line:#e9eef4;--radius:18px;--shadow:0 3px 14px #173f6c12}
 body{background:var(--bg)!important;color:var(--ink)!important}main{color:var(--ink)!important;padding-bottom:76px!important}
 .card{background:var(--card)!important;color:var(--ink)!important;border:1px solid var(--line)!important;border-radius:var(--radius)!important;box-shadow:var(--shadow)!important}
 .hero{background:linear-gradient(125deg,var(--primary),var(--hero2))!important;color:#fff!important}.hero .muted{color:#e2eefb!important}
 .muted,.hint{color:var(--muted)!important}.row{border-color:var(--line)!important}header{background:var(--primary)!important}
 nav,#nav{display:none!important}
 .primary{background:var(--primary)!important;color:#fff!important}
 .secondary{background:var(--line)!important;color:var(--primary)!important}
 html[data-salary-interface=modern] .ms-modern-blue-btn{background:var(--primary)!important;color:#ffffff!important;border-color:var(--primary)!important}
 .ms-danger-btn{border:1px solid #c0392b;background:#fff1f0;color:#a52720;font-weight:700;cursor:pointer;padding:8px 10px;border-radius:8px}
 .ms-day-edit-btn{background:#e2efff;color:#124a85;border:0;border-radius:9px;padding:8px 11px;font-weight:700;cursor:pointer}
 .ms-day-del-btn{background:#ffe8e6;color:#a52a2a;border:0;border-radius:9px;padding:8px 11px;font-weight:700;cursor:pointer}
 input,select,textarea{background:var(--card)!important;color:var(--ink)!important;border-color:var(--line)!important}
 .sheet{background:var(--card)!important;color:var(--ink)!important}
 .day.work{background:#e3e7eb!important;color:#16304a!important}.day.rest{background:#ffc988!important;color:#16304a!important}
 .day.holiday{background:#fff09c!important;color:#16304a!important}.day.absent{background:#ffabab!important;color:#16304a!important}
 .day.vacation{background:#b9ebc7!important;color:#16304a!important}.day.extra{background:#a8ceff!important;color:#16304a!important}
 html[data-salary-interface=dark]{--bg:#0b1420;--card:#172536;--ink:#e8f0fb;--muted:#b0c4db;--primary:#173e74;--hero2:#2867bd;--line:#30445b;--radius:18px;--shadow:none}
 html[data-salary-interface=dark] .hero{background:linear-gradient(135deg,#142e59,#2867bd)!important}
 html[data-salary-interface=dark] button,
 html[data-salary-interface=dark] .primary,
 html[data-salary-interface=dark] .secondary,
 html[data-salary-interface=dark] .toggle button,
 html[data-salary-interface=dark] .month button,
 html[data-salary-interface=dark] [data-tab],
 html[data-salary-interface=dark] [data-move],
 html[data-salary-interface=dark] [data-mode],
 html[data-salary-interface=dark] [data-menu-tab],
 html[data-salary-interface=dark] [data-ai-nav],
 html[data-salary-interface=dark] [data-ai-chip]{color:#ffffff!important}
 html[data-salary-interface=dark] .ms-danger-btn,
 html[data-salary-interface=dark] .ms-day-edit-btn,
 html[data-salary-interface=dark] .ms-day-del-btn,
 html[data-salary-interface=dark] #resetAll,
 html[data-salary-interface=dark] #resetMonth,
 html[data-salary-interface=dark] [data-delete-prev],
 html[data-salary-interface=dark] [data-edit],
 html[data-salary-interface=dark] [data-remove]{color:var(--bg)!important}
 html[data-salary-interface=dark] .secondary,
 html[data-salary-interface=dark] .toggle button:not(.active),
 html[data-salary-interface=dark] .month button,
 html[data-salary-interface=dark] [data-ai-chip]{background:#22364e!important;border-color:#3a5370!important}
 html[data-salary-interface=dark] .toggle button.active{background:#2867bd!important;color:#ffffff!important}
 html[data-salary-interface=dark] .day.work{background:#394758!important;color:#eaf1f8!important}
 html[data-salary-interface=dark] .day.rest{background:#946330!important;color:white!important}
 html[data-salary-interface=dark] .day.holiday{background:#a58b2f!important;color:white!important}
 html[data-salary-interface=dark] .day.absent{background:#903e46!important;color:white!important}
 html[data-salary-interface=dark] .day.vacation{background:#26754b!important;color:white!important}
 html[data-salary-interface=dark] .day.extra{background:#275c9a!important;color:white!important}
 html[data-salary-interface=emerald]{--bg:#e9f6f0;--card:#ffffff;--ink:#12382b;--muted:#52796b;--primary:#0f6b4e;--hero2:#1f9d74;--line:#d4ebe1;--radius:18px;--shadow:0 3px 14px #0f6b4e14}
 html[data-salary-interface=ocean]{--bg:#e6f4f8;--card:#ffffff;--ink:#103547;--muted:#4d768a;--primary:#0b5e80;--hero2:#1992b8;--line:#d0e8f0;--radius:20px;--shadow:0 3px 14px #0b5e8014}
 html[data-salary-interface=sunset]{--bg:#fbf3eb;--card:#ffffff;--ink:#3d2415;--muted:#87634d;--primary:#b84a1e;--hero2:#e07438;--line:#f0dfd1;--radius:18px;--shadow:0 3px 14px #b84a1e14}
 html[data-salary-interface=oled]{--bg:#000000;--card:#111317;--ink:#f1f5f9;--muted:#94a3b8;--primary:#1d4ed8;--hero2:#3b82f6;--line:#232832;--radius:18px;--shadow:none}
 html[data-salary-interface=oled] .day.work{background:#262b36!important;color:#f1f5f9!important}
 html[data-salary-interface=oled] .day.rest{background:#8f5a24!important;color:#fff!important}
 html[data-salary-interface=oled] .day.holiday{background:#9c8122!important;color:#fff!important}
 html[data-salary-interface=oled] .day.absent{background:#8a303a!important;color:#fff!important}
 html[data-salary-interface=oled] .day.vacation{background:#1d6b43!important;color:#fff!important}
 html[data-salary-interface=oled] .day.extra{background:#1e4e8c!important;color:#fff!important}
 `;
}

function about() {
  const releases = [
    {
      version: APP_VERSION,
      notes: [
        ['Improve', 'Experiência Premium com transições suaves, cartões refinados, botões responsivos e animações acessíveis.'],
        ['Fix', 'A opção Instalar aplicação abre corretamente a página de instalação e apresenta instruções quando o navegador não disponibiliza instalação automática.'],
          ['Add', 'Simulador de aumento salarial com resultado estimado e diferença líquida.'],
          ['Add', 'Atalho na página inicial ("Clique aqui para alterar o seu base!") quando o salário base é igual a 1000 €, direcionando para as Definições.'],
        ['Add', 'Mini-popup temporário na parte inferior ao copiar o link com o logótipo da aplicação e indicação "Link copiado".'],
        ['Improve', 'Na interface Dark Premium, cor do texto ajustada para a cor do fundo nos botões de repor aplicação/mês, eliminar no histórico salarial e editar/eliminar nos registos diários.'],
        ['Improve', 'Removidos os atalhos de Messenger e Instagram do ecrã de partilha da aplicação e ajustados botões e aparências.']
      ]
    },
    {
      version: '11.3.7',
      notes: [
        ['Add', 'Na marcação de Falta com Dia completo no calendário, nova caixa para escolher entre Dia civil (00:00–24:00) e Jornada de trabalho (com cálculo por jornada nos turnos 3.º, 4.º e 5.º).'],
        ['Add', 'Comparação direta de dois meses no chat do Assistente de Cálculos (ex.: "julho vs agosto" ou "diferença do mês passado para este"), médias e picos anuais, consulta de feriados da fábrica no mês e respostas sobre perfil ativo e regras da aplicação.'],
        ['Add', 'Persistência do histórico do chat durante a sessão entre mudanças de ecrã, botão Limpar na conversa, atalhos para mudar o mês ativo e abrir o ecrã relevante e simulação de objetivos líquidos e horas/faltas.'],
        ['Improve', 'Passo a passo do IRS na IA passa a incluir o salário base (e respetivas parcelas ativas), omitindo o subsídio de alimentação quando não há subsídio no período.'],
        ['Improve', 'Detalhes do vencimento e Início passam a ocultar rubricas a zero (diuturnidades, subsídio de alimentação sem valor, prémio 4.º turno, noturnas suplementares, trabalho suplementar pago, sugestões, faltas e ajuste de turno).'],
        ['Improve', 'Respostas do Assistente de Cálculos reestruturadas em português de Portugal de forma mais curta, direta e estruturada.']
      ]
    },
    {
      version: '11.2',
      notes: [
        ['Add', 'Novo 3° Turno (segunda a quinta das 23:00 às 06:00 e sexta das 23:00 às 08:30, divisor 37,5h) e nomenclatura atualizada para 1° Turno, 2° Turno, 3° Turno, 4° Turno e 5° Turno.'],
        ['Improve', 'Subsídio de alimentação de 8,50 €/dia com 6,15 € isentos de IRS e 2,35 € tributados no IRS, além do comparador de turnos com resumo e vista detalhada.']
      ]
    },
    {
      version: '11.1',
      notes: [
        ['Improve', 'Separação automática do cálculo de IRS nas horas noturnas entre os dias 16 ao fim do mês anterior e os dias 1 a 15 do mês atual.'],
        ['Improve', 'Detalhe do vencimento com discriminação das duas metades de noturnas e respetiva retenção de IRS.']
      ]
    },
    {
      version: '10.3',
      notes: [
        ['Add', 'Opção de subsídio de alimentação nas Definições (8,50 € por dia), com escolha de 1, 2, 3, 4 ou Todos os dias.'],
        ['Add', 'Envio anónimo de sugestões de melhoria ligado diretamente ao Google Sheets.']
      ]
    },
    {
      version: '10.2',
      notes: [
        ['Improve', 'Banco de horas focado na entrada manual de horas (ex.: saldo inicial), com saídas geridas diretamente pelo FHD no calendário.']
      ]
    },
    {
      version: '10.1',
      notes: [
        ['Improve', 'Histórico salarial simplificado com opção expansível "+ Mais opções" (diuturnidades, turno, dependentes e estado civil).'],
        ['Improve', 'Definições e Acerca da aplicação mantidos separados no menu.']
      ]
    },
    {
      version: '10.0',
      notes: [
        ['Add', 'Novo Turno Normal (segunda a sexta, sem subsídio de turno).'],
        ['Add', 'Menu completo acessível ao clicar no logótipo em cima à esquerda.'],
        ['Add', 'Separadores dedicados para Banco de Horas, Férias, Simulador de Trabalho Suplementar e Sugestões.'],
        ['Add', 'Assistente IA integrado para esclarecer dúvidas sobre os cálculos da aplicação.']
      ]
    },
    { version: '9.8', notes: [['Fix', 'Substituído o feriado da Sexta-feira Santa pela Segunda-feira de Páscoa no calendário da fábrica.'], ['Fix', 'Corrigida a contagem noturna nas transições entre férias e feriados, incluindo Natal e jornadas que atravessam a meia-noite.']] },
    { version: '9.7', notes: [['Improve', 'Calendário com marcação diagonal de faltas remuneradas por horas e trabalho suplementar inferior a 3 horas.'], ['Improve', 'Duas ocorrências no mesmo dia com cores distintas.']] },
    { version: '9.6', notes: [['Add', 'Seleção múltipla de faltas com retribuição por dia completo ou por horas.'], ['Add', 'Botão de reposição geral da aplicação com dupla confirmação.']] },
    {
      version: '9.5',
      notes: [
        ['Add', 'Contadores de visualizações totais e visitantes únicos com Google Analytics 4.'],
        ['Add', 'Atualização diária automática das estatísticas.'],
        ['Add', 'Consentimento para estatísticas de utilização.'],
        ['Improve', 'Contadores posicionados acima do Histórico de versões.'],
        ['Improve', 'Credenciais protegidas em GitHub Secrets.']
      ]
    }
  ];
  const releaseNotes = notes => notes.map(([type, text]) => `<p style="margin:8px 0"><b>${type}</b> - ${text}</p>`).join('');
  return `<h1>Sobre a aplicação</h1><div class="card" style="text-align:center"><div style="display:flex;justify-content:center;align-items:center;min-height:56px">${appLogoMarkup(52)}</div><h2 style="margin:8px 0">Meu Salário</h2><b>Release ${APP_VERSION} · Horizon 🌅</b><p class="muted">Versão ${APP_VERSION}</p></div><div class="card">${row('Criado e desenvolvido por', 'Helder')}${row('Idealizado por', 'Pedro')}${row('Testado por', 'Mário')}${row('Plataformas', 'Android · iPhone · Web')}${row('Alojamento', 'GitHub Pages')}</div><div id="aboutAnalyticsCounters"></div><div class="card"><h2>Histórico de versões</h2><h3>Release atual · ${APP_VERSION}</h3>${releaseNotes(releases[0].notes)}<h3>Versões anteriores</h3>${releases.slice(1).map(r => `<details style="border-bottom:1px solid #dde5ee;padding:11px 0"><summary style="cursor:pointer;font-weight:700">Release ${r.version}</summary><div style="padding:8px 0 2px 10px">${r.notes.length ? releaseNotes(r.notes) : '<p>Notas desta versão ainda não registadas.</p>'}</div></details>`).join('')}</div><div class="card"><h2>Privacidade</h2><p>Os registos de salário, calendário e preferências são guardados localmente no navegador deste dispositivo. Não existe sincronização automática entre dispositivos.</p><p>Limpar os dados do navegador pode eliminar os registos. Utiliza a opção de exportação nas Definições para guardar uma cópia de segurança.</p><p>O código da aplicação é publicado no GitHub Pages; os registos pessoais guardados no navegador não são incluídos nessa publicação.</p></div>`;
}

function bindBankEvents() {
  const bManual = $('#bankManualForm');
  if (bManual) {
    bManual.onsubmit = e => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target).entries());
      const hours = Number(f.hours);
      if (!f.date || !Number.isFinite(hours) || hours <= 0 || hours > 999) return alert('Indica uma data e horas válidas.');
      state.bankManual.push({ date: f.date, hours, note: f.note || '' });
      save();
      render();
    };
  }
  document.querySelectorAll('[data-remove-manual]').forEach(b => b.onclick = () => {
    if (!confirm('Eliminar esta adição manual?')) return;
    const i = Number(b.dataset.removeManual);
    const old = state.bankManual[i];
    const balance = bankLedger().reduce((n, x) => n + x.hours, 0);
    if (balance - num(old.hours) < -1e-8) return alert('Não podes eliminar esta adição: o banco de horas ficaria com saldo negativo.');
    state.bankManual.splice(i, 1);
    save();
    render();
  });
}

function salaryRaiseView(){
 const p=profileForCalendarMonth(mk(month.getFullYear(),month.getMonth()+1));
 return `${monthBar()}<h1>Simulador de aumento salarial</h1><div class="card"><label>Tipo de aumento</label><select id="raiseType"><option value="percent">Percentagem (%)</option><option value="euros">Valor em euros (€)</option></select><label>Valor</label><input id="raiseValue" inputmode="decimal" value="5"><button id="raiseCalculate" type="button" class="primary">Calcular</button><div id="raiseResult" aria-live="polite"></div></div>`;
}
function calculateRaise(){
 const raw=$('#raiseValue').value.trim().replace(',','.');const value=Number(raw),type=$('#raiseType').value;
 if(!raw||!Number.isFinite(value)||value<0||value>100000)return alert('Indica um aumento válido.');
 const y=month.getFullYear(),m=month.getMonth()+1,ym=mk(y,m),base=num(profileForCalendarMonth(ym).base);
 const newBase=type==='percent'?base*(1+value/100):base+value;
 if(!(newBase>0)||newBase>1000000)return alert('Valor fora dos limites.');
 const before=calc(y,m),original=state.settings,history=state.previousSalaries;let after;
 try{state.settings={...original,base:String(newBase)};state.previousSalaries=history.map(x=>({...x,months:x.months.filter(v=>v!==ym)}));after=calc(y,m)}
 finally{state.settings=original;state.previousSalaries=history}
 $('#raiseResult').innerHTML='<div class="card" style="margin-top:16px;border:1px solid var(--line);background:var(--card)"><h2>Resultado estimado</h2>'+row('Novo salário base',eur(newBase))+row('Novo salário bruto',eur(after.gross))+row('Novo IRS',eur(after.irs))+row('Nova Segurança Social',eur(after.ss))+row('Novo salário líquido',eur(after.net))+'<div style="margin-top:12px;padding:13px;border-radius:12px;background:var(--bg);font-size:17px">'+row('Diferença líquida',fmtSignedEur(after.net-before.net))+'</div></div>';
}
// Experiência Premium: camada visual independente dos cálculos e dos registos.
function applyPremiumExperience(){
 let style=document.getElementById('ms-premium-style');
 if(!style){style=document.createElement('style');style.id='ms-premium-style';document.head.appendChild(style)}
 if(style.dataset.version==='2')return;
 style.dataset.version='2';
 style.textContent=`
 :root{--premium-ease:cubic-bezier(.2,.8,.2,1);--premium-glow:rgba(62,128,231,.16)}
 body{background:var(--bg,#eef3f9)!important;color:var(--ink,#203149)!important;font-family:Inter,system-ui,-apple-system,'Segoe UI',sans-serif!important;letter-spacing:-.012em}
 main,#view{max-width:760px!important;margin-left:auto!important;margin-right:auto!important}
 #view{padding-bottom:36px!important;animation:premium-arrive .35s var(--premium-ease) both}
 @keyframes premium-arrive{from{opacity:.25;transform:translateY(14px)}to{opacity:1;transform:translateY(0)}}
 header{min-height:76px!important;padding:16px clamp(16px,4vw,32px)!important;background:linear-gradient(115deg,var(--primary,#153d73),var(--hero2,#226aa9))!important;border-bottom:1px solid rgba(255,255,255,.18);box-shadow:0 12px 35px rgba(7,31,63,.18)!important}
 #ms-visible-menu{background:rgba(255,255,255,.15)!important;border:1px solid rgba(255,255,255,.32)!important;border-radius:14px!important;padding:12px 17px!important;box-shadow:inset 0 1px rgba(255,255,255,.15);font-weight:800!important}
 #ms-header-credit,.credit{font-size:12px!important;letter-spacing:.02em;opacity:.95}
 #view>h1{font-size:clamp(24px,5vw,32px)!important;letter-spacing:-.045em!important;font-weight:850!important;margin:20px 0!important}
 #view>.month{margin:12px 0 22px!important;padding:8px!important;background:var(--card,#fff)!important;border:1px solid var(--line,#e1e8f0)!important;border-radius:20px!important;box-shadow:0 7px 24px rgba(16,46,84,.055)!important}
 .month button{width:42px!important;height:42px!important;border-radius:13px!important;background:var(--line,#e8eff7)!important;color:var(--primary,#153d73)!important;font-size:24px!important}
 .month b{font-size:15px!important;font-weight:800!important;letter-spacing:.01em}
 .card{border-radius:22px!important;padding:clamp(17px,3.5vw,26px)!important;margin:14px 0!important;border:1px solid var(--line,#e1e8f0)!important;box-shadow:0 10px 34px rgba(14,40,74,.085)!important;overflow:hidden}
 .card.hero{position:relative!important;padding:30px clamp(22px,5vw,38px)!important;border-radius:27px!important;background:linear-gradient(125deg,#092c54 0%,var(--primary,#16487c) 55%,var(--hero2,#2278ac) 100%)!important;color:#fff!important;box-shadow:0 18px 42px rgba(12,55,104,.27)!important;min-height:230px}
 .card.hero:before{content:'';position:absolute;pointer-events:none;width:240px;height:240px;right:-70px;top:-105px;border-radius:50%;border:34px solid rgba(255,255,255,.075)}
 .card.hero:after{content:'';position:absolute;pointer-events:none;width:170px;height:170px;right:15%;bottom:-130px;border-radius:50%;background:rgba(255,255,255,.05)}
 .hero .big{font-size:clamp(38px,9vw,61px)!important;font-weight:850!important;letter-spacing:-.06em!important;line-height:1.1!important;margin:17px 0 26px!important;position:relative;z-index:1}
 .hero .muted{font-size:12px!important;text-transform:uppercase!important;letter-spacing:.15em!important;font-weight:800!important;color:#dceeff!important}
 .hero .row{border-color:rgba(255,255,255,.2)!important;position:relative;z-index:1;font-size:14px}
 .hero .row strong{color:#fff!important}
 .grid{gap:14px!important}.grid .card{min-height:130px!important;margin:0!important;display:flex;flex-direction:column;justify-content:center}
 .metric{font-size:clamp(25px,5vw,34px)!important;font-weight:850!important;letter-spacing:-.04em!important;margin-top:7px!important;color:var(--primary,#175c9d)!important}
 .muted,.hint{font-size:13px!important;line-height:1.55!important}
 h2{font-size:19px!important;letter-spacing:-.035em!important;font-weight:800!important}
 h3{letter-spacing:-.025em!important}
 .row{padding:11px 0!important;align-items:center!important;gap:10px!important;border-color:var(--line,#e5ebf3)!important}
 .row strong{font-variant-numeric:tabular-nums;font-weight:800!important}
 .primary,.secondary{min-height:46px!important;border-radius:13px!important;font-weight:750!important;padding:12px 16px!important}
 .primary{box-shadow:0 7px 18px var(--premium-glow)!important}
 input:not([type=checkbox]),select,textarea{min-height:45px!important;border-radius:12px!important;padding:11px 13px!important;border:1px solid var(--line,#d9e3ef)!important;box-sizing:border-box}
 label{font-weight:700!important;margin:14px 0 6px!important}
 .days{gap:6px!important}.day{border-radius:12px!important;min-height:42px!important;font-weight:800!important;border:1px solid rgba(45,75,104,.08)!important;box-shadow:inset 0 1px rgba(255,255,255,.15)}
 .week{margin-bottom:9px!important}.week span{font-weight:800!important;font-size:11px!important}
 .legend{gap:8px!important}.legend span{background:var(--card,#fff);border:1px solid var(--line,#e5ebf3);padding:7px 9px;border-radius:999px;font-size:11px}
 .modal{backdrop-filter:blur(8px);animation:premium-backdrop .2s ease both}
 .sheet{border-radius:26px 26px 0 0!important;padding:26px 22px!important;box-shadow:0 -15px 55px rgba(0,0,0,.18)!important;animation:premium-sheet .32s var(--premium-ease) both}
 @keyframes premium-backdrop{from{opacity:0}to{opacity:1}}@keyframes premium-sheet{from{transform:translateY(30px);opacity:.6}to{transform:translateY(0);opacity:1}}
 .primary,.secondary,.month button,.day,#ms-visible-menu{transition:transform .17s var(--premium-ease),filter .2s,box-shadow .2s!important}
 .primary:active,.secondary:active,.month button:active,.day:active,#ms-visible-menu:active{transform:scale(.96)!important}
 .primary:hover,.secondary:hover{filter:brightness(1.05)}
 button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible{outline:3px solid #61a6f4!important;outline-offset:2px!important}
 @media(min-width:760px){.card:not(.hero):hover{box-shadow:0 16px 42px rgba(14,40,74,.12)!important}.sheet{border-radius:24px!important}}
 @media(max-width:380px){.grid{gap:8px!important}.card{padding:15px!important}.day{min-height:36px!important}.hero .big{font-size:35px!important}}
 @media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}}
 `;
}
function render() {
  try {
    applyInterface();
    applyPremiumExperience();
    syncSnowEffect();
    bindHeaderLogoMenu();
    playHeaderSantaIntro();
    const v = $('#view');
    if (!v) return;
    const views = {
      home,
      calendar,
      salary,
      compare: compareShiftsView,
      bank: bankView,
      vacations: vacationsView,
      simulator: simulatorView,
      annual,
      feedback: feedbackView,
      settings,
      about,
      share: shareView, install: installView, raise:salaryRaiseView
    };
    const viewFn = views[tab] || home;
    v.innerHTML = viewFn();

    v.querySelectorAll('[data-move]').forEach(b => b.onclick = () => {
      month = new Date(month.getFullYear(), month.getMonth() + Number(b.dataset.move), 1);
      render();
    });
    v.querySelectorAll('[data-tab]').forEach(b => {
      b.onclick = () => {
        goPage(b.dataset.tab);
      };
      if (b.hasAttribute('tabindex')) {
        b.onkeydown = ev => {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            goPage(b.dataset.tab);
          }
        };
      }
    });
    v.querySelectorAll('[data-day]').forEach(b => b.onclick = () => {
      if (multiSelect && tab === 'calendar') {
        const k = b.dataset.day;
        if (selectedDays.has(k)) selectedDays.delete(k);
        else selectedDays.add(k);
        render();
      } else {
        showDay(b.dataset.day);
      }
    });

if (tab === 'install') {
  const button = $('#installPageButton');
  if (button) {
    button.onclick = async () => {
      // Instalação depende da disponibilidade do evento do navegador.
      let msg = $('#installStatusMsg');
      if (!msg) {
        msg = document.createElement('p');
        msg.id = 'installStatusMsg';
        msg.className = 'muted';
        msg.style.marginTop = '10px';
        button.insertAdjacentElement('afterend', msg);
      }

      if (installPromptEvent) {
        const e = installPromptEvent;
        installPromptEvent = null;
        await e.prompt();
        const choice = await e.userChoice;
        msg.textContent = choice?.outcome === 'accepted'
          ? 'Instalação iniciada.'
          : 'Instalação cancelada pelo utilizador.';
      } else {
        msg.innerHTML = 'O navegador não disponibilizou a instalação automática neste momento. No Chrome/Edge, abre o menu <b>⋮</b> e escolhe <b>Instalar aplicação</b> (ou <b>Adicionar ao ecrã principal</b>). No iPhone/iPad (Safari), toca em <b>Partilhar</b> e escolhe <b>Adicionar ao ecrã principal</b>.';
      }
    };
  }
}
if (tab === 'share') {
      const a = $('#shareNative'), b = $('#copyLink');
      if (a) a.onclick = shareNative;
      if (b) b.onclick = copyLink;
    }
    if (tab === 'compare') {
      const selA = $('#compareShiftA');
      const selB = $('#compareShiftB');
      const btnDetails = $('#toggleCompareDetails');
      if (selA) selA.onchange = e => { compareShiftA = e.target.value; render(); };
      if (selB) selB.onchange = e => { compareShiftB = e.target.value; render(); };
      if (btnDetails) btnDetails.onclick = () => { compareDetailsOpen = !compareDetailsOpen; render(); };
    }

    if(tab==='raise'){const b=$('#raiseCalculate');if(b)b.onclick=calculateRaise;}
      if (tab === 'simulator') {
      const sim = $('#simulate');
      if (sim) sim.onclick = simulateExtra;
    }

    if (tab === 'bank') {
      bindBankEvents();
    }

    if (tab === 'vacations') {
      const vac = $('#vacationAllowance');
      if (vac) vac.onchange = e => {
        state.vacationAllowance[month.getFullYear()] = Number(e.target.value);
        save();
        render();
      };
    }

    if (tab === 'feedback') {
      const fbForm = $('#appFeedbackForm');
      if (fbForm) {
        fbForm.onsubmit = async ev => {
          ev.preventDefault();
          const data = Object.fromEntries(new FormData(ev.target).entries());
          const msg = (data.message || '').trim();
          if (!msg) return;
          const submitBtn = ev.target.querySelector('button[type="submit"]');
          if (submitBtn) submitBtn.disabled = true;
          const entry = {
            date: new Date().toLocaleDateString('pt-PT'),
            category: data.category || 'Outro',
            area: data.area || 'Geral',
            message: msg,
            sentRemote: false
          };
          if (FEEDBACK_ENDPOINT) {
            try {
              await fetch(FEEDBACK_ENDPOINT, {
                method: 'POST',
                mode: 'no-cors',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: JSON.stringify({ ...entry, appVersion: APP_VERSION })
              });
              entry.sentRemote = true;
            } catch {}
          }
          state.appFeedback.push(entry);
          save();
          render();
          const st = $('#feedbackStatus');
          if (st) st.innerHTML = '<p style="color:#0f6b4e;font-weight:700">Obrigado! A tua sugestão foi registada com sucesso!</p>';
        };
      }
    }

    if (tab === 'calendar') {
      const multi = $('#multiMode');
      if (multi) multi.onchange = e => { multiSelect = e.target.checked; if (!multiSelect) selectedDays.clear(); render(); };
      const clear = $('#multiClear');
      if (clear) clear.onclick = () => { selectedDays.clear(); render(); };
      const multiStatus = $('#multiStatus'), absScope = $('#multiAbsenceScope'), paidScope = $('#multiPaidScope');
      const togglePaid = () => {
        const stVal = multiStatus?.value;
        const absBox = $('#multiAbsenceBox');
        const absFullWrap = $('#multiAbsenceFullModeWrap');
        const absHoursWrap = $('#multiAbsenceHoursWrap');
        const paid = $('#multiPaidFields'), hours = $('#multiPaidHours'), extraBox = $('#multiExtraFields');
        if (absBox) absBox.style.display = stVal === 'Falta' ? '' : 'none';
        if (absFullWrap) absFullWrap.style.display = stVal === 'Falta' && absScope?.value === 'Dia completo' ? '' : 'none';
        if (absHoursWrap) absHoursWrap.style.display = stVal === 'Falta' && absScope?.value === 'Horas' ? '' : 'none';
        if (paid) paid.style.display = stVal === 'Falta com retribuição' ? '' : 'none';
        if (hours) hours.style.display = stVal === 'Falta com retribuição' && paidScope?.value === 'Horas' ? '' : 'none';
        if (extraBox) extraBox.style.display = stVal === 'Trabalho suplementar' ? '' : 'none';
      };
      if (multiStatus) multiStatus.onchange = togglePaid;
      if (absScope) absScope.onchange = togglePaid;
      if (paidScope) paidScope.onchange = togglePaid;
      togglePaid();

      const apply = $('#multiApply');
      if (apply) apply.onclick = () => {
        if (!selectedDays.size) return alert('Seleciona os dias primeiro.');
        const status = $('#multiStatus').value;
        const details = {};
        if (status === 'Falta') {
          details.absenceScope = absScope?.value || 'Dia completo';
          if (details.absenceScope === 'Horas') {
            details.absenceStart = $('#multiAbsenceStart').value;
            details.absenceDuration = $('#multiAbsenceDuration').value;
            if (!Number.isFinite(hval(details.absenceStart)) || num(details.absenceDuration) <= 0 || num(details.absenceDuration) > 24) {
              return alert('Indica uma hora de início e uma duração válidas.');
            }
          } else {
            details.absenceScope = 'Dia completo';
            details.absenceFullMode = $('#multiAbsenceFullMode')?.value === 'Jornada de trabalho' ? 'Jornada de trabalho' : 'Dia civil';
          }
        } else if (status === 'Falta com retribuição') {
          details.absenceScope = paidScope.value;
          if (details.absenceScope === 'Horas') {
            details.absenceStart = $('#multiPaidStart').value;
            details.absenceDuration = $('#multiPaidDuration').value;
            if (!Number.isFinite(hval(details.absenceStart)) || num(details.absenceDuration) <= 0 || num(details.absenceDuration) > 24) {
              return alert('Indica uma hora de início e uma duração válidas.');
            }
          }
        } else if (status === 'Trabalho suplementar') {
          details.extraStart = $('#multiExtraStart').value;
          details.duration = $('#multiExtraDuration').value;
          details.breakPunch = Boolean($('#multiExtraPause')?.checked);
          details.payment = $('#multiExtraPayment').value;
          if (!Number.isFinite(hval(details.extraStart)) || num(details.duration) <= 0 || num(details.duration) > 24) {
            return alert('Indica uma hora de início e uma duração válidas.');
          }
        }
        const result = applyDays(status, [...selectedDays], details);
        if (!result.ok) return alert(result.msg);
        selectedDays.clear();
        multiSelect = false;
        render();
      };

      const mBtn = $('#calendarMonthly'), yBtn = $('#calendarYearly');
      if (mBtn) mBtn.onclick = () => { calendarAnnual = false; render(); };
      if (yBtn) yBtn.onclick = () => { calendarAnnual = true; render(); };

      const rMonth = $('#resetMonth');
      if (rMonth) rMonth.onclick = resetMonth;

      const k = mk(month.getFullYear(), month.getMonth() + 1);
      if (!calendarAnnual) {
        const minus = $('#minus'), plus = $('#plus');
        if (minus) minus.onclick = () => { state.suggestions[k] = Math.max(0, num(state.suggestions[k]) - 1); save(); render(); };
        if (plus) plus.onclick = () => { state.suggestions[k] = Math.min(5, num(state.suggestions[k]) + 1); save(); render(); };
      }
    }

    if (tab === 'annual') {
      v.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => { annualMode = b.dataset.mode; render(); });
    }

    if (tab === 'settings') {
      const resetButton = $('#resetAll');
      if (resetButton) resetButton.onclick = resetAll;

      const toggleExtraBtn = $('#togglePrevExtra');
      if (toggleExtraBtn) {
        toggleExtraBtn.onclick = () => {
          prevExtraOpen = !prevExtraOpen;
          render();
        };
      }

      const prevForm = $('#prevSalaryForm');
      if (prevForm) {
        prevForm.onsubmit = ev => {
          ev.preventDefault();
          const formData = new FormData(ev.target);
          const chosenMonths = formData.getAll('prevMonths');
          const res = addPreviousSalary(
            formData.get('base'),
            formData.get('shift') ?? state.settings.shift,
            formData.get('seniority') ?? state.settings.seniority,
            chosenMonths,
            {
              depend: formData.get('depend') ?? state.settings.depend,
              marital: formData.get('marital') ?? state.settings.marital
            }
          );
          if (!res.ok) return alert(res.msg);
          prevExtraOpen = false;
          render();
        };
      }
      document.querySelectorAll('[data-delete-prev]').forEach(b => b.onclick = () => {
        if (!confirm('Eliminar este registo de salário base anterior?')) return;
        state.previousSalaries.splice(Number(b.dataset.deletePrev), 1);
        save();
        render();
      });

      const mealSel = $('#mealAllowance');
      const toggleMealDays = () => {
        const wrap = $('#mealDaysWrap');
        if (wrap && mealSel) wrap.classList.toggle('hidden', mealSel.value !== 'true');
      };
      if (mealSel) mealSel.onchange = toggleMealDays;
      toggleMealDays();

      const update = () => {
        const yf = $('#youthFields'), ySel = $('#youth');
        if (yf && ySel) yf.classList.toggle('hidden', ySel.value !== 'true');
      };
      const ySel = $('#youth');
      if (ySel) ySel.onchange = update;
      update();

      const themeSel = $('#interfaceTheme');
      if (themeSel) {
        themeSel.onchange = () => {
          const nextTheme = ['modern', 'dark', 'emerald', 'ocean', 'sunset', 'oled'].includes(themeSel.value)
            ? themeSel.value
            : 'modern';
          state.settings.interfaceTheme = nextTheme;
          save();
          applyInterface();
        };
      }

      const snowBox = $('#settingsForm [name="snowEffect"]');
      if (snowBox) {
        snowBox.onchange = () => {
          state.settings.snowEffect = snowBox.checked ? 'true' : 'false';
          save();
          syncSnowEffect();
        };
      }

      const sForm = $('#settingsForm');
      if (sForm) {
        sForm.onsubmit = x => {
          x.preventDefault();
          const raw = Object.fromEntries(new FormData(x.target).entries());
          raw.shift = VALID_SHIFTS.includes(+raw.shift) ? String(+raw.shift) : state.settings.shift;
          raw.mealAllowance = raw.mealAllowance === 'true' ? 'true' : 'false';
          if (!['1', '2', '3', '4', 'all'].includes(String(raw.mealAllowanceDays))) {
            raw.mealAllowanceDays = 'all';
          }
          raw.snowEffect = x.target.querySelector('[name=snowEffect]')?.checked ? 'true' : 'false';
          state.settings = { ...state.settings, ...raw };
          save();
          tab = 'home';
          render();
        };
      }

      const exp = $('#export');
      if (exp) {
        exp.onclick = () => {
          const a = document.createElement('a');
          const u = URL.createObjectURL(new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' }));
          a.href = u;
          a.download = 'meusalario-backup.json';
          a.click();
          setTimeout(() => URL.revokeObjectURL(u), 2000);
        };
      }

      const imp = $('#import');
      if (imp) {
        imp.onchange = async x => {
          try {
            const f = x.target.files[0];
            if (!f) return;
            const d = JSON.parse(await f.text());
            if (!d.settings || !d.days) throw Error('Formato inválido');
            state.settings = { ...state.settings, ...d.settings };
            if (!['true', 'false'].includes(String(state.settings.snowEffect))) {
              state.settings.snowEffect = 'true';
            }
            state.days = d.days;
            state.suggestions = d.suggestions || {};
            state.bankUsage = Array.isArray(d.bankUsage) ? d.bankUsage : [];
            state.bankManual = Array.isArray(d.bankManual) ? d.bankManual : [];
            state.vacationAllowance = d.vacationAllowance || {};
            state.previousSalaries = Array.isArray(d.previousSalaries) ? d.previousSalaries : [];
            state.appFeedback = Array.isArray(d.appFeedback) ? d.appFeedback : [];
            normalizePreviousSalaries();
            save();
            render();
            alert('Dados importados.');
          } catch (e) {
            alert('Erro: ' + e.message);
          }
        };
      }
    }

    renderAiAssistant();
  } catch (err) {
    const v = $('#view');
    if (v) v.innerHTML = `<div class="card"><h2>Aviso</h2><p>Ocorreu um erro ao renderizar: ${escapeHtml(err?.message || String(err))}</p><button type="button" class="primary" onclick="location.reload()">Recarregar</button></div>`;
  }
}

render();
fetch('rules.json?v=5.5')
  .then(r => { if (!r.ok) throw Error('Regras não encontradas'); return r.json(); })
  .then(x => { rules = { ...DEFAULT_RULES, ...x, holidays: factoryHolidays(x.holidays) }; render(); })
  .catch(() => { rules = { ...DEFAULT_RULES, holidays: factoryHolidays(DEFAULT_RULES.holidays) }; render(); });

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(console.warn);
}
