# Bot Control Server — Termux / Alpine

This repository contains an OrderFiller bot and a local control server + web UI for managing it from localhost.

Overview
- Local control server (scripts/controlServer.js) and web UI (public/) that talk to the OrderFiller module.
- Adapter detects Termux/Android (screencap + input) or uses desktop methods (robotjs).
- All logs are stored locally in logs/ and are streamed only to the local UI.

Quick install (Termux / Alpine)
1. Install Node.js on device:
   - Termux: pkg install nodejs
   - Alpine: apk add nodejs npm
2. From repo root, install dependencies:
   npm install
   - Note: robotjs may fail to build on some environments — that's OK on Termux because Termux adapter uses screencap/input.

Calibrate
- Run interactive calibration once while the game is visible:
  node scripts/orderFiller.js --calibrate
- Follow prompts. If adapter cannot detect mouse position automatically, enter coordinates manually.

Start control server
- Start the web control UI (binds to localhost only):
  npm run start:control
- Open in browser on device: http://localhost:3000

Using the UI
- Buttons: Start, Pause, Resume, Stop, /trash (trash fill), Drop Inv, Scan Inventory
- Command input supports: /trash, /scan, /drop, /msg Hello
- Send Chat box sends exactly the text you type (UI will confirm before sending). Do NOT paste logs or secrets into the chat box.

Files written by the app
- logs/bot.log — runtime logs
- logs/last_inventory.json — last inventory scan
- templates/ — templates captured during calibration (bone_icon.png, stack_36.png, confirm_green.png, calibration.json)

Security
- The control server binds to 127.0.0.1 by default. Do not expose to the internet without adding authentication.
- The UI will never auto-send internal logs into the game chat. Only messages you explicitly type and confirm are sent.

Termux notes
- Adapter uses screencap & input commands available on Android. No SD card access required (uses /data/local/tmp temporary file).
- Keep your game in the foreground and unlocked for reliable screenshots and input delivery.

Troubleshooting
- If OCR fails to detect prices, try increasing game UI scale/contrast and re-run calibration.
- If robotjs fails to build during npm install, run calibrate and the control server — Termux adapter will handle screenshots and input.

