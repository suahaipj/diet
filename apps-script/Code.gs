/**
 * 개인용 식단·운동 기록 앱 — 중계 코드 (Google Apps Script)
 *
 * 스크립트 속성(프로젝트 설정 > 스크립트 속성)에서 읽는 값:
 *   APP_PASSWORD : 앱 비밀번호
 *   SHEET_ID     : 기록용 구글 시트 ID
 * 이 값들은 코드와 저장소에 넣지 않음.
 */

// 지시서 5장의 탭·컬럼 이름. 번역하지 않음.
const TABS = {
  '프로필': ['항목', '값'],
  '목표': ['목표ID', '시작일', '종료일', '시작체중_kg', '목표체중_kg', '목표_kcal',
    '탄수화물_g', '단백질_g', '지방_g', '당류_g', '상태'],
  '식단': ['기록ID', '일시', '끼니', '음식명', '분량_g', '칼로리_kcal', '탄수화물_g',
    '단백질_g', '지방_g', '당류_g', '나트륨_mg', '식이섬유_g', '입력방법', '값출처',
    '출처링크', '수정여부', '사용자설명', '사진링크'],
  '영양제목록': ['제품ID', '제품명', '1회분량', '성분', '함량', '단위', '복용시간', '사용여부'],
  '영양제기록': ['기록ID', '일시', '제품ID', '수량'],
  '운동': ['기록ID', '일시', '종목', '부위', '세트', '횟수', '무게_kg', '시간_분', '거리_km', '메모'],
  '체중': ['날짜', '체중_kg'],
  '단축': ['단축ID', '이름', '단축어', '종류', '내용(JSON)', '버튼순서', '사용횟수', '마지막사용'],
};

// 날짜·ID처럼 시트가 자동 변환하면 안 되는 컬럼은 텍스트 서식으로 고정함.
const TEXT_COLUMNS = {
  '체중': ['날짜'],
};

// 비밀번호를 연속으로 틀리면 잠시 모든 요청을 막음.
const MAX_FAILED_LOGINS = 10;
const LOCK_SECONDS = 600;

// 요청 본문 최대 길이. 사진 base64를 받을 수 있도록 넉넉히 둠.
const MAX_BODY_CHARS = 15 * 1024 * 1024;

// ---------------------------------------------------------------------------
// 진입점
// ---------------------------------------------------------------------------

function doPost(e) {
  try {
    return json_(handleRequest_(e));
  } catch (err) {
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
    case 'uploadTest':
      // 단축어 공유 시험용. 받은 이미지(base64) 크기만 돌려주고 저장하지 않음.
      return { ok: true, receivedChars: typeof req.image === 'string' ? req.image.length : 0 };
    default:
      return { ok: false, error: 'unknown_action' };
  }
}

// ---------------------------------------------------------------------------
// 요청 처리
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

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { ok: false, error: 'busy' };
  try {
    const sheet = getTab_('체중');
    const cols = headerIndex_(sheet);
    const dateCol = cols['날짜'];
    const weightCol = cols['체중_kg'];
    if (dateCol === undefined || weightCol === undefined) {
      return { ok: false, error: 'missing_column' };
    }

    const lastRow = sheet.getLastRow();
    if (lastRow >= 2) {
      const tz = sheet.getParent().getSpreadsheetTimeZone();
      const dates = sheet.getRange(2, dateCol + 1, lastRow - 1, 1).getValues();
      for (let i = 0; i < dates.length; i++) {
        if (cellToDateString_(dates[i][0], tz) === date) {
          sheet.getRange(i + 2, weightCol + 1).setValue(value);
          return { ok: true, updated: true, date: date, weight: value };
        }
      }
    }

    const row = new Array(sheet.getLastColumn()).fill('');
    row[dateCol] = date;
    row[weightCol] = value;
    sheet.getRange(lastRow + 1, 1, 1, row.length)
      .setNumberFormats([row.map((_, i) => (i === dateCol ? '@' : 'General'))])
      .setValues([row]);
    return { ok: true, updated: false, date: date, weight: value };
  } finally {
    lock.releaseLock();
  }
}

/** 최근 체중 기록을 날짜 내림차순으로 돌려줌. 시트에서 직접 고친 값도 그대로 읽음. */
function listWeights_(limit) {
  const n = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 100);
  const sheet = getTab_('체중');
  const cols = headerIndex_(sheet);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return { ok: true, items: [] };

  const tz = sheet.getParent().getSpreadsheetTimeZone();
  const values = sheet.getRange(2, 1, lastRow - 1, sheet.getLastColumn()).getValues();
  const items = values
    .map((r) => ({
      date: cellToDateString_(r[cols['날짜']], tz),
      weight: r[cols['체중_kg']] === '' ? null : Number(r[cols['체중_kg']]),
    }))
    .filter((it) => it.date)
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .slice(0, n);
  return { ok: true, items: items };
}

// ---------------------------------------------------------------------------
// 시트 준비 (편집기에서 직접 1회 실행)
// ---------------------------------------------------------------------------

/**
 * 탭 8개와 한글 컬럼 머리글을 만듦.
 * 이미 있는 탭은 지우지 않고, 머리글 행이 비어 있을 때만 채움.
 */
function setupSheets() {
  const ss = openSpreadsheet_();
  const report = [];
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
      const missing = headers.filter((h) => firstRow.indexOf(h) === -1);
      if (missing.length) report.push(name + ': 없는 컬럼 ' + missing.join(', '));
    }

    (TEXT_COLUMNS[name] || []).forEach((col) => {
      const idx = headers.indexOf(col);
      if (idx >= 0) sheet.getRange(2, idx + 1, sheet.getMaxRows() - 1, 1).setNumberFormat('@');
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
// 도우미
// ---------------------------------------------------------------------------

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

function openSpreadsheet_() {
  const id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  if (!id) throw new Error('스크립트 속성 SHEET_ID가 없음');
  return SpreadsheetApp.openById(id);
}

function getTab_(name) {
  const sheet = openSpreadsheet_().getSheetByName(name);
  if (!sheet) throw new Error('탭 없음: ' + name + ' (setupSheets를 먼저 실행)');
  return sheet;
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

function isValidDate_(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

/** 시트에서 직접 입력해 날짜 객체가 된 셀도 YYYY-MM-DD로 맞춤. */
function cellToDateString_(v, tz) {
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  const s = String(v).trim().replace(/[./]/g, '-');
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) return '';
  return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
