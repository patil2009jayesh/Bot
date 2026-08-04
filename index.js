const mineflayer = require('mineflayer');
const fs = require('fs');

let config;
try {
  config = JSON.parse(fs.readFileSync('./config.json', 'utf8'));
} catch (err) {
  console.error('[FATAL] config.json error:', err.message);
  process.exit(1);
}

const stats = { wheatHarvested: 0, sellsCompleted: 0, startTime: null, reconnectCount: 0 };

function getWheatCount(bot) {
  return bot.inventory.items()
    .filter(i => i && i.name === 'wheat')
    .reduce((sum, i) => sum + i.count, 0);
}

// Normalize angle to [-PI, PI]
function normalizeAngle(rad) {
  return Math.atan2(Math.sin(rad), Math.cos(rad));
}

function createBot() {
  console.log(`\n[BOT] Connecting to ${config.server.host}:${config.server.port} as ${config.auth.username}...`);

  const bot = mineflayer.createBot({
    host: config.server.host,
    port: config.server.port,
    username: config.auth.username,
    version: config.server.version || '1.20.1',
    viewDistance: 'tiny',
    physicsEnabled: true
  });

  let hasLoggedIn = false;
  let hasSwitchedServer = false;
  let farmActive = false;
  let isSelling = false;
  let isDigging = false;
  let tickCount = 0;

  // ====== SPIN ENGINE ======
  let currentYaw = 0;
  let spinDir = 1;          // +1 = left, -1 = right
  let spinTicks = 0;
  const SPIN_DURATION = 200; // 10 seconds per direction
  const SPIN_SPEED = 0.04;   // radians per tick (~2.3° per tick)

  let wheatBlockId = null;

  // --- Server chat ---
  bot.on('messagestr', (raw) => {
    if (!raw) return;
    if (raw.length < 200) console.log(`[SRV] ${raw}`);

    if (!hasLoggedIn && (raw.includes('/login') || raw.includes('Login using'))) {
      hasLoggedIn = true;
      setTimeout(() => {
        bot.chat(config.auth.loginCommand);
        console.log(`[AUTH] Sent login`);
      }, 400 + Math.random() * 400);
    }

    if (!farmActive && raw.includes('LIFESTEAL') && raw.includes('Welcome')) {
      hasLoggedIn = true;
      hasSwitchedServer = true;
      setTimeout(() => {
        if (!farmActive) {
          farmActive = true;
          currentYaw = bot.entity.yaw;
          console.log(`[FARM] Started! Spinning & harvesting outer reach (0.8m - 4.5m).`);
        }
      }, 2000);
    }
  });

  bot.once('spawn', () => {
    if (!stats.startTime) stats.startTime = Date.now();
    console.log('[BOT] Spawned!');

    try {
      const mcData = require('minecraft-data')(bot.version);
      const wb = mcData.blocksByName['wheat'];
      if (wb) wheatBlockId = wb.id;
      console.log(`[INFO] Wheat block ID: ${wheatBlockId}`);
    } catch (e) {}

    setTimeout(() => {
      if (farmActive) return;
      if (!hasLoggedIn) {
        hasLoggedIn = true;
        bot.chat(config.auth.loginCommand);
        console.log(`[AUTH FALLBACK] Sent login`);
      }
      setTimeout(() => {
        if (farmActive) return;
        if (!hasSwitchedServer) {
          hasSwitchedServer = true;
          bot.chat(config.auth.serverSwitchCommand);
          console.log(`[SWITCH] Sent: ${config.auth.serverSwitchCommand}`);
          setTimeout(() => {
            if (!farmActive) {
              farmActive = true;
              currentYaw = bot.entity.yaw;
              const p = bot.entity.position;
              console.log(`[FARM] ACTIVE! Pos: (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})`);
              console.log(`[FARM] Spinning 360° radar sweep. Targeting wheat in 0.8m - 4.5m reach.`);
            }
          }, 5000);
        }
      }, 3000);
    }, 1500);

    setInterval(() => {
      if (!farmActive) return;
      const w = getWheatCount(bot);
      const up = Math.floor((Date.now() - stats.startTime) / 1000);
      console.log(`[STATS] ${Math.floor(up/60)}m${up%60}s | Wheat: ${w}/320 | Harvested: ${stats.wheatHarvested} | Sells: ${stats.sellsCompleted} | Dir: ${spinDir > 0 ? 'LEFT' : 'RIGHT'}`);
    }, 30000);
  });

  // ===== PHYSICS TICK: RADAR SPIN & FAR REACH HARVEST =====
  bot.on('physicsTick', async () => {
    if (!farmActive || isSelling) return;
    tickCount++;

    // Never walk
    bot.setControlState('forward', false);

    // --- SELL at 5 stacks ---
    if (tickCount % 20 === 0 && getWheatCount(bot) >= 320 && !isDigging) {
      isSelling = true;
      console.log(`[SELL] ${getWheatCount(bot)} wheat! Selling...`);
      setTimeout(() => {
        bot.chat(config.farmSettings.sellCommand || '/sell all');
        stats.sellsCompleted++;
        setTimeout(() => {
          isSelling = false;
          console.log('[SELL] Done');
        }, 1200);
      }, 400);
      return;
    }

    // Advance spin yaw
    if (!isDigging) {
      currentYaw += SPIN_SPEED * spinDir;
      spinTicks++;

      if (spinTicks >= SPIN_DURATION) {
        spinDir *= -1;
        spinTicks = 0;
      }
      bot.look(currentYaw, -0.3, true);
    }

    // ====== TARGET WHEAT IN CURRENT FIELD OF VIEW (0.8m to 4.5m) ======
    if (!isDigging && wheatBlockId !== null && tickCount % 2 === 0) {
      try {
        const pos = bot.entity.position;

        // Find all wheat blocks within 4.5m radius
        const wheatPositions = bot.findBlocks({
          matching: [wheatBlockId],
          maxDistance: 4.5,
          count: 60
        });

        let bestTarget = null;
        let minAngleDiff = Infinity;

        for (const vec of wheatPositions) {
          const dx = vec.x + 0.5 - pos.x;
          const dz = vec.z + 0.5 - pos.z;
          const distXZ = Math.sqrt(dx * dx + dz * dz);

          // SKIP blocks directly under/adjacent to feet (< 0.8m)
          if (distXZ < 0.8) continue;

          // Calculate angle to block
          const blockYaw = Math.atan2(-dx, dz);
          const angleDiff = Math.abs(normalizeAngle(currentYaw - blockYaw));

          // Target blocks within ±35° (0.6 rad) of current facing direction
          if (angleDiff < 0.6 && angleDiff < minAngleDiff) {
            minAngleDiff = angleDiff;
            bestTarget = { vec, distXZ, blockYaw };
          }
        }

        if (bestTarget) {
          const targetBlock = bot.blockAt(bestTarget.vec);
          if (targetBlock && bot.canDigBlock(targetBlock)) {
            isDigging = true;

            const dx = bestTarget.vec.x + 0.5 - pos.x;
            const dz = bestTarget.vec.z + 0.5 - pos.z;
            const dy = bestTarget.vec.y + 0.5 - (pos.y + 1.6);
            const dist3D = Math.sqrt(dx * dx + dz * dz + dy * dy);
            const pitch = -Math.atan2(dy, bestTarget.distXZ);

            // Aim at target block
            bot.look(bestTarget.blockYaw, pitch, true);

            bot.dig(targetBlock)
              .then(() => {
                stats.wheatHarvested++;
                if (stats.wheatHarvested % 15 === 0) {
                  console.log(`[HARVEST] ${stats.wheatHarvested} broken | Wheat: ${getWheatCount(bot)} | Distance: ${bestTarget.distXZ.toFixed(1)}m`);
                }
              })
              .catch(() => {})
              .finally(() => {
                isDigging = false;
              });
          }
        }
      } catch (e) {
        isDigging = false;
      }
    }
  });

  // --- Disconnect ---
  bot.on('kicked', (reason) => {
    let r = reason;
    try { r = JSON.stringify(JSON.parse(reason), null, 2); } catch (e) {}
    console.log('\n❌ [KICKED]', r);
  });
  bot.on('error', (err) => console.log('\n❌ [ERROR]', err.message));
  bot.on('end', () => {
    farmActive = false;
    isSelling = false;
    isDigging = false;
    stats.reconnectCount++;
    const d = config.farmSettings.reconnectIntervalMs / 1000;
    console.log(`\n🔄 Reconnecting in ${d}s (#${stats.reconnectCount})...`);
    setTimeout(createBot, config.farmSettings.reconnectIntervalMs);
  });
}

createBot();
