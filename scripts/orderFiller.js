/*
Node.js Order Filler Bot prototype
Dependencies:
  npm install screenshot-desktop jimp pixelmatch tesseract.js robotjs prompt-sync

Notes:
- This is a prototype to integrate into a Node.js bot repository. It follows the same strategy as the earlier Python prototype:
  - Interactive calibration to capture templates and UI bounding boxes
  - Template matching with pixelmatch for button/icon finding
  - OCR using tesseract.js to read order names and prices
  - Mouse/keyboard control via robotjs
- You must run calibration once on the machine where the game/browser is visible.
- Run with: node scripts/orderFiller.js --calibrate
         node scripts/orderFiller.js --run --iterations 50

Caveats:
- Native modules (robotjs) require building on the host. Replit may need special steps. If robotjs cannot be built, consider using a browser-based automation (Puppeteer) or a different environment.
- Tesseract.js runs OCR in JS and may be slower than native tesseract. You can swap to native tesseract by calling the binary and parsing output instead.
*/

const fs = require('fs');
const path = require('path');
const screenshot = require('screenshot-desktop');
const Jimp = require('jimp');
const pixelmatch = require('pixelmatch');
const { createWorker } = require('tesseract.js');
const robot = require('robotjs');
const prompt = require('prompt-sync')({ sigint: true });

const TEMPLATES_DIR = path.join(__dirname, '..', 'templates');
const CALIB_FILE = path.join(TEMPLATES_DIR, 'calibration.json');
if (!fs.existsSync(TEMPLATES_DIR)) fs.mkdirSync(TEMPLATES_DIR, { recursive: true });

async function takeScreenshot() {
  const img = await screenshot({ format: 'png' });
  return await Jimp.read(img);
}

async function saveTemplate(name, image) {
  const out = path.join(TEMPLATES_DIR, name + '.png');
  await image.writeAsync(out);
  console.log('Saved template', out);
}

async function cropAndSaveFromScreen(x, y, w, h, name) {
  const img = await takeScreenshot();
  const crop = img.clone().crop(x, y, w, h);
  await saveTemplate(name, crop);
}

function getMousePos() {
  const p = robot.getMousePos();
  return { x: p.x, y: p.y };
}

async function interactiveCalibrate() {
  console.log('Interactive calibration. Follow prompts and hover the mouse when instructed.');

  prompt('Open the game/browser window and press Enter when ready to capture the Sort button (minecart chest). Then hover over the center of the Sort icon and press Enter.');
  const sortPos = getMousePos();
  console.log('Captured sort center:', sortPos);

  prompt('Open an Orders screen. Hover over the TOP-LEFT corner of the visible orders list and press Enter.');
  const tl = getMousePos();
  prompt('Now hover over the BOTTOM-RIGHT corner of the visible orders list and press Enter.');
  const br = getMousePos();
  const ordersBox = { left: Math.min(tl.x, br.x), top: Math.min(tl.y, br.y), width: Math.abs(br.x - tl.x), height: Math.abs(br.y - tl.y) };
  console.log('Captured orders box:', ordersBox);

  prompt('Open an orders screen with a bone order visible. Hover the bone item icon/label and press Enter to capture a sample bone template.');
  const boneCenter = getMousePos();
  await cropAndSaveFromScreen(boneCenter.x - 24, boneCenter.y - 24, 48, 48, 'bone_icon');

  prompt('Now hover on a bonemeal or bone block icon and press Enter (to create an exclusion template).');
  const exCenter = getMousePos();
  await cropAndSaveFromScreen(exCenter.x - 24, exCenter.y - 24, 48, 48, 'exclude_icon');

  prompt('Open the BUY chest UI and hover over the 36 stack button then press Enter.');
  const stackCenter = getMousePos();
  await cropAndSaveFromScreen(stackCenter.x - 30, stackCenter.y - 12, 60, 24, 'stack_36');

  prompt('Open the confirm screen with the green glass pane visible. Hover the green pane and press Enter.');
  const greenCenter = getMousePos();
  await cropAndSaveFromScreen(greenCenter.x - 20, greenCenter.y - 20, 40, 40, 'confirm_green');

  const calib = { sort_center: sortPos, orders_box: ordersBox };
  fs.writeFileSync(CALIB_FILE, JSON.stringify(calib, null, 2));
  console.log('Calibration saved to', CALIB_FILE);
}

async function loadTemplate(name) {
  const p = path.join(TEMPLATES_DIR, name + '.png');
  if (!fs.existsSync(p)) return null;
  return await Jimp.read(p);
}

async function matchTemplateOnScreen(template, threshold = 0.85) {
  const screen = await takeScreenshot();
  const { width, height } = screen.bitmap;
  const tpl = template.clone();

  // brute-force sliding window: downscale for speed if screen is big
  const sw = Math.max(1, Math.floor(width / 800));
  const sh = Math.max(1, Math.floor(height / 600));

  // Convert images to grayscale bitmaps for simpler matching
  const screenGray = screen.clone().grayscale();
  const tplGray = tpl.clone().grayscale();

  const sdata = screenGray.bitmap;
  const tdata = tplGray.bitmap;

  let best = null;

  for (let y = 0; y <= height - tdata.height; y += 4 * sh) {
    for (let x = 0; x <= width - tdata.width; x += 4 * sw) {
      const crop = screenGray.clone().crop(x, y, tdata.width, tdata.height);
      const diffImg = new Jimp(tdata.width, tdata.height);
      const diff = pixelmatch(tdata.data, crop.bitmap.data, diffImg.bitmap.data, tdata.width, tdata.height, { threshold: 0.16 });
      const totalPixels = tdata.width * tdata.height;
      const score = 1 - diff / totalPixels;
      if (!best || score > best.score) {
        best = { x, y, w: tdata.width, h: tdata.height, score };
      }
    }
  }
  if (best && best.score >= threshold) return best;
  return null;
}

async function clickAt(x, y) {
  robot.moveMouseSmooth(x, y);
  robot.mouseClick();
  await new Promise((r) => setTimeout(r, 150));
}

function parsePrice(text) {
  if (!text) return null;
  const m = text.replace(/,/g, '').match(/(\d+)/);
  if (m) return parseInt(m[1], 10);
  return null;
}

async function ocrFromRegion(region) {
  // region: { left, top, width, height }
  const img = await takeScreenshot();
  const crop = img.clone().crop(region.left, region.top, region.width, region.height);
  const worker = createWorker({ logger: () => {} });
  await worker.load();
  await worker.loadLanguage('eng');
  await worker.initialize('eng');
  const { data: { text } } = await worker.recognize(await crop.getBufferAsync(Jimp.MIME_PNG));
  await worker.terminate();
  return text.trim();
}

async function scanOrdersForBestBone() {
  if (!fs.existsSync(CALIB_FILE)) throw new Error('Calibration missing');
  const calib = JSON.parse(fs.readFileSync(CALIB_FILE));
  const box = calib.orders_box; // left,top,width,height
  const screen = await takeScreenshot();

  // For prototype: split into rows and OCR each
  const rows = 6;
  const rowHeight = Math.floor(box.height / rows);
  let best = null;
  for (let i = 0; i < rows; i++) {
    const rTop = box.top + i * rowHeight;
    const nameRegion = { left: box.left + Math.floor(0.05 * box.width), top: rTop + Math.floor(0.10 * rowHeight), width: Math.floor(0.4 * box.width), height: Math.floor(0.6 * rowHeight) };
    const priceRegion = { left: box.left + Math.floor(0.65 * box.width), top: rTop + Math.floor(0.1 * rowHeight), width: Math.floor(0.25 * box.width), height: Math.floor(0.6 * rowHeight) };
    const nameText = await ocrFromRegion(nameRegion);
    const priceText = await ocrFromRegion(priceRegion);
    const priceNum = parsePrice(priceText);
    const lower = nameText.toLowerCase();
    if (lower.includes('bone block') || lower.includes('bonemeal')) continue;
    if (lower.includes('bone') && priceNum) {
      if (!best || priceNum > best.price) best = { row: i, name: nameText, price: priceNum, click: { x: box.left + Math.floor(0.2 * box.width), y: rTop + Math.floor(0.35 * rowHeight) } };
    }
  }
  return best;
}

async function buyBonesStack36() {
  const boneTpl = await loadTemplate('bone_icon');
  if (!boneTpl) { console.log('Missing bone template'); return false; }
  const match = await matchTemplateOnScreen(boneTpl, 0.86);
  if (!match) { console.log('Bone not found on screen'); return false; }
  await clickAt(match.x + Math.floor(match.w / 2), match.y + Math.floor(match.h / 2));
  await new Promise((r) => setTimeout(r, 300));
  const stackTpl = await loadTemplate('stack_36');
  if (!stackTpl) { console.log('Missing stack_36 template'); return false; }
  // wait and match
  for (let i = 0; i < 6; i++) {
    const sMatch = await matchTemplateOnScreen(stackTpl, 0.86);
    if (sMatch) {
      await clickAt(sMatch.x + Math.floor(sMatch.w / 2), sMatch.y + Math.floor(sMatch.h / 2));
      robot.keyTap('enter');
      console.log('Bought 36 stack');
      return true;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  console.log('Failed to detect 36 stack button');
  return false;
}

async function clickSortButton() {
  if (!fs.existsSync(CALIB_FILE)) throw new Error('Calibration missing');
  const calib = JSON.parse(fs.readFileSync(CALIB_FILE));
  const { sort_center } = calib;
  await clickAt(sort_center.x, sort_center.y);
}

async function clickOrderAndFill(best) {
  if (!best) { console.log('No suitable bone order'); return false; }
  await clickAt(best.click.x, best.click.y);
  await new Promise((r) => setTimeout(r, 300));
  // For prototype, press 'f' to fill (user must configure)
  robot.keyTap('f');
  await new Promise((r) => setTimeout(r, 600));
  const ctpl = await loadTemplate('confirm_green');
  if (!ctpl) { console.log('Missing confirm template'); return false; }
  const screen = await matchTemplateOnScreen(ctpl, 0.86);
  if (screen) {
    await clickAt(screen.x + Math.floor(screen.w / 2), screen.y + Math.floor(screen.h / 2));
    console.log('Confirmed fill');
    return true;
  }
  console.log('Could not find confirm green pane');
  return false;
}

async function mainLoop(iterations = 10) {
  if (!fs.existsSync(CALIB_FILE)) { console.log('Calibration missing. Run --calibrate'); return; }
  for (let i = 0; i < iterations; i++) {
    console.log('Iteration', i + 1);
    await buyBonesStack36();
    await new Promise((r) => setTimeout(r, 700));
    await clickSortButton();
    await new Promise((r) => setTimeout(r, 600));
    const best = await scanOrdersForBestBone();
    console.log('Best found:', best);
    const ok = await clickOrderAndFill(best);
    if (!ok) console.log('Fill failed this iteration');
    await new Promise((r) => setTimeout(r, 1200));
  }
  console.log('Done.');
}

// CLI
(async () => {
  const argv = process.argv.slice(2);
  if (argv.includes('--calibrate')) {
    await interactiveCalibrate();
    process.exit(0);
  }
  if (argv.includes('--run')) {
    const idx = argv.indexOf('--iterations');
    const iterations = idx !== -1 ? parseInt(argv[idx + 1], 10) || 10 : 10;
    await mainLoop(iterations);
    process.exit(0);
  }
  console.log('Usage: node scripts/orderFiller.js --calibrate OR --run --iterations N');
})();
