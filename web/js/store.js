// 앱 상태. 시트가 원본이고, 여기에는 불러온 값과 방금 저장한 값만 둠.
// 기록 저장은 화면에 먼저 반영하고, 시트에는 보낼 목록(outbox)에 넣어 뒤에서 차례로 보냄 (2026-12-30 사용자 요청).
// 보낼 목록과 마지막 화면 상태는 이 기기의 localStorage에 둠. 목표·프로필은 서버 확인이 필요해 바로 보냄.
import { callApi } from './api.js';
import { localDateString, addDays, groupProducts, workDayOf, isNightMode } from './calc.js';

export const state = {
  today: localDateString(),
  profile: {},
  goals: [],
  summaries: {},
  productRows: [],
  products: [],
  weights: [],
  body: [],            // 내 상황(체중·인바디) 전체
  period: null,        // 생리 트래커 시트(읽기 전용). 연결 안 했으면 null
  frequentFoods: [],   // 최근 자주 먹은 음식 (서버가 식단 기록에서 셈)
  days: new Map(),     // 날짜 → { meals, exercises, suppLogs }
  loaded: new Set(),   // 불러온 날짜
  closedGoalIds: [],   // 이번 실행에서 자동으로 닫힌 목표
  ready: false,
  syncError: null,     // 시트로 보내지 못한 이유 (다시 시도 중)
};

const TAB_KEY = { '식단': 'meals', '운동': 'exercises', '영양제기록': 'suppLogs' };

const listeners = new Set();
export const onChange = (fn) => listeners.add(fn);
const emit = () => listeners.forEach((fn) => fn());

export function activeGoal() {
  return state.goals.find((g) => g['상태'] === '진행') || null;
}

export function day(date) {
  if (!state.days.has(date)) state.days.set(date, { meals: [], exercises: [], suppLogs: [] });
  return state.days.get(date);
}

const byTime = (a, b) => (a['일시'] < b['일시'] ? -1 : a['일시'] > b['일시'] ? 1 : 0);

/** 기간(from~to)의 기록과 공통 데이터를 불러옴 */
export async function load(from, to) {
  state.today = localDateString();
  const pendingAtStart = outbox.slice();
  // 야간 모드: 마지막 날의 다음 날 오전 기록까지 그날에 속하므로 하루 더 받음
  const r = await callApi('load', { from, to: isNightMode() ? addDays(to, 1) : to, today: state.today });
  if (!r.ok) return r;
  lastRange = [from, to];
  state.profile = r.profile || {};
  state.goals = r.goals || [];
  state.summaries = r.summaries || {};
  state.productRows = r.products || [];
  state.products = groupProducts(state.productRows);
  state.weights = r.weights || [];
  state.body = r.body || [];
  state.period = r.period || null;
  state.frequentFoods = r.frequentFoods || [];
  if (r.closedGoalIds && r.closedGoalIds.length) state.closedGoalIds = r.closedGoalIds;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    state.days.set(d, { meals: [], exercises: [], suppLogs: [] });
    state.loaded.add(d);
  }
  const put = (list, key) => (list || []).forEach((row) => {
    if (!row['일시']) return;
    const d = workDayOf(row['일시']);
    if (d >= from && d <= to) day(d)[key].push(row); // 범위 밖(야간 모드의 앞뒤 반나절)은 그 날을 불러올 때 받음
  });
  put(r.meals, 'meals');
  put(r.exercises, 'exercises');
  put(r.suppLogs, 'suppLogs');
  // 아직 시트에 안 간 기록을 다시 얹음 (요청 중에 보내진 것도 포함. 같은 ID면 덮어써서 중복 없음)
  const seen = new Set();
  pendingAtStart.concat(outbox).forEach((op) => {
    if (seen.has(op.opId)) return;
    seen.add(op.opId);
    applyLocal(op.action, op.payload);
  });
  state.days.forEach((v) => { v.meals.sort(byTime); v.exercises.sort(byTime); v.suppLogs.sort(byTime); });
  state.ready = true;
  emit();
  return r;
}

/** 기간 중 아직 안 불러온 날이 있으면 기간 전체를 불러옴 (월별 캘린더용, 최대 62일) */
export async function ensureRange(from, to) {
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (!state.loaded.has(d)) return load(from, to);
  }
  return { ok: true };
}

/** 그 날짜에 적용되던 목표 (진행 중 우선, 없으면 기간이 겹치는 가장 최근 목표) */
export function goalOn(date) {
  const cover = state.goals.filter((g) => g['시작일'] <= date && date <= g['종료일']);
  return cover.find((g) => g['상태'] === '진행') || cover[cover.length - 1] || null;
}

/** 아직 불러오지 않은 날짜면 그날만 불러옴 */
export async function ensureDay(date) {
  if (state.loaded.has(date)) return { ok: true };
  return load(date, date);
}

// ---------------------------------------------------------------- 화면에 바로 반영

function removeLocal(tab, id) {
  const key = TAB_KEY[tab];
  state.days.forEach((v) => { v[key] = v[key].filter((r) => r['기록ID'] !== id); });
}

function setWeightLocal(date, weight) {
  state.weights = state.weights.filter((w) => w.date !== date)
    .concat([{ date, weight }])
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

const round1 = (n) => Math.round(Number(n) * 10) / 10;

/** 서버 요청과 같은 내용을 화면 상태에 반영함. 보낼 목록을 다시 얹을 때도 씀 */
function applyLocal(action, p) {
  if (action === 'saveRecords') {
    p.records.forEach((rec) => {
      removeLocal(p.tab, rec['기록ID']);
      const list = day(workDayOf(rec['일시']))[TAB_KEY[p.tab]];
      list.push(rec);
      list.sort(byTime);
    });
  } else if (action === 'deleteRecords') {
    p.ids.forEach((id) => removeLocal(p.tab, id));
  } else if (action === 'saveProduct') {
    state.productRows = state.productRows.filter((x) => x['제품ID'] !== p.productId)
      .concat(p.rows.map((x) => ({ ...x, '제품ID': p.productId })));
    state.products = groupProducts(state.productRows);
  } else if (action === 'deleteProduct') {
    state.productRows = state.productRows.filter((x) => x['제품ID'] !== p.productId);
    state.products = groupProducts(state.productRows);
  } else if (action === 'addWeight') {
    const w = round1(p.weight);
    setWeightLocal(p.date, w);
    const b = state.body.find((x) => x['날짜'] === p.date);
    if (b) b['체중_kg'] = w; else state.body.push({ '날짜': p.date, '체중_kg': w });
    state.body.sort((a, c) => (a['날짜'] < c['날짜'] ? -1 : 1));
  } else if (action === 'saveBody') {
    const item = p.item;
    let b = state.body.find((x) => x['날짜'] === item['날짜']);
    if (!b) { b = { '날짜': item['날짜'] }; state.body.push(b); }
    Object.entries(item).forEach(([k, v]) => { if (v !== '' && v !== null && v !== undefined) b[k] = v; });
    state.body.sort((a, c) => (a['날짜'] < c['날짜'] ? -1 : 1));
    if (item['체중_kg'] !== '' && item['체중_kg'] != null) setWeightLocal(item['날짜'], round1(item['체중_kg']));
  } else if (action === 'saveMemo') {
    // 메모 지우기 (서버와 같게: 다른 값이 없으면 줄째 뺌)
    const b = state.body.find((x) => x['날짜'] === p.date);
    if (b) {
      b['메모'] = p.memo || '';
      const empty = Object.entries(b).every(([k, v]) => k === '날짜' || v === '' || v === null || v === undefined);
      if (empty) state.body = state.body.filter((x) => x !== b);
    }
  }
}

// ---------------------------------------------------------------- 시트로 보낼 목록

const OUTBOX_KEY = 'diet-app-outbox';
const SNAPSHOT_KEY = 'diet-app-snapshot';
const RETRY_MS = 15000;
// 이 오류는 잠시 뒤 다시 보냄. 비밀번호·잠김·옛 서버 코드는 설정을 고칠 때까지 멈춤.
const RETRY_ERRORS = new Set(['network', 'busy', 'server_error', 'bad_response']);
const HOLD_ERRORS = new Set(['unauthorized', 'locked', 'no_settings', 'unknown_action', 'server_not_configured']);

let outbox = readJson(OUTBOX_KEY, []);
let flushing = false;
let retryTimer = null;
let lastRange = null;
let notify = () => {};

function readJson(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key)); return v == null ? fallback : v; } catch (e) { return fallback; }
}
function saveOutbox() {
  try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox)); } catch (e) { /* 저장 공간 부족: 메모리에는 남음 */ }
}

/** 시트로 보내지 못하고 버린 기록을 알릴 함수 (app.js에서 toast를 넘김) */
export function setNotifier(fn) { notify = fn; }
export function pendingCount() { return outbox.length; }

function enqueue(action, payload) {
  const op = { opId: newId('Q'), action, payload, at: Date.now() };
  applyLocal(action, payload);
  outbox.push(op);
  saveOutbox();
  emit();
  flush();
  return op;
}

/** 보낼 목록을 순서대로 시트에 보냄. 한 번에 하나만 돌아감 */
export async function flush() {
  if (flushing || !outbox.length) return;
  flushing = true;
  clearTimeout(retryTimer);
  let dropped = false;
  try {
    while (outbox.length) {
      const op = outbox[0];
      const r = await callApi(op.action, op.payload);
      if (r.ok) {
        outbox.shift();
        state.syncError = null;
        saveOutbox();
        emit();
        continue;
      }
      if (HOLD_ERRORS.has(r.error)) { state.syncError = r; break; }
      if (RETRY_ERRORS.has(r.error) || !r.error) {
        state.syncError = r;
        retryTimer = setTimeout(flush, RETRY_MS);
        break;
      }
      // 값이 틀려 서버가 거절한 기록: 다시 보내도 안 되므로 버리고 알림
      outbox.shift();
      saveOutbox();
      dropped = true;
      notify(r, op);
    }
  } finally {
    flushing = false;
    emit();
  }
  if (dropped && lastRange) load(lastRange[0], lastRange[1]); // 화면을 시트 내용으로 되돌림
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => flush());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) flush(); else saveSnapshot(); });
}

// ---------------------------------------------------------------- 마지막 화면 상태 (앱을 열자마자 보여 줌)

const SNAPSHOT_DAYS = 14;

export function saveSnapshot() {
  if (!state.ready) return;
  const from = addDays(localDateString(), -SNAPSHOT_DAYS);
  const days = {};
  state.days.forEach((v, k) => { if (k >= from) days[k] = v; });
  const snap = {
    savedAt: Date.now(), profile: state.profile, goals: state.goals, summaries: state.summaries,
    productRows: state.productRows, weights: state.weights, body: state.body, period: state.period,
    frequentFoods: state.frequentFoods, night: isNightMode(), days,
  };
  try { localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(snap)); } catch (e) { /* 공간 부족이면 생략 */ }
}

/** 저장해 둔 화면 상태를 바로 띄움. 있으면 true. 이후 load()가 시트 내용으로 바꿈 */
export function restoreSnapshot() {
  const snap = readJson(SNAPSHOT_KEY, null);
  // 날짜를 묶은 기준(야간 모드)이 지금과 다르면 쓰지 않음
  if (!snap || !snap.days || !!snap.night !== isNightMode()) return false;
  state.today = localDateString();
  state.profile = snap.profile || {};
  state.goals = snap.goals || [];
  state.summaries = snap.summaries || {};
  state.productRows = snap.productRows || [];
  state.products = groupProducts(state.productRows);
  state.weights = snap.weights || [];
  state.body = snap.body || [];
  state.period = snap.period || null;
  state.frequentFoods = snap.frequentFoods || [];
  state.days = new Map(Object.entries(snap.days));
  outbox.forEach((op) => applyLocal(op.action, op.payload));
  state.ready = true;
  emit();
  return true;
}

/** 저장해 둔 화면 상태만 지움 (날짜 묶는 기준이 바뀔 때) */
export function dropSnapshot() {
  try { localStorage.removeItem(SNAPSHOT_KEY); } catch (e) { /* 무시 */ }
}

export function clearLocalData() {
  outbox = [];
  saveOutbox();
  try { localStorage.removeItem(SNAPSHOT_KEY); } catch (e) { /* 무시 */ }
}

let snapTimer = null;
listeners.add(() => { clearTimeout(snapTimer); snapTimer = setTimeout(saveSnapshot, 500); });

// ---------------------------------------------------------------- 저장 (화면 먼저, 시트는 뒤에서)

export async function saveRecord(tab, rec) {
  enqueue('saveRecords', { tab, records: [rec] });
  return { ok: true, queued: true };
}

export async function deleteRecord(tab, id) {
  enqueue('deleteRecords', { tab, ids: [id] });
  return { ok: true, queued: true };
}

export async function saveProduct(productId, rows) {
  enqueue('saveProduct', { productId, rows });
  return { ok: true, queued: true };
}

export async function deleteProduct(productId) {
  enqueue('deleteProduct', { productId });
  return { ok: true, queued: true };
}

export async function addWeight(date, weight) {
  const w = Number(weight);
  if (!(w >= 20 && w <= 300)) return { ok: false, error: 'invalid_weight' };
  const updated = state.weights.some((x) => x.date === date);
  enqueue('addWeight', { date, weight: w });
  return { ok: true, queued: true, weight: round1(w), updated };
}

/** 내 상황(체중·인바디) 저장. 빈칸으로 보낸 칸은 기존 값 유지 */
export async function saveBody(item) {
  const updated = state.body.some((x) => x['날짜'] === item['날짜']);
  enqueue('saveBody', { item });
  return { ok: true, queued: true, updated };
}

/** 그날 메모 (내 상황 탭 메모 칸). 없으면 '' */
export function memoOn(date) {
  const b = state.body.find((x) => x['날짜'] === date);
  return b && b['메모'] ? String(b['메모']) : '';
}

/** 하루 메모 저장. 내용이 있으면 saveBody(옛 서버 코드도 받음), 비우면 saveMemo로 지움 */
export async function saveMemo(date, memo) {
  const text = String(memo || '').trim().slice(0, 1000);
  const had = memoOn(date) !== '';
  if (text) enqueue('saveBody', { item: { '날짜': date, '메모': text } });
  else if (had) enqueue('saveMemo', { date, memo: '' });
  return { ok: true, queued: true, cleared: !text };
}

// 목표·프로필: 서버가 ID를 만들고 값을 검사하므로 바로 보내고 기다림 (자주 쓰지 않음)
export async function saveProfile(items) {
  const r = await callApi('saveProfile', { items });
  if (!r.ok) return r;
  Object.assign(state.profile, items);
  emit();
  return r;
}

export async function saveGoal(goal) {
  const r = await callApi('saveGoal', { goal, today: localDateString() });
  if (!r.ok) return r;
  state.goals.forEach((g) => { if (g['상태'] === '진행') g['상태'] = '변경됨'; });
  state.goals.push({ ...goal, '목표ID': r.goalId, '상태': '진행' });
  state.closedGoalIds = [];
  emit();
  return r;
}

export function latestWeight() {
  const w = state.weights.filter((x) => x.weight !== null);
  return w.length ? w[w.length - 1] : null;
}

/** 트래커에 생리 시작·종료를 적은 뒤 서버가 돌려준 새 기록으로 바꿈 */
export function setPeriod(period) {
  state.period = period || null;
  saveSnapshot();
  emit();
}

export function newId(prefix) {
  const u = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
  return `${prefix}-${u.replace(/-/g, '').slice(0, 16)}`;
}
