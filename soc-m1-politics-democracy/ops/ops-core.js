/* ops-core.js — edu-lesson-ops 기능 1: 학습 반응 수집
 *
 * edu-character-slides가 만든 웹 수업 페이지(web-lesson-template.html)에 "붙이는" 스크립트.
 * 원래 페이지의 코드는 바꾸지 않는다. 전역 함수 show()/stop()을 감싸고(wrap), 퀴즈 보기 클릭을
 * 캡처 단계에서 먼저 듣는 것으로 장면 진입·반복·응답·완료를 알아낸다.
 *
 * 필요한 전역(원래 페이지가 선언): SCENES, show, stop, cur, t, answered
 * 필요한 설정(attach_ops.py가 이 파일보다 앞에 끼움): window.OPS_CONFIG, window.OPS_META
 *
 * 기록 단위: 학생 1명 × 차시 1개 = 문서 1개 (장면 이벤트를 문서 하나에 모아 둔다.
 *   이벤트마다 문서를 만들면 저장소 문서 수가 금방 찬다.)
 */
(function () {
  "use strict";
  const CFG = Object.assign({
    lesson_id: "lesson",
    storage: "local",          // "artifact" | "gas" | "local"
    gas_url: "",
    student_id: "number",      // "number" | "nickname" | "none"
    default_mode: "play",      // "play" | "self"
    teacher_key: ""
  }, window.OPS_CONFIG || {});
  const META = window.OPS_META || { scenes: [], quizzes: {} };

  /* ---------- 저장 어댑터는 ops-store.js (교사 페이지와 공유) ---------- */
  if (!window.OpsStore) { console.error("[ops] ops-store.js가 먼저 읽혀야 합니다."); return; }
  const aggregate = OpsStore.aggregate;

  /* ---------- 상태 ---------- */
  const store = OpsStore.create(CFG, META);
  const OPS = window.OPS = {
    config: CFG, meta: META, store, aggregate,
    record: null, ready: false, mode: CFG.default_mode,
    _enterAt: 0, _saveTimer: null, _listeners: {}
  };
  const qs = new URLSearchParams(location.search);
  if (qs.get("mode") === "self" || qs.get("mode") === "play") OPS.mode = qs.get("mode");

  function on(ev, fn) { (OPS._listeners[ev] = OPS._listeners[ev] || []).push(fn); }
  function emit(ev, data) { (OPS._listeners[ev] || []).forEach(f => { try { f(data); } catch (e) { console.error(e); } }); document.dispatchEvent(new CustomEvent("ops:" + ev, { detail: data })); }
  OPS.on = on;

  function newRecord(student) {
    return { lesson_id: CFG.lesson_id, student, mode: OPS.mode, started_at: new Date().toISOString(), updated_at: null, finished_at: null, completed: false, answers: {}, replays: {}, seen: [] };
  }
  function scheduleSave() {
    clearTimeout(OPS._saveTimer);
    OPS._saveTimer = setTimeout(flush, 800);
  }
  // 이 기기의 사본: 페이지를 다시 열면 여기서 이어받는다(새 빈 기록으로 지난 기록을 덮어쓰지 않게).
  const cacheKey = st => "ops-cache:" + CFG.lesson_id + ":" + st;
  const retryKey = st => "ops-retry:" + CFG.lesson_id + ":" + st;
  async function flush() {
    if (!OPS.record || !OPS.ready) return;
    OPS.record.updated_at = new Date().toISOString();
    try { localStorage.setItem(cacheKey(OPS.record.student), JSON.stringify(OPS.record)); } catch (e) { }
    try { await store.save(OPS.record); } catch (e) { queueRetry(); return; }
    // 방금 보낸 기록이 큐에 있던 같은 학생의 옛 기록을 이미 담고 있으므로, 옛 것은 다시 보내지 않고 지운다.
    try { localStorage.removeItem(retryKey(OPS.record.student)); } catch (e) { }
    retryQueued();
  }
  // 교실 와이파이가 끊겨도 기록이 사라지지 않게: 실패한 저장은 로컬에 두고 다음 기회에 다시 보낸다.
  function queueRetry() { try { localStorage.setItem(retryKey(OPS.record.student), JSON.stringify(OPS.record)); } catch (e) { } }
  async function retryQueued() {
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i); if (!k.startsWith(retryKey(""))) continue;
        const rec = JSON.parse(localStorage.getItem(k)); await store.save(rec); localStorage.removeItem(k);
      }
    } catch (e) { }
  }
  async function resumeOrNew(student) {
    let rec = null;
    try { rec = JSON.parse(localStorage.getItem(cacheKey(student))); } catch (e) { }
    if (store.loadMine) { try { rec = OpsStore.mergeRecords(await store.loadMine(CFG.lesson_id, student), rec); } catch (e) { } }
    if (rec && rec.lesson_id === CFG.lesson_id && String(rec.student) === String(student)) { rec.mode = OPS.mode; return rec; }
    return newRecord(student);
  }
  OPS.flush = flush;

  /* ---------- 학생 식별: 교사가 정한 번호 또는 닉네임만. 이름·이메일은 받지 않는다. ---------- */
  function askIdentity() {
    return new Promise(resolve => {
      const remembered = (() => { try { return localStorage.getItem("ops-student:" + CFG.lesson_id); } catch (e) { return null; } })();
      const label = CFG.student_id === "nickname" ? "닉네임" : "번호";
      const ov = document.createElement("div"); ov.className = "ops-overlay"; ov.id = "ops-identity";
      ov.innerHTML = `<div class="ops-dialog" role="dialog" aria-labelledby="ops-id-title">
        <h2 id="ops-id-title">${escapeHtml(META.title || "수업 시작")}</h2>
        <p>선생님이 정해 준 <b>${label}</b>을 입력하세요. 이름은 입력하지 않습니다.</p>
        <input id="ops-id-input" type="text" inputmode="${CFG.student_id === "nickname" ? "text" : "numeric"}" maxlength="24" placeholder="${label}" value="${escapeHtml(remembered || "")}" autocomplete="off">
        <button class="primary" id="ops-id-go">시작하기</button>
      </div>`;
      document.body.appendChild(ov);
      const inp = ov.querySelector("#ops-id-input"), go = ov.querySelector("#ops-id-go");
      const done = () => { const v = inp.value.trim(); if (!v) { inp.focus(); return; } try { localStorage.setItem("ops-student:" + CFG.lesson_id, v); } catch (e) { } ov.remove(); resolve(v); };
      go.onclick = done; inp.onkeydown = e => { if (e.key === "Enter") done(); };
      setTimeout(() => inp.focus(), 50);
    });
  }
  function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
  OPS.escapeHtml = escapeHtml;

  /* ---------- 원래 페이지 감싸기 ---------- */
  function sceneOf(i) { return (typeof SCENES !== "undefined" && SCENES[i]) || null; }
  function wrapPlayer() {
    if (typeof show !== "function" || typeof stop !== "function") { console.warn("[ops] show/stop 전역 함수가 없어 기록을 시작할 수 없습니다."); return; }
    const _show = window.show, _stop = window.stop;
    window.show = function (i, autoplay) {
      const prev = (typeof cur === "number") ? cur : -1;
      const sc = sceneOf(i);
      if (sc && OPS.record) {
        // 같은 장면을 다시 시작하면 "다시 듣기". 처음 로드(cur=-1→0)는 제외.
        const isReplay = (i === prev && prev >= 0 && OPS._sceneStarted) || OPS._forceReplay;
        OPS._forceReplay = false;
        if (isReplay) { OPS.record.replays[sc.id] = (OPS.record.replays[sc.id] || 0) + 1; emit("replay", { i, id: sc.id, count: OPS.record.replays[sc.id] }); }
        if (!OPS.record.seen.includes(sc.id)) OPS.record.seen.push(sc.id);
        scheduleSave();
      }
      OPS._enterAt = performance.now(); OPS._sceneStarted = !!autoplay;
      const r = _show.apply(this, arguments);
      emit("scene", { i, id: sc && sc.id, autoplay: !!autoplay, replay: false });
      return r;
    };
    window.stop = function () {
      const i = (typeof cur === "number") ? cur : -1, sc = sceneOf(i);
      const ended = sc && typeof t === "number" && t >= sc.dur - 0.05;
      const r = _stop.apply(this, arguments);
      if (ended) {
        emit("sceneEnd", { i, id: sc.id, last: i === SCENES.length - 1 });
        if (i === SCENES.length - 1) markComplete();
      }
      return r;
    };
    // 재생이 시작되면(start는 show 안에서 불린다) 장면이 "실제로 시작됨"으로 표시
    document.getElementById("play") && document.getElementById("play").addEventListener("click", () => { OPS._sceneStarted = true; });
    // 퀴즈: 원래 핸들러보다 먼저(캡처 단계) 들어서 answered가 아직 false인지 본다.
    document.addEventListener("click", e => {
      const o = e.target.closest(".opt"); if (!o || !OPS.record) return;
      if (typeof answered !== "undefined" && answered) return;
      const i = (typeof cur === "number") ? cur : -1, sc = sceneOf(i); if (!sc) return;
      const opts = Array.from((o.closest(".slide") || document).querySelectorAll(".opt"));
      const option = opts.indexOf(o) + 1;
      const correct = o.dataset.ans === "1";
      const rt_ms = Math.round(performance.now() - OPS._enterAt);
      const after_reveal = !!(sc.pause && typeof t === "number" && t >= sc.pause.at + sc.pause.len);
      // 집계는 첫 응답으로 한다. 퀴즈 장면을 다시 보면 원래 페이지가 answered를 풀어 다시 고를 수 있는데,
      // 그때 덮어쓰면 정답을 보고 고친 답이 정답률에 들어간다. 다시 고른 것은 attempts·last_option에만 남긴다.
      const prevAns = OPS.record.answers[sc.id];
      if (prevAns) {
        prevAns.attempts = (prevAns.attempts || 1) + 1; prevAns.last_option = option; prevAns.last_correct = correct;
      } else {
        OPS.record.answers[sc.id] = { option, correct, rt_ms, after_reveal, at: new Date().toISOString(), attempts: 1 };
      }
      emit("answer", { i, id: sc.id, option, correct, rt_ms, after_reveal, retry: !!prevAns });
      scheduleSave();
    }, true);
  }
  function markComplete() {
    if (!OPS.record || OPS.record.completed) return;
    OPS.record.completed = true; OPS.record.finished_at = new Date().toISOString();
    emit("complete", OPS.record); scheduleSave();
  }
  OPS.markComplete = markComplete;
  OPS.replayCurrent = function () { OPS._forceReplay = true; window.show(cur, true); };

  /* ---------- 시작 ---------- */
  async function boot() {
    const st = await store.init().catch(e => ({ ok: false, reason: String(e) }));
    OPS.storeState = st;
    if (!st.ok) console.warn("[ops] 저장소를 쓸 수 없습니다:", st.reason, "— 기록은 이 기기에만 남습니다.");
    const student = CFG.student_id === "none" ? "anon" : await askIdentity();
    OPS.record = await resumeOrNew(student);
    OPS.ready = true;
    wrapPlayer();
    retryQueued();
    emit("ready", OPS.record);
    scheduleSave();
  }
  /* ?teacher=1 — 교사 화면을 이 페이지 위에 띄운다. 아티팩트처럼 파일이 하나뿐인 배포에서 쓴다.
   * (GitHub Pages 등에서는 teacher.html을 따로 연다.) ops-teacher.js는 이때만 읽는다. */
  function bootTeacher() {
    const wrap = document.querySelector(".wrap"); if (wrap) wrap.style.display = "none";
    const app = document.createElement("div"); app.className = "ops-teacher"; app.id = "ops-teacher-app"; app.innerHTML = '<div class="empty">불러오는 중…</div>';
    document.body.appendChild(app);
    const mount = () => window.OpsTeacher ? OpsTeacher.mount(app) : app.innerHTML = '<div class="empty">ops-teacher.js를 찾을 수 없습니다.</div>';
    if (window.OpsTeacher) return mount();
    const s = document.createElement("script"); s.src = (CFG.ops_base || "ops/") + "ops-teacher.js"; s.onload = mount; s.onerror = mount; document.head.appendChild(s);
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(); });
  window.addEventListener("pagehide", flush);
  const entry = qs.get("teacher") === "1" ? bootTeacher : boot;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", entry); else entry();
})();
