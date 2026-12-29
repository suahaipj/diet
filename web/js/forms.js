// 직접 입력 양식: 식단, 운동, 영양제 제품, 목표(+프로필), 연결 설정.
// 직접 입력은 저장 버튼을 누르면 바로 저장함 (저장 전 확인은 사진·채팅 기록에만 적용).
import {
  MEALS, NUTRIENTS, ACTIVITY_LEVELS, mealForTime, localTimeString, localDateString,
  addDays, computeGoal, toNum, latestInbody, EXERCISE_PRESETS, estimateBurn, weightOn, realDateFor, workDayOf,
} from './calc.js';
import { esc, openSheet, toast, formValues, busy, fmt, $ } from './ui.js';
import * as store from './store.js';
import { clearMealChat } from './mealchat.js';
import { callApi, errorText, loadSettings, saveSettings, clearSettings, isValidUrl, linkedUrl, setupLinkFor } from './api.js';

export const BODY_PARTS = ['가슴', '등', '어깨', '팔', '하체', '코어', '전신', '유산소', '기타'];
const SUPP_TIMES = ['아침', '점심', '저녁', '자기 전', '아무 때나'];

const numOrBlank = (v) => (v === '' || v === undefined || v === null ? '' : Number(v));
const val = (v) => (v === null || v === undefined ? '' : esc(v));

function numField(name, label, value, opts = {}) {
  return `<label class="field">${esc(label)}
    <input name="${esc(name)}" type="number" inputmode="decimal" step="any" min="0"
      value="${val(value)}" ${opts.placeholder ? `placeholder="${esc(opts.placeholder)}"` : ''}></label>`;
}

function dateTimeFields(date, time) {
  return `<div class="row2">
    <label class="field">날짜<input name="_date" type="date" required value="${esc(date)}"></label>
    <label class="field">시간<input name="_time" type="time" required value="${esc(time)}"></label>
  </div>`;
}

function splitDateTime(existing, date) {
  if (existing && existing['일시']) return [existing['일시'].slice(0, 10), existing['일시'].slice(11, 16)];
  // date는 하루(날짜 키). 야간 모드면 낮 12시 전 시각은 실제로 다음 날임
  const tm = localTimeString();
  return [realDateFor(date || localDateString(), tm), tm];
}

function actions(existing) {
  return `<div class="form-actions">
    ${existing ? '<button type="button" class="btn danger" data-delete>삭제</button>' : ''}
    <button type="submit" class="btn primary">저장</button>
  </div>`;
}

async function confirmDelete(btn, fn, close) {
  if (!confirm('이 기록을 지울까요? 시트에서도 지워짐')) return;
  const r = await busy(btn, fn);
  if (r.ok) { toast('지움'); close(); } else toast(errorText(r), 'error');
}

// ---------------------------------------------------------------- 식단

export function openMealForm({ date, existing } = {}) {
  const [d, tm] = splitDateTime(existing, date);
  const e = existing || {};
  const meal = e['끼니'] || mealForTime(tm);
  const freq = existing ? [] : store.state.frequentFoods.slice(0, 20);
  // 저장·삭제를 맨 위에 둠: 아래로 내리지 않아도 저장 (사용자 요청)
  const body = `<form class="form" novalidate>
    ${actions(existing)}
    ${existing ? '' : `<div class="food-search">
      <div class="inline-form">
        <input type="search" data-fq placeholder="음식 검색 (식약처 DB)" maxlength="50" enterkeyhint="search" aria-label="음식 검색">
        <button type="button" class="btn small" data-fsearch>검색</button>
      </div>
      <div data-fresults></div>
      ${freq.length ? `<div class="presets" role="group" aria-label="자주 먹은 음식">
        ${freq.map((f, i) => `<button type="button" class="chip-btn" data-freq="${i}">${esc(f.name)} <small class="muted">×${f.count}</small></button>`).join('')}
      </div>` : ''}
    </div>`}
    <label class="field">음식명<input name="음식명" required maxlength="100" value="${val(e['음식명'])}" placeholder="예: 김치찌개"></label>
    <div class="seg" role="radiogroup" aria-label="끼니">
      ${MEALS.map((m) => `<label><input type="radio" name="끼니" value="${m}" ${m === meal ? 'checked' : ''}><span>${m}</span></label>`).join('')}
    </div>
    ${dateTimeFields(d, tm)}
    ${numField('분량_g', '분량 (g)', e['분량_g'])}
    <div class="presets" data-portions hidden role="group" aria-label="인분">
      ${[0.5, 1, 1.5, 2].map((p) => `<button type="button" class="chip-btn" data-portion="${p}">${p}인분</button>`).join('')}
    </div>
    <p class="hint" data-picked></p>
    <p class="hint">모르는 값은 비워 두면 됨. 0으로 채우지 않음</p>
    <div class="grid2">
      ${NUTRIENTS.map((n) => numField(n.key, `${n.name} (${n.unit})`, e[n.key])).join('')}
    </div>
    <label class="field">메모<input name="사용자설명" maxlength="200" value="${val(e['사용자설명'])}"></label>
    
  </form>`;
  openSheet(existing ? '식단 수정' : '식단 추가', body, (sheet, close) => {
    const form = $('form', sheet);
    // 검색·자주 먹은 음식에서 고른 값: 100g당 값이 있으면 분량을 바꿀 때 영양값을 비례 계산함
    let picked = null; // { per100|null, baseGrams, source }
    // 고치는 기록도 분량이 있으면 그 값으로 100g당을 구해 둠: 분량을 바꾸면 영양값이 비례해서 바뀜
    const g0 = Number(e['분량_g']);
    if (existing && g0 > 0) {
      const per100 = {};
      NUTRIENTS.forEach((n) => {
        const v = e[n.key];
        per100[n.key] = v === '' || v === null || v === undefined || !isFinite(Number(v)) ? '' : (Number(v) * 100) / g0;
      });
      picked = { per100, baseGrams: g0, source: e['값출처'] || '직접입력' };
    }
    let edited = false;
    const gramsEl = form.elements['분량_g'];
    const fillNutrients = () => {
      if (!picked || !picked.per100) return;
      const g = Number(gramsEl.value);
      NUTRIENTS.forEach((n) => {
        const v = picked.per100[n.key];
        form.elements[n.key].value = v === '' || v === null || v === undefined || !(g > 0) ? ''
          : String(n.key === '칼로리_kcal' || n.key === '나트륨_mg' ? Math.round((v * g) / 100) : Math.round((v * g) / 10) / 10);
      });
      edited = false;
      markPortion();
    };
    const markPortion = () => {
      const box = $('[data-portions]', sheet);
      box.hidden = !(picked && picked.per100 && picked.baseGrams);
      box.querySelectorAll('[data-portion]').forEach((b) => {
        b.classList.toggle('on', !!picked && Number(gramsEl.value) === Math.round(picked.baseGrams * Number(b.dataset.portion) * 10) / 10);
      });
    };
    const pick = (p) => {
      picked = p;
      form.elements['음식명'].value = p.name;
      gramsEl.value = p.grams === '' || p.grams === undefined ? '' : String(p.grams);
      if (p.per100) fillNutrients();
      else NUTRIENTS.forEach((n) => { form.elements[n.key].value = p.values && p.values[n.key] !== '' ? String(p.values[n.key]) : ''; });
      $('[data-picked]', sheet).textContent = p.note;
      markPortion();
      const res = $('[data-fresults]', sheet);
      if (res) res.innerHTML = '';
    };
    let results = [];
    const runSearch = async (btn) => {
      const q = $('[data-fq]', sheet).value.trim();
      if (!q) return;
      const box = $('[data-fresults]', sheet);
      box.innerHTML = '<p class="hint">찾는 중…</p>';
      const r = await busy(btn, () => callApi('searchFood', { q }));
      if (!r.ok) { box.innerHTML = `<p class="hint err">${esc(errorText(r))}</p>`; return; }
      results = r.items;
      box.innerHTML = results.length ? `<ul class="food-results">${results.map((x, i) => `<li><button type="button" data-fpick="${i}">
          <span>${esc(x.name.replace(/^[^_]*_/, ''))}${x.maker ? ` <small class="muted">${esc(x.maker)}</small>` : ''}</span>
          <small class="muted">${x.per100['칼로리_kcal'] === '' ? '' : `${fmt(x.per100['칼로리_kcal'])} kcal/100g`}</small>
        </button></li>`).join('')}</ul>` : '<p class="hint">결과 없음. 이름을 짧게 바꿔 보거나 직접 입력</p>';
    };
    const fs = $('[data-fsearch]', sheet);
    if (fs) {
      fs.addEventListener('click', () => runSearch(fs));
      $('[data-fq]', sheet).addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); runSearch(fs); } });
    }
    sheet.addEventListener('click', (ev) => {
      const fp = ev.target.closest('[data-fpick]');
      if (fp) {
        const x = results[Number(fp.dataset.fpick)];
        const grams = x.serving || 100;
        pick({ name: x.name.replace(/^[^_]*_/, ''), grams, baseGrams: grams, per100: x.per100, source: '식약처DB',
          note: `식약처 DB: ${x.name}${x.maker ? ` (${x.maker})` : ''} · ${x.serving ? `1회 제공량 ${fmt(x.serving)}g` : '100g 기준'}` });
        return;
      }
      const fq = ev.target.closest('[data-freq]');
      if (fq) {
        const f = freq[Number(fq.dataset.freq)];
        pick({ name: f.name, grams: f.grams, baseGrams: f.grams, per100: f.per100, values: f.values, source: f.source || '직접입력',
          note: `지난 기록에서 가져옴 (${f.count}번 먹음)${f.per100 ? '' : ' · 분량이 없던 기록이라 비례 계산 안 함'}` });
        return;
      }
      const pb = ev.target.closest('[data-portion]');
      if (pb && picked && picked.per100 && picked.baseGrams) {
        gramsEl.value = String(Math.round(picked.baseGrams * Number(pb.dataset.portion) * 10) / 10);
        fillNutrients();
      }
    });
    gramsEl.addEventListener('input', () => { fillNutrients(); markPortion(); });
    markPortion(); // 고치는 기록이면 인분 버튼을 바로 보여 줌
    NUTRIENTS.forEach((n) => form.elements[n.key].addEventListener('input', () => { edited = true; }));
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const v = formValues(form);
      if (!v['음식명']) { toast('음식명을 입력', 'error'); return; }
      const rec = {
        '기록ID': e['기록ID'] || store.newId('M'),
        '일시': `${v._date} ${v._time}`,
        '끼니': v['끼니'] || meal,
        '음식명': v['음식명'],
        '분량_g': numOrBlank(v['분량_g']),
        '입력방법': e['입력방법'] || '직접입력',
        '값출처': e['값출처'] || (picked ? picked.source : '직접입력'),
        '출처링크': e['출처링크'] || '',
        '수정여부': existing || edited ? 'Y' : '',
        '사용자설명': v['사용자설명'],
        '사진링크': e['사진링크'] || '',
      };
      NUTRIENTS.forEach((n) => { rec[n.key] = numOrBlank(v[n.key]); });
      const r = await busy(ev.submitter, () => store.saveRecord('식단', rec));
      if (r.ok) { toast(existing ? '고침' : '저장함'); close(); } else toast(errorText(r), 'error');
    });
    const del = $('[data-delete]', sheet);
    if (del) del.addEventListener('click', () => confirmDelete(del, () => store.deleteRecord('식단', e['기록ID']), close));
  });
}

// ---------------------------------------------------------------- 운동

export function openExerciseForm({ date, existing, preset } = {}) {
  const [d, tm] = splitDateTime(existing, date);
  const e = existing || preset || {};
  const body = `<form class="form" novalidate>
    ${existing ? '' : `<div class="presets" role="group" aria-label="자주 하는 운동">
      ${EXERCISE_PRESETS.map((p, i) => `<button type="button" class="chip-btn" data-preset="${i}">${esc(p.name)}</button>`).join('')}
    </div>`}
    <label class="field">종목<input name="종목" required maxlength="60" value="${val(e['종목'])}" placeholder="위에서 고르거나 직접 입력"></label>
    <label class="field">부위<select name="부위">
      <option value="">선택 안 함</option>
      ${BODY_PARTS.map((p) => `<option ${p === e['부위'] ? 'selected' : ''}>${p}</option>`).join('')}
    </select></label>
    ${dateTimeFields(d, tm)}
    <p class="hint">근력은 세트·횟수·무게, 유산소는 시간·거리를 넣음</p>
    <div class="grid3">
      ${numField('세트', '세트', e['세트'])}
      ${numField('횟수', '횟수', e['횟수'])}
      ${numField('무게_kg', '무게 (kg)', e['무게_kg'])}
    </div>
    <div class="grid2">
      ${numField('시간_분', '시간 (분)', e['시간_분'])}
      ${numField('거리_km', '거리 (km)', e['거리_km'])}
    </div>
    <label class="field">메모<input name="메모" maxlength="200" value="${val(e['메모'])}"></label>
    <p class="hint" data-burn></p>
    ${actions(existing)}
  </form>`;
  openSheet(existing ? '운동 수정' : '운동 추가', body, (sheet, close) => {
    const form = $('form', sheet);
    const burnEl = $('[data-burn]', sheet);
    const updateBurn = () => {
      const v = formValues(form);
      const w = weightOn(store.state.weights, v._date ? workDayOf(`${v._date} ${v._time || '12:00'}`) : localDateString());
      const kcal = estimateBurn(v, w);
      burnEl.textContent = kcal !== null
        ? `소모 칼로리 약 ${kcal}kcal (추정 · 체중 ${w}kg 기준)`
        : (w ? '시간이나 세트를 넣으면 소모 칼로리를 추정함' : '체중 기록이 있으면 소모 칼로리를 추정함');
    };
    form.addEventListener('input', updateBurn);
    form.addEventListener('change', updateBurn);
    sheet.addEventListener('click', (ev) => {
      const pb = ev.target.closest('[data-preset]');
      if (!pb) return;
      const p = EXERCISE_PRESETS[Number(pb.dataset.preset)];
      form.elements['종목'].value = p.name;
      form.elements['부위'].value = p.part;
      ['세트', '횟수', '무게_kg', '시간_분', '거리_km'].forEach((k) => {
        form.elements[k].value = p.defaults[k] !== undefined ? p.defaults[k] : '';
      });
      sheet.querySelectorAll('[data-preset]').forEach((b) => b.classList.toggle('on', b === pb));
      updateBurn();
    });
    updateBurn();
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const v = formValues(form);
      if (!v['종목']) { toast('종목을 입력', 'error'); return; }
      const rec = {
        '기록ID': (existing && existing['기록ID']) || store.newId('E'),
        '일시': `${v._date} ${v._time}`,
        '종목': v['종목'],
        '부위': v['부위'],
        '메모': v['메모'],
      };
      ['세트', '횟수', '무게_kg', '시간_분', '거리_km'].forEach((k) => { rec[k] = numOrBlank(v[k]); });
      const r = await busy(ev.submitter, () => store.saveRecord('운동', rec));
      if (r.ok) { toast(existing ? '고침' : '저장함'); close(); } else toast(errorText(r), 'error');
    });
    const del = $('[data-delete]', sheet);
    if (del) del.addEventListener('click', () => confirmDelete(del, () => store.deleteRecord('운동', existing['기록ID']), close));
  });
}

// ---------------------------------------------------------------- 영양제

export function openSupplementManager() {
  const list = store.state.products;
  const body = `<div class="stack">
    ${list.length ? `<ul class="list">${list.map((p) => `
      <li><button type="button" class="list-btn" data-edit="${esc(p.id)}">
        <span><b>${esc(p.name)}</b>${p.active ? '' : ' <small class="muted">(숨김)</small>'}<br>
        <small class="muted">${esc(p.dose || '')}${p.time ? ' · ' + esc(p.time) : ''} · 성분 ${p.ingredients.length}개</small></span>
        <span aria-hidden="true">›</span></button></li>`).join('')}</ul>`
      : '<p class="empty">등록한 영양제 없음</p>'}
    <button type="button" class="btn primary" data-new>+ 영양제 등록</button>
  </div>`;
  openSheet('영양제 관리', body, (sheet) => {
    sheet.addEventListener('click', (e) => {
      const ed = e.target.closest('[data-edit]');
      if (ed) openProductForm(store.state.products.find((p) => p.id === ed.dataset.edit));
      if (e.target.closest('[data-new]')) openProductForm(null);
    });
  });
}

function ingredientRow(ing = {}) {
  return `<div class="ing-row">
    <input name="성분" placeholder="성분 (예: 비타민C)" maxlength="40" value="${val(ing.name)}" aria-label="성분">
    <input name="함량" type="number" inputmode="decimal" step="any" min="0" placeholder="함량" value="${val(ing.amount)}" aria-label="함량">
    <input name="단위" placeholder="mg" maxlength="10" value="${val(ing.unit)}" aria-label="단위">
    <button type="button" class="icon-btn" data-remove aria-label="이 성분 지우기">✕</button>
  </div>`;
}

export function openProductForm(product) {
  const p = product || { ingredients: [], active: true };
  const body = `<form class="form" novalidate>
    <label class="field">제품명<input name="제품명" required maxlength="80" value="${val(p.name)}"></label>
    <div class="row2">
      <label class="field">1회 분량<input name="1회분량" maxlength="30" placeholder="예: 1정" value="${val(p.dose)}"></label>
      <label class="field">복용 시간<select name="복용시간">
        ${SUPP_TIMES.map((t) => `<option ${t === p.time ? 'selected' : ''}>${t}</option>`).join('')}
      </select></label>
    </div>
    <label class="check"><input type="checkbox" name="사용여부" ${p.active ? 'checked' : ''}> 오늘 화면 체크 목록에 표시</label>
    <fieldset class="ings"><legend>성분·함량 (1회 분량 기준)</legend>
      <div data-ings>${(p.ingredients.length ? p.ingredients : [{}]).map(ingredientRow).join('')}</div>
      <button type="button" class="btn small" data-add-ing>+ 성분 추가</button>
    </fieldset>
    ${actions(product)}
  </form>`;
  openSheet(product ? '영양제 수정' : '영양제 등록', body, (sheet, close) => {
    const form = $('form', sheet);
    const box = $('[data-ings]', sheet);
    sheet.addEventListener('click', (e) => {
      if (e.target.closest('[data-add-ing]')) box.insertAdjacentHTML('beforeend', ingredientRow());
      const rm = e.target.closest('[data-remove]');
      if (rm) rm.closest('.ing-row').remove();
    });
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const name = form.elements['제품명'].value.trim();
      if (!name) { toast('제품명을 입력', 'error'); return; }
      const base = {
        '제품명': name,
        '1회분량': form.elements['1회분량'].value.trim(),
        '복용시간': form.elements['복용시간'].value,
        '사용여부': form.elements['사용여부'].checked ? 'Y' : 'N',
      };
      const rows = [...box.querySelectorAll('.ing-row')].map((row) => ({
        ...base,
        '성분': row.querySelector('[name=성분]').value.trim(),
        '함량': numOrBlank(row.querySelector('[name=함량]').value.trim()),
        '단위': row.querySelector('[name=단위]').value.trim(),
      })).filter((r) => r['성분']);
      const id = product ? product.id : store.newId('P');
      const r = await busy(ev.submitter, () => store.saveProduct(id, rows.length ? rows : [{ ...base, '성분': '', '함량': '', '단위': '' }]));
      if (r.ok) { toast('저장함'); close(); openSupplementManager(); } else toast(errorText(r), 'error');
    });
    const del = $('[data-delete]', sheet);
    if (del) {
      del.addEventListener('click', async () => {
        if (!confirm('이 영양제를 목록에서 지울까요? 지난 복용 기록은 남음')) return;
        const r = await busy(del, () => store.deleteProduct(product.id));
        if (r.ok) { toast('지움'); close(); openSupplementManager(); } else toast(errorText(r), 'error');
      });
    }
  });
}

// ---------------------------------------------------------------- 목표 (+프로필)

/**
 * 목표 설정 양식. closedGoal을 주면 맨 위에 지난 목표 결과 요약을 보여줌.
 */
export function openGoalForm({ closedGoal } = {}) {
  const st = store.state;
  const cur = store.activeGoal();
  const prof = st.profile;
  const lw = store.latestWeight();
  const today = localDateString();
  const startW = cur ? cur['시작체중_kg'] : (lw ? lw.weight : '');
  const startD = cur ? cur['시작일'] : today;
  const endD = cur ? cur['종료일'] : addDays(today, 84);

  let summary = '';
  if (closedGoal) {
    const s = st.summaries[closedGoal['목표ID']] || {};
    summary = `<div class="banner">
      <b>지난 목표 기간이 끝났음</b>
      <dl class="kv">
        <div><dt>기간</dt><dd>${esc(closedGoal['시작일'])} ~ ${esc(closedGoal['종료일'])}</dd></div>
        <div><dt>시작 체중</dt><dd>${fmt(closedGoal['시작체중_kg'], 1)} kg</dd></div>
        <div><dt>목표 체중</dt><dd>${fmt(closedGoal['목표체중_kg'], 1)} kg</dd></div>
        <div><dt>실제 체중</dt><dd>${s.actualWeight != null ? fmt(s.actualWeight, 1) + ' kg' : '기간 안 기록 없음'}</dd></div>
        <div><dt>기록한 날</dt><dd>${fmt(s.recordDays)}일</dd></div>
      </dl>
      <p class="hint">새 목표를 아래에서 설정함</p>
    </div>`;
  }

  const body = `<form class="form" novalidate>
    ${summary}
    <fieldset><legend>내 정보</legend>
      <div class="seg" role="radiogroup" aria-label="성별">
        ${['남', '여'].map((s) => `<label><input type="radio" name="성별" value="${s}" ${prof['성별'] === s ? 'checked' : ''}><span>${s}</span></label>`).join('')}
      </div>
      <div class="row2">
        ${numField('키', '키 (cm)', prof['키'])}
        <label class="field">태어난 해<input name="생년" type="number" inputmode="numeric" min="1920" max="2020" value="${val(prof['생년'])}" placeholder="예: 1995"></label>
      </div>
      <label class="field">활동량<select name="활동량">
        <option value="">선택</option>
        ${ACTIVITY_LEVELS.map((a) => `<option ${a.label === prof['활동량'] ? 'selected' : ''}>${esc(a.label)}</option>`).join('')}
      </select></label>
    </fieldset>
    <fieldset><legend>기간과 체중</legend>
      <div class="row2">
        <label class="field">시작일<input name="시작일" type="date" required value="${esc(startD)}"></label>
        <label class="field">종료일<input name="종료일" type="date" required value="${esc(endD)}"></label>
      </div>
      <div class="row2">
        ${numField('시작체중_kg', '시작 체중 (kg)', startW)}
        ${numField('목표체중_kg', '목표 체중 (kg)', cur ? cur['목표체중_kg'] : '')}
      </div>
    </fieldset>
    <fieldset><legend>하루 목표 <small class="muted">자동 계산 · 직접 고칠 수 있음</small></legend>
      <div data-calc class="calc-note"></div>
      <div class="grid2">
        ${numField('목표_kcal', '칼로리 (kcal)', cur ? cur['목표_kcal'] : '')}
        ${numField('탄수화물_g', '탄수화물 (g)', cur ? cur['탄수화물_g'] : '')}
        ${numField('단백질_g', '단백질 (g)', cur ? cur['단백질_g'] : '')}
        ${numField('지방_g', '지방 (g)', cur ? cur['지방_g'] : '')}
        ${numField('당류_g', '당류 (g)', cur ? cur['당류_g'] : '')}
      </div>
      <button type="button" class="btn small" data-recalc>계산값으로 되돌리기</button>
    </fieldset>
    ${cur ? '<p class="hint">저장하면 지금 목표는 \'변경됨\'으로 남고 새 목표가 진행됨</p>' : ''}
    <div class="form-actions"><button type="submit" class="btn primary">목표 저장</button></div>
  </form>`;

  openSheet(cur ? '목표 수정' : '새 목표 설정', body, (sheet, close) => {
    const form = $('form', sheet);
    const note = $('[data-calc]', sheet);
    const targetKeys = { '목표_kcal': 'kcal', '탄수화물_g': 'carbs', '단백질_g': 'protein', '지방_g': 'fat', '당류_g': 'sugar' };
    // 사용자가 직접 고친 칸은 자동 계산으로 덮지 않음. 기존 목표 수정 시에는 처음엔 모두 고정
    const edited = new Set(cur ? Object.keys(targetKeys) : []);
    Object.keys(targetKeys).forEach((k) => {
      form.elements[k].addEventListener('input', () => edited.add(k));
    });

    const profileFromForm = () => ({
      '성별': (form.querySelector('[name=성별]:checked') || {}).value || '',
      '키': form.elements['키'].value.trim(),
      '생년': form.elements['생년'].value.trim(),
      '활동량': form.elements['활동량'].value,
    });

    let lastKey = null;
    const ib = latestInbody(st.body);
    function recalc(force) {
      const input = {
        measuredBmr: ib ? { value: ib['기초대사량_kcal'], date: ib['날짜'] } : null,
        today: localDateString(),
        profile: profileFromForm(),
        startWeight: toNum(form.elements['시작체중_kg'].value),
        targetWeight: toNum(form.elements['목표체중_kg'].value),
        startDate: form.elements['시작일'].value,
        endDate: form.elements['종료일'].value,
      };
      // 값이 그대로면 다시 그리지 않음 (입력칸을 벗어날 때 버튼이 바뀌어 클릭이 사라지는 것 방지)
      const key = JSON.stringify(input);
      if (!force && key === lastKey) return;
      lastKey = key;
      const g = computeGoal(input);
      if (!g.ok) {
        note.innerHTML = `<p class="hint">${g.error ? esc(g.error) : '계산에 필요한 값: ' + esc(g.missing.join(', '))}</p>`;
        return;
      }
      if (force) edited.clear();
      Object.entries(targetKeys).forEach(([k, gk]) => {
        if (!edited.has(k)) form.elements[k].value = g[gk];
      });
      note.innerHTML = `
        <p class="hint">기초대사량 ${fmt(g.bmr)}${g.bmrSource === 'inbody' ? ` (인바디 ${esc(g.bmrDate)})` : ' (공식 계산)'} · 하루 소모 추정 ${fmt(g.tdee)} kcal · ${g.days}일
          · 주당 ${(g.weeklyRate * 100).toFixed(1)}%</p>
        ${g.warnings.map((w) => `<p class="warn">${esc(w)}</p>`).join('')}
        ${g.suggestEndDate ? `<button type="button" class="btn small" data-extend="${esc(g.suggestEndDate)}">종료일을 ${esc(g.suggestEndDate)}로 바꾸기</button>` : ''}`;
    }
    form.addEventListener('input', (e) => { if (!targetKeys[e.target.name]) recalc(false); });
    form.addEventListener('change', (e) => { if (!targetKeys[e.target.name]) recalc(false); });
    sheet.addEventListener('click', (e) => {
      const ext = e.target.closest('[data-extend]');
      if (ext) { form.elements['종료일'].value = ext.dataset.extend; recalc(false); }
      if (e.target.closest('[data-recalc]')) recalc(true);
    });
    recalc(false);

    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const p = profileFromForm();
      const goal = {
        '시작일': form.elements['시작일'].value,
        '종료일': form.elements['종료일'].value,
        '시작체중_kg': numOrBlank(form.elements['시작체중_kg'].value),
        '목표체중_kg': numOrBlank(form.elements['목표체중_kg'].value),
      };
      Object.keys(targetKeys).forEach((k) => { goal[k] = numOrBlank(form.elements[k].value); });
      if (!goal['시작일'] || !goal['종료일'] || goal['종료일'] <= goal['시작일']) { toast('종료일은 시작일보다 뒤여야 함', 'error'); return; }
      if (goal['종료일'] < localDateString()) { toast('종료일이 이미 지났음', 'error'); return; }
      if (goal['시작체중_kg'] === '' || goal['목표체중_kg'] === '') { toast('시작·목표 체중을 입력', 'error'); return; }
      if (goal['목표_kcal'] === '') { toast('하루 칼로리를 입력하거나 내 정보를 채움', 'error'); return; }
      await busy(ev.submitter, async () => {
        const changed = Object.fromEntries(Object.entries(p).filter(([k, v]) => v !== (prof[k] || '')));
        if (Object.keys(changed).length) {
          const pr = await store.saveProfile(changed);
          if (!pr.ok) { toast(errorText(pr), 'error'); return; }
        }
        const r = await store.saveGoal(goal);
        if (r.ok) { toast('목표 저장함'); close(); } else toast(errorText(r), 'error');
      });
    });
  });
}

// ---------------------------------------------------------------- 체중

export function openWeightForm(date) {
  const d = date || localDateString();
  const exists = store.state.weights.find((w) => w.date === d);
  const body = `<form class="form" novalidate>
    <label class="field">날짜<input name="date" type="date" required value="${esc(d)}"></label>
    ${numField('weight', '체중 (kg)', exists ? exists.weight : '')}
    <p class="hint">같은 날짜에 다시 넣으면 값을 고침</p>
    <div class="form-actions"><button type="submit" class="btn primary">저장</button></div>
  </form>`;
  openSheet('체중 기록', body, (sheet, close) => {
    const form = $('form', sheet);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const r = await busy(ev.submitter, () => store.addWeight(form.elements.date.value, Number(form.elements.weight.value)));
      if (r.ok) { toast(`${r.weight}kg ${r.updated ? '고침' : '저장함'}`); close(); } else toast(errorText(r), 'error');
    });
  });
}

// ---------------------------------------------------------------- 인바디

export const BODY_FIELDS = [
  { key: '체중_kg', label: '체중 (kg)' },
  { key: '골격근량_kg', label: '골격근량 (kg)' },
  { key: '체지방량_kg', label: '체지방량 (kg)' },
  { key: '체지방률_%', label: '체지방률 (%)' },
  { key: '기초대사량_kcal', label: '기초대사량 (kcal)' },
  { key: '내장지방레벨', label: '내장지방 레벨' },
];

export function openBodyForm(date) {
  const d = date || localDateString();
  const e = store.state.body.find((x) => x['날짜'] === d) || {};
  const body = `<form class="form" novalidate>
    <label class="field">측정 날짜<input name="날짜" type="date" required value="${esc(d)}"></label>
    <p class="hint">바이오그램 앱 화면을 보고 옮겨 적음. 화면에 없는 항목은 비워 둠</p>
    <div class="grid2">${BODY_FIELDS.map((f) => numField(f.key, f.label, e[f.key])).join('')}</div>
    <label class="field">메모<input name="메모" maxlength="200" value="${val(e['메모'])}" placeholder="예: 헬스장 인바디"></label>
    <p class="hint">같은 날짜에 이미 체중이 있으면 그 줄에 합쳐짐. 기초대사량은 목표 칼로리 계산에 쓰임</p>
    <div class="form-actions"><button type="submit" class="btn primary">저장</button></div>
  </form>`;
  openSheet('인바디 기록', body, (sheet, close) => {
    const form = $('form', sheet);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const v = formValues(form);
      const item = { '날짜': v['날짜'], '메모': v['메모'] };
      BODY_FIELDS.forEach((f) => { item[f.key] = numOrBlank(v[f.key]); });
      if (BODY_FIELDS.every((f) => item[f.key] === '')) { toast('값을 하나 이상 입력', 'error'); return; }
      const r = await busy(ev.submitter, () => store.saveBody(item));
      if (r.ok) { toast(r.updated ? '고침' : '저장함'); close(); } else toast(errorText(r), 'error');
    });
  });
}

// ---------------------------------------------------------------- 연결 설정

export function settingsFormHtml() {
  const s = loadSettings();
  const url = s ? s.url : linkedUrl();
  // 주소 칸을 '아이디'로 표시해 iPhone 암호(키체인)가 주소+비밀번호를 함께 저장하고, 다음에 한 번에 채우게 함
  return `<form class="form" data-settings novalidate action="#" method="post">
    <label class="field">Apps Script 웹앱 주소
      <input type="text" inputmode="url" name="url" placeholder="https://script.google.com/macros/s/.../exec"
        autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" required value="${esc(url)}"></label>
    ${!s && url ? '<p class="hint">설정 링크로 주소를 채웠음. 비밀번호만 넣으면 됨</p>' : ''}
    <label class="field">비밀번호
      <input type="password" name="password" autocomplete="current-password" required></label>
    <p class="hint">주소와 비밀번호는 이 기기 브라우저에만 저장됨. iPhone이 암호 저장을 물으면 '저장'을 누르면, 다음부터 주소 칸을 눌러 키보드 위 제안 하나로 둘 다 채워짐</p>
    <div class="form-actions"><button type="submit" class="btn primary">저장하고 연결 확인</button></div>
    <p class="status" data-status role="status" aria-live="polite"></p>
    ${s ? `<div class="stack">
      <button type="button" class="btn" data-copy-link>설정 링크 복사 (주소 자동 채움)</button>
      <button type="button" class="btn" data-ping>응답 시간 측정 (5회)</button>
      <button type="button" class="btn danger" data-forget>이 기기에서 설정 지우기</button>
    </div>` : ''}
  </form>`;
}

export function bindSettingsForm(form, onConnected) {
  const status = $('[data-status]', form);
  const set = (t, k = '') => { status.textContent = t; status.className = `status ${k}`; };
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    let url = form.elements.url.value.trim();
    const m = url.match(/#url=(.+)$/); // 설정 링크를 통째로 붙여 넣은 경우
    if (m) { try { url = decodeURIComponent(m[1]); form.elements.url.value = url; } catch (e) { /* 그대로 둠 */ } }
    const password = form.elements.password.value;
    if (!isValidUrl(url)) { set('https 주소를 입력', 'error'); return; }
    set('연결 확인 중…');
    const r = await busy(ev.submitter, () => callApi('ping', {}, { url, password }));
    if (r.ok) {
      saveSettings(url, password);
      set('연결됨', 'ok');
      store.flush(); // 비밀번호 문제로 멈춰 있던 기록을 다시 보냄
      onConnected();
    } else {
      set(errorText(r) + ' (저장하지 않음)', 'error');
    }
  });
  form.addEventListener('click', async (e) => {
    const ping = e.target.closest('[data-ping]');
    if (ping) {
      await busy(ping, async () => {
        const times = [];
        for (let i = 0; i < 5; i++) {
          set(`측정 중… ${i + 1}/5`);
          const t0 = performance.now();
          const r = await callApi('ping');
          if (!r.ok) { set(errorText(r), 'error'); return; }
          times.push(Math.round(performance.now() - t0));
        }
        const s = [...times].sort((a, b) => a - b);
        set(`각 회: ${times.join(', ')} ms\n최소 ${s[0]} · 중앙값 ${s[2]} · 최대 ${s[4]} ms`, 'ok');
      });
    }
    if (e.target.closest('[data-copy-link]')) {
      const s = loadSettings();
      if (!s) return;
      const link = setupLinkFor(s.url);
      try {
        await navigator.clipboard.writeText(link);
        set('설정 링크를 복사함. 메모 앱에 저장해 두고, 다시 설정이 필요할 때 링크를 길게 눌러 복사해 주소 칸에 붙여 넣으면 됨 (비밀번호는 안 들어 있음)', 'ok');
      } catch (err) {
        set(link, 'ok'); // 복사가 안 되면 화면에 보여 줌
      }
    }
    if (e.target.closest('[data-forget]')) {
      const n = store.pendingCount();
      if (!confirm(`이 기기에 저장된 주소와 비밀번호를 지울까요?${n ? `\n시트에 아직 못 보낸 기록 ${n}개도 함께 지워짐` : ''}`)) return;
      clearSettings();
      store.clearLocalData();
      clearMealChat();
      location.reload();
    }
  });
}

export function openSettingsSheet(onConnected) {
  openSheet('연결 설정', settingsFormHtml(), (sheet, close) => {
    bindSettingsForm($('form', sheet), () => { close(); onConnected(); });
  });
}

