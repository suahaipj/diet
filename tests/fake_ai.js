// 가짜 Gemini·식약처 DB 응답. 테스트와 로컬 모의 서버에서만 씀. 실제 API를 부르지 않음.
// 음식 이름과 값은 지어낸 연습용 데이터임.
'use strict';

// 가짜 식약처 DB: 100g당 값. 기준량을 일부러 다르게 둬서 환산을 시험함
const FAKE_DB = {
  쌀밥: { FOOD_NM_KR: '쌀밥', FOOD_CD: 'F-1', DB_CLASS_NM: '품목대표', SERVING_SIZE: '100g', AMT_NUM1: '143', AMT_NUM3: '2.5', AMT_NUM4: '0.3', AMT_NUM6: '31.7', AMT_NUM7: '', AMT_NUM8: '0.3', AMT_NUM13: '2' },
  김치찌개: { FOOD_NM_KR: '찌개_김치찌개', FOOD_CD: 'F-2', DB_CLASS_NM: '품목대표', SERVING_SIZE: '200g', AMT_NUM1: '110', AMT_NUM3: '8', AMT_NUM4: '6', AMT_NUM6: '6', AMT_NUM7: '2', AMT_NUM8: '2', AMT_NUM13: '1200' },
  '라면_가짜면 매운맛': { FOOD_NM_KR: '라면_가짜면 매운맛', FOOD_CD: 'P-1', DB_CLASS_NM: '상용제품', MAKER_NM: '가짜식품', SERVING_SIZE: '100g', Z10500: '120g', AMT_NUM1: '420', AMT_NUM3: '8', AMT_NUM4: '14', AMT_NUM6: '65', AMT_NUM7: '3', AMT_NUM8: '', AMT_NUM13: '1500' },
  라면: { FOOD_NM_KR: '면류_라면', FOOD_CD: 'F-4', DB_CLASS_NM: '품목대표', SERVING_SIZE: '100g', AMT_NUM1: '110', AMT_NUM3: '2.5', AMT_NUM4: '4', AMT_NUM6: '16', AMT_NUM7: '', AMT_NUM8: '0.8', AMT_NUM13: '420' },
  닭가슴살: { FOOD_NM_KR: '닭가슴살', FOOD_CD: 'F-5', DB_CLASS_NM: '품목대표', SERVING_SIZE: '100g', AMT_NUM1: '109', AMT_NUM3: '23', AMT_NUM4: '1.2', AMT_NUM6: '0', AMT_NUM7: '0', AMT_NUM8: '0', AMT_NUM13: '50' },
  배추김치: { FOOD_NM_KR: '배추김치', FOOD_CD: 'F-3', DB_CLASS_NM: '품목대표', SERVING_SIZE: '100g', AMT_NUM1: '19', AMT_NUM3: '1.5', AMT_NUM4: '0.5', AMT_NUM6: '3.5', AMT_NUM7: '1', AMT_NUM8: '2.5', AMT_NUM13: '600' },
};

/** 사용자의 말에 따라 바뀌는 가짜 분석 결과 */
function fakeMeal(note, previous, nowDate) {
  const items = [
    { name: '쌀밥', searchName: '쌀밥', grams: 210, gramsMin: 180, gramsMax: 240, eaten: true, conversion: '',
      est: { kcal: 150, carb: 33, protein: 2.6, fat: 0.3, sugar: null, sodium: 3, fiber: 0.3 } },
    { name: '김치찌개', searchName: '김치찌개', grams: 200, gramsMin: 150, gramsMax: 250, eaten: true, conversion: '',
      est: { kcal: 60, carb: 3, protein: 4, fat: 3, sugar: 1, sodium: 600, fiber: 1 } },
    { name: '콩나물무침', searchName: '콩나물무침', grams: 50, gramsMin: 30, gramsMax: 70, eaten: true, conversion: '',
      est: { kcal: 60, carb: 5, protein: 4, fat: 3, sugar: null, sodium: 500, fiber: null } },
  ];
  let question = '';
  const n = note || '';
  // 제품(영양성분표 공개): 하나는 가짜 DB에 있고 하나는 없음
  if (/가짜면/.test(n)) items.push({ name: '가짜면 매운맛', searchName: '가짜면 매운맛', grams: 120, gramsMin: 120, gramsMax: 120, eaten: true, conversion: '', packaged: true,
    est: { kcal: 9, carb: 1, protein: 1, fat: 1, sugar: null, sodium: 10, fiber: null } });
  if (/없는과자/.test(n)) items.push({ name: '없는과자', searchName: '없는과자', grams: 50, gramsMin: 50, gramsMax: 50, eaten: true, conversion: '', packaged: true,
    est: { kcal: 500, carb: 60, protein: 6, fat: 26, sugar: 30, sodium: 400, fiber: null } });
  if (/두 숟가락/.test(n)) { items[0].grams = 40; items[0].gramsMin = 40; items[0].gramsMax = 40; items[0].conversion = '밥 두 숟가락 → 40g'; }
  if (/콩나물.*안 먹/.test(n)) items[2].eaten = false;
  if (/국.*반|찌개.*반/.test(n)) { items[1].grams = 100; items[1].conversion = '찌개 반 → 100g'; }
  if (/소스/.test(n) === false && /음료/.test(n)) question = '음료는 어떤 걸 얼마나 마셨는지 알려 줄래요?';
  if (previous && previous.length) {
    // 이어서 고칠 때: 이전 카드의 분량을 유지
    // 이어서 고칠 때: 이번 말에서 언급하지 않은 음식은 이전 카드 값을 유지 (실제 AI에게 주는 규칙 9와 같음)
    previous.forEach((p) => {
      const it = items.find((x) => x.name === p.name);
      if (!it) return;
      const mentioned = (it.name === '김치찌개' && /국.*반|찌개.*반/.test(n)) || (it.name === '쌀밥' && /두 숟가락/.test(n));
      if (!mentioned && p.grams) it.grams = p.grams;
      if (p.eaten === false) it.eaten = false;
    });
  }
  const when = { date: '', time: '', meal: '' };
  const hm = n.match(/(\d{1,2})시(?:\s*(\d{1,2})분|\s*반)?/);
  if (hm) { let h = Number(hm[1]); if (h < 7 || (/저녁|오후/.test(n) && h < 12)) h += 12; when.time = String(h).padStart(2, '0') + ':' + (hm[2] ? hm[2].padStart(2, '0') : /반/.test(hm[0]) ? '30' : '00'); }
  if (/어제/.test(n) && nowDate) { const d = new Date(nowDate + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); when.date = d.toISOString().slice(0, 10); }
  const ml = n.match(/아침|점심|저녁|간식/);
  if (ml) when.meal = ml[0];
  if (/시각이상/.test(n)) when.time = '25:99';
  // 실제 AI처럼 est는 먹은 양 전체 값으로 돌려줌 (위 값은 100g당으로 적어 둔 것)
  items.forEach((it) => {
    const e = {};
    Object.keys(it.est).forEach((k) => { e[k] = it.est[k] === null ? null : Math.round(it.est[k] * it.grams) / 100; });
    it.est = e;
  });
  // 이전 카드가 있는데 고치는 말이 아니라 '…먹었어'면 새 식사로 봄 (가짜 판단)
  const newMeal = !(previous && previous.length) || (/먹었|마셨/.test(n) && !/안 먹|안 마|반만|숟가락/.test(n));
  if (newMeal && previous && previous.length && /라면/.test(n)) {
    return { items: [{ name: '라면', searchName: '라면', grams: 500, gramsMin: 450, gramsMax: 550, eaten: true, conversion: '',
      packaged: false, est: { kcal: 500, carb: 80, protein: 10, fat: 16, sugar: null, sodium: 1800, fiber: null } }], question, when, newMeal, summary: '가짜 분석: 라면 500g' };
  }
  items.forEach((it) => { if (it.packaged === undefined) it.packaged = false; });
  const summary = '가짜 분석: ' + items.filter((x) => x.eaten).map((x) => `${x.name} ${x.grams}g`).join(', ');
  return { items, question, when, newMeal, summary };
}

/** 가짜 코치: 말의 낱말에 따라 답·기록·추천을 돌려줌. 실제 AI와 같은 JSON 모양 */
function fakeCoach(text) {
  const msg = (text.match(/\[사용자의 새 말\] ([\s\S]*)$/) || [])[1] || '';
  const ctxJson = (text.match(/\[시트 기록\]\n(.*)\n/) || [])[1];
  const ctx = ctxJson ? JSON.parse(ctxJson) : {};
  const prevMatch = text.match(/\[현재 식단 카드\(previous\)\]\n(.*)\n/);
  const nowDate = (text.match(/^\[지금\] (\d{4}-\d{2}-\d{2})/) || [])[1];
  const out = {
    reply: '가짜 코치 답', mood: '기본', pain: 'none', quickReplies: ['오늘 운동 추천'],
    meal: { has: false, items: [], summary: '', question: '', newMeal: true, when: { date: '', time: '', meal: '' } },
    exercises: [], body: { has: false, date: '', weightKg: null, muscleKg: null, fatKg: null, fatPct: null, bmr: null, visceral: null },
    supplements: [], period: { has: false, kind: 'none', date: '' }, memo: { has: false, date: '', text: '' }, recommendations: [],
  };
  if (/먹었어|마셨어|사진/.test(msg) || /\(말 없음/.test(msg)) {
    const m = fakeMeal(/\(말 없음/.test(msg) ? '' : msg, prevMatch ? JSON.parse(prevMatch[1]) : null, nowDate);
    out.meal = { has: true, items: m.items, summary: m.summary, question: m.question, newMeal: m.newMeal, when: m.when };
    out.reply = '식단 정리했어. 확인 카드에서 저장을 눌러 줘';
  }
  const w = msg.match(/체중\s*(\d+(?:\.\d+)?)/);
  if (w) { out.body.has = true; out.body.weightKg = Number(w[1]); }
  if (/인바디/.test(msg)) Object.assign(out.body, { has: true, fatPct: 21.5, muscleKg: 32.1, bmr: 1650, visceral: 6 });
  if (/스쿼트.*했/.test(msg)) out.exercises.push({ name: '스쿼트', part: '하체', sets: 3, reps: 15, weightKg: null, minutes: null, km: null, note: '', date: '', time: '' });
  if (/영양제|비타민/.test(msg) && ctx['영양제목록'] && ctx['영양제목록'].length) {
    out.supplements.push({ productId: ctx['영양제목록'][0]['제품ID'], qty: 1, date: '', time: '' });
    out.supplements.push({ productId: '없는제품', qty: 1, date: '', time: '' });
  }
  if (/생리.*시작/.test(msg)) out.period = { has: true, kind: 'start', date: nowDate || '' };
  if (/생리.*끝/.test(msg)) out.period = { has: true, kind: 'end', date: nowDate || '' };
  if (/메모/.test(msg)) out.memo = { has: true, date: '', text: msg.replace(/메모해 줘/, '').trim() };
  // 고민·추천 요청: 최근 7일에 많이 한 부위를 피해서 2~3개 (가짜 규칙)
  if (/추천|뻐근|분밖에|분만|하체|상체|피곤|살 빼|다이어트|근육|스트레칭|자세|운동/.test(msg) && !/했어/.test(msg)) {
    const done = JSON.stringify(ctx['최근7일'] || []);
    const pool = [
      { name: '고양이-소 자세', part: '코어', reason: '허리 주변을 부드럽게 풀어 뻐근함을 줄임', sets: 2, reps: 10, minutes: null, amount: '2세트 × 10회', alt: '누워서 무릎 당기기' },
      { name: '버드독', part: '코어', reason: '허리에 부담 없이 몸통 안정 근육을 깨움', sets: 3, reps: 10, minutes: null, amount: '3세트 × 10회', alt: '데드버그' },
      { name: '글루트 브리지', part: '하체', reason: '최근 하체 기록이 적어 엉덩이 근육을 채움', sets: 3, reps: 12, minutes: null, amount: '3세트 × 12회', alt: '한 발 브리지 대신 두 발' },
      { name: '푸시업', part: '가슴', reason: '최근 상체 기록이 없어 가슴·팔을 같이 씀', sets: 3, reps: 10, minutes: null, amount: '3세트 × 10회', alt: '무릎 대고 푸시업' },
      { name: '빠르게 걷기', part: '유산소', reason: '짧은 시간에 부담 없이 소모량을 늘림', sets: null, reps: null, minutes: 20, amount: '20분', alt: '제자리 걷기' },
    ];
    out.recommendations = pool.filter((r) => done.indexOf('(' + r.part + ')') < 0).slice(0, 3);
    out.mood = '생각 중';
    out.reply = '최근 기록을 보고 골랐어. 아프면 바로 멈춰.';
    if (/뻐근/.test(msg)) out.pain = 'mild';
  }
  if (/AI판단심함/.test(msg)) { out.pain = 'severe'; out.reply = '진료를 먼저 받아 봐'; }
  if (/잘했|성공/.test(msg)) out.mood = '칭찬';
  if (/이상한기분/.test(msg)) out.mood = '화남';
  return out;
}

/** UrlFetchApp 가짜 처리기. opts.badJsonTimes 만큼 형식이 틀린 응답을 먼저 줌 */
function makeFetch({ badJsonTimes = 0, dbOff = false, aiStatus = 200 } = {}) {
  let bad = badJsonTimes;
  return (url, opts) => {
    if (url.indexOf('generativelanguage.googleapis.com') >= 0) {
      if (aiStatus !== 200) return { code: aiStatus, body: '{"error":{}}' };
      const req = JSON.parse(opts.payload);
      const text = req.contents[0].parts[0].text;
      let out;
      const system = req.systemInstruction ? req.systemInstruction.parts[0].text : '';
      if (/"ok": true/.test(text)) out = { ok: true };
      else if (/헬스 코치/.test(system)) out = fakeCoach(text);
      else {
        const prevMatch = text.match(/previous\):\n(.*)\n/);
        const note = (text.match(/사용자의 말: (.*)$/) || [])[1] || '';
        const nowDate = (text.match(/^지금: (\d{4}-\d{2}-\d{2})/) || [])[1];
        out = fakeMeal(note.indexOf('(없음') === 0 ? '' : note, prevMatch ? JSON.parse(prevMatch[1]) : null, nowDate);
      }
      if (bad > 0) { bad--; return { body: { candidates: [{ content: { parts: [{ text: '이건 JSON이 아님' }] } }] } }; }
      return { body: { candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }] } };
    }
    if (url.indexOf('apis.data.go.kr') >= 0) {
      if (dbOff) return { code: 500, body: 'error' };
      const name = decodeURIComponent((url.match(/FOOD_NM_KR=([^&]*)/) || [])[1] || '');
      // 이름이 들어간 것을 모두 돌려줌 (실제 DB처럼 부분 일치)
      const list = Object.keys(FAKE_DB).filter((k) => k.indexOf(name) >= 0 || FAKE_DB[k].FOOD_NM_KR.indexOf(name) >= 0).map((k) => FAKE_DB[k]);
      return { body: { header: { resultCode: '00' }, body: { totalCount: list.length, items: list } } };
    }
    throw new Error('예상 밖 주소: ' + url);
  };
}

module.exports = { makeFetch, FAKE_DB, fakeCoach };
