// 화면 공통 도우미: 글자 이스케이프, 토스트, 바텀시트, 날짜 표시.

import { isNightMode } from './calc.js';

/** 사용자 입력을 HTML에 넣기 전에 반드시 거침 */
export function esc(v) {
  return String(v === null || v === undefined ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** 숫자 표시. 모르는 값(null)은 '—' */
export function fmt(n, digits = 0) {
  if (n === null || n === undefined || n === '') return '—';
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  return v.toLocaleString('ko-KR', { maximumFractionDigits: digits });
}

const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

/** '2026-12-30' → '12월 30일 (수)'. 야간 모드면 '12월 30~31일 (수~목)' */
export function dateLabel(d) {
  const dt = new Date(d + 'T00:00:00');
  if (isNightMode()) {
    const nx = new Date(dt.getTime() + 86400000);
    const end = nx.getMonth() === dt.getMonth() ? `${nx.getDate()}일` : `${nx.getMonth() + 1}월 ${nx.getDate()}일`;
    return `${dt.getMonth() + 1}월 ${dt.getDate()}~${end} (${WEEK[dt.getDay()]}~${WEEK[nx.getDay()]})`;
  }
  return `${dt.getMonth() + 1}월 ${dt.getDate()}일 (${WEEK[dt.getDay()]})`;
}

export function shortDate(d) {
  return `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
}

let toastTimer = null;
/** 화면 아래 짧은 알림. kind: 'ok' | 'error' */
export function toast(text, kind = 'ok') {
  const el = $('#toast');
  el.textContent = text;
  el.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, kind === 'error' ? 4000 : 2200);
}

/**
 * 바텀시트를 엶. body는 HTML 문자열. onMount(sheetEl, close)에서 이벤트를 붙임.
 * 반환: close 함수
 */
export function openSheet(title, body, onMount) {
  closeSheet();
  const wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.innerHTML = `
    <div class="sheet-backdrop" data-close></div>
    <section class="sheet glass" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <header class="sheet-head">
        <h2>${esc(title)}</h2>
        <button type="button" class="icon-btn" data-close aria-label="닫기">✕</button>
      </header>
      <div class="sheet-body">${body}</div>
    </section>`;
  document.body.append(wrap);
  document.body.classList.add('no-scroll');
  const close = () => closeSheet();
  wrap.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) close();
  });
  requestAnimationFrame(() => wrap.classList.add('open'));
  if (onMount) onMount(wrap.querySelector('.sheet'), close);
  const first = wrap.querySelector('input, select, textarea');
  if (first && !matchMedia('(hover: none)').matches) first.focus();
  return close;
}

export function closeSheet() {
  document.querySelectorAll('.sheet-wrap').forEach((w) => w.remove());
  document.body.classList.remove('no-scroll');
}

/** 폼 값을 객체로. 빈 칸은 '' 그대로 둠 (모르는 값은 빈칸) */
export function formValues(form) {
  const out = {};
  new FormData(form).forEach((v, k) => { out[k] = typeof v === 'string' ? v.trim() : v; });
  return out;
}

/** 버튼을 잠깐 막고 작업을 실행함 */
export async function busy(btn, fn) {
  if (btn) btn.disabled = true;
  try {
    return await fn();
  } finally {
    if (btn) btn.disabled = false;
  }
}
