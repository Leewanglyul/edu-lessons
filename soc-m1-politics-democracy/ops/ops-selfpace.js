/* ops-selfpace.js — edu-lesson-ops 기능 2: 자기 속도 학습 모드
 *
 * ops-core.js 다음에 읽힌다. OPS.mode === "self"일 때만 켜진다(URL ?mode=self 또는 OPS_CONFIG.default_mode).
 * 원래 페이지의 재생 로직은 그대로 두고, 세 가지만 덧붙인다:
 *   1) 자동 넘김 체크박스를 끄고 숨긴다 → 장면이 끝나면 멈춘다 (원래 tick()이 그렇게 동작한다)
 *   2) 무대 아래 "이해했어요 / 다시 들을래요" 버튼 바. "다시"는 OPS.replayCurrent()로 그 장면만 반복하고 기록된다.
 *   3) 마지막 장면 뒤에 결과 장면(퀴즈 결과·다시 들은 장면·우리 반 결과)을 무대 안에 그린다.
 */
(function () {
  "use strict";
  const OPS = window.OPS; if (!OPS) return;
  const $ = id => document.getElementById(id);
  const esc = OPS.escapeHtml;

  OPS.on("ready", () => { if (OPS.mode !== "self") return; enable(); });

  let ended = false, resultShown = false;

  function enable() {
    document.body.classList.add("ops-self");
    const auto = $("auto"); if (auto) { auto.checked = false; }

    // 버튼 바
    const bar = document.createElement("div"); bar.className = "ops-bar show"; bar.id = "ops-bar";
    bar.innerHTML = `<button id="ops-again">↺ 다시 들을래요</button>
      <button class="primary" id="ops-ok" disabled>이해했어요 →</button>
      <span class="ops-hint" id="ops-hint">장면이 끝나면 "이해했어요"를 눌러 다음으로 넘어가요.</span>`;
    const box = $("box"); box.parentNode.insertBefore(bar, box.nextSibling);
    $("ops-again").onclick = () => { if (typeof cur === "number" && cur >= 0 && !resultShown) OPS.replayCurrent(); };
    $("ops-ok").onclick = understood;

    // "다음" 버튼·→ 키도 같은 관문을 지나게 한다 (원래 핸들러는 onclick 속성이라 덮어쓸 수 있다)
    const next = $("next"); if (next) next.onclick = () => { if (!$("ops-ok").disabled) understood(); else nudge(); };

    OPS.on("scene", () => { ended = false; hideResult(); refresh(); });
    OPS.on("sceneEnd", () => { ended = true; refresh(); });
    OPS.on("answer", () => refresh());
    refresh();
  }

  function currentScene() { return (typeof SCENES !== "undefined" && typeof cur === "number") ? SCENES[cur] : null; }
  function isQuiz(sc) { return !!(sc && sc.quiz); }
  function answeredCurrent(sc) { return !!(sc && OPS.record && OPS.record.answers[sc.id]); }

  function refresh() {
    const sc = currentScene(); const ok = $("ops-ok"), hint = $("ops-hint"), prog = $("ops-prog");
    if (!sc) return;
    const needAnswer = isQuiz(sc) && !answeredCurrent(sc);
    ok.disabled = !ended || needAnswer;
    const last = cur === SCENES.length - 1;
    ok.textContent = last ? "정리 보기 →" : "이해했어요 →";
    hint.textContent = needAnswer ? "보기를 하나 골라야 넘어갈 수 있어요."
      : !ended ? `장면 ${cur + 1}/${SCENES.length} · 끝까지 들은 뒤 "이해했어요"를 눌러요.`
        : last ? "마지막 장면이에요. 정리를 볼까요?" : `장면 ${cur + 1}/${SCENES.length} · 이해했으면 다음으로, 아니면 다시 들어요.`;
  }
  function nudge() { const h = $("ops-hint"); h.style.fontWeight = "700"; setTimeout(() => h.style.fontWeight = "", 900); }

  function understood() {
    const sc = currentScene(); if (!sc) return;
    if (cur < SCENES.length - 1) { window.show(cur + 1, true); return; }
    showResult();
  }

  /* ---------- 결과 장면 ---------- */
  function hideResult() { const r = $("sl-ops-result"); if (r && resultShown) { r.classList.remove("on"); $("char").style.display = ""; resultShown = false; } }

  async function showResult() {
    if (typeof stop === "function") stop();
    OPS.markComplete();
    let sec = $("sl-ops-result");
    if (!sec) { sec = document.createElement("section"); sec.className = "slide ops-result"; sec.id = "sl-ops-result"; $("stage").appendChild(sec); }
    document.querySelectorAll(".slide").forEach(s => s.classList.remove("on"));
    sec.classList.add("on"); $("char").style.display = "none"; $("subs").textContent = ""; resultShown = true;
    $("ops-ok").disabled = true; $("ops-hint").textContent = "수고했어요. 틀린 문제는 장면을 눌러 다시 볼 수 있어요.";

    const meta = OPS.meta, rec = OPS.record;
    const qids = Object.keys(meta.quizzes || {});
    const total = qids.length, got = qids.filter(q => rec.answers[q] && rec.answers[q].correct).length;
    const sceneIndex = id => SCENES.findIndex(s => s.id === id);

    const quizRows = qids.map(q => {
      const a = rec.answers[q], m = meta.quizzes[q];
      const mark = !a ? '<span class="ops-no">－</span>' : a.correct ? '<span class="ops-ok">○</span>' : '<span class="ops-no">✕</span>';
      return `<div class="ops-row">${mark}<span class="ops-q">${esc(m.question)}</span><button data-go="${sceneIndex(q)}" style="font-size:32px;padding:.3em .8em">다시 보기</button></div>`;
    }).join("") || '<p class="ops-again">이 차시에는 퀴즈가 없어요.</p>';

    const replays = Object.entries(rec.replays || {}).filter(([, c]) => c > 0)
      .map(([id, c]) => { const s = SCENES[sceneIndex(id)]; return `${esc(s ? s.label : id)} (${c}회)`; });
    const replayHtml = replays.length ? `<p class="ops-again">다시 들은 장면: ${replays.join(" · ")}</p>` : '<p class="ops-again">다시 들은 장면 없이 한 번에 끝냈어요.</p>';

    sec.innerHTML = `<h2>오늘 나의 결과</h2>
      <p class="ops-score">${total ? `${total}문제 중 ${got}개 정답` : "끝까지 들었어요"}</p>
      <div class="ops-cols">
        <div class="ops-col"><h3>퀴즈</h3>${quizRows}${replayHtml}</div>
        <div class="ops-col"><h3>우리 반은?</h3><div id="ops-class"><p class="ops-wait">불러오는 중…</p></div></div>
      </div>`;
    sec.querySelectorAll("[data-go]").forEach(b => b.onclick = () => { const i = +b.dataset.go; if (i >= 0) window.show(i, true); });

    try {
      const cls = await OPS.store.loadClass(OPS.config.lesson_id);
      $("ops-class").innerHTML = cls && cls.release ? classHtml(cls.agg, rec) :
        `<p class="ops-wait">선생님이 결과를 공개하면 여기서 우리 반 결과를 볼 수 있어요.</p><button id="ops-reload" style="font-size:32px;padding:.3em .8em;margin-top:16px">다시 확인</button>`;
      const rl = $("ops-reload"); if (rl) rl.onclick = showResult;
    } catch (e) {
      $("ops-class").innerHTML = '<p class="ops-wait">지금은 우리 반 결과를 불러올 수 없어요.</p>';
    }
  }

  // 이름·번호 없이 집계만. 내 선택은 테두리로 표시.
  function classHtml(agg, rec) {
    if (!agg || !agg.students) return '<p class="ops-wait">아직 모인 결과가 없어요.</p>';
    const parts = Object.entries(agg.quizzes).map(([q, s]) => {
      const mine = rec.answers[q] ? rec.answers[q].option : 0;
      const same = mine ? s.counts[mine - 1] - 1 : 0;
      const meter = s.counts.map((c, k) => `<i style="flex:${Math.max(c, 0.08)}" class="${k + 1 === s.answer ? "ok" : ""}${k + 1 === mine ? " me" : ""}" title="${k + 1}번 ${c}명"></i>`).join("");
      return `<div style="margin-bottom:24px"><div style="font-size:36px;line-height:1.35">${esc(s.question)}</div>
        <div class="ops-meter">${meter}</div>
        <p class="ops-cap">반 정답률 ${s.rate == null ? "－" : Math.round(s.rate * 100) + "%"} · ${agg.students}명 중 ${s.answered}명 응답${mine ? ` · 나와 같은 보기를 고른 친구 ${Math.max(same, 0)}명` : ""}</p></div>`;
    }).join("");
    return parts || '<p class="ops-wait">이 차시에는 퀴즈가 없어요.</p>';
  }
})();
