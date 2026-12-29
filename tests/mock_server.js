// 로컬 점검용 모의 서버: web/ 화면 + 가짜 시트로 동작하는 /exec.
// 실행: node tests/mock_server.js [--seed]   → http://localhost:8787
//   주소: http://localhost:8787/exec   비밀번호: test-pw-가짜 (테스트용 가짜 값)
//   --seed: 가짜 프로필·영양제·식단을 미리 넣음
// 확인용: GET /sheet?tab=식단 → 가짜 시트 내용
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { createGasEnv } = require('./gas_mock');

const root = path.join(__dirname, '..');
const webDir = path.join(root, 'web');
const PW = 'test-pw-가짜';
const env = createGasEnv([path.join(root, 'apps-script', 'Code.gs')], { APP_PASSWORD: PW, SHEET_ID: 'fake-id' });
env.ctx.setupSheets();

if (process.argv.includes('--seed')) {
  const call = (action, p) => {
    const r = env.post({ ...p, action, password: PW });
    if (!r.ok) console.error('seed 실패', action, r);
  };
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const today = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  call('saveProfile', { items: { '성별': '남', '키': '175', '생년': '1995', '활동량': '가벼움 (주 1~3회 운동)' } });
  call('saveProduct', { productId: 'P-seed1', rows: [
    { '제품명': '가짜 종합비타민', '1회분량': '1정', '성분': '비타민C', '함량': 100, '단위': 'mg', '복용시간': '아침', '사용여부': 'Y' },
    { '제품명': '가짜 종합비타민', '1회분량': '1정', '성분': '아연', '함량': 8.5, '단위': 'mg', '복용시간': '아침', '사용여부': 'Y' },
  ] });
  call('saveProduct', { productId: 'P-seed2', rows: [
    { '제품명': '가짜 비타민C', '1회분량': '1정', '성분': '비타민C', '함량': 500, '단위': 'mg', '복용시간': '아침', '사용여부': 'Y' },
  ] });
  call('saveRecords', { tab: '식단', records: [
    { '기록ID': 'M-seed1', '일시': `${today} 08:10`, '끼니': '아침', '음식명': '가짜 토스트', '분량_g': 120, '칼로리_kcal': 320, '탄수화물_g': 40, '단백질_g': 10, '지방_g': 12, '당류_g': 6, '입력방법': '직접입력', '값출처': '직접입력' },
    { '기록ID': 'M-seed2', '일시': `${today} 12:30`, '끼니': '점심', '음식명': '가짜 비빔밥', '칼로리_kcal': 620, '탄수화물_g': 90, '단백질_g': 22, '지방_g': 15, '당류_g': '', '입력방법': '직접입력', '값출처': '직접입력' },
  ] });
  call('saveRecords', { tab: '운동', records: [
    { '기록ID': 'E-seed1', '일시': `${today} 07:00`, '종목': '스쿼트', '부위': '하체', '세트': 3, '횟수': 12, '무게_kg': 20 },
  ] });
  const ago = (n) => { const x = new Date(d.getTime() - n * 86400000); return `${x.getFullYear()}-${p2(x.getMonth() + 1)}-${p2(x.getDate())}`; };
  call('saveBody', { item: { '날짜': ago(40), '체중_kg': 75.8, '골격근량_kg': 31.5, '체지방량_kg': 16.8, '체지방률_%': 22.1, '기초대사량_kcal': 1630, '내장지방레벨': 7 } });
  call('saveBody', { item: { '날짜': ago(5), '체중_kg': 74.1, '골격근량_kg': 32.0, '체지방량_kg': 15.4, '체지방률_%': 20.8, '기초대사량_kcal': 1652, '내장지방레벨': 6 } });
  for (let i = 20; i >= 1; i -= 3) {
    const w = new Date(d.getTime() - i * 86400000);
    call('addWeight', { date: `${w.getFullYear()}-${p2(w.getMonth() + 1)}-${p2(w.getDate())}`, weight: 75 - (20 - i) * 0.08 });
  }
}

const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
};

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'POST' && url.pathname === '/exec') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      setTimeout(() => {
        const out = env.ctx.doPost({ postData: { contents: body } }).body;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(out);
      }, 120);
    });
    return;
  }
  if (url.pathname === '/sheet') {
    const tab = url.searchParams.get('tab') || '체중';
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(env.sheets[tab] ? env.sheets[tab].rows : null));
    return;
  }
  // 날짜 조작 점검용: POST /sheet-edit {tab,row,col,value}
  if (req.method === 'POST' && url.pathname === '/sheet-edit') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const { tab, row, col, value } = JSON.parse(body);
      env.sheets[tab].rows[row][col] = value;
      res.writeHead(200); res.end('ok');
    });
    return;
  }
  const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const p = path.normalize(path.join(webDir, rel));
  if (!p.startsWith(webDir)) { res.writeHead(403); res.end(); return; }
  fs.readFile(p, (err, data) => {
    if (err) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
}).listen(8787, '127.0.0.1', () => console.log('http://localhost:8787  (비밀번호: test-pw-가짜)'));
