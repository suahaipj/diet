// Code.gs를 가짜 시트로 실행해 보는 점검. 실행: node tests/test_server.js
'use strict';
const path = require('path');
const assert = require('assert');
const { createGasEnv } = require('./gas_mock');

const CODE = [path.join(__dirname, '..', 'apps-script', 'Code.gs'), path.join(__dirname, '..', 'apps-script', 'ai.gs')];
const PW = 'test-pw-가짜';
const BODY = '내 상황';
const props = { APP_PASSWORD: PW, SHEET_ID: 'fake-id' };

let pass = 0;
let failed = 0;
function t(name, fn) {
  try {
    fn();
    pass++;
    console.log('통과:', name);
  } catch (e) {
    failed++;
    console.log('실패:', name, '\n  ', e.message);
  }
}

function fresh() {
  const env = createGasEnv(CODE, props);
  env.ctx.setupSheets();
  env.call = (action, payload = {}) => env.post({ ...payload, action, password: PW });
  return env;
}
const header = (env, tab) => env.sheets[tab].rows[0];
const dataRows = (env, tab) => env.sheets[tab].rows.slice(1).filter((r) => r.some((v) => v !== ''));
const col = (env, tab, name, row) => row[header(env, tab).indexOf(name)];

// ---------------------------------------------------------------- 1단계
{
  const env = fresh();
  t('setupSheets가 탭 8개와 머리글을 만듦', () => {
    assert.deepStrictEqual(Object.keys(env.sheets).sort(),
      ['내 상황', '단축', '목표', '식단', '영양제기록', '영양제목록', '운동', '프로필'].sort());
    assert.strictEqual(header(env, '식단').length, 18);
  });
  t('setupSheets 재실행 시 기존 데이터 유지', () => {
    env.sheets['프로필'].rows.push(['키', '175']);
    env.ctx.setupSheets();
    assert.deepStrictEqual(env.sheets['프로필'].rows[1], ['키', '175']);
  });
  t('틀린 비밀번호·형식 오류 거부', () => {
    assert.strictEqual(env.post({ action: 'ping', password: 'x' }).error, 'unauthorized');
    assert.strictEqual(env.post({ action: 'ping' }).error, 'unauthorized');
    assert.strictEqual(env.post('not json').error, 'bad_request');
  });
  t('체중 저장·같은 날짜 수정', () => {
    assert.strictEqual(env.call('addWeight', { date: '2026-12-30', weight: 70.25 }).weight, 70.3);
    assert.strictEqual(env.call('addWeight', { date: '2026-12-30', weight: 69.8 }).updated, true);
    assert.strictEqual(dataRows(env, BODY).length, 1);
  });
  t('시트에서 직접 넣은 날짜 셀도 같은 날로 인식', () => {
    env.sheets[BODY].rows.push([new Date('2026-12-29T00:00:00Z'), 71]);
    assert.strictEqual(env.call('addWeight', { date: '2026-12-29', weight: 70.9 }).updated, true);
    assert.strictEqual(dataRows(env, BODY).length, 2);
  });
  t('잘못된 체중 거부', () => {
    assert.strictEqual(env.call('addWeight', { date: '2026-02-30', weight: 70 }).error, 'invalid_date');
    assert.strictEqual(env.call('addWeight', { date: '2026-12-31', weight: '' }).error, 'invalid_weight');
  });
  t('10회 연속 실패 후 잠금', () => {
    for (let i = 0; i < 10; i++) env.post({ action: 'ping', password: 'bad' });
    assert.strictEqual(env.call('ping').error, 'locked');
  });
}

// ---------------------------------------------------------------- 2단계: 기록
{
  const env = fresh();
  const meal = {
    '기록ID': 'm1', '일시': '2026-12-30 12:10', '끼니': '점심', '음식명': '가짜 김치찌개',
    '분량_g': 200, '칼로리_kcal': 180, '탄수화물_g': 10, '단백질_g': 12, '지방_g': 9,
    '당류_g': '', '나트륨_mg': null, '입력방법': '직접입력', '값출처': '직접입력',
  };
  t('식단 저장: 1행, 모르는 값은 빈칸', () => {
    const r = env.call('saveRecords', { tab: '식단', records: [meal] });
    assert.deepStrictEqual([r.ok, r.added, r.updated], [true, 1, 0]);
    const row = dataRows(env, '식단')[0];
    assert.strictEqual(col(env, '식단', '음식명', row), '가짜 김치찌개');
    assert.strictEqual(col(env, '식단', '당류_g', row), '');
    assert.strictEqual(col(env, '식단', '나트륨_mg', row), '');
    assert.strictEqual(col(env, '식단', '칼로리_kcal', row), 180);
  });
  t('같은 기록ID 재전송 → 새 행 없이 수정', () => {
    const r = env.call('saveRecords', { tab: '식단', records: [{ ...meal, '칼로리_kcal': 200 }] });
    assert.deepStrictEqual([r.added, r.updated], [0, 1]);
    assert.strictEqual(dataRows(env, '식단').length, 1);
    assert.strictEqual(col(env, '식단', '칼로리_kcal', dataRows(env, '식단')[0]), 200);
  });
  t('같은 요청 안의 중복 기록ID도 1행', () => {
    const m2 = { ...meal, '기록ID': 'm2', '음식명': '가짜 밥' };
    env.call('saveRecords', { tab: '식단', records: [m2, m2] });
    assert.strictEqual(dataRows(env, '식단').length, 2);
  });
  t('잘못된 기록 거부', () => {
    assert.strictEqual(env.call('saveRecords', { tab: '체중', records: [meal] }).error, 'invalid_tab');
    assert.strictEqual(env.call('saveRecords', { tab: '식단', records: [{ ...meal, '기록ID': 'x', '음식명': '' }] }).error, 'invalid_records');
    assert.strictEqual(env.call('saveRecords', { tab: '식단', records: [{ ...meal, '기록ID': 'y', '칼로리_kcal': -5 }] }).error, 'invalid_number');
    assert.strictEqual(env.call('saveRecords', { tab: '식단', records: [{ ...meal, '기록ID': 'z', '일시': '2026-12-30' }] }).error, 'invalid_date');
    assert.strictEqual(dataRows(env, '식단').length, 2);
  });
  t('수식처럼 보이는 글자는 글자로 저장', () => {
    env.call('saveRecords', { tab: '식단', records: [{ ...meal, '기록ID': 'f1', '음식명': '=1+1' }] });
    const row = dataRows(env, '식단').find((r) => col(env, '식단', '기록ID', r) === 'f1');
    assert.strictEqual(col(env, '식단', '음식명', row), "'=1+1");
    env.call('deleteRecords', { tab: '식단', ids: ['f1'] });
  });
  t('운동 저장', () => {
    const r = env.call('saveRecords', { tab: '운동', records: [{
      '기록ID': 'e1', '일시': '2026-12-30 07:00', '종목': '스쿼트', '부위': '하체', '세트': 3, '횟수': 12, '무게_kg': 20,
    }] });
    assert.strictEqual(r.added, 1);
  });
  t('영양제 제품: 성분 1개 1행, 다시 저장하면 교체', () => {
    const rows = [
      { '제품명': '가짜 종합비타민', '1회분량': '1정', '성분': '비타민C', '함량': 100, '단위': 'mg', '사용여부': 'Y' },
      { '제품명': '가짜 종합비타민', '1회분량': '1정', '성분': '아연', '함량': 8.5, '단위': 'mg', '사용여부': 'Y' },
    ];
    env.call('saveProduct', { productId: 'P-test1', rows });
    assert.strictEqual(dataRows(env, '영양제목록').length, 2);
    env.call('saveProduct', { productId: 'P-test1', rows: rows.slice(0, 1) });
    assert.strictEqual(dataRows(env, '영양제목록').length, 1);
    env.call('saveProduct', { productId: 'P-test2', rows: [{ '제품명': '가짜 비타민C', '성분': '비타민C', '함량': 500, '단위': 'mg' }] });
    assert.strictEqual(dataRows(env, '영양제목록').length, 2);
  });
  t('영양제 체크 저장과 취소(삭제)', () => {
    env.call('saveRecords', { tab: '영양제기록', records: [{ '기록ID': 's1', '일시': '2026-12-30 08:00', '제품ID': 'P-test1', '수량': 1 }] });
    assert.strictEqual(dataRows(env, '영양제기록').length, 1);
    assert.strictEqual(env.call('deleteRecords', { tab: '영양제기록', ids: ['s1'] }).deleted, 1);
    assert.strictEqual(dataRows(env, '영양제기록').length, 0);
  });
  t('프로필 저장: 항목별 1행, 허용 항목만', () => {
    env.call('saveProfile', { items: { '성별': '남', '키': '175', '생년': '1995', '해킹': 'x' } });
    env.call('saveProfile', { items: { '키': '176' } });
    const rows = dataRows(env, '프로필');
    const map = Object.fromEntries(rows.map((r) => [r[0], r[1]]));
    assert.deepStrictEqual(map, { '성별': '남', '키': '176', '생년': '1995' });
  });
  t('load: 기간 안 기록만, 프로필·제품·체중 포함', () => {
    env.call('saveRecords', { tab: '식단', records: [{ ...meal, '기록ID': 'old', '일시': '2026-11-01 12:00' }] });
    env.call('addWeight', { date: '2026-12-29', weight: 71 });
    const r = env.call('load', { from: '2026-12-24', to: '2026-12-30', today: '2026-12-30' });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.meals.map((m) => m['기록ID']).sort(), ['m1', 'm2']);
    assert.strictEqual(r.exercises.length, 1);
    assert.strictEqual(r.profile['키'], '176');
    assert.strictEqual(r.products.length, 2);
    assert.strictEqual(r.weights[0].weight, 71);
    assert.strictEqual(r.meals[0]['당류_g'], null);
  });
  t('load: 시트에서 직접 고친 일시(Date 객체)도 읽음', () => {
    const rows = env.sheets['식단'].rows;
    const i = rows.findIndex((r) => r[0] === 'm2');
    rows[i][1] = new Date('2026-12-30T19:30:00Z');
    rows[i][5] = '350';
    const r = env.call('load', { from: '2026-12-30', to: '2026-12-30', today: '2026-12-30' });
    const m2 = r.meals.find((m) => m['기록ID'] === 'm2');
    assert.strictEqual(m2['일시'], '2026-12-30 19:30');
    assert.strictEqual(m2['칼로리_kcal'], 350);
  });
  t('load: 잘못된 기간 거부', () => {
    assert.strictEqual(env.call('load', { from: '2026-12-30', to: '2026-12-01' }).error, 'invalid_range');
    assert.strictEqual(env.call('load', { from: '2026-01-01', to: '2026-12-01' }).error, 'invalid_range');
  });
}

// ---------------------------------------------------------------- 2단계: 목표
{
  const env = fresh();
  const goal = {
    '시작일': '2026-12-01', '종료일': '2027-02-28', '시작체중_kg': 75, '목표체중_kg': 70,
    '목표_kcal': 1900, '탄수화물_g': 230, '단백질_g': 120, '지방_g': 53, '당류_g': 47,
  };
  t('목표 저장 → 진행 1개', () => {
    const r = env.call('saveGoal', { goal, today: '2026-12-30' });
    assert.ok(r.goalId);
    const rows = dataRows(env, '목표');
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(col(env, '목표', '상태', rows[0]), '진행');
  });
  t('목표 변경 → 이전은 변경됨, 진행은 항상 1개', () => {
    env.call('saveGoal', { goal: { ...goal, '목표_kcal': 1800 }, today: '2026-12-30' });
    const states = dataRows(env, '목표').map((r) => col(env, '목표', '상태', r));
    assert.deepStrictEqual(states, ['변경됨', '진행']);
  });
  t('잘못된 목표 거부', () => {
    assert.strictEqual(env.call('saveGoal', { goal: { ...goal, '종료일': '2026-11-01' }, today: '2026-12-30' }).error, 'invalid_goal');
    assert.strictEqual(env.call('saveGoal', { goal: { ...goal, '종료일': '2026-12-15' }, today: '2026-12-30' }).error, 'invalid_goal');
    assert.strictEqual(env.call('saveGoal', { goal: { ...goal, '목표_kcal': 300 }, today: '2026-12-30' }).error, 'invalid_goal');
    assert.strictEqual(dataRows(env, '목표').length, 2);
  });
  t('완료 기준: 종료일이 지나면 load 때 자동으로 완료 + 요약', () => {
    env.call('addWeight', { date: '2027-02-27', weight: 70.4 });
    env.call('addWeight', { date: '2027-03-05', weight: 69 }); // 기간 밖
    env.call('saveRecords', { tab: '운동', records: [{ '기록ID': 'e1', '일시': '2027-01-10 07:00', '종목': '걷기', '시간_분': 30 }] });
    const before = env.call('load', { from: '2027-02-28', to: '2027-02-28', today: '2027-02-28' });
    assert.deepStrictEqual(before.closedGoalIds, []);
    const r = env.call('load', { from: '2027-03-01', to: '2027-03-01', today: '2027-03-01' });
    assert.strictEqual(r.closedGoalIds.length, 1);
    const g = r.goals.find((x) => x['목표ID'] === r.closedGoalIds[0]);
    assert.strictEqual(g['상태'], '완료');
    assert.strictEqual(r.goals.filter((x) => x['상태'] === '진행').length, 0);
    const s = r.summaries[g['목표ID']];
    assert.strictEqual(s.actualWeight, 70.4);
    assert.strictEqual(s.recordDays, 2); // 2027-01-10 운동, 2027-02-27 체중
    const again = env.call('load', { from: '2027-03-01', to: '2027-03-01', today: '2027-03-01' });
    assert.deepStrictEqual(again.closedGoalIds, []);
  });
  t('지난 목표는 지우지 않고 보관', () => {
    assert.strictEqual(dataRows(env, '목표').length, 2);
  });
}

// ---------------------------------------------------------------- 2단계: 내 상황(체중·인바디)
{
  const env = fresh();
  t('내 상황 탭: 체중+인바디 컬럼', () => {
    assert.deepStrictEqual(header(env, BODY), ['날짜', '체중_kg', '골격근량_kg', '체지방량_kg', '체지방률_%', '기초대사량_kcal', '내장지방레벨', '메모']);
  });
  t('체중계만: 인바디 칸은 빈칸', () => {
    env.call('addWeight', { date: '2026-12-28', weight: 74 });
    const row = dataRows(env, BODY)[0];
    assert.strictEqual(col(env, BODY, '체중_kg', row), 74);
    assert.strictEqual(col(env, BODY, '기초대사량_kcal', row), '');
  });
  t('인바디 저장: 같은 날짜면 값 있는 칸만 고침', () => {
    const r = env.call('saveBody', { item: { '날짜': '2026-12-28', '골격근량_kg': 32.1, '체지방률_%': 20.6, '기초대사량_kcal': 1650, '체중_kg': '' } });
    assert.strictEqual(r.updated, true);
    const row = dataRows(env, BODY)[0];
    assert.strictEqual(dataRows(env, BODY).length, 1);
    assert.strictEqual(col(env, BODY, '체중_kg', row), 74, '빈칸으로 보낸 체중은 유지');
    assert.strictEqual(col(env, BODY, '기초대사량_kcal', row), 1650);
  });
  t('인바디 새 날짜 + 잘못된 값 거부', () => {
    assert.strictEqual(env.call('saveBody', { item: { '날짜': '2026-12-30', '체중_kg': 73.5, '기초대사량_kcal': 1640 } }).updated, false);
    assert.strictEqual(env.call('saveBody', { item: { '날짜': '2026-12-31' } }).error, 'invalid_body');
    assert.strictEqual(env.call('saveBody', { item: { '날짜': '2026-12-31', '체지방률_%': 95 } }).error, 'invalid_number');
    assert.strictEqual(env.call('saveBody', { item: { '날짜': '2026-12-31', '기초대사량_kcal': 200 } }).error, 'invalid_number');
    assert.strictEqual(dataRows(env, BODY).length, 2);
  });
  t('하루 메모: 저장·고침·지우기, 체중은 그대로', () => {
    assert.strictEqual(env.call('saveMemo', { date: '2026-12-28', memo: '가짜 메모: 회식' }).updated, true);
    const row = dataRows(env, BODY)[0];
    assert.strictEqual(col(env, BODY, '메모', row), '가짜 메모: 회식');
    assert.strictEqual(col(env, BODY, '체중_kg', row), 74);
    env.call('saveMemo', { date: '2026-12-28', memo: '' });
    assert.strictEqual(col(env, BODY, '메모', dataRows(env, BODY)[0]), '');
    assert.strictEqual(col(env, BODY, '체중_kg', dataRows(env, BODY)[0]), 74);
    assert.strictEqual(env.call('saveMemo', { date: '2026-12-29', memo: '' }).updated, false);
    assert.strictEqual(dataRows(env, BODY).length, 2, '빈 메모는 새 줄을 만들지 않음');
    assert.strictEqual(env.call('saveMemo', { date: '2026-13-01', memo: 'x' }).error, 'invalid_date');
    assert.strictEqual(env.call('saveMemo', { date: '2026-12-29', memo: '=수식' }).ok, true);
    const memoRow = dataRows(env, BODY).find((r) => col(env, BODY, '날짜', r) === '2026-12-29');
    assert.strictEqual(col(env, BODY, '메모', memoRow), "'=수식", '수식으로 읽히지 않게 함');
    assert.strictEqual(col(env, BODY, '체중_kg', memoRow), '', '메모만 있는 날은 체중 빈칸');
  });
  t('load: 메모만 있는 날은 체중 목록에 안 들어감', () => {
    const r = env.call('load', { from: '2026-12-30', to: '2026-12-30', today: '2026-12-30' });
    assert.ok(!r.weights.some((w) => w.date === '2026-12-29'));
    assert.strictEqual(env.call('saveMemo', { date: '2026-12-29', memo: '' }).removed, true, '메모만 있던 줄은 지움');
    assert.strictEqual(dataRows(env, BODY).length, 2);
  });
  t('load: body 전체와 체중 목록', () => {
    const r = env.call('load', { from: '2026-12-30', to: '2026-12-30', today: '2026-12-30' });
    assert.strictEqual(r.body.length, 2);
    assert.strictEqual(r.body[0]['기초대사량_kcal'], 1650);
    assert.deepStrictEqual(r.weights.map((w) => w.weight), [74, 73.5]);
  });
}
{
  // 예전(1단계) 시트: '체중' 탭에 기록이 이미 있음
  const { createGasEnv: make } = require('./gas_mock');
  const env = make(CODE, props);
  env.call = (action, payload = {}) => env.post({ ...payload, action, password: PW });
  const old = env.ctx.SpreadsheetApp.openById('fake-id').insertSheet('체중');
  old.rows.push(['날짜', '체중_kg'], ['2026-12-20', 75.2]);
  t('예전 체중 탭: 앱 요청만으로 내 상황으로 바뀌고 기록 유지', () => {
    env.post({ action: 'ping', password: PW });
    ['프로필', '목표', '식단', '영양제목록', '영양제기록', '운동', '단축'].forEach((n) => env.ctx.SpreadsheetApp.openById('fake-id').insertSheet(n).rows.push(require('vm').runInContext('TABS', env.ctx)[n]));
    const r = env.call('addWeight', { date: '2026-12-21', weight: 75 });
    assert.strictEqual(r.ok, true);
    assert.ok(!env.sheets['체중']);
    assert.deepStrictEqual(env.sheets[BODY].rows[0].slice(0, 3), ['날짜', '체중_kg', '골격근량_kg']);
    assert.deepStrictEqual(env.sheets[BODY].rows[1], ['2026-12-20', 75.2]);
    assert.strictEqual(dataRows(env, BODY).length, 2);
  });
  t('setupSheets도 같은 전환을 함 (재실행 안전)', () => {
    env.ctx.setupSheets();
    assert.ok(!env.sheets['체중']);
    assert.strictEqual(header(env, BODY).length, 8);
  });
}

// ---------------------------------------------------------------- 추가: 생리 트래커 읽기 (가짜 데이터)
{
  const { createGasEnv: make } = require('./gas_mock');
  const P = { ...props, PERIOD_SHEET_ID: 'fake-period-id' };
  const env = make(CODE, P);
  env.call = (action, payload = {}) => env.post({ ...payload, action, password: PW });
  env.ctx.setupSheets();
  t('PERIOD_SHEET_ID 파일이 없으면 period.error, 나머지는 정상', () => {
    const r = env.call('load', { from: '2026-12-30', to: '2026-12-30', today: '2026-12-30' });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.period.error, 'read_failed');
  });
  const pss = env.addSpreadsheet('fake-period-id');
  t('생리기록 탭이 없으면 no_records_tab', () => {
    const r = env.call('load', { from: '2026-12-30', to: '2026-12-30', today: '2026-12-30' });
    assert.strictEqual(r.period.error, 'no_records_tab');
  });
  const rec = pss.insertSheet('생리기록');
  rec.rows.push(['시작일(실제)', '종료일(실제, 선택)', '주기길이(일, 자동)', '메모'],
    [new Date('2026-11-30T00:00:00Z'), '', 29, ''],
    [new Date('2026-10-04T00:00:00Z'), new Date('2026-10-08T00:00:00Z'), '', '가짜 메모'],
    [new Date('2026-11-01T00:00:00Z'), '', 28, '']);
  const set = pss.insertSheet('설정');
  set.rows.push(['⚙️ 생리 트래커 설정', '', ''], ['__settings_v2__', '', ''], ['기본 주기(일)', 28, ''],
    ['생리 기간(일)', 5, ''], ['예측 생성 개수', 3, ''], ['분석에 사용할 최근 주기 수', 6, ''],
    ['배란일 캘린더 표시', true, ''], ['황체기 길이(일, 배란일 계산용)', 14, '']);
  t('생리기록·설정을 읽어 날짜순으로 돌려줌, 그 파일은 건드리지 않음', () => {
    const before = JSON.stringify(rec.rows);
    const r = env.call('load', { from: '2026-12-30', to: '2026-12-30', today: '2026-12-30' });
    assert.deepStrictEqual(r.period.records.map((x) => x.start), ['2026-10-04', '2026-11-01', '2026-11-30']);
    assert.strictEqual(r.period.records[0].end, '2026-10-08');
    assert.strictEqual(r.period.records[0].note, '가짜 메모');
    assert.deepStrictEqual(r.period.settings, { defaultCycle: 28, periodLength: 5, predictCount: 3, recentN: 6, showOvulation: true, lutealLength: 14 });
    assert.strictEqual(JSON.stringify(rec.rows), before);
  });
}
{
  const env = fresh();
  t('PERIOD_SHEET_ID가 없으면 period는 null', () => {
    assert.strictEqual(env.call('load', { from: '2026-12-30', to: '2026-12-30', today: '2026-12-30' }).period, null);
  });
}

// ---------------------------------------------------------------- 3단계: 사진·글 식단 분석 (가짜 AI·DB 응답)
{
  const { makeFetch } = require('./fake_ai');
  const { createGasEnv: make } = require('./gas_mock');
  const P = { ...props };
  const env = make(CODE, P);
  env.call = (action, payload = {}) => env.post({ ...payload, action, password: PW });
  env.ctx.setupSheets();
  const IMG = Buffer.from('가짜 사진').toString('base64');

  t('AI 키가 없으면 ai_not_configured, 사진·말 둘 다 없으면 거부', () => {
    env.setFetch(makeFetch());
    assert.strictEqual(env.call('analyzeMeal', { note: '김치찌개' }).error, 'ai_not_configured');
    P.GEMINI_API_KEY = 'fake-key';
    assert.strictEqual(env.call('analyzeMeal', {}).error, 'invalid_meal_input');
  });
  t('DB 키 없이: 음식명·분량은 AI, 영양값은 AI 추정(100g당)', () => {
    const r = env.call('analyzeMeal', { image: IMG, mime: 'image/jpeg', note: '' });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.dbReady, false);
    assert.deepStrictEqual(r.items.map((x) => x.name), ['쌀밥', '김치찌개', '콩나물무침']);
    assert.strictEqual(r.items[0].source, 'AI추정');
    assert.strictEqual(r.items[0].per100['칼로리_kcal'], 150);
    assert.strictEqual(r.items[0].per100['당류_g'], '', '모르는 값은 0이 아니라 빈칸');
    const sent = JSON.parse(env.fetchLog[env.fetchLog.length - 1].opts.payload);
    assert.strictEqual(sent.contents[0].parts[1].inline_data.data, IMG, '사진은 AI에만 보냄');
    assert.strictEqual(env.fetchLog[env.fetchLog.length - 1].opts.headers['x-goog-api-key'], 'fake-key');
    const item = sent.generationConfig.responseSchema.properties.items.items;
    assert.ok(item.required.includes('est'), 'est 칸을 빼먹지 않게 필수');
    assert.deepStrictEqual(item.properties.est.required, ['kcal', 'carb', 'protein', 'fat', 'sugar', 'sodium', 'fiber']);
  });
  t('집밥·조리 음식은 DB를 부르지 않고 AI 추정, 가공식품만 DB(못 찾으면 AI 추정), AI 설명을 돌려줌', () => {
    P.FOODDB_KEY = 'fake/db+key=';
    const n0 = env.fetchLog.length;
    const r = env.call('analyzeMeal', { image: IMG, note: '' });
    assert.strictEqual(r.dbReady, true);
    assert.ok(r.items.every((x) => x.source === 'AI추정' && x.packaged === false), 'DB에 같은 이름이 있어도 집밥은 AI 추정');
    assert.strictEqual(env.fetchLog.slice(n0).filter((x) => x.url.indexOf('data.go.kr') >= 0).length, 0);
    assert.strictEqual(r.items[0].per100['칼로리_kcal'], 150);
    assert.ok(r.summary.indexOf('쌀밥 210g') >= 0, 'AI 설명');
    const p = env.call('analyzeMeal', { note: '가짜면 하나랑 없는과자 먹었어' });
    const ramen = p.items.find((x) => x.name === '가짜면 매운맛');
    assert.strictEqual(ramen.source, '식약처DB');
    assert.strictEqual(ramen.dbName, '라면_가짜면 매운맛', '제품은 상용제품 우선');
    assert.strictEqual(ramen.per100['칼로리_kcal'], 420);
    assert.strictEqual(ramen.per100['식이섬유_g'], '', 'DB에 없는 값은 빈칸');
    const snack = p.items.find((x) => x.name === '없는과자');
    assert.strictEqual(snack.source, 'AI추정', 'DB에 없는 제품은 AI 추정');
    assert.strictEqual(snack.per100['칼로리_kcal'], 500);
    const dbUrl = env.fetchLog.find((x) => x.url.indexOf('apis.data.go.kr') >= 0).url;
    assert.ok(dbUrl.indexOf('serviceKey=fake%2Fdb%2Bkey%3D') >= 0, '인증키는 URL 인코딩');
    assert.ok(dbUrl.indexOf('type=json') >= 0);
  });
  t('설명 적용: 두 숟가락 → 40g, 안 먹은 콩나물은 eaten=false(영양값 없음)', () => {
    const r = env.call('analyzeMeal', { image: IMG, note: '밥은 두 숟가락만 먹었고 콩나물은 안 먹었어!' });
    assert.strictEqual(r.items[0].grams, 40);
    assert.strictEqual(r.items[0].conversion, '밥 두 숟가락 → 40g');
    assert.strictEqual(r.items[2].eaten, false);
    assert.strictEqual(r.items[2].per100, undefined);
  });
  t('이어서 고치기: 이전 카드를 함께 보내면 전체 목록을 다시 받음', () => {
    const previous = [{ name: '쌀밥', grams: 40, eaten: true }, { name: '김치찌개', grams: 200, eaten: true }, { name: '콩나물무침', grams: 50, eaten: false }];
    const r = env.call('analyzeMeal', { note: '아, 찌개도 반만 먹었어', previous });
    assert.strictEqual(r.items[1].grams, 100);
    assert.strictEqual(r.items[2].eaten, false);
    const text = JSON.parse(env.fetchLog[env.fetchLog.length - 1].opts.payload).contents[0].parts[0].text;
    assert.ok(text.indexOf('현재 확인 카드') >= 0);
  });
  t('먹은 때: 지금 시각을 AI에 알려 주고, 읽은 날짜·시각·끼니를 돌려줌(틀린 형식은 버림)', () => {
    const r = env.call('analyzeMeal', { note: '어제 점심 1시 반쯤 김치찌개 먹었어', now: '2026-12-30 (수) 20:10' });
    assert.deepStrictEqual(r.when, { date: '2026-12-29', time: '13:30', meal: '점심' });
    const text = JSON.parse(env.fetchLog[env.fetchLog.length - 1].opts.payload).contents[0].parts[0].text;
    assert.ok(text.indexOf('지금: 2026-12-30 (수) 20:10') === 0);
    const r2 = env.call('analyzeMeal', { note: '시각이상 김치찌개', now: '이상한 값' });
    assert.deepStrictEqual(r2.when, { date: '', time: '', meal: '' });
    assert.deepStrictEqual(env.call('analyzeMeal', { note: '김치찌개' }).when, { date: '', time: '', meal: '' });
  });
  t('이전 카드가 있어도 다른 때 먹은 새 식사면 newMeal=true, 고치는 말이면 false', () => {
    const previous = [{ name: '쌀밥', grams: 210, eaten: true }];
    const r = env.call('analyzeMeal', { note: '저녁 7시에 라면 먹었어', previous });
    assert.strictEqual(r.newMeal, true);
    assert.deepStrictEqual(r.items.map((x) => x.name), ['라면']);
    assert.strictEqual(r.when.time, '19:00');
    assert.strictEqual(env.call('analyzeMeal', { note: '밥은 반만 먹었어', previous }).newMeal, false);
    assert.strictEqual(env.call('analyzeMeal', { note: '김치찌개' }).newMeal, true, '이전 카드가 없으면 항상 새 식사');
  });
  t('DB 조회 결과는 캐시함 (같은 음식 두 번째는 DB를 부르지 않음)', () => {
    const before = env.fetchLog.filter((x) => x.url.indexOf('data.go.kr') >= 0).length;
    env.call('analyzeMeal', { note: '가짜면 하나랑 없는과자 먹었어' });
    const after = env.fetchLog.filter((x) => x.url.indexOf('data.go.kr') >= 0).length;
    assert.strictEqual(after - before, 0, '찾은 음식·못 찾은 음식 모두 캐시함');
  });
  t('JSON 형식이 틀리면 1회만 다시 요청, 두 번 틀리면 ai_bad_json', () => {
    env.setFetch(makeFetch({ badJsonTimes: 1 }));
    assert.strictEqual(env.call('analyzeMeal', { note: '김치찌개' }).ok, true);
    env.setFetch(makeFetch({ badJsonTimes: 2 }));
    const n = env.fetchLog.length;
    assert.strictEqual(env.call('analyzeMeal', { note: '김치찌개' }).error, 'ai_bad_json');
    assert.strictEqual(env.fetchLog.filter((x, i) => i >= n && x.url.indexOf('generativelanguage') >= 0).length, 2);
  });
  t('AI 429는 ai_busy, DB 오류는 AI 추정으로 넘어감', () => {
    env.setFetch(makeFetch({ aiStatus: 429 }));
    assert.strictEqual(env.call('analyzeMeal', { note: '라면' }).error, 'ai_busy');
    env.setFetch(makeFetch({ dbOff: true }));
    Object.keys(env.cacheStore).forEach((k) => delete env.cacheStore[k]);
    const r = env.call('analyzeMeal', { note: '가짜면 먹었어' });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.items.find((x) => x.packaged).source, 'AI추정', 'DB 오류면 AI 추정');
  });
  t('하루 호출 한도: 넘으면 ai_limit, 날짜가 바뀌면 다시 셈', () => {
    env.setFetch(makeFetch());
    P.AI_DAILY_LIMIT = '2';
    P.AI_USAGE = '';
    assert.strictEqual(env.call('analyzeMeal', { note: '김치찌개' }).ok, true);
    assert.strictEqual(env.call('analyzeMeal', { note: '김치찌개' }).ok, true);
    assert.strictEqual(env.call('analyzeMeal', { note: '김치찌개' }).error, 'ai_limit');
    P.AI_USAGE = JSON.stringify({ date: '2000-01-01', count: 99 });
    assert.strictEqual(env.call('analyzeMeal', { note: '김치찌개' }).ok, true);
    delete P.AI_DAILY_LIMIT;
  });
  t('분석은 시트에 쓰지 않음, 비밀번호 틀리면 거부', () => {
    assert.strictEqual(env.sheets['식단'].rows.length, 1, '머리글만 있음');
    assert.strictEqual(env.post({ action: 'analyzeMeal', note: '김치찌개', password: 'x' }).error, 'unauthorized');
  });
  t('음식 검색: 이름이 같은 품목대표가 먼저, 제품은 제조사·1회 제공량 포함, AI 한도에 안 셈', () => {
    env.setFetch(makeFetch());
    P.AI_USAGE = '';
    const r = env.call('searchFood', { q: '라면' });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.items.map((x) => x.name), ['면류_라면', '라면_가짜면 매운맛']);
    const prod = r.items[1];
    assert.strictEqual(prod.maker, '가짜식품');
    assert.strictEqual(prod.serving, 120);
    assert.strictEqual(prod.per100['칼로리_kcal'], 420);
    assert.strictEqual(prod.per100['식이섬유_g'], '', 'DB에 없는 값은 빈칸');
    assert.strictEqual(r.items[0].serving, '');
    assert.strictEqual(P.AI_USAGE, '', 'AI 호출 아님');
    const n = env.fetchLog.length;
    env.call('searchFood', { q: '라면' });
    assert.strictEqual(env.fetchLog.length, n, '같은 검색어는 캐시');
    assert.deepStrictEqual(env.call('searchFood', { q: '없는음식' }).items, []);
    assert.strictEqual(env.call('searchFood', { q: '  ' }).error, 'invalid_query');
    const key = P.FOODDB_KEY;
    delete P.FOODDB_KEY;
    assert.strictEqual(env.call('searchFood', { q: '닭가슴살' }).error, 'fooddb_not_configured');
    P.FOODDB_KEY = key;
    env.setFetch(makeFetch({ dbOff: true }));
    assert.strictEqual(env.call('searchFood', { q: '닭가슴살' }).error, 'fooddb_failed');
    env.setFetch(makeFetch());
  });
  t('자주 먹은 음식: 최근 120일 횟수 순, 마지막 기록의 분량·100g당 값', () => {
    const today = '2026-12-30';
    const mk = (id, d, name, g, kcal) => ({ '기록ID': id, '일시': d + ' 12:00', '끼니': '점심', '음식명': name, '분량_g': g, '칼로리_kcal': kcal, '입력방법': '직접입력', '값출처': '식약처DB' });
    env.call('saveRecords', { tab: '식단', records: [
      mk('F1', '2026-12-01', '닭가슴살', 100, 109), mk('F2', '2026-12-10', '닭가슴살', 150, 163.5), mk('F3', '2026-12-20', '닭가슴살', 200, 218),
      mk('F4', '2026-12-25', '바나나', '', 90), mk('F5', '2026-12-26', '바나나', '', 95),
      mk('F6', '2026-06-01', '옛날음식', 100, 100), mk('F7', '2026-06-02', '옛날음식', 100, 100), mk('F8', '2026-06-03', '옛날음식', 100, 100), mk('F9', '2026-06-04', '옛날음식', 100, 100),
    ] });
    const r = env.call('load', { from: '2026-12-01', to: '2026-12-30', today });
    const ff = r.frequentFoods;
    assert.ok(!ff.some((x) => x.name === '옛날음식'), '120일 넘은 기록은 제외');
    const chicken = ff.find((x) => x.name === '닭가슴살');
    assert.strictEqual(ff[0].name, '닭가슴살');
    assert.strictEqual(chicken.count, 3);
    assert.strictEqual(chicken.grams, 200, '마지막 기록의 분량');
    assert.strictEqual(chicken.per100['칼로리_kcal'], 109);
    assert.strictEqual(chicken.per100['당류_g'], '', '모르는 값은 빈칸');
    const banana = ff.find((x) => x.name === '바나나');
    assert.strictEqual(banana.per100, null, '분량이 없으면 100g당 계산 안 함');
    assert.strictEqual(banana.values['칼로리_kcal'], 95);
  });
  t('aiCheck: AI·DB 키 동작과 DB 응답 필드 확인', () => {
    const r = env.call('aiCheck', { name: '쌀밥' });
    assert.strictEqual(r.ai, 'ok');
    assert.strictEqual(r.fooddb, 'ok');
    assert.strictEqual(r.sample.per100['칼로리_kcal'], 143);
    assert.deepStrictEqual(r.missingFields, []);
  });
}

// ---------------------------------------------------------------- 5단계: 코치 (가짜 AI)
{
  const { makeFetch } = require('./fake_ai');
  const { createGasEnv: make } = require('./gas_mock');
  const P = { ...props, GEMINI_API_KEY: 'fake-key', PERIOD_SHEET_ID: 'fake-period-id' };
  const env = make(CODE, P);
  env.call = (action, payload = {}) => env.post({ ...payload, action, password: PW });
  env.ctx.setupSheets();
  env.setFetch(makeFetch());
  const pss = env.addSpreadsheet('fake-period-id');
  const prec = pss.insertSheet('생리기록');
  prec.rows.push(['시작일(실제)', '종료일(실제, 선택)', '주기길이(일, 자동)', '메모'],
    [new Date('2026-11-30T00:00:00Z'), new Date('2026-12-04T00:00:00Z'), 29, '']);
  const today = '2026-12-31';
  const now = '2026-12-31 (목) 19:10';
  const coach = (message, extra = {}) => env.call('coachChat', { message, now, today, history: [], ...extra });
  const lastPrompt = () => JSON.parse(env.fetchLog[env.fetchLog.length - 1].opts.payload);

  // 가짜 기록: 오늘 식단, 최근 하체 운동, 영양제, 체중
  env.call('saveRecords', { tab: '식단', records: [
    { '기록ID': 'CM1', '일시': '2026-12-31 08:10', '끼니': '아침', '음식명': '가짜 오트밀', '분량_g': 200, '칼로리_kcal': 300, '단백질_g': 10, '입력방법': '직접입력', '값출처': '직접입력' },
    { '기록ID': 'CM2', '일시': '2026-12-20 12:00', '끼니': '점심', '음식명': '열흘전음식', '칼로리_kcal': 500, '입력방법': '직접입력', '값출처': '직접입력' },
  ] });
  env.call('saveRecords', { tab: '운동', records: [{ '기록ID': 'CE1', '일시': '2026-12-30 20:00', '종목': '런지', '부위': '하체', '세트': 3, '횟수': 12 }] });
  env.call('saveProduct', { productId: 'P-fake1', rows: [{ '제품명': '가짜 비타민D', '1회분량': '1정', '성분': '비타민D', '함량': 1000, '단위': 'IU', '복용시간': '아침', '사용여부': 'Y' }] });
  env.call('saveProfile', { items: { '코치 동물': '토끼', '코치 이름': '깡총', '코치 말투': '담백함' } });

  t('코치: 말이 없으면 거부, 비밀번호 틀리면 거부, 시트에 쓰지 않음', () => {
    assert.strictEqual(env.call('coachChat', { message: '' }).error, 'invalid_coach_input');
    assert.strictEqual(env.post({ action: 'coachChat', message: '안녕', password: 'x' }).error, 'unauthorized');
    const before = dataRows(env, '식단').length;
    assert.strictEqual(coach('점심에 김치찌개랑 밥 먹었어').ok, true);
    assert.strictEqual(dataRows(env, '식단').length, before);
  });
  t('코치: 근거는 시트 기록(오늘·최근 7일만), 이름·동물·말투를 프롬프트에 씀', () => {
    coach('오늘 어땠어?');
    const p = lastPrompt();
    const text = p.contents[0].parts[0].text;
    const sys = p.systemInstruction.parts[0].text;
    assert.ok(text.indexOf('가짜 오트밀') >= 0, '오늘 식단');
    assert.ok(text.indexOf('런지(하체)') >= 0, '최근 운동 부위');
    assert.ok(text.indexOf('열흘전음식') < 0, '7일 넘은 기록은 안 보냄');
    assert.ok(text.indexOf('P-fake1') >= 0, '영양제 목록');
    assert.ok(sys.indexOf('깡총') >= 0 && sys.indexOf('토끼') >= 0 && sys.indexOf('담백함') >= 0);
    assert.ok(sys.indexOf('기록이 없음') >= 0, '없으면 없다고 답하는 규칙');
  });
  t('코치: 먹은 말은 식단 카드용 음식(100g당 값)으로, 모르는 값은 빈칸', () => {
    const r = coach('점심에 김치찌개랑 밥 먹었어');
    assert.ok(r.meal && r.meal.items.length >= 2);
    assert.strictEqual(r.meal.items[0].source, 'AI추정');
    assert.strictEqual(r.meal.items[0].per100['당류_g'], '');
    assert.strictEqual(r.meal.when.meal, '점심');
  });
  t('코치: 사진만 보내도 식단으로 정리하고 사진은 AI에만 보냄', () => {
    const IMG = Buffer.from('가짜 사진').toString('base64');
    const r = env.call('coachChat', { message: '', image: IMG, mime: 'image/jpeg', now, today });
    assert.ok(r.meal && r.meal.items.length === 3);
    assert.strictEqual(lastPrompt().contents[0].parts[1].inline_data.data, IMG);
  });
  t('코치: 체중·인바디·운동·영양제·메모를 기록 후보로 뽑음 (목록에 없는 영양제는 버림)', () => {
    const r = coach('체중 63.4 인바디도 쟀어. 스쿼트 했어. 비타민 먹었고 메모해 줘 오늘 컨디션 좋음');
    assert.strictEqual(r.body['체중_kg'], 63.4);
    assert.strictEqual(r.body['기초대사량_kcal'], 1650);
    assert.strictEqual(r.body['골격근량_kg'], 32.1);
    assert.strictEqual(r.body['체지방량_kg'], '', '없는 값은 빈칸');
    assert.strictEqual(r.exercises[0]['종목'], '스쿼트');
    assert.strictEqual(r.exercises[0]['부위'], '하체');
    assert.deepStrictEqual(r.supplements.map((x) => x['제품ID']), ['P-fake1']);
    assert.ok(r.memo && r.memo.text.indexOf('컨디션') >= 0);
  });
  t('코치: 고민 10개 모두 이유·양·대체 동작이 붙은 추천 2~3개, 최근 많이 한 부위(하체)는 피함', () => {
    const worries = ['허리가 뻐근해', '20분밖에 없어', '오늘 뭐 할까 추천해 줘', '상체 운동 하고 싶어', '피곤한데 가볍게 할 거',
      '살 빼려면 뭐가 좋아? 추천', '근육 늘리고 싶어', '스트레칭 알려 줘', '자세가 구부정해서 고치고 싶어', '10분만 운동할래'];
    worries.forEach((w) => {
      const r = coach(w);
      assert.ok(r.recommendations.length >= 2 && r.recommendations.length <= 3, w + ': 추천 수 ' + r.recommendations.length);
      r.recommendations.forEach((x) => {
        assert.ok(x.reason && x.amount && x.alt, w + ': 이유·양·대체');
        assert.notStrictEqual(x.part, '하체', w + ': 최근 하체 기록이 있어 피함');
      });
    });
  });
  t('코치: 심한 통증 문장은 AI 없이 진료 권고, 추천 없음, 한도도 안 씀', () => {
    const severe = ['허리가 너무 아파서 못 움직이겠어', '무릎이 2주째 아파', '다리가 저려', '발목이 퉁퉁 부었어', '운동하다 가슴이 조여', '어깨 통증이 점점 심해져'];
    P.AI_USAGE = '';
    const calls = env.fetchLog.length;
    severe.forEach((m) => {
      const r = coach(m + ' 운동 추천해 줘');
      assert.strictEqual(r.safety, true, m);
      assert.strictEqual(r.recommendations.length, 0, m);
      assert.ok(/진료|병원/.test(r.reply), m);
      assert.strictEqual(r.mood, '걱정');
    });
    assert.strictEqual(env.fetchLog.length, calls, 'AI 호출 없음');
    assert.strictEqual(P.AI_USAGE, '');
  });
  t('코치: 가벼운 뻐근함은 추천함, AI가 심하다고 보면 추천을 버림', () => {
    assert.ok(coach('목이 좀 뻐근해').recommendations.length >= 2);
    const r = coach('AI판단심함 추천해 줘');
    assert.strictEqual(r.safety, true);
    assert.strictEqual(r.recommendations.length, 0);
  });
  t('코치: 표정은 정해진 5가지만', () => {
    assert.strictEqual(coach('오늘 운동 성공했어').mood, '칭찬');
    assert.strictEqual(coach('이상한기분').mood, '기본');
  });
  t('코치: 한도를 같이 씀', () => {
    P.AI_DAILY_LIMIT = '1';
    P.AI_USAGE = '';
    assert.strictEqual(coach('안녕').ok, true);
    assert.strictEqual(coach('안녕').error, 'ai_limit');
    delete P.AI_DAILY_LIMIT;
    P.AI_USAGE = '';
  });
  t('코치: 야간 모드면 낮 12시 전 기록은 전날 하루로 묶음', () => {
    env.call('saveRecords', { tab: '식단', records: [{ '기록ID': 'CM3', '일시': '2027-01-01 03:00', '끼니': '저녁', '음식명': '새벽야식', '칼로리_kcal': 400, '입력방법': '직접입력', '값출처': '직접입력' }] });
    coach('오늘 뭐 먹었지', { night: true });
    const ctx = JSON.parse(lastPrompt().contents[0].parts[0].text.match(/\[시트 기록\]\n(.*)\n/)[1]);
    assert.ok(ctx['오늘']['식단'].some((m) => m['음식명'] === '새벽야식'), '1일 03시는 31일 하루');
    assert.ok(!ctx['오늘']['식단'].some((m) => m['음식명'] === '가짜 오트밀'), '31일 08시는 30일 하루');
    coach('오늘 뭐 먹었지');
    const ctx2 = JSON.parse(lastPrompt().contents[0].parts[0].text.match(/\[시트 기록\]\n(.*)\n/)[1]);
    assert.ok(ctx2['오늘']['식단'].some((m) => m['음식명'] === '가짜 오트밀'));
  });
  t('코치: 생리 시작·끝을 뽑고 트래커에 시작일·종료일만 씀', () => {
    const r = coach('오늘 생리 시작했어');
    assert.deepStrictEqual(r.period, { kind: 'start', date: '2026-12-31' });
    const s1 = env.call('savePeriod', { kind: 'start', date: '2026-12-31' });
    assert.strictEqual(s1.ok, true);
    const row = prec.rows[prec.rows.length - 1];
    assert.strictEqual(row[0], '2026-12-31');
    assert.strictEqual(row[2], undefined, '3열(주기길이)은 건드리지 않음');
    assert.strictEqual(env.call('savePeriod', { kind: 'start', date: '2027-01-02' }).already, true, '진행 중이면 같은 생리');
    assert.strictEqual(prec.rows.length, 3);
    const e = env.call('savePeriod', { kind: 'end', date: '2027-01-04' });
    assert.strictEqual(e.start, '2026-12-31');
    assert.strictEqual(prec.rows[2][1], '2027-01-04');
    assert.ok(e.period.records.some((x) => x.start === '2026-12-31' && x.end === '2027-01-04'));
    assert.strictEqual(env.call('savePeriod', { kind: 'end', date: '2027-03-01' }).error, 'period_no_open');
    assert.strictEqual(env.call('savePeriod', { kind: 'x', date: '2027-03-01' }).error, 'invalid_period');
    assert.strictEqual(env.post({ action: 'savePeriod', kind: 'start', date: '2027-03-01', password: 'x' }).error, 'unauthorized');
  });
}
{
  const env = fresh();
  t('코치: 트래커가 없으면 생리 기록 후보를 안 내고 savePeriod는 period_not_configured', () => {
    assert.strictEqual(env.call('savePeriod', { kind: 'start', date: '2026-12-31' }).error, 'period_not_configured');
  });
}

console.log(`\n${pass}개 통과, ${failed}개 실패`);
process.exit(failed ? 1 : 0);
