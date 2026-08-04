// public/client.js
(() => {
  const socket = io();
  const logEl = document.getElementById('log');
  const serverLogsEl = document.getElementById('serverLogs');
  const invEl = document.getElementById('inventory');
  const startBtn = document.getElementById('start');
  const pauseBtn = document.getElementById('pause');
  const resumeBtn = document.getElementById('resume');
  const stopBtn = document.getElementById('stop');
  const trashBtn = document.getElementById('trash');
  const dropBtn = document.getElementById('drop');
  const scanBtn = document.getElementById('scan');
  const cmdInput = document.getElementById('cmdInput');
  const sendCmdBtn = document.getElementById('sendCmd');
  const chatInput = document.getElementById('chatInput');
  const sendChatBtn = document.getElementById('sendChat');

  function appendLog(el, text, cls) {
    const d = document.createElement('div');
    if (cls) d.className = cls;
    d.textContent = text;
    el.appendChild(d);
    el.scrollTop = el.scrollHeight;
  }

  socket.on('connect', () => appendLog(logEl, '[UI] connected', 'userLog'));
  socket.on('log', (obj) => appendLog(logEl, `${obj.ts} [${obj.level}] ${obj.msg}`, 'userLog'));
  socket.on('serverLog', (obj) => appendLog(serverLogsEl, `${obj.ts} ${obj.msg}`, 'serverLog'));
  socket.on('status', (s) => appendLog(logEl, `[status] ${s}`, 'userLog'));
  socket.on('inventory', (inv) => {
    invEl.innerHTML = '';
    if (!inv || !inv.length) { invEl.textContent = 'Empty or no inventory scanned.'; return; }
    const tbl = document.createElement('div');
    inv.forEach(slot => {
      const p = document.createElement('div');
      p.textContent = `r${slot.r} c${slot.c}: ${slot.text || '<empty>'}`;
      tbl.appendChild(p);
    });
    invEl.appendChild(tbl);
  });

  function sendCmd(cmd, args) {
    socket.emit('cmd', { cmd, args });
  }

  startBtn.onclick = () => sendCmd('start', { iterations: 0 });
  pauseBtn.onclick = () => sendCmd('pause');
  resumeBtn.onclick = () => sendCmd('resume');
  stopBtn.onclick = () => sendCmd('stop');
  trashBtn.onclick = () => sendCmd('trash');
  dropBtn.onclick = () => sendCmd('drop');
  scanBtn.onclick = () => sendCmd('scan');

  sendCmdBtn.onclick = () => {
    const v = cmdInput.value.trim();
    if (!v) return;
    if (v.startsWith('/trash')) sendCmd('trash');
    else if (v.startsWith('/scan')) sendCmd('scan');
    else if (v.startsWith('/drop')) sendCmd('drop');
    else if (v.startsWith('/start')) sendCmd('start', { iterations: 0 });
    else if (v.startsWith('/stop')) sendCmd('stop');
    else if (v.startsWith('/msg ')) {
      const msg = v.slice(5);
      sendCmd('sendChat', { message: msg });
    } else {
      appendLog(logEl, '[UI] unknown command. Use /trash, /scan, /drop, /msg text', 'userLog');
    }
    cmdInput.value = '';
  };

  sendChatBtn.onclick = () => {
    const m = chatInput.value.trim();
    if (!m) return;
    if (m.length > 400) { appendLog(logEl, '[WARN] Message too long', 'userLog'); return; }
    if (!confirm('Send this exact text to the game? Do NOT paste logs or secrets.')) return;
    sendCmd('sendChat', { message: m });
    chatInput.value = '';
  };

  // Fetch initial logs
  fetch('/api/logs?tail=200').then(r => r.json()).then(j => {
    (j.logs || []).forEach(l => appendLog(logEl, l, 'userLog'));
  }).catch(()=>{});
})();
