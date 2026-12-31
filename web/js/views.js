// 탭 화면 4개: 오늘, 기록, 코치, 목표.
import {
  NUTRIENTS, MEALS, sumNutrients, totalMinutes, ingredientTotals, toNum,
  daysBetween, addDays, localDateString, localTimeString, estimateBurn, weightOn,
  periodPlan, periodDay, periodLine, workDayOf, isNightMode, setNightMode, realDateFor,
} from './calc.js';
import { esc, fmt, dateLabel, shortDate, toast, busy, openSheet } from './ui.js';
import * as store from './store.js';
import { coachSvg } from './character.js';
import { coachProfile, openCoachSettings } from './coach.js';
import { errorText } from './api.js';
import {
  openMealForm, openExerciseForm, openSupplementManager, openGoalForm, openWeightForm, openBodyForm,
} from './forms.js';

// 탄·단·지·당류 고정색. 강조색(청록)과 겹치지 않게 함. 색 이름은 style.css 변수
/**
 * 새로고침: 앱을 껐다 켜도 옛 화면이 남을 때 씀. 이 페이지가 받은 파일(화면 코드·스타일)을
 * 브라우저 저장본 대신 서버에서 다시 받은 뒤 페이지를 다시 엶. 보낼 기록(대기열)은 그대로 남음
 */
async function hardRefresh(btn) {
  btn.disabled = true;
  btn.classList.add('spin');
  const own = (u) => { try { return new URL(u).origin === location.origin; } catch (e) { return false; } };
  const urls = new Set([location.href.split('#')[0], new URL('index.html', location.href).href]);
  performance.getEntriesByType('resource').forEach((r) => { if (own(r.name) && !r.name.includes('/exec')) urls.add(r.name); });
  await Promise.all([...urls].map((u) => fetch(u, { cache: 'reload' }).catch(() => null)));
  location.reload();
}

let todayMealsOpen = false; // 홈의 남은 칼로리를 눌러 먹은 음식을 펼쳤는지

const MACROS = [
  { key: '탄수화물_g', name: '탄수화물', color: 'var(--c-carb)' },
  { key: '단백질_g', name: '단백질', color: 'var(--c-protein)' },
  { key: '지방_g', name: '지방', color: 'var(--c-fat)' },
  { key: '당류_g', name: '당류', color: 'var(--c-sugar)' },
];

// 합계 표시: 값이 하나도 없고 빈칸만 있으면 '—' (모르는 값을 0으로 보이지 않게 함)
const sv = (v, digits = 0) => (v.missing && !v.known ? '—' : fmt(v.sum, digits));

const pct = (a, b) => (b ? Math.max(0, Math.min(100, (a / b) * 100)) : 0);

// ---------------------------------------------------------------- 오늘

function coachLine(d, goal) {
  if (!goal) return '목표를 먼저 정해 볼까요?';
  const ex = d.exercises[d.exercises.length - 1];
  if (ex) return `오늘 ${ex['종목']} 멋졌어요!`;
  const meal = d.meals[d.meals.length - 1];
  if (meal) return `${meal['끼니'] || '식사'} 기록 잘했어요!`;
  return '오늘도 편하게 기록해 봐요.';
}

function exerciseDetail(e) {
  const parts = [];
  if (toNum(e['세트']) !== null || toNum(e['횟수']) !== null) {
    parts.push([e['세트'] !== '' && e['세트'] != null ? `${fmt(e['세트'])}세트` : '', e['횟수'] !== '' && e['횟수'] != null ? `${fmt(e['횟수'])}회` : ''].filter(Boolean).join(' × '));
  }
  if (toNum(e['무게_kg']) !== null) parts.push(`${fmt(e['무게_kg'], 1)}kg`);
  if (toNum(e['시간_분']) !== null) parts.push(`${fmt(e['시간_분'])}분`);
  if (toNum(e['거리_km']) !== null) parts.push(`${fmt(e['거리_km'], 2)}km`);
  return parts.join(' · ');
}

/** 하루 운동 소모 칼로리 추정 합계 (모르는 운동은 빼고 셈) */
function burnTotal(exercises, date) {
  const w = weightOn(store.state.weights, date);
  let sum = 0;
  let known = 0;
  exercises.forEach((e) => { const k = estimateBurn(e, w); if (k !== null) { sum += k; known++; } });
  return known ? sum : null;
}

function burnText(e) {
  const k = estimateBurn(e, weightOn(store.state.weights, workDayOf(e['일시'])));
  return k !== null ? ` · 약 ${k}kcal` : '';
}

/**
 * 칼로리 링: 먹은 비율만큼만 호(arc)로 칠함. 안 먹은 부분은 바탕 원만 보임.
 * iPhone Safari에서 stroke-dasharray 방식이 어긋나는 일이 있어 호를 직접 그림.
 */
let ringSeq = 0;
function kcalRing(eaten, goal, cls = 'ring') {
  const gid = `ring-grad-${++ringSeq}`; // 숨은 화면의 같은 id를 참조하면 색이 안 나와서 링마다 따로 둠
  const r = 26;
  const p = pct(eaten, goal) / 100;
  const pt = (f) => {
    const t = 2 * Math.PI * f - Math.PI / 2; // 12시 방향에서 시계 방향
    return `${(32 + r * Math.cos(t)).toFixed(2)} ${(32 + r * Math.sin(t)).toFixed(2)}`;
  };
  const raw = goal ? Math.max(0, eaten / goal) : 0;
  const over = Math.min(1, Math.max(0, raw - 1)); // 목표를 넘은 몫 (두 바퀴째까지만 그림)
  const seg = (f, c, stroke) => (f >= 0.999
    ? `<circle cx="32" cy="32" r="${r}" class="${c}" stroke="${stroke}"/>`
    : `<path d="M ${pt(0)} A ${r} ${r} 0 ${f > 0.5 ? 1 : 0} 1 ${pt(f)}" class="${c}" stroke="${stroke}"/>`);
  let arc = '';
  // 넘었으면 꽉 찬 바퀴는 연한 청록으로 낮춰서 넘은 부분이 튀어 보이게 함
  if (p > 0.005) arc = seg(p, 'ring-fg', over > 0.005 ? 'var(--ring-soft)' : `url(#${gid})`);
  // 넘은 만큼은 같은 링 위에 진한 색으로 한 바퀴 더 겹쳐 그림 (120%면 진한 색이 20%만큼)
  if (over > 0.005) arc += seg(over, 'ring-fg ring-over', 'var(--ring-over)');
  return `<svg class="${cls}" viewBox="0 0 64 64" role="img" aria-label="목표의 ${Math.round(raw * 100)}% 먹음">
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" style="stop-color:var(--ring-a)"/><stop offset="1" style="stop-color:var(--ring-b)"/>
    </linearGradient></defs>
    <circle cx="32" cy="32" r="${r}" class="ring-bg"/>
    ${arc}
  </svg>`;
}

/** 홈: 오늘 먹은 음식을 끼니별로. 음식마다 kcal과 탄·단·지·당(영양소 카드와 같은 색 점) */
function eatenList(meals) {
  if (!meals.length) return '<section class="card eaten"><p class="empty">오늘 먹은 음식 없음</p></section>';
  const val = (v) => (v === '' || v === null || v === undefined ? '—' : fmt(v));
  return `<section class="card eaten" aria-label="오늘 먹은 음식">
    <div class="eaten-head" aria-hidden="true"><span></span>${MACROS.map((m) => `<span><i class="dot" style="background:${m.color}"></i>${m.name}</span>`).join('')}</div>
    ${MEALS.concat(['기타']).map((ml) => {
      const list = meals.filter((x) => (MEALS.includes(x['끼니']) ? x['끼니'] : '기타') === ml);
      if (!list.length) return '';
      const k = sumNutrients(list)['칼로리_kcal'];
      return `<div class="eaten-group">
        <div class="eaten-meal"><span>${ml}</span><span class="muted">${sv(k)} kcal</span></div>
        ${list.map((x) => `<button type="button" class="eaten-row" data-edit-meal="${esc(x['기록ID'])}">
          <span class="eaten-name"><span class="nm">${esc(x['음식명'])}</span>
            <small class="muted">${x['분량_g'] !== '' && x['분량_g'] != null ? `${fmt(x['분량_g'])}g · ` : ''}${val(x['칼로리_kcal'])} kcal</small></span>
          ${MACROS.map((m) => `<span class="eaten-v">${val(x[m.key])}</span>`).join('')}
        </button>`).join('')}
      </div>`;
    }).join('')}
  </section>`;
}

function macroRow(m, s, target) {
  const v = s[m.key];
  const t = toNum(target);
  const over = t && v.sum > t;
  return `<div class="macro">
    <div class="macro-head">
      <span class="dot" style="background:${m.color}" aria-hidden="true"></span>
      <span class="macro-name">${m.name}</span>
      <span class="macro-val">${sv(v)}<small>/${t ? fmt(t) : '—'}g</small></span>
    </div>
    <div class="bar" role="img" aria-label="${m.name} ${fmt(v.sum)} / ${t ? fmt(t) : '목표 없음'} g">
      <span style="width:${pct(v.sum, t)}%;background:${m.color}"></span>
    </div>
    ${over ? `<small class="muted">${fmt(v.sum - t)}g 넘음</small>` : ''}
    ${v.missing ? `<small class="muted">빈칸 ${v.missing}개 제외</small>` : ''}
  </div>`;
}

/** 시트로 아직 안 보낸 기록 수. 0이면 아무것도 안 보임 */
function syncBadge() {
  const n = store.pendingCount();
  if (!n) return '';
  const err = store.state.syncError;
  return err
    ? `<span class="sync warn" title="${esc(errorText(err))}">시트 저장 대기 ${n} · ${esc(errorText(err))}</span>`
    : `<span class="sync">시트에 저장 중 ${n}</span>`;
}

/** 하루 메모 카드 (오늘 화면·일 보기 공용). 내 상황 탭 메모 칸에 저장됨 */
function memoCard(date, title) {
  const memo = store.memoOn(date);
  return `
    <section class="card memo-card" aria-label="${esc(title)}">
      <form data-memo="${esc(date)}">
        <label class="label" for="memo-${esc(date)}">${esc(title)}</label>
        <textarea id="memo-${esc(date)}" name="memo" rows="2" maxlength="1000"
          placeholder="컨디션, 회식, 특이사항 등">${esc(memo)}</textarea>
        <div class="card-foot"><button type="submit" class="btn small">${memo ? '메모 고침' : '메모 저장'}</button></div>
      </form>
    </section>`;
}

/** 메모 저장 처리 (오늘·기록 탭 공용) */
async function submitMemo(e) {
  const f = e.target.closest('[data-memo]');
  if (!f) return false;
  e.preventDefault();
  const r = await busy(e.submitter, () => store.saveMemo(f.dataset.memo, f.elements.memo.value));
  if (r.ok) toast(r.cleared ? '메모 지움' : '메모 저장함'); else toast(errorText(r), 'error');
  return true;
}

export function renderToday(el) {
  const st = store.state;
  const today = localDateString();
  const d = store.day(today);
  const goal = store.activeGoal();
  const s = sumNutrients(d.meals);
  const eaten = s['칼로리_kcal'].sum;
  const goalKcal = goal ? toNum(goal['목표_kcal']) : null;
  const left = goalKcal !== null ? goalKcal - eaten : null;

  const activeProducts = st.products.filter((p) => p.active);
  const taken = new Map(d.suppLogs.map((r) => [r['제품ID'], r]));
  const totals = ingredientTotals(st.products.filter((p) => taken.has(p.id))
    .map((p) => ({ product: p, qty: toNum(taken.get(p.id)['수량']) })));
  const lw = store.latestWeight();
  const todayW = st.weights.find((w) => w.date === today);

  el.innerHTML = `
    <header class="top">
      <h1 class="title">${esc(dateLabel(today))}</h1>
      ${syncBadge()}
      <div class="top-actions">
        <button type="button" class="icon-btn" data-act="refresh" aria-label="새로고침 (최신 화면과 기록 받기)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/></svg></button>
        <button type="button" class="icon-btn" data-act="records" aria-label="날짜별 기록 보기">
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M9 3v4M15 3v4"/></svg></button>
      </div>
    </header>

    ${(() => { const pl = periodLine(periodPlan(st.period, today), today); return pl ? `<p class="period-line"><i class="mk per"></i>${esc(pl)}</p>` : ''; })()}
    ${(() => {
      const cp = coachProfile();
      const mood = d.exercises.length ? '칭찬' : d.meals.length ? '기본' : '기본';
      return `<button type="button" class="coach" data-act="coach" aria-label="${esc(cp.name)}와 대화하기">
        <span class="coach-avatar glass">${coachSvg(cp.animal || '수달', mood)}</span>
        <span class="bubble">${esc(coachLine(d, goal))}</span>
      </button>`;
    })()}

    ${goal ? `
    <section class="card kcal-card" role="button" tabindex="0" data-act="toggle-meals" aria-expanded="${todayMealsOpen}" aria-label="칼로리. 눌러서 먹은 음식 ${todayMealsOpen ? '접기' : '보기'}">
      <div>
        <h3 class="label">Today 칼로리</h3>
        <p class="big">${left >= 0 ? fmt(left) : fmt(-left)}<small> kcal${left >= 0 ? ' 남음' : ''}</small>${left < 0 ? '<span class="over-tag">초과</span>' : ''}</p>
        <p class="muted">목표 ${fmt(goalKcal)} · 먹음 ${sv(s['칼로리_kcal'])}${s['칼로리_kcal'].missing ? ` <small>(빈칸 ${s['칼로리_kcal'].missing}개)</small>` : ''}</p>
      </div>
      ${kcalRing(eaten, goalKcal)}
      <span class="kcal-more" aria-hidden="true">먹은 음식 ${d.meals.length}개 ${todayMealsOpen ? '▴' : '▾'}</span>
    </section>
    ${todayMealsOpen ? eatenList(d.meals) : ''}
    <section class="card" aria-label="영양소">
      ${MACROS.map((m) => macroRow(m, s, goal[m.key])).join('')}
    </section>` : `
    <section class="card empty-card">
      <p>목표를 정하면 남은 칼로리와 탄·단·지·당류 목표가 나옴</p>
      <button type="button" class="btn primary" data-act="goal">목표 설정하기</button>
    </section>`}

    <section class="card" aria-label="오늘 운동">
      <div class="card-head">
        <h3>오늘 운동${totalMinutes(d.exercises) ? ` <span class="muted">${fmt(totalMinutes(d.exercises))}분</span>` : ''}</h3>
        ${burnTotal(d.exercises, today) !== null ? `<span class="muted small">약 ${fmt(burnTotal(d.exercises, today))}kcal 소모 (추정)</span>` : ''}
      </div>
      ${d.exercises.length ? `<ul class="list compact">${d.exercises.map((e) => `
        <li><button type="button" class="list-btn" data-edit-ex="${esc(e['기록ID'])}">
          <span>${esc(e['종목'])} <small class="muted">${esc(exerciseDetail(e) + burnText(e))}</small></span></button></li>`).join('')}</ul>`
        : '<p class="empty">오늘 운동 기록 없음</p>'}
      <div class="card-foot"><button type="button" class="btn small" data-act="exercise">+ 운동 추가</button></div>
    </section>

    <section class="card" aria-label="영양제">
      <div class="card-head">
        <h3>영양제</h3>
        <button type="button" class="link" data-act="supps">관리</button>
      </div>
      ${activeProducts.length ? `<ul class="checks">${activeProducts.map((p) => `
        <li><button type="button" class="check-row ${taken.has(p.id) ? 'on' : ''}" data-supp="${esc(p.id)}" aria-pressed="${taken.has(p.id)}">
          <span class="box" aria-hidden="true">${taken.has(p.id) ? '✓' : ''}</span>
          <span>${esc(p.name)} <small class="muted">${esc(p.dose || '')}</small></span>
        </button></li>`).join('')}</ul>`
        : '<p class="empty">등록한 영양제 없음</p>'}
      ${totals.length ? `<details class="totals"><summary>오늘 성분 합계</summary>
        <ul>${totals.map((x) => `<li><span>${esc(x.name)}${x.products.length > 1 ? ' <span class="tag">여러 제품</span>' : ''}</span>
          <span>${fmt(x.total, 2)} ${esc(x.unit)}${x.unknown ? ' + 빈칸' : ''}</span></li>`).join('')}</ul></details>` : ''}
    </section>

    <section class="card weight-card" aria-label="오늘 체중">
      <form data-weight class="inline-form">
        <label for="w-today">오늘 체중</label>
        <input id="w-today" name="weight" type="number" inputmode="decimal" step="0.1" min="20" max="300"
          value="${todayW ? esc(todayW.weight) : ''}" placeholder="${lw ? esc(lw.weight) : ''}">
        <span>kg</span>
        <button type="submit" class="btn small">저장</button>
      </form>
    </section>
    ${memoCard(today, '오늘 메모')}`;
}

export function bindToday(el) {
  el.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-act="toggle-meals"]')) { e.preventDefault(); e.target.click(); }
  });
  el.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]');
    if (act) {
      const a = act.dataset.act;
      if (a === 'goal') openGoalForm();
      if (a === 'exercise') openExerciseForm({ date: localDateString() });
      if (a === 'supps') openSupplementManager();
      if (a === 'records') document.querySelector('.tabbar [data-tab="records"]').click();
      if (a === 'coach') document.querySelector('.tabbar [data-tab="coach"]').click();
      if (a === 'refresh') { hardRefresh(act); return; }
      if (a === 'toggle-meals') { todayMealsOpen = !todayMealsOpen; renderToday(el); return; }
    }
    const em = e.target.closest('[data-edit-meal]');
    if (em) {
      const rec = store.day(localDateString()).meals.find((x) => x['기록ID'] === em.dataset.editMeal);
      if (rec) openMealForm({ existing: rec });
      return;
    }
    const ex = e.target.closest('[data-edit-ex]');
    if (ex) {
      const rec = store.day(localDateString()).exercises.find((x) => x['기록ID'] === ex.dataset.editEx);
      if (rec) openExerciseForm({ existing: rec });
    }
    const sp = e.target.closest('[data-supp]');
    if (sp) {
      const today = localDateString();
      const log = store.day(today).suppLogs.find((r) => r['제품ID'] === sp.dataset.supp);
      const r = await busy(sp, () => (log
        ? store.deleteRecord('영양제기록', log['기록ID'])
        : store.saveRecord('영양제기록', {
          '기록ID': store.newId('S'), '일시': `${realDateFor(today, localTimeString())} ${localTimeString()}`, '제품ID': sp.dataset.supp, '수량': 1,
        })));
      if (!r.ok) toast(errorText(r), 'error');
    }
  });
  el.addEventListener('submit', async (e) => {
    if (e.target.closest('[data-memo]')) { submitMemo(e); return; }
    if (!e.target.matches('[data-weight]')) return;
    e.preventDefault();
    const v = e.target.elements.weight.value;
    if (!v) { toast('체중을 입력', 'error'); return; }
    const r = await busy(e.submitter, () => store.addWeight(localDateString(), Number(v)));
    if (r.ok) toast(`${r.weight}kg ${r.updated ? '고침' : '저장함'}`); else toast(errorText(r), 'error');
  });
}

// ---------------------------------------------------------------- 기록

let recordsDate = null;

// 기록 탭 보기 방식(일/월). 탭에 들어올 때마다 월(캘린더)로 시작함
let recordsMode = 'month';
let recordsMonth = null; // 'YYYY-MM'
let recordsSel = null;   // 캘린더에서 고른 날짜 (아래 요약 블럭)

/** 다른 탭에서 기록 탭으로 들어올 때: 이번 달 캘린더 + 오늘 요약 */
export function resetRecords() {
  recordsMode = 'month';
  recordsMonth = localDateString().slice(0, 7);
  recordsSel = localDateString();
}

function modeSeg() {
  return `<div class="range-seg mode-seg" role="group" aria-label="보기 방식">
    <button type="button" data-mode="month" class="${recordsMode === 'month' ? 'on' : ''}" aria-pressed="${recordsMode === 'month'}">월</button>
    <button type="button" data-mode="day" class="${recordsMode === 'day' ? 'on' : ''}" aria-pressed="${recordsMode === 'day'}">일</button>
  </div>`;
}

const monthFirst = (ym) => `${ym}-01`;
function monthLast(ym) {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
}
function shiftMonth(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

// 운동한 날 표시: 운동화 아이콘 (2026-12-30 사용자 요청)
const SHOE = '<svg class="ic-ex" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 13.2C3 11 4 9.6 5.4 9.6c.9 0 1.5.6 2.4.6 1 0 1.5-1.2 1.9-2.4.2-.6.9-.9 1.5-.6l1.3.7c.5.3.7.9.5 1.4l-.3.7 1.2.6.5-.8.9.5-.5.8c2.4 1.2 4.6 1.6 6.1 2.4 1 .5 1.6 1.4 1.6 2.4V14H3z"/><path d="M2.5 15.2h19.6v1.3c0 .8-.6 1.4-1.4 1.4H3.9c-.8 0-1.4-.6-1.4-1.4z"/></svg>';

function renderMonth(el) {
  const today = localDateString();
  if (!recordsMonth) recordsMonth = (recordsDate || today).slice(0, 7);
  const ym = recordsMonth;
  const first = monthFirst(ym);
  const last = monthLast(ym);
  const st = store.state;
  const loaded = (() => { for (let d = first; d <= last && d <= today; d = addDays(d, 1)) if (!st.loaded.has(d)) return false; return true; })();
  const weightDays = new Set(st.weights.map((w) => w.date));
  const inbodyDays = new Set(st.body.filter((r) => ['골격근량_kg', '체지방량_kg', '체지방률_%', '기초대사량_kcal', '내장지방레벨'].some((k) => toNum(r[k]) !== null)).map((r) => r['날짜']));
  const lead = new Date(`${first}T00:00:00`).getDay(); // 0=일요일
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push('<div class="cal-cell empty" aria-hidden="true"></div>');
  const plan = periodPlan(st.period, today);
  // 생리 예정일이 있으면 그 달까지 앞으로 넘겨 볼 수 있음
  const lastPred = plan && plan.predicted.length ? plan.predicted[plan.predicted.length - 1].end.slice(0, 7) : '';
  const maxMonth = lastPred > today.slice(0, 7) ? lastPred : today.slice(0, 7);
  let recDays = 0;
  let exDays = 0;
  let kcalSum = 0;
  let kcalDays = 0;
  for (let d = first; d <= last; d = addDays(d, 1)) {
    const future = d > today;
    const pd = periodDay(plan, d);
    const day = st.days.get(d) || { meals: [], exercises: [], suppLogs: [] };
    const kcal = sumNutrients(day.meals)['칼로리_kcal'];
    const g = store.goalOn(d);
    const goalKcal = g ? toNum(g['목표_kcal']) : null;
    const hasMeal = day.meals.length > 0;
    if (hasMeal || day.exercises.length || weightDays.has(d)) recDays++;
    if (day.exercises.length) exDays++;
    if (hasMeal && kcal.known) { kcalSum += kcal.sum; kcalDays++; }
    const marks = [
      pd && pd.kind === 'ovulation' ? '<i class="mk ov" title="배란 예정"></i>' : '',
      day.exercises.length ? `<span title="운동">${SHOE}</span>` : '',
    ].join('');
    const perCls = pd ? ` per-${pd.kind}${pd.kind !== 'ovulation' && pd.start === d ? ' per-first' : ''}${pd.kind !== 'ovulation' && pd.end === d ? ' per-last' : ''}` : '';
    const perText = pd ? { actual: ' 생리', predicted: ' 생리 예정', ovulation: ' 배란 예정' }[pd.kind] : '';
    cells.push(`<button type="button" class="cal-cell${d === today ? ' today' : ''}${future ? ' future' : ''}${d === recordsSel ? ' sel' : ''}${perCls}" data-cal="${d}" aria-pressed="${d === recordsSel}"
      aria-label="${esc(dateLabel(d))}${perText}${hasMeal ? ` ${fmt(kcal.sum)}kcal` : ''}${inbodyDays.has(d) ? ' 인바디 측정' : (weightDays.has(d) ? ' 체중 기록' : '')}">
      <span class="cal-num">${Number(d.slice(8))}</span>
      <span class="cal-ring-wrap">
        ${hasMeal && goalKcal ? kcalRing(kcal.sum, goalKcal, 'ring cal-ring') : `<span class="cal-ring blank">${hasMeal ? fmt(kcal.sum) : ''}</span>`}
        ${inbodyDays.has(d) ? '<b class="wt-check ib" title="인바디 측정">✓</b>' : (weightDays.has(d) ? '<b class="wt-check" title="체중 기록">✓</b>' : '')}
      </span>
      <span class="cal-marks">${marks}</span>
    </button>`);
  }
  const [y, m] = ym.split('-');
  el.innerHTML = `
    ${modeSeg()}
    <header class="date-nav">
      <button type="button" class="icon-btn" data-month="-1" aria-label="전달">‹</button>
      <h2 class="month-title">${y}년 ${Number(m)}월</h2>
      <button type="button" class="icon-btn" data-month="1" aria-label="다음달" ${ym >= maxMonth ? 'disabled' : ''}>›</button>
    </header>
    <section class="card">
      <div class="cal-head">${['일', '월', '화', '수', '목', '금', '토'].map((w) => `<span>${w}</span>`).join('')}</div>
      <div class="cal-grid">${cells.join('')}</div>
      ${loaded ? '' : '<p class="empty">불러오는 중…</p>'}
      <details class="cal-help"><summary>표시 설명</summary>
        <p class="muted small cal-legend"><span class="mini-ring"></span> 목표 대비 먹은 칼로리 · <b class="wt-check">✓</b> 체중 · <b class="wt-check ib">✓</b> 인바디 · ${SHOE} 운동${plan ? ` · <span class="lg per-a"></span> 생리 · <span class="lg per-p"></span> 예정${plan.settings.showOvulation ? ' · <i class="mk ov"></i> 배란 예정' : ''}` : ''}</p>
        ${isNightMode() ? '<p class="muted small">야간 근무 모드: 각 칸은 그날 낮 12시부터 다음 날 낮 12시까지임</p>' : ''}
      </details>
      ${st.period && st.period.error ? `<p class="hint">생리 트래커 시트를 읽지 못함 (${esc(st.period.error)}). 스크립트 속성 PERIOD_SHEET_ID 확인</p>` : ''}
      ${plan && plan.stats.avgCycle ? `<p class="muted small">평균 주기 ${fmt(plan.stats.avgCycle, 1)}일 (최근 ${plan.stats.count}주기, ±${fmt(plan.stats.stdev, 1)}일) · 생리 트래커 기준</p>` : ''}
    </section>
    ${recordsSel && recordsSel.slice(0, 7) === ym ? daySummary(recordsSel, plan, weightDays, inbodyDays) : ''}
    <section class="card">
      <dl class="kv">
        <div><dt>기록한 날</dt><dd>${recDays}일</dd></div>
        <div><dt>운동한 날</dt><dd>${exDays}일</dd></div>
        <div><dt>하루 평균 섭취</dt><dd>${kcalDays ? fmt(Math.round(kcalSum / kcalDays)) + ' kcal' : '—'}</dd></div>
      </dl>
    </section>`;
}

/** 캘린더 아래 그날 간단 기록. 3칸 격자(이름 위·숫자 아래): 체중·kcal·운동 / 탄수화물·단백질·지방, 그다음 생리·메모 */
function daySummary(date, plan, weightDays, inbodyDays) {
  const st = store.state;
  const day = st.days.get(date);
  const loaded = st.loaded.has(date);
  const stat = (k, v, more = '') => `<div class="ds-stat"><span class="k">${esc(k)}</span><span class="v">${v ? `<span class="nm">${esc(v)}</span>${more ? `<span class="more">${esc(more)}</span>` : ''}` : '—'}</span></div>`;
  const line = (k, v) => `<p class="ds-line"><span class="k">${esc(k)}</span> ${esc(v)}</p>`;
  const parts = [];

  const w = st.weights.find((x) => x.date === date);
  const weightText = w ? `${fmt(w.weight, 1)}kg${inbodyDays.has(date) ? ' · 인바디' : ''}` : '';
  let kcalText = '';
  let s = null;
  if (day && day.meals.length) {
    s = sumNutrients(day.meals);
    const g = store.goalOn(date);
    const goalKcal = g ? toNum(g['목표_kcal']) : null;
    kcalText = `${sv(s['칼로리_kcal'])}${goalKcal ? ` / ${fmt(goalKcal)}` : ''}`;
  }
  // 운동이 여러 개면 '첫 종목 외 n개'. 칸이 좁으면 종목 이름만 줄이고 '외 n개'는 항상 보임
  let exText = '';
  let exMore = '';
  if (day && day.exercises.length) {
    const n = day.exercises.length;
    exText = day.exercises[0]['종목'];
    if (n > 1) exMore = ` 외 ${n - 1}개`;
  }
  if (weightText || kcalText || exText) parts.push(`<div class="ds-grid">${stat('체중', weightText)}${stat('kcal', kcalText)}${stat('운동', exText, exMore)}</div>`);
  if (s) {
    parts.push(`<div class="ds-grid">${stat('탄수화물', `${sv(s['탄수화물_g'])}g`)}${stat('단백질', `${sv(s['단백질_g'])}g`)}${stat('지방', `${sv(s['지방_g'])}g`)}</div>`);
  }

  const pd = periodDay(plan, date);
  if (pd) parts.push(line('생리', pd.kind === 'actual' ? `${pd.day}일째` : pd.kind === 'predicted' ? `예정 (${pd.day}일째)` : '배란 예정일'));
  const memo = store.memoOn(date);
  if (memo) parts.push(line('메모', memo));

  return `
    <section class="card day-sum" aria-label="${esc(dateLabel(date))} 요약">
      <div class="ds-head">
        <h3>${esc(dateLabel(date))}</h3>
        <button type="button" class="link" data-detail="${esc(date)}">자세히 보기 ›</button>
      </div>
      ${parts.length ? parts.join('') : `<p class="empty">${loaded || date > localDateString() ? '기록 없음' : '불러오는 중…'}</p>`}
    </section>`;
}

export function renderRecords(el) {
  if (recordsMode === 'month') { renderMonth(el); return; }
  if (!recordsDate) recordsDate = localDateString();
  const date = recordsDate;
  const loaded = store.state.loaded.has(date);
  const d = store.day(date);
  const s = sumNutrients(d.meals);
  const isToday = date === localDateString();
  const products = new Map(store.state.products.map((p) => [p.id, p]));

  const mealsBy = MEALS.map((m) => ({ m, items: d.meals.filter((x) => (x['끼니'] || '간식') === m) }))
    .concat([{ m: '기타', items: d.meals.filter((x) => x['끼니'] && !MEALS.includes(x['끼니'])) }])
    .filter((g) => g.items.length);

  el.innerHTML = `
    ${modeSeg()}
    <header class="date-nav">
      <button type="button" class="icon-btn" data-day="-1" aria-label="전날">‹</button>
      <input type="date" value="${esc(date)}" data-pick aria-label="날짜 선택">
      <button type="button" class="icon-btn" data-day="1" aria-label="다음날">›</button>
    </header>
    <h2 class="page-title">${esc(dateLabel(date))}</h2>
    ${!loaded ? '<p class="empty">불러오는 중…</p>' : `
    <section class="card">
      <p class="sum-line">${sv(s['칼로리_kcal'])} kcal
        ${MACROS.map((m) => `<span><span class="dot" style="background:${m.color}"></span>${m.name.slice(0, 1)} ${sv(s[m.key])}g</span>`).join('')}</p>
      <p class="muted small">나트륨 ${sv(s['나트륨_mg'])}mg · 식이섬유 ${sv(s['식이섬유_g'], 1)}g
        ${d.meals.some((m) => NUTRIENTS.some((n) => m[n.key] === '' || m[n.key] == null)) ? ' · 빈칸은 합계에서 뺌' : ''}</p>
    </section>

    <section class="card">
      <div class="card-head"><h3>식단</h3><button type="button" class="btn small" data-add="meal">+ 추가</button></div>
      ${mealsBy.length ? mealsBy.map((g) => `
        <h4 class="sub">${esc(g.m)}</h4>
        <ul class="list compact">${g.items.map((x) => `
          <li><button type="button" class="list-btn" data-meal="${esc(x['기록ID'])}">
            <span>${esc(x['음식명'])} <small class="muted">${x['분량_g'] !== '' && x['분량_g'] != null ? fmt(x['분량_g']) + 'g · ' : ''}${esc(x['일시'].slice(11))}${x['값출처'] && x['값출처'] !== '직접입력' ? ' · ' + esc(x['값출처']) : ''}</small></span>
            <span>${fmt(x['칼로리_kcal'])} <small>kcal</small></span></button></li>`).join('')}</ul>`).join('')
        : '<p class="empty">식단 기록 없음</p>'}
    </section>

    <section class="card">
      <div class="card-head"><h3>운동</h3><button type="button" class="btn small" data-add="exercise">+ 추가</button></div>
      ${d.exercises.length ? `<ul class="list compact">${d.exercises.map((x) => `
        <li><button type="button" class="list-btn" data-ex="${esc(x['기록ID'])}">
          <span>${esc(x['종목'])}${x['부위'] ? ` <span class="tag">${esc(x['부위'])}</span>` : ''} <small class="muted">${esc(exerciseDetail(x) + burnText(x))}</small></span>
          <small class="muted">${esc(x['일시'].slice(11))}</small></button></li>`).join('')}</ul>`
        : '<p class="empty">운동 기록 없음</p>'}
    </section>

    <section class="card">
      <div class="card-head"><h3>영양제</h3></div>
      ${d.suppLogs.length ? `<ul class="list compact">${d.suppLogs.map((x) => {
        const p = products.get(x['제품ID']);
        return `<li class="list-row"><span>✓ ${esc(p ? p.name : '삭제된 제품')} <small class="muted">× ${fmt(x['수량'])}</small></span>
          <small class="muted">${esc(x['일시'].slice(11))}</small></li>`;
      }).join('')}</ul>` : '<p class="empty">영양제 기록 없음</p>'}
      ${isToday ? '' : '<p class="hint">영양제 체크는 오늘 화면에서 함</p>'}
    </section>
    ${memoCard(date, '메모')}`}`;
}

export function bindRecords(el, rerender) {
  const go = async (date) => {
    recordsDate = date;
    rerender();
    if (!store.state.loaded.has(date)) {
      const r = await store.ensureDay(date);
      if (!r.ok) toast(errorText(r), 'error');
      rerender();
    }
  };
  const loadMonth = async () => {
    const today = localDateString();
    const first = monthFirst(recordsMonth);
    let last = monthLast(recordsMonth);
    if (last > today) last = today;
    if (first > today) return;
    const r = await store.ensureRange(first, last);
    if (!r.ok) toast(errorText(r), 'error');
    rerender();
  };
  el.addEventListener('click', (e) => {
    const md = e.target.closest('[data-mode]');
    if (md) {
      recordsMode = md.dataset.mode;
      if (recordsMode === 'month') {
        const base = recordsDate || localDateString();
        recordsMonth = base.slice(0, 7);
        recordsSel = base;
        rerender(); loadMonth();
      } else go(recordsSel || recordsDate || localDateString());
      return;
    }
    const mn = e.target.closest('[data-month]');
    if (mn) { recordsMonth = shiftMonth(recordsMonth, Number(mn.dataset.month)); rerender(); loadMonth(); return; }
    const cd = e.target.closest('[data-cal]');
    if (cd) {
      recordsSel = cd.dataset.cal;
      rerender();
      return;
    }
    const dt = e.target.closest('[data-detail]');
    if (dt) {
      recordsMode = 'day';
      go(dt.dataset.detail);
      window.scrollTo(0, 0);
      return;
    }
    const nav = e.target.closest('[data-day]');
    if (nav) go(addDays(recordsDate, Number(nav.dataset.day)));
    const add = e.target.closest('[data-add]');
    if (add) {
      if (add.dataset.add === 'meal') openMealForm({ date: recordsDate });
      if (add.dataset.add === 'exercise') openExerciseForm({ date: recordsDate });
    }
    const m = e.target.closest('[data-meal]');
    if (m) openMealForm({ existing: store.day(recordsDate).meals.find((x) => x['기록ID'] === m.dataset.meal) });
    const x = e.target.closest('[data-ex]');
    if (x) openExerciseForm({ existing: store.day(recordsDate).exercises.find((r) => r['기록ID'] === x.dataset.ex) });
  });
  el.addEventListener('change', (e) => {
    if (e.target.matches('[data-pick]') && e.target.value) go(e.target.value);
  });
  el.addEventListener('submit', submitMemo);
}

/** 기록 탭을 열 때: 월 보기면 그 달을 불러옴 */
export async function prepareRecords(rerender) {
  if (recordsMode !== 'month') return;
  if (!recordsMonth) recordsMonth = (recordsDate || localDateString()).slice(0, 7);
  const today = localDateString();
  const first = monthFirst(recordsMonth);
  let last = monthLast(recordsMonth);
  if (last > today) last = today;
  if (first > today) return;
  const r = await store.ensureRange(first, last);
  if (!r.ok) toast(errorText(r), 'error');
  rerender();
}

export function currentRecordsDate() {
  return recordsDate || localDateString();
}

// ---------------------------------------------------------------- 목표

// 체중 추세 표시 기간. 이 기기 설정으로 저장함 (기본 1년, 2026-12-30 사용자 요청)
export const CHART_RANGES = [
  { key: '1m', label: '1개월', days: 30 },
  { key: '3m', label: '3개월', days: 91 },
  { key: '6m', label: '6개월', days: 182 },
  { key: '1y', label: '1년', days: 365 },
  { key: 'all', label: '전체', days: null },
];
const CHART_RANGE_KEY = 'diet-app-chart-range';
export function chartRange() {
  let k = null;
  try { k = localStorage.getItem(CHART_RANGE_KEY); } catch (e) { /* 무시 */ }
  return CHART_RANGES.find((r) => r.key === k) || CHART_RANGES.find((r) => r.key === '1y');
}
export function setChartRange(key) {
  try { localStorage.setItem(CHART_RANGE_KEY, key); } catch (e) { /* 무시 */ }
}

const INBODY_MARK_KEYS = ['골격근량_kg', '체지방량_kg', '체지방률_%', '기초대사량_kcal', '내장지방레벨'];

/** 체중 추세: 목표 기간과 상관없이 고른 기간 전체를 그림. 목표가 있으면 계획선을 겹쳐 그림 */
function weightChart(weights, goal, body = []) {
  const W = 320;
  const H = 150;
  const pad = { l: 34, r: 10, t: 10, b: 22 };
  const range = chartRange();
  const today = localDateString();
  const all = weights.filter((w) => w.weight !== null);
  let to = today;
  let from = range.days ? addDays(today, -range.days) : (all.length ? all[0].date : addDays(today, -30));
  if (all.length && range.days === null && all[0].date > from) from = all[0].date;
  if (from >= to) from = addDays(to, -1);

  const inbodyDates = new Set(body.filter((r) => INBODY_MARK_KEYS.some((k) => toNum(r[k]) !== null)).map((r) => r['날짜']));
  const raw = all.filter((w) => w.date >= from && w.date <= to);
  // 기록이 많으면 며칠씩 묶어 평균으로 그림 (점 70개 이하가 되게 3일·7일·14일·30일 중 고름)
  const bucketDays = raw.length <= CHART_MAX_POINTS ? 1
    : ([3, 7, 14, 30].find((k) => Math.ceil(daysBetween(from, to) / k) <= CHART_MAX_POINTS) || 30);
  const pts = bucketDays === 1 ? raw.map((p) => ({ ...p, n: 1 })) : bucketize(raw, from, bucketDays);
  const ys = pts.map((p) => p.weight);
  if (bucketDays > 1) raw.filter((p) => inbodyDates.has(p.date)).forEach((p) => ys.push(p.weight));

  // 계획선: 목표 기간 중 화면 범위에 들어오는 부분만
  let plan = null;
  if (goal && toNum(goal['시작체중_kg']) !== null && toNum(goal['목표체중_kg']) !== null) {
    const gs = goal['시작일'];
    const ge = goal['종료일'];
    const w0 = toNum(goal['시작체중_kg']);
    const w1 = toNum(goal['목표체중_kg']);
    const at = (d) => w0 + (w1 - w0) * (daysBetween(gs, d) / Math.max(1, daysBetween(gs, ge)));
    const a = gs < from ? from : gs;
    const b = ge > to ? to : ge;
    if (a < b) {
      plan = { a, b, wa: at(a), wb: at(b) };
      ys.push(plan.wa, plan.wb);
    }
  }
  if (!ys.length) return '<p class="empty">이 기간에 체중 기록 없음</p>';
  const { lo: yMin, hi: yMax, ticks } = niceAxis(Math.min(...ys), Math.max(...ys));
  const span = Math.max(1, daysBetween(from, to));
  const x = (d) => pad.l + (daysBetween(from, d) / span) * (W - pad.l - pad.r);
  const y = (v) => pad.t + (1 - (v - yMin) / (yMax - yMin || 1)) * (H - pad.t - pad.b);
  const label = (d) => (span > 200 ? `${d.slice(2, 4)}.${d.slice(5, 7)}` : shortDate(d));
  const line = pts.map((p) => `${x(p.date).toFixed(1)},${y(p.weight).toFixed(1)}`).join(' ');
  const dense = pts.length > 30; // 점이 많으면 점은 숨기고 선만 (누르면 그 점만 보임)
  const r = 2.5;
  const ibPts = raw.filter((p) => inbodyDates.has(p.date));
  const hasInbody = ibPts.length > 0;
  const avgText = { 3: '3일 평균', 7: '주 평균', 14: '2주 평균', 30: '월 평균' }[bucketDays];
  return `<div class="chart-wrap" data-chart>
  <svg class="chart${dense ? ' dense' : ''}" viewBox="0 0 ${W} ${H}" role="img" aria-label="체중 추세 ${pts.length}개 기록. 점을 누르면 자세히 보임">
    ${ticks.map((t) => `<line x1="${pad.l}" y1="${y(t).toFixed(1)}" x2="${W - pad.r}" y2="${y(t).toFixed(1)}" class="grid"/>
    <text x="${pad.l - 6}" y="${(y(t) + 3.5).toFixed(1)}" class="axis" text-anchor="end">${fmt(t, t % 1 ? 1 : 0)}</text>`).join('')}
    <line x1="${pad.l}" y1="${H - pad.b}" x2="${W - pad.r}" y2="${H - pad.b}" class="base"/>
    <text x="${pad.l}" y="${H - 6}" class="axis">${esc(label(from))}</text>
    <text x="${W - pad.r}" y="${H - 6}" class="axis" text-anchor="end">${esc(label(to))}</text>
    ${plan ? `<line x1="${x(plan.a)}" y1="${y(plan.wa)}" x2="${x(plan.b)}" y2="${y(plan.wb)}" class="plan"/>` : ''}
    ${pts.length > 1 ? `<polyline points="${line}" class="line"/>` : ''}
    ${pts.filter((p) => !(p.n === 1 && !p.to && inbodyDates.has(p.date))).map((p) => p.to
      ? `<circle cx="${x(p.date).toFixed(1)}" cy="${y(p.weight).toFixed(1)}" r="${r}" class="pt" data-date="${esc(p.date)}"
          data-from="${esc(p.from)}" data-to="${esc(p.to)}" data-avg="${p.weight}" data-n="${p.n}" data-min="${p.min}" data-max="${p.max}"></circle>`
      : `<circle cx="${x(p.date).toFixed(1)}" cy="${y(p.weight).toFixed(1)}" r="${r}" class="pt" data-date="${esc(p.date)}"></circle>`).join('')}
    ${ibPts.map((p) => `<circle cx="${x(p.date).toFixed(1)}" cy="${y(p.weight).toFixed(1)}" r="4.5" class="pt-inbody" data-date="${esc(p.date)}"></circle>`).join('')}
  </svg>
  <div class="chart-tip" hidden></div>
  </div>
  <p class="muted small">${[avgText ? `선: ${avgText} (기록 ${raw.length}개)` : '', plan ? '점선: 목표 계획선' : '', hasInbody ? '○ 인바디 측정' : ''].filter(Boolean).join(' · ')}</p>`;
}

/** 그래프를 누른 위치에서 가장 가까운 점의 날짜·체중·인바디 값을 말풍선으로 보여 줌 */
function showChartTip(wrap, clientX) {
  const svg = wrap.querySelector('svg');
  const dots = [...svg.querySelectorAll('[data-date]')];
  if (!dots.length) return;
  let best = null;
  let bestD = Infinity;
  dots.forEach((c) => {
    const r = c.getBoundingClientRect();
    const d = Math.abs(r.left + r.width / 2 - clientX);
    if (d < bestD) { bestD = d; best = c; }
  });
  const tip = wrap.querySelector('.chart-tip');
  if (best.dataset.from) {
    const ds = best.dataset;
    tip.innerHTML = `<div class="tip-date">${esc(shortDate(ds.from))} ~ ${esc(shortDate(ds.to))} 평균</div>
      <div class="tip-main">${fmt(Number(ds.avg), 1)} kg</div>
      <div class="muted small">기록 ${esc(ds.n)}개${Number(ds.n) > 1 ? ` · ${fmt(Number(ds.min), 1)} ~ ${fmt(Number(ds.max), 1)} kg` : ''}</div>`;
    placeTip(wrap, tip, best, dots);
    return;
  }
  const date = best.dataset.date;
  const st = store.state;
  const w = st.weights.find((x) => x.date === date);
  const b = st.body.find((x) => x['날짜'] === date) || {};
  const extra = INBODY_KEYS.filter((k) => toNum(b[k.key]) !== null)
    .map((k) => `<div><span>${k.name}</span><b>${fmt(toNum(b[k.key]), k.digits)}${k.unit ? ' ' + k.unit : ''}</b></div>`).join('');
  tip.innerHTML = `<div class="tip-date">${esc(dateLabel(date))}${extra ? ' <span class="tag">인바디</span>' : ''}</div>
    <div class="tip-main">${w ? fmt(w.weight, 1) : '—'} kg</div>
    ${extra ? `<div class="tip-grid">${extra}</div>` : ''}
    ${b['메모'] ? `<div class="muted small">${esc(b['메모'])}</div>` : ''}`;
  placeTip(wrap, tip, best, dots);
}

function placeTip(wrap, tip, best, dots) {
  dots.forEach((c) => c.classList.toggle('sel', c === best));
  tip.hidden = false;
  const wr = wrap.getBoundingClientRect();
  const br = best.getBoundingClientRect();
  const cx = br.left + br.width / 2 - wr.left;
  const tw = tip.offsetWidth;
  tip.style.left = `${Math.max(0, Math.min(wr.width - tw, cx - tw / 2))}px`;
  const top = br.top - wr.top - tip.offsetHeight - 10;
  tip.style.top = `${top < 0 ? br.bottom - wr.top + 10 : top}px`;
}

const CHART_MAX_POINTS = 70;

/**
 * 세로축: 보이는 값의 최저~최고에 위아래 여백을 두고, 0.5·1·2·5kg 중 눈금이 3~5개 되는 간격을 고름.
 * 변화가 작아도 최소 2kg 폭은 보여 줘서 작은 흔들림이 과장되지 않게 함 (제안값)
 */
function niceAxis(min, max) {
  const MIN_SPAN = 2;
  let lo = min;
  let hi = max;
  if (hi - lo < MIN_SPAN) { const mid = (lo + hi) / 2; lo = mid - MIN_SPAN / 2; hi = mid + MIN_SPAN / 2; }
  const padY = (hi - lo) * 0.12;
  lo -= padY;
  hi += padY;
  const step = [0.5, 1, 2, 5, 10].find((st) => (hi - lo) / st <= 4) || 10;
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let t = lo; t <= hi + 1e-9; t += step) ticks.push(Math.round(t * 10) / 10);
  return { lo, hi, ticks };
}

/** from부터 k일씩 묶어 평균 체중을 냄. 점은 그 구간 기록들의 가운데 날짜에 둠 */
function bucketize(points, from, k) {
  const groups = new Map();
  points.forEach((p) => {
    const i = Math.floor(daysBetween(from, p.date) / k);
    if (!groups.has(i)) groups.set(i, []);
    groups.get(i).push(p);
  });
  return [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([i, g]) => {
    const ws = g.map((p) => p.weight);
    const avg = Math.round((ws.reduce((a, b) => a + b, 0) / ws.length) * 10) / 10;
    return {
      date: g[Math.floor(g.length / 2)].date, weight: avg, n: g.length,
      from: addDays(from, i * k), to: addDays(from, i * k + k - 1),
      min: Math.min(...ws), max: Math.max(...ws),
    };
  });
}

function chartRangeSeg() {
  const cur = chartRange().key;
  return `<div class="range-seg" role="group" aria-label="표시 기간">${CHART_RANGES.map((r) =>
    `<button type="button" data-range="${r.key}" class="${r.key === cur ? 'on' : ''}" aria-pressed="${r.key === cur}">${r.label}</button>`).join('')}</div>`;
}

const INBODY_KEYS = [
  { key: '체지방률_%', name: '체지방률', unit: '%', digits: 1 },
  { key: '골격근량_kg', name: '골격근량', unit: 'kg', digits: 1 },
  { key: '체지방량_kg', name: '체지방량', unit: 'kg', digits: 1 },
  { key: '기초대사량_kcal', name: '기초대사량', unit: 'kcal', digits: 0 },
  { key: '내장지방레벨', name: '내장지방', unit: '', digits: 0 },
];

function inbodyRows() {
  return store.state.body.filter((r) => r['날짜'] && INBODY_KEYS.some((k) => toNum(r[k.key]) !== null));
}

/** 지난 인바디 (설정 → 지난 인바디). 최근 것부터, 누르면 그날 값을 고침 */
function pastInbodyHtml() {
  const rows = inbodyRows().slice().reverse();
  if (!rows.length) return '<p class="empty">인바디 기록 없음</p>';
  return `<p class="hint">날짜마다 한 줄씩 쌓임. 같은 날짜에 다시 입력하면 그날 값을 고침</p>
    <ul class="list compact">${rows.map((r) => `<li><button type="button" class="list-btn col-btn" data-inbody-date="${esc(r['날짜'])}">
      <span><strong>${esc(r['날짜'])}</strong>
        <small class="muted">${INBODY_KEYS.filter((k) => toNum(r[k.key]) !== null).map((k) => `${k.name} ${fmt(toNum(r[k.key]), k.digits)}${k.unit}`).join(' · ')}</small></span>
      <span aria-hidden="true">›</span></button></li>`).join('')}</ul>`;
}

function inbodyCard(body) {
  const rows = body.filter((r) => INBODY_KEYS.some((k) => toNum(r[k.key]) !== null));
  const last = rows[rows.length - 1];
  const prev = rows[rows.length - 2];
  return `<section class="card">
    <div class="card-head"><h3>인바디</h3><button type="button" class="btn small" data-act="inbody">+ 인바디 입력</button></div>
    ${last ? `<p class="muted small">최근 측정 ${esc(last['날짜'])}${prev ? ` · 이전 ${esc(prev['날짜'])}와 비교` : ''}</p>
      <dl class="kv">${INBODY_KEYS.filter((k) => toNum(last[k.key]) !== null).map((k) => {
        const now = toNum(last[k.key]);
        const before = prev ? toNum(prev[k.key]) : null;
        const diff = before !== null ? Math.round((now - before) * 10) / 10 : null;
        return `<div><dt>${k.name}</dt><dd>${fmt(now, k.digits)}${k.unit ? ' ' + k.unit : ''}
          ${diff !== null && diff !== 0 ? `<small class="muted">${diff > 0 ? '▲' : '▼'} ${fmt(Math.abs(diff), k.digits)}</small>` : ''}</dd></div>`;
      }).join('')}</dl>
      ${toNum(last['기초대사량_kcal']) !== null ? '<p class="muted small">목표 칼로리 계산에 이 기초대사량을 씀</p>' : ''}`
      : '<p class="empty">인바디 기록 없음. 바이오그램 앱 값을 옮겨 적으면 목표 계산에 기초대사량을 씀</p>'}
  </section>`;
}

export function renderGoal(el) {
  const st = store.state;
  const goal = store.activeGoal();
  const today = localDateString();
  const lw = store.latestWeight();
  const past = pastGoals();

  let goalCard;
  if (goal) {
    const total = Math.max(1, daysBetween(goal['시작일'], goal['종료일']));
    const passed = Math.min(total, Math.max(0, daysBetween(goal['시작일'], today)));
    const left = daysBetween(today, goal['종료일']);
    goalCard = `<section class="card">
      <div class="card-head"><h3>진행 중 목표</h3><span class="tag">D-${left}</span></div>
      <p class="muted">${esc(goal['시작일'])} ~ ${esc(goal['종료일'])} · ${passed}/${total}일</p>
      <div class="bar"><span style="width:${pct(passed, total)}%;background:var(--ring)"></span></div>
      <dl class="kv three">
        <div><dt>시작</dt><dd>${fmt(goal['시작체중_kg'], 1)}kg</dd></div>
        <div><dt>현재</dt><dd>${lw ? fmt(lw.weight, 1) + 'kg' : '—'}</dd></div>
        <div><dt>목표</dt><dd>${fmt(goal['목표체중_kg'], 1)}kg</dd></div>
      </dl>
      <p class="sum-line">하루 ${fmt(goal['목표_kcal'])} kcal
        ${MACROS.map((m) => `<span><span class="dot" style="background:${m.color}"></span>${m.name.slice(0, 1)} ${fmt(goal[m.key])}g</span>`).join('')}</p>
      <div class="card-foot">
        <button type="button" class="btn small" data-act="weight">체중 기록</button>
        <button type="button" class="btn small" data-act="edit-goal">목표 수정</button>
      </div>
    </section>`;
  } else {
    goalCard = `<section class="card empty-card">
      <p>진행 중인 목표가 없음</p>
      <button type="button" class="btn primary" data-act="new-goal">새 목표 설정</button>
    </section>`;
  }

  el.innerHTML = `
    <h2 class="page-title">목표</h2>
    ${goalCard}
    <section class="card">
      <div class="card-head"><h3>체중 추세</h3>${goal ? '' : '<button type="button" class="btn small" data-act="weight">체중 기록</button>'}</div>
      ${chartRangeSeg()}
      ${weightChart(st.weights, goal, st.body)}
    </section>
    ${inbodyCard(st.body)}
    <section class="card">
      <h3>설정</h3>
      <ul class="list compact">
        <li><button type="button" class="list-btn" data-act="past-goals"><span>지난 목표${past.length ? ` <small class="muted">${past.length}개</small>` : ''}</span><span aria-hidden="true">›</span></button></li>
        <li><button type="button" class="list-btn" data-act="past-inbody"><span>지난 인바디${inbodyRows().length ? ` <small class="muted">${inbodyRows().length}개</small>` : ''}</span><span aria-hidden="true">›</span></button></li>
        <li><button type="button" class="list-btn" data-act="coach-settings"><span>코치 설정 <small class="muted">${esc(coachProfile().animal ? `${coachProfile().name} · ${coachProfile().tone}` : '고르기 전')}</small></span><span aria-hidden="true">›</span></button></li>
        <li><button type="button" class="list-btn" data-act="supps"><span>영양제 관리</span><span aria-hidden="true">›</span></button></li>
        <li><button type="button" class="list-btn" data-act="settings"><span>연결 설정</span><span aria-hidden="true">›</span></button></li>
        <li><label class="list-row night-row"><span>야간 근무 모드<small class="muted">하루를 낮 12시에 나누고 끼니 시간을 12시간 밂. 이 기기에만 적용</small></span>
          <input type="checkbox" class="switch" data-night ${isNightMode() ? 'checked' : ''}></label></li>
      </ul>
    </section>`;
}

function pastGoals() {
  return store.state.goals.filter((g) => g['상태'] !== '진행')
    .sort((a, b) => (a['시작일'] < b['시작일'] ? 1 : -1));
}

/** 지난 목표 목록 (설정 → 지난 목표에서만 봄) */
function pastGoalsHtml(past, summaries) {
  return `${past.length ? `<ul class="list compact">${past.map((g) => {
        const s = summaries[g['목표ID']] || {};
        return `<li class="list-row col">
          <span><span class="tag ${g['상태'] === '완료' ? '' : 'muted-tag'}">${esc(g['상태'])}</span>
            ${esc(g['시작일'])} ~ ${esc(g['종료일'])}</span>
          <small class="muted">${fmt(g['시작체중_kg'], 1)} → 목표 ${fmt(g['목표체중_kg'], 1)}kg
            · 실제 ${s.actualWeight != null ? fmt(s.actualWeight, 1) + 'kg' : '—'} · 기록 ${fmt(s.recordDays)}일 · ${fmt(g['목표_kcal'])}kcal</small>
        </li>`;
      }).join('')}</ul>` : '<p class="empty">지난 목표 없음</p>'}`;
}

export function bindGoal(el, { openSettings }) {
  el.addEventListener('change', (e) => {
    const nb = e.target.closest('[data-night]');
    if (!nb) return;
    setNightMode(nb.checked);
    store.dropSnapshot();
    toast(nb.checked ? '야간 근무 모드 켬' : '야간 근무 모드 끔');
    setTimeout(() => location.reload(), 600); // 날짜 묶음을 새 기준으로 다시 불러옴
  });
  el.addEventListener('click', (e) => {
    const cw = e.target.closest('[data-chart]');
    if (cw) {
      if (e.target.closest('.chart-tip')) { cw.querySelector('.chart-tip').hidden = true; cw.querySelectorAll('.sel').forEach((c) => c.classList.remove('sel')); return; }
      showChartTip(cw, e.clientX);
      return;
    }
    const rb = e.target.closest('[data-range]');
    if (rb) { setChartRange(rb.dataset.range); renderGoal(el); return; }
    const act = e.target.closest('[data-act]');
    if (!act) return;
    const a = act.dataset.act;
    if (a === 'new-goal' || a === 'edit-goal') openGoalForm();
    if (a === 'weight') openWeightForm();
    if (a === 'inbody') openBodyForm();
    if (a === 'coach-settings') openCoachSettings();
    if (a === 'supps') openSupplementManager();
    if (a === 'settings') openSettings();
    if (a === 'past-goals') openSheet('지난 목표', pastGoalsHtml(pastGoals(), store.state.summaries));
    if (a === 'past-inbody') {
      openSheet('지난 인바디', pastInbodyHtml(), (sheet) => {
        sheet.addEventListener('click', (ev) => {
          const b = ev.target.closest('[data-inbody-date]');
          if (b) openBodyForm(b.dataset.inbodyDate);
        });
      });
    }
  });
}
