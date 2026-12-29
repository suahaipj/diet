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

console.log(`\n${pass}개 통과, ${failed}개 실패`);
process.exit(failed ? 1 : 0);
