
const API_BASE = "http://localhost:8000";
let tickInterval = null;

function $(id) { return document.getElementById(id); }
function show(el) { el.style.display = ""; }
function hide(el) { el.style.display = "none"; }

function fmt(seconds) {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2,"0")}:${String(sec).padStart(2,"0")}`;
  return `${String(m).padStart(2,"0")}:${String(sec).padStart(2,"0")}`;
}

function computeRemaining(session, nowMs) {
  const startMs = new Date(session.start_time + "Z").getTime();
  const referenceNow = session.status === "paused" && session.paused_at ? new Date(session.paused_at + "Z").getTime() : nowMs;
  const elapsed = (referenceNow - startMs) / 1000 - (session.paused_total_seconds ?? 0);
  return Math.max(0, session.planned_duration_minutes * 60 - elapsed);
}

// ── Student ID helpers ────────────────────────────────────────────────────────
async function getStoredStudentId() {
  const { focusflow_student_id } = await chrome.storage.local.get("focusflow_student_id");
  return focusflow_student_id ?? null;
}

async function saveStudentId(id) {
  await chrome.storage.local.set({ focusflow_student_id: id });
}

// ── Views ─────────────────────────────────────────────────────────────────────
function hideAll() {
  ["loginView","studentIdView","examView","sessionView"].forEach(id => hide($(id)));
}

function showLoginView() { hideAll(); show($("loginView")); }

function showStudentIdView() {
  hideAll();
  show($("studentIdView"));
  $("studentIdInput").focus();
}

function showExamView(examData, studentId) {
  hideAll();
  show($("examView"));

  $("studentChipId").textContent = studentId ?? "Unknown";

  let remaining = examData.remaining_seconds ?? 0;
  const startTs = Date.now();
  if (tickInterval) clearInterval(tickInterval);

  function tick() {
    const elapsed = (Date.now() - startTs) / 1000;
    const current = Math.max(0, remaining - elapsed);
    $("examTime").textContent = fmt(current);
    const CIRC = 2 * Math.PI * 44;
    const total = (examData.duration_minutes ?? 1) * 60;
    const progress = total > 0 ? (total - current) / total : 0;
    $("examArc").style.strokeDashoffset = CIRC * (1 - progress);
  }
  tick();
  tickInterval = setInterval(tick, 1000);

  const ul = $("examAllowedList");
  ul.innerHTML = "";
  (examData.allowed_domains ?? []).forEach(d => {
    const li = document.createElement("li");
    li.textContent = d;
    ul.appendChild(li);
  });
}

function showSessionView(state) {
  hideAll();
  show($("sessionView"));

  if (state?.sessionActive && state.activeSession) {
    show($("activeBlock")); hide($("idleBlock"));
    if (tickInterval) clearInterval(tickInterval);
    function tick() { $("popupTime").textContent = fmt(computeRemaining(state.activeSession, Date.now())); }
    tick();
    tickInterval = setInterval(tick, 1000);

    const ul = $("allowlistItems");
    ul.innerHTML = "";
    (state.allowedDomains ?? []).forEach(domain => {
      const li = document.createElement("li");
      li.textContent = domain;
      ul.appendChild(li);
    });
  } else {
    hide($("activeBlock")); show($("idleBlock"));
    if (tickInterval) clearInterval(tickInterval);
  }
}

// ── Login ─────────────────────────────────────────────────────────────────────
async function login(password) {
  const res = await fetch(`${API_BASE}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  if (!res.ok) { const body = await res.json().catch(() => ({})); throw new Error(body.detail ?? "Login failed"); }
  const { access_token } = await res.json();
  await chrome.storage.local.set({ token: access_token });
  await chrome.runtime.sendMessage({ type: "SET_TOKEN", token: access_token });
}

// ── Init ──────────────────────────────────────────────────────────────────────
async function init() {
  const { token } = await chrome.storage.local.get("token");
  const state = await chrome.runtime.sendMessage({ type: "CHECK_SESSION" });

  if (state?.examActive && state.examData) {
    const studentId = await getStoredStudentId();
    if (!studentId) {
      showStudentIdView();   // ask student to identify themselves
    } else {
      showExamView(state.examData, studentId);
    }
    return;
  }

  if (!token) { showLoginView(); return; }
  showSessionView(state);
}

// ── Events ────────────────────────────────────────────────────────────────────

// Login
$("loginBtn").addEventListener("click", async () => {
  const password = $("passwordInput").value.trim();
  if (!password) return;
  $("loginBtn").disabled = true; $("loginBtn").textContent = "Logging in…";
  hide($("loginError"));
  try {
    await login(password);
    const state = await chrome.runtime.sendMessage({ type: "CHECK_SESSION" });
    showSessionView(state);
  } catch (err) {
    $("loginError").textContent = err.message; show($("loginError"));
  } finally {
    $("loginBtn").disabled = false; $("loginBtn").textContent = "Log in";
  }
});
$("passwordInput").addEventListener("keydown", e => { if (e.key === "Enter") $("loginBtn").click(); });

// Student ID submit
$("studentIdBtn").addEventListener("click", async () => {
  const rawId = $("studentIdInput").value.trim();
  if (!rawId) { $("studentIdError").textContent = "Enter your student ID."; show($("studentIdError")); return; }
  if (!/^\d{6,12}$/.test(rawId)) { $("studentIdError").textContent = "ID should be 6–12 digits."; show($("studentIdError")); return; }

  $("studentIdBtn").disabled = true; $("studentIdBtn").textContent = "Joining…";
  await saveStudentId(rawId);

  // Tell the background about the student ID so violations include it
  await chrome.runtime.sendMessage({ type: "SET_STUDENT_ID", studentId: rawId });

  const state = await chrome.runtime.sendMessage({ type: "CHECK_SESSION" });
  if (state?.examActive && state.examData) {
    showExamView(state.examData, rawId);
  }
  $("studentIdBtn").disabled = false; $("studentIdBtn").textContent = "Join exam";
});
$("studentIdInput").addEventListener("keydown", e => { if (e.key === "Enter") $("studentIdBtn").click(); });

// Logout
$("logoutBtn").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "LOGOUT" });
  if (tickInterval) clearInterval(tickInterval);
  showLoginView();
});

// Re-init when popup reopens
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    chrome.runtime.sendMessage({ type: "FORCE_POLL" }).then(() => init());
  }
});

init();
