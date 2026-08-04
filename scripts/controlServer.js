const express = require('express');
const http = require('http');
const socketio = require('socket.io');
const bodyParser = require('body-parser');
const path = require('path');
const fs = require('fs');

const { OrderFiller } = require('./orderFiller');

const app = express();
app.use(bodyParser.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

const server = http.createServer(app);
const io = socketio(server, { cors: { origin: 'http://localhost:*' } });

const logsDir = path.join(__dirname, '..', 'logs');
if (!fs.existsSync(logsDir)) fs.mkdirSync(logsDir, { recursive: true });

const lastInventoryFile = path.join(logsDir, 'last_inventory.json');

const of = new OrderFiller();
const LOG_BUFFER_SIZE = 2000;
const logBuffer = [];

function pushLog(level, msg) {
  const ts = new Date().toISOString();
  const line = `${ts} [${level}] ${msg}`;
  logBuffer.push(line);
  if (logBuffer.length > LOG_BUFFER_SIZE) logBuffer.shift();
  try { fs.appendFileSync(path.join(logsDir, 'bot.log'), line + '\n'); } catch (e) { console.error('Failed to write log', e); }
  io.emit('log', { level, msg, ts });
}

// Subscribe to OrderFiller events
of.on('log', (lvl, msg) => pushLog(lvl, msg));
of.on('serverLog', (msg) => { const ts = new Date().toISOString(); io.emit('serverLog', { msg, ts }); });
of.on('status', (s) => io.emit('status', s));
of.on('inventory', (inv) => {
  try { fs.writeFileSync(lastInventoryFile, JSON.stringify(inv, null, 2)); } catch (e) { console.error('Failed to save inventory', e); }
  io.emit('inventory', inv);
});
of.on('error', (err) => pushLog('error', err && err.message ? err.message : String(err)));

// Socket.io client connect
io.on('connection', (socket) => {
  console.log('UI client connected');
  socket.emit('initial', { status: 'ok' });
  socket.on('cmd', async (data) => {
    const { cmd, args } = data || {};
    try {
      switch (cmd) {
        case 'start': of.runLoop(args && args.iterations ? args.iterations : 0); socket.emit('cmdResult', { ok: true }); break;
        case 'pause': of.pause(); socket.emit('cmdResult', { ok: true }); break;
        case 'resume': of.resume(); socket.emit('cmdResult', { ok: true }); break;
        case 'stop': of.stop(); socket.emit('cmdResult', { ok: true }); break;
        case 'trash': await of.trashFill(); socket.emit('cmdResult', { ok: true }); break;
        case 'drop': await of.dropInventory(); socket.emit('cmdResult', { ok: true }); break;
        case 'scan': await of.scanInventory(); socket.emit('cmdResult', { ok: true }); break;
        case 'sendChat': if (!args || !args.message) socket.emit('cmdResult', { ok: false, error: 'message required' }); else { await of.sendChat(args.message); socket.emit('cmdResult', { ok: true }); } break;
        default: socket.emit('cmdResult', { ok: false, error: 'unknown cmd' });
      }
    } catch (e) {
      pushLog('error', `cmd:${cmd} failed: ${e.message}`);
      socket.emit('cmdResult', { ok: false, error: e.message });
    }
  });
});

// REST endpoints
app.post('/api/cmd', async (req, res) => {
  const { cmd, args } = req.body || {};
  try {
    switch (cmd) {
      case 'start': of.runLoop(args && args.iterations ? args.iterations : 0); break;
      case 'pause': of.pause(); break;
      case 'resume': of.resume(); break;
      case 'stop': of.stop(); break;
      case 'trash': await of.trashFill(); break;
      case 'drop': await of.dropInventory(); break;
      case 'scan': await of.scanInventory(); break;
      case 'sendChat':
        if (!args || !args.message) return res.status(400).json({ error: 'message required' });
        await of.sendChat(args.message);
        break;
      default: return res.status(400).json({ error: 'unknown cmd' });
    }
    return res.json({ ok: true });
  } catch (e) {
    pushLog('error', `cmd:${cmd} failed: ${e.message}`);
    return res.status(500).json({ error: e.message });
  }
});

app.get('/api/logs', (req, res) => {
  const tail = parseInt(req.query.tail || '200', 10);
  const last = logBuffer.slice(-tail);
  res.json({ logs: last });
});

app.get('/api/inventory', (req, res) => {
  if (fs.existsSync(lastInventoryFile)) {
    try { return res.json({ inventory: JSON.parse(fs.readFileSync(lastInventoryFile, 'utf8')) }); } catch (e) { return res.json({ inventory: null }); }
  }
  return res.json({ inventory: null });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '127.0.0.1', () => console.log(`Control server listening on http://localhost:${PORT}`));

module.exports = { app, server };
