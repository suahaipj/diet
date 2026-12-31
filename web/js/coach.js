// 코치 탭: 메신저처럼 말·사진을 보내면 코치가 답하고, 말 속의 기록(식단·운동·체중·인바디·영양제·생리·메모)을
// 확인 카드로 보여 줌. 카드에서 '저장'을 눌러야 시트에 들어감(지시서 4-5, 2026-12-31 사용자 요청으로 사진·글 식단 채팅을 합침).
// 대화는 이 기기에만 저장함(시트 탭 없음). 사진은 어디에도 저장하지 않음.
import {
  MEALS, NUTRIENTS, mealForTime, localTimeString, localDateString, realDateString, realDateFor, isNightMode,
} from './calc.js';
import { esc, fmt, openSheet, toast, $ } from './ui.js';
import * as store from './store.js';
import { callApi, errorText } from './api.js';
import { openExerciseForm } from './forms.js';
import { coachSvg, ANIMALS, MOODS, TONES } from './character.js';

const CHAT_KEY = 'diet-app-coach-chat';
const OLD_CHAT_KEY = 'diet-app-meal-chat'; // 3단계의 사진·글 식단 채팅 (코치로 합치며 안 씀)
const MAX_MESSAGES = 60;
const HISTORY_SEND = 12;    // 코치에게 함께 보내는 최근 대화 수 (제안값)
const MAX_SIDE = 1024;      // 보내기 전에 사진 긴 변을 이 크기로 줄임 (제안값)
const JPEG_QUALITY = 0.8;
const PORTIONS = [0.5, 1, 1.5, 2];
const MEAL_TIME = { 아침: '08:00', 점심: '12:30', 저녁: '18:30' }; // 끼니만 말했을 때 쓰는 시각 (제안값)
const DOW = ['일', '월', '화', '수', '목', '금', '토'];
const BODY_KEYS = [
  ['체중_kg', '체중', 'kg'], ['골격근량_kg', '골격근량', 'kg'], ['체지방량_kg', '체지방량', 'kg'],
  ['체지방률_%', '체지방률', '%'], ['기초대사량_kcal', '기초대사량', 'kcal'], ['내장지방레벨', '내장지방', ''],
];

let chat = readChat();
const photoUrls = new Map(); // 이번에 연 동안만 보이는 사진 미리보기 (저장 안 함)
let pendingPhoto = null;     // { base64, preview }
let sending = false;
let root = null;             // 코치 탭 요소

function readChat() {
  try {
    const c = JSON.parse(localStorage.getItem(CHAT_KEY) || 'null');
    if (c && Array.isArray(c.messages)) return c;
  } catch (e) { /* 무시 */ }
  return { messages: [] };
}
function saveChat() {
  chat.messages = chat.messages.slice(-MAX_MESSAGES);
  try { localStorage.setItem(CHAT_KEY, JSON.stringify(chat)); } catch (e) { /* 저장 공간 부족 */ }
}
/** 연결 설정을 지울 때 함께 지움 */
export function clearCoachChat() {
  chat = { messages: [] };
  try { localStorage.removeItem(CHAT_KEY); localStorage.removeItem(OLD_CHAT_KEY); } catch (e) { /* 무시 */ }
}

// ---------------------------------------------------------------- 코치 설정 (프로필 탭: 코치 동물·이름·말투)

export function coachProfile() {
  const p = store.state.profile || {};
  const animal = ANIMALS.includes(p['코치 동물']) ? p['코치 동물'] : '';
  return { animal, name: p['코치 이름'] || animal || '코치', tone: TONES.includes(p['코치 말투']) ? p['코치 말투'] : '다정함' };
}

function setupHtml(cur, { sheet } = {}) {
  return `<form class="coach-setup" novalidate>
    ${sheet ? '' : '<h2 class="page-title">코치 고르기</h2><p class="hint">함께할 코치를 골라 주셈. 설정에서 언제든 바꿀 수 있고, 바꿔도 대화와 기록은 그대로임</p>'}
    <div class="coach-pick" role="radiogroup" aria-label="코치 동물">
      ${ANIMALS.map((a) => `<label class="coach-opt"><input type="radio" name="animal" value="${a}" ${a === (cur.animal || '수달') ? 'checked' : ''}>
        <span class="coach-opt-face">${coachSvg(a, '기본')}</span><span>${a}</span></label>`).join('')}
    </div>
    <label class="field">이름<input name="name" maxlength="20" value="${esc(cur.animal ? cur.name : '')}" placeholder="예: 몽실이"></label>
    <div class="field"><span>말투</span><div class="seg" role="radiogroup" aria-label="말투">
      ${TONES.map((t) => `<label><input type="radio" name="tone" value="${t}" ${t === cur.tone ? 'checked' : ''}><span>${t}</span></label>`).join('')}
    </div></div>
    <button type="submit" class="btn primary">${sheet ? '저장' : '이 코치로 시작'}</button>
  </form>`;
}

async function submitSetup(form) {
  const animal = form.elements.animal.value;
  const items = { '코치 동물': animal, '코치 이름': form.elements.name.value.trim() || animal, '코치 말투': form.elements.tone.value };
  const btn = form.querySelector('[type=submit]');
  btn.disabled = true;
  const r = await store.saveProfile(items);
  btn.disabled = false;
  if (!r.ok) { toast(errorText(r), 'error'); return false; }
  return true;
}

export function openCoachSettings() {
  openSheet('코치 설정', setupHtml(coachProfile(), { sheet: true }), (sheet, close) => {
    const form = $('form', sheet);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (await submitSetup(form)) { toast('코치를 바꿈'); close(); }
    });
  });
}

// ---------------------------------------------------------------- 식단 카드 계산

const r1 = (n) => Math.round(n * 10) / 10;
function nutrientOf(it, key) {
  const v = it.per100 ? it.per100[key] : '';
  if (v === '' || v === null || v === undefined || !(it.grams > 0)) return '';
  const n = (Number(v) * it.grams) / 100;
  return key === '칼로리_kcal' || key === '나트륨_mg' ? Math.round(n) : r1(n);
}
function cardKcal(card) {
  let sum = 0;
  let missing = 0;
  card.items.filter((x) => x.eaten).forEach((x) => {
    const k = nutrientOf(x, '칼로리_kcal');
    if (k === '') missing++; else sum += k;
  });
  return { sum, missing };
}
const MACROS = [['탄수화물_g', '탄수화물'], ['단백질_g', '단백질'], ['지방_g', '지방'], ['당류_g', '당류']];
function macroLine(it) {
  return MACROS.map(([k, label]) => {
    const v = nutrientOf(it, k);
    return `${label} ${v === '' ? '—' : `${fmt(v)}g`}`;
  }).join(' · ');
}
function macroTotals(card) {
  return MACROS.map(([k, label]) => {
    let sum = 0;
    let any = false;
    card.items.filter((x) => x.eaten).forEach((x) => { const v = nutrientOf(x, k); if (v !== '') { sum += v; any = true; } });
    return `<div class="mc-stat"><span class="k">${label}</span><span class="v">${any ? `${fmt(Math.round(sum * 10) / 10)}g` : '—'}</span></div>`;
  }).join('');
}

// ---------------------------------------------------------------- 사진 줄이기 (위치 정보 등 EXIF는 다시 그리면서 빠짐)

async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * scale);
    const h = Math.round(img.naturalHeight * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
    return { base64: dataUrl.slice(dataUrl.indexOf(',') + 1), preview: dataUrl };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---------------------------------------------------------------- 식단 카드

/** 서버 결과로 카드를 만듦. 이어서 고친 경우 같은 음식의 기록ID를 이어받아 저장 때 새 행을 만들지 않음 */
function buildCard(meal, prev, { note, photo }) {
  const time = prev ? prev.time : localTimeString();
  const card = {
    date: prev ? prev.date : realDateFor(localDateString(), time), // 카드 날짜는 실제 달력 날짜
    time,
    meal: prev ? prev.meal : mealForTime(time),
    notes: (prev ? prev.notes : []).concat(note ? [note] : []),
    photo: prev ? prev.photo : photo,
    saved: prev ? prev.saved : false,
    dirty: !!prev,
    savedIds: prev ? prev.savedIds : [],
    items: [],
  };
  const used = new Set();
  card.items = meal.items.map((x) => {
    const old = prev && prev.items.find((p) => p.name === x.name && !used.has(p.recordId));
    if (old && old.recordId) used.add(old.recordId);
    return {
      name: x.name,
      grams: x.grams || '',
      baseGrams: (old && old.baseGrams) || x.grams || '', // 1인분 = 처음 추정한 양. 이어서 고쳐도 유지
      gramsMin: x.gramsMin,
      gramsMax: x.gramsMax,
      eaten: x.eaten,
      conversion: x.conversion,
      source: x.source || (old ? old.source : ''),
      dbName: x.dbName || '',
      per100: x.per100 || (old ? old.per100 : null),
      recordId: old ? old.recordId : '',
      edited: !!(old && old.edited),
    };
  });
  return card;
}

function cardLabel(c) {
  const names = c.items.filter((x) => x.eaten).map((x) => x.name);
  const [, m, d] = c.date.split('-');
  return `${Number(m)}/${Number(d)} ${c.meal} · ${names[0] || ''}${names.length > 1 ? ` 외 ${names.length - 1}개` : ''}`;
}

/** 말에서 읽은 먹은 날짜·시각·끼니를 카드에 넣음. 바뀐 게 있으면 안내 문장을 돌려줌 */
function applyWhen(card, when) {
  if (!when) return '';
  const before = `${card.date} ${card.time} ${card.meal}`;
  if (when.date) card.date = when.date;
  if (when.time) card.time = when.time;
  else if (when.meal && MEAL_TIME[when.meal] && when.meal !== card.meal) card.time = MEAL_TIME[when.meal];
  if (when.meal) card.meal = when.meal;
  else if (when.time) card.meal = mealForTime(when.time);
  if (`${card.date} ${card.time} ${card.meal}` === before) return '';
  if (card.saved) card.dirty = true;
  const [, m, d] = card.date.split('-');
  return `${Number(m)}월 ${Number(d)}일 ${card.time} ${card.meal}으로 적음`;
}

async function saveMealCard(card) {
  const eaten = card.items.filter((x) => x.eaten && x.name);
  const keep = new Set();
  const updated = card.saved;
  for (const it of eaten) {
    if (!it.recordId) it.recordId = store.newId('M');
    keep.add(it.recordId);
    const rec = {
      '기록ID': it.recordId,
      '일시': `${card.date} ${card.time}`,
      '끼니': card.meal,
      '음식명': it.name,
      '분량_g': it.grams === '' ? '' : it.grams,
      '입력방법': card.photo ? '사진' : '글',
      '값출처': it.source || 'AI추정',
      '출처링크': '',
      '수정여부': it.edited ? 'Y' : '',
      '사용자설명': card.notes.join(' / ').slice(0, 200),
      '사진링크': '',
    };
    NUTRIENTS.forEach((n) => { rec[n.key] = nutrientOf(it, n.key); });
    const r = await store.saveRecord('식단', rec);
    if (!r.ok) return r;
  }
  for (const id of card.savedIds) {
    if (!keep.has(id)) {
      const r = await store.deleteRecord('식단', id);
      if (!r.ok) return r;
    }
  }
  card.savedIds = [...keep];
  card.saved = true;
  card.dirty = false;
  card.reopen = false;
  return { ok: true, count: eaten.length, updated };
}

function renderMealCard(card, mi) {
  const k = cardKcal(card);
  const eaten = card.items.map((x, i) => ({ x, i })).filter(({ x }) => x.eaten);
  const skipped = card.items.filter((x) => !x.eaten);
  return `
    <section class="card mc-card" data-mi="${mi}" aria-label="식단 확인 카드">
      <div class="mc-foot">
        <span>🍚 합계 <strong>${fmt(k.sum)}</strong> kcal${k.missing ? ` <small class="muted">(값 없음 ${k.missing}개)</small>` : ''}</span>
        ${card.saved && !card.dirty && !card.reopen ? '<button type="button" class="link" data-reopen>이 카드 고치기</button>' : ''}
        <button type="button" class="btn primary small" data-save-meal ${card.saved && !card.dirty ? 'disabled' : ''}>${card.saved ? (card.dirty ? '고친 내용 저장' : '저장됨') : '저장'}</button>
      </div>
      <div class="mc-totals" aria-label="합계 탄단지당">${macroTotals(card)}</div>
      <div class="seg" role="radiogroup" aria-label="끼니">
        ${MEALS.map((m) => `<label><input type="radio" name="mc-meal-${mi}" data-meal-pick value="${m}" ${m === card.meal ? 'checked' : ''}><span>${m}</span></label>`).join('')}
      </div>
      <div class="mc-when">
        <input type="date" data-meal-date value="${esc(card.date)}" aria-label="날짜">
        <input type="time" data-meal-time value="${esc(card.time)}" aria-label="시간">
      </div>
      <ul class="mc-items">${eaten.map(({ x, i }) => {
        const kcal = nutrientOf(x, '칼로리_kcal');
        const range = x.gramsMin && x.gramsMax && x.gramsMin !== x.gramsMax ? `추정 ${fmt(x.gramsMin)}~${fmt(x.gramsMax)}g` : '';
        return `<li class="mc-item">
          <div class="mc-item-head">
            <strong>${esc(x.name)}</strong>
            <span class="tag ${x.source === '식약처DB' ? '' : 'muted-tag'}">${x.source === '식약처DB' ? '식약처' : 'AI 추정'}</span>
            <span class="mc-kcal">${kcal === '' ? '—' : fmt(kcal)} kcal</span>
            <button type="button" class="link mc-x" data-remove="${i}" aria-label="${esc(x.name)} 빼기">✕</button>
          </div>
          <div class="mc-item-row">
            <label class="mc-g"><input type="number" inputmode="decimal" min="1" step="any" value="${esc(x.grams)}" data-grams="${i}" aria-label="${esc(x.name)} 분량 g"> g</label>
            ${x.baseGrams ? `<span class="mc-por" role="group" aria-label="${esc(x.name)} 인분">${PORTIONS.map((p) => `<button type="button" class="chip-btn${x.grams === r1(x.baseGrams * p) ? ' on' : ''}" data-portion="${p}" data-i="${i}" aria-label="${p}인분">${p}</button>`).join('')}<span class="mc-por-unit">인분</span></span>` : ''}
          </div>
          <p class="mc-macro">${macroLine(x)}</p>
          ${x.conversion || range || (x.dbName && x.dbName !== x.name) ? `<p class="hint">${esc([x.conversion, range, x.dbName && x.dbName !== x.name ? `DB: ${x.dbName}` : ''].filter(Boolean).join(' · '))}</p>` : ''}
        </li>`;
      }).join('')}</ul>
      ${skipped.length ? `<p class="hint">뺀 음식: ${esc(skipped.map((x) => x.name).join(', '))}</p>` : ''}
      <p class="hint">'추정'은 AI가 어림한 값이라 실제와 다를 수 있음. 모르는 값은 빈칸으로 저장함</p>
    </section>`;
}

/** 마지막 식단 카드. 저장 후 닫혔는지는 send()에서 따짐 */
function openMeal() {
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    const m = chat.messages[i];
    if (m.meal) return { mi: i, card: m.meal };
  }
  return null;
}

// ---------------------------------------------------------------- 그 밖의 기록 카드

function dateTimeOf(date, time) {
  const t = time || localTimeString();
  return { date: date || realDateFor(localDateString(), t), time: t };
}

function cardsFrom(r) {
  const cards = {};
  if (r.exercises && r.exercises.length) {
    cards.exercises = {
      items: r.exercises.map((x) => { const dt = dateTimeOf(x.date, x.time); return { ...x, date: dt.date, time: dt.time, removed: false }; }),
      saved: false,
    };
  }
  if (r.body) {
    const values = {};
    BODY_KEYS.forEach(([k]) => { values[k] = r.body[k] === undefined ? '' : r.body[k]; });
    cards.body = { date: r.body.date || localDateString(), values, saved: false };
  }
  if (r.supplements && r.supplements.length) {
    const taken = new Set(store.day(localDateString()).suppLogs.map((x) => x['제품ID']));
    cards.supps = {
      items: r.supplements.map((x) => {
        const dt = dateTimeOf(x.date, x.time);
        return { id: x['제품ID'], name: x.name, qty: x['수량'] || 1, date: dt.date, time: dt.time, already: taken.has(x['제품ID']), on: !taken.has(x['제품ID']) };
      }),
      saved: false,
    };
  }
  if (r.period) cards.period = { kind: r.period.kind, date: r.period.date || realDateString(), saved: false };
  if (r.memo) {
    const date = r.memo.date || localDateString();
    const had = store.memoOn(date);
    cards.memo = { date, text: had ? `${had}\n${r.memo.text}` : r.memo.text, saved: false };
  }
  return Object.keys(cards).length ? cards : null;
}

function savedLabel(c) { return c.saved ? '저장됨' : '저장'; }

function renderCards(cards, mi) {
  if (!cards) return '';
  let h = '';
  if (cards.exercises) {
    const c = cards.exercises;
    h += `<section class="card rc" data-mi="${mi}" data-card="exercises" aria-label="운동 확인 카드">
      <div class="rc-head"><span>🏃 운동</span><button type="button" class="btn primary small" data-save-card ${c.saved ? 'disabled' : ''}>${savedLabel(c)}</button></div>
      <ul class="rc-list">${c.items.map((x, i) => x.removed ? '' : `<li>
        <div class="rc-row"><strong>${esc(x['종목'])}</strong>${x['부위'] ? `<span class="tag muted-tag">${esc(x['부위'])}</span>` : ''}
          ${c.saved ? '' : `<button type="button" class="link" data-ex-form="${i}">양식으로</button><button type="button" class="link mc-x" data-ex-remove="${i}" aria-label="빼기">✕</button>`}</div>
        <p class="hint">${esc(exerciseText(x))} · ${esc(x.date.slice(5).replace('-', '/'))} ${esc(x.time)}</p>
      </li>`).join('')}</ul>
    </section>`;
  }
  if (cards.body) {
    const c = cards.body;
    h += `<section class="card rc" data-mi="${mi}" data-card="body" aria-label="체중·인바디 확인 카드">
      <div class="rc-head"><span>⚖️ 체중·인바디</span><button type="button" class="btn primary small" data-save-card ${c.saved ? 'disabled' : ''}>${savedLabel(c)}</button></div>
      <label class="field">날짜<input type="date" data-body-date value="${esc(c.date)}" ${c.saved ? 'disabled' : ''}></label>
      <div class="grid3">${BODY_KEYS.filter(([k]) => c.values[k] !== '' || k === '체중_kg').map(([k, label, unit]) => `<label class="field">${label}${unit ? ` (${unit})` : ''}
        <input type="number" inputmode="decimal" step="any" data-body-key="${k}" value="${esc(c.values[k])}" ${c.saved ? 'disabled' : ''}></label>`).join('')}</div>
      <p class="hint">같은 날짜에 이미 값이 있으면 넣은 칸만 고침. 빈칸은 그대로 둠</p>
    </section>`;
  }
  if (cards.supps) {
    const c = cards.supps;
    h += `<section class="card rc" data-mi="${mi}" data-card="supps" aria-label="영양제 확인 카드">
      <div class="rc-head"><span>💊 영양제</span><button type="button" class="btn primary small" data-save-card ${c.saved ? 'disabled' : ''}>${savedLabel(c)}</button></div>
      <ul class="rc-list">${c.items.map((x, i) => `<li><label class="rc-check"><input type="checkbox" data-supp-on="${i}" ${x.on ? 'checked' : ''} ${c.saved ? 'disabled' : ''}>
        <span>${esc(x.name)}${x.qty !== 1 ? ` × ${fmt(x.qty)}` : ''}</span>${x.already ? '<small class="muted">오늘 이미 체크함</small>' : ''}</label></li>`).join('')}</ul>
    </section>`;
  }
  if (cards.period) {
    const c = cards.period;
    h += `<section class="card rc" data-mi="${mi}" data-card="period" aria-label="생리 확인 카드">
      <div class="rc-head"><span>🌸 생리 ${c.kind === 'start' ? '시작' : '끝'}</span><button type="button" class="btn primary small" data-save-card ${c.saved ? 'disabled' : ''}>${savedLabel(c)}</button></div>
      <label class="field">${c.kind === 'start' ? '시작일' : '종료일'}<input type="date" data-period-date value="${esc(c.date)}" ${c.saved ? 'disabled' : ''}></label>
      <p class="hint">생리 트래커 시트의 생리기록 탭에 ${c.kind === 'start' ? '시작일' : '종료일'}만 적음. 트래커의 캘린더는 트래커 쪽 동기화 때 반영됨</p>
    </section>`;
  }
  if (cards.memo) {
    const c = cards.memo;
    h += `<section class="card rc" data-mi="${mi}" data-card="memo" aria-label="메모 확인 카드">
      <div class="rc-head"><span>📝 하루 메모</span><button type="button" class="btn primary small" data-save-card ${c.saved ? 'disabled' : ''}>${savedLabel(c)}</button></div>
      <label class="field">날짜<input type="date" data-memo-date value="${esc(c.date)}" ${c.saved ? 'disabled' : ''}></label>
      <textarea rows="3" maxlength="1000" data-memo-text aria-label="메모" ${c.saved ? 'disabled' : ''}>${esc(c.text)}</textarea>
    </section>`;
  }
  return h;
}

function exerciseText(x) {
  const p = [];
  if (x['세트'] || x['횟수']) p.push([x['세트'] ? `${fmt(x['세트'])}세트` : '', x['횟수'] ? `${fmt(x['횟수'])}회` : ''].filter(Boolean).join(' × '));
  if (x['무게_kg']) p.push(`${fmt(x['무게_kg'], 1)}kg`);
  if (x['시간_분']) p.push(`${fmt(x['시간_분'])}분`);
  if (x['거리_km']) p.push(`${fmt(x['거리_km'], 1)}km`);
  return p.join(' · ') || '양 없음';
}

async function saveRecordCard(type, c) {
  if (type === 'exercises') {
    const list = c.items.filter((x) => !x.removed);
    if (!list.length) return { ok: true, count: 0 };
    for (const x of list) {
      const rec = { '기록ID': store.newId('E'), '일시': `${x.date} ${x.time}`, '종목': x['종목'], '부위': x['부위'], '메모': x['메모'] || '' };
      ['세트', '횟수', '무게_kg', '시간_분', '거리_km'].forEach((k) => { rec[k] = x[k] === '' || x[k] == null ? '' : Number(x[k]); });
      const r = await store.saveRecord('운동', rec);
      if (!r.ok) return r;
    }
    return { ok: true, count: list.length, text: `운동 ${list.length}개 저장함` };
  }
  if (type === 'body') {
    const item = { '날짜': c.date };
    let any = false;
    BODY_KEYS.forEach(([k]) => { const v = c.values[k]; if (v !== '' && v != null && Number(v) > 0) { item[k] = Number(v); any = true; } });
    if (!any) return { ok: false, error: 'invalid_body', detail: '값이 하나도 없음' };
    const r = await store.saveBody(item);
    return r.ok ? { ok: true, text: `${c.date.slice(5).replace('-', '/')} 체중·인바디 저장함` } : r;
  }
  if (type === 'supps') {
    const list = c.items.filter((x) => x.on);
    for (const x of list) {
      const r = await store.saveRecord('영양제기록', { '기록ID': store.newId('S'), '일시': `${x.date} ${x.time}`, '제품ID': x.id, '수량': x.qty });
      if (!r.ok) return r;
    }
    return { ok: true, text: list.length ? `영양제 ${list.length}개 체크함` : '체크할 영양제가 없음' };
  }
  if (type === 'period') {
    const r = await callApi('savePeriod', { kind: c.kind, date: c.date });
    if (!r.ok) return r;
    if (r.period) store.setPeriod(r.period);
    if (r.already) return { ok: true, text: `이미 ${r.start || c.date}에 시작한 기록이 있어 그대로 둠` };
    return { ok: true, text: c.kind === 'start' ? `생리 시작일 ${c.date} 적음` : `생리 종료일 ${c.date} 적음 (시작 ${r.start})` };
  }
  if (type === 'memo') {
    const r = await store.saveMemo(c.date, c.text);
    return r.ok ? { ok: true, text: r.cleared ? '메모를 지움' : '메모 저장함' } : r;
  }
  return { ok: false, error: 'bad_request' };
}

// ---------------------------------------------------------------- 운동 추천

function renderRecs(recs, mi) {
  if (!recs || !recs.length) return '';
  return `<section class="card rc recs" aria-label="운동 추천">
    <div class="rc-head"><span>💪 추천 운동</span></div>
    <ul class="rc-list">${recs.map((x, i) => `<li class="rec">
      <div class="rc-row"><strong>${esc(x.name)}</strong>${x.part ? `<span class="tag muted-tag">${esc(x.part)}</span>` : ''}
        <span class="rec-amt">${esc(x.amount)}</span>
        <button type="button" class="btn small" data-rec-start="${i}" data-mi="${mi}">시작</button></div>
      <p class="rec-why">${esc(x.reason)}</p>
      ${x.alt ? `<p class="hint">대체: ${esc(x.alt)}</p>` : ''}
    </li>`).join('')}</ul>
    <p class="hint">아프거나 불편하면 바로 멈추셈</p>
  </section>`;
}

// ---------------------------------------------------------------- 화면

function msgHtml(m, i, last) {
  if (m.role === 'me') {
    const img = m.photo ? (photoUrls.has(m.id) ? `<img class="mc-thumb" src="${photoUrls.get(m.id)}" alt="보낸 사진">` : '<span class="tag">사진</span>') : '';
    return `<div class="mc-msg me">${img}${m.text ? `<p class="mc-bubble">${esc(m.text)}</p>` : ''}</div>`;
  }
  const cp = coachProfile();
  return `<div class="cm-row">
      <span class="cm-face">${coachSvg(cp.animal || '수달', m.mood || '기본')}</span>
      <div class="mc-msg ai">
        <p class="mc-bubble${m.error ? ' err' : ''}${m.safety ? ' safety' : ''}">${esc(m.text)}</p>
        ${m.note ? `<p class="cm-note">${esc(m.note)}</p>` : ''}
      </div>
    </div>
    ${m.meal ? renderMealCard(m.meal, i) : ''}
    ${renderCards(m.cards, i)}
    ${renderRecs(m.recs, i)}
    ${last && m.quick && m.quick.length && !sending ? `<div class="quick">${m.quick.map((q) => `<button type="button" class="chip-btn" data-quick="${esc(q)}">${esc(q)}</button>`).join('')}</div>` : ''}`;
}

/** 이름 끝 글자에 받침이 있는지 (이에요/예요) */
function hasBatchim(word) {
  const c = String(word).trim().slice(-1).charCodeAt(0);
  return c >= 0xac00 && c <= 0xd7a3 ? (c - 0xac00) % 28 !== 0 : false;
}

function introHtml() {
  const cp = coachProfile();
  return `<div class="cm-row"><span class="cm-face">${coachSvg(cp.animal || '수달', '기본')}</span>
    <div class="mc-msg ai"><p class="mc-bubble">${esc(cp.name)}${hasBatchim(cp.name) ? '이에요' : '예요'}. 먹은 거, 운동, 체중, 영양제, 생리, 하루 메모 다 여기서 말로 남기면 돼요. 음식·인바디 사진도 보내 줘요. 운동 고민도 물어봐요.</p></div></div>
    <div class="quick">${['점심에 김치찌개 먹었어', '오늘 운동 추천해 줘', '오늘 어땠어?'].map((q) => `<button type="button" class="chip-btn" data-quick="${q}">${q}</button>`).join('')}</div>`;
}

function drawLog(mode = 'keep') {
  if (!root) return;
  const log = $('.cm-log', root);
  if (!log) return;
  const top = window.scrollY;
  const n = chat.messages.length;
  log.innerHTML = (n ? chat.messages.map((m, i) => msgHtml(m, i, i === n - 1)).join('') : introHtml())
    + (sending ? `<div class="cm-row"><span class="cm-face">${coachSvg(coachProfile().animal || '수달', '생각 중')}</span><div class="mc-msg ai"><p class="mc-bubble muted">생각 중…</p></div></div>` : '');
  if (mode === 'keep') { window.scrollTo(0, top); return; }
  requestAnimationFrame(() => {
    // 'card': 새 답의 맨 위(카드의 저장 버튼 포함)가 화면 위쪽에 오게, 'bottom': 맨 아래로
    const lastRow = mode === 'card' ? [...log.querySelectorAll('.cm-row')].pop() : null;
    if (lastRow) window.scrollTo(0, window.scrollY + lastRow.getBoundingClientRect().top - 70);
    else window.scrollTo(0, document.body.scrollHeight);
  });
}

function drawPhoto() {
  const box = root && $('.cm-photo', root);
  if (!box) return;
  box.hidden = !pendingPhoto;
  box.innerHTML = pendingPhoto ? `<img src="${pendingPhoto.preview}" alt="보낼 사진"><button type="button" class="link" data-unphoto>사진 빼기</button>` : '';
}

/** 다른 화면(+ 메뉴)에서 사진 고르기를 엶. 코치 탭이 그려진 뒤 불러야 함 */
export function pickCoachPhoto() {
  const input = root && $('input[type=file]', root);
  if (input) input.click();
}

export function scrollCoachToEnd() {
  requestAnimationFrame(() => window.scrollTo(0, document.body.scrollHeight));
}

export function renderCoach(el) {
  root = el;
  const cp = coachProfile();
  if (!cp.animal) {
    if (el.dataset.mode !== 'setup') {
      el.dataset.mode = 'setup';
      el.innerHTML = `<section class="card">${setupHtml(cp)}</section>`;
      const form = $('form', el);
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (await submitSetup(form)) { el.dataset.mode = ''; renderCoach(el); }
      });
    }
    return;
  }
  if (el.dataset.mode !== 'chat') {
    el.dataset.mode = 'chat';
    el.innerHTML = `
      <header class="cm-head">
        <span class="cm-head-face"></span>
        <div class="cm-head-name"><strong></strong><small class="muted">코치</small></div>
        <button type="button" class="link" data-newchat>새 대화</button>
        <button type="button" class="icon-btn" data-coach-settings aria-label="코치 설정">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/></svg></button>
      </header>
      <div class="cm-log" aria-live="polite"></div>
      <form class="cm-input glass" novalidate>
        <div class="cm-photo" hidden></div>
        <div class="mc-row">
          <label class="icon-btn mc-cam" aria-label="사진 보내기">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>
            <input type="file" accept="image/*" hidden>
          </label>
          <textarea name="msg" id="coach-msg" rows="1" maxlength="1000" placeholder="메시지"></textarea>
          <button type="submit" class="btn primary small" aria-label="보내기">보내기</button>
        </div>
      </form>`;
    bindChat(el);
    drawPhoto();
  }
  $('.cm-head-face', el).innerHTML = coachSvg(cp.animal, lastMood());
  $('.cm-head-name strong', el).textContent = cp.name;
  drawLog('keep');
}

function lastMood() {
  for (let i = chat.messages.length - 1; i >= 0; i--) if (chat.messages[i].role === 'coach') return chat.messages[i].mood || '기본';
  return '기본';
}

function bindChat(el) {
  const form = $('.cm-input', el);
  const ta = form.elements.msg;
  const fileInput = $('input[type=file]', el);
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (!f) return;
    try {
      pendingPhoto = await shrinkPhoto(f);
      drawPhoto();
      ta.focus();
    } catch (e) {
      toast('사진을 읽지 못함', 'error');
    }
  });
  ta.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = ta.value.trim();
    if (!text && !pendingPhoto) return;
    ta.value = '';
    ta.style.height = 'auto';
    send(text);
  });

  el.addEventListener('click', async (e) => {
    if (e.target.closest('[data-unphoto]')) { pendingPhoto = null; drawPhoto(); return; }
    if (e.target.closest('[data-coach-settings]')) { openCoachSettings(); return; }
    const q = e.target.closest('[data-quick]');
    if (q) { send(q.dataset.quick); return; }
    if (e.target.closest('[data-newchat]')) {
      const om = openMeal();
      if (om && !om.card.saved && om.card.items.some((x) => x.eaten) && !confirm('저장하지 않은 식단 카드가 있음. 대화를 지울까요?')) return;
      if (!om && chat.messages.length && !confirm('대화를 지울까요? 저장한 기록은 그대로 남음')) return;
      chat = { messages: [] };
      saveChat();
      drawLog('bottom');
      return;
    }
    const rs = e.target.closest('[data-rec-start]');
    if (rs) {
      const x = chat.messages[Number(rs.dataset.mi)].recs[Number(rs.dataset.recStart)];
      openExerciseForm({ preset: { '종목': x.name, '부위': x.part, '세트': x.sets, '횟수': x.reps, '시간_분': x.minutes } });
      return;
    }
    const host = e.target.closest('[data-mi]');
    if (!host) return;
    const mi = Number(host.dataset.mi);
    const msg = chat.messages[mi];
    if (!msg) return;

    // 기록 카드
    const type = host.dataset.card;
    if (type) {
      const c = msg.cards[type];
      const exf = e.target.closest('[data-ex-form]');
      if (exf) {
        const x = c.items[Number(exf.dataset.exForm)];
        x.removed = true;
        openExerciseForm({ preset: x, date: x.date });
        saveChat(); drawLog(); return;
      }
      const exr = e.target.closest('[data-ex-remove]');
      if (exr) { c.items[Number(exr.dataset.exRemove)].removed = true; saveChat(); drawLog(); return; }
      const sb = e.target.closest('[data-save-card]');
      if (sb) {
        sb.disabled = true;
        const r = await saveRecordCard(type, c);
        if (r.ok) {
          c.saved = true;
          if (r.text) toast(r.text);
        } else {
          sb.disabled = false;
          toast(r.error === 'period_no_open' ? '끝낼 생리 기록이 없음 (시작일을 먼저 적어 주셈)' : errorText(r), 'error');
        }
        saveChat(); drawLog(); return;
      }
      return;
    }

    // 식단 카드
    const card = msg.meal;
    if (!card) return;
    if (e.target.closest('[data-reopen]')) {
      card.reopen = true;
      chat.messages.push({ role: 'coach', text: '이 카드에서 고칠 내용을 말해 줘. 예: "우유는 안 마셨어"', mood: '기본' });
      saveChat(); drawLog('bottom'); ta.focus(); return;
    }
    const pb = e.target.closest('[data-portion]');
    if (pb) {
      const it = card.items[Number(pb.dataset.i)];
      it.grams = r1(it.baseGrams * Number(pb.dataset.portion));
      it.edited = true; card.dirty = true;
      saveChat(); drawLog(); return;
    }
    const rm = e.target.closest('[data-remove]');
    if (rm) {
      const it = card.items[Number(rm.dataset.remove)];
      it.eaten = false; it.edited = true; card.dirty = true;
      saveChat(); drawLog(); return;
    }
    const sv = e.target.closest('[data-save-meal]');
    if (sv) {
      sv.disabled = true;
      const res = await saveMealCard(card);
      if (res.ok) {
        toast(res.count ? `식단 ${res.count}개 ${res.updated ? '고침' : '저장함'}` : '저장할 음식이 없음');
      } else { sv.disabled = false; toast(errorText(res), 'error'); }
      saveChat(); drawLog();
    }
  });

  el.addEventListener('change', (e) => {
    const host = e.target.closest('[data-mi]');
    if (!host) return;
    const msg = chat.messages[Number(host.dataset.mi)];
    if (!msg) return;
    const type = host.dataset.card;
    if (type) {
      const c = msg.cards[type];
      if (e.target.matches('[data-body-date]')) c.date = e.target.value || c.date;
      if (e.target.matches('[data-body-key]')) c.values[e.target.dataset.bodyKey] = e.target.value === '' ? '' : Number(e.target.value);
      if (e.target.matches('[data-supp-on]')) c.items[Number(e.target.dataset.suppOn)].on = e.target.checked;
      if (e.target.matches('[data-period-date]')) c.date = e.target.value || c.date;
      if (e.target.matches('[data-memo-date]')) c.date = e.target.value || c.date;
      if (e.target.matches('[data-memo-text]')) c.text = e.target.value;
      saveChat();
      return;
    }
    const card = msg.meal;
    if (!card) return;
    const g = e.target.closest('[data-grams]');
    if (g) {
      const it = card.items[Number(g.dataset.grams)];
      const v = Number(g.value);
      if (v > 0) { it.grams = r1(v); it.edited = true; card.dirty = true; }
      saveChat(); drawLog(); return;
    }
    if (e.target.matches('[data-meal-pick]')) { card.meal = e.target.value; card.dirty = true; saveChat(); drawLog(); return; }
    if (e.target.matches('[data-meal-date]') && e.target.value) { card.date = e.target.value; card.dirty = true; saveChat(); drawLog(); return; }
    if (e.target.matches('[data-meal-time]') && e.target.value) { card.time = e.target.value; card.dirty = true; saveChat(); drawLog(); }
  });
}

async function send(text) {
  if (sending) return;
  const photo = pendingPhoto;
  const om = openMeal();
  const card = om && om.card;
  // 저장을 마친 카드는 닫힌 것으로 봄: 다음 말은 새 식사. 고치려면 카드의 '이 카드 고치기'를 누름
  const closedSaved = !!(card && card.saved && !card.dirty && !card.reopen);
  const followUp = !photo && card && !closedSaved;
  const msgId = 'm' + Date.now();
  if (photo) photoUrls.set(msgId, photo.preview);
  const history = chat.messages.slice(-HISTORY_SEND).filter((m) => m.text && !m.error)
    .map((m) => ({ role: m.role === 'me' ? 'me' : 'coach', text: m.text }));
  chat.messages.push({ id: msgId, role: 'me', text, photo: !!photo });
  pendingPhoto = null;
  drawPhoto();
  sending = true;
  saveChat();
  drawLog('bottom');

  const r = await callApi('coachChat', {
    message: text,
    image: photo ? photo.base64 : '',
    mime: 'image/jpeg',
    history,
    previousMeal: followUp ? card.items.map((x) => ({ name: x.name, grams: x.grams, eaten: x.eaten })) : [],
    now: `${realDateString()} (${DOW[new Date().getDay()]}) ${localTimeString()}`, // 실제 달력 날짜·시각
    today: localDateString(),   // 하루 기준 날짜 (야간 모드면 낮 12시 기준)
    night: isNightMode(),
  });
  sending = false;
  if (!r.ok) {
    chat.messages.push({ role: 'coach', text: `답하지 못함: ${errorText(r)}`, error: true, mood: '걱정' });
    saveChat(); drawLog('bottom');
    return;
  }
  const out = { role: 'coach', text: r.reply, mood: r.mood, safety: r.safety, quick: r.quickReplies, recs: r.recommendations };
  const notes = [];
  if (r.meal) {
    const asNew = !followUp || r.meal.newMeal;
    if (followUp && r.meal.newMeal && !card.saved && card.items.some((x) => x.eaten)) {
      if (confirm('이전 식단 카드를 아직 저장하지 않았음. 먼저 저장할까요? (취소하면 이전 카드는 버림)')) {
        const sr = await saveMealCard(card);
        notes.push(sr.ok ? `이전 카드 ${sr.count}개 저장함` : `이전 카드 저장 실패: ${errorText(sr)}`);
      } else notes.push('이전 카드는 버림');
    }
    const built = buildCard(r.meal, asNew ? null : card, { note: text, photo: !!photo });
    if (!asNew) delete chat.messages[om.mi].meal; // 고친 카드는 새 답 아래로 옮김
    else if (card && card.saved) notes.push(`이전 카드(${cardLabel(card)})는 저장된 채로 둠`);
    out.meal = built;
    if (r.meal.summary) notes.push(r.meal.summary);
    const whenText = applyWhen(built, r.meal.when);
    if (whenText) notes.push(whenText);
    if (r.meal.question) notes.push(r.meal.question);
    if (!r.dbReady && r.meal.items.some((x) => x.packaged)) notes.push('(식약처 DB 키가 없어 제품도 AI 추정값을 씀)');
  }
  const cards = cardsFrom(r);
  if (cards) out.cards = cards;
  if (notes.length) out.note = notes.join('\n');
  chat.messages.push(out);
  saveChat();
  drawLog(out.meal || cards || (out.recs && out.recs.length) ? 'card' : 'bottom');
}

export { MOODS };
