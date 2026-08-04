/*
Refactored OrderFiller module with control API + events.
Exports: OrderFiller (EventEmitter)

Events emitted:
  'log' - (level, msg) general runtime logs (only for the local control UI; never sent to game server)
  'status' - status updates like 'paused','running','idle'
  'inventory' - object describing scanned inventory
  'serverLog' - diagnostic logs related to game/server connection (not sent to in-game chat)
  'error' - error objects

Usage from control server:
  const { OrderFiller } = require('./orderFiller');
  const of = new OrderFiller();
  of.on('log', (lvl,msg)=>console.log(lvl,msg));
  await of.calibrateInteractively();
  of.runLoop();
  of.pause(); of.resume(); of.trashFill(); of.scanInventory();

Note: This file replaces the previous CLI-only script and keeps backward-compatible CLI behavior.
*/

const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const screenshot = require('screenshot-desktop');
const Jimp = require('jimp');
const pixelmatch = require('pixelmatch');
const { createWorker } = require('tesseract.js');
const robot = require('robotjs');
const prompt = require('prompt-sync')({ sigint: true });

const TEMPLATES_DIR = path.join(__dirname, '..', 'templates');
const CALIB_FILE = path.join(TEMPLATES_DIR, 'calibration.json');
if (!fs.existsSync(TEMPLATES_DIR)) fs.mkdirSync(TEMPLATES_DIR, { recursive: true });

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function takeScreenshot() {
  const img = await screenshot({ format: 'png' });
  return await Jimp.read(img);
}

async function saveTemplate(name, image) {
  const out = path.join(TEMPLATES_DIR, name + '.png');
  await image.writeAsync(out);
  return out;
}

async function cropFromScreen(x, y, w, h) {
  const img = await takeScreenshot();
  return img.clone().crop(x, y, w, h);
}

function getMousePos() { const p = robot.getMousePos(); return { x: p.x, y: p.y }; }

async function ocrImage(jimpImage, options = {}) {
  const worker = createWorker({ logger: () => {} });
  await worker.load();
  await worker.loadLanguage('eng');
  await worker.initialize('eng');
  const buffer = await jimpImage.getBufferAsync(Jimp.MIME_PNG);
  const { data: { text } } = await worker.recognize(buffer);
  await worker.terminate();
  return text.trim();
}

function parsePrice(text) {
  if (!text) return null;
  const m = text.replace(/,/g, '').match(/(\d+)/);
  if (m) return parseInt(m[1], 10);
  return null;
}

async function matchTemplateOnImage(screenImg, tplImg) {
  // screenImg and tplImg are Jimp images
  const sw = screenImg.bitmap.width, sh = screenImg.bitmap.height;
  const tw = tplImg.bitmap.width, th = tplImg.bitmap.height;
  let best = null;
  // coarse sliding window
  for (let y = 0; y <= sh - th; y += Math.max(1, Math.floor(th / 6))) {
    for (let x = 0; x <= sw - tw; x += Math.max(1, Math.floor(tw / 6))) {
      const crop = screenImg.clone().crop(x, y, tw, th).grayscale();
      const tpl = tplImg.clone().grayscale();
      const diffImg = new Jimp(tw, th);
      const diff = pixelmatch(tpl.bitmap.data, crop.bitmap.data, diffImg.bitmap.data, tw, th, { threshold: 0.14 });
      const score = 1 - diff / (tw * th);
      if (!best || score > best.score) best = { x, y, w: tw, h: th, score };
    }
  }
  return best;
}

class OrderFiller extends EventEmitter {
  constructor() {
    super();
    this.running = false;
    this.paused = false;
    this._stopRequested = false;
    this._currentIteration = 0;
    this._iterationDelay = 1000;
    this._fillHotkey = 'f'; // configurable
    this._maxRetries = 3;
    this._backoffBase = 1000;
  }

  _log(level, msg) { this.emit('log', level, msg); }
  _status(s) { this.emit('status', s); }
  _serverLog(msg) { this.emit('serverLog', msg); }

  async calibrateInteractively() {
    this._log('info', 'Starting interactive calibration');
    prompt('Open the game and press Enter when ready to capture the Sort button. Hover over the Sort icon and press Enter.');
    const sortPos = getMousePos();
    prompt('Open Orders screen. Hover over TOP-LEFT of orders list and press Enter.');
    const tl = getMousePos();
    prompt('Now hover over BOTTOM-RIGHT of orders list and press Enter.');
    const br = getMousePos();
    const ordersBox = { left: Math.min(tl.x, br.x), top: Math.min(tl.y, br.y), width: Math.abs(br.x - tl.x), height: Math.abs(br.y - tl.y) };

    prompt('Show a bone order and hover bone icon then press Enter');
    const b = getMousePos();
    const boneImg = await cropFromScreen(b.x - 24, b.y - 24, 48, 48);
    await saveTemplate('bone_icon', boneImg);

    prompt('Hover bonemeal/bone block icon then Enter');
    const e = getMousePos();
    const exImg = await cropFromScreen(e.x - 24, e.y - 24, 48, 48);
    await saveTemplate('exclude_icon', exImg);

    prompt('Open buy chest UI and hover 36-stack then Enter');
    const s = getMousePos();
    const stackImg = await cropFromScreen(s.x - 30, s.y - 12, 60, 24);
    await saveTemplate('stack_36', stackImg);

    prompt('Show confirm dialog with green pane and hover it then Enter');
    const g = getMousePos();
    const gImg = await cropFromScreen(g.x - 20, g.y - 20, 40, 40);
    await saveTemplate('confirm_green', gImg);

    const calib = { sort_center: sortPos, orders_box: ordersBox };
    fs.writeFileSync(CALIB_FILE, JSON.stringify(calib, null, 2));
    this._log('info', 'Calibration saved');
  }

  async _loadTemplate(name) {
    const p = path.join(TEMPLATES_DIR, name + '.png');
    if (!fs.existsSync(p)) return null;
    return await Jimp.read(p);
  }

  async buyBonesStack36() {
    try {
      const boneTpl = await this._loadTemplate('bone_icon');
      if (!boneTpl) { this._log('error', 'Missing bone template'); return false; }
      const screen = await takeScreenshot();
      const match = await matchTemplateOnImage(screen, boneTpl);
      if (!match || match.score < 0.8) { this._log('warn', 'Bone icon not found'); return false; }
      await this._clickCenter(match);
      await sleep(300);
      const stackTpl = await this._loadTemplate('stack_36');
      if (!stackTpl) { this._log('error', 'Missing stack_36 template'); return false; }
      // wait for UI
      for (let i = 0; i < 6; i++) {
        const sScreen = await takeScreenshot();
        const sMatch = await matchTemplateOnImage(sScreen, stackTpl);
        if (sMatch && sMatch.score >= 0.8) {
          await this._clickCenter(sMatch);
          robot.keyTap('enter');
          this._log('info', 'Bought 36-stack chest');
          return true;
        }
        await sleep(400);
      }
      this._log('warn', '36 stack not detected');
      return false;
    } catch (e) { this._log('error', 'buyBones error: ' + e.message); this.emit('error', e); return false; }
  }

  async _clickCenter(match) { await this._clickAt(match.x + Math.floor(match.w / 2), match.y + Math.floor(match.h / 2)); }
  async _clickAt(x, y) { robot.moveMouseSmooth(x, y); robot.mouseClick(); await sleep(120); }

  async clickSortButton() {
    if (!fs.existsSync(CALIB_FILE)) { this._log('error', 'Calibration missing'); return false; }
    const calib = JSON.parse(fs.readFileSync(CALIB_FILE));
    const { sort_center } = calib;
    await this._clickAt(sort_center.x, sort_center.y);
    this._log('info', 'Clicked sort button');
    return true;
  }

  async scanOrdersForBestBone() {
    if (!fs.existsSync(CALIB_FILE)) { this._log('error', 'Calibration missing'); return null; }
    const calib = JSON.parse(fs.readFileSync(CALIB_FILE));
    const box = calib.orders_box;
    const screen = await takeScreenshot();
    // split into rows
    const rows = 6;
    const rowHeight = Math.floor(box.height / rows);
    let best = null;
    for (let i = 0; i < rows; i++) {
      const rTop = box.top + i * rowHeight;
      const nameImg = screen.clone().crop(box.left + Math.floor(0.05 * box.width), rTop + Math.floor(0.1 * rowHeight), Math.floor(0.4 * box.width), Math.floor(0.6 * rowHeight));
      const priceImg = screen.clone().crop(box.left + Math.floor(0.65 * box.width), rTop + Math.floor(0.1 * rowHeight), Math.floor(0.25 * box.width), Math.floor(0.6 * rowHeight));
      const [nameText, priceText] = await Promise.all([ocrImage(nameImg), ocrImage(priceImg)]);
      const priceNum = parsePrice(priceText);
      const lower = nameText.toLowerCase();
      if (lower.includes('bone block') || lower.includes('bonemeal')) continue;
      if (lower.includes('bone') && priceNum) {
        if (!best || priceNum > best.price) best = { row: i, name: nameText, price: priceNum, click: { x: box.left + Math.floor(0.2 * box.width), y: rTop + Math.floor(0.35 * rowHeight) } };
      }
    }
    this._log('info', best ? `Best bone order: ${best.name} @ ${best.price}` : 'No suitable bone order found');
    return best;
  }

  async clickOrderAndFill(best) {
    if (!best) { this._log('warn', 'No order to fill'); return false; }
    await this._clickAt(best.click.x, best.click.y);
    await sleep(300);
    robot.keyTap(this._fillHotkey);
    await sleep(600);
    const ctpl = await this._loadTemplate('confirm_green');
    if (!ctpl) { this._log('error', 'Missing confirm template'); return false; }
    const screen = await takeScreenshot();
    const m = await matchTemplateOnImage(screen, ctpl);
    if (m && m.score >= 0.8) { await this._clickCenter(m); this._log('info', 'Confirmed fill'); return true; }
    this._log('warn', 'Confirm pad not found');
    return false;
  }

  async dropInventory() {
    // This is an environment/game-specific action. Prototype: press a hotkey sequence to drop all (user must configure)
    // WARNING: do not send logs or sensitive data into game chat
    robot.keyTap('g', ['control']); // placeholder - configure as needed
    this._log('info', 'Drop inventory triggered (placeholder hotkey Ctrl+G). Update method to actual drop actions.');
  }

  async trashFill() {
    // Opens GUI and clicks fill button, then ESC
    // Implementation depends on UI. We'll try to detect 'confirm_green' and press fill hotkey
    this._log('info', 'Attempting /trash auto-fill');
    // Assume the relevant GUI is open. Press fill
    robot.keyTap(this._fillHotkey);
    await sleep(500);
    // press ESC
    robot.keyTap('escape');
    this._log('info', '/trash auto-fill done');
  }

  async scanInventory() {
    // Inventory scanning is game-specific; prototype: capture a region (user must calibrate inventory box)
    // If calibration provides inventory box it could be used; for now, ask user to hover top-left and bottom-right
    this._log('info', 'Starting interactive inventory scan calibration (will ask for two points)');
    prompt('Open your inventory UI and hover TOP-LEFT of inventory area then Enter.');
    const tl = getMousePos();
    prompt('Now hover BOTTOM-RIGHT of inventory area then Enter.');
    const br = getMousePos();
    const box = { left: Math.min(tl.x, br.x), top: Math.min(tl.y, br.y), width: Math.abs(br.x - tl.x), height: Math.abs(br.y - tl.y) };
    const screen = await takeScreenshot();
    const slotW = Math.floor(box.width / 9);
    const slotH = Math.floor(box.height / 4);
    const items = [];
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 9; c++) {
        const sx = box.left + c * slotW + Math.floor(slotW * 0.15);
        const sy = box.top + r * slotH + Math.floor(slotH * 0.15);
        const sw = Math.floor(slotW * 0.7), sh = Math.floor(slotH * 0.7);
        const slotImg = screen.clone().crop(sx, sy, sw, sh);
        const txt = await ocrImage(slotImg);
        items.push({ r, c, text: txt });
      }
    }
    this.emit('inventory', items);
    this._log('info', 'Inventory scan completed');
    return items;
  }

  async sendChat(message) {
    if (!message || typeof message !== 'string') return;
    // Do NOT include any logs — message must be direct user input
    // Focus game window manually before calling this function
    for (const ch of message) { robot.typeStringDelayed(ch, 20); }
    robot.keyTap('enter');
    this._log('info', 'Sent chat message (user-provided)');
  }

  async _runOnce() {
    try {
      // 1. Buy bones
      const bought = await this.buyBonesStack36();
      // 2. Open orders and sort
      await this.clickSortButton();
      await sleep(600);
      const best = await this.scanOrdersForBestBone();
      const ok = await this.clickOrderAndFill(best);
      return ok;
    } catch (e) { this._log('error', 'RunOnce error: ' + e.message); this.emit('error', e); return false; }
  }

  async runLoop(iterations = 0) {
    if (this.running) return;
    this.running = true; this._stopRequested = false; this._statusEmit('running');
    this._log('info', 'Starting main loop');
    let i = 0;
    while (!this._stopRequested && (iterations === 0 || i < iterations)) {
      this._currentIteration = i + 1;
      if (this.paused) { await sleep(200); continue; }
      this._log('info', `Iteration ${i + 1} start`);
      let success = false;
      let attempt = 0;
      while (attempt < this._maxRetries && !success) {
        success = await this._runOnce();
        if (!success) {
          const backoff = this._backoffBase * Math.pow(2, attempt);
          this._log('warn', `Iteration ${i + 1} failed, retrying after ${backoff}ms`);
          await sleep(backoff);
        }
        attempt++;
      }
      if (!success) {
        this._log('error', `Iteration ${i + 1} failed after ${this._maxRetries} retries — skipping to next`);
        this._serverLog(`Possible connection issue or crowded server detected at iteration ${i + 1}`);
      }
      i++;
      await sleep(this._iterationDelay);
    }
    this.running = false; this._statusEmit('idle');
    this._log('info', 'Main loop stopped');
  }

  pause() { this.paused = true; this._statusEmit('paused'); this._log('info', 'Paused'); }
  resume() { this.paused = false; this._statusEmit('running'); this._log('info', 'Resumed'); }
  stop() { this._stopRequested = true; }

  _statusEmit(s) { this.emit('status', s); }
}

module.exports = { OrderFiller };

// Backwards-compatible CLI
if (require.main === module) {
  (async () => {
    const of = new OrderFiller();
    const argv = process.argv.slice(2);
    if (argv.includes('--calibrate')) { await of.calibrateInteractively(); process.exit(0); }
    if (argv.includes('--run')) { const idx = argv.indexOf('--iterations'); const it = idx !== -1 ? parseInt(argv[idx + 1], 10) || 10 : 10; of.runLoop(it); }
    else console.log('OrderFiller module. Use --calibrate or --run.');
  })();
}
