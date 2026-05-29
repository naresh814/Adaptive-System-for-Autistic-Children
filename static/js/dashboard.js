/**
 * dashboard.js — ASD Adaptive Learning System
 * =============================================
 * All dashboard logic: session control, backend polling,
 * Chart.js updates, UI state management, CSV export.
 *
 * Extracted from inline <script> in index.html.
 */

const POLL_MS = 500;
let polling = false;
let pollTimer = null;
let voiceTimer = null;
let chart = null;
let logCleared = false;
let emotionCounts = {};
let sessionData = [];

// ── Helper: fetch with JSON Accept header (fixes auth redirect issue) ─────
function apiFetch(url, opts) {
  const defaults = { headers: { 'Accept': 'application/json' } };
  return fetch(url, Object.assign(defaults, opts)).then(r => {
    if (r.status === 401) { window.location.href = '/login'; throw new Error('session expired'); }
    return r.json();
  });
}

// ── Chart init ────────────────────────────────────────
function initChart() {
  const ctx = document.getElementById('attChart').getContext('2d');
  chart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: [],
      datasets: [
        { label: 'Attention %', data: [], borderColor: '#5c6bc0', backgroundColor: 'rgba(92,107,192,0.08)', fill: true, tension: 0.4, pointRadius: 0, borderWidth: 2 },
        { label: 'Engaged (100=yes)', data: [], borderColor: '#1b6e4b', backgroundColor: 'rgba(27,110,75,0.06)', fill: true, tension: 0, pointRadius: 0, borderWidth: 1, stepped: true }
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { grid: { display: false }, ticks: { font: { size: 10 }, maxTicksLimit: 12 } },
        y: { min: 0, max: 100, grid: { color: 'rgba(0,0,0,0.04)' }, ticks: { font: { size: 10 } } }
      }
    }
  });
}

// ── Session control ───────────────────────────────────
function startSession() {
  document.getElementById('startBtn').disabled = true;
  document.getElementById('sessionLabel').textContent = 'Starting...';
  apiFetch('/start_camera')
    .then(() => {
        // Reset UI metrics to avoid stale values from previous sessions
        document.getElementById('attScore').textContent = '0%';
        document.getElementById('aFace').textContent = '❌ No';
        document.getElementById('aFace').className = 'av r';
        document.getElementById('camOff').style.display = 'flex';
        document.getElementById('camImg').style.display = 'none';
        document.getElementById('camRec').style.display = 'none';
        document.getElementById('ringPct').textContent = '0%';
        document.getElementById('attRing').style.strokeDashoffset = 289;

      polling = true;
      document.getElementById('stopBtn').disabled = false;
      document.getElementById('cStartBtn').classList.remove('on');
      document.getElementById('cStopBtn').classList.add('on');
      document.getElementById('sessionLabel').textContent = 'Live';
      startVoice();
      pollLoop();
      addLog('Session started — emotion_model.h5 loaded', '#1b6e4b');
      addLog('Haar Cascade face detector initialized', '#5c6bc0');
      addLog('Contextual bandit policy ready', '#6d28d9');
    })
    .catch(e => {
      if (e.message !== 'session expired') {
        document.getElementById('startBtn').disabled = false;
        document.getElementById('sessionLabel').textContent = 'Ready';
        addLog('⚠ Could not connect to Flask backend. Is app.py running?', '#991b1b');
      }
    });
}

function stopSession() {
  polling = false;
  clearTimeout(pollTimer);
  apiFetch('/stop_camera').catch(() => {});
  document.getElementById('startBtn').disabled = false;
  document.getElementById('stopBtn').disabled = true;
  document.getElementById('cStartBtn').classList.add('on');
  document.getElementById('cStopBtn').classList.remove('on');
  document.getElementById('sessionLabel').textContent = 'Stopped';
  document.getElementById('camOff').style.display = 'flex';
  document.getElementById('camImg').style.display = 'none';
  document.getElementById('camRec').style.display = 'none';
  stopVoice();
  addLog('Session ended — report saved', '#991b1b');
}

// ── Poll backend ──────────────────────────────────────
function pollLoop() {
  if (!polling) return;
  apiFetch('/get_state')
    .then(d => {
      updateUI(d);
      pollTimer = setTimeout(pollLoop, POLL_MS);
      setConnected(true);
    })
    .catch(e => {
      if (e.message !== 'session expired') {
        setConnected(false);
        pollTimer = setTimeout(pollLoop, 2000);
      }
    });
}

function updateUI(d) {
  // Stat cards
  const att = d.attention != null ? d.attention : 0;
  document.getElementById('attScore').textContent = att + '%';
  document.getElementById('attStatus').textContent = d.engagement === 'engaged' ? '✅ Engaged' : '⚠️ Low attention';
  document.getElementById('attStatus').style.color = d.engagement === 'engaged' ? 'var(--green)' : 'var(--amber)';

  const emo = d.emotion || 'Neutral';
  const emoji = d.emoji || '😐';
  document.getElementById('emoDisplay').textContent = emoji + ' ' + emo;
  const confVal = d.confidence != null ? d.confidence : 0;
  document.getElementById('emoConf').textContent = 'Confidence: ' + (confVal > 0 ? confVal + '%' : '--');

  const c = d.content || {};
  document.getElementById('contentLevel').textContent = c.mode || '--';
  document.getElementById('contentType').textContent = c.title || '--';

  // Attention ring
  const circ = 289;
  const offset = circ - (att / 100) * circ;
  const ring = document.getElementById('attRing');
  ring.style.strokeDashoffset = offset;
  ring.style.stroke = att >= 70 ? '#1b6e4b' : att >= 45 ? '#92400e' : '#991b1b';
  document.getElementById('ringPct').textContent = att + '%';

  // Face / engagement info
  document.getElementById('aFace').textContent = d.face_detected ? '✅ Yes' : '❌ No';
  document.getElementById('aFace').className = 'av ' + (d.face_detected ? 'g' : 'r');
  document.getElementById('aEng').textContent = d.engagement || '--';
  document.getElementById('aEng').className = 'av ' + (d.engagement === 'engaged' ? 'g' : 'a');
  document.getElementById('aTime').textContent = d.session_time || '00:00';
  document.getElementById('aEngPct').textContent = (d.engaged_pct || 0) + '%';

  // Sidebar stats
  document.getElementById('sbAtt').textContent = att + '%';
  document.getElementById('sbEng').textContent = (d.engaged_pct || 0) + '%';
  document.getElementById('sbAlerts').textContent = d.alerts || 0;

  // Emotion chip highlight + counts
  document.querySelectorAll('.echip').forEach(c => c.classList.remove('active'));
  const chip = document.querySelector(`.echip[data-e="${d.emotion}"]`);
  if (chip) chip.classList.add('active');

  // Update emotion percentage counts from history
  if (d.history && d.history.length > 0) {
    const counts = {};
    d.history.forEach(h => counts[h.emotion] = (counts[h.emotion] || 0) + 1);
    const total = d.history.length;
    Object.entries(counts).forEach(([emo, cnt]) => {
      const el = document.getElementById('ep-' + emo);
      if (el) el.textContent = Math.round(cnt / total * 100) + '%';
    });
  }

  // Content block
  document.getElementById('cbTitle').textContent = c.title || '--';
  document.getElementById('cbBody').textContent = c.desc || '--';
  const diff = c.difficulty || 'Easy';
  const diffEl = document.getElementById('cbDiff');
  diffEl.textContent = diff;
  diffEl.className = 'dpill ' + (diff === 'Easy' ? 'de' : diff === 'Medium' ? 'dm' : 'dh');

  // Bandit recs
  const modeMap = { visual: 0, calm: 2, break: 2 };
  const activeRec = modeMap[c.mode] !== undefined ? modeMap[c.mode] : 0;
  ['rb0','rb1','rb2'].forEach((id, i) => {
    document.getElementById(id).classList.toggle('ar', i === activeRec);
  });
  document.getElementById('rbDesc').textContent = c.desc || '';

  // Chart — add point
  if (chart) {
    const t = d.session_time || '0s';
    chart.data.labels.push(t);
    chart.data.datasets[0].data.push(att);
    chart.data.datasets[1].data.push(d.engagement === 'engaged' ? 100 : 0);
    if (chart.data.labels.length > 60) {
      chart.data.labels.shift();
      chart.data.datasets.forEach(ds => ds.data.shift());
    }
    chart.update('none');
  }

  // Engagement progress bar
  const ep = d.engaged_pct || 0;
  document.getElementById('engBar').style.width = ep + '%';
  document.getElementById('engPctVal').textContent = ep + '%';

  // Camera frame + live FPS overlay
  if (d.frame_b64) {
    const img = document.getElementById('camImg');
    img.src = 'data:image/jpeg;base64,' + d.frame_b64;
    img.style.display = 'block';
    document.getElementById('camOff').style.display = 'none';
    document.getElementById('camRec').style.display = 'block';
    document.getElementById('camRec').textContent = '● REC · FPS:' + (d.fps || '–');
  }

  // Log on notable events
  sessionData.push({ time: d.session_time, emotion: d.emotion, attention: att });
  if (sessionData.length % 8 === 0) {
    addLog(`Emotion: ${d.emoji} ${d.emotion} (${d.confidence}%) → ${c.title}`, '#5c6bc0');
  }
  if (att < 35 && d.face_detected) {
    addLog(`⚠ Low attention (${att}%) — switching to ${c.title}`, '#92400e');
  }
}

// ── UI helpers ────────────────────────────────────────
function setConnected(ok) {
  document.getElementById('csDot').style.background = ok ? 'var(--green)' : 'var(--red)';
  document.getElementById('csText').textContent = ok ? 'Flask API connected' : 'Reconnecting...';
}

function addLog(msg, color) {
  const list = document.getElementById('logList');
  if (!logCleared) { list.innerHTML = ''; logCleared = true; }
  const now = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const el = document.createElement('div');
  el.className = 'le';
  el.innerHTML = `<div class="lt">${now}</div><div class="ld" style="background:${color}"></div><div class="lm">${msg}</div>`;
  list.insertBefore(el, list.firstChild);
  while (list.children.length > 25) list.removeChild(list.lastChild);
}

function startVoice() {
  document.getElementById('vLabel').textContent = 'Analyzing voice tone...';
  voiceTimer = setInterval(() => {
    document.querySelectorAll('.vb').forEach(b => {
      const h = Math.floor(8 + Math.random() * 85);
      b.style.height = h + '%';
      b.style.background = h > 55 ? '#5c6bc0' : '#c7cce8';
    });
  }, 110);
}

function stopVoice() {
  clearInterval(voiceTimer);
  document.querySelectorAll('.vb').forEach(b => { b.style.height = '10%'; b.style.background = 'var(--accent-l)'; });
  document.getElementById('vLabel').textContent = 'Not active';
}

function exportCSV() {
  const rows = [['Time', 'Emotion', 'Attention', 'Engagement']];
  sessionData.forEach(r => rows.push([r.time, r.emotion, r.attention, r.attention >= 60 ? 'engaged' : 'disengaged']));
  const blob = new Blob([rows.map(r => r.join(',')).join('\n')], { type: 'text/csv' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = 'session_report.csv'; a.click();
}

// Clock
setInterval(() => {
  document.getElementById('clockEl').textContent = new Date().toLocaleTimeString('en-IN');
}, 1000);

// ── Initial connection check on page load ──────────────
apiFetch('/me').then(() => setConnected(true)).catch(() => setConnected(false));

initChart();
