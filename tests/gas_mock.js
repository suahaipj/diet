// Apps Script의 SpreadsheetApp 등을 흉내 내는 가짜 환경. 테스트와 로컬 모의 서버에서 씀.
// 실제 데이터는 쓰지 않고 메모리 안의 가짜 시트만 다룸.
'use strict';
const fs = require('fs');
const vm = require('vm');
const crypto = require('crypto');

function createGasEnv(codePaths, props) {
  const sheets = {};
  let ss;

  function makeSheet(name) {
    const rows = [];
    const sheet = {
      name,
      rows,
      getLastRow: () => {
        for (let i = rows.length - 1; i >= 0; i--) {
          if ((rows[i] || []).some((v) => v !== '' && v !== undefined)) return i + 1;
        }
        return 0;
      },
      getLastColumn: () => rows.reduce((m, r) => Math.max(m, (r || []).length), 0),
      getMaxRows: () => 1000,
      getParent: () => ss,
      setFrozenRows() {},
      setName(n) { delete sheets[sheet.name]; sheet.name = n; sheets[n] = sheet; return sheet; },
      deleteRow(n) { rows.splice(n - 1, 1); },
      getRange(r, c, nr = 1, nc = 1) {
        const range = {
          getValues() {
            const out = [];
            for (let i = 0; i < nr; i++) {
              const row = [];
              for (let j = 0; j < nc; j++) {
                const v = (rows[r - 1 + i] || [])[c - 1 + j];
                row.push(v === undefined ? '' : v);
              }
              out.push(row);
            }
            return out;
          },
          setValues(vals) {
            if (vals.length !== nr || vals.some((row) => row.length !== nc)) {
              throw new Error(`setValues 크기 불일치: ${vals.length}x${vals[0] && vals[0].length} vs ${nr}x${nc}`);
            }
            vals.forEach((row, i) => row.forEach((v, j) => {
              while (rows.length < r + i) rows.push([]);
              rows[r - 1 + i][c - 1 + j] = v;
            }));
            return range;
          },
          setValue(v) { return range.setValues([[v]]); },
          setNumberFormat() { return range; },
          setNumberFormats(f) {
            if (f.length !== nr) throw new Error('setNumberFormats 크기 불일치');
            return range;
          },
          setFontWeight() { return range; },
        };
        return range;
      },
    };
    return sheet;
  }

  sheets['시트1'] = makeSheet('시트1');
  ss = {
    getSheetByName: (n) => sheets[n] || null,
    insertSheet: (n) => (sheets[n] = makeSheet(n)),
    getSheets: () => Object.values(sheets),
    deleteSheet: (s) => delete sheets[s.name],
    getSpreadsheetTimeZone: () => 'Asia/Seoul',
  };

  // 다른 스프레드시트 파일(예: 생리 트래커). 테스트에서 addSpreadsheet(id)로 만듦
  const others = {};
  function addSpreadsheet(id) {
    const own = {};
    others[id] = {
      sheets: own,
      getSheetByName: (n) => own[n] || null,
      insertSheet: (n) => (own[n] = makeSheet(n)),
      getSpreadsheetTimeZone: () => 'Asia/Seoul',
    };
    return others[id];
  }

  const cacheStore = {};
  const fetchLog = [];
  let fetchHandler = () => { throw new Error('UrlFetchApp: 가짜 응답이 정해지지 않음'); };
  const ctx = {
    console: { log() {}, error: console.error },
    SpreadsheetApp: { openById: (id) => { if (id === props.SHEET_ID) return ss; if (others[id]) return others[id]; throw new Error('bad id'); } },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null, setProperty: (k, v) => { props[k] = String(v); } }) },
    // 바깥 요청(AI·식약처 DB)은 테스트가 setFetch로 정한 가짜 응답만 돌려줌. 실제 네트워크에 나가지 않음
    UrlFetchApp: {
      fetch: (url, opts) => {
        fetchLog.push({ url, opts });
        const r = fetchHandler(url, opts || {});
        return { getResponseCode: () => r.code || 200, getContentText: () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) };
      },
    },
    CacheService: { getScriptCache: () => ({ get: (k) => cacheStore[k] || null, put: (k, v) => (cacheStore[k] = v) }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, s) => Array.from(crypto.createHash('sha256').update(s, 'utf8').digest())
        .map((b) => (b > 127 ? b - 256 : b)),
      // 테스트용: 시간대 무시하고 UTC 기준으로 포맷
      formatDate: (d, tz, fmt) => {
        const iso = d.toISOString();
        return fmt === 'yyyy-MM-dd' ? iso.slice(0, 10) : iso.slice(0, 10) + ' ' + iso.slice(11, 16);
      },
      getUuid: () => crypto.randomUUID(),
    },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (s) => ({ setMimeType: () => ({ body: s }) }),
    },
  };
  vm.createContext(ctx);
  codePaths.forEach((p) => vm.runInContext(fs.readFileSync(p, 'utf8'), ctx, { filename: p }));

  const post = (obj) => JSON.parse(ctx.doPost({
    postData: { contents: typeof obj === 'string' ? obj : JSON.stringify(obj) },
  }).body);

  const setFetch = (fn) => { fetchHandler = fn; };
  return { ctx, sheets, cacheStore, post, addSpreadsheet, setFetch, fetchLog };
}

module.exports = { createGasEnv };
