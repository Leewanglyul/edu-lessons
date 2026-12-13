/* ops-store.js — edu-lesson-ops 저장 어댑터 + 집계 (학생 페이지 ops-core.js와 교사 페이지 teacher.html이 함께 쓴다)
 *
 * 페이지 코드는 다섯 메서드만 부른다. 백엔드는 OPS_CONFIG.storage로 바뀐다.
 *   init()                      → {ok, reason, isTeacher}
 *   save(record)                → 학생 문서 upsert
 *   loadAll(lessonId)           → 교사용: 모든 학생 문서
 *   loadClass(lessonId)         → 학생용: 공개 여부 + 집계(이름 없음)
 *   getSettings / setSettings   → {release:boolean}
 */
(function () {
  "use strict";
  // 아티팩트 db 경로 문법: 영문·숫자와 _ - . ~ : @ + 만, "."/".." 단독 금지. encodeURIComponent가 남기는 ! ' ( ) * 도 바꾼다.
  const safeSeg = s => {
    const e = encodeURIComponent(String(s)).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase()).replace(/%/g, "~").slice(0, 180);
    return !e || /^\.+$/.test(e) ? "_" + e : e;
  };

  function makeBackends(CFG, META) {
  const Backends = {
    /* 아티팩트 db: responses/<뷰어 id> = 학생 문서(학생 번호는 문서 안 student 필드), settings/<lid> = 공개 설정 + 공개용 집계.
     * 게시할 때 ARTIFACT_RULES를 선언해 "각자 자기 문서만 쓰고, 응답 읽기는 교사(admin)만"으로 묶는다.
     * 그래서 학생 결과 장면의 "우리 반은?"은 응답을 직접 읽지 않고, 교사 화면이 settings에 써 둔 집계(agg)를 읽는다.
     * 학생이 쓰려면 공유 수준이 Contributor(interact) 이상이어야 한다 — references/storage.md 참고. */
    artifact: {
      db: null, user: null, uid: null, storesAgg: true,
      async init() {
        if (!window.claude || !claude.use) return { ok: false, reason: "no-runtime" };
        this.db = await claude.use("db");
        this.user = await claude.use("user");
        if (!this.db) return { ok: false, reason: "db-unavailable" };
        const isTeacher = !!(this.user && ((await this.user.isOwner()) || (await this.user.canEdit())));
        this.uid = this.user ? await this.user.id() : null;
        return { ok: true, isTeacher };
      },
      async save(rec) {
        if (!this.uid) throw new Error("no-user-id");   // {self} 규칙이 뷰어 id로 매겨지므로 id 없이는 쓸 곳이 없다
        await this.db.doc("responses/" + this.uid).set(rec);
      },
      // 자기 문서는 {self} 규칙으로 읽을 수 있다 — 다른 기기에서 이어 볼 때 이전 기록을 받아 합친다.
      // 문서가 뷰어 id 하나에 하나라서, 한 계정으로 다른 번호를 넣으면 앞 번호의 기록은 이어받지 않는다(덮어쓴다).
      async loadMine(lid, student) {
        if (!this.uid) return null;
        const d = await this.db.doc("responses/" + this.uid).get();
        const r = d.exists ? d.data() : null;
        return r && r.lesson_id === lid && String(r.student) === String(student) ? r : null;
      },
      async loadAll(lid) {
        const snap = await this.db.collection("responses").where("lesson_id", "==", lid).limit(1000).get();
        return snap.docs.map(d => d.data());
      },
      async loadClass(lid) {
        const s = await this.getSettings(lid);
        return s.release ? { release: true, agg: s.agg || null } : { release: false, agg: null };
      },
      async getSettings(lid) { const d = await this.db.doc("settings/" + safeSeg(lid)).get(); return d.exists ? d.data() : { release: false }; },
      async setSettings(lid, s) { await this.db.doc("settings/" + safeSeg(lid)).set(s); }
    },
    /* Google Apps Script 웹 앱: assets/ops/apps-script.gs 를 배포한 URL.
     * POST는 text/plain으로 보내 CORS 사전 요청을 피한다. */
    gas: {
      async init() { return { ok: !!CFG.gas_url, reason: CFG.gas_url ? "" : "no-gas-url", isTeacher: null }; },
      // URL이 아직 없으면 던져서 ops-core의 재전송 큐로 보낸다(fetch("")는 현재 페이지로 요청을 보내 버린다).
      // keepalive: 탭을 닫는 순간(pagehide)의 마지막 저장도 끝까지 보낸다.
      async post(body) {
        if (!CFG.gas_url) throw new Error("no-gas-url");
        const r = await fetch(CFG.gas_url, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "text/plain;charset=utf-8" }, redirect: "follow", keepalive: true });
        const j = await r.json();
        if (j && j.ok === false) { const e = new Error(j.error || "gas-error"); e.code = j.error; throw e; }
        return j;
      },
      async get(q) {
        if (!CFG.gas_url) throw new Error("no-gas-url");
        const u = new URL(CFG.gas_url); Object.entries(q).forEach(([k, v]) => u.searchParams.set(k, v));
        const r = await fetch(u, { redirect: "follow" }); return r.json();
      },
      async save(rec) { return this.post({ action: "save", record: rec }); },
      async loadAll(lid) {
        const j = await this.get({ action: "all", lesson: lid, key: CFG.teacher_key });
        if (j && j.error === "forbidden") { const e = new Error("교사 키가 맞지 않습니다."); e.code = "forbidden"; throw e; }
        return (j && j.records) || [];
      },
      async loadClass(lid) {
        // 서버는 집계만 돌려준다(이름 없음). 발문 텍스트·보기·정답은 페이지가 가진 META로 채운다.
        const r = await this.get({ action: "class", lesson: lid });
        if (r && r.agg) Object.entries(META.quizzes || {}).forEach(([q, m]) => { const a = r.agg.quizzes[q] || (r.agg.quizzes[q] = { answered: 0, correct: 0, rate: null, counts: new Array(m.options.length).fill(0), shares: new Array(m.options.length).fill(0), rt_median_ms: null }); Object.assign(a, { question: m.question, options: m.options, answer: m.answer }); while (a.counts.length < m.options.length) { a.counts.push(0); a.shares.push(0); } });
        return r;
      },
      async getSettings(lid) { return (await this.get({ action: "settings", lesson: lid })) || { release: false }; },
      async setSettings(lid, s) { return this.post({ action: "settings", lesson: lid, key: CFG.teacher_key, settings: s }); }
    },
    /* 로컬: 네트워크 없는 교실. 학생 기기 localStorage에 쌓고 JSON 파일로 내보내 교사가 모은다. */
    local: {
      async init() { return { ok: true, isTeacher: null }; },
      key(lid, st) { return "ops:" + lid + ":" + st; },
      async save(rec) { try { localStorage.setItem(this.key(rec.lesson_id, rec.student), JSON.stringify(rec)); } catch (e) { } },
      async loadMine(lid, student) { try { return JSON.parse(localStorage.getItem(this.key(lid, student))); } catch (e) { return null; } },
      async loadAll(lid) {
        const out = []; try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith("ops:" + lid + ":")) out.push(JSON.parse(localStorage.getItem(k))); } } catch (e) { }
        return out;
      },
      async loadClass(lid) { const s = await this.getSettings(lid); return { release: !!s.release, agg: s.release ? aggregate(await this.loadAll(lid), META) : null }; },
      async getSettings(lid) { try { return JSON.parse(localStorage.getItem("ops-settings:" + lid)) || { release: false }; } catch (e) { return { release: false }; } },
      async setSettings(lid, s) { try { localStorage.setItem("ops-settings:" + lid, JSON.stringify(s)); } catch (e) { } }
    }
  };

  return Backends;
  }

  /* ---------- 레코드 병합: 같은 학생이 페이지를 다시 열었거나 다른 기기에서 이어 볼 때 ----------
   * a = 이미 있던 기록, b = 새 기록. 퀴즈는 먼저 낸 응답을 지키고(정답을 본 뒤 고친 답이 집계에 들어가지 않게),
   * 다시 듣기는 장면별 큰 값(같은 세션이 여러 번 저장해도 두 번 세지 않게), 완료·본 장면은 합친다.
   * Apps Script의 merge_()가 같은 규칙을 쓴다. */
  function mergeRecords(a, b) {
    if (!a) return b; if (!b) return a;
    const out = Object.assign({}, a, b);
    out.started_at = [a.started_at, b.started_at].filter(Boolean).sort()[0] || null;
    out.updated_at = [a.updated_at, b.updated_at].filter(Boolean).sort().pop() || null;
    out.completed = !!(a.completed || b.completed);
    out.finished_at = a.finished_at || b.finished_at || null;
    out.answers = Object.assign({}, b.answers || {});
    Object.entries(a.answers || {}).forEach(([q, x]) => {
      const y = out.answers[q];
      if (!y) { out.answers[q] = x; return; }
      const [first, later] = (x.at || "") <= (y.at || "") ? [x, y] : [y, x];
      const sameAnswer = x.at === y.at;   // 같은 응답이 여러 번 저장된 것. at이 다르면 다른 세션에서 또 고른 것.
      out.answers[q] = Object.assign({}, first, {
        attempts: Math.max(first.attempts || 1, later.attempts || 1, sameAnswer ? 1 : 2),
        last_option: later.last_option || later.option, last_correct: later.last_correct != null ? later.last_correct : later.correct
      });
    });
    out.replays = Object.assign({}, a.replays || {});
    Object.entries(b.replays || {}).forEach(([id, c]) => { out.replays[id] = Math.max(out.replays[id] || 0, c); });
    out.seen = Array.from(new Set([].concat(a.seen || [], b.seen || [])));
    return out;
  }

  /* ---------- 집계 (교사 화면과 학생 결과 장면이 같은 함수를 쓴다) ---------- */
  function aggregate(records, meta) {
    const n = records.length;
    const completed = records.filter(r => r.completed).length;
    const quizzes = {};
    Object.entries(meta.quizzes || {}).forEach(([qid, q]) => {
      const counts = new Array(q.options.length).fill(0);
      let correct = 0, answered = 0, rts = [];
      records.forEach(r => {
        const a = r.answers && r.answers[qid]; if (!a) return;
        answered++; if (a.option >= 1 && a.option <= counts.length) counts[a.option - 1]++;
        if (a.correct) correct++; if (typeof a.rt_ms === "number") rts.push(a.rt_ms);
      });
      rts.sort((a, b) => a - b);
      quizzes[qid] = {
        question: q.question, options: q.options, answer: q.answer,
        answered, correct, rate: answered ? correct / answered : null,
        counts, shares: counts.map(c => answered ? c / answered : 0),
        rt_median_ms: rts.length ? rts[Math.floor(rts.length / 2)] : null
      };
    });
    const replays = {};
    (meta.scenes || []).forEach(s => { replays[s.id] = 0; });
    records.forEach(r => Object.entries(r.replays || {}).forEach(([id, c]) => { replays[id] = (replays[id] || 0) + c; }));
    return { students: n, completed, quizzes, replays };
  }


  window.OpsStore = { makeBackends, aggregate, mergeRecords, safeSeg,
    create(CFG, META) { const B = makeBackends(CFG, META); return B[CFG.storage] || B.local; } };
})();
