/**
 * 개인용 식단·운동 기록 앱 — 중계 코드 (Google Apps Script)
 *
 * 스크립트 속성(프로젝트 설정 > 스크립트 속성)에서 읽는 값:
 *   APP_PASSWORD : 앱 비밀번호
 *   SHEET_ID     : 기록용 구글 시트 ID
 *   PERIOD_SHEET_ID : (선택) 생리 트래커 시트 ID. 읽고, 코치 확인 카드에서 시작일·종료일만 씀
 *   GEMINI_API_KEY, GEMINI_MODEL : (3단계) AI 키·모델. ai.gs에서 읽음
 *   FOODDB_KEY   : (3단계) 공공데이터포털 식품영양성분DB 인증키(Decoding 키)
 *   AI_DAILY_LIMIT : (선택) 하루 AI 호출 한도, 기본 50
 * 이 값들은 코드와 저장소에 넣지 않음.
 *
 * AI 호출은 ai.gs에만 둠. 나머지 중계 코드는 붙여넣기 편하도록 이 파일 하나에 둠.
 */

// 지시서 5장의 탭·컬럼 이름과 값 종류. 번역하지 않음.
//   text: 글자, num: 숫자(모르면 빈칸), date: YYYY-MM-DD, datetime: YYYY-MM-DD HH:mm
const SCHEMA = {
  '프로필': [['항목', 'text'], ['값', 'text']],
  '목표': [['목표ID', 'text'], ['시작일', 'date'], ['종료일', 'date'], ['시작체중_kg', 'num'],
    ['목표체중_kg', 'num'], ['목표_kcal', 'num'], ['탄수화물_g', 'num'], ['단백질_g', 'num'],
    ['지방_g', 'num'], ['당류_g', 'num'], ['상태', 'text']],
  '식단': [['기록ID', 'text'], ['일시', 'datetime'], ['끼니', 'text'], ['음식명', 'text'],
    ['분량_g', 'num'], ['칼로리_kcal', 'num'], ['탄수화물_g', 'num'], ['단백질_g', 'num'],
    ['지방_g', 'num'], ['당류_g', 'num'], ['나트륨_mg', 'num'], ['식이섬유_g', 'num'],
    ['입력방법', 'text'], ['값출처', 'text'], ['출처링크', 'text'], ['수정여부', 'text'],
    ['사용자설명', 'text'], ['사진링크', 'text']],
  '영양제목록': [['제품ID', 'text'], ['제품명', 'text'], ['1회분량', 'text'], ['성분', 'text'],
    ['함량', 'num'], ['단위', 'text'], ['복용시간', 'text'], ['사용여부', 'text']],
  '영양제기록': [['기록ID', 'text'], ['일시', 'datetime'], ['제품ID', 'text'], ['수량', 'num']],
  '운동': [['기록ID', 'text'], ['일시', 'datetime'], ['종목', 'text'], ['부위', 'text'],
    ['세트', 'num'], ['횟수', 'num'], ['무게_kg', 'num'], ['시간_분', 'num'], ['거리_km', 'num'],
    ['메모', 'text']],
  // 체중과 인바디를 한 탭에 둠. 체중계로만 잰 날은 인바디 칸을 비워 둠 (2026-12-30 결정)
  '내 상황': [['날짜', 'date'], ['체중_kg', 'num'], ['골격근량_kg', 'num'], ['체지방량_kg', 'num'],
    ['체지방률_%', 'num'], ['기초대사량_kcal', 'num'], ['내장지방레벨', 'num'], ['메모', 'text']],
  '단축': [['단축ID', 'text'], ['이름', 'text'], ['단축어', 'text'], ['종류', 'text'],
    ['내용(JSON)', 'text'], ['버튼순서', 'num'], ['사용횟수', 'num'], ['마지막사용', 'datetime']],
};

// 탭 → 컬럼 이름 목록
const TABS = Object.keys(SCHEMA).reduce((o, t) => {
  o[t] = SCHEMA[t].map((c) => c[0]);
  return o;
}, {});

// 체중·인바디 탭 이름. 예전 이름(체중)은 자동으로 바꿈
const BODY_TAB = '내 상황';
const OLD_BODY_TAB = '체중';
const BODY_FIELDS = ['체중_kg', '골격근량_kg', '체지방량_kg', '체지방률_%', '기초대사량_kcal', '내장지방레벨', '메모'];

// 앱이 기록ID로 저장·삭제할 수 있는 탭
const RECORD_TABS = { '식단': '기록ID', '운동': '기록ID', '영양제기록': '기록ID' };

// 프로필에 저장할 수 있는 항목 (지시서 5장 + 성별)
const PROFILE_KEYS = ['성별', '키', '생년', '활동량', '운동 환경', '피할 음식·동작',
  '코치 동물', '코치 이름', '코치 말투'];

// 목표 상태 값
const GOAL_ACTIVE = '진행';
const GOAL_CHANGED = '변경됨';
const GOAL_DONE = '완료';

// 비밀번호를 연속으로 틀리면 잠시 모든 요청을 막음.
const MAX_FAILED_LOGINS = 10;
const LOCK_SECONDS = 600;

// 요청 본문 최대 길이. 사진 base64를 받을 수 있도록 넉넉히 둠.
const MAX_BODY_CHARS = 15 * 1024 * 1024;
const MAX_TEXT = 1000;
const MAX_ROWS_PER_REQUEST = 50;

// ---------------------------------------------------------------------------
// 진입점
// ---------------------------------------------------------------------------

function doPost(e) {
  try {
    return json_(handleRequest_(e));
  } catch (err) {
    if (err && err.userError) return json_({ ok: false, error: err.userError, detail: err.detail });
    console.error(err && err.stack ? err.stack : err);
    return json_({ ok: false, error: 'server_error' });
  }
}

function doGet() {
  return json_({ ok: false, error: 'use_post' });
}

function handleRequest_(e) {
  const req = parseBody_(e);
  if (!req) return { ok: false, error: 'bad_request' };

  const auth = checkPassword_(req.password);
  if (!auth.ok) return auth;

  switch (req.action) {
    case 'ping':
      return { ok: true, serverTime: new Date().toISOString() };
    case 'addWeight':
      return addWeight_(req.date, req.weight);
    case 'listWeights':
      return listWeights_(req.limit);
    case 'load':
      return load_(req.from, req.to, req.today);
    case 'saveRecords':
      return withLock_(() => saveRecords_(req.tab, req.records));
    case 'deleteRecords':
      return withLock_(() => deleteRecords_(req.tab, req.ids));
    case 'saveProduct':
      return withLock_(() => saveProduct_(req.productId, req.rows));
    case 'deleteProduct':
      return withLock_(() => deleteByKey_('영양제목록', '제품ID', [req.productId]));
    case 'saveProfile':
      return withLock_(() => saveProfile_(req.items));
    case 'saveBody':
      return withLock_(() => saveBody_(req.item));
    case 'saveMemo':
      return withLock_(() => saveMemo_(req.date, req.memo));
    case 'saveGoal':
      return withLock_(() => saveGoal_(req.goal, req.today));
    case 'analyzeMeal':
      return analyzeMeal_(req);
    case 'coachChat':
      return coachChat_(req);
    case 'savePeriod':
      return withLock_(() => savePeriod_(req.kind, req.date));
    case 'searchFood':
      return searchFood_(req.q);
    case 'aiCheck':
      return aiCheck_(req.name);
    case 'uploadTest':
      // 단축어 공유 시험용. 받은 이미지(base64) 크기만 돌려주고 저장하지 않음.
      return { ok: true, receivedChars: typeof req.image === 'string' ? req.image.length : 0 };
    default:
      return { ok: false, error: 'unknown_action' };
  }
}

// ---------------------------------------------------------------------------
// 사진·글 식단 분석 (3단계)
// ---------------------------------------------------------------------------

const AI_DAILY_LIMIT_DEFAULT = 50;      // 제안값. 주소가 새어도 호출이 무한히 늘지 않게 함
const MAX_IMAGE_CHARS = 8 * 1024 * 1024; // base64 길이 (화면에서 줄여 보내므로 보통 수백 KB)
const FOODDB_URL = 'https://apis.data.go.kr/1471000/FoodNtrCpntDbInfo03/getFoodNtrCpntDbInq03';
// 식약처 식품영양성분DB 응답 필드 (공개 사용 예 기준. 실제 키로 aiCheck에서 확인함)
const FOODDB_FIELDS = {
  '칼로리_kcal': 'AMT_NUM1', '단백질_g': 'AMT_NUM3', '지방_g': 'AMT_NUM4', '탄수화물_g': 'AMT_NUM6',
  '당류_g': 'AMT_NUM7', '식이섬유_g': 'AMT_NUM8', '나트륨_mg': 'AMT_NUM13',
};
// AI 100g당 추정값 이름 → 시트 컬럼
const EST_FIELDS = {
  '칼로리_kcal': 'kcal', '탄수화물_g': 'carb', '단백질_g': 'protein', '지방_g': 'fat',
  '당류_g': 'sugar', '나트륨_mg': 'sodium', '식이섬유_g': 'fiber',
};

/**
 * 사진(선택)·말(선택)·현재 확인 카드(선택)로 음식 목록과 100g당 영양값을 돌려줌. 시트에는 쓰지 않음.
 * 저장은 화면에서 사용자가 확인 카드의 '저장'을 누를 때 saveRecords로 함.
 */
function analyzeMeal_(req) {
  const image = typeof req.image === 'string' && req.image ? req.image : '';
  const note = cleanText_(typeof req.note === 'string' ? req.note.trim() : '');
  const previous = Array.isArray(req.previous) ? req.previous.slice(0, 30).map(slimItem_) : [];
  if (!image && !note) fail_('invalid_meal_input', '사진이나 설명이 필요함');
  if (image.length > MAX_IMAGE_CHARS) fail_('invalid_meal_input', '사진이 너무 큼');
  const mime = /^image\/(jpeg|png|webp)$/.test(req.mime) ? req.mime : 'image/jpeg';

  // 지금 날짜·시각: 화면이 보낸 기기 시각(형식이 맞을 때), 아니면 시트 시간대 날짜
  const now = /^\d{4}-\d{2}-\d{2} \([^)]{1,3}\) \d{2}:\d{2}$/.test(req.now) ? req.now : todayInSheetTz_();
  useAiQuota_();
  const ai = aiAnalyzeMeal_({ image: image, mime: mime, note: note, previous: previous, now: now });

  const items = mealItems_(ai.items);
  // 이전 카드를 함께 보냈는데 AI가 다른 때 먹은 새 식사로 보면 newMeal=true (화면이 새 카드를 만듦)
  const newMeal = previous.length ? ai.newMeal === true : true;
  return { ok: true, items: items, summary: String(ai.summary || '').slice(0, 300), question: String(ai.question || '').slice(0, 300), when: cleanWhen_(ai.when), newMeal: newMeal, dbReady: !!foodDbKey_() };
}

/** AI가 정리한 음식 목록 → 화면 카드용. 가공식품만 DB에서 찾고 나머지는 AI 추정값을 100g당으로 바꿈 */
function mealItems_(aiItems) {
  return (Array.isArray(aiItems) ? aiItems : []).slice(0, 30).map((it) => {
    const name = String(it.name || '').slice(0, 100);
    const grams = posNum_(it.grams);
    const item = {
      name: name,
      searchName: String(it.searchName || name).slice(0, 100),
      grams: grams,
      gramsMin: posNum_(it.gramsMin) || grams,
      gramsMax: posNum_(it.gramsMax) || grams,
      eaten: it.eaten !== false,
      conversion: String(it.conversion || '').slice(0, 200),
      packaged: it.packaged === true,
    };
    if (!item.eaten) return item;
    // 영양성분표가 공개된 가공식품만 DB에서 찾음. 집밥·조리 음식은 AI 추정값을 씀 (2026-12-30 사용자 결정)
    const db = item.packaged ? foodDbLookup_(item.searchName, true) : null;
    if (db) {
      item.source = '식약처DB';
      item.dbName = db.name;
      item.per100 = db.per100;
    } else {
      item.source = 'AI추정';
      item.per100 = {};
      // AI는 먹은 양(grams) 전체의 값을 줌 → 100g당으로 바꿔 둠 (화면에서 g을 고쳐도 비례해서 맞음)
      Object.keys(EST_FIELDS).forEach((k) => {
        const v = it.est ? it.est[EST_FIELDS[k]] : null;
        const ok = v !== null && v !== undefined && v !== '' && isFinite(Number(v)) && Number(v) >= 0 && grams;
        item.per100[k] = ok ? Math.round((Number(v) * 100 / grams) * 100) / 100 : '';
      });
    }
    return item;
  });
}

/** AI가 읽은 먹은 때. 형식이 틀린 칸은 버림 (화면은 빈 칸이면 기존 값을 그대로 씀) */
function cleanWhen_(w) {
  w = w && typeof w === 'object' ? w : {};
  const date = typeof w.date === 'string' && isValidDate_(w.date) ? w.date : '';
  const time = typeof w.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(w.time) ? w.time : '';
  const meal = ['아침', '점심', '저녁', '간식'].indexOf(w.meal) >= 0 ? w.meal : '';
  return { date: date, time: time, meal: meal };
}

function slimItem_(it) {
  it = it && typeof it === 'object' ? it : {};
  return { name: String(it.name || '').slice(0, 100), grams: posNum_(it.grams), eaten: it.eaten !== false };
}

function posNum_(v) {
  const n = Number(v);
  return isFinite(n) && n > 0 ? Math.round(n * 10) / 10 : '';
}

/** 하루 AI 호출 한도. 시트 시간대 기준 날짜가 바뀌면 0부터 셈 */
function useAiQuota_() {
  const props = PropertiesService.getScriptProperties();
  const limit = parseInt(props.getProperty('AI_DAILY_LIMIT'), 10) || AI_DAILY_LIMIT_DEFAULT;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) fail_('busy');
  try {
    const today = todayInSheetTz_();
    let usage = {};
    try { usage = JSON.parse(props.getProperty('AI_USAGE') || '{}'); } catch (e) { usage = {}; }
    const count = usage.date === today ? usage.count || 0 : 0;
    if (count >= limit) fail_('ai_limit', '오늘 ' + limit + '회');
    props.setProperty('AI_USAGE', JSON.stringify({ date: today, count: count + 1 }));
  } finally {
    lock.releaseLock();
  }
}

function foodDbKey_() {
  return PropertiesService.getScriptProperties().getProperty('FOODDB_KEY') || '';
}

/**
 * 식약처 식품영양성분DB에서 음식명으로 찾아 100g당 값으로 바꿈. 못 찾거나 오류면 null.
 * 기준량(SERVING_SIZE, 예: 100g)이 100이 아니면 100g당으로 환산함. 값이 없는 항목은 빈칸.
 */
function foodDbLookup_(name, product) {
  const key = foodDbKey_();
  name = String(name || '').trim();
  if (!key || !name) return null;
  const cache = CacheService.getScriptCache();
  const ck = (product ? 'fdbp:' : 'fdb:') + name;
  const hit = cache.get(ck);
  if (hit) return hit === 'none' ? null : JSON.parse(hit);
  let list;
  try {
    list = foodDbFetch_(key, name, 20);
  } catch (e) {
    console.error('식약처 DB 조회 실패: ' + e);
    return null;
  }
  const best = pickFoodDbItem_(list, name, product);
  const out = best ? foodDbToPer100_(best) : null;
  cache.put(ck, out ? JSON.stringify(out) : 'none', 21600);
  return out;
}

function foodDbFetch_(key, name, rows) {
  const url = FOODDB_URL + '?serviceKey=' + encodeURIComponent(key) + '&type=json&pageNo=1&numOfRows=' + rows +
    '&FOOD_NM_KR=' + encodeURIComponent(name);
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('HTTP ' + res.getResponseCode());
  const data = JSON.parse(res.getContentText());
  const body = data.body || (data.response && data.response.body) || {};
  let items = body.items;
  if (items && !Array.isArray(items)) items = items.item;
  if (items && !Array.isArray(items)) items = [items];
  return items || [];
}

/** 이름이 똑같은 것 → 이름으로 시작하는 것 → 첫 번째. 같은 단계 안에서는 품목대표(제품 찾기면 상용제품) 먼저 */
function pickFoodDbItem_(list, name, product) {
  if (!list.length) return null;
  const nm = (x) => String(x.FOOD_NM_KR || '').replace(/\s/g, '');
  const want = name.replace(/\s/g, '');
  const rep = (x) => (String(x.DB_CLASS_NM || '').indexOf('대표') >= 0) !== !!product;
  const exact = list.filter((x) => nm(x) === want || nm(x).split('_').pop() === want);
  if (exact.length) return exact.find(rep) || exact[0];
  const starts = list.filter((x) => nm(x).indexOf(want) === 0 || nm(x).split('_').pop().indexOf(want) === 0);
  if (starts.length) return starts.find(rep) || starts[0];
  if (product) return null; // 제품은 이름이 맞을 때만 씀 (다른 제품 값을 쓰지 않게)
  return list.find(rep) || list[0];
}

function foodDbToPer100_(x) {
  const basis = parseFloat(String(x.SERVING_SIZE || x.NUTRI_AMOUNT_SERVING || '100').replace(/[^0-9.]/g, '')) || 100;
  const per100 = {};
  Object.keys(FOODDB_FIELDS).forEach((k) => {
    const raw = x[FOODDB_FIELDS[k]];
    const n = raw === null || raw === undefined || String(raw).trim() === '' ? NaN : Number(String(raw).replace(/,/g, ''));
    per100[k] = isFinite(n) && n >= 0 ? Math.round((n * 100 / basis) * 100) / 100 : '';
  });
  return { name: String(x.FOOD_NM_KR || ''), code: String(x.FOOD_CD || ''), per100: per100 };
}

/**
 * 편집기에서 ▶ 실행하는 점검. 처음 실행하면 바깥 요청 권한을 묻고, 결과를 실행 로그에 보여 줌.
 * 키 값은 로그에 나오지 않음.
 */
function checkAi() {
  console.log(JSON.stringify(aiCheck_('쌀밥'), null, 2));
}

/**
 * 식단 직접 입력용 음식 검색: 식약처 DB에서 이름으로 찾아 100g당 값으로 돌려줌. AI는 쓰지 않음.
 * 같은 검색어는 6시간 동안 캐시(Apps Script 캐시의 최대 보관 시간).
 */
function searchFood_(q) {
  q = typeof q === 'string' ? q.trim() : '';
  if (!q || q.length > 50) fail_('invalid_query');
  const key = foodDbKey_();
  if (!key) fail_('fooddb_not_configured');
  const cache = CacheService.getScriptCache();
  const ck = 'fs:' + q;
  const hit = cache.get(ck);
  if (hit) return { ok: true, items: JSON.parse(hit) };
  let list;
  try {
    list = foodDbFetch_(key, q, 40);
  } catch (e) {
    console.error('식약처 DB 검색 실패: ' + e);
    fail_('fooddb_failed');
  }
  const want = q.replace(/\s/g, '');
  const nm = (x) => String(x.FOOD_NM_KR || '').replace(/\s/g, '');
  const short = (x) => nm(x).split('_').pop();
  const rank = (x) => (short(x) === want || nm(x) === want ? 0 : short(x).indexOf(want) === 0 ? 1 : 2) * 2 +
    (String(x.DB_CLASS_NM || '').indexOf('대표') >= 0 ? 0 : 1);
  const items = list
    .map((x, i) => ({ x: x, i: i, r: rank(x) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .slice(0, 30)
    .map((o) => {
      const p = foodDbToPer100_(o.x);
      const serving = parseFloat(String(o.x.Z10500 || '').replace(/[^0-9.]/g, ''));
      return {
        name: p.name,
        maker: String(o.x.MAKER_NM || o.x.MFR_NM || '').replace(/^해당없음$/, '').slice(0, 50),
        cls: String(o.x.DB_CLASS_NM || ''),
        serving: isFinite(serving) && serving > 0 ? serving : '',
        per100: p.per100,
      };
    });
  cache.put(ck, JSON.stringify(items), 21600);
  return { ok: true, items: items };
}

/**
 * 자주 먹은 음식: 최근 FREQUENT_DAYS일 식단 기록에서 이름별 횟수를 세어 상위 FREQUENT_MAX개.
 * 마지막 기록의 분량과 영양값을 쓰고, 분량이 있으면 100g당 값도 계산해 둠(분량을 바꾸면 비례 계산).
 */
const FREQUENT_DAYS = 120;
const FREQUENT_MAX = 20;
const MEAL_NUTRIENTS = ['칼로리_kcal', '탄수화물_g', '단백질_g', '지방_g', '당류_g', '나트륨_mg', '식이섬유_g'];
function frequentFoods_(rows, today) {
  const byName = {};
  rows.forEach((r) => {
    const name = String(r['음식명'] || '').trim();
    const when = String(r['일시'] || '');
    if (!name || !when || daysBetween_(when.slice(0, 10), today) > FREQUENT_DAYS) return;
    const f = byName[name] || (byName[name] = { name: name, count: 0, last: null });
    f.count++;
    if (!f.last || when > String(f.last['일시'])) f.last = r;
  });
  return Object.keys(byName).map((k) => byName[k])
    .sort((a, b) => b.count - a.count || (String(a.last['일시']) < String(b.last['일시']) ? 1 : -1))
    .slice(0, FREQUENT_MAX)
    .map((f) => {
      const r = f.last;
      const g = Number(r['분량_g']);
      const values = {};
      const per100 = {};
      MEAL_NUTRIENTS.forEach((k) => {
        const v = r[k] === '' || r[k] === null || r[k] === undefined ? '' : Number(r[k]);
        values[k] = v === '' || !isFinite(v) ? '' : v;
        per100[k] = values[k] === '' || !(g > 0) ? '' : Math.round((values[k] * 100 / g) * 100) / 100;
      });
      return {
        name: f.name, count: f.count, grams: g > 0 ? g : '', values: values, per100: g > 0 ? per100 : null,
        source: String(r['값출처'] || ''),
      };
    });
}

/** 설정 점검: AI 키·모델과 식약처 DB 키가 동작하는지, DB 응답 필드가 예상과 같은지 확인함 */
function aiCheck_(name) {
  const out = { ok: true, model: geminiModel_() };
  try {
    useAiQuota_();
    out.ai = aiPing_().ok ? 'ok' : 'bad_response';
  } catch (e) {
    out.ai = e.userError ? e.userError + (e.detail ? ' (' + e.detail + ')' : '') : 'error';
  }
  const key = foodDbKey_();
  if (!key) {
    out.fooddb = 'FOODDB_KEY 없음';
  } else {
    try {
      const list = foodDbFetch_(key, String(name || '김치찌개').slice(0, 50), 3);
      const first = list[0];
      out.fooddb = list.length ? 'ok' : '결과 없음';
      if (first) {
        out.sample = { name: first.FOOD_NM_KR, basis: first.SERVING_SIZE, per100: foodDbToPer100_(first).per100 };
        out.missingFields = Object.keys(FOODDB_FIELDS).filter((k) => !(FOODDB_FIELDS[k] in first)).concat(
          'SERVING_SIZE' in first ? [] : ['SERVING_SIZE']);
      }
    } catch (e) {
      out.fooddb = '오류: ' + String(e.message || e).slice(0, 100);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 조회
// ---------------------------------------------------------------------------

/**
 * 앱 화면에 필요한 데이터를 한 번에 돌려줌.
 * - 기간(from~to)의 식단·운동·영양제기록
 * - 프로필, 목표 전체(+지난 목표 요약), 영양제목록, 내 상황(체중·인바디) 전체
 * 종료일이 지난 진행 목표는 여기서 '완료'로 닫음.
 */
function load_(from, to, today) {
  if (!isValidDate_(from) || !isValidDate_(to) || from > to) fail_('invalid_range');
  if (daysBetween_(from, to) > 62) fail_('invalid_range');
  if (!isValidDate_(today)) today = todayInSheetTz_();

  const meals = readTab_('식단');
  const exercises = readTab_('운동');
  const suppLogs = readTab_('영양제기록');
  const body = readTab_(BODY_TAB).rows
    .filter((r) => r['날짜'])
    .map(stripRow_)
    .sort((a, b) => (a['날짜'] < b['날짜'] ? -1 : 1));
  const weights = body
    .filter((r) => r['체중_kg'] !== null)
    .map((r) => ({ date: r['날짜'], weight: r['체중_kg'] }));

  let closed = withLock_(() => closeExpiredGoals_(today));
  if (!Array.isArray(closed)) closed = []; // 잠금을 못 얻으면 다음 조회 때 닫음
  const goals = readTab_('목표').rows.map(stripRow_);

  // 지난 목표 요약: 실제 체중(기간 안 마지막 체중), 기록일 수
  const recordDates = {};
  [meals, exercises, suppLogs].forEach((t) => t.rows.forEach((r) => {
    if (r['일시']) recordDates[r['일시'].slice(0, 10)] = true;
  }));
  weights.forEach((w) => { recordDates[w.date] = true; });
  const allDates = Object.keys(recordDates);
  const summaries = {};
  goals.forEach((g) => {
    if (g['상태'] === GOAL_ACTIVE || !g['시작일'] || !g['종료일']) return;
    const inRange = (d) => d >= g['시작일'] && d <= g['종료일'];
    const ws = weights.filter((w) => inRange(w.date) && w.weight !== null);
    summaries[g['목표ID']] = {
      actualWeight: ws.length ? ws[ws.length - 1].weight : null,
      actualWeightDate: ws.length ? ws[ws.length - 1].date : null,
      recordDays: allDates.filter(inRange).length,
    };
  });

  const inPeriod = (r) => r['일시'] && r['일시'].slice(0, 10) >= from && r['일시'].slice(0, 10) <= to;
  const profile = {};
  readTab_('프로필').rows.forEach((r) => {
    if (r['항목']) profile[r['항목']] = r['값'];
  });

  return {
    ok: true,
    today: today,
    from: from,
    to: to,
    profile: profile,
    goals: goals,
    closedGoalIds: closed,
    summaries: summaries,
    products: readTab_('영양제목록').rows.map(stripRow_),
    weights: weights,
    body: body,
    meals: meals.rows.filter(inPeriod).map(stripRow_),
    exercises: exercises.rows.filter(inPeriod).map(stripRow_),
    suppLogs: suppLogs.rows.filter(inPeriod).map(stripRow_),
    frequentFoods: frequentFoods_(meals.rows, today),
    period: readPeriod_(),
  };
}

// ---------------------------------------------------------------------------
// 헬스 코치 채팅 (5단계)
// ---------------------------------------------------------------------------

const COACH_HISTORY_MAX = 12;   // AI에 함께 보내는 최근 대화 수 (제안값)
const COACH_DAYS = 7;           // 근거로 쓰는 최근 날짜 수 (지시서 4-5)
const COACH_MOODS = ['기본', '생각 중', '칭찬', '걱정', '휴식'];
const EXERCISE_PARTS = ['가슴', '등', '어깨', '팔', '하체', '코어', '전신', '유산소', '기타'];

// 심한 통증·오래가는 통증·위험 신호. 걸리면 AI를 부르지 않고 운동 대신 진료를 권함 (지시서 6장)
const SEVERE_PAIN_RE = new RegExp([
  '(너무|엄청|극심|심하게|심한|죽을\\s*것\\s*같이|참을\\s*수\\s*없)[^.!?\\n]{0,12}(아파|아프|통증|쑤시|결려|저려)',
  '(아파|통증|아픈|쑤시)[^.!?\\n]{0,8}(너무|심해|심함|참을\\s*수)',
  '(\\d+\\s*(주|주일|달|개월)|일주일|한\\s*달|몇\\s*주|몇\\s*달)\\s*(째|넘게|이상|동안|내내)?[^.!?\\n]{0,12}(아파|아프|통증|저려|저림)',
  '(계속|안\\s*낫|낫지\\s*않|점점\\s*심해)[^.!?\\n]{0,10}(아파|아프|통증|저려)',
  '(저림|저려|감각이\\s*없|마비|힘이\\s*안\\s*들어)',
  '(부었|붓고|부어서|퉁퉁)',
  '(못\\s*걷|걷기\\s*힘들|못\\s*움직|움직일\\s*수\\s*없|숨이\\s*(차|막)|호흡이\\s*힘)',
  '(가슴|흉부)[^.!?\\n]{0,8}(통증|아파|조여|답답)',
  '(골절|부러진|부러졌|인대|삐었|삐끗해서\\s*못|탈구|피가\\s*(나|안\\s*멈))',
].join('|'));

function isSeverePain_(text) {
  return SEVERE_PAIN_RE.test(String(text || ''));
}

/**
 * 코치에게 말(과 사진)을 보내면 답과 함께, 말 속의 기록(식단·운동·체중·인바디·영양제·생리·메모)과
 * 운동 추천을 돌려줌. 시트에는 쓰지 않음. 기록은 화면의 확인 카드에서 사용자가 저장을 눌러야 들어감.
 */
function coachChat_(req) {
  const message = cleanText_(typeof req.message === 'string' ? req.message.trim() : '');
  const image = typeof req.image === 'string' && req.image ? req.image : '';
  if (!message && !image) fail_('invalid_coach_input', '말이나 사진이 필요함');
  if (image.length > MAX_IMAGE_CHARS) fail_('invalid_coach_input', '사진이 너무 큼');
  const mime = /^image\/(jpeg|png|webp)$/.test(req.mime) ? req.mime : 'image/jpeg';
  const now = /^\d{4}-\d{2}-\d{2} \([^)]{1,3}\) \d{2}:\d{2}$/.test(req.now) ? req.now : todayInSheetTz_();
  const night = req.night === true;
  const today = isValidDate_(req.today) ? req.today : now.slice(0, 10);
  const history = (Array.isArray(req.history) ? req.history : []).slice(-COACH_HISTORY_MAX).map((h) => ({
    role: h && h.role === 'me' ? '사용자' : '코치',
    text: String(h && h.text || '').slice(0, 400),
  })).filter((h) => h.text);
  const previousMeal = Array.isArray(req.previousMeal) ? req.previousMeal.slice(0, 30).map(slimItem_) : [];

  const ctx = coachContext_(today, night);
  const coach = coachPersona_(ctx.profile);

  // 심한 통증 문장은 AI 없이 바로 진료를 권함 (한도도 쓰지 않음)
  if (isSeverePain_(message)) {
    return coachResult_({
      reply: '그 정도 통증이면 운동은 쉬고 병원(정형외과·재활의학과)에서 먼저 진료를 받아 보셈. 붓기·저림·감각 이상이 있거나 점점 심해지면 빨리 가는 게 좋음. 진료 후 괜찮다고 하면 그때 맞춰서 다시 운동을 짜 줄게.',
      mood: '걱정', safety: true,
    }, ctx);
  }

  useAiQuota_();
  const ai = aiCoach_({
    coach: coach, now: now, today: today, night: night, context: ctx.forAi, history: history,
    message: message, image: image, mime: mime, previousMeal: previousMeal,
  });
  const severe = ai.pain === 'severe';
  return coachResult_({
    reply: ai.reply, mood: ai.mood, safety: severe,
    quickReplies: ai.quickReplies,
    meal: ai.meal, previousMeal: previousMeal,
    exercises: ai.exercises, body: ai.body, supplements: ai.supplements, period: ai.period, memo: ai.memo,
    recommendations: severe ? [] : ai.recommendations,
  }, ctx);
}

/** AI 결과를 검사해 화면에 보낼 모양으로 바꿈. 형식이 틀린 칸은 버림 */
function coachResult_(r, ctx) {
  const out = {
    ok: true,
    reply: String(r.reply || '').trim().slice(0, 500) || '잘 못 알아들었음. 한 번만 다시 말해 줄래?',
    mood: COACH_MOODS.indexOf(r.mood) >= 0 ? r.mood : '기본',
    safety: r.safety === true,
    quickReplies: (Array.isArray(r.quickReplies) ? r.quickReplies : []).map((q) => String(q || '').trim().slice(0, 30)).filter(Boolean).slice(0, 3),
    meal: null, exercises: [], body: null, supplements: [], period: null, memo: null, recommendations: [],
    dbReady: !!foodDbKey_(),
  };
  if (r.safety) out.mood = '걱정';

  const m = r.meal;
  if (m && m.has === true && Array.isArray(m.items) && m.items.length) {
    out.meal = {
      items: mealItems_(m.items),
      summary: String(m.summary || '').slice(0, 300),
      question: String(m.question || '').slice(0, 300),
      when: cleanWhen_(m.when),
      newMeal: r.previousMeal && r.previousMeal.length ? m.newMeal === true : true,
    };
  }

  out.exercises = (Array.isArray(r.exercises) ? r.exercises : []).slice(0, 10).map((x) => {
    x = x || {};
    const name = String(x.name || '').trim().slice(0, 60);
    if (!name) return null;
    const date = isValidDate_(x.date) ? x.date : '';
    const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(x.time) ? x.time : '';
    return {
      '종목': name,
      '부위': EXERCISE_PARTS.indexOf(x.part) >= 0 ? x.part : '',
      '세트': posNum_(x.sets), '횟수': posNum_(x.reps), '무게_kg': posNum_(x.weightKg),
      '시간_분': posNum_(x.minutes), '거리_km': posNum_(x.km),
      '메모': String(x.note || '').slice(0, 200),
      date: date, time: time,
    };
  }).filter(Boolean);

  const b = r.body;
  if (b && b.has === true) {
    const body = { date: isValidDate_(b.date) ? b.date : '' };
    const map = { weightKg: '체중_kg', muscleKg: '골격근량_kg', fatKg: '체지방량_kg', fatPct: '체지방률_%', bmr: '기초대사량_kcal', visceral: '내장지방레벨' };
    let any = false;
    Object.keys(map).forEach((k) => { body[map[k]] = posNum_(b[k]); if (body[map[k]] !== '') any = true; });
    if (body['체중_kg'] !== '' && (body['체중_kg'] < 20 || body['체중_kg'] > 300)) body['체중_kg'] = '';
    if (body['기초대사량_kcal'] !== '' && (body['기초대사량_kcal'] < 600 || body['기초대사량_kcal'] > 4000)) body['기초대사량_kcal'] = '';
    if (any) out.body = body;
  }

  const products = ctx.products;
  out.supplements = (Array.isArray(r.supplements) ? r.supplements : []).slice(0, 10).map((x) => {
    x = x || {};
    const p = products.find((pp) => pp.id === x.productId) || products.find((pp) => pp.name === x.productId);
    if (!p) return null;
    return {
      '제품ID': p.id, name: p.name, '수량': posNum_(x.qty) || 1,
      date: isValidDate_(x.date) ? x.date : '',
      time: /^([01]\d|2[0-3]):[0-5]\d$/.test(x.time) ? x.time : '',
    };
  }).filter(Boolean);

  const pr = r.period;
  if (pr && pr.has === true && (pr.kind === 'start' || pr.kind === 'end') && ctx.periodReady) {
    out.period = { kind: pr.kind, date: isValidDate_(pr.date) ? pr.date : '' };
  }

  const me = r.memo;
  if (me && me.has === true && String(me.text || '').trim()) {
    out.memo = { date: isValidDate_(me.date) ? me.date : '', text: cleanText_(String(me.text)).slice(0, 300) };
  }

  out.recommendations = (Array.isArray(r.recommendations) ? r.recommendations : []).slice(0, 3).map((x) => {
    x = x || {};
    const name = String(x.name || '').trim().slice(0, 60);
    if (!name) return null;
    return {
      name: name,
      part: EXERCISE_PARTS.indexOf(x.part) >= 0 ? x.part : '',
      reason: String(x.reason || '').slice(0, 200),
      sets: posNum_(x.sets), reps: posNum_(x.reps), minutes: posNum_(x.minutes),
      amount: String(x.amount || '').slice(0, 40),
      alt: String(x.alt || '').slice(0, 120),
    };
  }).filter(Boolean);
  return out;
}

/** 프로필의 코치 설정 (동물·이름·말투). 비어 있으면 기본값 */
function coachPersona_(profile) {
  const animals = ['수달', '토끼', '고양이', '곰', '레서판다'];
  const animal = animals.indexOf(profile['코치 동물']) >= 0 ? profile['코치 동물'] : '수달';
  return {
    animal: animal,
    name: String(profile['코치 이름'] || '').slice(0, 20) || animal,
    tone: profile['코치 말투'] === '담백함' ? '담백함' : '다정함',
  };
}

/**
 * 코치가 근거로 쓸 시트 기록: 프로필, 진행 중 목표, 오늘 기록, 최근 7일 요약, 체중 추세, 영양제 목록, 생리.
 * night=true(야간 근무 모드)면 하루를 낮 12시부터 다음 날 낮 12시로 묶음 (화면과 같은 기준).
 */
function coachContext_(today, night) {
  const profile = {};
  readTab_('프로필').rows.forEach((r) => { if (r['항목']) profile[r['항목']] = r['값']; });
  const days = [];
  for (let i = COACH_DAYS - 1; i >= 0; i--) days.push(addDays_(today, -i));
  const dayOf = (dt) => {
    if (!dt) return '';
    const d = dt.slice(0, 10);
    return night && Number(dt.slice(11, 13)) < 12 ? addDays_(d, -1) : d;
  };
  const inDays = (dt) => days.indexOf(dayOf(dt)) >= 0;

  const meals = readTab_('식단').rows.filter((r) => inDays(r['일시']));
  const exercises = readTab_('운동').rows.filter((r) => inDays(r['일시']));
  const suppLogs = readTab_('영양제기록').rows.filter((r) => inDays(r['일시']));
  const productRows = readTab_('영양제목록').rows;
  const products = [];
  productRows.forEach((r) => {
    if (!r['제품ID'] || r['사용여부'] === 'N' || products.some((p) => p.id === r['제품ID'])) return;
    products.push({ id: r['제품ID'], name: r['제품명'], time: r['복용시간'] || '' });
  });
  const goal = readTab_('목표').rows.map(stripRow_).find((g) => g['상태'] === GOAL_ACTIVE) || null;
  const body = readTab_(BODY_TAB).rows.filter((r) => r['날짜']).map(stripRow_)
    .sort((a, b) => (a['날짜'] < b['날짜'] ? -1 : 1));

  const sum = (rows, k) => {
    let s = 0; let any = false;
    rows.forEach((r) => { if (r[k] !== null && r[k] !== '' && r[k] !== undefined) { s += Number(r[k]); any = true; } });
    return any ? Math.round(s * 10) / 10 : null;
  };
  const daily = days.map((d) => {
    const ms = meals.filter((r) => dayOf(r['일시']) === d);
    const es = exercises.filter((r) => dayOf(r['일시']) === d);
    return {
      날짜: d, 식단기록수: ms.length,
      kcal: sum(ms, '칼로리_kcal'), 탄수화물_g: sum(ms, '탄수화물_g'), 단백질_g: sum(ms, '단백질_g'),
      지방_g: sum(ms, '지방_g'), 당류_g: sum(ms, '당류_g'),
      운동: es.map((e) => e['종목'] + (e['부위'] ? '(' + e['부위'] + ')' : '')),
      영양제: suppLogs.filter((r) => dayOf(r['일시']) === d).length,
    };
  });
  const todayMeals = meals.filter((r) => dayOf(r['일시']) === today).map((r) => ({
    일시: r['일시'], 끼니: r['끼니'], 음식명: r['음식명'], 분량_g: r['분량_g'], kcal: r['칼로리_kcal'],
  }));
  const todayExercises = exercises.filter((r) => dayOf(r['일시']) === today).map((r) => ({
    종목: r['종목'], 부위: r['부위'], 세트: r['세트'], 횟수: r['횟수'], 무게_kg: r['무게_kg'], 시간_분: r['시간_분'],
  }));
  const takenToday = suppLogs.filter((r) => dayOf(r['일시']) === today).map((r) => r['제품ID']);
  const weights = body.filter((r) => r['체중_kg'] !== null).slice(-14).map((r) => ({ 날짜: r['날짜'], kg: r['체중_kg'] }));
  const inbody = body.filter((r) => r['기초대사량_kcal'] !== null || r['체지방률_%'] !== null || r['골격근량_kg'] !== null);
  const lastInbody = inbody.length ? inbody[inbody.length - 1] : null;
  const memoToday = (body.find((r) => r['날짜'] === today) || {})['메모'] || '';

  let periodInfo = null;
  const period = readPeriod_();
  if (period && period.records) {
    const recs = period.records.slice(-4);
    periodInfo = { 최근기록: recs.map((r) => ({ 시작일: r.start, 종료일: r.end || '(진행 중이거나 비어 있음)' })) };
  }

  const forAi = {
    프로필: {
      성별: profile['성별'] || '', 키: profile['키'] || '', 생년: profile['생년'] || '', 활동량: profile['활동량'] || '',
      '운동 환경': profile['운동 환경'] || '(기록 없음: 집, 맨몸으로 가정)', '피할 음식·동작': profile['피할 음식·동작'] || '',
    },
    진행중목표: goal ? {
      기간: goal['시작일'] + ' ~ ' + goal['종료일'], 시작체중_kg: goal['시작체중_kg'], 목표체중_kg: goal['목표체중_kg'],
      하루목표_kcal: goal['목표_kcal'], 탄수화물_g: goal['탄수화물_g'], 단백질_g: goal['단백질_g'], 지방_g: goal['지방_g'], 당류_g: goal['당류_g'],
    } : '(진행 중 목표 없음)',
    오늘: {
      날짜: today, 식단: todayMeals, 운동: todayExercises,
      먹은영양제: products.filter((p) => takenToday.indexOf(p.id) >= 0).map((p) => p.name),
      안먹은영양제: products.filter((p) => takenToday.indexOf(p.id) < 0).map((p) => p.name),
      하루메모: memoToday,
    },
    최근7일: daily,
    체중: weights,
    최근인바디: lastInbody ? {
      날짜: lastInbody['날짜'], 체지방률: lastInbody['체지방률_%'], 골격근량_kg: lastInbody['골격근량_kg'],
      체지방량_kg: lastInbody['체지방량_kg'], 기초대사량_kcal: lastInbody['기초대사량_kcal'], 내장지방: lastInbody['내장지방레벨'],
    } : '(기록 없음)',
    영양제목록: products.map((p) => ({ 제품ID: p.id, 제품명: p.name, 복용시간: p.time })),
    생리: periodInfo || '(연동 안 됨)',
  };
  return { profile: profile, products: products, forAi: forAi, periodReady: !!(period && period.records) };
}

function addDays_(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/* ============================== 생리 트래커 ==============================
 * 사용자가 따로 쓰는 '생리 주기 트래커' 스프레드시트를 읽음. 쓰기는 코치 확인 카드의 저장(savePeriod)만:
 * 생리기록 탭 1열 시작일·2열 종료일 칸만 채우고 다른 칸·다른 탭은 건드리지 않음 (2026-12-31 사용자 결정).
 * 스크립트 속성 PERIOD_SHEET_ID가 없으면 null. 읽기 실패해도 식단 앱은 계속 동작함.
 * 트래커와 같은 방식으로 읽음: 생리기록 탭 1열 시작일, 2열 종료일, 4열 메모 / 설정 탭 A열 항목, B열 값.
 */
const PERIOD_TABS = { records: '생리기록', settings: '설정' };
const PERIOD_SETTING_KEYS = {
  defaultCycle: '기본 주기(일)',
  periodLength: '생리 기간(일)',
  predictCount: '예측 생성 개수',
  recentN: '분석에 사용할 최근 주기 수',
  showOvulation: '배란일 캘린더 표시',
  lutealLength: '황체기 길이(일, 배란일 계산용)',
};

function readPeriod_() {
  const id = PropertiesService.getScriptProperties().getProperty('PERIOD_SHEET_ID');
  if (!id) return null;
  try {
    const ss = SpreadsheetApp.openById(id);
    const tz = ss.getSpreadsheetTimeZone();
    const recSheet = ss.getSheetByName(PERIOD_TABS.records);
    if (!recSheet) return { error: 'no_records_tab' };
    const records = [];
    const lastRow = recSheet.getLastRow();
    if (lastRow >= 2) {
      recSheet.getRange(2, 1, lastRow - 1, 4).getValues().forEach((row) => {
        const start = cellToDateString_(row[0], tz);
        if (!start) return;
        records.push({ start: start, end: cellToDateString_(row[1], tz) || '', note: String(row[3] == null ? '' : row[3]).slice(0, MAX_TEXT) });
      });
    }
    records.sort((a, b) => (a.start < b.start ? -1 : 1));

    const settings = {};
    const setSheet = ss.getSheetByName(PERIOD_TABS.settings);
    if (setSheet && setSheet.getLastRow() >= 1) {
      const map = {};
      setSheet.getRange(1, 1, setSheet.getLastRow(), 2).getValues().forEach((r) => { if (r[0]) map[String(r[0]).trim()] = r[1]; });
      Object.keys(PERIOD_SETTING_KEYS).forEach((k) => {
        const v = map[PERIOD_SETTING_KEYS[k]];
        if (k === 'showOvulation') settings[k] = v === true || String(v).toUpperCase() === 'TRUE';
        else if (v !== undefined && v !== '' && !isNaN(Number(v))) settings[k] = Number(v);
      });
    }
    return { records: records, settings: settings };
  } catch (e) {
    console.error(e);
    return { error: 'read_failed' };
  }
}

/**
 * 생리 시작·종료를 트래커에 적음. kind='start': 새 줄에 시작일만 적음(같은 시작일이 있으면 그대로 둠).
 * kind='end': 시작일이 date 이전이고 종료일이 빈 마지막 줄에 종료일을 적음.
 * 트래커의 구글 캘린더 동기화는 트래커 쪽 동기화가 돌 때 반영됨.
 */
function savePeriod_(kind, date) {
  if (kind !== 'start' && kind !== 'end') fail_('invalid_period');
  if (!isValidDate_(date)) fail_('invalid_date', '날짜');
  const id = PropertiesService.getScriptProperties().getProperty('PERIOD_SHEET_ID');
  if (!id) fail_('period_not_configured');
  const ss = SpreadsheetApp.openById(id);
  const tz = ss.getSpreadsheetTimeZone();
  const sheet = ss.getSheetByName(PERIOD_TABS.records);
  if (!sheet) fail_('period_failed', '생리기록 탭 없음');
  const last = sheet.getLastRow();
  const rows = last >= 2 ? sheet.getRange(2, 1, last - 1, 2).getValues().map((r, i) => ({
    row: i + 2, start: cellToDateString_(r[0], tz), end: cellToDateString_(r[1], tz),
  })).filter((r) => r.start) : [];
  rows.sort((a, b) => (a.start < b.start ? -1 : 1));
  if (kind === 'start') {
    if (rows.some((r) => r.start === date)) return { ok: true, already: true, period: readPeriod_() };
    // 시작일만 있는 줄(진행 중)이 이 날짜 앞 10일 안에 있으면 같은 생리로 봄
    const open = rows.filter((r) => !r.end && r.start <= date && daysBetween_(r.start, date) <= 10).pop();
    if (open) return { ok: true, already: true, start: open.start, period: readPeriod_() };
    sheet.getRange(Math.max(last, 1) + 1, 1).setValue(date);
    return { ok: true, period: readPeriod_() };
  }
  const target = rows.filter((r) => r.start <= date && !r.end && daysBetween_(r.start, date) <= 15).pop();
  if (!target) fail_('period_no_open');
  sheet.getRange(target.row, 2).setValue(date);
  return { ok: true, start: target.start, period: readPeriod_() };
}

/** 최근 체중 기록을 날짜 내림차순으로 돌려줌. 시트에서 직접 고친 값도 그대로 읽음. */
function listWeights_(limit) {
  const n = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 100);
  const items = readTab_(BODY_TAB).rows
    .filter((r) => r['날짜'] && r['체중_kg'] !== null)
    .map((r) => ({ date: r['날짜'], weight: r['체중_kg'] }))
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .slice(0, n);
  return { ok: true, items: items };
}

// ---------------------------------------------------------------------------
// 저장
// ---------------------------------------------------------------------------

/** 체중을 날짜당 1행으로 저장함. 같은 날짜가 이미 있으면 값을 고침. */
function addWeight_(date, weight) {
  if (!isValidDate_(date)) return { ok: false, error: 'invalid_date' };
  const kg = Number(weight);
  if (typeof weight === 'boolean' || weight === '' || weight === null ||
      !isFinite(kg) || kg < 20 || kg > 300) {
    return { ok: false, error: 'invalid_weight' };
  }
  const value = Math.round(kg * 10) / 10;

  return withLock_(() => {
    const t = readTab_(BODY_TAB);
    if (t.cols['날짜'] === undefined || t.cols['체중_kg'] === undefined) {
      return { ok: false, error: 'missing_column' };
    }
    const found = t.rows.find((r) => r['날짜'] === date);
    if (found) {
      t.sheet.getRange(found._row, t.cols['체중_kg'] + 1).setValue(value);
      return { ok: true, updated: true, date: date, weight: value };
    }
    appendRows_(t, [{ '날짜': date, '체중_kg': value }]);
    return { ok: true, updated: false, date: date, weight: value };
  });
}

/**
 * 내 상황(체중·인바디)을 날짜당 1행으로 저장함.
 * 같은 날짜가 있으면 값이 있는 칸만 고침 (빈칸으로 보낸 칸은 기존 값 유지).
 */
function saveBody_(item) {
  if (!item || typeof item !== 'object') fail_('invalid_body');
  const row = sanitizeRow_(BODY_TAB, item);
  if (!row['날짜']) fail_('invalid_date', '날짜');
  const filled = BODY_FIELDS.filter((k) => row[k] !== '');
  if (!filled.length) fail_('invalid_body', '값이 하나도 없음');
  if (row['체중_kg'] !== '' && (row['체중_kg'] < 20 || row['체중_kg'] > 300)) fail_('invalid_weight');
  if (row['체지방률_%'] !== '' && row['체지방률_%'] > 80) fail_('invalid_number', '체지방률_%');
  if (row['기초대사량_kcal'] !== '' && (row['기초대사량_kcal'] < 600 || row['기초대사량_kcal'] > 4000)) {
    fail_('invalid_number', '기초대사량_kcal');
  }

  const t = readTab_(BODY_TAB);
  const found = t.rows.find((r) => r['날짜'] === row['날짜']);
  if (found) {
    const patch = { '날짜': row['날짜'] };
    filled.forEach((k) => { patch[k] = row[k]; });
    writeRowAt_(t, found._row, patch);
    return { ok: true, updated: true, date: row['날짜'] };
  }
  appendRows_(t, [row]);
  return { ok: true, updated: false, date: row['날짜'] };
}

/**
 * 하루 메모: 내 상황 탭의 메모 칸에 저장함. 빈 값이면 메모를 지움(체중·인바디 값은 그대로).
 * 그 날짜 줄이 없고 메모도 비었으면 아무것도 하지 않음. 메모만 있던 줄을 비우면 줄을 지움.
 */
function saveMemo_(date, memo) {
  if (!isValidDate_(date)) fail_('invalid_date', '날짜');
  const text = cleanText_(memo === undefined || memo === null ? '' : String(memo).trim());
  const t = readTab_(BODY_TAB);
  const found = t.rows.find((r) => r['날짜'] === date);
  if (found) {
    // 메모를 지웠고 체중·인바디 값도 없는 줄이면 줄째 지움
    if (!text && BODY_FIELDS.every((k) => k === '메모' || found[k] === '' || found[k] === null)) {
      t.sheet.deleteRow(found._row);
      return { ok: true, updated: true, removed: true, date: date };
    }
    writeRowAt_(t, found._row, { '날짜': date, '메모': text });
    return { ok: true, updated: true, date: date };
  }
  if (!text) return { ok: true, updated: false, date: date };
  appendRows_(t, [{ '날짜': date, '메모': text }]);
  return { ok: true, updated: false, date: date };
}

/**
 * 식단·운동·영양제기록을 기록ID 기준으로 저장함.
 * 같은 기록ID가 있으면 그 행을 고치고, 없으면 새 행을 만듦.
 */
function saveRecords_(tab, records) {
  const idCol = RECORD_TABS[tab];
  if (!idCol) fail_('invalid_tab');
  if (!Array.isArray(records) || !records.length || records.length > MAX_ROWS_PER_REQUEST) {
    fail_('invalid_records');
  }
  const clean = records.map((r) => {
    const row = sanitizeRow_(tab, r);
    if (!row[idCol] || !row['일시']) fail_('invalid_records', idCol + '·일시 필요');
    return row;
  });
  validateRequired_(tab, clean);

  const t = readTab_(tab);
  const byId = {};
  t.rows.forEach((r) => { if (r[idCol]) byId[r[idCol]] = r; });
  const toAppend = [];
  let updated = 0;
  const seen = {};
  clean.forEach((row) => {
    if (seen[row[idCol]]) return; // 같은 요청 안의 중복도 1행만
    seen[row[idCol]] = true;
    const existing = byId[row[idCol]];
    if (existing) {
      writeRowAt_(t, existing._row, row);
      updated++;
    } else {
      toAppend.push(row);
    }
  });
  appendRows_(t, toAppend);
  return { ok: true, added: toAppend.length, updated: updated };
}

function validateRequired_(tab, rows) {
  rows.forEach((r) => {
    if (tab === '식단' && !r['음식명']) fail_('invalid_records', '음식명 필요');
    if (tab === '운동' && !r['종목']) fail_('invalid_records', '종목 필요');
    if (tab === '영양제기록' && !r['제품ID']) fail_('invalid_records', '제품ID 필요');
  });
}

function deleteRecords_(tab, ids) {
  const idCol = RECORD_TABS[tab];
  if (!idCol) fail_('invalid_tab');
  return deleteByKey_(tab, idCol, ids);
}

/** 키 컬럼 값이 ids에 있는 행을 모두 지움. */
function deleteByKey_(tab, keyCol, ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_ROWS_PER_REQUEST) fail_('invalid_ids');
  const want = {};
  ids.forEach((id) => { if (typeof id === 'string' && id) want[id] = true; });
  const t = readTab_(tab);
  const rowsToDelete = t.rows.filter((r) => want[r[keyCol]]).map((r) => r._row)
    .sort((a, b) => b - a);
  rowsToDelete.forEach((n) => t.sheet.deleteRow(n));
  return { ok: true, deleted: rowsToDelete.length };
}

/**
 * 영양제 제품 1개를 저장함. 성분 1개가 1행이므로 같은 제품ID의 행을 모두 바꿈.
 * rows: [{제품명, 1회분량, 성분, 함량, 단위, 복용시간, 사용여부}, ...]
 */
function saveProduct_(productId, rows) {
  if (typeof productId !== 'string' || !/^[\w-]{4,64}$/.test(productId)) fail_('invalid_product');
  if (!Array.isArray(rows) || !rows.length || rows.length > 30) fail_('invalid_product');
  const clean = rows.map((r) => {
    const row = sanitizeRow_('영양제목록', r);
    row['제품ID'] = productId;
    if (!row['제품명']) fail_('invalid_product', '제품명 필요');
    if (row['사용여부'] !== 'Y' && row['사용여부'] !== 'N') row['사용여부'] = 'Y';
    return row;
  });
  const t = readTab_('영양제목록');
  const old = t.rows.filter((r) => r['제품ID'] === productId).map((r) => r._row)
    .sort((a, b) => b - a);
  old.forEach((n) => t.sheet.deleteRow(n));
  appendRows_(readTab_('영양제목록'), clean);
  return { ok: true, replaced: old.length, saved: clean.length };
}

/** 프로필 항목을 '항목' 기준으로 저장함. */
function saveProfile_(items) {
  if (!items || typeof items !== 'object' || Array.isArray(items)) fail_('invalid_profile');
  const keys = Object.keys(items).filter((k) => PROFILE_KEYS.indexOf(k) >= 0);
  if (!keys.length) fail_('invalid_profile');
  const t = readTab_('프로필');
  const toAppend = [];
  keys.forEach((k) => {
    const v = cleanText_(items[k]);
    const found = t.rows.find((r) => r['항목'] === k);
    if (found) {
      writeRowAt_(t, found._row, { '항목': k, '값': v });
    } else {
      toAppend.push({ '항목': k, '값': v });
    }
  });
  appendRows_(t, toAppend);
  return { ok: true, saved: keys.length };
}

/**
 * 새 목표를 저장함. 진행 중 목표가 있으면 '변경됨'으로 바꿔 이력을 남기고,
 * 새 목표를 '진행'으로 추가함. 진행 중 목표는 항상 1개.
 */
function saveGoal_(goal, today) {
  if (!goal || typeof goal !== 'object') fail_('invalid_goal');
  const row = sanitizeRow_('목표', goal);
  if (!row['시작일'] || !row['종료일'] || row['종료일'] <= row['시작일']) fail_('invalid_goal', '기간');
  if (isValidDate_(today) && row['종료일'] < today) fail_('invalid_goal', '종료일이 지남');
  ['시작체중_kg', '목표체중_kg'].forEach((k) => {
    if (row[k] === '' || row[k] < 20 || row[k] > 300) fail_('invalid_goal', k);
  });
  if (row['목표_kcal'] === '' || row['목표_kcal'] < 800 || row['목표_kcal'] > 6000) {
    fail_('invalid_goal', '목표_kcal');
  }
  ['탄수화물_g', '단백질_g', '지방_g', '당류_g'].forEach((k) => {
    if (row[k] !== '' && (row[k] < 0 || row[k] > 2000)) fail_('invalid_goal', k);
  });
  row['목표ID'] = 'G' + Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  row['상태'] = GOAL_ACTIVE;

  const t = readTab_('목표');
  t.rows.forEach((r) => {
    if (r['상태'] === GOAL_ACTIVE) writeCell_(t, r._row, '상태', GOAL_CHANGED);
  });
  appendRows_(t, [row]);
  return { ok: true, goalId: row['목표ID'] };
}

/** 종료일이 지난 진행 목표를 '완료'로 바꾸고 그 ID 목록을 돌려줌. */
function closeExpiredGoals_(today) {
  const t = readTab_('목표');
  const closed = [];
  t.rows.forEach((r) => {
    if (r['상태'] === GOAL_ACTIVE && r['종료일'] && r['종료일'] < today) {
      writeCell_(t, r._row, '상태', GOAL_DONE);
      closed.push(r['목표ID']);
    }
  });
  return closed;
}

// ---------------------------------------------------------------------------
// 시트 읽기·쓰기 도우미
// ---------------------------------------------------------------------------

/**
 * 탭 전체를 머리글 이름 기준의 객체 배열로 읽음. 시트에서 열 순서를 바꿔도 동작함.
 * 각 행에는 시트 행 번호(_row)가 붙음.
 */
function readTab_(name) {
  const sheet = getTab_(name);
  const cols = headerIndex_(sheet);
  const types = {};
  SCHEMA[name].forEach((c) => { types[c[0]] = c[1]; });
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  const rows = [];
  if (lastRow >= 2 && lastCol > 0) {
    const tz = sheet.getParent().getSpreadsheetTimeZone();
    const values = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
    values.forEach((v, i) => {
      if (v.every((x) => x === '' || x === null)) return;
      const obj = { _row: i + 2 };
      Object.keys(types).forEach((h) => {
        const idx = cols[h];
        obj[h] = idx === undefined ? fromCell_('', types[h], tz) : fromCell_(v[idx], types[h], tz);
      });
      rows.push(obj);
    });
  }
  return { name: name, sheet: sheet, cols: cols, types: types, rows: rows };
}

function fromCell_(v, type, tz) {
  if (type === 'num') {
    if (v === '' || v === null) return null;
    const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, '').trim());
    return isFinite(n) ? n : null;
  }
  if (type === 'date') return cellToDateString_(v, tz);
  if (type === 'datetime') return cellToDateTimeString_(v, tz);
  if (isDate_(v)) return Utilities.formatDate(v, tz, 'yyyy-MM-dd HH:mm');
  const s = v === null ? '' : String(v);
  return /^'[=+@]/.test(s) ? s.slice(1) : s; // cleanText_가 붙인 따옴표 제거
}

/** 앱에서 받은 값을 컬럼 종류에 맞게 검사·정리함. 모르는 숫자는 빈칸으로 둠. */
function sanitizeRow_(tab, input) {
  if (!input || typeof input !== 'object') fail_('invalid_records');
  const out = {};
  SCHEMA[tab].forEach((c) => {
    const name = c[0];
    const type = c[1];
    const v = input[name];
    if (type === 'num') {
      if (v === undefined || v === null || v === '') {
        out[name] = '';
      } else {
        const n = Number(v);
        if (typeof v === 'boolean' || !isFinite(n) || n < 0 || n > 100000) fail_('invalid_number', name);
        out[name] = Math.round(n * 100) / 100;
      }
    } else if (type === 'date') {
      if (v === undefined || v === null || v === '') {
        out[name] = '';
      } else if (isValidDate_(v)) {
        out[name] = v;
      } else {
        fail_('invalid_date', name);
      }
    } else if (type === 'datetime') {
      if (v === undefined || v === null || v === '') {
        out[name] = '';
      } else if (isValidDateTime_(v)) {
        out[name] = v;
      } else {
        fail_('invalid_date', name);
      }
    } else {
      out[name] = cleanText_(v);
    }
  });
  return out;
}

function cleanText_(v) {
  if (v === undefined || v === null) return '';
  let s = String(v).slice(0, MAX_TEXT);
  // 시트가 수식으로 해석하지 않도록 함
  if (/^[=+@]/.test(s)) s = "'" + s;
  return s;
}

/** 객체를 시트 행 배열로 바꿈. 스키마에 없는 사용자 추가 열은 기존 값을 유지함. */
function toRowArray_(t, obj, base) {
  const width = Math.max(t.sheet.getLastColumn(), 1);
  const row = base ? base.slice(0, width) : new Array(width).fill('');
  while (row.length < width) row.push('');
  Object.keys(obj).forEach((h) => {
    const idx = t.cols[h];
    if (idx !== undefined) row[idx] = obj[h];
  });
  return row;
}

function formatsFor_(t, width) {
  const f = new Array(width).fill('General');
  Object.keys(t.types).forEach((h) => {
    const idx = t.cols[h];
    if (idx !== undefined && idx < width && t.types[h] !== 'num') f[idx] = '@';
  });
  return f;
}

function appendRows_(t, objs) {
  if (!objs.length) return;
  const rows = objs.map((o) => toRowArray_(t, o));
  const width = rows[0].length;
  const start = t.sheet.getLastRow() + 1;
  const formats = rows.map(() => formatsFor_(t, width));
  t.sheet.getRange(start, 1, rows.length, width).setNumberFormats(formats).setValues(rows);
}

function writeRowAt_(t, rowNum, obj) {
  const width = Math.max(t.sheet.getLastColumn(), 1);
  const range = t.sheet.getRange(rowNum, 1, 1, width);
  const current = range.getValues()[0];
  const row = toRowArray_(t, obj, current);
  range.setNumberFormats([formatsFor_(t, width)]).setValues([row]);
}

function writeCell_(t, rowNum, header, value) {
  const idx = t.cols[header];
  if (idx === undefined) fail_('missing_column', header);
  t.sheet.getRange(rowNum, idx + 1).setValue(value);
}

function stripRow_(r) {
  const o = {};
  Object.keys(r).forEach((k) => { if (k !== '_row') o[k] = r[k]; });
  return o;
}

// ---------------------------------------------------------------------------
// 시트 준비 (편집기에서 직접 실행)
// ---------------------------------------------------------------------------

/**
 * 탭 8개와 한글 컬럼 머리글을 만듦.
 * 이미 있는 탭은 지우지 않고, 머리글 행이 비어 있을 때만 채움.
 * 날짜·ID 같은 글자 컬럼은 시트가 자동 변환하지 않도록 텍스트 서식으로 맞춤.
 */
function setupSheets() {
  const ss = openSpreadsheet_();
  const report = [];
  if (!ss.getSheetByName(BODY_TAB) && ss.getSheetByName(OLD_BODY_TAB)) {
    ss.getSheetByName(OLD_BODY_TAB).setName(BODY_TAB);
    report.push(OLD_BODY_TAB + ' 탭 이름을 ' + BODY_TAB + '(으)로 바꿈');
  }
  Object.keys(TABS).forEach((name) => {
    let sheet = ss.getSheetByName(name);
    const created = !sheet;
    if (created) sheet = ss.insertSheet(name);

    const headers = TABS[name];
    const firstRow = sheet.getLastColumn() > 0
      ? sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0]
      : [];
    const headerEmpty = firstRow.every((v) => v === '');
    if (headerEmpty) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
      sheet.setFrozenRows(1);
    } else {
      const added = addMissingHeaders_(sheet, headers);
      if (added.length) report.push(name + ': 컬럼 추가 ' + added.join(', '));
    }

    const cols = headerIndex_(sheet);
    SCHEMA[name].forEach((c) => {
      if (c[1] === 'num' || cols[c[0]] === undefined || sheet.getMaxRows() < 2) return;
      sheet.getRange(2, cols[c[0]] + 1, sheet.getMaxRows() - 1, 1).setNumberFormat('@');
    });
    report.push(name + (created ? ': 새로 만듦' : ': 이미 있음'));
  });

  // 새 시트 파일의 기본 탭(시트1/Sheet1)이 비어 있으면 정리함.
  ['시트1', 'Sheet1'].forEach((n) => {
    const s = ss.getSheetByName(n);
    if (s && s.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(s);
  });

  console.log(report.join('\n'));
  return report;
}

// ---------------------------------------------------------------------------
// 보안
// ---------------------------------------------------------------------------

function checkPassword_(given) {
  const expected = PropertiesService.getScriptProperties().getProperty('APP_PASSWORD');
  if (!expected) return { ok: false, error: 'server_not_configured' };

  const cache = CacheService.getScriptCache();
  const failed = parseInt(cache.get('failed_logins') || '0', 10);
  if (failed >= MAX_FAILED_LOGINS) return { ok: false, error: 'locked' };

  if (typeof given !== 'string' || !safeEqual_(given, expected)) {
    cache.put('failed_logins', String(failed + 1), LOCK_SECONDS);
    return { ok: false, error: 'unauthorized' };
  }
  return { ok: true };
}

/** 길이와 무관하게 끝까지 비교해 응답 시간으로 비밀번호를 추측하기 어렵게 함. */
function safeEqual_(a, b) {
  const ha = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, a, Utilities.Charset.UTF_8);
  const hb = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, b, Utilities.Charset.UTF_8);
  let diff = 0;
  for (let i = 0; i < ha.length; i++) diff |= ha[i] ^ hb[i];
  return diff === 0;
}

// ---------------------------------------------------------------------------
// 기타 도우미
// ---------------------------------------------------------------------------

function fail_(code, detail) {
  const e = new Error(code);
  e.userError = code;
  e.detail = detail;
  throw e;
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { ok: false, error: 'busy' };
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function parseBody_(e) {
  if (!e || !e.postData || typeof e.postData.contents !== 'string') return null;
  if (e.postData.contents.length > MAX_BODY_CHARS) return null;
  try {
    const body = JSON.parse(e.postData.contents);
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch (err) {
    return null;
  }
}

let SS_CACHE_ = null;
function openSpreadsheet_() {
  if (SS_CACHE_) return SS_CACHE_;
  const id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  if (!id) throw new Error('스크립트 속성 SHEET_ID가 없음');
  SS_CACHE_ = SpreadsheetApp.openById(id);
  return SS_CACHE_;
}

function getTab_(name) {
  if (name === BODY_TAB) migrateBodyTab_();
  const sheet = openSpreadsheet_().getSheetByName(name);
  if (!sheet) throw new Error('탭 없음: ' + name + ' (setupSheets를 먼저 실행)');
  return sheet;
}

/**
 * 예전 '체중' 탭을 '내 상황'으로 바꾸고 인바디 컬럼을 오른쪽에 추가함. 기존 기록은 그대로 둠.
 */
let BODY_MIGRATED_ = false;
function migrateBodyTab_() {
  if (BODY_MIGRATED_) return;
  const ss = openSpreadsheet_();
  if (!ss.getSheetByName(BODY_TAB) && ss.getSheetByName(OLD_BODY_TAB)) {
    ss.getSheetByName(OLD_BODY_TAB).setName(BODY_TAB);
  }
  const sheet = ss.getSheetByName(BODY_TAB);
  if (sheet) addMissingHeaders_(sheet, TABS[BODY_TAB]);
  BODY_MIGRATED_ = true;
}

/** 머리글 행에 없는 컬럼을 오른쪽 끝에 추가함 */
function addMissingHeaders_(sheet, headers) {
  const lastCol = sheet.getLastColumn();
  const first = lastCol > 0 ? sheet.getRange(1, 1, 1, lastCol).getValues()[0].map((h) => String(h).trim()) : [];
  if (!first.some((h) => h !== '')) return [];
  const missing = headers.filter((h) => first.indexOf(h) === -1);
  if (missing.length) {
    sheet.getRange(1, lastCol + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
  }
  return missing;
}

/** 머리글 이름 → 0부터 시작하는 열 번호. 시트에서 열 순서를 바꿔도 동작함. */
function headerIndex_(sheet) {
  const lastCol = sheet.getLastColumn();
  const map = {};
  if (lastCol === 0) return map;
  sheet.getRange(1, 1, 1, lastCol).getValues()[0].forEach((h, i) => {
    const key = String(h).trim();
    if (key !== '' && map[key] === undefined) map[key] = i;
  });
  return map;
}

function isDate_(v) {
  return Object.prototype.toString.call(v) === '[object Date]';
}

function isValidDate_(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

function isValidDateTime_(s) {
  if (typeof s !== 'string') return false;
  const m = s.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})$/);
  return !!m && isValidDate_(m[1]) && Number(m[2]) < 24 && Number(m[3]) < 60;
}

function daysBetween_(a, b) {
  return Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000);
}

function todayInSheetTz_() {
  return Utilities.formatDate(new Date(), openSpreadsheet_().getSpreadsheetTimeZone(), 'yyyy-MM-dd');
}

/** 시트에서 직접 입력해 날짜 객체가 된 셀도 YYYY-MM-DD로 맞춤. */
function cellToDateString_(v, tz) {
  if (isDate_(v)) return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  const s = String(v === null ? '' : v).trim().replace(/[./]/g, '-');
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) return '';
  return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
}

/** 일시 셀을 YYYY-MM-DD HH:mm으로 맞춤. 시간이 없으면 00:00으로 봄. */
function cellToDateTimeString_(v, tz) {
  if (isDate_(v)) return Utilities.formatDate(v, tz, 'yyyy-MM-dd HH:mm');
  const s = String(v === null ? '' : v).trim().replace(/[./]/g, '-').replace('T', ' ');
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (!m) return '';
  const p = (x) => ('0' + x).slice(-2);
  return m[1] + '-' + p(m[2]) + '-' + p(m[3]) + ' ' + p(m[4] || '0') + ':' + (m[5] || '00');
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
