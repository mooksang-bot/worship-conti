// 악보랑 나랑 (찬양팀 콘티·악보·송폼 웹)
// 모드
//  - local (인도자, 내 컴퓨터): tools/serve.py 로 실행. 편집 가능, 저장하면 data/setlists.json 에 바로 기록
//  - team  (팀원 공유 사이트): tools/build_site.py 가 만든 암호화 사이트. 비밀번호로 열고 보기 전용

const MODE = window.SITE_MODE || 'local';
// 편집 권한: 마스터 컴퓨터(local) 또는 팀 사이트에 '인도자'로 로그인했을 때
// 팀 사이트에서 편집할 수 있는 사람: 인도자로 입장 또는 마스터로 입장
const isLeader = () => MODE === 'team' && !!entry && (entry.role === 'leader' || entry.role === 'master');
const canEdit = () => MODE !== 'team' || isLeader();
const NEWSONG_KEY = 'worship.newsongs.v1'; // 인도자가 추가한 새 곡 (보내기 전까지 이 기기에만)
const SENT_KEY = 'worship.sent.v1';       // 마스터에게 보낸 기록
const KEY_ORDER = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
// 예배 목록: data/services.json (팀 사이트에서는 암호화된 lib.bin 안에 있음)
let serviceList = [];
const services = () => [...new Set([...serviceList.map((x) => x.name), ...setlists.map((x) => x.service)])];
const serviceOf = (name) => serviceList.find((x) => x.name === name || (x.aliases || []).includes(name));
// 예배 이름으로 기본 요일 정하기 (수=3, 금=5, 주일=0)
// 내가 편집할 수 있는 예배 (인도자는 맡은 예배만)
const editableServices = () => (MODE !== 'team' ? services()
  : !entry ? []
  : entry.role === 'master' ? serviceList.filter((x) => svcKeys[x.id]).map((x) => x.name)
  : entry.role === 'leader' ? serviceList.filter((x) => x.id === entry.sid).map((x) => x.name) : []);
const canEditSetlist = (sl) => MODE !== 'team' || (typeof entry !== 'undefined' && entry && entry.role === 'master')
  || (isLeader() && editableServices().includes((serviceOf(sl.service) || {}).name));
// 예배 고르기: 마스터는 '특별 찬양' 대신 이름을 직접 입력 (예: 성탄절 찬양, 송구영신 예배)
const CUSTOM_SVC = '__custom';
const canCustomSvc = () => MODE !== 'team' || (typeof entry !== 'undefined' && entry && entry.role === 'master');
function svcSelect(id, cls) {
  const list = editableServices().filter((x) => !(canCustomSvc() && (serviceOf(x) || {}).id === 'special'));
  return `<select id="${id}" class="${cls || ''}">${list.map((x) => `<option>${esc(x)}</option>`).join('')}
      ${canCustomSvc() ? `<option value="${CUSTOM_SVC}">✏️ 직접 입력 (특별 예배)</option>` : ''}</select>
    <input type="text" id="${id}-custom" class="svc-custom" placeholder="예배 이름 (예: 성탄절 찬양)" hidden>`;
}
function svcValue(id) {
  const sel = $('#' + id);
  if (!sel) return null;
  if (sel.value !== CUSTOM_SVC) return sel.value;
  const v = $('#' + id + '-custom').value.trim().replace(/[_#/\\]/g, ' ').replace(/\s+/g, ' ');
  return v || null;
}
function bindSvcSelect(id, dateId) {
  const sel = $('#' + id);
  if (!sel) return;
  sel.addEventListener('change', () => {
    const custom = sel.value === CUSTOM_SVC;
    $('#' + id + '-custom').hidden = !custom;
    if (custom) $('#' + id + '-custom').focus();
    else if (dateId && $('#' + dateId)) $('#' + dateId).value = nextDay(serviceDow(sel.value));
  });
}
const serviceDow = (name) => (/수요/.test(name) ? 3 : /금요/.test(name) ? 5 : /주일/.test(name) ? 0 : 5);
const DAYS = ['일', '월', '화', '수', '목', '금', '토'];
const LOCAL_KEY = 'worship.setlists.v1';
const KEY_STORE = 'worship.teamkey.v1';

let songs = [];
let songMap = {};
let setlists = [];
let ui = { key: '전체', q: '', sort: 'title', editing: false };
let serverSave = false; // serve.py 로 열렸으면 true

/* ---------- 데이터 ---------- */
const slId = (s) => `${s.date}_${s.service}`;

function readLocal() {
  try { return JSON.parse(localStorage.getItem(LOCAL_KEY)) || { edited: {}, deleted: [] }; }
  catch { return { edited: {}, deleted: [] }; }
}
function writeLocal(local) {
  try { localStorage.setItem(LOCAL_KEY, JSON.stringify(local)); } catch {}
}

function setData(s, list) {
  songs = s;
  songMap = Object.fromEntries(songs.map((x) => [x.id, x]));
  setlists = list.sort((a, b) => b.date.localeCompare(a.date));
}

async function load() {
  if (MODE === 'team') return loadTeam();
  const [s, base, svc] = await Promise.all([
    fetch('../data/songs.json', { cache: 'no-store' }).then((r) => r.json()),
    fetch('../data/setlists.json', { cache: 'no-store' }).then((r) => r.json()),
    fetch('../data/services.json', { cache: 'no-store' }).then((r) => r.json()).catch(() => []),
  ]);
  serviceList = svc;
  serverSave = await fetch('/api/ping', { cache: 'no-store' }).then((r) => r.ok).catch(() => false);
  const local = readLocal();
  const map = {};
  base.forEach((x) => (map[slId(x)] = x));
  Object.entries(local.edited).forEach(([id, x]) => (map[id] = x));
  local.deleted.forEach((id) => delete map[id]);
  setData(s, Object.values(map));
  if (serverSave && (Object.keys(local.edited).length || local.deleted.length)) await persist();
}

// 인도자 컴퓨터: data/setlists.json 에 저장. 서버가 없으면 이 브라우저에 임시 저장
async function persist() {
  if (MODE === 'team') return true; // 인도자 작성본은 이 기기에 저장 → '마스터에게 보내기'로 전달
  if (!serverSave) return false;
  const body = JSON.stringify([...setlists].sort((a, b) => a.date.localeCompare(b.date)), null, 2);
  const ok = await fetch('/api/setlists', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
    .then((r) => r.ok).catch(() => false);
  if (ok) writeLocal({ edited: {}, deleted: [] });
  else toast('파일 저장에 실패했어요. 이 브라우저에 임시 저장했어요');
  return ok;
}

function saveSetlist(sl, oldId) {
  const local = readLocal();
  const id = slId(sl);
  if (oldId && oldId !== id) { delete local.edited[oldId]; local.deleted.push(oldId); }
  local.edited[id] = sl;
  local.deleted = local.deleted.filter((x) => x !== id);
  writeLocal(local);
  const i = setlists.findIndex((x) => slId(x) === (oldId || id));
  if (i >= 0) setlists[i] = sl; else setlists.push(sl);
  setlists.sort((a, b) => b.date.localeCompare(a.date));
  persist();
}

function deleteSetlist(id) {
  const local = readLocal();
  delete local.edited[id];
  if (!local.deleted.includes(id)) local.deleted.push(id);
  writeLocal(local);
  setlists = setlists.filter((x) => slId(x) !== id);
  persist();
}

/* ---------- 팀 사이트: 암호화된 데이터 열기 ----------
   열쇠 구조
   - 비밀번호(마스터·예배별) → PBKDF2 → '출입 열쇠'(KEK)
   - meta.locks: 출입 열쇠로 잠근 상자들. 맞는 상자를 열면 { role, label, lib, svc:{예배id: 열쇠} } 가 나옴
   - lib.bin(곡·악보함)과 악보 이미지는 lib 열쇠, svc-<id>.bin(그 예배 콘티)은 예배 열쇠로 잠겨 있음 */
let libKey = null;            // 악보함 열쇠
let libInfo = {};             // 보관함 이름 · 자동 반영 켜짐 여부
let svcKeys = {};             // { 예배id: 열쇠 }
let access = null;            // { role: 'master'|'team', label }
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64url = (s) => { const r = s.replace(/-/g, '+').replace(/_/g, '/'); return r + '==='.slice((r.length + 3) % 4); };
async function decryptWith(key, buf) {
  const u = new Uint8Array(buf);
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.slice(0, 12) }, key, u.slice(12));
}
const decryptBuf = (buf) => decryptWith(libKey, buf); // 악보 이미지용
const importAes = (raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', true, ['decrypt']);
async function deriveKey(password, meta) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b64(meta.salt), iterations: meta.iter, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, true, ['decrypt']);
}
// 출입 열쇠로 맞는 상자를 찾아 열기
// want: 상자가 이 입장 조건에 맞는지 (예: 금요 인도자면 role=leader 이고 금요 열쇠가 있어야 함)
async function tryKey(kek, meta, want) {
  for (const lock of meta.locks || []) {
    try {
      const box = JSON.parse(new TextDecoder().decode(await decryptWith(kek, b64(lock))));
      if (want && !want(box)) continue;
      libKey = await importAes(b64(box.lib));
      svcKeys = {};
      for (const [id, k] of Object.entries(box.svc || {})) svcKeys[id] = await importAes(b64(k));
      access = { role: box.role, label: box.label, name: box.name, login: box.login, people: box.people || [], sids: Object.keys(box.svc || {}), inbox: box.inbox || null };
      return true;
    } catch {}
  }
  return false;
}
const ENTRY_STORE = 'worship.entry.v1';
let entry = null; // 어디로 입장했는지 { role: 'master'|'leader'|'team', sid, name }
const svcTitle = (name) => { const n = String(name || '').replace(/예배$/, '').trim(); return /찬양$/.test(n) ? n : `${n} 찬양`; };
const entryOk = (box, e) => !e || (e.role === 'master' ? box.role === 'master'
  : (box.svc || {})[e.sid] && (e.role !== 'leader' || box.role === 'leader'));

async function loadTeam() {
  const meta = await fetch('meta.json', { cache: 'no-store' }).then((r) => r.json());
  entry = readJSON(ENTRY_STORE, null);
  let saved = null;
  try { saved = localStorage.getItem(KEY_STORE); } catch {}
  if (saved && entry) {
    const key = await importAes(b64(saved)).catch(() => null);
    if (!(key && (await tryKey(key, meta, (b) => entryOk(b, entry))))) {
      try { localStorage.removeItem(KEY_STORE); localStorage.removeItem(ENTRY_STORE); } catch {}
      libKey = null; entry = null;
    }
  }
  // 초대 링크(#k=열쇠&s=예배)로 들어온 경우: 비밀번호 없이 그 예배로 입장
  const inv = location.hash.match(/^#k=([A-Za-z0-9_-]+)(?:&s=([a-z0-9]+))?/);
  let notice = '';
  if (inv) {
    history.replaceState(null, '', location.pathname + location.search + '#/');
    const key = await importAes(b64(b64url(inv[1]))).catch(() => null);
    const want = inv[2] ? { role: 'team', sid: inv[2] } : null;
    if (key && (await tryKey(key, meta, (b) => entryOk(b, want)))) {
      entry = want || { role: access.role, sid: access.role === 'master' ? null : access.sids[0] };
      try { localStorage.setItem(KEY_STORE, b64url(inv[1])); } catch {}
      writeJSON(ENTRY_STORE, entry);
    } else { libKey = null; notice = '초대 링크가 만료됐어요. 입장할 예배를 골라 비밀번호를 넣어 주세요'; }
  }
  if (!libKey) await entranceScreen(meta, notice);
  const get = (f) => fetch(f, { cache: 'no-store' }).then((r) => r.arrayBuffer());
  const lib = JSON.parse(new TextDecoder().decode(await decryptWith(libKey, await get('lib.bin'))));
  serviceList = lib.services || [];
  libInfo = { inboxRepo: lib.inboxRepo, autoOn: !!lib.autoOn };
  let list = [];
  const sids = entry.role === 'master' ? Object.keys(svcKeys) : [entry.sid];
  for (const id of sids) {
    if (!svcKeys[id]) continue;
    try { list = list.concat(JSON.parse(new TextDecoder().decode(await decryptWith(svcKeys[id], await get(`svc-${id}.bin`))))); } catch {}
  }
  if (entry.role === 'leader' || entry.role === 'master') {
    // 이 기기에서 작성한 콘티·새 곡 합치기 (보내기 전까지는 이 기기에만 있음)
    const ns = Object.values(readNewSongs());
    const local = readLocal();
    const map = {};
    list.forEach((x) => (map[slId(x)] = x));
    const sentAt = readJSON('worship.sentAt.v1', {});
    const built = new Date(String(lib.builtAt || '').replace(' ', 'T')).getTime() || 0;
    Object.entries(local.edited).forEach(([id, x]) => {
      // 저장한 뒤 팀 사이트가 다시 만들어졌으면(반영 완료) 이 기기 임시본 대신 팀 사이트 것 사용
      if (sentAt[id] && map[id] && built > sentAt[id]) { delete local.edited[id]; return; }
      if (canEditSetlist(x)) map[id] = x;
    });
    writeLocal(local);
    local.deleted.forEach((id) => delete map[id]);
    setData(lib.songs.concat(ns), Object.values(map));
  } else setData(lib.songs, list);
}
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

/* ---------- 입장 화면 (표지) ----------
   [수요 찬양 입장] [금요 찬양 입장] … [마스터 입장]
   예배를 고르면 → 인도자 이름 버튼들 + [팀원으로 입장] → 비밀번호 */
function entranceScreen(meta, notice) {
  document.body.classList.add('locked');
  const ents = meta.entrance || [];
  return new Promise((resolve) => {
    const cover = () => {
      $('#app').innerHTML = `<div class="cover">
        <div class="cover-logo">♪</div>
        <h1>악보랑 나랑</h1>
        <p class="sub">${esc(notice || '입장할 곳을 골라 주세요')}</p>
        <div class="entries">
          ${ents.map((e) => `<button class="entry" data-enter="${esc(e.id)}"><b>${esc(svcTitle(e.name))}</b><span>입장</span></button>`).join('')}
        </div>
        <button class="entry master" data-enter="master"><b>🔑 마스터</b><span>입장</span></button>
        ${standalone() ? '<p class="sub" style="font-size:13px;margin-top:14px">📱 홈 화면 앱은 처음 한 번 비밀번호를 넣어 주세요.</p>' : ''}
      </div>`;
      document.querySelectorAll('[data-enter]').forEach((b) => b.addEventListener('click', () => {
        const id = b.dataset.enter;
        if (id === 'master') return pwForm({ title: '🔑 마스터 입장', label: '마스터 비밀번호', entry: { role: 'master', sid: null }, visible: true });
        service(ents.find((e) => e.id === id));
      }));
    };
    const service = (e) => {
      const t = svcTitle(e.name);
      $('#app').innerHTML = `<div class="cover">
        <button class="btn small back" data-back>← 처음으로</button>
        <h1>${esc(t)}</h1>
        ${e.leaders.length ? `<p class="sub">인도자</p>
          <div class="names">${e.leaders.map((l, i) => `<button class="entry name" data-li="${i}"><b>${esc(l.name)}</b><span>인도자 입장</span></button>`).join('')}</div>` : ''}
        ${e.team ? `<p class="sub" style="margin-top:18px">팀원</p>
          <button class="entry team" data-team><b>🎵 팀원으로 입장</b><span>콘티 · 악보 보기</span></button>` : ''}
        ${!e.leaders.length && !e.team ? '<p class="sub">아직 열려 있지 않아요. 마스터에게 문의해 주세요.</p>' : ''}
      </div>`;
      $('[data-back]').addEventListener('click', cover);
      document.querySelectorAll('[data-li]').forEach((b) => b.addEventListener('click', () => {
        const l = e.leaders[+b.dataset.li];
        pwForm({ title: `${t} · ${l.name}`, label: `${l.name} 님 비밀번호`, login: l.login,
          entry: { role: 'leader', sid: e.id, name: l.name }, back: () => service(e) });
      }));
      const tb = $('[data-team]');
      if (tb) tb.addEventListener('click', () => pwForm({ title: `${t} · 팀원`, label: '팀원 비밀번호 (또는 초대 링크 붙여넣기)',
        entry: { role: 'team', sid: e.id }, allowInvite: true, back: () => service(e) }));
    };
    const pwForm = (o) => {
      $('#app').innerHTML = `<div class="cover">
        <button class="btn small back" data-back>← 뒤로</button>
        <h1>${esc(o.title)}</h1>
        <form id="lockform" class="card lock" style="margin-top:14px">
          <label class="sub" for="pw" style="display:block;margin:0 0 6px">${esc(o.label)}</label>
          <div class="pwrow"><input id="pw" type="${o.visible ? 'text' : 'password'}" autocomplete="${o.visible ? 'off' : 'current-password'}" autocapitalize="off" autocorrect="off" spellcheck="false" autofocus>
            <button type="button" class="btn small" id="pwtoggle">${o.visible ? '숨기기' : '보기'}</button></div>
          <label class="row" style="gap:6px;margin-top:10px;font-size:14px"><input type="checkbox" id="remember" checked>이 기기에서 기억하기</label>
          <button class="btn primary" style="width:100%;justify-content:center;margin-top:14px">입장</button>
          <p id="pwmsg" class="sub" style="margin:10px 0 0;color:var(--warn)"></p>
        </form></div>`;
      $('[data-back]').addEventListener('click', o.back || cover);
      $('#pwtoggle').addEventListener('click', () => {
        const i = $('#pw'); const show = i.type === 'password';
        i.type = show ? 'text' : 'password'; $('#pwtoggle').textContent = show ? '숨기기' : '보기'; i.focus();
      });
      $('#lockform').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        $('#pwmsg').textContent = '확인 중…';
        const val = $('#pw').value.trim().normalize('NFC');
        const want = (b) => entryOk(b, o.entry);
        const inv = o.allowInvite && (val.match(/#k=([A-Za-z0-9_-]{40,})/) || val.match(/^([A-Za-z0-9_-]{43})$/));
        let key;
        if (inv) key = await importAes(b64(b64url(inv[1]))).catch(() => null);
        else key = await deriveKey(o.login ? `${o.login}\n${val}` : val, meta);
        if (!(key && (await tryKey(key, meta, want)))) {
          libKey = null;
          $('#pwmsg').textContent = inv ? '초대 링크가 만료됐어요' : '비밀번호가 맞지 않아요';
          return;
        }
        entry = o.entry;
        if ($('#remember').checked) {
          const raw = new Uint8Array(await crypto.subtle.exportKey('raw', key));
          try { localStorage.setItem(KEY_STORE, btoa(String.fromCharCode(...raw))); } catch {}
          writeJSON(ENTRY_STORE, entry);
        }
        document.body.classList.remove('locked');
        resolve();
      });
    };
    cover();
  });
}
function logout() {
  try { localStorage.removeItem(KEY_STORE); localStorage.removeItem(ENTRY_STORE); } catch {}
  location.hash = '#/';
  location.reload();
}

/* ---------- 기기 저장소 (인도자가 올린 사진 · 새 곡) ---------- */
function idbOpen() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('worship', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function idbPut(k, v) {
  const db = await idbOpen();
  return new Promise((res, rej) => { const t = db.transaction('files', 'readwrite'); t.objectStore('files').put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); });
}
async function idbGet(k) {
  const db = await idbOpen().catch(() => null);
  if (!db) return null;
  return new Promise((res) => { const r = db.transaction('files').objectStore('files').get(k); r.onsuccess = () => res(r.result); r.onerror = () => res(null); });
}
// 휴대폰 사진은 크기가 커서 긴 쪽 2000px JPEG로 줄여서 저장
async function compressImage(file, max = 2000) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
}
const blobToDataURL = (b) => new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(b); });
const readJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch { return d; } };
const writeJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { toast('기기 저장 공간이 부족해요'); } };
const readNewSongs = () => readJSON(NEWSONG_KEY, {});

// 악보 이미지: 팀 사이트에서는 암호화된 파일을 받아 풀어서 보여줌
const imgCache = {};
async function hydrateImg(img) {
  const p = img.dataset.src;
  img.removeAttribute('data-src');
  if (p.startsWith('idb:')) { const blob = await idbGet(p.slice(4)); if (blob) img.src = URL.createObjectURL(blob); return; }
  if (MODE !== 'team') { img.src = '../' + p.split('/').map(encodeURIComponent).join('/'); return; }
  try {
    if (!imgCache[p]) {
      imgCache[p] = fetch(p + '.bin').then((r) => r.arrayBuffer()).then(decryptBuf).then((plain) => {
        const ext = p.split('.').pop().toLowerCase();
        const type = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[ext] || 'image/png';
        return URL.createObjectURL(new Blob([plain], { type }));
      });
    }
    img.src = await imgCache[p];
  } catch { img.alt = '악보를 불러오지 못했어요'; }
}
const io = 'IntersectionObserver' in window
  ? new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { io.unobserve(e.target); hydrateImg(e.target); } }), { rootMargin: '600px' })
  : null;
new MutationObserver(() => {
  document.querySelectorAll('img[data-src]:not([data-watch])').forEach((img) => {
    img.dataset.watch = '1';
    if (io) io.observe(img); else hydrateImg(img);
  });
}).observe(document.body, { childList: true, subtree: true });

/* ---------- 도우미 ---------- */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- 송폼 (진행 순서) 색 표시: 색은 읽기 쉽게 하려는 것뿐 (전주=빨강, 구간=초록, 끝맺음=파랑) ---------- */
const FLOW_INTRO = /^(int|intro|interlude|inter|인트로|전주|간주)\s*\d*\s*(\(.*\))?$/i;
const FLOW_SEC = /^[A-Da-d0-9:.,\s×xX()절]+$/;
function flowCls(p) { if (FLOW_INTRO.test(p)) return 'fr'; if (FLOW_SEC.test(p) && /[A-D]/i.test(p)) return 'fg'; return 'fb'; }
// 악보 맨 위에 붙이는 송폼 띠 (악보 그림은 가리지 않음)
// attrs가 있으면 (편집 가능) 띠를 눌러 바로 송폼 입력 창이 열림
const bandHTML = (flow, tag, attrs) => (flow || attrs
  ? `<div class="score-band sf${attrs ? ' editable' : ''}" ${attrs || ''} ${attrs ? 'role="button" title="눌러서 송폼 고치기"' : ''}>${flow ? flowHTML(flow) : '<span class="fadd">＋ 여기를 눌러 송폼 넣기</span>'}${tag ? `<span class="fown">${tag}</span>` : ''}${attrs && flow ? '<span class="fpen">✏️</span>' : ''}</div>` : '');
// 악보 속 '송폼 자리'(flowBox: 그림 크기에 대한 비율 x,y,w,h)를 정해 둔 곡은 그 자리를 흰 바탕으로 덮고 입력한 송폼을 씀
const boxOf = (v) => (v && v.flowBox) || null;
const ovHTML = (flow, box, attrs) => (box && flow
  ? `<div class="flow-ov sf${box.t ? ' clear' : ''}${attrs ? ' editable' : ''}" data-box="${[box.x, box.y, box.w, box.h].join(',')}"${box.s ? ` data-s="${box.s}"` : ''} ${attrs || ''}>${flowHTML(flow)}</div>` : '');
// 악보 위 큰 빨간 구간 표시 (A·B·C·1.·2. …): marks = [{t, x, y(가운데, 그림 비율), s(글씨 크기, 그림 너비 비율), p(쪽)}]
const marksOf = (v) => (v && Array.isArray(v.marks) ? v.marks : []);
const markHTML = (m, i) => `<div class="score-mark" data-m="${m.x},${m.y},${m.s}"${i != null ? ` data-mi="${i}"` : ''}>${esc(m.t)}</div>`;
const coversOf = (v) => (v && Array.isArray(v.covers) ? v.covers : []);
const coverHTML = (c, i) => `<div class="score-cover" data-c="${c.x},${c.y},${c.w},${c.h}"${i != null ? ` data-ci="${i}"` : ''}></div>`;
// 지우개로 칠한 자리: paint = [{r(붓 반지름, 그림 너비 비율), p(쪽), pts:[x,y,x,y…](그림 비율)}]
const paintOf = (v) => (v && Array.isArray(v.paint) ? v.paint : []);
const paintHTML = (paint, k) => { const l = (paint || []).filter((s) => (s.p || 0) === k); return l.length ? `<div class="score-paint" data-paint="${esc(JSON.stringify(l))}"></div>` : ''; };
const coversHTML = (covers, k) => (covers || []).filter((c) => (c.p || 0) === k).map((c) => coverHTML(c)).join('');
const marksHTML = (marks, k) => (marks || []).filter((m) => (m.p || 0) === k).map((m) => markHTML(m)).join('');
function sheetHTML(f, k, o) {
  const useOv = k === 0 && o.box && o.flow;
  const band = k === 0 && !useOv ? bandHTML(o.flow, o.tag, o.attrs) : '';
  return `<div class="sheet-wrap">${band}<div class="sheet-img" ${o.zoom ? `${o.zoom} data-k="${k}" title="눌러서 한 화면에 크게 보기"` : ''}><img ${o.lazy ? 'loading="lazy" ' : ''}data-src="${esc(f)}" alt="${esc(o.title)} 악보">${paintHTML(o.paint, k)}${coversHTML(o.covers, k)}${useOv ? ovHTML(o.flow, o.box, o.attrs) : ''}${marksHTML(o.marks, k)}</div></div>`;
}
// object-fit: contain 여백까지 계산한 그림의 실제 자리
function imgRect(img) {
  const cw = img.clientWidth, ch = img.clientHeight;
  const sc = Math.min(cw / img.naturalWidth, ch / img.naturalHeight);
  const rw = img.naturalWidth * sc, rh = img.naturalHeight * sc;
  return { rw, rh, ox: img.offsetLeft + (cw - rw) / 2, oy: img.offsetTop + (ch - rh) / 2 };
}
function layoutOv(ov) {
  const img = ov.parentElement && ov.parentElement.querySelector('img');
  if (!img || !img.naturalWidth || !img.clientWidth) return;
  if (ov.classList.contains('score-mark')) {
    const [mx, my, ms] = ov.dataset.m.split(',').map(Number), r = imgRect(img);
    return Object.assign(ov.style, { left: `${r.ox + mx * r.rw}px`, top: `${r.oy + my * r.rh}px`, fontSize: `${Math.max(10, ms * r.rw)}px` });
  }
  if (ov.classList.contains('score-paint')) {
    const r = imgRect(img), list = ov._s || (ov._s = JSON.parse(ov.dataset.paint || '[]'));
    Object.assign(ov.style, { left: `${r.ox}px`, top: `${r.oy}px`, width: `${r.rw}px`, height: `${r.rh}px` });
    const P = (x, y) => `${(x * r.rw).toFixed(1)} ${(y * r.rh).toFixed(1)}`;
    const d = (s) => { const p = s.pts; let o = `M${P(p[0], p[1])}`; for (let i = 2; i < p.length; i += 2) o += ` L${P(p[i], p[i + 1])}`; return p.length === 2 ? `${o} L${P(p[0], p[1])}` : o; };
    ov.innerHTML = `<svg width="${r.rw}" height="${r.rh}" viewBox="0 0 ${r.rw} ${r.rh}">${list.map((s) => `<path d="${d(s)}" stroke-width="${(s.r * 2 * r.rw).toFixed(1)}"/>`).join('')}</svg>`;
    return;
  }
  if (ov.classList.contains('score-cover')) {
    const [cx, cy, cw2, ch2] = ov.dataset.c.split(',').map(Number), r = imgRect(img);
    return Object.assign(ov.style, { left: `${r.ox + cx * r.rw}px`, top: `${r.oy + cy * r.rh}px`, width: `${cw2 * r.rw}px`, height: `${ch2 * r.rh}px` });
  }
  let [x, y, w, h] = ov.dataset.box.split(',').map(Number);
  const scale = +ov.dataset.s || 1;
  // 손글씨 끝의 옅은 획까지 덮도록 가로로 넉넉하게, 세로도 살짝 넓힘 (그림 밖으로는 안 나감)
  const ex = 0.035, ey = 0.004;
  const nx = Math.max(0, x - ex), ny = Math.max(0, y - ey);
  w = Math.min(1, x + w + ex) - nx; h = Math.min(1, y + h + ey) - ny; x = nx; y = ny;
  const { rw, rh, ox, oy } = imgRect(img);
  Object.assign(ov.style, { left: `${ox + x * rw}px`, top: `${oy + y * rh}px`, width: `${w * rw}px`, height: `${h * rh}px` });
  let fs = Math.max(8, h * rh * 0.72);
  ov.style.fontSize = `${fs}px`;
  for (let n = 0; n < 30 && fs > 8 && (ov.scrollWidth > ov.clientWidth + 1 || ov.scrollHeight > ov.clientHeight + 1); n++) { fs *= 0.9; ov.style.fontSize = `${fs}px`; }
  if (scale === 1) return;
  // 마스터가 + − 로 정한 글씨 크기 배율. 커져서 넘치면 박스를 가운데 기준으로 넓힘 (그림 밖으로는 안 나감)
  fs = Math.max(6, fs * scale); ov.style.fontSize = `${fs}px`;
  if (scale < 1) return;
  const bx = ox + x * rw, by = oy + y * rh, bw = w * rw, bh = h * rh;
  ov.style.flexWrap = 'nowrap'; ov.style.width = 'auto';
  const need = Math.min(rw, Math.max(bw, ov.scrollWidth + fs * 0.4));
  ov.style.flexWrap = ''; ov.style.width = `${need}px`;
  const nh = Math.min(rh, Math.max(bh, ov.scrollHeight));
  ov.style.height = `${nh}px`;
  ov.style.left = `${Math.min(ox + rw - need, Math.max(ox, bx + bw / 2 - need / 2))}px`;
  ov.style.top = `${Math.min(oy + rh - nh, Math.max(oy, by + bh / 2 - nh / 2))}px`;
}
// 악보 윗부분에서 색깔 손글씨 송폼(빨강·초록·파랑 글씨) 자리를 자동으로 찾기. 검은 제목·음표와 좁은 'A' 구간 표시는 건너뜀
function detectFlowBox(img) {
  try {
    const W = 400, H = Math.round(W * img.naturalHeight / img.naturalWidth);
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(img, 0, 0, W, H);
    const top = Math.round(H * 0.35), d = cx.getImageData(0, 0, W, top).data;
    const col = new Uint8Array(W * top); // 0 없음, 1 색깔, 2 빨강
    for (let y = 0; y < top; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4, r = d[i], g = d[i + 1], b = d[i + 2];
      if (Math.max(r, g, b) - Math.min(r, g, b) > 70 && r + g + b < 640) col[y * W + x] = r > g + 50 && r > b + 50 ? 2 : 1;
    }
    const rowHas = (y, xa, xb) => { let n = 0; for (let x = xa; x <= xb; x++) if (col[y * W + x]) n++; return n; };
    const cands = [], groups = [];
    for (let y = 0; y < top; y++) {
      if (rowHas(y, 0, W - 1) < 2) continue;
      let y1 = y, gap = 0;
      for (let k = y + 1; k < top && gap <= 3; k++) { if (rowHas(k, 0, W - 1) >= 2) { y1 = k; gap = 0; } else gap++; }
      // 같은 줄 안에서 떨어진 덩어리 나누기
      const cnt = new Array(W).fill(0);
      for (let yy = y; yy <= y1; yy++) for (let x = 0; x < W; x++) if (col[yy * W + x]) cnt[x]++;
      const segs = []; let s0 = -1, last = -1;
      for (let x = 0; x < W; x++) if (cnt[x]) { if (s0 < 0 || x - last > W * 0.06) { if (s0 >= 0) segs.push([s0, last]); s0 = x; } last = x; }
      if (s0 >= 0) segs.push([s0, last]);
      // 왼쪽 끝의 좁은 덩어리('A' 구간 표시)만 빼고 나머지는 한 송폼으로 묶음 (검은 글자 사이로 색이 끊겨도)
      const keep = segs.filter(([p, q]) => !(q - p < W * 0.07 && p < W * 0.15 && segs.length > 1));
      if (!keep.length) { y = y1 + gap; continue; }
      const xa = keep[0][0], xb = keep[keep.length - 1][1];
      let ya = -1, yb = -1, red = 0;
      for (let yy = y; yy <= y1; yy++) if (rowHas(yy, xa, xb) >= 1) { if (ya < 0) ya = yy; yb = yy; }
      for (let yy = ya; yy <= yb; yy++) for (let x = xa; x <= xb; x++) if (col[yy * W + x] === 2) red++;
      const w = (xb - xa) / W, h = (yb - ya + 1) / H;
      const gr = { xa, xb, ya, yb, red };
      groups.push(gr);
      if (w >= 0.2 && h >= 0.012) cands.push(gr);
      y = y1 + gap;
    }
    // 송폼은 보통 빨간 int 로 시작 → 빨간 글씨가 있는 덩어리를 먼저 (색깔 제목은 건너뜀)
    const c = cands.find((q) => q.red >= 6) || cands.find((q) => q.ya / H < 0.2);
    if (!c) return null;
    // 송폼 바로 아래·위에 붙은 작은 메모 줄(남 solo~함께, 8va 등)도 함께 지움. 왼쪽 'A' 같은 좁은 표시는 제외
    const box = { ...c };
    for (let pass = 0; pass < 2; pass++) for (const g of groups) {
      if (g === c || g.xb - g.xa < W * 0.05) continue;
      const near = g.ya - box.yb <= H * 0.03 && box.ya - g.yb <= H * 0.015;
      const over = g.xb >= box.xa - W * 0.05 && g.xa <= box.xb + W * 0.05;
      if (near && over && g.yb / H < 0.33) { box.xa = Math.min(box.xa, g.xa); box.xb = Math.max(box.xb, g.xb); box.ya = Math.min(box.ya, g.ya); box.yb = Math.max(box.yb, g.yb); }
    }
    const px = 0.02, py = 0.006, r4 = (n) => Math.round(n * 10000) / 10000;
    const bx = Math.max(0, box.xa / W - px), by = Math.max(0, box.ya / H - py);
    return { x: r4(bx), y: r4(by), w: r4(Math.min(1 - bx, (box.xb - box.xa + 1) / W + 2 * px)), h: r4(Math.min(1 - by, (box.yb - box.ya + 1) / H + 2 * py)) };
  } catch {}
  return null;
}
const layoutAllOv = () => document.querySelectorAll('.flow-ov, .score-mark, .score-cover, .score-paint').forEach(layoutOv);
document.addEventListener('load', (e) => { if (e.target.tagName === 'IMG' && e.target.parentElement) e.target.parentElement.querySelectorAll('.flow-ov, .score-mark, .score-cover, .score-paint').forEach(layoutOv); }, true);
addEventListener('resize', layoutAllOv);
// 콘티·악보함 화면: 악보 위에서 마우스 휠을 굴리면 악보 크기가 바뀜 (마우스 자리 기준, 크기는 기억)
let scoreZoom = Math.min(3, Math.max(0.4, +localStorage.getItem('scoreZoom') || 1));
function applyScoreZoom() {
  document.documentElement.style.setProperty('--sz', scoreZoom);
  localStorage.setItem('scoreZoom', scoreZoom);
  let bar = document.getElementById('szbar');
  if (!bar) {
    bar = document.createElement('div'); bar.id = 'szbar';
    bar.innerHTML = '🔍 악보 <b></b><button type="button" data-z="-">−</button><button type="button" data-z="+">＋</button><button type="button" data-z="1">원래 크기</button>';
    bar.addEventListener('click', (e) => {
      const z = e.target.closest('[data-z]'); if (!z) return;
      scoreZoom = z.dataset.z === '1' ? 1 : Math.round(Math.min(3, Math.max(0.4, scoreZoom * (z.dataset.z === '+' ? 1.2 : 1 / 1.2))) * 100) / 100;
      applyScoreZoom(); layoutAllOv();
    });
    document.body.appendChild(bar);
  }
  bar.querySelector('b').textContent = `${Math.round(scoreZoom * 100)}%`;
  bar.hidden = scoreZoom === 1 || !document.querySelector('#app .scores');
}
applyScoreZoom(); setTimeout(applyScoreZoom, 1500);
addEventListener('hashchange', () => setTimeout(applyScoreZoom, 50));
document.addEventListener('wheel', (e) => {
  const si = e.target.closest('#app .scores .sheet-img');
  if (!si) return;
  e.preventDefault();
  const nz = Math.round(Math.min(3, Math.max(0.4, scoreZoom * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)))) * 100) / 100;
  if (nz === scoreZoom) return;
  const sc = si.closest('.scores'), r = si.getBoundingClientRect();
  const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
  scoreZoom = nz; applyScoreZoom(); layoutAllOv();
  const r2 = si.getBoundingClientRect(); // 마우스 밑의 악보 자리가 그대로 있도록 화면 맞춤
  window.scrollBy(0, r2.top + fy * r2.height - e.clientY);
  sc.scrollLeft += r2.left + fx * r2.width - e.clientX;
}, { passive: false });
// 콘티·악보함: 악보를 마우스 왼쪽 버튼으로 누른 채 끌면 악보가 움직임 (살짝 누르기만 하면 예전처럼 크게 보기)
let pan = null, panMoved = false;
document.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'mouse' || e.button !== 0) return;
  const si = e.target.closest('#app .scores .sheet-img');
  if (!si) return;
  pan = { sc: si.closest('.scores'), x: e.clientX, y: e.clientY, sl: si.closest('.scores').scrollLeft, sy: scrollY };
  panMoved = false;
});
document.addEventListener('pointermove', (e) => {
  if (!pan) return;
  const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
  if (!panMoved && Math.hypot(dx, dy) < 5) return;
  if (!panMoved) { panMoved = true; document.body.classList.add('panning'); }
  pan.sc.scrollLeft = pan.sl - dx;
  scrollTo(scrollX, pan.sy - dy);
  e.preventDefault();
});
const endPan = () => { if (pan) { pan = null; document.body.classList.remove('panning'); } };
document.addEventListener('pointerup', endPan);
document.addEventListener('pointercancel', endPan);
// 끌고 난 뒤의 클릭은 무시 (크게 보기·송폼 창이 열리지 않게)
document.addEventListener('click', (e) => { if (panMoved) { panMoved = false; e.preventDefault(); e.stopPropagation(); } }, true);
document.addEventListener('dragstart', (e) => { if (e.target.closest && e.target.closest('#app .scores')) e.preventDefault(); });
function flowHTML(flow) {
  const parts = String(flow || '').split('~').map((p) => p.trim()).filter(Boolean);
  return parts.map((p, i) => `<span class="fseg ${flowCls(p)}">${esc(p)}${i < parts.length - 1 ? '<i class="fsep">~</i>' : ''}</span>`).join('');
}
const $ = (sel) => document.querySelector(sel);

function fmtDate(d) {
  const [y, m, day] = d.split('-').map(Number);
  const w = DAYS[new Date(y, m - 1, day).getDay()];
  return `${y}.${String(m).padStart(2, '0')}.${String(day).padStart(2, '0')} (${w})`;
}
function todayStr() {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}
function nextDay(dow) { // 0=일, 5=금
  const t = new Date();
  t.setDate(t.getDate() + ((dow - t.getDay() + 7) % 7));
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}
function versionOf(song, key) {
  return song.versions.find((v) => v.key === key) || song.versions[0];
}
function hasScore(song) { return song.versions.some((v) => v.files && v.files.length); }

/* ---------- 인도 기록 통계 ---------- */
const RECENT_DAYS = 21; // 이 기간 안에 부른 곡은 "최근에 불렀어요" 경고

// songId가 들어간 콘티 목록 (최신순). before가 있으면 그 날짜보다 앞선 것만, 없으면 오늘까지
function usage(songId, before) {
  const limit = before || todayStr();
  return setlists
    .filter((x) => (before ? x.date < limit : x.date <= limit) && x.songs.some((it) => it.songId === songId))
    .sort((a, b) => b.date.localeCompare(a.date));
}
function daysBetween(a, b) {
  const p = (d) => { const [y, m, day] = d.split('-').map(Number); return Date.UTC(y, m - 1, day); };
  return Math.round((p(b) - p(a)) / 86400000);
}
function agoText(days) {
  if (days <= 0) return '오늘';
  if (days < 7) return `${days}일 전`;
  if (days < 60) return `${Math.round(days / 7)}주 전`;
  return `${Math.round(days / 30)}개월 전`;
}
function recentWarn(songId, onDate) {
  const prev = usage(songId, onDate)[0];
  if (!prev) return null;
  const d = daysBetween(prev.date, onDate);
  return d <= RECENT_DAYS ? { prev, days: d } : null;
}
function ytId(url) {
  const m = String(url || '').match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([\w-]{11})/);
  return m ? m[1] : null;
}
// 악보가 없을 때: 인터넷에서 악보 찾기 (곡 제목 + 키 + '악보')
function scoreSearch(title, key, small) {
  const t = String(title || '').replace(/\s*\(.*?\)\s*/g, ' ').trim();
  const q = encodeURIComponent(`${t} 악보${key ? ` ${key}키` : ''}`);
  const q2 = encodeURIComponent(`${t} 악보 코드`);
  return `<div class="scoresearch${small ? ' small' : ''}">
    <span>🔎 인터넷에서 악보 찾기</span>
    <a class="btn small" href="https://search.naver.com/search.naver?where=image&query=${q}" target="_blank" rel="noopener">네이버 이미지</a>
    <a class="btn small" href="https://www.google.com/search?tbm=isch&q=${q}" target="_blank" rel="noopener">구글 이미지</a>
    <a class="btn small" href="https://search.naver.com/search.naver?query=${q2}" target="_blank" rel="noopener">네이버 검색</a>
  </div>`;
}
function keyBadge(k) { return k ? `<span class="badge">${esc(k)}</span>` : `<span class="badge none">키 ?</span>`; }

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 2200);
}

/* ---------- 모달 ---------- */
function openModal(html, narrow) {
  const m = $('#modal');
  m.innerHTML = `<div class="sheet card ${narrow === true ? 'narrow' : narrow || ''}" role="dialog" aria-modal="true">
    <button class="close" aria-label="닫기" data-close>×</button>${html}</div>`;
  m.hidden = false;
  document.body.style.overflow = 'hidden';
}
function closeModal() {
  const m = $('#modal');
  m.hidden = true; m.innerHTML = '';
  document.querySelectorAll('.fe-brush').forEach((n) => n.remove());
  document.body.style.overflow = '';
}
$('#modal').addEventListener('click', (e) => {
  if (e.target.id === 'modal' || e.target.closest('[data-close]')) closeModal();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !wm) closeModal(); });

function openYoutube(songId, url) {
  const s = songMap[songId];
  const id = ytId(url || (s && s.youtube));
  if (!id) return;
  openModal(`<h1>${esc(s.title)}</h1>
    <div class="video"><iframe src="https://www.youtube.com/embed/${id}?autoplay=1&rel=0"
      allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe></div>
    <div class="row" style="margin-top:12px"><span class="spacer"></span>
      <a class="btn small" href="https://www.youtube.com/watch?v=${id}" target="_blank" rel="noopener">유튜브에서 열기 ↗</a></div>`);
}

function openSong(songId, key) {
  const s = songMap[songId];
  const v = versionOf(s, key);
  const tabs = s.versions.length > 1
    ? `<div class="vtabs">${s.versions.map((x) => `<button class="btn small ${x.key === v.key ? 'primary' : ''}" data-act="song-ver" data-id="${s.id}" data-key="${esc(x.key)}">${esc(x.key)} 키</button>`).join('')}</div>` : '';
  const flow = v.flow || s.flow;
  const used = usage(s.id);
  const statLine = used.length
    ? `<div class="stat-line">지금까지 <b>${used.length}번</b> 인도 · 마지막 ${fmtDate(used[0].date)} ${esc(used[0].service)} (${agoText(daysBetween(used[0].date, todayStr()))})
        ${used.length > 1 ? `<details><summary>전체 날짜 보기</summary>${used.map((x) => `<a href="#/setlist/${encodeURIComponent(slId(x))}" data-close>${fmtDate(x.date)} ${esc(x.service)}</a>`).join('')}</details>` : ''}</div>`
    : `<div class="stat-line">아직 인도한 기록이 없어요</div>`;
  openModal(`<h1>${esc(s.title)}</h1>
    <div class="row">${keyBadge(v.key)}${s.artist ? `<span class="sub" style="margin:0">${esc(s.artist)}</span>` : ''}
      ${s.time ? `<span class="sub" style="margin:0">${esc(s.time)}${s.tempo ? ` · ♩=${s.tempo}` : ''}</span>` : ''}</div>
    ${tabs}
    ${statLine}
    ${flow && !v.files.length ? `<div class="flow sf">${flowHTML(flow)}</div>` : ''}
    ${canEdit() ? `<div class="row" style="margin-top:6px"><button class="btn small" data-act="base-flow" data-id="${s.id}" data-key="${esc(v.key || '')}">🎵 ${flow ? '기본 송폼 고치기' : '기본 송폼 넣기'}</button></div>` : ''}
    ${s.memo ? `<div class="memo">${esc(s.memo)}</div>` : ''}
    <div class="row song-actions">
      ${canEdit() ? `<button class="btn primary" data-act="add-to" data-id="${s.id}" data-key="${esc(v.key || '')}">＋ 콘티에 추가</button>` : ''}
      ${ytId(s.youtube) ? `<button class="btn yt" data-act="yt" data-id="${s.id}">▶ 유튜브</button>` : ''}
    </div>
    ${v.files.length ? `<div class="scores">${v.files.map((f, k) => sheetHTML(f, k, { flow, box: boxOf(v), marks: marksOf(v), covers: coversOf(v), paint: paintOf(v), title: s.title, zoom: `data-act="zoom" data-id="${s.id}" data-key="${esc(v.key || '')}"`, attrs: canEdit() ? `data-act="base-flow" data-id="${s.id}" data-key="${esc(v.key || '')}"` : '' })).join('')}</div>`
      : `<div class="noscore">아직 악보 파일이 없어요${scoreSearch(s.title, v.key)}${canEdit() ? '<p class="sub" style="margin:8px 0 0;font-size:13px">찾은 악보를 사진으로 저장한 뒤 <b>악보함 → ＋ 새 곡 · 악보 올리기</b>로 올려 주세요</p>' : ''}</div>`}`);
}

/* ---------- 인도자: 작성 중인 콘티 (미완성) ----------
   작성 시작 → 악보함에서 곡마다 [콘티에 추가] → 미완성 콘티 창 → [다음 곡 추가하기] 반복 → [💾 저장하기]로 완성 */
const CUR_KEY = 'worship.curdraft.v1';
const curDraft = () => {
  if (!isLeader()) return null;
  const id = readJSON(CUR_KEY, '');
  const sl = id && setlists.find((x) => slId(x) === id);
  return sl && canEditSetlist(sl) ? sl : null;
};
const setCurDraft = (id) => writeJSON(CUR_KEY, id || '');
function addToDraft(songId, key) {
  const cur = curDraft();
  const sl = structuredClone(cur);
  if (sl.songs.some((it) => it.songId === songId)) { closeModal(); return showDraft('이미 콘티에 있는 곡이에요'); }
  const s = songMap[songId];
  sl.songs.push({ songId, key: key || (s && s.versions[0].key) || null });
  saveSetlist(sl);
  const w = recentWarn(songId, sl.date);
  closeModal();
  showDraft(`${s ? s.title : '곡'}을(를) 추가했어요${w ? ` · ⚠ ${w.days}일 전에도 부른 곡` : ''}`);
}
function showDraft(msg) {
  const sl = curDraft();
  if (!sl) return;
  openModal(`<h1>✏️ 작성 중인 콘티 <small class="badge none">미완성</small></h1>
    <p class="sub" style="margin:0">${fmtDate(sl.date)} · ${esc(svcTitle(sl.service))}${msg ? ` · <b style="color:var(--accent)">${esc(msg)}</b>` : ''}</p>
    ${sl.songs.length ? `<ol class="draftlist">${sl.songs.map((it, i) => { const s = songMap[it.songId] || {};
      return `<li><span>${esc(s.title || '(알 수 없는 곡)')}</span> ${keyBadge(it.key)}
        <button class="btn small" data-act="dr-mv" data-i="${i}" data-d="-1" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button class="btn small danger" data-act="dr-rm" data-i="${i}">빼기</button></li>`; }).join('')}</ol>`
      : '<p class="sub">아직 곡이 없어요. 악보함에서 곡을 골라 주세요.</p>'}
    <div class="draft-actions">
      <button class="btn primary" data-act="dr-next">＋ 다음 곡 추가하기</button>
      <button class="btn" data-act="dr-edit">순서 · 메모 · 유튜브 편집</button>
      <button class="btn primary save" data-act="dr-save" ${sl.songs.length ? '' : 'disabled'}>💾 저장하기 (완성)</button>
    </div>
    <p class="memo">모든 곡을 고른 뒤 <b>💾 저장하기</b>를 누르면 콘티가 완성돼요.</p>`, true);
}
function draftBar() {
  const sl = curDraft();
  if (!sl) return '';
  return `<div class="draftbar"><div><b>✏️ 작성 중</b> ${fmtDate(sl.date).slice(5)} ${esc(svcTitle(sl.service))} · <b>${sl.songs.length}곡</b> <span class="badge none">미완성</span></div>
    <div class="row"><button class="btn small" data-act="dr-show">콘티 보기</button><button class="btn small primary" data-act="dr-save" ${sl.songs.length ? '' : 'disabled'}>💾 저장하기</button></div></div>`;
}

function openAddTo(songId, key) {
  if (curDraft()) return addToDraft(songId, key);
  const s = songMap[songId];
  const today = todayStr();
  const upcoming = setlists.filter((x) => x.date >= today && canEditSetlist(x)).sort((a, b) => a.date.localeCompare(b.date));
  const opts = upcoming.map((x) => `<option value="${esc(slId(x))}">${fmtDate(x.date)} ${esc(x.service)}</option>`).join('');
  openModal(`<h1>콘티에 추가</h1>
    <p class="sub">${esc(s.title)} ${keyBadge(key)}</p>
    <div class="field"><label>콘티 선택</label>
      <select id="add-target">${opts}<option value="__new">＋ 새 콘티 만들기</option></select></div>
    <div id="new-fields" ${opts ? 'hidden' : ''}>
      <div class="field"><label>날짜</label><input type="date" id="add-date" value="${nextDay(serviceDow(editableServices()[0] || ""))}"></div>
      <div class="field"><label>예배</label>${svcSelect('add-svc')}</div>
    </div>
    ${s.versions.length > 1 ? `<div class="field"><label>키</label><select id="add-key">${s.versions.map((v) => `<option ${v.key === key ? 'selected' : ''}>${esc(v.key)}</option>`).join('')}</select></div>` : ''}
    <div class="row" style="margin-top:16px"><span class="spacer"></span>
      <button class="btn primary" data-act="add-confirm" data-id="${s.id}" data-key="${esc(key || '')}">추가</button></div>`, true);
  const sel = $('#add-target');
  sel.value = opts ? sel.options[0].value : '__new';
  sel.addEventListener('change', () => ($('#new-fields').hidden = sel.value !== '__new'));
  bindSvcSelect('add-svc', 'add-date');
}

function confirmAdd(songId, key) {
  const k = $('#add-key') ? $('#add-key').value : key || null;
  const target = $('#add-target').value;
  let sl;
  if (target === '__new') {
    const date = $('#add-date').value;
    const service = svcValue('add-svc');
    if (!date) return toast('날짜를 선택해 주세요');
    if (!service) return toast('예배 이름을 적어 주세요');
    sl = setlists.find((x) => slId(x) === `${date}_${service}`) || { date, service, songs: [], memo: '' };
  } else {
    sl = setlists.find((x) => slId(x) === target);
  }
  sl = structuredClone(sl);
  sl.songs.push({ songId, key: k });
  saveSetlist(sl);
  closeModal();
  const w = recentWarn(songId, sl.date);
  if (isLeader()) { // 인도자: 이 콘티를 '작성 중'으로 두고 미완성 콘티 창 보여주기
    setCurDraft(slId(sl));
    return showDraft(`${songMap[songId].title}을(를) 추가했어요${w ? ` · ⚠ ${w.days}일 전에도 부른 곡` : ''}`);
  }
  toast(w ? `추가했어요 · ⚠ ${w.days}일 전에도 부른 곡이에요` : `${fmtDate(sl.date)} ${sl.service} 콘티에 추가했어요`);
  location.hash = `#/setlist/${encodeURIComponent(slId(sl))}`;
}

function openNewSetlist() {
  openModal(`<h1>새 콘티</h1>
    <div class="field"><label>예배</label>${svcSelect('new-svc')}</div>
    <div class="field"><label>날짜</label><input type="date" id="new-date" value="${nextDay(serviceDow(editableServices()[0] || ""))}"></div>
    <div class="row" style="margin-top:16px"><span class="spacer"></span>
      <button class="btn primary" data-act="new-confirm">만들기</button></div>`, true);
  bindSvcSelect('new-svc', 'new-date');
}


/* ---------- 새 곡 · 악보 올리기 ---------- */
function openNewSong() {
  openModal(`<h1>새 곡 · 악보 올리기</h1>
    <div class="field"><label>① 악보 사진 (여러 장 가능) — 고르면 제목·키를 자동으로 읽어요</label>
      <div class="row" style="gap:10px"><label class="btn primary ns-pick">🎼 악보 선택<input type="file" id="ns-files" accept="image/*" multiple hidden></label><span id="ns-fname" class="sub" style="margin:0">선택한 악보 없음</span></div></div>
    <div id="ns-ocr" class="ocrbox" hidden></div>
    <div class="field"><label>곡 제목</label><input id="ns-title" placeholder="예: 주의 이름 높이며"></div>
    <input type="hidden" id="ns-key" value="모름">
    <div class="field"><label>유튜브 링크 (선택)</label><input id="ns-yt" placeholder="https://youtu.be/..." autocapitalize="off"></div>
    <div class="row" style="margin-top:16px"><span class="spacer"></span><button class="btn primary" data-act="new-song-save">추가</button></div>`, true);
  $('#ns-files').addEventListener('change', (e) => {
    const fs = [...e.target.files];
    $('#ns-fname').textContent = fs.length ? (fs.length === 1 ? fs[0].name : `${fs[0].name} 외 ${fs.length - 1}장`) : '선택한 악보 없음';
    if (fs[0]) autoFill(fs[0]);
  });
}
// 악보 사진 → 제목·키·진행 순서 자동 입력 (OCR). 비어 있는 칸만 채우고, 악보함에 있는 곡이면 알려줌
let ocrLoading = null;
const loadOCR = () => ocrLoading || (ocrLoading = new Promise((res, rej) => {
  if (window.OCR) return res();
  const sc = document.createElement('script'); sc.src = 'ocr.js'; sc.onload = res; sc.onerror = () => rej(new Error('ocr.js'));
  document.head.appendChild(sc);
}));
const tnorm = (t) => String(t || '').replace(/[^가-힣A-Za-z0-9]/g, '');
const bigrams = (t) => { t = tnorm(t); const g = new Set(); for (let i = 0; i < t.length - 1; i++) g.add(t.slice(i, i + 2)); return g.size ? g : new Set([t]); };
function libraryMatch(title) {
  if (!tnorm(title)) return null;
  const a = bigrams(title);
  let best = null;
  for (const s of songs) {
    const b = bigrams(s.title);
    let both = 0; a.forEach((x) => b.has(x) && both++);
    const v = (2 * both) / (a.size + b.size);
    if (!best || v > best.v) best = { s, v };
  }
  return best && best.v >= 0.4 ? best.s : null;
}
async function autoFill(file) {
  const box = $('#ns-ocr');
  box.hidden = false; box.innerHTML = '🔍 악보를 읽는 중이에요… (처음 한 번은 10~20초 걸려요)';
  try {
    await loadOCR();
    const r = await OCR.read(file);
    if (!$('#ns-ocr')) return; // 창이 닫혔으면 그만
    const match = libraryMatch(r.title);
    const title = match ? match.title : r.title;
    const filled = [];
    if (title && !$('#ns-title').value.trim()) { $('#ns-title').value = title; filled.push(`제목 '${title}'`); }
    if (r.key && $('#ns-key').value === '모름') { $('#ns-key').value = r.key; filled.push(`키 ${r.key}`); }
    if (r.flow && $('#ns-flow') && !$('#ns-flow').value.trim()) { $('#ns-flow').value = r.flow; filled.push('진행 순서'); }
    box.innerHTML = `${filled.length ? `✨ 자동으로 채웠어요: <b>${esc(filled.join(' · '))}</b><br><small>글자를 읽어 추정한 거라 틀릴 수 있어요. 확인하고 고쳐 주세요.</small>` : '악보에서 제목·키를 읽지 못했어요. 직접 적어 주세요.'}
      ${match ? `<div class="ocrmatch">📚 악보함에 이미 있는 곡이에요: <b>${esc(match.title)}</b> (${match.versions.map((v) => esc(v.key || '?')).join(' · ')}) — 같은 키면 새로 올리지 않아도 돼요</div>` : ''}`;
  } catch {
    if ($('#ns-ocr')) box.innerHTML = '자동 인식을 쓸 수 없어요 (인터넷 연결 확인). 제목과 키를 직접 적어 주세요.';
  }
}
async function saveNewSong(btn) {
  const title = $('#ns-title').value.trim();
  const yt = $('#ns-yt').value.trim();
  const flow = $('#ns-flow') ? $('#ns-flow').value.trim() : '';
  const key = $('#ns-key').value === '모름' ? null : $('#ns-key').value;
  if (!title) return toast('곡 제목을 적어 주세요');
  if (yt && !ytId(yt)) return toast('유튜브 링크를 확인해 주세요');
  btn.disabled = true; btn.textContent = '저장 중…';
  const blobs = [];
  for (const f of $('#ns-files').files) blobs.push(await compressImage(f));
  let id;
  if (MODE !== 'team') {
    const files = await Promise.all(blobs.map(blobToDataURL));
    const r = await fetch('/api/import', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ submission: { type: 'worship-conti-submission', v: 1, newSongs: [{ tempId: 'tmp', title, key, youtube: yt, flow, files }] }, deploy: false }) })
      .then(async (x) => ({ ok: x.ok, text: await x.text() })).catch((e) => ({ ok: false, text: String(e) }));
    if (!r.ok) { btn.disabled = false; btn.textContent = '추가'; return toast('실패: ' + r.text); }
    await load();
    id = (songs.find((x) => x.title === title) || {}).id;
  } else {
    id = 'new-' + Date.now().toString(36);
    const refs = [];
    for (let i = 0; i < blobs.length; i++) { await idbPut(`${id}-${i}`, blobs[i]); refs.push(`idb:${id}-${i}`); }
    const song = { id, title, versions: [{ key, files: refs }], time: null, tempo: null, flow, memo: '', tags: ['새 곡'], youtube: yt, _new: true };
    const ns = readNewSongs(); ns[id] = song; writeJSON(NEWSONG_KEY, ns);
    songs.push(song); songMap[id] = song;
    // 바로 비공개 보관함으로 보내 1~2분 뒤 팀 사이트 악보함에 올라가게
    if (blobs.length && access && access.inbox) {
      const who = (entry && entry.name) || (entry && entry.role === 'master' ? '마스터' : access.name || '');
      const files = await Promise.all(blobs.map(blobToDataURL));
      const sent = await uploadInbox({ type: 'worship-conti-submission', v: 1, createdAt: new Date().toISOString(),
        from: { name: who, login: access.login || '' }, newSongs: [{ tempId: id, title, key, youtube: yt, flow, files }], message: `악보 올림: ${title}` });
      toast(sent ? '✅ 악보를 올렸어요. 1~2분 뒤 팀 사이트 악보함에 들어가요' : '악보를 보내지 못했어요. 이 기기 악보함에는 들어 있어요');
    }
  }
  closeModal(); render();
  if (MODE !== 'team') toast('악보함에 추가했어요 (팀 사이트 반영은 관리에서)');
  else if (!blobs.length) toast('새 곡을 추가했어요. 콘티에 넣고 저장하기를 눌러 주세요');
  const ns2 = id && songMap[id];
  // 악보를 올렸으면 바로 송폼 고치기 창 (송폼·구간 표시·지우개)
  if (ns2 && blobs.length) openBaseFlowEditor(id, (ns2.versions.find((v) => v.files.length) || ns2.versions[0]).key);
  else if (id) openSong(id);
}

/* ---------- 여러 악보 한꺼번에 올리기 ----------
   사진첩에서 여러 장 선택 → 한 장씩 자동 인식(제목·키·진행) → 확인·수정 → 저장
   같은 제목·같은 키는 한 곡의 여러 쪽으로 묶음. 악보함에 같은 키 악보가 이미 있으면 건너뜀 */
let bulk = [];
function openBulk() {
  bulk = [];
  openModal(`<h1>📚 여러 악보 한꺼번에 올리기</h1>
    <p class="sub" style="margin:0 0 8px">사진첩에서 악보를 <b>여러 장 골라</b> 주세요. 한 장씩 제목과 키를 자동으로 읽어요.</p>
    <input type="file" id="bk-files" accept="image/*" multiple>
    <div id="bk-progress" class="ocrbox" hidden></div>
    <div id="bk-list"></div>
    <div id="bk-actions" class="row" style="margin-top:14px" hidden>
      <span class="sub" id="bk-sum" style="margin:0"></span><span class="spacer"></span>
      <button class="btn primary" data-act="bk-save">${MODE === 'team' ? '💾 저장하기' : '저장하고 팀 사이트에 반영'}</button>
    </div>`);
  $('#bk-files').addEventListener('change', (e) => startBulk([...e.target.files]));
}
const KEY_OPTS = ['모름', ...KEY_ORDER];
function bulkRow(r, i) {
  const st = r.state === 'wait' ? '<span class="sub">대기 중</span>'
    : r.state === 'read' ? '<span class="sub">🔍 읽는 중…</span>' : bulkNote(r);
  return `<div class="bk-row ${r.skip ? 'skip' : ''}" data-i="${i}">
    <img src="${r.url}" alt="">
    <div class="bk-fields">
      <div class="row"><input class="bk-title" placeholder="곡 제목" value="${esc(r.title || '')}" ${r.state !== 'done' ? 'disabled' : ''}>
        <select class="bk-key" ${r.state !== 'done' ? 'disabled' : ''}>${KEY_OPTS.map((k) => `<option ${k === (r.key || '모름') ? 'selected' : ''}>${k}</option>`).join('')}</select></div>
      <input class="bk-flow" placeholder="진행 순서 (선택)" value="${esc(r.flow || '')}" ${r.state !== 'done' ? 'disabled' : ''}>
      <div class="bk-note">${st}
        ${r.state === 'done' ? `<label class="row" style="gap:4px;font-size:13px"><input type="checkbox" class="bk-skip" ${r.skip ? 'checked' : ''}>건너뛰기</label>` : ''}</div>
    </div></div>`;
}
function bulkNote(r) {
  const m = libraryMatch(r.title);
  const k = r.key || null;
  if (!r.title) return '<span class="warn-t">⚠ 제목을 적어 주세요</span>';
  if (!m && tnorm(r.title).length > 16) return '<span class="warn-t">⚠ 제목을 확인해 주세요 (가사를 제목으로 읽었을 수 있어요)</span>';
  if (!m) return '<span class="new-t">🆕 새 곡</span>';
  const has = m.versions.find((v) => (v.key || null) === k && v.files && v.files.length);
  if (has) return `<span class="warn-t">⚠ 악보함에 <b>${esc(m.title)} ${esc(k || '')}</b> 악보가 이미 있어요</span>`;
  return `<span class="new-t">📚 악보함의 <b>${esc(m.title)}</b>에 ${esc(k || '키 미정')} 악보 추가</span>`;
}
function drawBulk() {
  const box = $('#bk-list');
  if (!box) return;
  box.innerHTML = bulk.map(bulkRow).join('');
  const done = bulk.filter((r) => r.state === 'done');
  const go = done.filter((r) => !r.skip);
  $('#bk-actions').hidden = !done.length || done.length < bulk.length;
  if ($('#bk-sum')) $('#bk-sum').textContent = `${go.length}장 저장 · ${done.length - go.length}장 건너뜀`;
}
// 화면에서 고친 값 반영
function collectBulk() {
  document.querySelectorAll('.bk-row').forEach((el) => {
    const r = bulk[+el.dataset.i];
    if (!r || r.state !== 'done') return;
    r.title = el.querySelector('.bk-title').value.trim();
    const k = el.querySelector('.bk-key').value;
    r.key = k === '모름' ? null : k;
    r.flow = el.querySelector('.bk-flow').value.trim();
    r.skip = el.querySelector('.bk-skip').checked;
  });
}
async function startBulk(files) {
  bulk = files.map((f) => ({ file: f, url: URL.createObjectURL(f), state: 'wait' }));
  drawBulk();
  const prog = $('#bk-progress');
  prog.hidden = false;
  try { await loadOCR(); } catch { prog.textContent = '자동 인식을 쓸 수 없어요 (인터넷 연결 확인). 제목·키를 직접 적어 주세요.'; }
  for (let i = 0; i < bulk.length; i++) {
    if (!$('#bk-list')) return; // 창을 닫으면 멈춤
    collectBulk();
    const r = bulk[i];
    r.state = 'read';
    prog.textContent = `🔍 ${i + 1} / ${bulk.length} 읽는 중… (처음 한 번은 10~20초 걸려요)`;
    drawBulk();
    try {
      const g = window.OCR ? await OCR.read(r.file) : {};
      const m = libraryMatch(g.title);
      r.title = m ? m.title : g.title || '';
      r.key = g.key || null;
      r.flow = g.flow || '';
      // 제목을 못 읽었고 바로 앞 악보와 이어지는 쪽이면 앞 곡의 다음 쪽으로
      if (!r.title && i > 0 && bulk[i - 1].title) { r.title = bulk[i - 1].title; r.key = r.key || bulk[i - 1].key; r.page2 = true; }
    } catch { r.title = r.title || ''; }
    r.state = 'done';
    const m = libraryMatch(r.title);
    r.skip = !!(m && m.versions.find((v) => (v.key || null) === (r.key || null) && v.files && v.files.length));
    drawBulk();
  }
  prog.innerHTML = '✨ 다 읽었어요. <b>제목·키를 확인</b>하고 틀린 곳은 고친 뒤 저장해 주세요. (같은 제목·같은 키는 한 곡의 여러 쪽으로 묶여요)';
}
async function saveBulk(btn) {
  collectBulk();
  const go = bulk.filter((r) => r.state === 'done' && !r.skip);
  if (!go.length) return toast('저장할 악보가 없어요');
  if (go.some((r) => !r.title)) return toast('제목이 비어 있는 악보가 있어요');
  btn.disabled = true; btn.textContent = '저장 중…';
  // 같은 제목·키끼리 묶기 (순서 유지)
  const groups = [];
  for (const r of go) {
    const g = groups.find((x) => tnorm(x.title) === tnorm(r.title) && x.key === r.key);
    const blob = await compressImage(r.file);
    if (g) { g.blobs.push(blob); if (!g.flow && r.flow) g.flow = r.flow; }
    else groups.push({ title: r.title, key: r.key, flow: r.flow, blobs: [blob] });
  }
  const newSongs = [];
  for (const [i, g] of groups.entries()) {
    newSongs.push({ tempId: `bulk-${Date.now().toString(36)}-${i}`, title: g.title, key: g.key, youtube: '', flow: g.flow, files: await Promise.all(g.blobs.map(blobToDataURL)) });
  }
  if (MODE !== 'team') {
    const r = await fetch('/api/import', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ submission: { type: 'worship-conti-submission', v: 1, newSongs }, deploy: true }) })
      .then(async (x) => ({ ok: x.ok, text: await x.text() })).catch((e) => ({ ok: false, text: String(e) }));
    if (!r.ok) { btn.disabled = false; btn.textContent = '저장하고 팀 사이트에 반영'; return toast('실패: ' + r.text); }
    closeModal(); await load(); render();
    return toast('✅ ' + r.text);
  }
  // 인도자: 이 기기 악보함에도 넣고(콘티에 바로 쓰기), 마스터에게 보낼 파일 만들기
  const ns = readNewSongs();
  for (const [i, g] of groups.entries()) {
    const id = newSongs[i].tempId;
    const refs = [];
    for (let j = 0; j < g.blobs.length; j++) { await idbPut(`${id}-${j}`, g.blobs[j]); refs.push(`idb:${id}-${j}`); }
    const song = { id, title: g.title, versions: [{ key: g.key, files: refs }], time: null, tempo: null, flow: g.flow, memo: '', tags: ['새 곡'], youtube: '', _new: true };
    ns[id] = song; songs.push(song); songMap[id] = song;
  }
  writeJSON(NEWSONG_KEY, ns);
  const who = (entry && entry.name) || (entry && entry.role === 'master' ? '마스터' : access.name || '');
  const sub = { type: 'worship-conti-submission', v: 1, createdAt: new Date().toISOString(),
    from: { name: who, login: access.login || '' }, newSongs, message: `악보 ${newSongs.length}곡 올림` };
  const name = `콘티_악보${newSongs.length}곡_${who || '인도자'}_${todayStr()}.json`.replace(/\s+/g, '');
  const file = new File([JSON.stringify(sub)], name, { type: 'application/json' });
  closeModal(); render();
  if (await uploadInbox(sub)) return toast('✅ 저장했어요. 1~2분 뒤 팀 사이트 악보함에 올라가요');
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return toast('저장했어요. 마스터가 반영하면 악보함에 들어가요'); } catch (e) { if (e.name === 'AbortError') return toast('저장을 취소했어요. 악보는 이 기기 악보함에 들어 있어요'); }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  toast('저장했어요. 내려받은 파일을 카톡으로 마스터에게 보내 주세요');
}

/* ---------- 저장하기 → 비공개 보관함으로 바로 올리기 (집 컴퓨터가 1~2분 안에 자동 반영) ---------- */
async function uploadInbox(sub) {
  if (!(access && access.inbox)) return false;
  const { repo, token } = access.inbox;
  const blob = new Blob([JSON.stringify(sub)], { type: 'application/json' });
  const b64 = (await blobToDataURL(blob)).split(',')[1];
  const path = `inbox/${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}_${Math.random().toString(36).slice(2, 8)}.json`;
  const r = await fetch(`https://api.github.com/repos/${repo}/contents/${path}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
    body: JSON.stringify({ message: `저장: ${(sub.from && sub.from.name) || ''} ${(sub.setlist && sub.setlist.date) || ''}`, content: b64 }),
  }).catch(() => null);
  return !!(r && r.ok);
}

/* ---------- 인도자 → 마스터에게 보내기 ---------- */
function openSend() {
  const sl = currentSetlist();
  const newCount = sl.songs.filter((it) => (songMap[it.songId] || {})._new).length;
  openModal(`<h1>💾 저장하기</h1>
    <p class="sub">${fmtDate(sl.date)} ${esc(sl.service)} · 곡 ${sl.songs.length}개${newCount ? ` · 새 곡 ${newCount}개(악보 포함)` : ''}</p>
    ${!entry.name && entry.role !== 'master' && (access.people || []).length > 1 ? `<div class="field"><label>보내는 사람</label><select id="sd-who">${access.people.map((n) => `<option ${n === readJSON('worship.me.v1', '') ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div>` : ''}
    <div class="field"><label>마스터에게 남길 말 (선택)</label><textarea id="sd-msg" rows="2" placeholder="예: 3번 곡 키를 한 키 올렸어요"></textarea></div>
    <div class="field"><label>${esc(sl.service)} 팀원 비밀번호 바꾸기 요청 (선택 · 영문·숫자 4자 이상)</label><input id="sd-pw" autocapitalize="off" autocorrect="off"></div>
    <div class="row" style="margin-top:14px"><span class="spacer"></span><button class="btn primary" data-act="send-go">💾 저장하기</button></div>
    <p class="memo">${access && access.inbox ? '저장하면 <b>바로 올라가고</b>, 1~2분 뒤 팀 사이트에 반영돼요. 어디서 다시 열어도 보여요.'
      : '저장하면 <b>콘티 파일</b>이 만들어져요. 마스터가 반영하면 팀원에게 보여요.<br>📱 휴대폰: 공유 창이 열리면 <b>카카오톡</b> → 마스터에게 보내 주세요.<br>💻 컴퓨터: 파일이 내려받아져요. 카톡으로 마스터에게 보내 주세요.'}</p>`, true);
}
async function sendGo(btn) {
  const sl = structuredClone(currentSetlist());
  const pw = $('#sd-pw').value.trim();
  if (pw && (pw.length < 4 || !/^[\x21-\x7E]+$/.test(pw))) return toast('비밀번호는 영문·숫자 4자 이상이어야 해요');
  btn.disabled = true; btn.textContent = '만드는 중…';
  const newSongs = [];
  for (const id of [...new Set(sl.songs.map((it) => it.songId))]) {
    const s = songMap[id];
    if (!s || !s._new) continue;
    const files = [];
    for (const f of s.versions[0].files) { const b = await idbGet(f.slice(4)); if (b) files.push(await blobToDataURL(b)); }
    newSongs.push({ tempId: id, title: s.title, key: s.versions[0].key, youtube: s.youtube, flow: s.flow, files });
  }
  const who = entry.name || (entry.role === 'master' ? '마스터' : $('#sd-who') ? $('#sd-who').value : access.name || '');
  if ($('#sd-who')) writeJSON('worship.me.v1', who);
  const sub = { type: 'worship-conti-submission', v: 1, createdAt: new Date().toISOString(),
    from: { name: who, login: access.login || '' }, service: sl.service, setlist: sl, newSongs,
    message: $('#sd-msg').value.trim(), passwordRequest: pw || null };
  const name = `콘티_${sl.date}_${sl.service}_${who || access.login || '인도자'}.json`.replace(/\s+/g, '');
  const file = new File([JSON.stringify(sub)], name, { type: 'application/json' });
  const done = (how) => {
    const sent = readJSON(SENT_KEY, {});
    sent[slId(sl)] = new Date().toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const at = readJSON('worship.sentAt.v1', {}); at[slId(sl)] = Date.now(); writeJSON('worship.sentAt.v1', at);
    writeJSON(SENT_KEY, sent); if (readJSON(CUR_KEY, '') === slId(sl)) setCurDraft(''); closeModal(); render(); toast(how);
  };
  if (await uploadInbox(sub)) return done('✅ 저장했어요. 1~2분 뒤 팀 사이트에 올라가요 (어디서 열어도 보여요)');
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return done('저장했어요. 마스터가 반영하면 팀 사이트에 올라가요'); }
    catch (e) { if (e.name === 'AbortError') { btn.disabled = false; btn.textContent = '💾 저장하기'; return; } }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  done('저장했어요. 내려받은 파일을 카톡으로 마스터에게 보내 주세요');
}

/* ---------- 마스터: 인도자가 보낸 콘티 가져오기 ---------- */
let impData = null;
let impInboxId = null;
async function previewImport(file, preset, inboxId) {
  let sub = preset;
  impInboxId = inboxId || null;
  if (!sub) { try { sub = JSON.parse(await file.text()); } catch { return toast('콘티 파일을 읽을 수 없어요'); } }
  if (!sub || sub.type !== 'worship-conti-submission') return toast('인도자 페이지에서 만든 콘티 파일이 아니에요');
  impData = sub;
  const sl = sub.setlist;
  const tmp = Object.fromEntries((sub.newSongs || []).map((n) => [n.tempId, n]));
  const exists = sl && setlists.find((x) => slId(x) === slId(sl));
  $('#imp-preview').innerHTML = `<div class="imp">
    <p><b>${esc((sub.from && sub.from.name) || '이름 없음')}</b>${sub.from && sub.from.login ? ` (${esc(sub.from.login)})` : ''} · ${sub.createdAt ? new Date(sub.createdAt).toLocaleString('ko-KR') : ''}</p>
    ${sl ? `<p><b>${fmtDate(sl.date)} ${esc(sl.service)}</b>${exists ? ' <span class="badge none">같은 날짜 콘티를 새 내용으로 바꿔요</span>' : ''}</p>
    <ol>${sl.songs.map((it) => {
      const n = tmp[it.songId]; const s = songMap[it.songId];
      return `<li>${esc(n ? n.title : s ? s.title : '(알 수 없는 곡)')} ${keyBadge(it.key)}${n ? ` <span class="badge new">새 곡 · 악보 ${n.files.length}장</span>` : ''}${it.youtube ? ' ▶' : ''}${it.note ? ` <small>📝 ${esc(it.note)}</small>` : ''}</li>`;
    }).join('')}</ol>` : ''}
    ${!sl && (sub.newSongs || []).length ? `<p><b>악보 ${sub.newSongs.length}곡</b> (콘티 없이 악보만)</p>
      <ol>${sub.newSongs.map((n) => { const m = libraryMatch(n.title); return `<li>${esc(n.title)} ${keyBadge(n.key)} <span class="badge new">악보 ${n.files.length}장</span>${m ? ` <small>📚 악보함의 ${esc(m.title)}에 추가</small>` : ' <small>🆕 새 곡</small>'}</li>`; }).join('')}</ol>` : ''}
    ${sub.message ? `<p class="memo">💬 ${esc(sub.message)}</p>` : ''}
    ${sub.passwordRequest ? `<label class="row" style="gap:6px"><input type="checkbox" id="imp-pw" checked> ${esc(sl ? sl.service : '')} 팀원 비밀번호를 <b>${esc(sub.passwordRequest)}</b>(으)로 바꾸기</label>` : ''}
    <div class="row" style="margin-top:10px"><button class="btn primary" data-act="imp-go">반영하고 팀 사이트에 올리기</button>
      <button class="btn" data-act="imp-cancel">취소</button></div>
    <p class="memo" id="impmsg"></p></div>`;
}

/* ---------- 예배 모드 (전체화면 악보 넘기기) ---------- */
let wm = null; // { pages, i, fit, hud, lock }
// start: 처음 보여줄 곡 번호와 그 곡의 쪽 번호 (악보를 눌러 열 때)
function openWorship(sl, startSong = 0, startPage = 0) {
  if (!sl || !sl.songs.length) return;
  const pages = [];
  sl.songs.forEach((it, si) => {
    const s = songMap[it.songId];
    if (!s) return;
    const v = versionOf(s, it.key);
    const meta = { si, title: s.title, key: it.key || v.key, box: boxOf(v), marks: marksOf(v), covers: coversOf(v), paint: paintOf(v), flow: it.flow || v.flow || s.flow, note: it.note, link: it.linkNext };
    if (v.files.length) v.files.forEach((f, pi) => pages.push({ ...meta, file: f, pi, pn: v.files.length }));
    else pages.push({ ...meta, file: null, pi: 0, pn: 1 });
  });
  const titles = sl.songs.map((it) => (songMap[it.songId] || {}).title || '');
  const el = document.createElement('div');
  el.id = 'worship';
  el.innerHTML = `
    <div class="w-hud">
      <div class="w-top"><span class="w-pos"></span><span class="w-title"></span><span class="spacer"></span>
        <button class="w-btn" data-w="fit" title="화면 맞춤 바꾸기">↔</button>
        <button class="w-btn" data-w="close" aria-label="닫기">✕</button></div>
      <div class="w-flow"></div>
    </div>
    <div class="w-stage">${pages.map((pg, k) => `<div class="w-page" data-k="${k}" hidden>${pg.file
        ? `<div class="w-sheet">${pg.pi === 0 && !(pg.box && pg.flow) ? bandHTML(pg.flow) : ''}<div class="sheet-img"><img data-watch="1" data-src="${esc(pg.file)}" alt="${esc(pg.title)} 악보">${paintHTML(pg.paint, pg.pi)}${coversHTML(pg.covers, pg.pi)}${pg.pi === 0 ? ovHTML(pg.flow, pg.box) : ''}${marksHTML(pg.marks, pg.pi)}</div></div>`
        : `<div class="w-noscore"><div class="t">${esc(pg.title)}</div><div class="k">${esc(pg.key || '')}</div><div class="f sf">${pg.flow ? flowHTML(pg.flow) : '악보 없음'}</div>${scoreSearch(pg.title, pg.key)}</div>`}</div>`).join('')}</div>
    <div class="w-next"></div>`;
  document.body.appendChild(el);
  document.body.style.overflow = 'hidden';
  wm = { el, pages, titles, i: 0, fit: 'screen', hud: true, lock: null }; // 핸드폰·아이패드도 처음엔 악보 한 장이 한 화면에 다 보이게
  el.classList.add('fit-' + wm.fit);
  // 전체화면 + 화면 꺼짐 방지 (지원하는 기기에서만)
  try { const r = document.documentElement.requestFullscreen; if (r) document.documentElement.requestFullscreen().catch(() => {}); } catch {}
  keepAwake();
  el.addEventListener('click', onWorshipClick);
  el.addEventListener('touchstart', (e) => { wm.tx = e.touches[0].clientX; wm.ty = e.touches[0].clientY; }, { passive: true });
  el.addEventListener('touchend', (e) => {
    const dx = e.changedTouches[0].clientX - wm.tx, dy = e.changedTouches[0].clientY - wm.ty;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) { wm.swiped = true; go(dx < 0 ? 1 : -1); }
  }, { passive: true });
  const st = pages.findIndex((pg) => pg.si === startSong && pg.pi === startPage);
  showPage(st >= 0 ? st : Math.max(0, pages.findIndex((pg) => pg.si === startSong)));
}
async function keepAwake() {
  try { if ('wakeLock' in navigator) wm.lock = await navigator.wakeLock.request('screen'); } catch {}
}
document.addEventListener('visibilitychange', () => { if (wm && document.visibilityState === 'visible') keepAwake(); });
function closeWorship() {
  if (!wm) return;
  try { wm.lock && wm.lock.release(); } catch {}
  try { if (document.fullscreenElement) document.exitFullscreen(); } catch {}
  wm.el.remove(); wm = null;
  document.body.style.overflow = $('#modal').hidden ? '' : 'hidden'; // 곡 창에서 열었으면 곡 창은 그대로
}
function go(d) { if (wm) showPage(Math.max(0, Math.min(wm.pages.length - 1, wm.i + d))); }
function showPage(k) {
  const { el, pages } = wm;
  wm.i = k;
  el.querySelectorAll('.w-page').forEach((p) => (p.hidden = +p.dataset.k !== k));
  // 현재·앞뒤 장 미리 불러오기
  [k, k + 1, k - 1, k + 2].forEach((j) => {
    const img = el.querySelector(`.w-page[data-k="${j}"] img[data-src]`);
    if (img) hydrateImg(img);
  });
  const cur = el.querySelector(`.w-page[data-k="${k}"]`);
  cur.scrollTop = 0;
  const pg = pages[k];
  el.querySelector('.w-pos').textContent = `${pg.si + 1}/${wm.titles.length}`;
  el.querySelector('.w-title').innerHTML = `${esc(pg.title)} ${keyBadge(pg.key)}${pg.pn > 1 ? ` <small>${pg.pi + 1}/${pg.pn}쪽</small>` : ''}`;
  cur.querySelectorAll('.flow-ov, .score-mark, .score-cover, .score-paint').forEach(layoutOv);
  el.querySelector('.w-flow').innerHTML = (pg.flow ? `<span class="sf">${flowHTML(pg.flow)}</span>` : '') + (pg.note ? `<span class="w-note">${pg.flow ? '  ·  ' : ''}${esc(pg.note)}</span>` : '');
  const nextSong = wm.titles[pg.si + 1];
  const lastPageOfSong = pg.pi === pg.pn - 1;
  el.querySelector('.w-next').textContent = lastPageOfSong
    ? (nextSong ? `다음 ${pg.link ? '(이어서) ' : ''}▶ ${nextSong}` : '마지막 곡') : `다음 쪽 ▶`;
}
function onWorshipClick(e) {
  if (e.target.closest('a')) return; // 악보 찾기 링크는 그대로 열기
  const b = e.target.closest('[data-w]');
  if (b) {
    if (b.dataset.w === 'close') closeWorship();
    if (b.dataset.w === 'fit') {
      wm.el.classList.remove('fit-' + wm.fit);
      wm.fit = wm.fit === 'screen' ? 'width' : 'screen';
      wm.el.classList.add('fit-' + wm.fit);
      requestAnimationFrame(layoutAllOv);
    }
    return;
  }
  if (wm.swiped) { wm.swiped = false; return; }
  if (e.target.closest('.w-hud')) return;
  const x = e.clientX / innerWidth;
  if (x < 0.3) go(-1);
  else if (x > 0.7) go(1);
  else { wm.hud = !wm.hud; wm.el.classList.toggle('hud-off', !wm.hud); }
}
document.addEventListener('keydown', (e) => {
  if (!wm) return;
  if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].includes(e.key)) { e.preventDefault(); go(1); }
  else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(e.key)) { e.preventDefault(); go(-1); }
  else if (e.key === 'Escape') closeWorship();
});

/* ---------- 화면: 홈 ---------- */
function setlistCard(x) {
  const titles = x.songs.map((it) => {
    const s = songMap[it.songId];
    return `<li>${esc(s ? s.title : '(알 수 없는 곡)')}${it.key ? ` <small>${esc(it.key)}</small>` : ''}</li>`;
  }).join('');
  return `<a class="card setlist-card" href="#/setlist/${encodeURIComponent(slId(x))}">
    <div class="svc">${esc(x.service)}</div><div class="date">${fmtDate(x.date)}</div>
    ${titles ? `<ol>${titles}</ol>` : `<p class="sub" style="margin:8px 0 0">아직 곡이 없어요</p>`}</a>`;
}

function writeBox() {
  // 인도자 창 맨 위: 콘티 작성하기 상자
  const svcs = editableServices();
  if (!svcs.length) return '';
  const svc = svcs[0];
  const drafts = setlists.filter((x) => readLocal().edited[slId(x)] && canEditSetlist(x)).sort((a, b) => a.date.localeCompare(b.date));
  return `<section class="card writebox">
      <h2>✏️ 콘티 작성하기</h2>
      <p class="sub" style="margin:0 0 10px">${entry && entry.name ? `${esc(entry.name)} 님, ` : ''}날짜를 고르고 작성을 시작하세요</p>
      <div class="row">
        ${svcs.length > 1 || canCustomSvc() ? svcSelect('wb-svc') : `<span class="badge">${esc(svcTitle(svc))}</span>`}
        <input type="date" id="wb-date" value="${nextDay(serviceDow(svc))}">
        <button class="btn primary" data-act="wb-start">작성 시작</button>
      </div>
      ${drafts.length ? `<div class="wb-drafts"><p class="sub" style="margin:10px 0 4px">작성 중인 콘티</p>
        ${drafts.map((x) => `<button class="btn small" data-act="wb-open" data-sid="${esc(slId(x))}">${fmtDate(x.date)} · ${x.songs.length}곡 · ${readJSON(SENT_KEY, {})[slId(x)] ? '✅ 완성' : '✏️ 미완성'}</button>`).join(' ')}</div>` : ''}
      <p class="memo">순서: 작성 시작 → 악보함에서 곡마다 <b>＋ 콘티에 추가</b> → <b>다음 곡 추가하기</b> 반복 → <b>💾 저장하기</b>로 완성</p>
    </section>`;
}
// 첫 화면 '악보 올리기 · 송폼 고치기' 칸 (마스터·인도자만)
function scoreBox() {
  const today = todayStr();
  const soon = new Set(setlists.filter((x) => x.date >= today).flatMap((x) => x.songs.map((it) => it.songId)));
  const list = songs.filter((s) => s.versions.some((v) => v.files.length))
    .sort((a, b) => (soon.has(b.id) - soon.has(a.id)) || a.title.localeCompare(b.title, 'ko'));
  setTimeout(() => {
    const q = $('#sb-q'), out = $('#sb-list');
    if (!q || !out) return;
    const draw = () => {
      const w = tnorm(q.value);
      const hit = list.filter((s) => !w || tnorm(s.title).includes(w)).slice(0, w ? 30 : 12);
      out.innerHTML = hit.map((s) => s.versions.filter((v) => v.files.length).map((v) =>
        `<button class="sb-song" data-act="base-flow" data-id="${s.id}" data-key="${esc(v.key || '')}">${soon.has(s.id) ? '<span class="badge new">다가오는 예배</span> ' : ''}${s._new ? '<span class="badge new">새 곡</span> ' : ''}${esc(s.title)} ${keyBadge(v.key)}${s.flow ? `<span class="sb-flow sf">${flowHTML(s.flow)}</span>` : '<span class="sb-none">송폼 없음</span>'}</button>`).join('')).join('')
        || '<p class="sub" style="margin:6px 0">찾는 곡이 없어요. 위의 ＋ 악보 올리기로 올려 주세요.</p>';
    };
    q.addEventListener('input', draw); draw();
  });
  return `<div class="card score-box">
    <div class="row" style="gap:8px;flex-wrap:wrap"><h2 style="margin:0">🎼 악보 올리기 · 송폼 고치기</h2><span class="spacer"></span>
      <button class="btn" data-act="bulk">📚 여러 악보 한꺼번에</button><button class="btn primary" data-act="new-song">＋ 악보 올리기</button></div>
    <p class="sub" style="margin:6px 0 10px">악보를 올리면 바로 <b>송폼 고치기 창</b>이 열려요. 이미 있는 곡은 아래에서 골라 송폼·구간 표시를 고쳐요.</p>
    <input id="sb-q" type="search" placeholder="🔍 송폼 고칠 곡 제목 검색" autocomplete="off">
    <div id="sb-list" class="sb-list"></div></div>`;
}
function renderHome() {
  const today = todayStr();
  const upcoming = setlists.filter((x) => x.date >= today).sort((a, b) => a.date.localeCompare(b.date));
  const past = setlists.filter((x) => x.date < today).slice(0, 4);
  const sub = MODE === 'team' && entry && entry.sid ? svcTitle((serviceList.find((x) => x.id === entry.sid) || {}).name) : '수요 · 금요 · 주일 오전 · 주일 오후';
  setTimeout(() => bindSvcSelect('wb-svc', 'wb-date'));
  return `${canEdit() ? scoreBox() : ''}${isLeader() ? writeBox() : ''}${draftBar()}
    <div class="row"><div><h1>콘티</h1><p class="sub">${esc(sub)}</p></div>
      <span class="spacer"></span>${canEdit() && !isLeader() ? '<button class="btn primary" data-act="new-setlist">＋ 새 콘티</button>' : ''}</div>
    <h2>다가오는 예배</h2>
    ${upcoming.length ? `<div class="setlist-cards">${upcoming.map(setlistCard).join('')}</div>`
      : `<div class="card empty">예정된 콘티가 없어요.${canEdit() ? '<br>악보함에서 곡을 골라 "콘티에 추가"를 눌러 보세요.' : '<br>인도자가 콘티를 올리면 여기에 보여요.'}</div>`}
    ${past.length ? `<h2>최근 인도</h2><div class="setlist-cards">${past.map(setlistCard).join('')}</div>` : ''}`;
}

/* ---------- 화면: 악보함 ---------- */
function libraryKeys() {
  const count = {};
  songs.forEach((s) => s.versions.forEach((v) => {
    const k = v.files.length ? v.key || '?' : '악보 없음';
    count[k] = (count[k] || 0) + 1;
  }));
  const keys = KEY_ORDER.filter((k) => count[k]);
  if (count['?']) keys.push('?');
  if (count['악보 없음']) keys.push('악보 없음');
  return { keys, count };
}

function renderLibrary() {
  const { keys, count } = libraryKeys();
  return `<div class="row"><div><h1>악보함</h1><p class="sub">${songs.filter(hasScore).length}곡 · 키별로 정리</p></div>
      <span class="spacer"></span>${canEdit() ? '<button class="btn" data-act="bulk">📚 여러 악보 한꺼번에</button><button class="btn primary" data-act="new-song">＋ 새 곡 · 악보 올리기</button>' : ''}</div>
    <div class="toolbar"><input class="search" id="q" type="search" placeholder="곡 제목 검색" value="${esc(ui.q)}">
      <select class="search" id="sort" style="flex:0 1 170px">
        ${[['title', '제목순'], ['most', '많이 부른 순'], ['oldest', '오래 안 부른 순']].map(([v, t]) => `<option value="${v}" ${ui.sort === v ? 'selected' : ''}>${t}</option>`).join('')}
      </select></div>
    <div class="keytabs">
      <button data-act="key" data-key="전체" class="${ui.key === '전체' ? 'on' : ''}">전체<span class="n">${songs.filter(hasScore).length}</span></button>
      ${keys.map((k) => `<button data-act="key" data-key="${esc(k)}" class="${ui.key === k ? 'on' : ''}">${esc(k)}<span class="n">${count[k]}</span></button>`).join('')}
    </div>
    <div class="song-grid" id="grid">${renderGrid()}</div>${draftBar()}`;
}

function renderGrid() {
  const q = ui.q.trim().replace(/\s/g, '');
  const cards = [];
  const today = todayStr();
  const stat = Object.fromEntries(songs.map((s) => [s.id, usage(s.id)]));
  const list = [...songs];
  if (ui.sort === 'title') list.sort((a, b) => a.title.localeCompare(b.title, 'ko'));
  if (ui.sort === 'most') list.sort((a, b) => stat[b.id].length - stat[a.id].length || a.title.localeCompare(b.title, 'ko'));
  if (ui.sort === 'oldest') list.sort((a, b) => ((stat[a.id][0] || {}).date || '').localeCompare((stat[b.id][0] || {}).date || '') || a.title.localeCompare(b.title, 'ko'));
  list.forEach((s) => {
    if (q && !s.title.replace(/\s/g, '').includes(q)) return;
    let vs = s.versions;
    if (ui.key === '악보 없음') vs = vs.filter((v) => !v.files.length);
    else if (ui.key === '전체' && !q) vs = vs.filter((v) => v.files.length);
    else vs = vs.filter((v) => v.files.length && (v.key || '?') === ui.key);
    if (!vs.length) return;
    const v = vs[0];
    const keys = (ui.key === '전체' ? s.versions.filter((x) => x.files.length || !hasScore(s)) : vs).map((x) => keyBadge(x.key)).join('');
    const u = stat[s.id];
    const last = u[0] ? daysBetween(u[0].date, today) : null;
    const usedTag = u.length
      ? `<span class="used ${last <= RECENT_DAYS ? 'recent' : ''}">${u.length}회 · ${agoText(last)}</span>`
      : `<span class="used">아직 안 부름</span>`;
    cards.push(`<button class="card song-card" data-act="song" data-id="${s.id}" data-key="${esc(v.key || '')}">
      <div class="thumb">${v.files.length ? `<img loading="lazy" data-src="${esc(v.files[0])}" alt="">` : '악보 없음'}</div>
      <div class="meta"><div class="title">${s._new ? '<span class="badge new">새 곡</span> ' : ''}${esc(s.title)}</div><div class="keys">${keys}</div>${usedTag}</div></button>`);
  });
  if (cards.length) return cards.join('');
  // 악보함에 없는 곡: 인터넷에서 찾기 + (인도자·마스터) 새 곡 올리기
  return `<div class="card empty" style="grid-column:1/-1">
      ${ui.q.trim() ? `<b>'${esc(ui.q.trim())}'</b> 악보가 악보함에 없어요${scoreSearch(ui.q.trim())}
        ${canEdit() ? '<p class="sub" style="margin:10px 0 0;font-size:13px">찾은 악보를 사진으로 저장한 뒤 <button class="btn small primary" data-act="new-song">＋ 새 곡 · 악보 올리기</button></p>' : ''}`
      : '이 키에는 악보가 없어요'}</div>`;
}

/* ---------- 화면: 콘티 ---------- */
function renderSetlist(id) {
  const sl = setlists.find((x) => slId(x) === id);
  if (!sl) return `<p class="empty">콘티를 찾을 수 없어요. <a href="#/">처음으로</a></p>`;
  const ed = canEditSetlist(sl) && ui.editing;
  const keyLine = sl.songs.map((it, i) => {
    const link = it.linkNext && i < sl.songs.length - 1 ? '<span class="link">이어서</span>' : '';
    return keyBadge(it.key) + (i < sl.songs.length - 1 ? ` ${link}<span class="arrow">→</span>` : '');
  }).join(' ');

  const blocks = sl.songs.map((it, i) => {
    const s = songMap[it.songId];
    if (!s) return '';
    const v = versionOf(s, it.key);
    const flow = it.flow || v.flow || s.flow;
    const files = v.files;
    const keyChanged = it.key && v.key !== it.key;
    const warn = recentWarn(s.id, sl.date);
    const nth = usage(s.id, sl.date).length + 1;
    const warnHtml = warn
      ? `<div class="warnline">⚠ ${warn.days}일 전(${fmtDate(warn.prev.date).slice(5)} ${esc(warn.prev.service)})에도 불렀어요</div>` : '';
    const editRow = ed ? `<div class="edit-row">
        <button class="btn small" data-act="mv" data-i="${i}" data-d="-1" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button class="btn small" data-act="mv" data-i="${i}" data-d="1" ${i === sl.songs.length - 1 ? 'disabled' : ''}>↓</button>
        ${s.versions.length > 1 ? `<select data-act="set-key" data-i="${i}">${s.versions.map((x) => `<option ${x.key === it.key ? 'selected' : ''}>${esc(x.key)}</option>`).join('')}</select>` : ''}
        <label class="row" style="gap:4px;font-size:13px"><input type="checkbox" data-act="link" data-i="${i}" ${it.linkNext ? 'checked' : ''}>다음 곡과 이어서</label>
        <button class="btn small primary" data-act="flow-edit" data-i="${i}">🎵 송폼 입력</button>
        <button class="btn small danger" data-act="rm" data-i="${i}">삭제</button>
        <input type="text" data-act="note" data-i="${i}" placeholder="인도자 메모 (예: 후렴 2번 반복)" value="${esc(it.note || '')}">
        <input type="text" data-act="ytset" data-i="${i}" placeholder="유튜브 링크 (이 콘티에서 쓸 영상)" value="${esc(it.youtube || '')}">
      </div>` : '';
    return `<section class="card song-block">
        <div class="song-head"><span class="num">${i + 1}</span>
          <div style="flex:1"><div class="t">${esc(s.title)} ${keyBadge(it.key || v.key)}</div>
            <div class="artist">${s.artist ? `${esc(s.artist)} · ` : ''}${nth === 1 ? '처음 부르는 곡' : `${nth}번째 인도`}</div></div></div>
        ${warnHtml}
        ${flow && !files.length ? `<div class="flow sf">${flowHTML(flow)}${it.flow ? '<span class="fown">이 콘티 송폼</span>' : ''}</div>` : ''}
        ${it.note ? `<div class="memo">📝 ${esc(it.note)}</div>` : ''}
        ${keyChanged ? `<div class="memo">※ ${esc(it.key)} 키 악보가 없어 ${esc(v.key)} 악보를 보여줘요</div>${scoreSearch(s.title, it.key, true)}` : ''}
        ${editRow}
        ${files.length ? `<div class="scores">${files.map((f, k) => sheetHTML(f, k, { flow, box: boxOf(v), marks: marksOf(v), covers: coversOf(v), paint: paintOf(v), title: s.title, lazy: true, zoom: `data-act="zoom" data-i="${i}"`, tag: it.flow ? '이 콘티 송폼' : '', attrs: canEditSetlist(sl) ? `data-act="flow-edit" data-i="${i}"` : '' })).join('')}</div>`
          : `<div class="noscore">아직 악보 파일이 없어요${scoreSearch(s.title, it.key || v.key)}</div>`}
        <div class="row song-actions">
          ${ytId(it.youtube || s.youtube) ? `<button class="btn yt" data-act="yt" data-id="${s.id}" data-url="${esc(it.youtube || '')}">▶ 유튜브로 듣기</button>` : `<span class="sub" style="margin:0;font-size:13px">유튜브 링크 없음</span>`}
        </div>
      </section>
      ${it.linkNext && i < sl.songs.length - 1 ? '<div class="linknext">↓ 이어서</div>' : ''}`;
  }).join('');

  return `<div class="row">
      <div><div class="sub" style="margin:0;color:var(--accent);font-weight:500">${esc(sl.service)}${sl.meetTime ? ` · ${esc(sl.meetTime)} 모임` : ''}${sl.leader ? ` · 인도 ${esc(sl.leader)}` : ''}</div>
        <h1>${fmtDate(sl.date)}</h1></div>
      <span class="spacer"></span>
      ${sl.songs.length ? '<button class="btn primary" data-act="worship">▶ 예배 모드</button>' : ''}
      <button class="btn" data-act="copy">카톡용 복사</button>
      ${canEditSetlist(sl) ? `<button class="btn ${ed ? 'primary' : ''}" data-act="edit">${ed ? '편집 완료' : '편집'}</button>` : ''}
      ${isLeader() && canEditSetlist(sl) ? `<button class="btn" data-act="wb-open" data-sid="${esc(slId(sl))}">＋ 곡 추가하기</button><button class="btn primary" data-act="send">💾 저장하기</button>` : ''}
    </div>
    ${isLeader() && readLocal().edited[slId(sl)] ? `<div class="draftline">✏️ 이 기기에서 작성한 콘티예요 · ${readJSON(SENT_KEY, {})[slId(sl)] ? `✅ 완성 · ${esc(readJSON(SENT_KEY, {})[slId(sl)])}에 저장함 (마스터 반영 전)` : '✏️ 미완성 · 모든 곡을 고른 뒤 💾 저장하기'}</div>` : ''}
    ${sl.songs.length ? `<div class="flowline">${keyLine}</div>` : ''}
    ${ed ? `<div class="field" style="margin-bottom:16px"><label>콘티 메모</label>
      <textarea id="sl-memo" rows="2" placeholder="예: 금요일 오후 7:50 모임">${esc(sl.memo || '')}</textarea></div>` : (sl.memo ? `<p class="memo" style="margin:-8px 0 16px">${esc(sl.memo)}</p>` : '')}
    ${blocks || `<div class="card empty">아직 곡이 없어요.${canEdit() ? ' <a href="#/library">악보함</a>에서 곡을 추가해 주세요.' : ''}</div>`}
    ${ed ? `<div class="row"><a class="btn" href="#/library">＋ 곡 추가하러 가기</a><span class="spacer"></span>
      <button class="btn danger" data-act="del-setlist">콘티 삭제</button></div>` : ''}`;
}

function currentSetlist() {
  const m = location.hash.match(/^#\/setlist\/(.+)$/);
  if (!m) return null;
  const id = decodeURIComponent(m[1]);
  return setlists.find((x) => slId(x) === id) || null;
}
/* ---------- 송폼 입력 창 (콘티 곡마다 · 곡 기본 송폼) ---------- */
// 넓은 화면: 왼쪽 입력 · 오른쪽 악보 전체 (송폼 띠가 입력하는 대로 바뀜) / 핸드폰: 위 입력 · 아래 악보
function flowEditor({ heading, s, key, files, box: box0, art: art0, value, base, baseLabel, resetLabel, onSave }) {
  let box = box0 ? { ...box0 } : null;
  let marks = ((art0 && art0.marks) || []).map((m) => ({ ...m })), covers = ((art0 && art0.covers) || []).map((c) => ({ ...c }));
  let paint = ((art0 && art0.paint) || []).map((s) => ({ ...s, pts: [...s.pts] }));
  let sel = { k: '' }, armed = '', erasing = false, brush = 0.02;
  const btn = (t, a) => `<button class="btn small" data-fe="${a || t}">${esc(t)}</button>`;
  openModal(`<div class="fe-split"><div class="fe-left"><h1>${heading}</h1>
    <div class="sub" style="margin:0 0 10px">${esc(s.title)} ${keyBadge(key)}</div>
    <div class="fe-out flow sf"></div>
    <div class="field"><label>직접 입력 ( ~ 로 나눠요 )</label>
      <input id="fe-inp" type="text" value="${esc(value)}" placeholder="예: int4~A1BC~int4~A2BC~CCCC~기도" autocomplete="off"></div>
    <div class="fe-pad">${['int', 'int4', 'int8', '~'].map((t) => btn(t)).join('')}</div>
    <div class="fe-pad">${['A', 'B', 'C', 'D', '1', '2', '3'].map((t) => btn(t)).join('')}</div>
    <div class="fe-pad">${btn('기도')}${btn('out')}${btn('⌫ 한 칸 지우기', 'back')}${btn('전체 지우기', 'clear')}</div>
    ${(files || []).length ? `<div class="fe-boxrow"><button class="btn small" data-fe="pick">📍 악보 속 송폼 자리 정하기</button><button class="btn small" data-fe="unbox">자리 지우기</button>
      <p class="sub fe-boxhelp">오른쪽 악보에서 손으로 적힌 송폼 위를 <b>끌어서 네모</b>를 그리면, 그 자리가 입력한 송폼으로 바뀌어요. 송폼은 <b>✥ 끌어서 옮기고</b>, 오른쪽 아래 모서리를 끌면 크기가 바뀌어요.</p>
      <div class="fe-size" data-fs-row><span>송폼 전체 글씨 크기</span><button class="btn small" data-fe="fs-">−</button><b class="fe-fsv"></b><button class="btn small" data-fe="fs+">＋</button></div></div>
    <div class="fe-marks"><div class="fe-mhead">🅰️ 구간 표시 넣기 <span class="sub">(큰 빨간 글씨)</span></div>
      <div class="fe-pad">${['A', 'B', 'C', 'D', 'E', '1.', '2.', '3.', '4.'].map((t) => `<button class="btn small fe-mk" data-fe="mk" data-t="${t}">${t}</button>`).join('')}</div>
      <div class="row" style="gap:6px"><input id="fe-mt" type="text" maxlength="6" placeholder="다른 글자 (예: Bridge, D.S.)" style="flex:1;min-width:0"><button class="btn small" data-fe="mkc">넣기</button></div>
      <p class="sub fe-mhelp">글자를 고른 뒤 <b>오른쪽 악보에서 넣을 곳을 누르세요</b>. 넣은 표시는 끌어서 옮기고, 누르면 <b>바로 옆에 − ＋ 🗑</b> 버튼이 나와요.</p></div>
    <div class="fe-marks"><div class="fe-mhead">🧽 악보에 원래 있던 표시 지우기</div>
      <button class="btn small fe-erase" data-fe="erase">🧽 지우개 켜기</button>
      <button class="btn small" data-fe="undo">↶ 한 번 되돌리기</button><button class="btn small" data-fe="unpaint">모두 되살리기</button>
      <p class="sub fe-mhelp">지우개를 켜면 마우스가 <b>동그라미</b>로 바뀌어요. 지울 글자 위를 <b>문지르면</b> 바로 하얗게 지워져요. 지우개가 켜져 있을 때 <b>휠을 굴리면 동그라미 크기</b>가 바뀌고, <b>오른쪽 클릭하면 지우개가 꺼져요</b>.</p></div>` : ''}
    <div class="row" style="gap:6px;margin-top:6px"><input id="fe-end" type="text" placeholder="끝맺음 가사 (예: 시온에서)" style="flex:1;min-width:0"><button class="btn small" data-fe="end">추가</button></div>
    ${base ? `<p class="sub" style="font-size:13px;margin:12px 0 0">${baseLabel}: <span class="sf">${flowHTML(base)}</span></p>` : ''}
    <div class="row" style="margin-top:16px">${resetLabel && base && value !== base ? `<button class="btn" data-fe="reset">${resetLabel}</button>` : ''}<span class="spacer"></span>
      <button class="btn" data-close>취소</button><button class="btn primary" data-fe="save">저장</button></div></div>
    <div class="fe-right">${(files || []).length
      ? `<div class="fe-zoombar">🔍 휠로 확대·축소 <button class="btn small" data-fe="z-">−</button><b class="fe-zv">100%</b><button class="btn small" data-fe="z+">＋</button><button class="btn small" data-fe="z1">원래 크기</button></div>` + files.map((f, k) => `<div class="sheet-wrap">${k === 0 ? '<div class="score-band sf fe-band"></div>' : ''}<div class="sheet-img fe-page${k === 0 ? ' fe-pick' : ''}" data-pg="${k}"><img draggable="false" data-src="${esc(f)}" alt="${esc(s.title)} 악보">${k === 0 ? '<div class="flow-ov sf fe-ov" hidden></div>' : ''}</div></div>`).join('')
      : `<div class="noscore">아직 악보 파일이 없어요</div>`}</div></div>`, 'fe-wide');
  const inp = $('#fe-inp'), out = $('.fe-out'), band = $('.fe-band');
  const draw = () => {
    out.innerHTML = flowHTML(inp.value) || '<span class="sub" style="margin:0">아직 송폼이 없어요</span>';
    if (band && editing !== band) {
      band.innerHTML = flowHTML(inp.value) || '<span class="fadd">여기를 눌러 송폼 입력</span>';
      band.hidden = !!box;
    }
    if (ov) {
      ov.hidden = !box;
      if (box) {
        ov.dataset.box = [box.x, box.y, box.w, box.h].join(',');
        if (box.s && box.s !== 1) ov.dataset.s = box.s; else delete ov.dataset.s;
        ov.classList.toggle('clear', !!box.t);
        ov.style.flexWrap = ''; ov.style.width = ''; ov.style.height = '';
        if (editing !== ov) ov.innerHTML = flowHTML(inp.value) || '<span class="fadd">여기를 눌러 송폼 입력</span>';
        layoutOv(ov);
      }
    }
    const ub = $('[data-fe="unbox"]'); if (ub) ub.hidden = !box;
    const fr = $('[data-fs-row]'); if (fr) { fr.hidden = !box; $('.fe-fsv').textContent = `${Math.round(((box && box.s) || 1) * 100)}%`; }
    if (drawn) placeTools();
  };
  let drawn = false;
  // 구간 표시·지운 자리(흰 덮개) 그리기 + 고른 것 바로 옆에 도구 버튼
  const itemEl = (k, i) => $(`.fe-page .${k === 'm' ? 'score-mark' : 'score-cover'}[data-${k}i="${i}"]`);
  const toolAt = (pg, el, html, above) => {
    const t = document.createElement('div');
    t.className = 'fe-tools'; t.innerHTML = html; pg.appendChild(t);
    const pr = pg.getBoundingClientRect(), er = el.getBoundingClientRect(), tw = t.offsetWidth, th = t.offsetHeight;
    let left, top;
    if (above) {
      left = 6; top = er.top - pr.top - th - 6;
      if (top < 0) top = er.bottom - pr.top + 6;
    } else {
      left = er.right - pr.left + 6; top = er.top - pr.top + er.height / 2 - th / 2;
      if (left + tw > pg.clientWidth) left = er.left - pr.left - tw - 6;
    }
    t.style.left = `${Math.max(0, Math.min(pg.clientWidth - tw, left))}px`; t.style.top = `${Math.max(0, top)}px`;
    return t;
  };
  const placeTools = () => {
    document.querySelectorAll('.fe-tools, .fe-rs').forEach((n) => n.remove());
    if (sel.k === 'm' && marks[sel.i]) {
      const el = itemEl('m', sel.i);
      if (el) toolAt(el.parentElement, el, `<b class="fe-tname">${esc(marks[sel.i].t)}</b><button data-fe="m-" title="작게">−</button><button data-fe="m+" title="크게">＋</button><button data-fe="mdel" title="지우기">🗑</button>`);
    }
    if (sel.k === 'c' && covers[sel.i]) {
      const el = itemEl('c', sel.i);
      if (el) toolAt(el.parentElement, el, '<button data-fe="cdel">↩︎ 되살리기</button>');
    }
    if (ov && box && !ov.hidden && editing !== ov && pickArea && !pickArea.classList.contains('picking')) {
      toolAt(pickArea, ov, `<span class="fe-grip" title="끌어서 송폼 옮기기">✥ 옮기기</span><button data-fe="fs-" title="송폼 글씨 작게">−</button><b>${Math.round((box.s || 1) * 100)}%</b><button data-fe="fs+" title="송폼 글씨 크게">＋</button><button data-fe="bgclr" class="fe-clr${box.t ? ' on' : ''}" title="송폼 바탕을 흰색/투명으로 바꾸기">${box.t ? '▢ 투명' : '■ 흰 바탕'}</button>`, true);
      const pr = pickArea.getBoundingClientRect(), er = ov.getBoundingClientRect(), rs = document.createElement('div');
      rs.className = 'fe-rs'; rs.title = '끌어서 송폼 자리 크기 바꾸기';
      rs.style.left = `${er.right - pr.left - 9}px`; rs.style.top = `${er.bottom - pr.top - 9}px`;
      pickArea.appendChild(rs);
    }
  };
  // 지우개로 칠한 자리 (쪽마다 하나의 흰 그림)
  const drawPaint = (pg) => {
    const k = +pg.dataset.pg, list = paint.filter((s) => (s.p || 0) === k);
    let n = pg.querySelector('.score-paint');
    if (!list.length) { if (n) n.remove(); return; }
    if (!n) { pg.querySelector('img').insertAdjacentHTML('afterend', '<div class="score-paint"></div>'); n = pg.querySelector('.score-paint'); }
    n._s = list; layoutOv(n);
  };
  // 지우개 동그라미 (마우스를 따라다님)
  document.querySelectorAll('.fe-brush').forEach((n) => n.remove());
  const ring = document.createElement('div');
  ring.className = 'fe-brush'; ring.hidden = true; document.body.appendChild(ring);
  const showRing = (pg, e) => {
    if (!erasing || !pg) { ring.hidden = true; return; }
    const img = pg.querySelector('img'), dia = Math.max(4, brush * 2 * imgRect(img).rw);
    Object.assign(ring.style, { width: `${dia}px`, height: `${dia}px`, left: `${e.clientX}px`, top: `${e.clientY}px` });
    ring.hidden = false;
  };
  const drawMarks = () => {
    document.querySelectorAll('.fe-page .score-mark, .fe-page .score-cover, .fe-page .score-paint').forEach((n) => n.remove());
    document.querySelectorAll('.fe-page').forEach((pg) => drawPaint(pg));
    covers.forEach((c, i) => {
      const pg = $(`.fe-page[data-pg="${c.p || 0}"]`);
      if (!pg) return;
      pg.querySelector('img').insertAdjacentHTML('afterend', coverHTML(c, i));
      const n = itemEl('c', i);
      if (sel.k === 'c' && sel.i === i) n.classList.add('sel');
      layoutOv(n);
    });
    marks.forEach((m, i) => {
      const pg = $(`.fe-page[data-pg="${m.p || 0}"]`);
      if (!pg) return;
      pg.insertAdjacentHTML('beforeend', markHTML(m, i));
      const n = pg.lastElementChild;
      if (sel.k === 'm' && sel.i === i) n.classList.add('sel');
      layoutOv(n);
    });
    document.querySelectorAll('.fe-mk').forEach((b) => b.classList.toggle('on', armed === b.dataset.t));
    document.querySelectorAll('.fe-page').forEach((pg) => { pg.classList.toggle('placing', !!armed); pg.classList.toggle('erasing', erasing); });
    const eb = $('[data-fe="erase"]'); if (eb) { eb.classList.toggle('on', erasing); eb.textContent = erasing ? '✋ 지우개 끄기' : '🧽 지우개 켜기'; }
    placeTools();
  };
  const r4 = (n) => Math.round(n * 10000) / 10000;
  const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
  const pageFrac = (pg, e) => {
    const img = pg.querySelector('img'), b = img.getBoundingClientRect(), r = imgRect(img);
    const L = b.left + (r.ox - img.offsetLeft), T = b.top + (r.oy - img.offsetTop);
    return { x: r4(clamp((e.clientX - L) / r.rw, 0, 1)), y: r4(clamp((e.clientY - T) / r.rh, 0, 1)) };
  };
  let drag = null, placedAt = 0, offAt = 0;
  const stopModes = () => { const was = erasing; erasing = false; armed = ''; ring.hidden = true; drawMarks(); toast(was ? '지우개를 껐어요' : '표시 넣기를 껐어요'); };
  // 오른쪽 클릭 메뉴는 지우개를 끌 때 안 뜨게
  if ($('.fe-right')) $('.fe-right').addEventListener('contextmenu', (e) => { if (erasing || armed || Date.now() - offAt < 800) { e.preventDefault(); if (erasing || armed) stopModes(); } });
  // 악보 확대·축소: 마우스 휠(마우스가 있는 자리를 기준으로), 확대하면 빈 곳을 끌어서 악보 움직이기
  const right = $('.fe-right');
  let zoom = 1;
  const setZoom = (nz, cx, cy) => {
    nz = Math.round(clamp(nz, 0.5, 4) * 100) / 100;
    if (!right || nz === zoom) return;
    const rr = right.getBoundingClientRect();
    if (cx == null) { cx = rr.left + rr.width / 2; cy = rr.top + rr.height / 2; }
    const px = cx - rr.left, py = cy - rr.top;
    const fx = (right.scrollLeft + px) / right.scrollWidth, fy = (right.scrollTop + py) / right.scrollHeight;
    zoom = nz; right.style.setProperty('--fez', nz);
    right.scrollLeft = fx * right.scrollWidth - px; right.scrollTop = fy * right.scrollHeight - py;
    const zv = $('.fe-zv'); if (zv) zv.textContent = `${Math.round(nz * 100)}%`;
    draw(); drawMarks();
  };
  if (right && right.querySelector('.fe-page')) right.addEventListener('wheel', (e) => {
    if (e.target.closest('.fe-zoombar')) return;
    e.preventDefault();
    if (erasing) {
      brush = clamp(brush * Math.exp(-e.deltaY * 0.002), 0.003, 0.12);
      return showRing(e.target.closest('.fe-page'), e);
    }
    setZoom(zoom * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX, e.clientY);
  }, { passive: false });
  document.querySelectorAll('.fe-page').forEach((pg) => {
    const img = pg.querySelector('img');
    img.addEventListener('load', drawMarks);
    pg.addEventListener('pointerdown', (e) => {
      if (e.button === 2) { // 오른쪽 클릭: 지우개·표시 넣기 끄기
        if (erasing || armed) { e.preventDefault(); stopModes(); offAt = Date.now(); }
        return;
      }
      if (pg.classList.contains('picking') || !img.naturalWidth || e.target.closest('.fe-tools button, .ov-inp')) return;
      const f = pageFrac(pg, e), grip = e.target.closest('.fe-grip'), rs = e.target.closest('.fe-rs');
      const mk = e.target.closest('.score-mark'), cv = e.target.closest('.score-cover');
      const cap = () => { try { pg.setPointerCapture(e.pointerId); } catch {} };
      if ((grip || rs) && box) { e.preventDefault(); drag = { pg, k: grip ? 'box' : 'rs', f0: f, b0: { ...box } }; return cap(); }
      if (!armed && !erasing && e.target.closest('.fe-ov') && box) { drag = { pg, k: 'box', f0: f, b0: { ...box }, soft: true }; return; }
      if (armed) { // 고른 글자를 누른 곳에 넣기 (지운 자리 위에도 넣을 수 있음)
        e.preventDefault(); e.stopPropagation();
        marks.push({ t: armed, x: f.x, y: f.y, s: 0.06, p: +pg.dataset.pg });
        placedAt = Date.now();
        sel = { k: 'm', i: marks.length - 1 }; armed = '';
        return drawMarks();
      }
      // 지우개: 끌면 새로 지우기, 지운 자리를 살짝 누르기만 하면 그 자리 고르기
      if (erasing) { // 문지르는 대로 바로 지우기
        e.preventDefault();
        const st = { r: r4(brush), p: +pg.dataset.pg, pts: [f.x, f.y] };
        paint.push(st); drag = { pg, k: 'erase', st }; drawPaint(pg);
        return cap();
      }
      if (mk || cv) { // 표시·지운 자리 고르고 끌어서 옮기기
        e.preventDefault(); e.stopPropagation();
        const k = mk ? 'm' : 'c', i = +(mk || cv).dataset[`${k}i`];
        sel = { k, i };
        drag = { pg, k, f0: f, o0: { ...(k === 'm' ? marks : covers)[i] } }; cap(); placedAt = Date.now();
        return drawMarks();
      }
      if (sel.k) { sel = { k: '' }; drawMarks(); }
      if (right) { // 빈 곳을 누른 채 끌어서 악보 움직이기
        e.preventDefault(); drag = { pg, k: 'pan', sx: e.clientX, sy: e.clientY, sl: right.scrollLeft, st: right.scrollTop }; cap();
        pg.classList.add('panning');
      }
    });
    pg.addEventListener('pointermove', (e) => {
      showRing(pg, e);
      if (!drag || drag.pg !== pg) return;
      if (drag.k === 'pan') { right.scrollLeft = drag.sl - (e.clientX - drag.sx); right.scrollTop = drag.st - (e.clientY - drag.sy); return; }
      const f = pageFrac(pg, e);
      if (drag.k === 'erase') { const p = drag.st.pts, r = imgRect(img), lx = p[p.length - 2], ly = p[p.length - 1];
        if (Math.hypot((f.x - lx) * r.rw, (f.y - ly) * r.rh) >= Math.max(1.5, drag.st.r * r.rw * 0.35)) { p.push(f.x, f.y); drawPaint(pg); }
        return; }
      const dx = f.x - drag.f0.x, dy = f.y - drag.f0.y;
      if (drag.soft && !drag.moved) {
        if (Math.hypot(dx, dy) < 0.012) return;
        drag.moved = true; try { pg.setPointerCapture(e.pointerId); } catch {}
      }
      if (drag.k === 'box') { box.x = r4(clamp(drag.b0.x + dx, 0, 1 - box.w)); box.y = r4(clamp(drag.b0.y + dy, 0, 1 - box.h)); return draw(); }
      if (drag.k === 'rs') { box.w = r4(clamp(drag.b0.w + dx, 0.05, 1 - box.x)); box.h = r4(clamp(drag.b0.h + dy, 0.01, 1 - box.y)); return draw(); }
      if (drag.k === 'm' || drag.k === 'c') {
        const it = (drag.k === 'm' ? marks : covers)[sel.i], o = drag.o0;
        if (!it) return;
        it.x = r4(clamp(o.x + dx, 0, 1 - (o.w || 0))); it.y = r4(clamp(o.y + dy, 0, 1 - (o.h || 0)));
        const n = itemEl(drag.k, sel.i);
        if (n) { if (drag.k === 'm') n.dataset.m = `${it.x},${it.y},${it.s}`; else n.dataset.c = `${it.x},${it.y},${it.w},${it.h}`; layoutOv(n); }
        return placeTools();
      }
      if (drag.k === 'erase') {
        const p = drag.st.pts, r = imgRect(img), lx = p[p.length - 2], ly = p[p.length - 1];
        if (Math.hypot((f.x - lx) * r.rw, (f.y - ly) * r.rh) >= Math.max(1.5, drag.st.r * r.rw * 0.35)) { p.push(f.x, f.y); drawPaint(pg); }
      }
    });
    const end = () => {
      if (!drag) return;
      const d = drag; drag = null;
      if (d.k === 'pan') return pg.classList.remove('panning');
      if (d.k === 'erase') return;
      if ((d.k === 'box' && d.moved !== false && (!d.soft || d.moved)) || d.k === 'rs') placedAt = Date.now();
      drawMarks();
    };
    pg.addEventListener('pointerup', end); pg.addEventListener('pointercancel', end);
    pg.addEventListener('pointerleave', () => { if (!drag) ring.hidden = true; });
  });
  const ov = $('.fe-ov'), pickArea = $('.fe-pick');
  // 악보 위 송폼 박스(또는 띠)를 누르면 그 자리에서 바로 입력
  let editing = null;
  const inline = (el) => {
    if (!el || editing === el || (pickArea && pickArea.classList.contains('picking'))) return;
    editing = el;
    el.innerHTML = `<input class="ov-inp" type="text" autocomplete="off" value="${esc(inp.value)}" placeholder="예: int4~A1BC~기도">`;
    const i2 = el.querySelector('input');
    // 입력하는 동안 글자가 박스 안에 들어오도록 크기 맞춤
    const fit = () => { i2.style.fontSize = `${Math.max(12, Math.min(el.clientHeight * 0.62, el.clientWidth / Math.max(8, i2.value.length * 0.62)))}px`; };
    i2.addEventListener('input', () => { inp.value = i2.value; draw(); fit(); });
    fit();
    const done = () => { editing = null; draw(); };
    i2.addEventListener('blur', done);
    i2.addEventListener('keydown', (e) => { if (e.key === 'Enter') i2.blur(); });
    i2.focus(); i2.setSelectionRange(i2.value.length, i2.value.length);
  };
  [ov, band].forEach((el) => el && el.addEventListener('click', (e) => { e.stopPropagation(); if (!armed && !erasing && Date.now() - placedAt > 500) inline(el); }));
  // 악보 위를 끌어서 '송폼 자리' 네모 그리기
  if (pickArea) {
    const img = pickArea.querySelector('img');
    const autoFind = () => {
      if (box || !img.naturalWidth) return draw();
      const b = detectFlowBox(img);
      if (b) { box = b; const h = $('.fe-boxhelp'); if (h) h.innerHTML = '🟢 악보에 적힌 송폼 자리를 <b>자동으로 찾았어요</b>. 맞지 않으면 📍를 눌러 다시 그려 주세요.'; }
      draw();
    };
    if (img.complete && img.naturalWidth) autoFind(); else img.addEventListener('load', autoFind, { once: true });
    img.addEventListener('load', () => draw());
    let st = null;
    const frac = (e) => { const r = img.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) }; };
    pickArea.addEventListener('pointerdown', (e) => {
      if (!pickArea.classList.contains('picking')) return;
      e.preventDefault(); st = frac(e); pickArea.setPointerCapture(e.pointerId);
    });
    pickArea.addEventListener('pointermove', (e) => {
      if (!st) return;
      const p = frac(e);
      box = { x: Math.min(st.x, p.x), y: Math.min(st.y, p.y), w: Math.abs(p.x - st.x), h: Math.abs(p.y - st.y) };
      draw();
    });
    pickArea.addEventListener('pointerup', () => {
      if (!st) return;
      st = null; pickArea.classList.remove('picking');
      if (!box || box.w < 0.03 || box.h < 0.01) { box = box0 || null; toast('네모를 조금 더 크게 그려 주세요'); }
      else box = Object.fromEntries(Object.entries(box).map(([k2, n]) => [k2, Math.round(n * 10000) / 10000]));
      draw();
    });
  }
  const add = (t) => {
    let val = inp.value.replace(/\s+$/, '');
    if (t === '~') val = val.endsWith('~') ? val : val + '~';
    else if (/^[A-D0-9]$/.test(t)) val += t; // 구간·절 번호는 붙여 쓰기 (A1BC)
    else val = val && !val.endsWith('~') ? `${val}~${t}` : val + t;
    inp.value = val; draw();
  };
  inp.addEventListener('input', draw);
  $('#modal .sheet').addEventListener('click', (e) => {
    const b = e.target.closest('[data-fe]');
    if (!b) return;
    const a = b.dataset.fe;
    if (a === 'save') return onSave(inp.value.trim().replace(/\s*~\s*/g, '~').replace(/^~+|~+$/g, ''), b, box, JSON.stringify(box) !== JSON.stringify(box0 || null),
      { marks, covers, paint }, JSON.stringify({ m: marks, c: covers, p: paint }) !== JSON.stringify({ m: (art0 && art0.marks) || [], c: (art0 && art0.covers) || [], p: (art0 && art0.paint) || [] }));
    if (a === 'z-' || a === 'z+') return setZoom(zoom * (a === 'z+' ? 1.25 : 0.8));
    if (a === 'z1') return setZoom(1);
    if (a === 'bgclr') { if (!box) return; if (box.t) delete box.t; else box.t = 1; return draw(); }
    if (a === 'fs-' || a === 'fs+') {
      if (!box) return;
      const n = Math.round(Math.min(3, Math.max(0.3, ((box.s || 1) * (a === 'fs+' ? 1.15 : 1 / 1.15)))) * 1000) / 1000;
      if (Math.abs(n - 1) < 0.03) delete box.s; else box.s = n;
      return draw();
    }
    if (a === 'mk' || a === 'mkc') {
      const tx = a === 'mk' ? b.dataset.t : $('#fe-mt').value.trim().slice(0, 6);
      if (!tx) return toast('넣을 글자를 먼저 적어 주세요');
      armed = armed === tx ? '' : tx; sel = { k: '' }; erasing = false; ring.hidden = true;
      if (pickArea) pickArea.classList.remove('picking');
      drawMarks();
      return armed && toast(`오른쪽 악보에서 '${tx}' 넣을 곳을 누르세요`);
    }
    if ((a === 'm-' || a === 'm+') && sel.k === 'm' && marks[sel.i]) {
      marks[sel.i].s = r4(Math.min(0.3, Math.max(0.015, marks[sel.i].s * (a === 'm+' ? 1.2 : 1 / 1.2))));
      return drawMarks();
    }
    if (a === 'mdel' && sel.k === 'm') { marks.splice(sel.i, 1); sel = { k: '' }; return drawMarks(); }
    if (a === 'cdel' && sel.k === 'c') { covers.splice(sel.i, 1); sel = { k: '' }; return drawMarks(); }
    if (a === 'erase') { erasing = !erasing; ring.hidden = true; armed = ''; sel = { k: '' }; if (pickArea) pickArea.classList.remove('picking'); drawMarks(); return erasing && toast('지울 곳을 문지르세요 · 휠로 지우개 크기 조절'); }
    if (a === 'undo') { if (paint.length) paint.pop(); else if (covers.length) covers.pop(); else return toast('되돌릴 지우개 자국이 없어요'); return drawMarks(); }
    if (a === 'unpaint') { if (!paint.length && !covers.length) return; paint = []; covers = []; sel = { k: '' }; return drawMarks(); }
    if (a === 'pick') { armed = ''; erasing = false; ring.hidden = true; sel = { k: '' }; drawMarks(); pickArea.classList.add('picking'); pickArea.scrollIntoView({ block: 'start', behavior: 'smooth' }); return toast('악보에서 송폼이 적힌 곳을 끌어서 네모를 그려 주세요'); }
    if (a === 'unbox') { box = null; return draw(); }
    if (a === 'reset') { inp.value = base; return draw(); }
    if (a === 'clear') { inp.value = ''; return draw(); }
    if (a === 'back') { const m = inp.value.match(/(~?int\d*|[\s\S])$/i); inp.value = m ? inp.value.slice(0, -m[0].length) : ''; return draw(); }
    if (a === 'end') { const e2 = $('#fe-end'); if (e2.value.trim()) { add(e2.value.trim()); e2.value = ''; } return; }
    add(a);
  });
  drawn = true; draw(); drawMarks();
}
function openFlowEditor(i) {
  const sl = currentSetlist();
  const it = sl && sl.songs[i];
  const s = it && songMap[it.songId];
  if (!s) return;
  const v = versionOf(s, it.key);
  const base = v.flow || s.flow || '';
  flowEditor({ heading: '🎵 송폼 입력 (이 콘티)', s, key: it.key || v.key, files: v.files, box: boxOf(v), art: { marks: marksOf(v), covers: coversOf(v), paint: paintOf(v) }, value: it.flow || base, base, baseLabel: '곡 기본 송폼', resetLabel: '기본 송폼으로',
    onSave: async (val, btn, box, boxChanged, art, marksChanged) => {
      if (boxChanged || marksChanged) {
        btn.disabled = true; btn.textContent = '저장 중…';
        const edit = { songId: s.id, key: v.key };
        if (boxChanged) edit.flowBox = box;
        if (marksChanged) { edit.marks = art.marks; edit.covers = art.covers; edit.paint = art.paint; }
        const r = await sendSongEdit(s, edit, marksChanged ? '악보 표시' : '송폼 자리');
        if (!r.ok) { btn.disabled = false; btn.textContent = '저장'; return toast(r.msg); }
        if (boxChanged) { if (box) v.flowBox = box; else delete v.flowBox; }
        if (marksChanged) { ['marks', 'covers', 'paint'].forEach((f) => { if (art[f].length) v[f] = art[f]; else delete v[f]; }); }
      }
      closeModal();
      mutate((x) => { if (val && val !== base) x.songs[i].flow = val; else delete x.songs[i].flow; });
      toast(boxChanged || marksChanged ? '송폼과 악보 표시를 저장했어요' : '송폼을 저장했어요');
    } });
}
// 곡의 기본 송폼 고치기: 마스터 컴퓨터는 바로 저장, 팀 사이트(인도자·마스터)는 보관함으로 보내 자동 반영
// 곡 정보 고치기 (기본 송폼·송폼 자리): 마스터 컴퓨터는 바로 저장, 팀 사이트는 보관함으로 보내 자동 반영
async function sendSongEdit(s, edit, label) {
  const who = (entry && entry.name) || (entry && entry.role === 'master' ? '마스터' : (access && access.name) || '마스터');
  const sub = { type: 'worship-conti-submission', v: 1, createdAt: new Date().toISOString(),
    from: { name: who, login: (access && access.login) || '' }, songEdits: [{ ...edit, title: s.title }], message: `${s.title} ${label} 고침` };
  if (MODE !== 'team') {
    const r = await fetch('/api/import', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ submission: sub, deploy: false }) }).catch(() => null);
    const ok = !!(r && r.ok);
    return { ok, msg: ok ? `${label}을 고쳤어요 (팀 사이트 반영은 관리에서)` : '저장하지 못했어요' };
  }
  const ok = await uploadInbox(sub);
  return { ok, msg: ok ? `✅ ${label}을 보냈어요. 1~2분 뒤 팀 사이트에 반영돼요` : '보내지 못했어요. 인터넷 연결을 확인해 주세요' };
}
function openBaseFlowEditor(songId, key) {
  const s = songMap[songId];
  if (!s) return;
  const v = versionOf(s, key);
  const cur = s.flow || '';
  flowEditor({ heading: '🎵 곡 기본 송폼 고치기', s, key: v.key, files: v.files, box: boxOf(v), art: { marks: marksOf(v), covers: coversOf(v), paint: paintOf(v) }, value: cur, base: cur, baseLabel: '지금 기본 송폼', resetLabel: '처음대로',
    onSave: async (val, btn, box, boxChanged, art, marksChanged) => {
      if (val === cur && !boxChanged && !marksChanged) { closeModal(); return toast('바뀐 내용이 없어요'); }
      btn.disabled = true; btn.textContent = '저장 중…';
      const edit = { songId, key: v.key };
      if (val !== cur) edit.flow = val;
      if (boxChanged) edit.flowBox = box;
      if (marksChanged) { edit.marks = art.marks; edit.covers = art.covers; edit.paint = art.paint; }
      const r = await sendSongEdit(s, edit, val !== cur ? '기본 송폼' : marksChanged ? '악보 표시' : '송폼 자리');
      if (!r.ok) { btn.disabled = false; btn.textContent = '저장'; return toast(r.msg); }
      s.flow = val;
      if (boxChanged) { if (box) v.flowBox = box; else delete v.flowBox; }
      if (marksChanged) { ['marks', 'covers', 'paint'].forEach((f) => { if (art[f].length) v[f] = art[f]; else delete v[f]; }); }
      openSong(songId, key); render(); toast(r.msg);
    } });
}
function mutate(fn) {
  const sl = structuredClone(currentSetlist());
  fn(sl);
  saveSetlist(sl);
  render();
}

function copyText(sl) {
  const d = fmtDate(sl.date);
  const lines = [`${d} ${sl.service} 콘티입니다`, ''];
  sl.songs.forEach((it, i) => {
    const s = songMap[it.songId];
    lines.push(`${String(i + 1).padStart(2, '0')} ${s ? s.title : ''}${it.key ? ` ${it.key}` : ''}`);
    if (s && (it.youtube || s.youtube)) lines.push(it.youtube || s.youtube);
    lines.push('');
  });
  if (sl.memo) lines.push(sl.memo);
  return lines.join('\n').trim();
}

/* ---------- 화면: 기록 ---------- */
function renderHistory() {
  if (!setlists.length) return `<h1>인도 기록</h1><p class="empty">아직 기록이 없어요</p>`;
  let month = '';
  const items = setlists.map((x) => {
    const m = x.date.slice(0, 7).replace('-', '년 ') + '월';
    const head = m !== month ? `<div class="history-month">${m}</div>` : '';
    month = m;
    const titles = x.songs.map((it) => (songMap[it.songId] || {}).title).filter(Boolean).join(' · ');
    return `${head}<a class="card history-item" href="#/setlist/${encodeURIComponent(slId(x))}">
      <span class="d">${fmtDate(x.date).slice(5)}</span><span class="s">${esc(x.service)}</span>
      <span class="songs">${esc(titles) || '곡 없음'}</span></a>`;
  }).join('');
  const today = todayStr();
  const past = setlists.filter((x) => x.date <= today);
  const counts = songs.map((s) => ({ s, u: usage(s.id) }));
  const sung = counts.filter((c) => c.u.length);
  const top = [...sung].sort((a, b) => b.u.length - a.u.length || b.u[0].date.localeCompare(a.u[0].date)).slice(0, 10);
  const notYet = counts.filter((c) => !c.u.length && hasScore(c.s));
  const bySvc = (name) => past.filter((x) => x.service === name).length;
  const songRow = (c) => `<button class="stat-row" data-act="song" data-id="${c.s.id}" data-key="">
      <span class="name">${esc(c.s.title)}</span><span class="cnt">${c.u.length}회</span>
      <span class="last">${fmtDate(c.u[0].date).slice(2, 10)}</span></button>`;

  return `<h1>인도 기록</h1><p class="sub">어떤 찬양을 언제 했는지 한눈에</p>
    <div class="stats">
      <div class="card stat"><div class="v">${past.length}</div><div class="l">인도한 예배</div></div>
      <div class="card stat"><div class="v">${bySvc('금요 찬양')}</div><div class="l">금요 찬양</div></div>
      <div class="card stat"><div class="v">${bySvc('주일 오전')}</div><div class="l">주일 오전</div></div>
      <div class="card stat"><div class="v">${sung.length}</div><div class="l">부른 곡 (전체 ${songs.length})</div></div>
    </div>
    ${top.length ? `<h2>많이 부른 곡</h2><div class="card stat-list">
      <div class="stat-row head"><span class="name">곡</span><span class="cnt">횟수</span><span class="last">마지막</span></div>
      ${top.map(songRow).join('')}</div>` : ''}
    ${notYet.length ? `<h2>악보는 있는데 아직 안 부른 곡 <small class="sub">${notYet.length}곡</small></h2>
      <div class="chips">${notYet.map((c) => `<button class="chip" data-act="song" data-id="${c.s.id}" data-key="">${esc(c.s.title)}</button>`).join('')}</div>` : ''}
    <h2>날짜별 기록</h2>${items}`;
}


/* ---------- 화면: 관리 (인도자 컴퓨터에서만) ---------- */
function renderAdmin() {
  if (MODE === 'team' && entry && entry.role === 'master') {
    return `<h1>마스터 관리</h1><p class="sub">예배 · 인도자 · 비밀번호 저장과 팀 사이트 반영은 <b>마스터 컴퓨터</b>에서 해요</p>
      <section class="card" style="padding:16px">
        <a class="btn primary" href="http://localhost:8765/web/#/admin" target="_blank" rel="noopener">🖥 마스터 관리 열기 (마스터 컴퓨터에서만)</a>
        <p class="memo">다른 기기에서는 열리지 않아요. 이 화면에서는 모든 예배 콘티를 보고, 콘티를 써서 '저장하기'로 컴퓨터에 넘길 수 있어요.</p>
      </section>
      <section class="card" style="padding:16px;margin-top:16px">
        <h2 style="margin-top:0">☁️ 자동 반영 ${libInfo.autoOn || (access && access.inbox) ? '<span class="badge">켜짐</span>' : '<span class="badge none">꺼짐</span>'}</h2>
        <p class="sub" style="margin:0 0 8px">켜지면 💾 저장하기 → 1~2분 뒤 팀 사이트에 자동으로 올라가요. GitHub에서 만든 <b>github_pat_…</b> 열쇠를 붙여넣으세요. (집 컴퓨터가 켜져 있어야 해요)</p>
        <div class="pwrow"><input id="tok-web" type="text" placeholder="github_pat_… 붙여넣기" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">
          <button class="btn primary" data-act="tok-web">켜기</button></div>
        <p class="memo" id="tokmsg"></p>
      </section>
      <section class="card" style="padding:16px;margin-top:16px"><h2 style="margin-top:0">예배 · 인도자</h2>
        ${serviceList.map((x) => `<p><b>${esc(svcTitle(x.name))}</b> · ${(x.leaders || []).map((l) => esc(l.name)).join(', ') || '인도자 없음'}</p>`).join('')}
      </section>`;
  }
  if (!(canEdit() && serverSave)) return `<p class="empty">관리 메뉴는 인도자 컴퓨터에서만 쓸 수 있어요.<br><small>"인도자 화면 열기"로 열어 주세요.</small></p>`;
  return `<h1>마스터 관리</h1><p class="sub">마스터만 보이는 메뉴예요 · 바꾼 내용은 [저장하고 반영]을 눌러야 팀 사이트에 적용돼요</p>
    <section class="card" style="padding:16px;margin-bottom:16px" id="auto-sec">
      <h2 style="margin-top:0">☁️ 자동 반영 <small class="sub">(저장하기 → 1~2분 뒤 팀 사이트)</small></h2>
      <div id="auto-box"><p class="sub">확인 중…</p></div>
    </section>
    <section class="card inbox" style="padding:16px;margin-bottom:16px">
      <h2 style="margin-top:0">📥 받은 콘티 <small class="sub">(인도자가 저장해서 카톡으로 보낸 것)</small></h2>
      <p class="sub" style="margin:0 0 8px">카톡에서 파일을 <b>받기(저장)</b>만 하세요. 파일을 열 필요 없어요. 다운로드·바탕화면·문서 폴더에 있으면 여기 자동으로 떠요.</p>
      <div id="inbox"><p class="sub">찾는 중…</p></div>
      <div id="imp-preview"></div>
      <details style="margin-top:10px"><summary class="sub" style="cursor:pointer">다른 폴더에 있는 파일 직접 고르기</summary>
        <input type="file" id="imp-file" accept=".json,application/json" style="margin-top:6px"></details>
    </section>
    <section class="card" style="padding:16px">
      <h2 style="margin-top:0">예배 · 인도자 · 팀원 비밀번호</h2>
      <p class="sub" style="margin:0 0 8px">팀원은 자기 예배 비밀번호로 <b>그 예배 콘티 + 악보함</b>만 볼 수 있어요. 비밀번호를 비워 두면 그 예배는 마스터만 봐요.</p>
      <div id="svc-admin"><p class="sub">불러오는 중…</p></div>
      <div class="row" style="margin-top:14px"><button class="btn primary" data-act="svc-save">저장하고 팀 사이트에 반영</button></div>
      <p class="memo" id="svcmsg"></p>
    </section>
    <section class="card" style="padding:16px;margin-top:16px">
      <h2 style="margin-top:0">마스터 비밀번호 <small class="sub">(모든 예배 보기)</small></h2>
      <div class="row"><span>현재:</span> <b id="curpw">불러오는 중…</b>
        <button class="btn small" data-act="svc-invite" data-sid="master">마스터 초대 링크 복사</button></div>
      <div class="field"><label>새 비밀번호 (영문·숫자 4자 이상, 한글·띄어쓰기 안 됨)</label><input type="text" id="pw1" autocomplete="off" autocapitalize="off" spellcheck="false"></div>
      <div class="field"><label>새 비밀번호 확인</label><input type="text" id="pw2" autocomplete="off" autocapitalize="off" spellcheck="false"></div>
      <div class="row" style="margin-top:12px"><button class="btn" data-act="pw-save">마스터 비밀번호 바꾸고 반영</button></div>
    </section>
    <section class="card" style="padding:16px;margin-top:16px">
      <h2 style="margin-top:0">팀 사이트에 반영</h2>
      <p class="sub" style="margin:0 0 8px">콘티를 편집한 뒤 누르면 팀원 사이트가 업데이트돼요 (1~2분).</p>
      <button class="btn primary" data-act="deploy">지금 반영하기</button>
      <p class="memo" id="deploymsg"></p>
    </section>`;
}
let adminSvc = [];
let inboxItems = [];
async function loadInbox() {
  inboxItems = await fetch('/api/inbox', { cache: 'no-store' }).then((r) => r.json()).catch(() => []);
  const box = $('#inbox');
  if (!box) return;
  const tab = document.querySelector('[data-tab=admin]');
  if (tab) tab.textContent = inboxItems.length ? `관리 (${inboxItems.length})` : '관리';
  box.innerHTML = inboxItems.length ? inboxItems.map((x, i) => {
    const sl = x.sub.setlist || {};
    return `<div class="inbox-item"><div><b>${esc((x.sub.from && x.sub.from.name) || '이름 없음')}</b> · ${sl.date ? `${fmtDate(sl.date)} ${esc(svcTitle(sl.service || ''))} · ${(sl.songs || []).length}곡` : '악보만'}${(x.sub.newSongs || []).length ? ` · 새 곡 ${x.sub.newSongs.length}` : ''}
      <div class="sub" style="margin:0;font-size:12px">${new Date(x.mtime * 1000).toLocaleString('ko-KR')} 받음</div></div>
      <button class="btn primary" data-act="inbox-open" data-i="${i}">미리보기 · 반영</button></div>`;
  }).join('') : '<p class="sub" style="margin:0">새로 받은 콘티가 없어요</p>';
}
const INBOX_TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new';
async function loadAuto() {
  const box = $('#auto-box');
  if (!box) return;
  const a = await fetch('/api/auto', { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
  if (!a) { box.innerHTML = '<p class="sub">상태를 불러오지 못했어요</p>'; return; }
  const log = (a.log || []).map((x) => `<li>${esc(x.time)} · ${esc(x.from || '')} ${x.ok ? '✅' : '❌'} ${esc(x.result)}</li>`).join('');
  box.innerHTML = a.token
    ? `<p style="margin:0">✅ <b>켜져 있어요.</b> 이 컴퓨터가 <b>1분마다</b> 보관함을 확인해서 자동으로 반영해요. ${a.lastCheck ? `(마지막 확인 ${esc(a.lastCheck)})` : ''}</p>
       ${a.error ? `<p class="memo" style="color:var(--warn)">⚠ ${esc(a.error)}</p>` : ''}
       <div class="row" style="margin-top:8px"><button class="btn small" data-act="auto-check">지금 확인</button>
         <details><summary class="sub" style="cursor:pointer">열쇠 바꾸기</summary>${tokenForm()}</details></div>
       ${log ? `<p class="sub" style="margin:10px 0 2px">최근 자동 반영</p><ul class="autolog">${log}</ul>` : ''}`
    : `<p style="margin:0">아직 꺼져 있어요. 처음 한 번 <b>'올리기 전용 열쇠'</b>를 만들어 붙여넣으면 켜져요.</p>
       <ol class="steps">
         <li><a href="${INBOX_TOKEN_URL}" target="_blank" rel="noopener"><b>GitHub 열쇠 만들기 페이지 열기 ↗</b></a> (mooksang-bot 계정으로 로그인)</li>
         <li><b>Token name</b>: <code>찬양팀 콘티 저장</code> · <b>Expiration</b>: 가장 긴 기간(1년)</li>
         <li><b>Repository access</b> → <b>Only select repositories</b> → <code>${esc(a.repo)}</code> 하나만 선택</li>
         <li><b>Permissions</b> → Repository permissions → <b>Contents</b> → <b>Read and write</b></li>
         <li>맨 아래 <b>Generate token</b> → 나온 <code>github_pat_…</code> 를 복사</li>
         <li>아래 칸에 붙여넣고 <b>저장</b></li>
       </ol>${tokenForm()}`;
}
function tokenForm() {
  return `<div class="pwrow" style="margin-top:8px"><input id="tok" type="text" placeholder="github_pat_… 붙여넣기" autocomplete="off" autocapitalize="off" spellcheck="false">
    <button class="btn primary" data-act="tok-save">저장</button></div>`;
}
async function loadSvcAdmin() {
  loadInbox();
  loadAuto();
  adminSvc = await fetch('/api/services', { cache: 'no-store' }).then((r) => r.json()).catch(() => []);
  const cur = await fetch('/api/password', { cache: 'no-store' }).then((r) => r.text()).catch(() => '');
  if ($('#curpw')) $('#curpw').textContent = cur || '(없음)';
  drawSvcAdmin();
}
function drawSvcAdmin() {
  const box = $('#svc-admin');
  if (!box) return;
  box.innerHTML = adminSvc.map((x, si) => `
    <div class="svc-card" data-si="${si}">
      <div class="row"><h3>${esc(x.name)}</h3>
        <span class="badge ${x.password ? '' : 'none'}">${x.password ? '팀원 공개' : '마스터만'}</span>
        <span class="spacer"></span>
        <button class="btn small" data-act="svc-invite" data-sid="${esc(x.id)}" ${x.password ? '' : 'disabled'}>초대 링크 복사</button></div>
      <div class="field"><label>팀원 비밀번호 (영문·숫자 4자 이상 · 비우면 팀원 접근 안 됨)</label>
        <div class="pwrow"><input type="text" class="svc-pw" value="${esc(x.password || '')}" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="예: fri2026"></div></div>
      <div class="field"><label>인도자</label>
        <p class="sub" style="margin:0 0 2px;font-size:12px">아이디·로그인 비밀번호를 넣으면 그 인도자가 팀 사이트에서 '인도자 로그인'으로 콘티를 쓸 수 있어요</p>
        ${(x.leaders || []).map((l, li) => `<div class="pwrow ld" style="margin-top:6px">
          <input class="ld-name" placeholder="이름" value="${esc(l.name)}">
          <input class="ld-login" placeholder="아이디 (예: fri1)" value="${esc(l.login || '')}" autocapitalize="off">
          <input class="ld-pw" type="text" autocapitalize="off" spellcheck="false" placeholder="로그인 비밀번호" value="${esc(l.password || '')}" autocomplete="off">
          <button class="btn small danger" data-act="ld-rm" data-si="${si}" data-li="${li}">삭제</button></div>`).join('') || '<p class="sub" style="margin:2px 0">아직 인도자가 없어요</p>'}
        <div><button class="btn small" data-act="ld-add" data-si="${si}" style="margin-top:6px">＋ 인도자 추가</button></div></div>
    </div>`).join('');
}
// 화면에 입력한 값을 adminSvc 에 반영
function collectSvcAdmin() {
  document.querySelectorAll('.svc-card').forEach((c) => {
    const x = adminSvc[+c.dataset.si];
    x.password = c.querySelector('.svc-pw').value.trim();
    x.leaders = [...c.querySelectorAll('.ld')].map((r) => ({ name: r.querySelector('.ld-name').value.trim(),
      login: r.querySelector('.ld-login').value.trim().toLowerCase(), password: r.querySelector('.ld-pw').value.trim() }));
  });
}
async function adminCall(path, body, btn) {
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = '반영 중… (최대 1분)';
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
    .then(async (x) => ({ ok: x.ok, text: await x.text() })).catch((e) => ({ ok: false, text: String(e) }));
  btn.disabled = false; btn.textContent = label;
  return r;
}

/* ---------- 라우터 ---------- */
function render() {
  const h = location.hash || '#/';
  let tab = 'home', html;
  if (h.startsWith('#/library')) { tab = 'library'; html = renderLibrary(); }
  else if (h.startsWith('#/history')) { tab = 'history'; html = renderHistory(); }
  else if (h.startsWith('#/admin')) { tab = 'admin'; html = renderAdmin(); setTimeout(loadSvcAdmin); }
  else if (h.startsWith('#/setlist/')) { html = renderSetlist(decodeURIComponent(h.slice(10))); }
  else html = renderHome();
  document.querySelectorAll('.tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
  $('#app').innerHTML = html;
  const q = $('#q');
  if (q) q.addEventListener('input', (e) => { ui.q = e.target.value; $('#grid').innerHTML = renderGrid(); });
  const sort = $('#sort');
  if (sort) sort.addEventListener('change', (e) => { ui.sort = e.target.value; $('#grid').innerHTML = renderGrid(); });
  const memo = $('#sl-memo');
  if (memo) memo.addEventListener('change', (e) => mutate((sl) => (sl.memo = e.target.value)));
}

window.addEventListener('hashchange', () => { ui.editing = false; render(); window.scrollTo(0, 0); });

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'text') return;
  const { act, id, key, i, d } = el.dataset;
  switch (act) {
    case 'song': openSong(id, key); break;
    case 'song-ver': openSong(id, key); break;
    case 'yt': openYoutube(id, el.dataset.url); break;
    case 'add-to': openAddTo(id, key); break;
    case 'add-confirm': confirmAdd(id, key); break;
    case 'new-setlist': openNewSetlist(); break;
    case 'new-confirm': {
      const date = $('#new-date').value, service = svcValue('new-svc');
      if (!date) return toast('날짜를 선택해 주세요');
      if (!service) return toast('예배 이름을 적어 주세요');
      const sid = `${date}_${service}`;
      if (!setlists.find((x) => slId(x) === sid)) saveSetlist({ date, service, songs: [], memo: '' });
      closeModal();
      ui.editing = true;
      location.hash = `#/setlist/${encodeURIComponent(sid)}`;
      break;
    }
    case 'key': ui.key = key; render(); break;
    case 'edit': ui.editing = !ui.editing; render(); break;
    case 'mv': mutate((sl) => { const a = +i, b = a + +d; [sl.songs[a], sl.songs[b]] = [sl.songs[b], sl.songs[a]]; }); break;
    case 'rm': mutate((sl) => sl.songs.splice(+i, 1)); break;
    case 'worship': openWorship(currentSetlist()); break;
    case 'flow-edit': openFlowEditor(+i); break;
    case 'zoom': // 악보를 누르면 한 화면에 맞춰 크게 (예배 모드 화면)
      if (i !== undefined) openWorship(currentSetlist(), +i, +el.dataset.k);
      else openWorship({ songs: [{ songId: id, key }] }, 0, +el.dataset.k);
      break;
    case 'base-flow': openBaseFlowEditor(id, key); break;
    case 'new-song': openNewSong(); break;
    case 'bulk': openBulk(); break;
    case 'tok-web': {
      const t = $('#tok-web').value.trim();
      if (!/^github_pat_[A-Za-z0-9_]{20,}$/.test(t)) return toast('github_pat_ 로 시작하는 열쇠를 붙여넣어 주세요');
      el.disabled = true; $('#tokmsg').textContent = '보내는 중…';
      const content = (await blobToDataURL(new Blob([JSON.stringify({ type: 'worship-set-token', token: t })]))).split(',')[1];
      const r = await fetch(`https://api.github.com/repos/${libInfo.inboxRepo}/contents/inbox/_settoken_${Date.now()}.json`, {
        method: 'PUT', headers: { Authorization: `Bearer ${t}`, Accept: 'application/vnd.github+json' },
        body: JSON.stringify({ message: '자동 반영 열쇠', content }) }).catch(() => null);
      el.disabled = false;
      if (r && r.ok) { $('#tok-web').value = ''; $('#tokmsg').innerHTML = '✅ 열쇠가 맞아요! 집 컴퓨터가 <b>1~2분 안에</b> 자동 반영을 켜고 팀 사이트를 다시 만들어요. 3분쯤 뒤 이 앱을 닫았다 다시 여세요.'; }
      else $('#tokmsg').textContent = `❌ 열쇠로 보관함에 올리지 못했어요 (${r ? r.status : '연결 실패'}). 저장소를 worship-conti-inbox 로, 권한을 Contents: Read and write 로 했는지 확인해 주세요.`;
      break;
    }
    case 'tok-save': {
      const t = $('#tok').value.trim();
      if (!t) return toast('열쇠를 붙여넣어 주세요');
      const r = await adminCall('/api/inbox-token', { token: t }, el);
      toast(r.ok ? '✅ ' + r.text : '❌ ' + r.text);
      if (r.ok) loadAuto();
      break;
    }
    case 'auto-check': { const r = await adminCall('/api/check-inbox', {}, el); toast(r.text); loadAuto(); load().then(loadInbox); break; }
    case 'bk-save': saveBulk(el); break;
    case 'wb-start': {
      const date = $('#wb-date').value;
      const service = $('#wb-svc') ? svcValue('wb-svc') : editableServices()[0];
      if (!date) return toast('날짜를 골라 주세요');
      if (!service) return toast('예배 이름을 적어 주세요');
      const sid = `${date}_${service}`;
      if (!setlists.find((x) => slId(x) === sid)) saveSetlist({ date, service, songs: [], memo: '' });
      else if (!readLocal().edited[sid]) saveSetlist(structuredClone(setlists.find((x) => slId(x) === sid)));
      setCurDraft(sid);
      location.hash = '#/library';
      toast('곡을 골라 [＋ 콘티에 추가]를 눌러 주세요');
      break;
    }
    case 'wb-open': setCurDraft(el.dataset.sid); showDraft(); break;
    case 'dr-show': showDraft(); break;
    case 'dr-next': closeModal(); if (!location.hash.startsWith('#/library')) location.hash = '#/library'; else render(); break;
    case 'dr-edit': { const sl = curDraft(); closeModal(); ui.editing = true; location.hash = `#/setlist/${encodeURIComponent(slId(sl))}`; setTimeout(() => { ui.editing = true; render(); }); break; }
    case 'dr-save': { const sl = curDraft(); closeModal(); location.hash = `#/setlist/${encodeURIComponent(slId(sl))}`; setTimeout(openSend, 50); break; }
    case 'dr-rm': { const sl = structuredClone(curDraft()); sl.songs.splice(+el.dataset.i, 1); saveSetlist(sl); showDraft('곡을 뺐어요'); render(); break; }
    case 'dr-mv': { const sl = structuredClone(curDraft()); const a = +el.dataset.i, b2 = a - 1; [sl.songs[a], sl.songs[b2]] = [sl.songs[b2], sl.songs[a]]; saveSetlist(sl); showDraft(); render(); break; }
    case 'new-song-save': saveNewSong(el); break;
    case 'send': openSend(); break;
    case 'send-go': sendGo(el); break;
    case 'imp-cancel': impData = null; impInboxId = null; $('#imp-preview').innerHTML = ''; $('#imp-file').value = ''; break;
    case 'inbox-open': { const x = inboxItems[+el.dataset.i]; previewImport(null, x.sub, x.id); $('#imp-preview').scrollIntoView({ behavior: 'smooth' }); break; }
    case 'imp-go': {
      if (!impData) return;
      const r = await adminCall('/api/import', { submission: impData, applyPassword: !!($('#imp-pw') && $('#imp-pw').checked), deploy: true, inboxId: impInboxId }, el);
      $('#impmsg').textContent = r.ok ? '✅ ' + r.text : '❌ ' + r.text;
      if (r.ok) { impData = null; impInboxId = null; await load(); loadInbox(); }
      break;
    }
    case 'pw-show': {
      const t = await fetch('/api/password').then((r) => r.text()).catch(() => '');
      $('#curpw').textContent = t || '(없음)'; break;
    }
    case 'pw-save': {
      const a = $('#pw1').value.trim(), b2 = $('#pw2').value.trim();
      if (a.length < 4) return toast('비밀번호는 4자 이상이어야 해요');
      if (!/^[\x21-\x7E]+$/.test(a)) return toast('영문·숫자·기호만 쓸 수 있어요 (아이폰은 비밀번호 칸에 한글 입력이 안 돼요)');
      if (a !== b2) return toast('두 비밀번호가 서로 달라요');
      if (!confirm('마스터 비밀번호를 바꾸고 팀 사이트에 반영할까요?')) return;
      const r = await adminCall('/api/password', { password: a }, el);
      if (r.ok) { $('#curpw').textContent = a; $('#pw1').value = $('#pw2').value = ''; toast('비밀번호를 바꿨어요. 1~2분 뒤 팀 사이트에 적용돼요'); }
      else toast('실패: ' + r.text);
      break;
    }
    case 'svc-pwshow': {
      const inp = el.parentElement.querySelector('input');
      inp.type = inp.type === 'password' ? 'text' : 'password'; el.textContent = inp.type === 'password' ? '보기' : '숨기기'; break;
    }
    case 'ld-add': collectSvcAdmin(); adminSvc[+el.dataset.si].leaders.push({ name: '', login: '' }); drawSvcAdmin(); break;
    case 'ld-rm': collectSvcAdmin(); adminSvc[+el.dataset.si].leaders.splice(+el.dataset.li, 1); drawSvcAdmin(); break;
    case 'svc-save': {
      collectSvcAdmin();
      for (const x of adminSvc) {
        if (x.password && (x.password.length < 4 || !/^[\x21-\x7E]+$/.test(x.password))) return toast(`${x.name}: 비밀번호는 영문·숫자 4자 이상이어야 해요`);
        for (const l of x.leaders) {
          if (l.login && !/^[a-z0-9_-]{2,20}$/.test(l.login)) return toast(`${l.name}: 아이디는 영문 소문자·숫자 2~20자로 정해 주세요`);
          if (l.login && l.password && (l.password.length < 4 || !/^[\x21-\x7E]+$/.test(l.password))) return toast(`${l.name}: 로그인 비밀번호는 영문·숫자 4자 이상이어야 해요`);
        }
      }
      const r = await adminCall('/api/services', { services: adminSvc }, el);
      $('#svcmsg').textContent = r.ok ? '✅ 저장했어요 · 1~2분 뒤 팀 사이트에 적용돼요' : '❌ ' + r.text;
      if (r.ok) loadSvcAdmin();
      break;
    }
    case 'svc-invite': {
      const sid = el.dataset.sid;
      const r = await fetch('/api/invite?id=' + encodeURIComponent(sid)).then(async (x) => ({ ok: x.ok, text: await x.text() })).catch(() => ({ ok: false, text: '연결 실패' }));
      if (!r.ok) return toast(r.text);
      const name = sid === 'master' ? '마스터' : (adminSvc.find((x) => x.id === sid) || {}).name || '';
      const text = sid === 'master' ? r.text
        : `🎵 악보랑 나랑 · ${name} 찬양팀\n이번 주 콘티 · 악보 · 유튜브를 한곳에서 볼 수 있어요.\n아래 링크를 누르면 바로 열려요 (비밀번호 필요 없음)\n${r.text}\n\n📱 홈 화면에 추가하면 앱처럼 쓸 수 있어요\n⚠ ${name} 팀원 외에는 공유하지 말아 주세요`;
      try { await navigator.clipboard.writeText(text); toast(`${name} 초대 링크를 복사했어요`); }
      catch { openModal(`<h1>${esc(name)} 초대 링크</h1><textarea style="width:100%;height:220px">${esc(text)}</textarea>`); }
      break;
    }
    case 'deploy': {
      const r = await adminCall('/api/deploy', {}, el);
      $('#deploymsg').textContent = r.ok ? '✅ ' + r.text + ' · 1~2분 뒤 팀 사이트에 보여요' : '❌ ' + r.text;
      break;
    }
    case 'copy': {
      const text = copyText(currentSetlist());
      try { await navigator.clipboard.writeText(text); toast('카톡에 붙여넣을 수 있게 복사했어요'); }
      catch { openModal(`<h1>콘티 텍스트</h1><textarea style="width:100%;height:300px">${esc(text)}</textarea>`); }
      break;
    }
    case 'del-setlist': {
      const sl = currentSetlist();
      if (confirm(`${fmtDate(sl.date)} ${sl.service} 콘티를 삭제할까요?`)) { deleteSetlist(slId(sl)); location.hash = '#/'; }
      break;
    }
  }
});

document.addEventListener('change', (e) => {
  if (e.target.closest('.bk-row')) { collectBulk(); drawBulk(); return; }
  if (e.target.id === 'imp-file' && e.target.files[0]) return previewImport(e.target.files[0]);
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const i = +el.dataset.i;
  if (el.dataset.act === 'set-key') mutate((sl) => (sl.songs[i].key = el.value));
  if (el.dataset.act === 'link') mutate((sl) => (sl.songs[i].linkNext = el.checked));
  if (el.dataset.act === 'note') mutate((sl) => (sl.songs[i].note = el.value));
  if (el.dataset.act === 'ytset') {
    const v = el.value.trim();
    if (v && !ytId(v)) return toast('유튜브 링크를 확인해 주세요');
    mutate((sl) => { if (v) sl.songs[i].youtube = v; else delete sl.songs[i].youtube; });
  }
});

if (MODE === 'team') {
  const b = document.createElement('button');
  b.className = 'btn small logout'; b.textContent = '나가기'; b.title = '입장 화면으로 (이 기기에서 비밀번호 지우기)';
  b.addEventListener('click', logout);
  const who = document.createElement('span');
  who.className = 'who'; who.id = 'who';
  document.querySelector('.topbar').appendChild(who);
  document.querySelector('.topbar').appendChild(b);
}

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

function addAdminTab() {
  const webMaster = MODE === 'team' && entry && entry.role === 'master';
  if (!((canEdit() && serverSave) || webMaster) || document.querySelector('[data-tab=admin]')) return;
  const a = document.createElement('a');
  a.href = '#/admin'; a.dataset.tab = 'admin'; a.textContent = '관리';
  document.querySelector('.tabs').appendChild(a);
  if (serverSave) { fetch('/api/inbox').then((r) => r.json()).then((x) => { if (x.length) a.textContent = `관리 (${x.length})`; }).catch(() => {}); }
}

load().then(() => { addAdminTab(); if (entry && $('#who')) $('#who').textContent = entry.role === 'master' ? '마스터' : `${svcTitle((serviceList.find((x) => x.id === entry.sid) || {}).name)} · ${entry.role === 'leader' ? entry.name : '팀원'}`; render(); }).catch((err) => {
  $('#app').innerHTML = `<p class="empty">데이터를 불러오지 못했어요.<br><small>${esc(err.message)}</small></p>`;
});
