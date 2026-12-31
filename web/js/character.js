// 코치 캐릭터 (지시서 3장): 반투명 젤리 질감의 둥근 동물 5종 × 표정 5종. 직접 그린 SVG.
// 혼내거나 실망하는 표정은 만들지 않음. 기존 캐릭터를 닮지 않게 단순한 도형으로만 그림.

export const ANIMALS = ['수달', '토끼', '고양이', '곰', '레서판다'];
export const MOODS = ['기본', '생각 중', '칭찬', '걱정', '휴식'];
export const TONES = ['다정함', '담백함'];

// 동물별 색: 몸, 진한 곳(귀 안·코), 주둥이
const LOOK = {
  수달: { body: '#b98d6c', deep: '#7a5640', muzzle: '#f3e6d8' },
  토끼: { body: '#ead7e0', deep: '#e79bb5', muzzle: '#fbf3f6' },
  고양이: { body: '#a9b6c6', deep: '#e4a0a8', muzzle: '#eef1f5' },
  곰: { body: '#9c6f52', deep: '#5e3f2c', muzzle: '#e4cdb6' },
  레서판다: { body: '#d8763f', deep: '#6b3a22', muzzle: '#fbf1e6' },
};

let seq = 0;

/** 코치 그림 SVG 문자열. animal·mood가 목록에 없으면 수달·기본 */
export function coachSvg(animal, mood, { label } = {}) {
  const a = LOOK[animal] ? animal : '수달';
  const m = MOODS.includes(mood) ? mood : '기본';
  const c = LOOK[a];
  const id = `cj${++seq}`; // 같은 화면에 여러 개여도 색이 섞이지 않게 그라데이션 id를 따로 둠
  return `<svg class="coach-svg" viewBox="0 0 100 100" ${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'}>
    <defs>
      <radialGradient id="${id}b" cx="35%" cy="30%" r="80%">
        <stop offset="0" stop-color="#fff" stop-opacity="0.75"/>
        <stop offset="0.35" stop-color="${c.body}" stop-opacity="0.82"/>
        <stop offset="1" stop-color="${c.body}" stop-opacity="0.98"/>
      </radialGradient>
    </defs>
    <ellipse cx="50" cy="93" rx="26" ry="4" fill="#000" opacity="0.08"/>
    ${ears(a, c, id)}
    <ellipse cx="50" cy="56" rx="37" ry="34" fill="url(#${id}b)" stroke="#fff" stroke-opacity="0.7" stroke-width="1.5"/>
    ${faceMarks(a, c)}
    <ellipse cx="50" cy="69" rx="${a === '토끼' ? 15 : 18}" ry="${a === '토끼' ? 10 : 12}" fill="${c.muzzle}" opacity="0.92"/>
    ${face(a, m, c)}
    <ellipse cx="34" cy="34" rx="11" ry="6" fill="#fff" opacity="0.55" transform="rotate(-25 34 34)"/>
    <circle cx="25" cy="44" r="2.4" fill="#fff" opacity="0.6"/>
    ${extras(m)}
  </svg>`;
}

function ears(a, c, id) {
  if (a === '토끼') {
    return `<ellipse cx="37" cy="20" rx="8" ry="20" fill="url(#${id}b)" stroke="#fff" stroke-opacity="0.7" stroke-width="1.2" transform="rotate(-8 37 20)"/>
      <ellipse cx="63" cy="20" rx="8" ry="20" fill="url(#${id}b)" stroke="#fff" stroke-opacity="0.7" stroke-width="1.2" transform="rotate(8 63 20)"/>
      <ellipse cx="37" cy="22" rx="3.5" ry="13" fill="${c.deep}" opacity="0.55" transform="rotate(-8 37 22)"/>
      <ellipse cx="63" cy="22" rx="3.5" ry="13" fill="${c.deep}" opacity="0.55" transform="rotate(8 63 22)"/>`;
  }
  if (a === '고양이') {
    return `<path d="M18 40 L24 12 L44 28 Z" fill="url(#${id}b)" stroke="#fff" stroke-opacity="0.7" stroke-width="1.2" stroke-linejoin="round"/>
      <path d="M82 40 L76 12 L56 28 Z" fill="url(#${id}b)" stroke="#fff" stroke-opacity="0.7" stroke-width="1.2" stroke-linejoin="round"/>
      <path d="M24 33 L26 19 L36 28 Z" fill="${c.deep}" opacity="0.6"/>
      <path d="M76 33 L74 19 L64 28 Z" fill="${c.deep}" opacity="0.6"/>`;
  }
  if (a === '레서판다') {
    return `<path d="M15 38 Q16 14 38 24 Z" fill="url(#${id}b)" stroke="#fff" stroke-opacity="0.8" stroke-width="2.5" stroke-linejoin="round"/>
      <path d="M85 38 Q84 14 62 24 Z" fill="url(#${id}b)" stroke="#fff" stroke-opacity="0.8" stroke-width="2.5" stroke-linejoin="round"/>
      <path d="M21 33 Q22 21 32 26 Z" fill="${c.deep}" opacity="0.65"/>
      <path d="M79 33 Q78 21 68 26 Z" fill="${c.deep}" opacity="0.65"/>`;
  }
  const r = a === '곰' ? 11 : 8;
  const y = a === '곰' ? 28 : 31;
  return `<circle cx="${a === '곰' ? 22 : 21}" cy="${y}" r="${r}" fill="url(#${id}b)" stroke="#fff" stroke-opacity="0.7" stroke-width="1.2"/>
    <circle cx="${a === '곰' ? 78 : 79}" cy="${y}" r="${r}" fill="url(#${id}b)" stroke="#fff" stroke-opacity="0.7" stroke-width="1.2"/>
    <circle cx="${a === '곰' ? 22 : 21}" cy="${y}" r="${r - 4.5}" fill="${c.deep}" opacity="0.45"/>
    <circle cx="${a === '곰' ? 78 : 79}" cy="${y}" r="${r - 4.5}" fill="${c.deep}" opacity="0.45"/>`;
}

// 레서판다의 흰 눈썹·볼 무늬
function faceMarks(a) {
  if (a !== '레서판다') return '';
  return `<ellipse cx="36" cy="42" rx="6" ry="3" fill="#fff" opacity="0.85"/>
    <ellipse cx="64" cy="42" rx="6" ry="3" fill="#fff" opacity="0.85"/>
    <ellipse cx="27" cy="64" rx="9" ry="7" fill="#fff" opacity="0.8"/>
    <ellipse cx="73" cy="64" rx="9" ry="7" fill="#fff" opacity="0.8"/>`;
}

function face(a, m, c) {
  const ink = '#2a2a2e';
  const nose = a === '고양이' || a === '토끼'
    ? `<path d="M46.5 62 h7 l-3.5 4 z" fill="${c.deep}"/>`
    : `<ellipse cx="50" cy="63" rx="5" ry="3.6" fill="${ink}"/><ellipse cx="48.6" cy="62" rx="1.6" ry="0.9" fill="#fff" opacity="0.7"/>`;
  const whiskers = a === '수달' || a === '고양이'
    ? `<g stroke="${ink}" stroke-width="1" stroke-linecap="round" opacity="0.55">
        <path d="M33 66 l-11 -2 M33 70 l-11 2 M67 66 l11 -2 M67 70 l11 2"/></g>` : '';
  const blush = m === '걱정' ? '' : `<ellipse cx="31" cy="62" rx="5" ry="3" fill="#ff8fa3" opacity="0.35"/><ellipse cx="69" cy="62" rx="5" ry="3" fill="#ff8fa3" opacity="0.35"/>`;
  let eyes;
  let mouth;
  if (m === '칭찬') {
    eyes = `<path d="M33 53 q5 -7 10 0 M57 53 q5 -7 10 0" fill="none" stroke="${ink}" stroke-width="2.6" stroke-linecap="round"/>`;
    mouth = `<path d="M43 69 q7 9 14 0 z" fill="#c9545f" stroke="${ink}" stroke-width="1.6" stroke-linejoin="round"/>`;
  } else if (m === '생각 중') {
    eyes = `<circle cx="40" cy="50" r="3.8" fill="${ink}"/><circle cx="64" cy="50" r="3.8" fill="${ink}"/>
      <circle cx="41.3" cy="48.6" r="1.2" fill="#fff"/><circle cx="65.3" cy="48.6" r="1.2" fill="#fff"/>`;
    mouth = `<path d="M46 71 h8" stroke="${ink}" stroke-width="2" stroke-linecap="round"/>`;
  } else if (m === '걱정') {
    eyes = `<circle cx="38" cy="53" r="3.8" fill="${ink}"/><circle cx="62" cy="53" r="3.8" fill="${ink}"/>
      <circle cx="39.3" cy="51.6" r="1.2" fill="#fff"/><circle cx="63.3" cy="51.6" r="1.2" fill="#fff"/>
      <path d="M32 45 l9 -3 M68 45 l-9 -3" stroke="${ink}" stroke-width="2" stroke-linecap="round"/>`;
    mouth = `<path d="M44 72 q3 -3 6 0 q3 3 6 0" fill="none" stroke="${ink}" stroke-width="2" stroke-linecap="round"/>`;
  } else if (m === '휴식') {
    eyes = `<path d="M33 52 q5 5 10 0 M57 52 q5 5 10 0" fill="none" stroke="${ink}" stroke-width="2.4" stroke-linecap="round"/>`;
    mouth = `<path d="M46 70 q4 3 8 0" fill="none" stroke="${ink}" stroke-width="2" stroke-linecap="round"/>`;
  } else {
    eyes = `<circle cx="38" cy="52" r="4" fill="${ink}"/><circle cx="62" cy="52" r="4" fill="${ink}"/>
      <circle cx="39.4" cy="50.5" r="1.3" fill="#fff"/><circle cx="63.4" cy="50.5" r="1.3" fill="#fff"/>`;
    mouth = `<path d="M44 69 q3 4 6 0 q3 4 6 0" fill="none" stroke="${ink}" stroke-width="2" stroke-linecap="round"/>`;
  }
  return blush + eyes + nose + mouth + whiskers;
}

function extras(m) {
  if (m === '생각 중') return '<g fill="#8a94a3"><circle cx="82" cy="20" r="3"/><circle cx="89" cy="11" r="2.2"/><circle cx="94" cy="4" r="1.5"/></g>';
  if (m === '칭찬') return '<path d="M85 18 l2 5 5 2 -5 2 -2 5 -2 -5 -5 -2 5 -2 z" fill="#f5c24b"/>';
  if (m === '휴식') return '<text x="78" y="22" font-size="13" font-weight="700" fill="#8a94a3" font-family="system-ui">z</text><text x="87" y="12" font-size="9" font-weight="700" fill="#8a94a3" font-family="system-ui">z</text>';
  if (m === '걱정') return '<path d="M84 26 q-4 6 0 9 q4 -3 0 -9 z" fill="#8cc8f0" opacity="0.9"/>';
  return '';
}
