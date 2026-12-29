// 목표·영양 계산. 화면과 무관한 순수 함수만 둠 (Node 테스트에서도 불러옴).
// '제안값'은 근거 문헌이 아닌 초기 설정값으로, 써 보면서 조정함 (지시서 머리말).

export const ACTIVITY_LEVELS = [
  { label: '거의 안 움직임', factor: 1.2 },
  { label: '가벼움 (주 1~3회 운동)', factor: 1.375 },
  { label: '보통 (주 3~5회 운동)', factor: 1.55 },
  { label: '많음 (주 6~7회 운동)', factor: 1.725 },
];

export const KCAL_PER_KG = 7700;      // 체지방 1kg ≈ 7700kcal
export const MAX_WEEKLY_RATE = 0.01;  // 제안값: 주당 체중의 1%
export const PROTEIN_PER_KG = 1.6;    // 제안값
export const FAT_RATIO = 0.25;        // 제안값: 칼로리의 25%
export const SUGAR_RATIO = 0.10;      // 제안값: 칼로리의 10% 이하
export const MIN_KCAL = 1200;         // 이 아래로는 제안하지 않음 (극단적 절식 방지)
export const INBODY_MAX_DAYS = 90;    // 제안값: 이보다 오래된 인바디 기초대사량은 쓰지 않음

export const NUTRIENTS = [
  { key: '칼로리_kcal', name: '칼로리', unit: 'kcal' },
  { key: '탄수화물_g', name: '탄수화물', unit: 'g' },
  { key: '단백질_g', name: '단백질', unit: 'g' },
  { key: '지방_g', name: '지방', unit: 'g' },
  { key: '당류_g', name: '당류', unit: 'g' },
  { key: '나트륨_mg', name: '나트륨', unit: 'mg' },
  { key: '식이섬유_g', name: '식이섬유', unit: 'g' },
];

export const MEALS = ['아침', '점심', '저녁', '간식'];

// ---------------------------------------------------------------- 날짜

const toUtc = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));

export function daysBetween(a, b) {
  return Math.round((toUtc(b) - toUtc(a)) / 86400000);
}

export function addDays(date, n) {
  return new Date(toUtc(date) + n * 86400000).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- 야간 근무 모드
// 켜면 하루를 낮 12시~다음 날 낮 12시로 봄(21일 12:00 ~ 22일 11:59 = '21~22일', 날짜 키는 21일).
// 시트의 일시는 실제 시각 그대로 두고, 화면에서 묶는 기준만 바뀜. 설정은 이 기기에만 저장함.
const NIGHT_KEY = 'diet-app-night';
export const NIGHT_DAY_START = 12; // 사용자 결정(2026-12-30): 정확히 12시간 시차
let night = false;
try { night = typeof localStorage !== 'undefined' && localStorage.getItem(NIGHT_KEY) === '1'; } catch (e) { night = false; }

export function isNightMode() { return night; }
export function setNightMode(on) {
  night = !!on;
  try { if (night) localStorage.setItem(NIGHT_KEY, '1'); else localStorage.removeItem(NIGHT_KEY); } catch (e) { /* 무시 */ }
}

/** 달력 날짜 (야간 모드와 상관없음) */
export function realDateString(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 오늘(하루 기준 날짜). 야간 모드면 낮 12시 전은 전날 */
export function localDateString(d = new Date()) {
  return night ? realDateString(new Date(d.getTime() - NIGHT_DAY_START * 3600000)) : realDateString(d);
}

/** 기록의 일시('YYYY-MM-DD HH:MM')가 속한 하루 */
export function workDayOf(dt) {
  const date = String(dt).slice(0, 10);
  if (!night) return date;
  return Number(String(dt).slice(11, 13)) < NIGHT_DAY_START ? addDays(date, -1) : date;
}

/** 하루(날짜 키)와 시각으로 실제 달력 날짜를 구함. 야간 모드면 낮 12시 전은 다음 날 */
export function realDateFor(day, hhmm) {
  return night && Number(String(hhmm).slice(0, 2)) < NIGHT_DAY_START ? addDays(day, 1) : day;
}

export function localTimeString(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 시간대에 맞는 끼니. 아침 ~10:30, 점심 ~15:00, 저녁 ~21:00, 그 외 간식.
 *  야간 모드는 12시간 밀림: 아침 16:00~22:30, 점심 ~03:00, 저녁 05:00~09:00 */
export function mealForTime(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const t = ((h * 60 + m) + (night ? 12 * 60 : 0)) % (24 * 60);
  if (t >= 4 * 60 && t < 10 * 60 + 30) return '아침';
  if (t >= 10 * 60 + 30 && t < 15 * 60) return '점심';
  if (t >= 17 * 60 && t < 21 * 60) return '저녁';
  return '간식';
}

// ---------------------------------------------------------------- 숫자

export function toNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

export const round = (n, step = 1) => Math.round(n / step) * step;

// ---------------------------------------------------------------- 목표 계산

/** 프로필(시트의 글자 값)을 계산용 숫자로 바꿈 */
export function parseProfile(profile = {}) {
  const level = ACTIVITY_LEVELS.find((a) => a.label === profile['활동량']);
  return {
    sex: profile['성별'] === '남' || profile['성별'] === '여' ? profile['성별'] : null,
    heightCm: toNum(profile['키']),
    birthYear: toNum(profile['생년']),
    activity: level ? level.factor : null,
  };
}

/** Mifflin-St Jeor 기초대사량 */
export function bmr({ sex, heightCm, weightKg, age }) {
  if (!sex || !heightCm || !weightKg || !age) return null;
  return 10 * weightKg + 6.25 * heightCm - 5 * age + (sex === '남' ? 5 : -161);
}

/** 내 상황 기록 중 기초대사량이 있는 가장 최근 인바디 기록 */
export function latestInbody(bodyRows = []) {
  const rows = bodyRows.filter((r) => toNum(r['기초대사량_kcal']) !== null && r['날짜'])
    .sort((a, b) => (a['날짜'] < b['날짜'] ? -1 : 1));
  return rows.length ? rows[rows.length - 1] : null;
}

/**
 * 목표 기간으로 하루 목표를 계산함.
 * 결과의 값은 모두 제안값이며 화면에서 고칠 수 있음.
 * measuredBmr: { value, date } — 인바디로 잰 기초대사량. 기준일에서 INBODY_MAX_DAYS 안이면 공식 대신 씀
 */
export function computeGoal({ profile, startWeight, targetWeight, startDate, endDate, measuredBmr, today }) {
  const p = parseProfile(profile);
  const warnings = [];
  const missing = [];
  const ref = today || startDate;
  let measured = null;
  let staleInbody = null;
  if (measuredBmr && toNum(measuredBmr.value) !== null && measuredBmr.date && ref) {
    if (Math.abs(daysBetween(measuredBmr.date, ref)) <= INBODY_MAX_DAYS) measured = measuredBmr;
    else staleInbody = measuredBmr;
  }
  // 인바디 기초대사량이 있으면 성별·키·생년은 없어도 계산할 수 있음
  if (!measured && !p.sex) missing.push('성별');
  if (!measured && !p.heightCm) missing.push('키');
  if (!measured && !p.birthYear) missing.push('생년');
  if (!p.activity) missing.push('활동량');
  if (!startWeight) missing.push('시작 체중');
  if (!targetWeight) missing.push('목표 체중');
  if (!startDate || !endDate) missing.push('기간');
  if (missing.length) return { ok: false, missing };

  const days = daysBetween(startDate, endDate);
  if (days <= 0) return { ok: false, missing: [], error: '종료일은 시작일보다 뒤여야 함' };

  const age = p.birthYear ? +startDate.slice(0, 4) - p.birthYear : null;
  const base = measured
    ? toNum(measured.value)
    : bmr({ sex: p.sex, heightCm: p.heightCm, weightKg: startWeight, age });
  if (staleInbody) {
    warnings.push(`인바디 기초대사량(${staleInbody.date})이 ${INBODY_MAX_DAYS}일보다 오래돼 공식으로 계산함. 새로 측정 권장`);
  }
  const tdee = base * p.activity;
  const deltaKg = startWeight - targetWeight; // 양수면 감량
  const dailyDelta = (deltaKg * KCAL_PER_KG) / days;
  let kcal = tdee - dailyDelta;

  const weeklyRate = deltaKg / (days / 7) / startWeight;
  let suggestEndDate = null;
  if (deltaKg > 0 && weeklyRate > MAX_WEEKLY_RATE) {
    const weeksNeeded = Math.ceil(deltaKg / (startWeight * MAX_WEEKLY_RATE));
    suggestEndDate = addDays(startDate, weeksNeeded * 7);
    warnings.push(`주당 ${(weeklyRate * 100).toFixed(1)}% 감량이 필요해 권장(1%)보다 빠름. 종료일을 ${suggestEndDate} 이후로 늘리는 것을 권함`);
  }
  const floor = Math.max(MIN_KCAL, base);
  if (kcal < floor) {
    warnings.push(`계산값 ${Math.round(kcal)}kcal가 너무 낮아 ${Math.round(floor)}kcal로 맞춤. 이 칼로리로는 기간 안에 목표에 닿기 어려움`);
    kcal = floor;
  }
  kcal = round(kcal, 10);

  const protein = round(startWeight * PROTEIN_PER_KG);
  const fat = round((kcal * FAT_RATIO) / 9);
  const carbs = Math.max(0, round((kcal - protein * 4 - fat * 9) / 4));
  const sugar = round((kcal * SUGAR_RATIO) / 4);

  return {
    ok: true,
    days,
    age,
    bmr: Math.round(base),
    bmrSource: measured ? 'inbody' : 'formula',
    bmrDate: measured ? measured.date : null,
    tdee: Math.round(tdee),
    weeklyRate,
    suggestEndDate,
    warnings,
    kcal,
    carbs,
    protein,
    fat,
    sugar,
  };
}

// ---------------------------------------------------------------- 합계

/**
 * 식단 행들의 영양 합계. 빈칸(모르는 값)은 0으로 치지 않고 missing으로 셈.
 * 반환: { 칼로리_kcal: { sum, known, missing }, ... }
 */
export function sumNutrients(meals) {
  const out = {};
  NUTRIENTS.forEach(({ key }) => {
    let sum = 0;
    let known = 0;
    let missing = 0;
    meals.forEach((m) => {
      const v = toNum(m[key]);
      if (v === null) missing++;
      else { sum += v; known++; }
    });
    out[key] = { sum: Math.round(sum * 10) / 10, known, missing };
  });
  return out;
}

/** 운동 총 시간(분) */
export function totalMinutes(exercises) {
  return exercises.reduce((s, e) => s + (toNum(e['시간_분']) || 0), 0);
}

/** 영양제목록 행(성분 1개 1행)을 제품 단위로 묶음 */
export function groupProducts(rows) {
  const map = new Map();
  rows.forEach((r) => {
    const id = r['제품ID'];
    if (!id) return;
    if (!map.has(id)) {
      map.set(id, {
        id,
        name: r['제품명'],
        dose: r['1회분량'],
        time: r['복용시간'],
        active: r['사용여부'] !== 'N',
        ingredients: [],
      });
    }
    if (r['성분']) {
      map.get(id).ingredients.push({ name: r['성분'], amount: toNum(r['함량']), unit: r['단위'] || '' });
    }
  });
  return [...map.values()];
}

/**
 * 성분별 합계. 여러 제품에 같은 성분이 있으면 하나로 더함.
 * items: [{ product, qty }]
 * 반환: [{ name, unit, total, products: [제품명], unknown }]
 */
export function ingredientTotals(items) {
  const map = new Map();
  items.forEach(({ product, qty }) => {
    const q = qty === null || qty === undefined ? 1 : qty;
    product.ingredients.forEach((ing) => {
      const k = `${ing.name.trim()}|${ing.unit.trim().toLowerCase()}`;
      if (!map.has(k)) map.set(k, { name: ing.name.trim(), unit: ing.unit.trim(), total: 0, products: [], unknown: false });
      const e = map.get(k);
      if (ing.amount === null) e.unknown = true;
      else e.total = Math.round((e.total + ing.amount * q) * 100) / 100;
      if (!e.products.includes(product.name)) e.products.push(product.name);
    });
  });
  return [...map.values()].sort((a, b) => b.products.length - a.products.length || a.name.localeCompare(b.name, 'ko'));
}

// ---------------------------------------------------------------- 운동 프리셋·소모 칼로리 추정

// MET(안정 시 대비 운동 강도)는 Compendium of Physical Activities 값을 근사한 제안값.
// 소모 칼로리는 시트에 저장하지 않고 화면에서만 '추정'으로 계산함.
export const EXERCISE_PRESETS = [
  { name: '걷기', part: '유산소', met: 3.5, defaults: { '시간_분': 30 } },
  { name: '빠르게 걷기', part: '유산소', met: 4.3, defaults: { '시간_분': 30 } },
  { name: '달리기', part: '유산소', met: 8.3, defaults: { '시간_분': 20 } },
  { name: '실내 자전거', part: '유산소', met: 6.8, defaults: { '시간_분': 30 } },
  { name: '계단 오르기', part: '유산소', met: 8.8, defaults: { '시간_분': 10 } },
  { name: '수영', part: '유산소', met: 5.8, defaults: { '시간_분': 30 } },
  { name: '줄넘기', part: '유산소', met: 11.8, defaults: { '시간_분': 10 } },
  { name: '요가·스트레칭', part: '전신', met: 2.5, defaults: { '시간_분': 20 } },
  { name: '스쿼트', part: '하체', met: 3.8, defaults: { '세트': 3, '횟수': 12 } },
  { name: '런지', part: '하체', met: 3.8, defaults: { '세트': 3, '횟수': 10 } },
  { name: '푸시업', part: '가슴', met: 3.8, defaults: { '세트': 3, '횟수': 10 } },
  { name: '플랭크', part: '코어', met: 3.8, defaults: { '세트': 3, '시간_분': 3 } },
  { name: '덤벨 운동', part: '팔', met: 3.5, defaults: { '세트': 3, '횟수': 12 } },
  { name: '헬스 기구 운동', part: '전신', met: 5.0, defaults: { '시간_분': 45 } },
];
export const DEFAULT_MET = { '유산소': 5.0, other: 3.5 }; // 프리셋에 없는 종목 (제안값)
export const MINUTES_PER_SET = 2;                         // 시간이 없을 때 세트당 약 2분 (휴식 포함, 제안값)

export function exerciseMet(e) {
  const p = EXERCISE_PRESETS.find((x) => x.name === String(e['종목'] || '').trim());
  if (p) return p.met;
  return e['부위'] === '유산소' ? DEFAULT_MET['유산소'] : DEFAULT_MET.other;
}

/** 운동 시간(분). 시간이 없으면 세트 수로 어림함 */
export function exerciseMinutes(e) {
  const m = toNum(e['시간_분']);
  if (m !== null) return m;
  const sets = toNum(e['세트']);
  return sets !== null ? sets * MINUTES_PER_SET : null;
}

/** 소모 칼로리 추정 = MET × 체중(kg) × 시간(h). 체중·시간을 모르면 null */
export function estimateBurn(e, weightKg) {
  const min = exerciseMinutes(e);
  if (!weightKg || min === null) return null;
  return Math.round(exerciseMet(e) * weightKg * (min / 60));
}

/** 그 날짜까지의 가장 최근 체중 */
export function weightOn(weights, date) {
  let w = null;
  weights.forEach((x) => { if (x.date <= date && x.weight !== null) w = x.weight; });
  if (w === null && weights.length) w = weights[0].weight; // 그 전 기록이 없으면 가장 오래된 기록
  return w;
}

// ---------------------------------------------------------------- 생리 주기 (트래커와 같은 공식)

// 트래커 설정이 비어 있을 때 쓰는 기본값 (트래커의 DEFAULT_SETTINGS와 같음)
export const PERIOD_DEFAULTS = { defaultCycle: 28, periodLength: 5, predictCount: 3, recentN: 6, showOvulation: false, lutealLength: 14 };

/**
 * 트래커의 computeStats_ / generatePredictions_ / computeOvulations_와 같은 계산.
 * 반환: { stats, actual:[{start,end}], predicted:[{start,end}], ovulations:[date] (설정이 켜져 있을 때 오늘 이후만) }
 */
export function periodPlan(period, today) {
  if (!period || !Array.isArray(period.records)) return null;
  const s = { ...PERIOD_DEFAULTS, ...(period.settings || {}) };
  const recs = period.records.filter((r) => r.start).slice().sort((a, b) => (a.start < b.start ? -1 : 1));
  const actual = recs.map((r) => ({ start: r.start, end: r.end || addDays(r.start, s.periodLength - 1) }));

  let stats = { avgCycle: null, stdev: null, count: 0 };
  if (recs.length >= 2) {
    const lens = [];
    for (let i = 1; i < recs.length; i++) lens.push(daysBetween(recs[i - 1].start, recs[i].start));
    const recent = lens.slice(Math.max(0, lens.length - s.recentN));
    const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
    const variance = recent.reduce((a, b) => a + (b - avg) ** 2, 0) / recent.length;
    stats = { avgCycle: Math.round(avg * 10) / 10, stdev: Math.round(Math.sqrt(variance) * 10) / 10, count: recent.length };
  }

  const predicted = [];
  if (recs.length) {
    const cycle = Math.round(stats.avgCycle || s.defaultCycle);
    let cursor = recs[recs.length - 1].start;
    for (let i = 0; i < s.predictCount; i++) {
      cursor = addDays(cursor, cycle);
      predicted.push({ start: cursor, end: addDays(cursor, s.periodLength - 1) });
    }
  }

  const ovulations = [];
  if (s.showOvulation) {
    for (let i = 0; i < recs.length - 1; i++) ovulations.push(addDays(recs[i + 1].start, -s.lutealLength));
    predicted.forEach((p) => ovulations.push(addDays(p.start, -s.lutealLength)));
  }
  return { stats, actual, predicted, ovulations: ovulations.filter((d) => d >= today), settings: s };
}

/** 그 날짜의 상태: { kind: 'actual'|'predicted'|'ovulation', day: 기간 중 며칠째 } 또는 null */
export function periodDay(plan, date) {
  if (!plan) return null;
  const hit = (list, kind) => {
    const r = list.find((x) => x.start <= date && date <= x.end);
    return r ? { kind, day: daysBetween(r.start, date) + 1, start: r.start, end: r.end } : null;
  };
  return hit(plan.actual, 'actual') || hit(plan.predicted, 'predicted')
    || (plan.ovulations.includes(date) ? { kind: 'ovulation' } : null);
}

/** 오늘 화면 한 줄: '생리 2일째', '다음 생리 예정 D-5' 등. 표시할 게 없으면 '' */
export function periodLine(plan, today) {
  if (!plan) return '';
  const d = periodDay(plan, today);
  if (d && d.kind === 'actual') return `생리 ${d.day}일째`;
  if (d && d.kind === 'predicted') return `생리 예정 기간 (${d.day}일째, 기록 없음)`;
  const next = plan.predicted.find((p) => p.start > today);
  const lastActual = plan.actual[plan.actual.length - 1];
  // 예정일이 지났는데 새 기록이 없으면 예정일 기준으로 알림
  const due = plan.predicted[0];
  if (due && due.start <= today && (!lastActual || lastActual.start < due.start) && !(d && d.kind === 'predicted')) {
    return `생리 예정일이 ${daysBetween(due.start, today)}일 지남`;
  }
  if (next) return `다음 생리 예정 D-${daysBetween(today, next.start)}`;
  return '';
}
