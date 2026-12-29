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

export function localDateString(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function localTimeString(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 시간대에 맞는 끼니. 아침 ~10:30, 점심 ~15:00, 저녁 ~21:00, 그 외 간식 */
export function mealForTime(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const t = h * 60 + m;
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

/**
 * 목표 기간으로 하루 목표를 계산함.
 * 결과의 값은 모두 제안값이며 화면에서 고칠 수 있음.
 */
export function computeGoal({ profile, startWeight, targetWeight, startDate, endDate }) {
  const p = parseProfile(profile);
  const warnings = [];
  const missing = [];
  if (!p.sex) missing.push('성별');
  if (!p.heightCm) missing.push('키');
  if (!p.birthYear) missing.push('생년');
  if (!p.activity) missing.push('활동량');
  if (!startWeight) missing.push('시작 체중');
  if (!targetWeight) missing.push('목표 체중');
  if (!startDate || !endDate) missing.push('기간');
  if (missing.length) return { ok: false, missing };

  const days = daysBetween(startDate, endDate);
  if (days <= 0) return { ok: false, missing: [], error: '종료일은 시작일보다 뒤여야 함' };

  const age = +startDate.slice(0, 4) - p.birthYear;
  const base = bmr({ sex: p.sex, heightCm: p.heightCm, weightKg: startWeight, age });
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
