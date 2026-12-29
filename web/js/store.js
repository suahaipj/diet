// 앱 상태. 시트가 원본이고, 여기에는 불러온 값과 방금 저장한 값만 둠.
import { callApi } from './api.js';
import { localDateString, addDays, groupProducts } from './calc.js';

export const state = {
  today: localDateString(),
  profile: {},
  goals: [],
  summaries: {},
  productRows: [],
  products: [],
  weights: [],
  body: [],            // 내 상황(체중·인바디) 전체
  days: new Map(),     // 날짜 → { meals, exercises, suppLogs }
  loaded: new Set(),   // 불러온 날짜
  closedGoalIds: [],   // 이번 실행에서 자동으로 닫힌 목표
  ready: false,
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
  const r = await callApi('load', { from, to, today: state.today });
  if (!r.ok) return r;
  state.profile = r.profile || {};
  state.goals = r.goals || [];
  state.summaries = r.summaries || {};
  state.productRows = r.products || [];
  state.products = groupProducts(state.productRows);
  state.weights = r.weights || [];
  state.body = r.body || [];
  if (r.closedGoalIds && r.closedGoalIds.length) state.closedGoalIds = r.closedGoalIds;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    state.days.set(d, { meals: [], exercises: [], suppLogs: [] });
    state.loaded.add(d);
  }
  const put = (list, key) => (list || []).forEach((row) => {
    if (row['일시']) day(row['일시'].slice(0, 10))[key].push(row);
  });
  put(r.meals, 'meals');
  put(r.exercises, 'exercises');
  put(r.suppLogs, 'suppLogs');
  state.days.forEach((v) => { v.meals.sort(byTime); v.exercises.sort(byTime); v.suppLogs.sort(byTime); });
  state.ready = true;
  emit();
  return r;
}

/** 아직 불러오지 않은 날짜면 그날만 불러옴 */
export async function ensureDay(date) {
  if (state.loaded.has(date)) return { ok: true };
  return load(date, date);
}

function removeLocal(tab, id) {
  const key = TAB_KEY[tab];
  state.days.forEach((v) => { v[key] = v[key].filter((r) => r['기록ID'] !== id); });
}

export async function saveRecord(tab, rec) {
  const r = await callApi('saveRecords', { tab, records: [rec] });
  if (!r.ok) return r;
  removeLocal(tab, rec['기록ID']);
  const list = day(rec['일시'].slice(0, 10))[TAB_KEY[tab]];
  list.push(rec);
  list.sort(byTime);
  emit();
  return r;
}

export async function deleteRecord(tab, id) {
  const r = await callApi('deleteRecords', { tab, ids: [id] });
  if (!r.ok) return r;
  removeLocal(tab, id);
  emit();
  return r;
}

export async function saveProduct(productId, rows) {
  const r = await callApi('saveProduct', { productId, rows });
  if (!r.ok) return r;
  state.productRows = state.productRows.filter((x) => x['제품ID'] !== productId)
    .concat(rows.map((x) => ({ ...x, '제품ID': productId })));
  state.products = groupProducts(state.productRows);
  emit();
  return r;
}

export async function deleteProduct(productId) {
  const r = await callApi('deleteProduct', { productId });
  if (!r.ok) return r;
  state.productRows = state.productRows.filter((x) => x['제품ID'] !== productId);
  state.products = groupProducts(state.productRows);
  emit();
  return r;
}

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

export async function addWeight(date, weight) {
  const r = await callApi('addWeight', { date, weight });
  if (!r.ok) return r;
  setWeightLocal(date, r.weight);
  const b = state.body.find((x) => x['날짜'] === date);
  if (b) b['체중_kg'] = r.weight; else state.body.push({ '날짜': date, '체중_kg': r.weight });
  emit();
  return r;
}

function setWeightLocal(date, weight) {
  state.weights = state.weights.filter((w) => w.date !== date)
    .concat([{ date, weight }])
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

/** 내 상황(체중·인바디) 저장. 빈칸으로 보낸 칸은 기존 값 유지 */
export async function saveBody(item) {
  const r = await callApi('saveBody', { item });
  if (!r.ok) return r;
  let b = state.body.find((x) => x['날짜'] === item['날짜']);
  if (!b) { b = { '날짜': item['날짜'] }; state.body.push(b); }
  Object.entries(item).forEach(([k, v]) => { if (v !== '' && v !== null && v !== undefined) b[k] = v; });
  state.body.sort((a, c) => (a['날짜'] < c['날짜'] ? -1 : 1));
  if (item['체중_kg'] !== '' && item['체중_kg'] != null) setWeightLocal(item['날짜'], Number(item['체중_kg']));
  emit();
  return r;
}

export function latestWeight() {
  const w = state.weights.filter((x) => x.weight !== null);
  return w.length ? w[w.length - 1] : null;
}

export function newId(prefix) {
  const u = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
  return `${prefix}-${u.replace(/-/g, '').slice(0, 16)}`;
}
