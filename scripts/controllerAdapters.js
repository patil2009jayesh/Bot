// scripts/controllerAdapters.js
const { execSync } = require('child_process');
const fs = require('fs');
const Jimp = require('jimp');

function commandExists(cmd) {
  try {
    execSync(`which ${cmd}`, { stdio: 'ignore' });
    return true;
  } catch (e) { return false; }
}

class TermuxAdapter {
  constructor() { this.tmpPath = '/data/local/tmp/bot_screen.png'; }
  async screenshot() {
    try {
      // screencap writes PNG to file
      execSync(`screencap -p ${this.tmpPath}`);
      const buf = fs.readFileSync(this.tmpPath);
      return await Jimp.read(buf);
    } catch (e) {
      throw new Error('Termux screenshot failed: ' + e.message);
    }
  }
  async tap(x, y) {
    try { execSync(`input tap ${Math.round(x)} ${Math.round(y)}`); return true; }
    catch (e) { throw new Error('Termux input tap failed: ' + e.message); }
  }
  async key(text) {
    try { execSync(`input text "${(text||'').replace(/"/g, '\\"')}"`); return true; }
    catch (e) { throw new Error('Termux input text failed: ' + e.message); }
  }
  async keyevent(code) {
    try { execSync(`input keyevent ${code}`); return true; }
    catch (e) { throw new Error('Termux keyevent failed: ' + e.message); }
  }
}

class DesktopAdapter {
  constructor() {
    try { this.robot = require('robotjs'); } catch (e) { this.robot = null; }
  }
  async screenshot() {
    if (!this.robot) throw new Error('robotjs not available for desktop screenshot');
    const img = this.robot.screen.capture();
    const width = img.width, height = img.height;
    const j = new Jimp(width, height);
    // robotjs image is in BGR order inside Buffer; copy pixel-by-pixel
    const imageBuf = img.image;
    let idx = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const b = imageBuf.readUInt8(idx);
        const g = imageBuf.readUInt8(idx + 1);
        const r = imageBuf.readUInt8(idx + 2);
        // alpha skip idx+3
        idx += 4;
        j.setPixelColor(Jimp.rgbaToInt(r, g, b, 255), x, y);
      }
    }
    return j;
  }
  async tap(x, y) {
    if (!this.robot) throw new Error('robotjs missing');
    this.robot.moveMouseSmooth(x, y);
    this.robot.mouseClick();
    return true;
  }
  async key(text) {
    if (!this.robot) throw new Error('robotjs missing');
    this.robot.typeString(text);
    return true;
  }
  async keyevent(key) {
    if (!this.robot) throw new Error('robotjs missing');
    this.robot.keyTap(key);
    return true;
  }
}

function selectAdapter() {
  if (commandExists('screencap') && commandExists('input')) {
    return new TermuxAdapter();
  }
  return new DesktopAdapter();
}

module.exports = { selectAdapter, TermuxAdapter, DesktopAdapter };
