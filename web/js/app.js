// 시작점: 연결 확인, 데이터 불러오기, 탭 전환, 기록(+) 버튼.
import { loadSettings, requestPersist, readSetupLink } from './api.js';
import { errorText } from './api.js';
import { localDateString, addDays } from './calc.js';
import { $, $$, openSheet, toast } from './ui.js';
import * as store from './store.js';
import {
  renderToday, bindToday, renderRecords, bindRecords, currentRecordsDate, prepareRecords, resetRecords,
  renderGoal, bindGoal,
} from './views.js';
import {
  openMealForm, openExerciseForm, openWeightForm, openGoalForm, openBodyForm,
  settingsFormHtml, bindSettingsForm, openSettingsSheet,
} from './forms.js';
import { renderCoach, pickCoachPhoto, scrollCoachToEnd } from './coach.js';

const VIEWS = {
  today: { el: () => $('#view-today'), render: renderToday },
  records: { el: () => $('#view-records'), render: renderRecords },
  coach: { el: () => $('#view-coach'), render: renderCoach },
  goal: { el: () => $('#view-goal'), render: renderGoal },
};

let current = 'today';
let loadedDay = null;
let hiddenAt = 0;

function render() {
  if (!store.state.ready) return;
  const v = VIEWS[current];
  const el = v.el();
  // 입력 중인 칸은 다시 그려도 쓰던 내용과 커서를 지킴 (메모·체중 등)
  const a = document.activeElement;
  const keep = a && a.id && el.contains(a) && /^(TEXTAREA|INPUT)$/.test(a.tagName)
    ? { id: a.id, value: a.value, start: a.selectionStart, end: a.selectionEnd } : null;
  v.render(el);
  if (keep) {
    const b = document.getElementById(keep.id);
    if (b) {
      b.value = keep.value;
      b.focus();
      try { b.setSelectionRange(keep.start, keep.end); } catch (e) { /* 날짜·숫자 칸 */ }
    }
  }
}

function show(name) {
  if (name === 'records' && current !== 'records') resetRecords();
  current = name;
  $$('.view').forEach((el) => { el.hidden = el.id !== `view-${name}`; });
  $$('.tabbar [data-tab]').forEach((b) => {
    const on = b.dataset.tab === name;
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  render();
  if (name === 'coach') scrollCoachToEnd(); else window.scrollTo(0, 0);
  if (name === 'records' && store.state.ready) prepareRecords(render);
}

async function loadAll() {
  const today = localDateString();
  // 저장해 둔 화면이 있으면 그걸 먼저 보여 주고, 시트 내용은 뒤에서 받아 바꿈
  const shown = store.state.ready;
  if (!shown) $('#loading').hidden = false;
  const r = await store.load(addDays(today, -6), today);
  $('#loading').hidden = true;
  if (!r.ok && shown) {
    toast(`시트에서 새로 못 받음: ${errorText(r)}`, 'error');
    return;
  }
  if (!r.ok) {
    $('#load-error').hidden = false;
    $('#load-error-text').textContent = errorText(r);
    return;
  }
  $('#load-error').hidden = true;
  loadedDay = today;

  // 완료 기준: 종료일이 지난 목표는 서버가 닫고, 결과 요약과 새 목표 설정을 바로 엶
  if (store.state.closedGoalIds.length) {
    const ids = store.state.closedGoalIds;
    const closed = store.state.goals.find((g) => g['목표ID'] === ids[ids.length - 1]);
    if (closed) openGoalForm({ closedGoal: closed });
  } else if (!store.state.goals.length) {
    openGoalForm(); // 첫 실행
  }
}

function startApp() {
  $('#onboarding').hidden = true;
  $('#app').hidden = false;
  store.restoreSnapshot();
  show(current);
  loadAll();
  store.flush();
}

function openAddMenu() {
  openSheet('기록하기', `<div class="add-grid">
      <button type="button" class="add-btn wide" data-add="chat"><span aria-hidden="true">📷</span>사진 찍어 코치에게 보내기</button>
      <button type="button" class="add-btn" data-add="meal"><span aria-hidden="true">🍚</span>식단</button>
      <button type="button" class="add-btn" data-add="exercise"><span aria-hidden="true">🏃</span>운동</button>
      <button type="button" class="add-btn" data-add="weight"><span aria-hidden="true">⚖️</span>체중</button>
      <button type="button" class="add-btn" data-add="supps"><span aria-hidden="true">💊</span>영양제 체크</button>
      <button type="button" class="add-btn" data-add="inbody"><span aria-hidden="true">📊</span>인바디</button>
    </div>
    <p class="hint">말로 남기려면 코치 탭에서 보내면 됨. 식단 버튼은 영양값을 직접 넣는 양식임</p>`, (sheet, close) => {
    sheet.addEventListener('click', (e) => {
      const b = e.target.closest('[data-add]');
      if (!b) return;
      close();
      const date = current === 'records' ? currentRecordsDate() : localDateString();
      if (b.dataset.add === 'chat') { show('coach'); pickCoachPhoto(); }
      if (b.dataset.add === 'meal') openMealForm({ date });
      if (b.dataset.add === 'exercise') openExerciseForm({ date });
      if (b.dataset.add === 'weight') openWeightForm(date);
      if (b.dataset.add === 'supps') show('today');
      if (b.dataset.add === 'inbody') openBodyForm(date);
    });
  });
}

function init() {
  readSetupLink();
  requestPersist();
  store.onChange(render);
  store.setNotifier((r, op) => toast(`시트 저장 실패로 되돌림: ${errorText(r)}`, 'error'));
  bindToday($('#view-today'));
  bindRecords($('#view-records'), render);
  bindGoal($('#view-goal'), { openSettings: () => openSettingsSheet(loadAll) });

  $('.tabbar').addEventListener('click', (e) => {
    const t = e.target.closest('[data-tab]');
    if (t) show(t.dataset.tab);
    if (e.target.closest('[data-add-menu]')) openAddMenu();
  });
  $('#retry').addEventListener('click', loadAll);
  $('#open-settings').addEventListener('click', () => openSettingsSheet(loadAll));

  // 앱을 다시 열었을 때 날짜가 바뀌었거나 오래 지났으면 새로 불러옴 (시트에서 고친 값 반영)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (!loadSettings()) return;
    if (loadedDay !== localDateString() || Date.now() - hiddenAt > 5 * 60 * 1000) loadAll();
  });

  if (loadSettings()) {
    startApp();
  } else {
    const box = $('#onboarding');
    box.hidden = false;
    box.querySelector('.card').innerHTML = `<h2>연결 설정</h2>${settingsFormHtml()}`;
    bindSettingsForm(box.querySelector('form'), () => setTimeout(startApp, 400));
  }
}

window.addEventListener('error', (e) => toast('화면 오류: ' + e.message, 'error'));
init();
