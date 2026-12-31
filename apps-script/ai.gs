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
// 식단 정리 규칙. 사진·글 식단 분석과 코치 채팅에서 같이 씀
const MEAL_RULES = [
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
];
const MEAL_SYSTEM_PROMPT = [
  '너는 한국어 식단 기록 도우미다. 사진과 사용자의 말에서 "실제로 먹은" 음식과 분량(g)만 정리한다.',
  '규칙:',
].concat(MEAL_RULES).join('\n');

// Gemini responseSchema (OpenAPI 부분 집합)
const MEAL_ITEM_SCHEMA = {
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
};
const WHEN_SCHEMA = {
  type: 'OBJECT',
  properties: { date: { type: 'STRING' }, time: { type: 'STRING' }, meal: { type: 'STRING' } },
  required: ['date', 'time', 'meal'],
};
const MEAL_SCHEMA = {
  type: 'OBJECT',
  properties: {
    items: { type: 'ARRAY', items: MEAL_ITEM_SCHEMA },
    question: { type: 'STRING' },
    summary: { type: 'STRING' },
    newMeal: { type: 'BOOLEAN' },
    when: WHEN_SCHEMA,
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

// ---------------------------------------------------------------------------
// 헬스 코치 (5단계, 지시서 3장 코치 캐릭터·4-4·4-5·6장)
// ---------------------------------------------------------------------------

const COACH_RULES = [
  '답하기:',
  'A1. reply는 3문장 이내 한국어. 말투가 "다정함"이면 따뜻하고 부드럽게(반말 섞인 친근한 말), "담백함"이면 짧고 사실 위주로 쓴다. 이모지는 쓰지 않는다.',
  'A2. 기록 근거는 [시트 기록] JSON뿐이다. 거기 없는 사실(먹은 것, 체중, 운동)을 지어내지 않는다. 물어본 기록이 없으면 "기록이 없음"이라고 말한다.',
  'A3. 목표·오늘 기록·최근 7일 추세를 근거로 구체적인 숫자를 들어 말한다(예: "오늘 단백질 52g, 목표까지 66g 남음").',
  'A4. 과식·미기록을 혼내거나 실망하지 않는다. 다음에 할 수 있는 작은 행동을 제안한다.',
  'A5. 질병 진단, 약과 영양제를 같이 먹어도 되는지 판단, 극단적 절식(하루 1000kcal 미만 등) 안내는 하지 않고 의사·약사 상담을 권한다.',
  'A6. mood: 잘한 일을 말하면 "칭찬", 통증·스트레스·컨디션 저하면 "걱정", 분석·계산·질문에 답하면 "생각 중", 쉬는 날·잠·회복 이야기면 "휴식", 그 밖은 "기본".',
  'A7. quickReplies: 사용자가 바로 누를 만한 다음 말 0~3개(각 15자 안쪽). 예: "저녁 메뉴 추천해 줘", "오늘 운동 추천".',
  '',
  '기록 뽑기 (사용자가 이미 "한" 일만. 계획·바람·질문은 기록하지 않는다):',
  'B1. 먹은 음식이 있으면 meal.has=true로 하고 아래 [식단 정리 규칙]을 따른다. 음식 사진이 오면 먹은 것으로 본다. 아니면 meal.has=false, items는 빈 배열.',
  'B2. 운동을 했다고 하면 exercises에 종목별로 넣는다. part는 가슴·등·어깨·팔·하체·코어·전신·유산소·기타 중 하나. 모르는 숫자는 null. date·time은 한 때(말하지 않았으면 빈 문자열).',
  'B3. 체중이나 인바디(체성분) 값을 말하거나 체중계·인바디·바이오그램 화면 사진을 보내면 body.has=true로 값을 옮긴다. 보이지 않는 값은 null. date는 말하지 않았으면 빈 문자열.',
  'B4. 영양제를 먹었다고 하면 [시트 기록]의 영양제목록에서 맞는 제품ID를 supplements에 넣는다. 목록에 없는 제품은 넣지 말고 reply에서 영양제 관리에 먼저 추가하라고 말한다.',
  'B5. 생리를 시작했다/끝났다고 하면 period.has=true, kind는 start 또는 end, date는 그날(말하지 않았으면 빈 문자열). 생리가 "연동 안 됨"이면 넣지 않는다.',
  'B6. "메모해 줘", "기록해 둬"처럼 하루 메모를 남겨 달라고 하거나 컨디션·기분을 적어 달라고 하면 memo.has=true, text에 짧게 정리한다.',
  'B7. 기록을 뽑았으면 reply에서 "확인 카드에서 저장을 눌러 줘"처럼 확인을 부탁한다. 저장했다고 말하지 않는다.',
  'B8. 날짜: "어제", "월요일" 등은 [지금]의 달력 날짜 기준으로 계산한다. 체중·인바디·메모는 날짜를 말하지 않으면 빈 문자열(화면이 오늘 하루로 넣음).',
  '',
  '운동 추천 (지시서 4-4):',
  'C1. 고민("허리가 뻐근해", "20분밖에 없어", "하체 하고 싶어")을 말하거나 운동 추천을 부탁하면 recommendations에 2~3개를 넣는다. 그 밖에는 빈 배열.',
  'C2. 각 추천: name, part, reason(왜 지금 이 운동인지 1문장. 고민이나 최근 기록과 연결), sets·reps 또는 minutes, amount("3세트 × 12회", "20분"처럼 사람이 읽는 양), alt(힘들거나 기구가 없을 때 대체 동작).',
  'C3. 최근 7일 운동 기록에서 많이 한 부위는 피하고 덜 한 부위를 고른다. 운동 환경(없으면 집·맨몸)에서 할 수 있는 것만. 피할 동작은 넣지 않는다.',
  'C4. 시간을 말하면 전체 시간이 그 안에 들어가게 한다.',
  'C5. 가벼운 뻐근함·뭉침은 스트레칭·가동성 운동을 추천하고, 통증이 생기면 멈추라고 한다. pain="mild".',
  'C6. 통증이 심하거나 오래가거나 저림·붓기·감각 이상·가슴 통증·호흡 곤란이 있으면 pain="severe", recommendations는 빈 배열, reply에서 운동을 쉬고 진료를 권한다. 통증 이야기가 없으면 pain="none".',
];

const COACH_SCHEMA = {
  type: 'OBJECT',
  properties: {
    reply: { type: 'STRING' },
    mood: { type: 'STRING', enum: ['기본', '생각 중', '칭찬', '걱정', '휴식'] },
    pain: { type: 'STRING', enum: ['none', 'mild', 'severe'] },
    quickReplies: { type: 'ARRAY', items: { type: 'STRING' } },
    meal: {
      type: 'OBJECT',
      properties: {
        has: { type: 'BOOLEAN' },
        items: { type: 'ARRAY', items: MEAL_ITEM_SCHEMA },
        summary: { type: 'STRING' },
        question: { type: 'STRING' },
        newMeal: { type: 'BOOLEAN' },
        when: WHEN_SCHEMA,
      },
      required: ['has', 'items', 'summary', 'question', 'newMeal', 'when'],
    },
    exercises: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING' }, part: { type: 'STRING' },
          sets: { type: 'NUMBER', nullable: true }, reps: { type: 'NUMBER', nullable: true },
          weightKg: { type: 'NUMBER', nullable: true }, minutes: { type: 'NUMBER', nullable: true },
          km: { type: 'NUMBER', nullable: true }, note: { type: 'STRING' },
          date: { type: 'STRING' }, time: { type: 'STRING' },
        },
        required: ['name', 'part', 'sets', 'reps', 'weightKg', 'minutes', 'km', 'note', 'date', 'time'],
      },
    },
    body: {
      type: 'OBJECT',
      properties: {
        has: { type: 'BOOLEAN' }, date: { type: 'STRING' },
        weightKg: { type: 'NUMBER', nullable: true }, muscleKg: { type: 'NUMBER', nullable: true },
        fatKg: { type: 'NUMBER', nullable: true }, fatPct: { type: 'NUMBER', nullable: true },
        bmr: { type: 'NUMBER', nullable: true }, visceral: { type: 'NUMBER', nullable: true },
      },
      required: ['has', 'date', 'weightKg', 'muscleKg', 'fatKg', 'fatPct', 'bmr', 'visceral'],
    },
    supplements: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { productId: { type: 'STRING' }, qty: { type: 'NUMBER', nullable: true }, date: { type: 'STRING' }, time: { type: 'STRING' } },
        required: ['productId', 'qty', 'date', 'time'],
      },
    },
    period: {
      type: 'OBJECT',
      properties: { has: { type: 'BOOLEAN' }, kind: { type: 'STRING', enum: ['start', 'end', 'none'] }, date: { type: 'STRING' } },
      required: ['has', 'kind', 'date'],
    },
    memo: {
      type: 'OBJECT',
      properties: { has: { type: 'BOOLEAN' }, date: { type: 'STRING' }, text: { type: 'STRING' } },
      required: ['has', 'date', 'text'],
    },
    recommendations: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING' }, part: { type: 'STRING' }, reason: { type: 'STRING' },
          sets: { type: 'NUMBER', nullable: true }, reps: { type: 'NUMBER', nullable: true },
          minutes: { type: 'NUMBER', nullable: true }, amount: { type: 'STRING' }, alt: { type: 'STRING' },
        },
        required: ['name', 'part', 'reason', 'sets', 'reps', 'minutes', 'amount', 'alt'],
      },
    },
  },
  required: ['reply', 'mood', 'pain', 'quickReplies', 'meal', 'exercises', 'body', 'supplements', 'period', 'memo', 'recommendations'],
};

/**
 * 코치 답과 기록·추천을 한 번의 AI 호출로 받음.
 * input: { coach{animal,name,tone}, now, today, night, context, history[{role,text}], message, image, mime, previousMeal }
 */
function aiCoach_(input) {
  const c = input.coach;
  const system = [
    '너는 "' + c.name + '"라는 이름의 ' + c.animal + ' 캐릭터 헬스 코치다. 사용자 한 명의 식단·운동·체중 기록을 함께 보는 메신저 코치다.',
    '말투: ' + c.tone + '.',
  ].concat(COACH_RULES, ['', '[식단 정리 규칙] (meal에 적용. previous는 "현재 식단 카드")'], MEAL_RULES).join('\n');

  let text = '[지금] ' + input.now + (input.night ? ' (야간 근무 모드: 하루를 낮 12시~다음 날 낮 12시로 봄)' : '') + '\n';
  text += '[오늘 하루 기준 날짜] ' + input.today + '\n\n';
  text += '[시트 기록]\n' + JSON.stringify(input.context) + '\n\n';
  if (input.previousMeal && input.previousMeal.length) {
    text += '[현재 식단 카드(previous)]\n' + JSON.stringify(input.previousMeal) + '\n\n';
  }
  if (input.history && input.history.length) {
    text += '[최근 대화]\n' + input.history.map((h) => h.role + ': ' + h.text).join('\n') + '\n\n';
  }
  text += '[사용자의 새 말] ' + (input.message || '(말 없음. 사진만 보냄)');
  const parts = [{ text: text }];
  if (input.image) parts.push({ inline_data: { mime_type: input.mime || 'image/jpeg', data: input.image } });

  const out = geminiJson_(system, parts, COACH_SCHEMA);
  if (!out || typeof out.reply !== 'string') aiFail_('ai_bad_json');
  return out;
}

/**
 * 편집기에서 ▶ 실행하는 점검: 고민 하나로 코치 답을 받아 로그에 보여 줌. 시트에 쓰지 않음. 한도에 세지 않음.
 */
function checkCoach() {
  const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  const ctx = coachContext_(today, false);
  const out = aiCoach_({
    coach: coachPersona_(ctx.profile), now: Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd (E) HH:mm'),
    today: today, night: false, context: ctx.forAi, history: [], message: '허리가 좀 뻐근한데 20분 운동 추천해 줘', previousMeal: [],
  });
  console.log(geminiModel_() + '\n' + JSON.stringify(out, null, 2));
}
