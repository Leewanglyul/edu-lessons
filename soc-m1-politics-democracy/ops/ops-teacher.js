
/* ops-teacher.js — 교사 화면. teacher.html(독립 페이지) 또는 학생 페이지의 ?teacher=1(아티팩트 배포)에서 OpsTeacher.mount(container)로 연다. */
window.OpsTeacher = { async mount(app) {
  const CFG = Object.assign({ lesson_id: "lesson", storage: "local", student_id: "number" }, window.OPS_CONFIG || {});
  const META = window.OPS_META || { scenes: [], quizzes: {} };
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pct = x => x == null ? "－" : Math.round(x * 100) + "%";

  // 교사 키: 설정 파일에 넣지 않는다(학생도 읽을 수 있는 파일이므로). 교사가 한 번 입력하면 이 탭에서만 기억.
  if (CFG.storage === "gas") {
    CFG.teacher_key = sessionStorage.getItem("ops-teacher-key") || "";
    if (!CFG.teacher_key) { CFG.teacher_key = await gate("교사 키를 입력하세요", "Apps Script에 설정한 TEACHER_KEY"); sessionStorage.setItem("ops-teacher-key", CFG.teacher_key); }
  }
  const store = OpsStore.create(CFG, META);
  const st = await store.init().catch(e => ({ ok: false, reason: String(e) }));
  if (CFG.storage === "artifact" && !st.isTeacher) { app.innerHTML = '<div class="empty">이 화면은 수업을 만든 선생님(아티팩트 소유자)만 볼 수 있습니다.</div>'; return; }
  if (!st.ok) { app.innerHTML = `<div class="empty">저장소에 연결할 수 없습니다 (${esc(st.reason)}).</div>`; return; }

  let imported = [];   // local 모드: 학생 기기에서 내보낸 JSON 파일을 합친다
  async function load() {
    let recs = [];
    try { recs = await store.loadAll(CFG.lesson_id); } catch (e) {
      if (e && e.code === "forbidden") {   // 키를 잘못 넣으면 "응답 없음"처럼 보이지 않게 다시 묻는다
        sessionStorage.removeItem("ops-teacher-key");
        CFG.teacher_key = await gate("교사 키가 맞지 않습니다", "Apps Script의 TEACHER_KEY와 같은 값을 다시 입력하세요");
        sessionStorage.setItem("ops-teacher-key", CFG.teacher_key);
        return load();
      }
      app.innerHTML = `<div class="empty">불러오기 실패: ${esc(e.message || e)}</div>`; return;
    }
    recs = dedupe(recs.concat(imported));
    const settings = await store.getSettings(CFG.lesson_id).catch(() => ({ release: false }));
    const agg = OpsStore.aggregate(recs, META);
    // artifact 백엔드: 학생은 응답을 직접 못 읽으므로, 공개 중이면 최신 집계를 설정 문서에 써 둔다(이름·번호 없음).
    if (store.storesAgg && settings.release && JSON.stringify(settings.agg) !== JSON.stringify(agg)) {
      settings.agg = agg; store.setSettings(CFG.lesson_id, settings).catch(e => console.warn("[ops] 집계 공개 실패", e));
    }
    render(recs, agg, settings);
  }
  // 같은 학생 기록이 여러 개면(여러 기기, 가져온 파일) 하나로 합친다. 다른 차시 파일을 섞어 가져와도 이 차시 것만 쓴다.
  function dedupe(recs) {
    const m = new Map();
    recs.filter(r => r && (!r.lesson_id || r.lesson_id === CFG.lesson_id)).forEach(r => { const k = String(r.student); m.set(k, OpsStore.mergeRecords(m.get(k), r)); });
    return [...m.values()];
  }

  function render(recs, agg, settings) {
    const qids = Object.keys(agg.quizzes);
    const overall = qids.length ? qids.reduce((a, q) => a + (agg.quizzes[q].rate || 0), 0) / qids.length : null;
    const replayTotal = Object.values(agg.replays).reduce((a, b) => a + b, 0);
    app.innerHTML = `
    <header>
      <div><h1>${esc(META.title || CFG.lesson_id)} — 학습 반응</h1><p>${esc(META.subject || "")} ${esc(META.grade || "")} · 차시 ID ${esc(CFG.lesson_id)} · 저장: ${esc(CFG.storage)}</p></div>
      <div class="tools">
        <button id="reload">새로고침</button>
        <button id="release" class="${settings.release ? "on" : ""}">${settings.release ? "학생에게 결과 공개 중 (끄기)" : "학생에게 결과 공개"}</button>
        <button id="export">JSON 내보내기</button>
        ${CFG.storage === "local" ? '<label><input type="file" id="import" accept="application/json" multiple hidden><button id="importBtn">학생 파일 가져오기</button></label>' : ""}
      </div>
    </header>
    ${recs.length ? "" : '<div class="empty">아직 응답이 없습니다. 학생이 페이지를 열고 번호를 입력하면 여기에 쌓입니다.</div>'}
    <div class="tiles">
      <div class="tile"><b>${agg.students}</b><span>응답 학생</span></div>
      <div class="tile"><b>${agg.completed}</b><span>끝까지 시청 (${pct(agg.students ? agg.completed / agg.students : null)})</span></div>
      <div class="tile"><b>${pct(overall)}</b><span>전체 정답률 (발문 평균)</span></div>
      <div class="tile"><b>${agg.students ? (replayTotal / agg.students).toFixed(1) : "－"}</b><span>학생당 "다시 듣기" 횟수</span></div>
    </div>
    <h2>발문별 결과</h2>
    <div class="cards">${qids.map(q => quizCard(q, agg.quizzes[q], recs)).join("") || '<p class="note">이 차시에는 퀴즈 장면이 없습니다.</p>'}</div>
    <h2>장면별 "다시 듣기"</h2>
    <div class="heat">${heat(agg)}</div>
    <details><summary>학생별 (${recs.length}명)</summary>${table(recs, qids)}</details>
    <p class="note">학생 식별은 교사가 정한 ${CFG.student_id === "nickname" ? "닉네임" : "번호"}뿐이며 이름·이메일은 저장되지 않습니다. "결과 공개"를 켜면 학생의 결과 장면에 반 전체 집계(이름 없음)가 보입니다.</p>`;
    document.getElementById("reload").onclick = load;
    document.getElementById("release").onclick = async () => {
      const next = { release: !settings.release, released_at: new Date().toISOString() };
      if (store.storesAgg && next.release) next.agg = agg;
      try { await store.setSettings(CFG.lesson_id, next); } catch (e) { alert("공개 설정을 저장하지 못했습니다: " + (e.message || e)); }
      load();
    };
    document.getElementById("export").onclick = () => download(`${CFG.lesson_id}-responses.json`, JSON.stringify({ lesson_id: CFG.lesson_id, exported_at: new Date().toISOString(), records: recs, aggregate: agg }, null, 2));
    const ib = document.getElementById("importBtn"); if (ib) { const inp = document.getElementById("import"); ib.onclick = () => inp.click(); inp.onchange = async () => { for (const f of inp.files) { try { const j = JSON.parse(await f.text()); imported = imported.concat(j.records || (Array.isArray(j) ? j : [j])); } catch (e) { } } load(); }; }
  }

  // 경고 기준: 정답률 50% 미만, 또는 오답 하나에 40% 이상 몰림(그 보기를 고른 이유를 수업에서 다뤄야 한다는 뜻)
  function quizCard(qid, s, recs) {
    const hot = s.shares.findIndex((sh, k) => k + 1 !== s.answer && sh >= 0.4);
    const warn = (s.rate != null && s.rate < 0.5) || hot >= 0;
    const afterReveal = recs.filter(r => r.answers[qid] && r.answers[qid].after_reveal).length;
    const retried = recs.filter(r => r.answers[qid] && (r.answers[qid].attempts || 1) > 1).length;
    const flag = warn ? (s.rate != null && s.rate < 0.5 ? `정답률 ${pct(s.rate)} — 발문을 다시 짚어 줄 필요가 있어요.` : `${hot + 1}번 보기에 ${pct(s.shares[hot])}가 몰렸어요 — 왜 그렇게 생각했는지 물어보세요.`) : "";
    return `<div class="card ${warn ? "warn" : ""}">
      <div class="q">${esc(qid)} · ${esc(s.question)}</div>
      ${flag ? `<div class="flag">⚠ ${flag}</div>` : ""}
      <div class="stat"><div><b>${pct(s.rate)}</b> 정답률</div><div><b>${s.answered}</b>/${recs.length} 응답</div><div><b>${s.rt_median_ms == null ? "－" : (s.rt_median_ms / 1000).toFixed(1) + "초"}</b> 응답 시간(중앙값)</div>${afterReveal ? `<div><b>${afterReveal}</b> 정답 공개 후 응답</div>` : ""}${retried ? `<div><b>${retried}</b> 다시 풀어 봄 (집계는 첫 응답)</div>` : ""}</div>
      ${s.options.map((o, k) => `<div class="opt ${k + 1 === s.answer ? "ok" : ""} ${k === hot ? "hot" : ""}"><div>${k + 1 === s.answer ? "✓" : ""}</div><div class="lbl"><span title="${esc(o)}">${esc(o)}</span></div><div class="n">${s.counts[k]}명 ${pct(s.shares[k])}</div><div></div><div class="bar"><i style="width:${s.shares[k] * 100}%"></i></div><div></div></div>`).join("")}
    </div>`;
  }
  function heat(agg) {
    const max = Math.max(1, ...Object.values(agg.replays));
    return META.scenes.map((sc, i) => { const c = agg.replays[sc.id] || 0; return `<div class="row"><div>${i + 1}</div><div><small>${esc(sc.label || sc.type)}</small><div class="bar"><i style="width:${c / max * 100}%"></i></div></div><div>${c}회</div></div>`; }).join("");
  }
  function table(recs, qids) {
    const rows = recs.sort((a, b) => String(a.student).localeCompare(String(b.student), "ko", { numeric: true })).map(r => `<tr><td>${esc(r.student)}</td><td>${r.completed ? "완료" : "진행 중"}</td>${qids.map(q => { const a = r.answers[q]; return a ? `<td class="${a.correct ? "ok" : "no"}">${a.option}번 ${a.correct ? "○" : "✕"}</td>` : "<td>－</td>"; }).join("")}<td>${Object.values(r.replays || {}).reduce((x, y) => x + y, 0)}</td><td>${r.mode || ""}</td><td>${esc((r.started_at || "").slice(0, 16).replace("T", " "))}</td></tr>`).join("");
    return `<table><thead><tr><th>학생</th><th>시청</th>${qids.map(q => `<th>${esc(q)}</th>`).join("")}<th>다시</th><th>모드</th><th>시작</th></tr></thead><tbody>${rows}</tbody></table>`;
  }
  function download(name, text) { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "application/json" })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
  function gate(title, hint) { return new Promise(res => { app.innerHTML = `<div class="gate"><h2 style="margin:0">${esc(title)}</h2><p class="note" style="margin:0">${esc(hint)}</p><input id="k" type="password"><button class="primary" id="go">열기</button></div>`; const k = document.getElementById("k"); const go = () => { if (k.value.trim()) res(k.value.trim()); }; document.getElementById("go").onclick = go; k.onkeydown = e => { if (e.key === "Enter") go(); }; k.focus(); }); }

  load();
} };
