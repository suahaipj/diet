// web/js/calc.js 점검. 실행: node tests/test_calc.mjs
import assert from 'assert';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = readFileSync(path.join(here, '..', 'web', 'js', 'calc.js'), 'utf8');
const C = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(src));

let pass = 0;
let failed = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log('통과:', name); } catch (e) { failed++; console.log('실패:', name, '\n  ', e.message); }
};

const profile = { '성별': '남', '키': '175', '생년': '1996', '활동량': '가벼움 (주 1~3회 운동)' };

t('날짜 계산', () => {
  assert.strictEqual(C.daysBetween('2026-12-30', '2027-01-06'), 7);
  assert.strictEqual(C.addDays('2026-12-30', 2), '2027-01-01');
  assert.strictEqual(C.addDays('2028-02-28', 1), '2028-02-29');
});
t('시간대별 끼니', () => {
  assert.strictEqual(C.mealForTime('07:30'), '아침');
  assert.strictEqual(C.mealForTime('12:00'), '점심');
  assert.strictEqual(C.mealForTime('19:00'), '저녁');
  assert.strictEqual(C.mealForTime('16:00'), '간식');
  assert.strictEqual(C.mealForTime('23:30'), '간식');
});
t('기초대사량 (Mifflin-St Jeor)', () => {
  // 남, 75kg, 175cm, 30세 → 10*75 + 6.25*175 - 150 + 5 = 1698.75
  assert.strictEqual(C.bmr({ sex: '남', heightCm: 175, weightKg: 75, age: 30 }), 1698.75);
  assert.strictEqual(C.bmr({ sex: '여', heightCm: 160, weightKg: 55, age: 30 }), 1239);
  assert.strictEqual(C.bmr({ sex: null, heightCm: 160, weightKg: 55, age: 30 }), null);
});
t('목표 계산: 무리 없는 감량', () => {
  const g = C.computeGoal({ profile, startWeight: 75, targetWeight: 72, startDate: '2026-12-30', endDate: '2027-03-31' });
  assert.ok(g.ok);
  assert.strictEqual(g.days, 91);
  assert.strictEqual(g.age, 30);
  // tdee = 1698.75*1.375 = 2335.78, 하루 3*7700/91 = 253.8 → 2081.9 → 2080
  assert.strictEqual(g.kcal, 2080);
  assert.strictEqual(g.protein, 120);
  assert.strictEqual(g.fat, 58);
  assert.strictEqual(g.carbs, Math.round((2080 - 480 - 522) / 4));
  assert.strictEqual(g.sugar, 52);
  assert.deepStrictEqual(g.warnings, []);
});
t('목표 계산: 주당 1% 넘으면 경고와 종료일 제안', () => {
  const g = C.computeGoal({ profile, startWeight: 75, targetWeight: 68, startDate: '2026-12-30', endDate: '2027-01-27' });
  assert.ok(g.ok);
  assert.ok(g.weeklyRate > 0.01);
  // 7kg / 0.75kg per week = 9.33 → 10주
  assert.strictEqual(g.suggestEndDate, '2027-03-10');
  assert.ok(g.warnings.some((w) => w.includes('권장(1%)')));
  assert.ok(g.kcal >= 1698, '기초대사량 아래로 제안하지 않음');
});
t('목표 계산: 프로필 빠지면 필요한 항목 알려줌', () => {
  const g = C.computeGoal({ profile: { '키': '175' }, startWeight: 75, targetWeight: 72, startDate: '2026-12-30', endDate: '2027-03-31' });
  assert.strictEqual(g.ok, false);
  assert.deepStrictEqual(g.missing, ['성별', '생년', '활동량']);
});
t('영양 합계: 빈칸은 0으로 치지 않음', () => {
  const s = C.sumNutrients([
    { '칼로리_kcal': 300, '당류_g': null },
    { '칼로리_kcal': '120.5', '당류_g': 4 },
    { '칼로리_kcal': '', '당류_g': '' },
  ]);
  assert.deepStrictEqual(s['칼로리_kcal'], { sum: 420.5, known: 2, missing: 1 });
  assert.deepStrictEqual(s['당류_g'], { sum: 4, known: 1, missing: 2 });
});
t('영양제: 같은 성분 합계', () => {
  const products = C.groupProducts([
    { '제품ID': 'a', '제품명': '가짜 종합', '성분': '비타민C', '함량': 100, '단위': 'mg', '사용여부': 'Y' },
    { '제품ID': 'a', '제품명': '가짜 종합', '성분': '아연', '함량': 8, '단위': 'mg', '사용여부': 'Y' },
    { '제품ID': 'b', '제품명': '가짜 C', '성분': '비타민C', '함량': 500, '단위': 'MG', '사용여부': 'N' },
  ]);
  assert.strictEqual(products.length, 2);
  assert.strictEqual(products[1].active, false);
  const totals = C.ingredientTotals([{ product: products[0], qty: 1 }, { product: products[1], qty: 2 }]);
  assert.deepStrictEqual(totals[0], { name: '비타민C', unit: 'mg', total: 1100, products: ['가짜 종합', '가짜 C'], unknown: false });
  assert.strictEqual(totals[1].name, '아연');
});

t('인바디 기초대사량이 있으면 공식 대신 씀', () => {
  const body = [
    { '날짜': '2026-10-01', '기초대사량_kcal': 1600 },
    { '날짜': '2026-12-20', '기초대사량_kcal': 1650 },
    { '날짜': '2026-12-28', '체중_kg': 74, '기초대사량_kcal': null },
  ];
  const ib = C.latestInbody(body);
  assert.strictEqual(ib['날짜'], '2026-12-20');
  const g = C.computeGoal({ profile, startWeight: 75, targetWeight: 72, startDate: '2026-12-30', endDate: '2027-03-31',
    measuredBmr: { value: 1650, date: '2026-12-20' }, today: '2026-12-30' });
  assert.strictEqual(g.bmr, 1650);
  assert.strictEqual(g.bmrSource, 'inbody');
  // 1650*1.375 = 2268.75 - 253.8 = 2014.9 → 2010
  assert.strictEqual(g.kcal, 2010);
});
t('인바디가 있으면 성별·키·생년 없이도 계산', () => {
  const g = C.computeGoal({ profile: { '활동량': '보통 (주 3~5회 운동)' }, startWeight: 75, targetWeight: 72, startDate: '2026-12-30', endDate: '2027-03-31',
    measuredBmr: { value: 1650, date: '2026-12-20' }, today: '2026-12-30' });
  assert.ok(g.ok);
});
t('90일 넘은 인바디는 공식으로 계산하고 안내', () => {
  const g = C.computeGoal({ profile, startWeight: 75, targetWeight: 72, startDate: '2026-12-30', endDate: '2027-03-31',
    measuredBmr: { value: 1500, date: '2026-08-01' }, today: '2026-12-30' });
  assert.strictEqual(g.bmrSource, 'formula');
  assert.strictEqual(g.bmr, 1699);
  assert.ok(g.warnings.some((w) => w.includes('새로 측정')));
});

t('운동 소모 칼로리 추정', () => {
  // 걷기 3.5 MET × 70kg × 0.5h = 122.5 → 123
  assert.strictEqual(C.estimateBurn({ '종목': '걷기', '시간_분': 30 }, 70), 123);
  // 스쿼트 3세트 → 6분, 3.8 × 70 × 0.1 = 26.6 → 27
  assert.strictEqual(C.estimateBurn({ '종목': '스쿼트', '세트': 3, '횟수': 12 }, 70), 27);
  // 프리셋에 없는 유산소 30분: 5.0 × 70 × 0.5 = 175
  assert.strictEqual(C.estimateBurn({ '종목': '등산', '부위': '유산소', '시간_분': 30 }, 70), 175);
  assert.strictEqual(C.estimateBurn({ '종목': '걷기' }, 70), null);
  assert.strictEqual(C.estimateBurn({ '종목': '걷기', '시간_분': 30 }, null), null);
  const ws = [{ date: '2026-12-01', weight: 75 }, { date: '2026-12-20', weight: 73 }];
  assert.strictEqual(C.weightOn(ws, '2026-12-25'), 73);
  assert.strictEqual(C.weightOn(ws, '2026-12-10'), 75);
  assert.strictEqual(C.weightOn(ws, '2026-11-01'), 75);
});

t('생리 주기: 트래커와 같은 평균·예정일·배란일', () => {
  // 가짜 기록: 주기 28, 29 → 평균 28.5 → 반올림 29일 (트래커: Math.round(28.5)=29)
  const period = { records: [{ start: '2026-11-01', end: '' }, { start: '2026-10-04', end: '2026-10-08' }, { start: '2026-11-30', end: '' }],
    settings: { periodLength: 5, predictCount: 3, recentN: 6, showOvulation: true, lutealLength: 14 } };
  const plan = C.periodPlan(period, '2026-12-03');
  assert.strictEqual(plan.stats.avgCycle, 28.5);
  assert.strictEqual(plan.stats.stdev, 0.5);
  assert.deepStrictEqual(plan.predicted.map((p) => p.start), ['2026-12-29', '2027-01-27', '2027-02-25']);
  assert.strictEqual(plan.actual[0].end, '2026-10-08');
  assert.strictEqual(plan.actual[2].end, '2026-12-04');   // 종료일 없으면 기간 5일
  assert.deepStrictEqual(plan.ovulations, ['2026-12-15', '2027-01-13', '2027-02-11']); // 오늘 이후만
  assert.deepStrictEqual(C.periodDay(plan, '2026-12-02'), { kind: 'actual', day: 3, start: '2026-11-30', end: '2026-12-04' });
  assert.strictEqual(C.periodDay(plan, '2026-12-15').kind, 'ovulation');
  assert.strictEqual(C.periodDay(plan, '2026-12-30').kind, 'predicted');
  assert.strictEqual(C.periodLine(plan, '2026-12-02'), '생리 3일째');
  assert.strictEqual(C.periodLine(plan, '2026-12-20'), '다음 생리 예정 D-9');
  assert.strictEqual(C.periodLine(plan, '2027-01-05'), '생리 예정일이 7일 지남');
});
t('생리 기록 1개면 기본 주기 사용, 기록 없으면 표시 없음', () => {
  const plan = C.periodPlan({ records: [{ start: '2026-12-01', end: '' }], settings: {} }, '2026-12-10');
  assert.strictEqual(plan.predicted[0].start, '2026-12-29');
  assert.deepStrictEqual(plan.ovulations, []); // 배란일 표시 꺼짐(기본)
  assert.strictEqual(C.periodLine(C.periodPlan({ records: [], settings: {} }, '2026-12-10'), '2026-12-10'), '');
  assert.strictEqual(C.periodPlan(null, '2026-12-10'), null);
});

t('야간 모드: 하루는 낮 12시 경계, 끼니는 12시간 밀림, 끄면 원래대로', () => {
  C.setNightMode(true);
  assert.strictEqual(C.isNightMode(), true);
  assert.strictEqual(C.workDayOf('2026-12-21 23:00'), '2026-12-21');
  assert.strictEqual(C.workDayOf('2026-12-22 02:00'), '2026-12-21');
  assert.strictEqual(C.workDayOf('2026-12-22 11:59'), '2026-12-21');
  assert.strictEqual(C.workDayOf('2026-12-22 12:00'), '2026-12-22');
  assert.strictEqual(C.workDayOf('2027-01-01 03:00'), '2026-12-31', '해 넘김');
  assert.strictEqual(C.realDateFor('2026-12-21', '02:00'), '2026-12-22');
  assert.strictEqual(C.realDateFor('2026-12-21', '19:00'), '2026-12-21');
  assert.strictEqual(C.localDateString(new Date(2026, 11, 22, 3, 0)), '2026-12-21');
  assert.strictEqual(C.localDateString(new Date(2026, 11, 22, 13, 0)), '2026-12-22');
  assert.strictEqual(C.realDateString(new Date(2026, 11, 22, 3, 0)), '2026-12-22');
  assert.strictEqual(C.mealForTime('18:30'), '아침');
  assert.strictEqual(C.mealForTime('22:30'), '점심');
  assert.strictEqual(C.mealForTime('02:59'), '점심');
  assert.strictEqual(C.mealForTime('03:30'), '간식');
  assert.strictEqual(C.mealForTime('07:00'), '저녁');
  assert.strictEqual(C.mealForTime('10:00'), '간식');
  C.setNightMode(false);
  assert.strictEqual(C.workDayOf('2026-12-22 02:00'), '2026-12-22');
  assert.strictEqual(C.realDateFor('2026-12-21', '02:00'), '2026-12-21');
  assert.strictEqual(C.mealForTime('07:00'), '아침');
  assert.strictEqual(C.localDateString(new Date(2026, 11, 22, 3, 0)), '2026-12-22');
});

console.log(`\n${pass}개 통과, ${failed}개 실패`);
process.exit(failed ? 1 : 0);
