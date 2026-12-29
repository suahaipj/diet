// Apps Script 호출. 주소와 비밀번호는 이 기기의 localStorage에만 보관함.

const STORE_KEY = 'diet-app-settings';

const ERROR_TEXT = {
  unauthorized: '비밀번호가 틀림',
  locked: '비밀번호를 여러 번 틀려 10분간 잠김',
  server_not_configured: '스크립트 속성 APP_PASSWORD가 설정되지 않음',
  invalid_date: '날짜 형식이 맞지 않음',
  invalid_weight: '체중은 20~300kg 사이 숫자여야 함',
  invalid_number: '숫자 칸에 맞지 않는 값이 있음',
  invalid_records: '필수 칸이 비어 있음',
  invalid_goal: '목표 값이 맞지 않음',
  invalid_product: '제품 정보가 맞지 않음',
  invalid_profile: '프로필 값이 맞지 않음',
  invalid_body: '인바디 값이 맞지 않음',
  invalid_range: '조회 기간이 맞지 않음',
  missing_column: '시트의 컬럼 이름이 다름',
  busy: '서버가 바쁨. 잠시 후 다시 시도',
  bad_request: '요청 형식 오류',
  unknown_action: '서버 코드가 옛 버전임. Apps Script를 새 버전으로 배포',
  server_error: '서버 오류 (Apps Script 실행 기록 확인)',
  network: '연결 실패. 인터넷 연결을 확인',
  bad_response: '응답을 읽지 못함. 웹앱 주소와 접근 권한 확인',
  no_settings: '연결 설정을 먼저 저장',
  ai_not_configured: 'AI 키가 없음. 스크립트 속성 GEMINI_API_KEY 확인',
  ai_limit: '오늘 AI 사용 한도를 다 씀. 내일 다시 하거나 직접 입력',
  ai_busy: 'AI가 바쁘거나 무료 한도를 넘음. 잠시 후 다시 시도',
  ai_failed: 'AI 호출 실패',
  ai_bad_json: 'AI 답을 읽지 못함. 다시 보내거나 직접 입력',
  invalid_meal_input: '사진이나 설명이 필요함',
  invalid_query: '검색어를 1~50자로 입력',
  fooddb_not_configured: '식약처 DB 키가 없음. 스크립트 속성 FOODDB_KEY 확인',
  fooddb_failed: '식약처 DB를 읽지 못함. 잠시 후 다시 시도',
};

export function errorText(r) {
  const code = typeof r === 'string' ? r : r && r.error;
  const base = ERROR_TEXT[code] || '오류: ' + code;
  return r && r.detail ? `${base} (${r.detail})` : base;
}

export function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    return s && s.url && s.password ? s : null;
  } catch (e) {
    return null;
  }
}

export function saveSettings(url, password) {
  localStorage.setItem(STORE_KEY, JSON.stringify({ url, password }));
}

export function clearSettings() {
  localStorage.removeItem(STORE_KEY);
}

/** iPhone이 저장 공간을 비우지 않도록 오래 보관을 요청함 (지원하는 브라우저만) */
export async function requestPersist() {
  try {
    if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) {
      await navigator.storage.persist();
    }
  } catch (e) { /* 지원 안 함 */ }
}

// 설정 링크: 주소#url=... 로 열면 주소 칸을 채움. 비밀번호는 넣지 않음.
// 주소는 링크에만 있고 저장소에는 들어가지 않음.
const LINK_KEY = 'diet-app-link-url';
export function readSetupLink() {
  const m = location.hash.match(/^#url=(.+)$/);
  if (!m) return;
  try {
    const url = decodeURIComponent(m[1]);
    if (isValidUrl(url)) sessionStorage.setItem(LINK_KEY, url);
  } catch (e) { /* 잘못된 링크 */ }
  history.replaceState(null, '', location.pathname + location.search);
}
export function linkedUrl() {
  try { return sessionStorage.getItem(LINK_KEY) || ''; } catch (e) { return ''; }
}
export function setupLinkFor(url) {
  return `${location.origin}${location.pathname}#url=${encodeURIComponent(url)}`;
}

export function isValidUrl(s) {
  try {
    const u = new URL(s);
    // 로컬 점검용 모의 서버만 http 허용
    return u.protocol === 'https:' ||
      (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname));
  } catch (e) {
    return false;
  }
}

/** Content-Type을 text/plain으로 보내 CORS 사전 요청(preflight)을 피함. */
export async function callApi(action, payload = {}, settings = loadSettings()) {
  if (!settings) return { ok: false, error: 'no_settings' };
  let res;
  try {
    res = await fetch(settings.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...payload, action, password: settings.password }),
      redirect: 'follow',
      cache: 'no-store',
    });
  } catch (e) {
    return { ok: false, error: 'network' };
  }
  try {
    return await res.json();
  } catch (e) {
    return { ok: false, error: 'bad_response' };
  }
}
