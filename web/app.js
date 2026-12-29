'use strict';

// 주소와 비밀번호는 이 기기의 localStorage에만 보관함. 코드에는 넣지 않음.
const STORE_KEY = 'diet-app-settings';

const ERROR_TEXT = {
  unauthorized: '비밀번호가 틀림',
  locked: '비밀번호를 여러 번 틀려 10분간 잠김',
  server_not_configured: '스크립트 속성 APP_PASSWORD가 설정되지 않음',
  invalid_date: '날짜 형식이 맞지 않음',
  invalid_weight: '체중은 20~300kg 사이 숫자여야 함',
  missing_column: '체중 탭의 컬럼 이름이 다름',
  busy: '서버가 바쁨. 잠시 후 다시 시도',
  bad_request: '요청 형식 오류',
  unknown_action: '알 수 없는 요청',
  server_error: '서버 오류 (Apps Script 실행 기록 확인)',
  network: '연결 실패. 주소와 인터넷 연결을 확인',
  bad_response: '응답을 읽지 못함. 웹앱 접근 권한이 "모든 사용자"인지 확인',
  no_settings: '연결 설정을 먼저 저장',
};

const $ = (id) => document.getElementById(id);

function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    return s && s.url && s.password ? s : null;
  } catch (e) {
    return null;
  }
}

function saveSettings(url, password) {
  localStorage.setItem(STORE_KEY, JSON.stringify({ url, password }));
}

/**
 * Apps Script 호출.
 * Content-Type을 text/plain으로 보내 CORS 사전 요청(preflight)을 피함.
 */
async function callApi(action, payload = {}, settings = loadSettings()) {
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

function errorText(code) {
  return ERROR_TEXT[code] || '오류: ' + code;
}

function setStatus(el, text, kind) {
  el.textContent = text;
  el.className = 'status' + (kind ? ' ' + kind : '');
}

function todayLocal() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function isValidUrl(s) {
  try {
    const u = new URL(s);
    // 로컬 점검용 모의 서버만 http 허용
    return u.protocol === 'https:' ||
      (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname));
  } catch (e) {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 화면 전환
// ---------------------------------------------------------------------------

function showView(name) {
  $('weight-view').hidden = name !== 'weight';
  $('settings-view').hidden = name !== 'settings';
  $('toggle-settings').textContent = name === 'settings' ? '체중 기록으로' : '연결 설정';
  // 설정이 없으면 체중 화면으로 갈 수 없으므로 버튼을 숨김
  $('toggle-settings').hidden = name === 'settings' && !loadSettings();
  if (name === 'weight') refreshWeights();
}

$('toggle-settings').addEventListener('click', () => {
  if ($('settings-view').hidden) {
    showView('settings');
  } else if (loadSettings()) {
    showView('weight');
  }
});

// ---------------------------------------------------------------------------
// 연결 설정
// ---------------------------------------------------------------------------

$('settings-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const url = $('api-url').value.trim();
  const password = $('api-password').value;
  const status = $('settings-status');
  if (!isValidUrl(url)) {
    setStatus(status, 'https 주소를 입력', 'error');
    return;
  }
  const btn = ev.submitter || ev.target.querySelector('button[type=submit]');
  btn.disabled = true;
  setStatus(status, '연결 확인 중…');
  const r = await callApi('ping', {}, { url, password });
  btn.disabled = false;
  if (r.ok) {
    saveSettings(url, password);
    setStatus(status, '연결됨. 설정을 저장함', 'ok');
    setTimeout(() => showView('weight'), 600);
  } else {
    setStatus(status, errorText(r.error) + ' (저장하지 않음)', 'error');
  }
});

$('ping-btn').addEventListener('click', async (ev) => {
  const status = $('ping-status');
  if (!loadSettings()) {
    setStatus(status, errorText('no_settings'), 'error');
    return;
  }
  ev.target.disabled = true;
  const times = [];
  for (let i = 0; i < 5; i++) {
    setStatus(status, `측정 중… ${i + 1}/5`);
    const t0 = performance.now();
    const r = await callApi('ping');
    const ms = Math.round(performance.now() - t0);
    if (!r.ok) {
      setStatus(status, errorText(r.error), 'error');
      ev.target.disabled = false;
      return;
    }
    times.push(ms);
  }
  ev.target.disabled = false;
  const sorted = [...times].sort((a, b) => a - b);
  setStatus(status,
    `각 회: ${times.join(', ')} ms\n` +
    `최소 ${sorted[0]} · 중앙값 ${sorted[2]} · 최대 ${sorted[4]} ms`, 'ok');
});

$('forget-btn').addEventListener('click', () => {
  if (!confirm('이 기기에 저장된 주소와 비밀번호를 지울까요?')) return;
  localStorage.removeItem(STORE_KEY);
  $('api-url').value = '';
  $('api-password').value = '';
  setStatus($('settings-status'), '지움');
  setStatus($('ping-status'), '');
});

// ---------------------------------------------------------------------------
// 체중 기록
// ---------------------------------------------------------------------------

$('weight-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const status = $('weight-status');
  const date = $('weight-date').value;
  const weight = Number($('weight-kg').value);
  const btn = ev.submitter || ev.target.querySelector('button[type=submit]');
  btn.disabled = true;
  setStatus(status, '저장 중…');
  const r = await callApi('addWeight', { date, weight });
  btn.disabled = false;
  if (r.ok) {
    setStatus(status, `${r.date} ${r.weight}kg ${r.updated ? '수정함' : '저장함'}`, 'ok');
    $('weight-kg').value = '';
    refreshWeights();
  } else {
    setStatus(status, errorText(r.error), 'error');
  }
});

async function refreshWeights() {
  const list = $('weight-list');
  const r = await callApi('listWeights', { limit: 7 });
  list.replaceChildren();
  if (!r.ok) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = errorText(r.error);
    list.append(li);
    return;
  }
  if (!r.items.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = '기록 없음';
    list.append(li);
    return;
  }
  r.items.forEach((it) => {
    const li = document.createElement('li');
    const d = document.createElement('span');
    const w = document.createElement('span');
    d.textContent = it.date;
    w.textContent = it.weight === null ? '—' : `${it.weight} kg`;
    li.append(d, w);
    list.append(li);
  });
}

// ---------------------------------------------------------------------------
// 시작
// ---------------------------------------------------------------------------

(function init() {
  $('weight-date').value = todayLocal();
  const s = loadSettings();
  if (s) {
    $('api-url').value = s.url;
    showView('weight');
  } else {
    showView('settings');
  }
})();
