/**
 * 개인용 식단·운동 기록 앱 — 중계 코드 (Google Apps Script)
 *
 * 스크립트 속성(프로젝트 설정 > 스크립트 속성)에서 읽는 값:
 *   APP_PASSWORD : 앱 비밀번호
 *   SHEET_ID     : 기록용 구글 시트 ID
 *   PERIOD_SHEET_ID : (선택) 생리 트래커 시트 ID, 읽기만 함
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

  const items = ai.items.slice(0, 30).map((it) => {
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
  // 이전 카드를 함께 보냈는데 AI가 다른 때 먹은 새 식사로 보면 newMeal=true (화면이 새 카드를 만듦)
  const newMeal = previous.length ? ai.newMeal === true : true;
  return { ok: true, items: items, summary: String(ai.summary || '').slice(0, 300), question: String(ai.question || '').slice(0, 300), when: cleanWhen_(ai.when), newMeal: newMeal, dbReady: !!foodDbKey_() };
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

/* ============================== 생리 트래커 (읽기 전용) ==============================
 * 사용자가 따로 쓰는 '생리 주기 트래커' 스프레드시트를 읽기만 함. 그 파일에는 쓰지 않음.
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
