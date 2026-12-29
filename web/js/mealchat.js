// 사진·글로 식단 기록 (3단계). 대화로 사진과 설명을 보내면 AI가 음식명·분량을 정리하고,
// 영양값은 서버가 식약처 DB(없으면 AI 추정)에서 채움. 확인 카드에서 고친 뒤 '저장'을 눌러야 기록됨.
// 대화 내용은 이 기기에만 저장함(시트 탭 없음). 사진은 어디에도 저장하지 않음.
import { MEALS, NUTRIENTS, mealForTime, localTimeString, localDateString, realDateString, realDateFor } from './calc.js';
import { esc, fmt, openSheet, toast, $ } from './ui.js';
import * as store from './store.js';
import { callApi, errorText } from './api.js';

const CHAT_KEY = 'diet-app-meal-chat';
const MAX_MESSAGES = 40;
const MAX_SIDE = 1024;      // 보내기 전에 긴 변을 이 크기로 줄임 (제안값)
const JPEG_QUALITY = 0.8;
const PORTIONS = [0.5, 1, 1.5, 2];
// 끼니만 말하고 시각은 말하지 않았을 때 쓰는 시각 (제안값)
const MEAL_TIME = { 아침: '08:00', 점심: '12:30', 저녁: '18:30' };
const DOW = ['일', '월', '화', '수', '목', '금', '토'];

let chat = readChat();
const photoUrls = new Map(); // 이번에 연 동안만 보이는 사진 미리보기 (저장 안 함)

function readChat() {
  try {
    const c = JSON.parse(localStorage.getItem(CHAT_KEY) || 'null');
    if (c && Array.isArray(c.messages)) return c;
  } catch (e) { /* 무시 */ }
  return { messages: [], card: null };
}
function saveChat() {
  chat.messages = chat.messages.slice(-MAX_MESSAGES);
  try { localStorage.setItem(CHAT_KEY, JSON.stringify(chat)); } catch (e) { /* 저장 공간 부족 */ }
}
/** 연결 설정을 지울 때 함께 지움 */
export function clearMealChat() {
  chat = { messages: [], card: null };
  try { localStorage.removeItem(CHAT_KEY); } catch (e) { /* 무시 */ }
}

// ---------------------------------------------------------------- 계산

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

// 카드에 보여 줄 탄단지당 (값이 감에 맞는지 확인용)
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

// ---------------------------------------------------------------- 화면

export function openMealChat({ date } = {}) {
  let pendingPhoto = null; // { base64, preview }
  let sending = false;

  openSheet('사진·글로 기록', `
    <div class="mc">
      <div class="mc-log" aria-live="polite"></div>
      <form class="mc-input" novalidate>
        <div class="mc-photo" hidden></div>
        <div class="mc-row">
          <label class="icon-btn mc-cam" aria-label="사진 고르기">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>
            <input type="file" accept="image/*" hidden>
          </label>
          <textarea name="note" rows="1" maxlength="1000" placeholder="예: 밥은 두 숟가락만 먹었어"></textarea>
          <button type="submit" class="btn primary small">보내기</button>
        </div>
      </form>
    </div>`, (sheet) => {
    sheet.classList.add('mc-sheet');
    const log = $('.mc-log', sheet);
    const form = $('.mc-input', sheet);
    const fileInput = $('input[type=file]', sheet);
    const photoBox = $('.mc-photo', sheet);
    const ta = form.elements.note;

    // mode: 'bottom' 맨 아래로, 'card' 새 카드의 맨 위(저장 버튼)가 보이게, 'keep' 보던 자리 유지(카드 고칠 때)
    const draw = (mode = 'bottom') => {
      const top = sheet.scrollTop;
      log.innerHTML = renderLog() + (sending ? '<div class="mc-msg ai"><p class="mc-bubble muted">분석 중…</p></div>' : '');
      if (mode === 'keep') { sheet.scrollTop = top; return; }
      requestAnimationFrame(() => {
        const c = mode === 'card' && $('.mc-card', log);
        if (c) sheet.scrollTop += c.getBoundingClientRect().top - $('.sheet-head', sheet).getBoundingClientRect().bottom - 8;
        else sheet.scrollTop = sheet.scrollHeight;
      });
    };
    const drawPhoto = () => {
      photoBox.hidden = !pendingPhoto;
      photoBox.innerHTML = pendingPhoto ? `<img src="${pendingPhoto.preview}" alt="보낼 사진">
        <button type="button" class="link" data-unphoto>사진 빼기</button>` : '';
    };
    draw(chat.card && !chat.card.saved ? 'card' : 'bottom');

    fileInput.addEventListener('change', async () => {
      const f = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (!f) return;
      try {
        pendingPhoto = await shrinkPhoto(f);
        drawPhoto();
      } catch (e) {
        toast('사진을 읽지 못함', 'error');
      }
    });
    ta.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (sending) return;
      const note = ta.value.trim();
      if (!note && !pendingPhoto) { toast('사진이나 설명을 넣어 주셈', 'error'); return; }
      const photo = pendingPhoto;
      const card = chat.card;
      // 새 사진이면 새 카드. 저장 안 한 카드가 있으면 묻고 버림
      if (photo && card && !card.saved && card.items.length && !confirm('저장하지 않은 확인 카드가 있음. 버리고 새 사진을 분석할까요?')) return;
      // 저장을 마친 카드는 닫힌 것으로 봄: 다음 말은 새 식사. 고치려면 카드의 '이 카드 고치기'를 누름
      const closedSaved = !!(card && card.saved && !card.dirty && !card.reopen);
      const followUp = !photo && card && !closedSaved;
      const msgId = 'm' + Date.now();
      if (photo) photoUrls.set(msgId, photo.preview);
      chat.messages.push({ id: msgId, role: 'me', text: note, photo: !!photo });
      pendingPhoto = null;
      drawPhoto();
      ta.value = '';
      ta.style.height = 'auto';
      sending = true;
      saveChat();
      draw();

      const r = await callApi('analyzeMeal', {
        image: photo ? photo.base64 : '',
        mime: 'image/jpeg',
        note,
        previous: followUp ? card.items.map((x) => ({ name: x.name, grams: x.grams, eaten: x.eaten })) : [],
        now: `${realDateString()} (${DOW[new Date().getDay()]}) ${localTimeString()}`, // 실제 달력 날짜·시각
      });
      sending = false;
      if (!r.ok) {
        chat.messages.push({ role: 'ai', text: `분석하지 못함: ${errorText(r)}`, error: true });
      } else {
        const ai = [];
        // 다른 때 먹은 새 식사: 이전 카드는 닫고 새 카드를 만듦 (이전 카드의 기록을 덮어쓰지 않게)
        const asNew = !followUp || r.newMeal;
        if (closedSaved) ai.push(`이전 카드(${cardLabel(card)})는 저장된 채로 둠`);
        if (followUp && r.newMeal) {
          if (!card.saved && card.items.some((x) => x.eaten)) {
            if (confirm('이전 카드를 아직 저장하지 않았음. 먼저 저장할까요? (취소하면 이전 카드는 버림)')) {
              const sr = await saveCard(card);
              ai.push(sr.ok ? `이전 카드 ${sr.count}개 저장함` : `이전 카드 저장 실패: ${errorText(sr)}`);
            } else ai.push('이전 카드는 버림');
          } else if (card.saved) ai.push(`이전 카드(${cardLabel(card)})는 저장된 채로 닫음`);
        }
        chat.card = buildCard(r, asNew ? null : card, { date, note, photo: !!photo });
        if (r.summary) ai.push(r.summary); // AI가 무엇을 보고 어떻게 가정했는지
        const whenText = applyWhen(chat.card, r.when);
        if (whenText) ai.push(whenText);
        if (r.question) ai.push(r.question);
        ai.push(!asNew ? (card.saved ? '고친 내용을 카드에 반영함. 맞으면 다시 저장을 눌러 주셈' : '카드에 반영함') : '새 카드를 확인하고 저장을 눌러 주셈');
        if (!r.dbReady && r.items.some((x) => x.packaged)) ai.push('(식약처 DB 키가 없어 제품도 AI 추정값을 씀)');
        chat.messages.push({ role: 'ai', text: ai.join('\n') });
      }
      saveChat();
      draw(r.ok ? 'card' : 'bottom');
    });

    sheet.addEventListener('click', async (e) => {
      if (e.target.closest('[data-unphoto]')) { pendingPhoto = null; drawPhoto(); return; }
      if (e.target.closest('[data-reopen]')) {
        chat.card.reopen = true;
        chat.messages.push({ role: 'ai', text: '이 카드에서 고칠 내용을 말해 주셈. 예: "우유는 안 마셨어"' });
        saveChat();
        draw();
        ta.focus();
        return;
      }
      if (e.target.closest('[data-newmeal]')) {
        const c = chat.card;
        if (c && !c.saved && c.items.some((x) => x.eaten) && !confirm('저장하지 않은 카드가 있음. 버리고 새 식사를 기록할까요?')) return;
        chat.card = null;
        chat.messages.push({ role: 'ai', text: c && c.saved ? `이전 카드(${cardLabel(c)})는 저장된 채로 닫음. 새 식사의 사진이나 설명을 보내 주셈` : '새 식사의 사진이나 설명을 보내 주셈' });
        saveChat();
        draw();
        return;
      }
      if (e.target.closest('[data-newchat]')) {
        if (chat.card && !chat.card.saved && !confirm('저장하지 않은 카드가 있음. 대화를 지울까요?')) return;
        chat = { messages: [], card: null };
        saveChat();
        draw();
        return;
      }
      const card = chat.card;
      if (!card) return;
      const pb = e.target.closest('[data-portion]');
      if (pb) {
        const it = card.items[Number(pb.dataset.i)];
        it.grams = r1(it.baseGrams * Number(pb.dataset.portion));
        it.edited = true;
        card.dirty = true;
        saveChat(); draw('keep'); return;
      }
      const rm = e.target.closest('[data-remove]');
      if (rm) {
        const it = card.items[Number(rm.dataset.remove)];
        it.eaten = false;
        it.edited = true;
        card.dirty = true;
        saveChat(); draw('keep'); return;
      }
      if (e.target.closest('[data-save]')) {
        const btn = e.target.closest('[data-save]');
        btn.disabled = true;
        const res = await saveCard(card);
        btn.disabled = false;
        if (res.ok) {
          toast(res.count ? `식단 ${res.count}개 ${res.updated ? '고침' : '저장함'}` : '저장할 음식이 없음');
          chat.messages.push({ role: 'ai', text: res.count ? `${res.count}개 기록함. 고칠 게 있으면 '이 카드 고치기'를 누르고 말해 주셈. 그냥 보내면 새 식사로 기록함` : '먹은 음식이 없어 저장하지 않음' });
        } else toast(errorText(res), 'error');
        saveChat(); draw('keep');
      }
    });
    sheet.addEventListener('change', (e) => {
      const card = chat.card;
      if (!card) return;
      const g = e.target.closest('[data-grams]');
      if (g) {
        const it = card.items[Number(g.dataset.grams)];
        const v = Number(g.value);
        if (v > 0) { it.grams = r1(v); it.edited = true; card.dirty = true; }
        saveChat(); draw('keep'); return;
      }
      if (e.target.name === 'mc-meal') { card.meal = e.target.value; card.dirty = true; saveChat(); draw('keep'); return; }
      if (e.target.name === 'mc-date' && e.target.value) { card.date = e.target.value; card.dirty = true; saveChat(); draw('keep'); return; }
      if (e.target.name === 'mc-time' && e.target.value) { card.time = e.target.value; card.dirty = true; saveChat(); draw('keep'); }
    });
  });
}

/** 서버 결과로 카드를 만듦. 이어서 고친 경우 같은 음식의 기록ID를 이어받아 저장 때 새 행을 만들지 않음 */
function buildCard(r, prev, { date, note, photo }) {
  const time = prev ? prev.time : localTimeString();
  const card = {
    date: prev ? prev.date : realDateFor(date || localDateString(), time), // 카드 날짜는 실제 달력 날짜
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
  card.items = r.items.map((x) => {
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
      edited: !!(old && old.edited), // 사용자가 분량을 고친 적이 있으면 '수정'으로 남김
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

async function saveCard(card) {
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
  // 전에 저장했는데 이제 빠진 음식은 지움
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

function renderLog() {
  const msgs = chat.messages.map((m) => {
    const img = m.photo ? (photoUrls.has(m.id) ? `<img class="mc-thumb" src="${photoUrls.get(m.id)}" alt="보낸 사진">` : '<span class="tag">사진</span> ') : '';
    return `<div class="mc-msg ${m.role}">${img}${m.text ? `<p class="mc-bubble${m.error ? ' err' : ''}">${esc(m.text)}</p>` : ''}</div>`;
  }).join('');
  const intro = chat.messages.length ? '' : `<p class="hint mc-intro">음식 사진을 고르고 먹은 양을 말로 덧붙이면 정리해 줌. 사진 없이 "점심에 김치찌개랑 밥 반 공기"처럼 글로만 보내도 됨. 사진은 분석에만 쓰고 저장하지 않음.</p>`;
  const head = chat.messages.length ? `<div class="mc-top">${chat.card ? '<button type="button" class="link" data-newmeal>+ 새 식사</button>' : ''}<button type="button" class="link" data-newchat>새 대화</button></div>` : '';
  return head + intro + msgs + (chat.card ? renderCard(chat.card) : '');
}

function renderCard(card) {
  const k = cardKcal(card);
  const eaten = card.items.map((x, i) => ({ x, i })).filter(({ x }) => x.eaten);
  const skipped = card.items.filter((x) => !x.eaten);
  return `
    <section class="card mc-card" aria-label="확인 카드">
      <div class="mc-foot">
        <span>합계 <strong>${fmt(k.sum)}</strong> kcal${k.missing ? ` <small class="muted">(값 없음 ${k.missing}개)</small>` : ''}</span>
        ${card.saved && !card.dirty && !card.reopen ? '<button type="button" class="link" data-reopen>이 카드 고치기</button>' : ''}
        <button type="button" class="btn primary small" data-save ${card.saved && !card.dirty ? 'disabled' : ''}>${card.saved ? (card.dirty ? '고친 내용 저장' : '저장됨') : '저장'}</button>
      </div>
      <div class="mc-totals" aria-label="합계 탄단지당">${macroTotals(card)}</div>
      <div class="seg" role="radiogroup" aria-label="끼니">
        ${MEALS.map((m) => `<label><input type="radio" name="mc-meal" value="${m}" ${m === card.meal ? 'checked' : ''}><span>${m}</span></label>`).join('')}
      </div>
      <div class="mc-when">
        <input type="date" name="mc-date" value="${esc(card.date)}" aria-label="날짜">
        <input type="time" name="mc-time" value="${esc(card.time)}" aria-label="시간">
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
