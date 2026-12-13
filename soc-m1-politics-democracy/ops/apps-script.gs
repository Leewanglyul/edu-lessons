/**
 * edu-lesson-ops — Google Apps Script 백엔드 (학습 반응을 교사의 Google 시트에 저장)
 *
 * 설치 (references/deploy.md에 그림과 함께 있음):
 *  1. 새 Google 시트를 만들고 확장 프로그램 › Apps Script 를 연다.
 *  2. 이 파일 내용을 붙여 넣고 TEACHER_KEY 를 바꾼다.
 *  3. 배포 › 새 배포 › 유형 "웹 앱" › 실행 사용자 "나" › 액세스 "모든 사용자" › 배포.
 *  4. 나온 URL을 lesson.yaml의 storage.gas_url 에 넣고 attach_ops.py 를 다시 실행한다.
 *
 * 시트 구조 (처음 저장될 때 자동 생성):
 *   responses : lesson_id | student | completed | started_at | updated_at | answers(JSON) | replays(JSON) | record(JSON)
 *   settings  : lesson_id | release | released_at
 * 학생 1명 × 차시 1개 = 행 1개 (같은 키가 오면 덮어쓴다). 이름·이메일은 받지 않는다.
 */
var TEACHER_KEY = "change-me";   // 교사 화면이 전체 응답을 읽을 때 쓰는 키. 학생 페이지에는 들어가지 않는다.

function doPost(e) {
  var body = JSON.parse(e.postData.contents || "{}");
  if (body.action === "save") return json_(save_(body.record));
  if (body.action === "settings") {
    if (body.key !== TEACHER_KEY) return json_({ ok: false, error: "forbidden" });
    return json_(setSettings_(body.lesson, body.settings || {}));
  }
  return json_({ ok: false, error: "unknown action" });
}

function doGet(e) {
  var p = e.parameter || {};
  if (p.action === "all") {
    if (p.key !== TEACHER_KEY) return json_({ ok: false, error: "forbidden", records: [] });
    return json_({ ok: true, records: records_(p.lesson) });
  }
  if (p.action === "class") {                      // 학생용: 공개된 경우에만, 집계만 (이름 없음)
    var s = settings_(p.lesson);
    if (!s.release) return json_({ release: false, agg: null });
    return json_({ release: true, agg: aggregate_(records_(p.lesson), p.lesson) });
  }
  if (p.action === "settings") return json_(settings_(p.lesson));
  return json_({ ok: true, service: "edu-lesson-ops" });
}

/* ---------- 시트 입출력 ---------- */
function sheet_(name, header) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name); sh.appendRow(header); sh.setFrozenRows(1);
    sh.getRange("A:B").setNumberFormat("@");   // 학생 번호 "007"이 숫자 7로 바뀌어 같은 학생이 두 줄이 되지 않게 글자로 둔다
  }
  return sh;
}
var RESP_HEADER = ["lesson_id", "student", "completed", "started_at", "updated_at", "answers", "replays", "record"];

function save_(rec) {
  if (!rec || !rec.lesson_id || !rec.student) return { ok: false, error: "bad record" };
  var lock = LockService.getScriptLock(); lock.waitLock(5000);
  try {
    var sh = sheet_("responses", RESP_HEADER);
    var data = sh.getDataRange().getValues();
    var row = -1;
    for (var i = 1; i < data.length; i++) if (data[i][0] == rec.lesson_id && String(data[i][1]) == String(rec.student)) { row = i + 1; break; }
    if (row > 0) { try { rec = merge_(JSON.parse(data[row - 1][7]), rec); } catch (err) { } }   // 덮어쓰지 않고 합친다
    var values = [rec.lesson_id, String(rec.student), !!rec.completed, rec.started_at || "", rec.updated_at || "", JSON.stringify(rec.answers || {}), JSON.stringify(rec.replays || {}), JSON.stringify(rec)];
    if (row < 0) sh.appendRow(values); else sh.getRange(row, 1, 1, values.length).setValues([values]);
    return { ok: true };
  } finally { lock.releaseLock(); }
}

/* 같은 학생이 페이지를 다시 열었거나 다른 기기에서 이어 보낸 기록을 합친다 — ops-store.js의 mergeRecords()와 같은 규칙.
 * 퀴즈는 먼저 낸 응답을 지키고, 다시 듣기는 장면별 큰 값, 완료·본 장면은 합친다. */
function merge_(a, b) {
  if (!a) return b; if (!b) return a;
  var out = {}, k;
  for (k in a) out[k] = a[k];
  for (k in b) out[k] = b[k];
  out.started_at = [a.started_at, b.started_at].filter(Boolean).sort()[0] || null;
  out.updated_at = [a.updated_at, b.updated_at].filter(Boolean).sort().pop() || null;
  out.completed = !!(a.completed || b.completed);
  out.finished_at = a.finished_at || b.finished_at || null;
  out.answers = {};
  Object.keys(b.answers || {}).forEach(function (q) { out.answers[q] = b.answers[q]; });
  Object.keys(a.answers || {}).forEach(function (q) {
    var x = a.answers[q], y = out.answers[q];
    if (!y) { out.answers[q] = x; return; }
    var first = (x.at || "") <= (y.at || "") ? x : y, later = first === x ? y : x, c = {};
    for (k in first) c[k] = first[k];
    c.attempts = Math.max(first.attempts || 1, later.attempts || 1, x.at === y.at ? 1 : 2);
    c.last_option = later.last_option || later.option;
    c.last_correct = later.last_correct != null ? later.last_correct : later.correct;
    out.answers[q] = c;
  });
  out.replays = {};
  Object.keys(a.replays || {}).forEach(function (id) { out.replays[id] = a.replays[id]; });
  Object.keys(b.replays || {}).forEach(function (id) { out.replays[id] = Math.max(out.replays[id] || 0, b.replays[id]); });
  var seen = {}; out.seen = [];
  (a.seen || []).concat(b.seen || []).forEach(function (s) { if (!seen[s]) { seen[s] = 1; out.seen.push(s); } });
  return out;
}

function records_(lesson) {
  var sh = sheet_("responses", RESP_HEADER);
  var data = sh.getDataRange().getValues(), out = [];
  for (var i = 1; i < data.length; i++) if (!lesson || data[i][0] == lesson) { try { out.push(JSON.parse(data[i][7])); } catch (err) { } }
  return out;
}

function settings_(lesson) {
  var sh = sheet_("settings", ["lesson_id", "release", "released_at"]);
  var data = sh.getDataRange().getValues();
  for (var i = 1; i < data.length; i++) if (data[i][0] == lesson) return { release: data[i][1] === true || data[i][1] === "TRUE", released_at: data[i][2] };
  return { release: false };
}
function setSettings_(lesson, s) {
  var sh = sheet_("settings", ["lesson_id", "release", "released_at"]);
  var data = sh.getDataRange().getValues(), row = -1;
  for (var i = 1; i < data.length; i++) if (data[i][0] == lesson) { row = i + 1; break; }
  var values = [lesson, !!s.release, s.released_at || new Date().toISOString()];
  if (row < 0) sh.appendRow(values); else sh.getRange(row, 1, 1, 3).setValues([values]);
  return { ok: true, release: !!s.release };
}

/* ---------- 집계: ops-store.js의 aggregate()와 같은 결과 모양 ---------- */
function meta_(lesson) {
  // 선택: "meta" 시트에 lesson_id | meta(JSON) 을 두면 보기 텍스트까지 돌려준다. 없으면 응답에서 보기 수를 추정한다.
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName("meta");
  if (!sh) return null;
  var data = sh.getDataRange().getValues();
  for (var i = 1; i < data.length; i++) if (data[i][0] == lesson) { try { return JSON.parse(data[i][1]); } catch (err) { } }
  return null;
}
function aggregate_(records, lesson) {
  var meta = meta_(lesson) || { scenes: [], quizzes: {} };
  var quizzes = {}, qids = Object.keys(meta.quizzes || {});
  if (!qids.length) { // meta 없음: 응답에 나온 퀴즈 id로 보기 수만 추정
    records.forEach(function (r) { Object.keys(r.answers || {}).forEach(function (q) { if (!meta.quizzes[q]) meta.quizzes[q] = { question: q, options: [], answer: null }; var o = r.answers[q].option; while (meta.quizzes[q].options.length < o) meta.quizzes[q].options.push(String(meta.quizzes[q].options.length + 1) + "번"); if (r.answers[q].correct) meta.quizzes[q].answer = o; }); });
    qids = Object.keys(meta.quizzes);
  }
  qids.forEach(function (qid) {
    var q = meta.quizzes[qid], counts = [], k; for (k = 0; k < q.options.length; k++) counts.push(0);
    var correct = 0, answered = 0, rts = [];
    records.forEach(function (r) { var a = r.answers && r.answers[qid]; if (!a) return; answered++; if (a.option >= 1 && a.option <= counts.length) counts[a.option - 1]++; if (a.correct) correct++; if (typeof a.rt_ms === "number") rts.push(a.rt_ms); });
    rts.sort(function (a, b) { return a - b; });
    quizzes[qid] = { question: q.question, options: q.options, answer: q.answer, answered: answered, correct: correct, rate: answered ? correct / answered : null, counts: counts, shares: counts.map(function (c) { return answered ? c / answered : 0; }), rt_median_ms: rts.length ? rts[Math.floor(rts.length / 2)] : null };
  });
  var replays = {};
  (meta.scenes || []).forEach(function (s) { replays[s.id] = 0; });
  records.forEach(function (r) { Object.keys(r.replays || {}).forEach(function (id) { replays[id] = (replays[id] || 0) + r.replays[id]; }); });
  return { students: records.length, completed: records.filter(function (r) { return r.completed; }).length, quizzes: quizzes, replays: replays };
}

function json_(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }
