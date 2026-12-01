// 악보 사진에서 제목과 키를 추정하기 (브라우저 안에서 글자 인식 · Tesseract.js)
// - 제목: 사진 위쪽을 잘라 크게 키운 뒤, 가장 큰 글자 줄
// - 키: 코드 글자(D, A/C#, Bm7 …)를 모아 으뜸음 후보 점수 (자주 나온 장조 코드 + 첫 코드 + 마지막 코드)
// 결과는 '추정'이라 사용자가 확인·수정할 수 있게 칸에만 채움
const OCR = (() => {
  const LIB = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
  let worker = null;
  const loadLib = () => new Promise((res, rej) => {
    if (window.Tesseract) return res();
    const s = document.createElement('script'); s.src = LIB; s.onload = res; s.onerror = () => rej(new Error('글자 인식 도구를 불러오지 못했어요'));
    document.head.appendChild(s);
  });
  async function getWorker() {
    if (worker) return worker;
    await loadLib();
    worker = await Tesseract.createWorker(['kor', 'eng']);
    return worker;
  }
  // 이미지 → 캔버스 (cropTop: 위쪽 비율만, scale: 확대)
  async function toCanvas(src, cropTop = 1, minW = 1400) {
    const bmp = await createImageBitmap(src);
    const scale = Math.max(1, minW / bmp.width);
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * cropTop * scale);
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bmp, 0, 0, bmp.width, bmp.height * cropTop, 0, 0, c.width, c.height);
    // 흑백으로 (빨강·초록 글씨도 진하게)
    const d = g.getImageData(0, 0, c.width, c.height), p = d.data;
    for (let i = 0; i < p.length; i += 4) {
      const v = Math.min(p[i], p[i + 1], p[i + 2]);
      const o = v < 170 ? 0 : 255;
      p[i] = p[i + 1] = p[i + 2] = o;
    }
    g.putImageData(d, 0, 0);
    return c;
  }
  const lines = (data) => {
    const out = [];
    (data.blocks || []).forEach((b) => b.paragraphs.forEach((pp) => pp.lines.forEach((l) =>
      out.push({ t: l.text.trim(), h: l.bbox.y1 - l.bbox.y0, y: l.bbox.y0, words: l.words.map((w) => w.text) }))));
    return out;
  };

  // ---- 제목 ----
  const FLOW = /(int|INT|Int)\s*\d*\s*~|~|[A-D]\d?[A-D]\d?[A-D]/;
  function pickTitle(ls) {
    const cands = ls.filter((l) => /[가-힣]{2,}/.test(l.t) && !FLOW.test(l.t) && !/작사|작곡|Words|Music|Score|사보|화음|편곡/.test(l.t));
    if (!cands.length) return '';
    cands.sort((a, b) => b.h - a.h || a.y - b.y);
    let t = cands[0].t;
    t = t.replace(/[|=_\-—~·•“”"'`[\]{}<>]/g, ' ').replace(/\s+/g, ' ').trim();
    // 한글로 시작하도록 앞쪽 잡음 제거, 괄호 속 영어 제목은 유지
    t = t.replace(/^[^가-힣(]+/, '').trim();
    return t;
  }

  // ---- 키 ----
  const CHORD = /^\(?([A-G])([#♯b♭]?)(maj7?|M7|m(?!aj)|min|sus\d?|add\d+|dim\d?|aug|\d+|°|ø|\(b5\)|\(\w+\))*(\/[A-G][#♯b♭]?)?\)?[.,]?$/;
  const NAMES = { 'C': 'C', 'C#': 'Db', 'Db': 'Db', 'D': 'D', 'D#': 'Eb', 'Eb': 'Eb', 'E': 'E', 'F': 'F', 'F#': 'Gb', 'Gb': 'Gb', 'G': 'G', 'G#': 'Ab', 'Ab': 'Ab', 'A': 'A', 'A#': 'Bb', 'Bb': 'Bb', 'B': 'B' };
  const norm = (r, acc) => NAMES[r + (acc === '♯' ? '#' : acc === '♭' ? 'b' : acc)] || r;
  function chordsOf(ls, loose) {
    const rows = [];
    for (const l of ls) {
      if (FLOW.test(l.t)) continue;
      const toks = l.t.split(/\s+/).map((w) => w.replace(/[|[\]]/g, '')).filter(Boolean);
      const ch = toks.map((w) => { const m = w.match(CHORD); return m ? { root: norm(m[1], m[2]), minor: /^m(?!aj)|min/.test(m[3] || '') || /m(?!aj)/.test(w.slice(1 + (m[2] ? 1 : 0), 3)), raw: w } : null; });
      const good = ch.filter(Boolean);
      // 코드 줄: 코드가 3개 이상이고, 글자 중 코드 비율이 높을 때
      if (loose ? good.length >= 2 && good.length >= toks.length * 0.3 : good.length >= 3 && good.length >= toks.length * 0.5) rows.push(good);
    }
    return rows;
  }
  // 키 추정: 나온 코드들이 어느 장조의 기본 코드(I ii iii IV V vi)에 가장 잘 맞는지 + 첫·마지막 코드
  const PC = { C: 0, Db: 1, D: 2, Eb: 3, E: 4, F: 5, Gb: 6, G: 7, Ab: 8, A: 9, Bb: 10, B: 11 };
  const KEYS = Object.keys(PC);
  const DIATONIC = { 0: 'M', 2: 'm', 4: 'm', 5: 'M', 7: 'M', 9: 'm' }; // 반음 간격 → 장(M)/단(m)
  function pickKey(ls) {
    let rows = chordsOf(ls);
    if (!rows.length) rows = chordsOf(ls, true); // 코드 줄을 못 찾으면 기준을 낮춰 다시
    if (!rows.length) return null;
    const first = rows[0].slice();
    if (first.length > 3 && /^[A-D]$/.test(first[0].raw) && /^[A-G]/.test(first[1].raw)) first.shift();
    const all = rows.flat();
    const lastRow = rows[rows.length - 1];
    const last = lastRow[lastRow.length - 1];
    let best = null;
    for (const k of KEYS) {
      let s = 0;
      for (const c of all) {
        const iv = (PC[c.root] - PC[k] + 12) % 12;
        const want = DIATONIC[iv];
        if (want && (want === 'm') === !!c.minor) s += 2;       // 그 키의 기본 코드
        else if (iv === 10 && !c.minor) s += 0.5;                // bVII (자주 쓰임)
        else s -= 1;                                              // 그 키에 잘 안 나오는 코드
      }
      if (first[0].root === k && !first[0].minor) s += 3;
      if (last && last.root === k && !last.minor) s += 4;
      if (all.filter((c) => c.root === k && !c.minor).length) s += 1;
      if (!best || s > best.s) best = { k, s };
    }
    return best.k;
  }

  async function read(file) {
    const w = await getWorker();
    const full = await toCanvas(file, 1, 1400);
    const top = await toCanvas(file, 0.22, 1800);
    const [a, b] = [await w.recognize(full, {}, { blocks: true }), await w.recognize(top, {}, { blocks: true })];
    const la = lines(a.data), lb = lines(b.data);
    const title = pickTitle(lb) || pickTitle(la);
    const key = pickKey(la);
    const flowLine = [...lb, ...la].find((l) => /(int|INT|Int)\s*\d*\s*~/.test(l.t));
    return { title, key, flow: flowLine ? flowLine.t.replace(/\s+/g, '').replace(/J\|?도|기\|?도|7\|도/g, '기도').replace(/[=|]+$/, '') : '' };
  }
  return { read };
})();
window.OCR = OCR;
