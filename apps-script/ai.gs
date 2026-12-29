/**
 * AI 호출 전용 파일 (Gemini API).
 *
 * AI 서비스를 바꿀 때는 이 파일만 고침. 화면과 시트 코드는 그대로 둠.
 * 스크립트 속성에서 읽는 값:
 *   GEMINI_API_KEY : Google AI Studio에서 만든 키 (필수)
 *   GEMINI_MODEL   : 쓸 모델 (선택, 기본 DEFAULT_GEMINI_MODEL)
 * 키는 코드와 저장소에 넣지 않음.
 *
 * AI 규칙 (지시서 4-2·6장, 2026-12-30 사용자 결정으로 AI 추정 우선):
 * - 음식명·분량·영양값을 AI가 추정함(조리법 반영). 영양성분표가 공개된 가공식품만
 *   식약처 DB에서 찾고(Code.gs), 못 찾으면 AI 추정값을 씀
 * - 응답은 정해진 JSON 형식으로 받고, 형식이 틀리면 1회만 다시 요청함
 */

// 무료 등급에서 사진을 읽을 수 있는 가벼운 모델 (2026-12-30 요금 페이지 기준 제안값). 스크립트 속성으로 바꿀 수 있음
const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite'; // 2.5-flash-lite는 새 사용자에게 막힘(2026-12 확인)
const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models/';

// 지시서 4-2 기본 환산값
const MEAL_SYSTEM_PROMPT = [
  '너는 한국어 식단 기록 도우미다. 사진과 사용자의 말에서 "실제로 먹은" 음식과 분량(g)만 정리한다.',
  '규칙:',
  '1. 음식별로 나눈다. 반찬도 각각 한 항목이다. 음식명은 흔한 한국어 이름으로 쓴다.',
  '2. packaged: 영양성분표가 공개된 가공식품·제품(라면·과자·음료·아이스크림·편의점 도시락·즉석식품 등)이면 true, 집밥·식당·직접 조리한 음식이면 false.',
  '   packaged=true면 searchName에 제품명(브랜드 없이 제품 이름만, 예: "신라면", "바나나맛우유")을, false면 짧은 일반 이름을 쓴다.',
  '3. 사용자의 말이 사진과 다르면 말을 우선한다. 안 먹었다고 한 음식은 eaten=false로 남긴다(목록에서 빼지 않는다).',
  '4. 언급하지 않은 음식은 사진에서 추정한 양을 그대로 둔다.',
  '5. "두 숟가락", "반 공기" 같은 표현은 g으로 바꾸고 conversion에 "밥 두 숟가락 → 40g"처럼 적는다. 사용자에게 g을 묻지 않는다.',
  '   기본 환산: 밥 1공기 210g, 밥 1숟가락 20g, 국·탕 1인분 250g, 찌개 1인분 200g, 배추김치 1회분 40g. 표에 없으면 추정한다.',
  '6. grams는 가장 그럴듯한 값, gramsMin·gramsMax는 추정 범위다. 확실하면 셋을 같게 둔다.',
  '7. 먹은 음식마다 est를 반드시 채운다(이 값이 기록에 그대로 쓰인다): grams만큼 먹은 양 "전체"의 kcal, carb(탄수화물 g), protein(단백질 g), fat(지방 g), sugar(당류 g), sodium(나트륨 mg), fiber(식이섬유 g). 100g당이 아니다.',
  '   흔한 음식은 일반적인 영양 성분표 수준으로 추정할 수 있으므로 kcal·carb·protein·fat은 숫자로 채운다. 정말 짐작할 수 없는 항목만 null. 모른다고 0을 넣지 않는다.',
  '   조리법을 반영한다: 굽기·볶기·튀기기는 흡수된 기름을, 양념·소스가 보이거나 말했으면 그것도 포함한다.',
  '   eaten=false인 음식도 est는 원래 양 기준으로 채운다.',
  '13. summary: 무엇을 봤고 무엇을 가정했는지 1~3문장, 120자 안쪽 한국어로 쓴다. 예: "두부 반 모(약 150g)를 구운 것으로 봤고 기름 1작은술을 포함했음. 간장은 안 보여서 뺐음."',
  '8. 소스·기름·음료처럼 사진에 안 보이는데 양이 크게 달라질 수 있으면 question에 한 번만 짧게 묻는다. 아니면 question은 빈 문자열.',
  '9. 현재 확인 카드(previous)가 주어지면 먼저 사용자의 말이 그 카드를 고치는 말인지, 다른 때 먹은 새 식사인지 판단한다.',
  '   고치는 말("밥은 반만", "우유는 안 마셨어", "아 저녁이었어"): newMeal=false, 말을 그 목록에 적용한 "전체 목록"을 돌려준다.',
  '   새 식사("저녁엔 라면 먹었어", "3시쯤 커피 한 잔", 카드에 없는 음식을 다른 때 먹었다고 함): newMeal=true, items에는 새로 먹은 음식만 넣고 when은 그 식사의 때로 적는다.',
  '   previous가 없으면 newMeal=true.',
  '10. 어떤 음식을 말하는지 불분명할 때만 question으로 되묻는다.',
  '11. 질병 진단이나 극단적 절식 안내는 하지 않는다.',
  '12. 사용자가 먹은 때를 말하면 when에 적는다. 말하지 않은 칸은 빈 문자열이다.',
  '   date: YYYY-MM-DD. "어제", "그저께", "월요일" 같은 말은 메시지 첫 줄의 지금 날짜 기준으로 계산한다.',
  '   time: HH:MM 24시간. "3시쯤"처럼 오전·오후가 없으면 문맥과 지금 시각으로 판단한다(지금보다 미래가 되지 않게). "점심에"처럼 시각이 없으면 빈 문자열.',
  '   meal: 아침·점심·저녁·간식 중 사용자가 직접 말한 것만. 말하지 않았으면 빈 문자열.',
].join('\n');

// Gemini responseSchema (OpenAPI 부분 집합)
const MEAL_SCHEMA = {
  type: 'OBJECT',
  properties: {
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING' },
          searchName: { type: 'STRING' },
          grams: { type: 'NUMBER' },
          gramsMin: { type: 'NUMBER' },
          gramsMax: { type: 'NUMBER' },
          eaten: { type: 'BOOLEAN' },
          conversion: { type: 'STRING' },
          packaged: { type: 'BOOLEAN' },
          est: {
            type: 'OBJECT',
            properties: {
              kcal: { type: 'NUMBER', nullable: true },
              carb: { type: 'NUMBER', nullable: true },
              protein: { type: 'NUMBER', nullable: true },
              fat: { type: 'NUMBER', nullable: true },
              sugar: { type: 'NUMBER', nullable: true },
              sodium: { type: 'NUMBER', nullable: true },
              fiber: { type: 'NUMBER', nullable: true },
            },
            // 필수로 두지 않으면 모델이 칸을 빼먹을 수 있음 (실제 앱에서 탄단지당이 비어 고침). 모를 때는 null 허용
            required: ['kcal', 'carb', 'protein', 'fat', 'sugar', 'sodium', 'fiber'],
          },
        },
        required: ['name', 'searchName', 'grams', 'gramsMin', 'gramsMax', 'eaten', 'conversion', 'packaged', 'est'],
      },
    },
    question: { type: 'STRING' },
    summary: { type: 'STRING' },
    newMeal: { type: 'BOOLEAN' },
    when: {
      type: 'OBJECT',
      properties: { date: { type: 'STRING' }, time: { type: 'STRING' }, meal: { type: 'STRING' } },
      required: ['date', 'time', 'meal'],
    },
  },
  required: ['items', 'summary', 'question', 'newMeal', 'when'],
};

/**
 * 사진(선택)과 사용자의 말(선택), 현재 확인 카드(선택)로 음식 목록을 만듦.
 * @return {{items: Array, question: string}}
 */
function aiAnalyzeMeal_(input) {
  const parts = [];
  let text = '지금: ' + input.now + '\n\n';
  if (input.previous && input.previous.length) {
    text += '현재 확인 카드(previous):\n' + JSON.stringify(input.previous) + '\n\n';
  }
  text += input.note ? '사용자의 말: ' + input.note : '사용자의 말: (없음. 사진만 보고 정리)';
  parts.push({ text: text });
  if (input.image) parts.push({ inline_data: { mime_type: input.mime || 'image/jpeg', data: input.image } });

  const out = geminiJson_(MEAL_SYSTEM_PROMPT, parts, MEAL_SCHEMA);
  if (!out || !Array.isArray(out.items)) aiFail_('ai_bad_json');
  return { items: out.items, question: typeof out.question === 'string' ? out.question : '', when: out.when || {}, newMeal: out.newMeal === true,
    summary: typeof out.summary === 'string' ? out.summary : '' };
}

/**
 * 편집기에서 ▶ 실행하는 점검: 글만으로 분석해 AI가 돌려준 원래 값(est 포함)을 로그에 보여 줌.
 * 하루 AI 한도에는 세지 않음. 시트에 쓰지 않음.
 */
function checkMeal() {
  const out = aiAnalyzeMeal_({ note: '어제 1시쯤 콩나물국밥 한 그릇이랑 깍두기 조금 먹었어', previous: [],
    now: Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd (E) HH:mm') });
  console.log(geminiModel_() + '\n' + JSON.stringify(out, null, 2));
}

/** 키·모델이 동작하는지 짧게 확인함 (설정 점검용) */
function aiPing_() {
  const out = geminiJson_('짧게 답한다.', [{ text: '{"ok": true}만 그대로 돌려줘.' }],
    { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } }, required: ['ok'] });
  return { ok: !!(out && out.ok), model: geminiModel_() };
}

function geminiModel_() {
  return PropertiesService.getScriptProperties().getProperty('GEMINI_MODEL') || DEFAULT_GEMINI_MODEL;
}

/** JSON 응답을 받음. 형식이 틀리면 1회만 다시 요청함 */
function geminiJson_(system, parts, schema) {
  const key = PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY');
  if (!key) aiFail_('ai_not_configured', 'GEMINI_API_KEY');
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: parts }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0.2 },
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = UrlFetchApp.fetch(GEMINI_URL + encodeURIComponent(geminiModel_()) + ':generateContent', {
      method: 'post',
      contentType: 'application/json',
      headers: { 'x-goog-api-key': key },
      payload: JSON.stringify(body),
      muteHttpExceptions: true,
    });
    const code = res.getResponseCode();
    if (code === 429) aiFail_('ai_busy', 'AI 무료 한도 초과 또는 너무 잦은 요청');
    if (code === 400 || code === 403 || code === 404) {
      console.error('Gemini ' + code + ' ' + res.getContentText().slice(0, 500));
      aiFail_('ai_failed', 'HTTP ' + code + (code === 404 ? ' (모델 이름 확인)' : code === 403 ? ' (키 확인)' : ''));
    }
    if (code >= 500) {
      if (attempt === 0) continue;
      aiFail_('ai_failed', 'HTTP ' + code);
    }
    try {
      const data = JSON.parse(res.getContentText());
      const t = data.candidates[0].content.parts.map((p) => p.text || '').join('');
      return JSON.parse(t);
    } catch (e) {
      console.error('Gemini JSON 형식 오류 (' + (attempt + 1) + '회)');
    }
  }
  aiFail_('ai_bad_json');
  return null;
}

function aiFail_(code, detail) {
  const e = new Error(code);
  e.userError = code;
  e.detail = detail;
  throw e;
}
