(() => {
  const canvas = document.getElementById("game-canvas");
  const ctx = canvas.getContext("2d");
  const startScreen = document.getElementById("start-screen");
  const startButton = document.getElementById("start-button");

  if (!canvas || !ctx || !startScreen || !startButton) {
    return;
  }

  // Fixed logical coordinate system
  const WORLD_WIDTH = 1280;
  const WORLD_HEIGHT = 720;
  const MAX_DELTA_TIME = 0.05; // Clamp dt to 50ms to prevent huge jumps

  // Viewport / scaling state
  const view = {
    dpr: 1,
    width: 0,
    height: 0,
    scale: 1,
    offsetX: 0,
    offsetY: 0,
  };

  // Organised game state objects
  const state = {
    gameStatus: {
      phase: "start", // "start" | "playing" | "levelcomplete" | "gameover"
      elapsedTime: 0,
      score: 0,
      pumpsCount: 0,
      failureReason: "",
      endScreenLockTimer: 0,
      feedback: {
        message: "",
        tone: "info", // "info" | "success" | "warning" | "danger"
        timer: 0,
      },
    },
    level: {
      number: 1,
      name: "Maiden Voyage",
      targetHoldTime: 12,
      holdTime: 0,
      introTimer: 0,
      hasReversed: false,
    },
    player: {
      x: WORLD_WIDTH * 0.5,
      y: WORLD_HEIGHT * 0.65,
      width: 48,
      height: 64,
      vx: 0,
      vy: 0,
      speed: 260,
      carrying: null,
    },
    bellows: {
      items: [],
      pressure: 0,
      maxPressure: 100,
    },
    hearths: {
      items: [],
      totalHeat: 0,
    },
    air: {
      current: 100,
      max: 100,
      recoveryDelay: 0,
      lowAirNoticeTimer: 0,
    },
    ballast: {
      tilt: 0, // -1 (port) to +1 (starboard)
      stability: 100,
      maxStability: 100,
      phase: 0,
      warningActive: false,
      hitCooldown: 0,
    },
    conveyors: {
      lanes: [],
      items: [],
      speed: 60,
      reversalFlashTimer: 0,
    },
    tutorial: {
      active: false,
      step: 0,
      stepTimer: 0,
    },
    ambient: {
      time: 0,
      bubbles: [],
      airflowParticles: [],
    },
  };

  let lastTimestamp = 0;
  let animationFrameId = null;
  let audioCtx = null;

  function initAudio() {
    if (audioCtx) {
      if (audioCtx.state === "suspended") {
        audioCtx.resume().catch(() => {});
      }
      return;
    }
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (AudioContextClass) {
        audioCtx = new AudioContextClass();
      }
    } catch {
      audioCtx = null;
    }
  }

  function playSound(type) {
    if (!audioCtx || audioCtx.state !== "running") {
      return;
    }
    try {
      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);

      if (type === "bellows") {
        osc.type = "triangle";
        osc.frequency.setValueAtTime(140, now);
        osc.frequency.exponentialRampToValueAtTime(75, now + 0.14);
        gain.gain.setValueAtTime(0.08, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
        osc.start(now);
        osc.stop(now + 0.15);
      } else if (type === "airflow") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(320, now);
        osc.frequency.exponentialRampToValueAtTime(520, now + 0.18);
        gain.gain.setValueAtTime(0.05, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
        osc.start(now);
        osc.stop(now + 0.19);
      } else if (type === "reversal") {
        osc.type = "square";
        osc.frequency.setValueAtTime(260, now);
        osc.frequency.setValueAtTime(195, now + 0.08);
        gain.gain.setValueAtTime(0.05, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
        osc.start(now);
        osc.stop(now + 0.19);
      } else if (type === "warning") {
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(220, now);
        gain.gain.setValueAtTime(0.05, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
        osc.start(now);
        osc.stop(now + 0.16);
      } else if (type === "complete") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(440, now);
        osc.frequency.setValueAtTime(554, now + 0.1);
        osc.frequency.setValueAtTime(659, now + 0.2);
        gain.gain.setValueAtTime(0.07, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
        osc.start(now);
        osc.stop(now + 0.36);
      }
    } catch {
      // Fail silently if audio playback is blocked
    }
  }

  const input = {
    spaceHeld: false,
    pointerHeld: false,
    left: false,
    right: false,
  };

  const BELLOWS_COOLDOWN = 0.45;
  const AIR_COST_PER_BELLOWS = 12;
  const AIR_RECOVERY_RATE = 10; // Air units per second when idle
  const LEVEL_CONFIGS = {
    1: {
      name: "Maiden Voyage",
      startingAir: 100,
      coolRate: 4.0,
      ballastSpeed: 0,
      targetHoldTime: 12,
      conveyorSpeed: 55,
      nextObjective: "Hold both hearths safe for 16s while dodging moving ballast.",
    },
    2: {
      name: "Rolling Tide",
      startingAir: 90,
      coolRate: 4.8,
      ballastSpeed: 1.05,
      targetHoldTime: 16,
      conveyorSpeed: 70,
      nextObjective: "Hold both hearths safe for 20s amid faster ballast.",
    },
    3: {
      name: "Abyssal Tempest",
      startingAir: 85,
      coolRate: 5.5,
      ballastSpeed: 1.3,
      targetHoldTime: 20,
      conveyorSpeed: 85,
      nextObjective: "",
    },
  };
  const HEARTH_MIN_SAFE = 25;
  const HEARTH_OVERHEAT = 88;
  const BELLOWS_CONTROL = {
    x: WORLD_WIDTH * 0.5 - 110,
    y: WORLD_HEIGHT - 64,
    width: 220,
    height: 44,
  };

  function createInitialBellows() {
    return [
      {
        id: "bellows-port",
        x: 320,
        y: 520,
        width: 120,
        height: 80,
        active: false,
        compression: 0,
        cooldownTimer: 0,
      },
      {
        id: "bellows-starboard",
        x: 960,
        y: 520,
        width: 120,
        height: 80,
        active: false,
        compression: 0,
        cooldownTimer: 0,
      },
    ];
  }

  function createInitialHearths() {
    return [
      { id: "hearth-port", x: 480, y: 480, width: 100, height: 100, heat: 65, maxHeat: 100, fuel: 50 },
      { id: "hearth-starboard", x: 800, y: 480, width: 100, height: 100, heat: 65, maxHeat: 100, fuel: 50 },
    ];
  }

  function createInitialConveyors() {
    return [
      { id: "conveyor-port", x: 160, y: 360, width: 200, height: 28, direction: 1 },
      { id: "conveyor-starboard", x: 920, y: 360, width: 200, height: 28, direction: -1 },
    ];
  }

  function createInitialConveyorItems() {
    return [
      { laneId: "conveyor-port", x: 210, y: 348, width: 22, height: 18 },
      { laneId: "conveyor-starboard", x: 1030, y: 348, width: 22, height: 18 },
    ];
  }

  function resetPlayer() {
    state.player.x = WORLD_WIDTH * 0.5;
    state.player.y = WORLD_HEIGHT * 0.65;
    state.player.vx = 0;
    state.player.vy = 0;
    state.player.carrying = null;
  }

  function createInitialBubbles() {
    const bubbles = [];
    for (let i = 0; i < 28; i++) {
      bubbles.push({
        x: 120 + ((i * 97) % (WORLD_WIDTH - 240)),
        y: 80 + ((i * 131) % (WORLD_HEIGHT - 160)),
        radius: 2 + (i % 5) * 1.3,
        speed: 18 + (i % 6) * 6,
        swayAmp: 6 + (i % 4) * 3,
        phase: i * 0.7,
      });
    }
    return bubbles;
  }

  function resetShipSystems() {
    state.bellows.items = createInitialBellows();
    state.bellows.pressure = 0;

    state.hearths.items = createInitialHearths();
    state.hearths.totalHeat = 50;

    const cfg = LEVEL_CONFIGS[state.level.number] || LEVEL_CONFIGS[1];
    state.air.current = cfg.startingAir;
    state.air.recoveryDelay = 0;
    state.air.lowAirNoticeTimer = 0;

    state.ballast.tilt = 0;
    state.ballast.stability = state.ballast.maxStability;
    state.ballast.phase = 0;
    state.ballast.warningActive = false;
    state.ballast.hitCooldown = 0;

    state.conveyors.lanes = createInitialConveyors();
    state.conveyors.items = createInitialConveyorItems();
    state.conveyors.speed = cfg.conveyorSpeed;
    state.conveyors.reversalFlashTimer = 0;
    state.ambient.bubbles = createInitialBubbles();
    state.ambient.airflowParticles = [];

    input.spaceHeld = false;
    input.pointerHeld = false;
    input.left = false;
    input.right = false;
  }

  function resetLevel(levelNumber = 1) {
    const cfg = LEVEL_CONFIGS[levelNumber] || LEVEL_CONFIGS[1];
    state.level.number = levelNumber;
    state.level.name = cfg.name;
    state.level.targetHoldTime = cfg.targetHoldTime;
    state.level.holdTime = 0;
    state.level.introTimer = levelNumber >= 2 ? 3.5 : 0;
    state.level.hasReversed = false;
    state.gameStatus.pumpsCount = 0;
    state.gameStatus.failureReason = "";
    state.gameStatus.endScreenLockTimer = 0;

    state.tutorial.active = levelNumber === 1;
    state.tutorial.step = 0;
    state.tutorial.stepTimer = 0;
  }

  function resetGameState(nextPhase = "start") {
    state.gameStatus.phase = nextPhase;
    state.gameStatus.elapsedTime = 0;
    state.gameStatus.score = 0;
    state.gameStatus.pumpsCount = 0;
    state.gameStatus.feedback.message = "";
    state.gameStatus.feedback.tone = "info";
    state.gameStatus.feedback.timer = 0;

    resetLevel(1);
    resetPlayer();
    resetShipSystems();
  }

  function resizeCanvas() {
    view.dpr = window.devicePixelRatio || 1;
    view.width = window.innerWidth;
    view.height = window.innerHeight;

    canvas.width = Math.floor(view.width * view.dpr);
    canvas.height = Math.floor(view.height * view.dpr);

    // Preserve 16:9 logical coordinate system inside any viewport
    view.scale = Math.min(view.width / WORLD_WIDTH, view.height / WORLD_HEIGHT);
    view.offsetX = (view.width - WORLD_WIDTH * view.scale) * 0.5;
    view.offsetY = (view.height - WORLD_HEIGHT * view.scale) * 0.5;
  }

  function screenToWorld(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const x = (clientX - rect.left - view.offsetX) / view.scale;
    const y = (clientY - rect.top - view.offsetY) / view.scale;
    return { x, y };
  }

  function isPointInRect(px, py, rx, ry, rw, rh) {
    return px >= rx && px <= rx + rw && py >= ry && py <= ry + rh;
  }

  function showFeedback(message, tone = "info", duration = 1.6) {
    state.gameStatus.feedback.message = message;
    state.gameStatus.feedback.tone = tone;
    state.gameStatus.feedback.timer = duration;
  }

  function reverseConveyors() {
    for (const lane of state.conveyors.lanes) {
      lane.direction *= -1;
    }
    state.level.hasReversed = true;
    state.conveyors.reversalFlashTimer = 0.8;
    playSound("reversal");
    showFeedback("REVERSAL! Conveyor direction flipped.", "info", 1.8);
  }

  function activateBellows(targetId = "all") {
    if (state.gameStatus.phase !== "playing") {
      return;
    }

    let activatedAny = false;
    for (const b of state.bellows.items) {
      if (targetId !== "all" && b.id !== targetId) {
        continue;
      }
        if (b.cooldownTimer > 0) {
          continue;
        }
        if (state.air.current < AIR_COST_PER_BELLOWS) {
          state.air.lowAirNoticeTimer = 1.6;
          continue;
        }

        state.air.current = Math.max(0, state.air.current - AIR_COST_PER_BELLOWS);
        state.air.recoveryDelay = 0.35;
        b.active = true;
        b.cooldownTimer = BELLOWS_COOLDOWN;
        deliverAirflowToHearths(b.id);
        activatedAny = true;
      }

      if (activatedAny) {
        playSound("bellows");
        playSound("airflow");
        for (const b of state.bellows.items) {
          if (b.active) {
            const dir = b.x < 640 ? 1 : -1;
            for (let i = 0; i < 4; i++) {
              state.ambient.airflowParticles.push({
                x: b.x + dir * 50,
                y: 520 + (i - 1.5) * 3,
                vx: dir * (120 + i * 18),
                life: 0.7,
                maxLife: 0.7,
              });
            }
          }
        }
        state.gameStatus.pumpsCount += 1;
        if (state.gameStatus.pumpsCount % 3 === 0) {
          reverseConveyors();
        } else if (
          state.level.number >= 2 &&
          !state.level.hasReversed &&
          state.gameStatus.pumpsCount === 2
        ) {
          showFeedback("Reminder: Next pump (3rd) reverses conveyors!", "warning", 2.0);
        } else {
          showFeedback("Airflow delivered! Hearths stoked.", "success", 1.2);
        }
      } else if (state.air.current < AIR_COST_PER_BELLOWS) {
        state.air.lowAirNoticeTimer = 1.6;
        playSound("warning");
        showFeedback("Low air! Wait for the bladder to refill.", "danger", 1.6);
      }
    }

    function releaseBellows() {
      for (const b of state.bellows.items) {
        b.active = false;
      }
    }

    function updateBellows(dt) {
      for (const b of state.bellows.items) {
        if (b.cooldownTimer > 0) {
          b.cooldownTimer = Math.max(0, b.cooldownTimer - dt);
        }

        const targetCompression = b.active ? 1 : 0;
        const speed = b.active ? 14 : 7;
        b.compression += (targetCompression - b.compression) * Math.min(1, speed * dt);
      }
    }
    state.ambient.time += dt;
    for (const bubble of state.ambient.bubbles) {
      bubble.y -= bubble.speed * dt;
      if (bubble.y < 60) {
        bubble.y = WORLD_HEIGHT - 90;
      }
    }

    function deliverAirflowToHearths(bellowsId) {
    const isPortBellows = bellowsId === "bellows-port";
    for (const h of state.hearths.items) {
      const isPrimary =
        (isPortBellows && h.id === "hearth-port") ||
        (!isPortBellows && h.id === "hearth-starboard");
      const heatGain = isPrimary ? 12 : 6;
      h.heat = Math.min(h.maxHeat, h.heat + heatGain);
    }
  }

  function updateHearths(dt) {
    const cfg = LEVEL_CONFIGS[state.level.number] || LEVEL_CONFIGS[1];
    let total = 0;
    let anyCold = false;
    for (const h of state.hearths.items) {
      h.heat = Math.max(0, h.heat - cfg.coolRate * dt);
      total += h.heat;
      if (h.heat < HEARTH_MIN_SAFE) {
        anyCold = true;
      }
    }
    state.hearths.totalHeat = total;

    if (anyCold && state.gameStatus.feedback.timer <= 0) {
      showFeedback("Low heat! Pump bellows to stoke hearths.", "warning", 1.5);
    }
  }

  function updateAir(dt) {
      if (state.air.lowAirNoticeTimer > 0) {
        state.air.lowAirNoticeTimer = Math.max(0, state.air.lowAirNoticeTimer - dt);
      }

      if (state.air.recoveryDelay > 0) {
        state.air.recoveryDelay = Math.max(0, state.air.recoveryDelay - dt);
        return;
      }

      const anyActive = state.bellows.items.some((b) => b.active);
      if (!anyActive && state.air.current < state.air.max) {
        state.air.current = Math.min(state.air.max, state.air.current + AIR_RECOVERY_RATE * dt);
      }
    }

    function updatePlayer(dt) {
    let moveDir = 0;
    if (input.left) moveDir -= 1;
    if (input.right) moveDir += 1;

    state.player.vx = moveDir * state.player.speed;
    state.player.x += state.player.vx * dt;

    // Keep player within the playable deck bounds
    const minX = 140;
    const maxX = WORLD_WIDTH - 140;
    state.player.x = Math.max(minX, Math.min(maxX, state.player.x));
  }

  function updateBallast(dt) {
    if (state.ballast.hitCooldown > 0) {
      state.ballast.hitCooldown = Math.max(0, state.ballast.hitCooldown - dt);
    }

    // Level 1: keep ballast stationary so player can learn safely
    const cfg = LEVEL_CONFIGS[state.level.number] || LEVEL_CONFIGS[1];
    if (cfg.ballastSpeed <= 0) {
      state.ballast.tilt = 0;
      state.ballast.warningActive = false;
      return;
    }

    // Level 2+: smooth, predictable oscillation along the deck rail
    state.ballast.phase += cfg.ballastSpeed * dt;
    const nextTilt = Math.sin(state.ballast.phase);
    const approachingCenter =
      Math.abs(nextTilt) < 0.45 && Math.abs(nextTilt) < Math.abs(state.ballast.tilt);

    state.ballast.tilt = nextTilt;
    state.ballast.warningActive = approachingCenter || Math.abs(nextTilt) < 0.25;

    // AABB collision check with player
    if (state.ballast.hitCooldown <= 0) {
      const cx = 640 + state.ballast.tilt * 180;
      const cy = 580;
      const cannonRect = { x: cx - 42, y: cy - 20, w: 84, h: 44 };
      const playerRect = {
        x: state.player.x - state.player.width * 0.5,
        y: state.player.y - state.player.height * 0.5,
        w: state.player.width,
        h: state.player.height,
      };

      const overlaps =
        playerRect.x < cannonRect.x + cannonRect.w &&
        playerRect.x + playerRect.w > cannonRect.x &&
        playerRect.y < cannonRect.y + cannonRect.h &&
        playerRect.y + playerRect.h > cannonRect.y;

      if (overlaps) {
        state.ballast.hitCooldown = 1.2;
        state.ballast.stability = Math.max(0, state.ballast.stability - 15);
        state.air.current = Math.max(0, state.air.current - 10);
        // Fair knockback away from cannon center
        state.player.x += state.player.x < cx ? -55 : 55;
        playSound("warning");
        showFeedback("Hit by cannon ballast! Watch the rail.", "danger", 1.6);
      }
    }
  }

  function updateConveyors(dt) {
    if (state.conveyors.reversalFlashTimer > 0) {
      state.conveyors.reversalFlashTimer = Math.max(0, state.conveyors.reversalFlashTimer - dt);
    }

    for (const item of state.conveyors.items) {
      const lane = state.conveyors.lanes.find((l) => l.id === item.laneId);
      if (!lane) continue;

      item.x += lane.direction * state.conveyors.speed * dt;
      const minX = lane.x + 8;
      const maxX = lane.x + lane.width - item.width - 8;

      if (item.x < minX) {
        item.x = maxX;
      } else if (item.x > maxX) {
        item.x = minX;
      }
    }
  }

  const TUTORIAL_SKIP_BTN = {
    x: 24 + 340 - 110,
    y: 102 + 76 - 28,
    width: 98,
    height: 22,
  };

  const END_SCREEN_BTN = {
    x: WORLD_WIDTH * 0.5 - 95,
    y: WORLD_HEIGHT * 0.5 + 42,
    width: 190,
    height: 44,
  };

  const PAUSE_BTN = {
    x: WORLD_WIDTH - 196,
    y: WORLD_HEIGHT - 56,
    width: 82,
    height: 34,
  };

  const RESTART_BTN = {
    x: WORLD_WIDTH - 106,
    y: WORLD_HEIGHT - 56,
    width: 82,
    height: 34,
  };

  function togglePause() {
    if (state.gameStatus.phase === "playing") {
      state.gameStatus.phase = "paused";
      input.spaceHeld = false;
      input.pointerHeld = false;
      input.left = false;
      input.right = false;
      releaseBellows();
    } else if (state.gameStatus.phase === "paused") {
      state.gameStatus.phase = "playing";
    }
  }

  function restartLevel(levelNumber = state.level.number) {
    resetLevel(levelNumber);
    resetPlayer();
    resetShipSystems();
    state.gameStatus.elapsedTime = 0;
    state.gameStatus.feedback.message = "";
    state.gameStatus.feedback.timer = 0;
    state.gameStatus.phase = "playing";
  }

  function updateLevelObjective(dt) {
    const port = state.hearths.items[0];
    const stbd = state.hearths.items[1];
    if (!port || !stbd) return;

    if (port.heat <= 0) {
      state.gameStatus.phase = "gameover";
      state.gameStatus.failureReason = "Port Hearth cooled completely!";
      state.gameStatus.endScreenLockTimer = 0.6;
      return;
    }
    if (stbd.heat <= 0) {
      state.gameStatus.phase = "gameover";
      state.gameStatus.failureReason = "Starboard Hearth cooled completely!";
      state.gameStatus.endScreenLockTimer = 0.6;
      return;
    }
    if (port.heat >= port.maxHeat) {
      state.gameStatus.phase = "gameover";
      state.gameStatus.failureReason = "Port Hearth overheated!";
      state.gameStatus.endScreenLockTimer = 0.6;
      return;
    }
    if (stbd.heat >= stbd.maxHeat) {
      state.gameStatus.phase = "gameover";
      state.gameStatus.failureReason = "Starboard Hearth overheated!";
      state.gameStatus.endScreenLockTimer = 0.6;
      return;
    }

    const bothSafe =
      port.heat >= HEARTH_MIN_SAFE &&
      port.heat < HEARTH_OVERHEAT &&
      stbd.heat >= HEARTH_MIN_SAFE &&
      stbd.heat < HEARTH_OVERHEAT;

    if (bothSafe) {
      state.level.holdTime = Math.min(state.level.targetHoldTime, state.level.holdTime + dt);
      if (state.level.holdTime >= state.level.targetHoldTime) {
        state.gameStatus.phase = "levelcomplete";
        state.gameStatus.endScreenLockTimer = 0.6;
      }
    }
  }

  function updateTutorial(dt) {
    if (!state.tutorial.active || state.gameStatus.phase !== "playing") {
      return;
    }

    state.tutorial.stepTimer += dt;
    const step = state.tutorial.step;

    if (step === 0 && state.gameStatus.pumpsCount >= 1) {
      state.tutorial.step = 1;
      state.tutorial.stepTimer = 0;
    } else if (step === 1 && (state.tutorial.stepTimer >= 2.8 || state.gameStatus.pumpsCount >= 2)) {
      state.tutorial.step = 2;
      state.tutorial.stepTimer = 0;
    } else if (step === 2 && state.gameStatus.pumpsCount >= 2) {
      state.tutorial.step = 3;
      state.tutorial.stepTimer = 0;
    } else if (step === 3 && (state.tutorial.stepTimer >= 3.5 || state.gameStatus.pumpsCount >= 3)) {
      state.tutorial.active = false;
      showFeedback("Tutorial complete! Keep the hearths stoked.", "success", 2.0);
    }
  }

  function updateAmbient(dt) {
      state.ambient.time += dt;
      for (const bubble of state.ambient.bubbles) {
        bubble.y -= bubble.speed * dt;
        if (bubble.y < 60) {
          bubble.y = WORLD_HEIGHT - 90;
        }
      }

      for (let i = state.ambient.airflowParticles.length - 1; i >= 0; i--) {
        const p = state.ambient.airflowParticles[i];
        p.x += p.vx * dt;
        p.life -= dt;
        if (p.life <= 0) {
          state.ambient.airflowParticles.splice(i, 1);
        }
      }
    }

    function update(dt) {
      updateAmbient(dt);

      if (state.gameStatus.endScreenLockTimer > 0) {
        state.gameStatus.endScreenLockTimer = Math.max(0, state.gameStatus.endScreenLockTimer - dt);
      }

      if (state.gameStatus.phase !== "playing") {
        return;
      }

      state.gameStatus.elapsedTime += dt;
      if (state.level.introTimer > 0) {
        state.level.introTimer = Math.max(0, state.level.introTimer - dt);
      }
      if (state.gameStatus.feedback.timer > 0) {
        state.gameStatus.feedback.timer = Math.max(0, state.gameStatus.feedback.timer - dt);
      }
      updatePlayer(dt);
      updateBellows(dt);
      updateAir(dt);
      updateHearths(dt);
      updateBallast(dt);
      updateConveyors(dt);
      updateTutorial(dt);
      updateLevelObjective(dt);
    }

    function drawOceanBackdrop() {
      const oceanGrad = ctx.createLinearGradient(0, 0, 0, WORLD_HEIGHT);
      oceanGrad.addColorStop(0, "#0c2d48");
      oceanGrad.addColorStop(0.5, "#082036");
      oceanGrad.addColorStop(1, "#04111f");
      ctx.fillStyle = oceanGrad;
      ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);

      // Distant underwater ridge silhouette
      ctx.fillStyle = "rgba(4, 18, 32, 0.7)";
      ctx.beginPath();
      ctx.moveTo(0, WORLD_HEIGHT);
      ctx.lineTo(0, 520);
      ctx.quadraticCurveTo(240, 460, 480, 510);
      ctx.quadraticCurveTo(760, 560, 1020, 485);
      ctx.quadraticCurveTo(1160, 450, WORLD_WIDTH, 495);
      ctx.lineTo(WORLD_WIDTH, WORLD_HEIGHT);
      ctx.closePath();
      ctx.fill();
    }

    function drawLightShafts() {
      const t = state.ambient.time;
      ctx.save();
      for (let i = 0; i < 4; i++) {
        const baseX = 240 + i * 260 + Math.sin(t * 0.4 + i) * 18;
        const shaftGrad = ctx.createLinearGradient(baseX, 0, baseX + 120, WORLD_HEIGHT * 0.85);
        shaftGrad.addColorStop(0, "rgba(110, 205, 255, 0.14)");
        shaftGrad.addColorStop(1, "rgba(110, 205, 255, 0)");

        ctx.fillStyle = shaftGrad;
        ctx.beginPath();
        ctx.moveTo(baseX - 35, 0);
        ctx.lineTo(baseX + 55, 0);
        ctx.lineTo(baseX + 190, WORLD_HEIGHT * 0.85);
        ctx.lineTo(baseX + 40, WORLD_HEIGHT * 0.85);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    function drawHullAndRibs() {
      // Outer curved galleon hull framing the interior
      const hullGrad = ctx.createLinearGradient(0, 0, 0, WORLD_HEIGHT);
      hullGrad.addColorStop(0, "#2b1b12");
      hullGrad.addColorStop(0.5, "#3b2518");
      hullGrad.addColorStop(1, "#1c110b");

      ctx.fillStyle = hullGrad;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(WORLD_WIDTH, 0);
      ctx.lineTo(WORLD_WIDTH, WORLD_HEIGHT);
      ctx.lineTo(0, WORLD_HEIGHT);
      ctx.closePath();

      // Carve out the playable interior hold
      ctx.moveTo(95, 110);
      ctx.quadraticCurveTo(640, 45, WORLD_WIDTH - 95, 110);
      ctx.quadraticCurveTo(WORLD_WIDTH - 45, 380, WORLD_WIDTH - 105, WORLD_HEIGHT - 110);
      ctx.lineTo(105, WORLD_HEIGHT - 110);
      ctx.quadraticCurveTo(45, 380, 95, 110);
      ctx.fill("evenodd");

      // Curved wooden ribs along the back wall
      ctx.strokeStyle = "rgba(24, 14, 9, 0.55)";
      ctx.lineWidth = 14;
      for (let x = 180; x <= WORLD_WIDTH - 180; x += 184) {
        ctx.beginPath();
        ctx.moveTo(x, 82);
        ctx.quadraticCurveTo(x + (x < 640 ? -18 : 18), 360, x, WORLD_HEIGHT - 110);
        ctx.stroke();
      }

      // Inner hull rim highlight
      ctx.strokeStyle = "rgba(186, 130, 74, 0.25)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(95, 110);
      ctx.quadraticCurveTo(640, 45, WORLD_WIDTH - 95, 110);
      ctx.quadraticCurveTo(WORLD_WIDTH - 45, 380, WORLD_WIDTH - 105, WORLD_HEIGHT - 110);
      ctx.lineTo(105, WORLD_HEIGHT - 110);
      ctx.quadraticCurveTo(45, 380, 95, 110);
      ctx.stroke();
    }

    function drawPortholes() {
      const portholes = [
        { x: 260, y: 220, r: 46 },
        { x: 640, y: 185, r: 52 },
        { x: 1020, y: 220, r: 46 },
      ];

      for (const p of portholes) {
        // Soft underwater glow around porthole
        const glow = ctx.createRadialGradient(p.x, p.y, p.r * 0.4, p.x, p.y, p.r * 1.9);
        glow.addColorStop(0, "rgba(86, 195, 255, 0.22)");
        glow.addColorStop(1, "rgba(86, 195, 255, 0)");
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * 1.9, 0, Math.PI * 2);
        ctx.fill();

        // Porthole glass
        const glassGrad = ctx.createRadialGradient(p.x - 10, p.y - 10, 6, p.x, p.y, p.r);
        glassGrad.addColorStop(0, "#4ec3ff");
        glassGrad.addColorStop(0.55, "#155a8a");
        glassGrad.addColorStop(1, "#072640");
        ctx.fillStyle = glassGrad;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();

        // Brass frame
        ctx.strokeStyle = "#b9893f";
        ctx.lineWidth = 8;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.stroke();

        // Rivets on brass frame
        ctx.fillStyle = "#f2d08a";
        for (let i = 0; i < 8; i++) {
          const angle = (i / 8) * Math.PI * 2;
          const rx = p.x + Math.cos(angle) * p.r;
          const ry = p.y + Math.sin(angle) * p.r;
          ctx.beginPath();
          ctx.arc(rx, ry, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    function drawPipesAndFittings() {
      ctx.save();
      ctx.lineCap = "round";

      // Overhead copper/iron steam pipes
      ctx.strokeStyle = "#4d5963";
      ctx.lineWidth = 14;
      ctx.beginPath();
      ctx.moveTo(110, 145);
      ctx.lineTo(420, 145);
      ctx.lineTo(420, 115);
      ctx.moveTo(860, 115);
      ctx.lineTo(860, 145);
      ctx.lineTo(1170, 145);
      ctx.stroke();

      // Pipe highlight
      ctx.strokeStyle = "rgba(180, 205, 220, 0.3)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(110, 141);
      ctx.lineTo(416, 141);
      ctx.moveTo(864, 141);
      ctx.lineTo(1170, 141);
      ctx.stroke();

      // Brass valve wheels
      const valves = [
        { x: 210, y: 145 },
        { x: 1070, y: 145 },
      ];
      for (const v of valves) {
        ctx.strokeStyle = "#c99a49";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(v.x, v.y, 14, 0, Math.PI * 2);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(v.x - 14, v.y);
        ctx.lineTo(v.x + 14, v.y);
        ctx.moveTo(v.x, v.y - 14);
        ctx.lineTo(v.x, v.y + 14);
        ctx.stroke();
      }
      ctx.restore();
    }

    function drawRopes() {
      const sway = Math.sin(state.ambient.time * 1.4) * 8;
      ctx.save();
      ctx.strokeStyle = "#8c6d46";
      ctx.lineWidth = 4;

      // Left hanging rope
      ctx.beginPath();
      ctx.moveTo(145, 95);
      ctx.quadraticCurveTo(155 + sway, 240, 140 + sway * 1.4, 340);
      ctx.stroke();

      // Right hanging rope
      ctx.beginPath();
      ctx.moveTo(WORLD_WIDTH - 145, 95);
      ctx.quadraticCurveTo(WORLD_WIDTH - 155 - sway, 250, WORLD_WIDTH - 140 - sway * 1.4, 355);
      ctx.stroke();
      ctx.restore();
    }

    function drawTimberDeck() {
      const deckTop = WORLD_HEIGHT - 110;
      const deckGrad = ctx.createLinearGradient(0, deckTop, 0, WORLD_HEIGHT);
      deckGrad.addColorStop(0, "#5c3b24");
      deckGrad.addColorStop(0.25, "#472c1a");
      deckGrad.addColorStop(1, "#26160c");

      ctx.fillStyle = deckGrad;
      ctx.fillRect(90, deckTop, WORLD_WIDTH - 180, 110);

      // Deck top edge highlight
      ctx.fillStyle = "rgba(222, 168, 108, 0.28)";
      ctx.fillRect(90, deckTop, WORLD_WIDTH - 180, 4);

      // Plank seams
      ctx.strokeStyle = "rgba(20, 10, 5, 0.65)";
      ctx.lineWidth = 2;
      for (let x = 160; x < WORLD_WIDTH - 120; x += 95) {
        ctx.beginPath();
        ctx.moveTo(x, deckTop);
        ctx.lineTo(x - 18, WORLD_HEIGHT);
        ctx.stroke();
      }
    }

    function drawBubbles() {
      const t = state.ambient.time;
      ctx.save();
      for (const b of state.ambient.bubbles) {
        const bx = b.x + Math.sin(t * 2 + b.phase) * b.swayAmp;
        ctx.strokeStyle = "rgba(175, 230, 255, 0.45)";
        ctx.fillStyle = "rgba(175, 230, 255, 0.12)";
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(bx, b.y, b.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      for (const p of state.ambient.airflowParticles) {
        const alpha = Math.max(0, p.life / p.maxLife);
        ctx.fillStyle = `rgba(140, 224, 255, ${alpha})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    function drawAirBladder() {
      const cx = 640;
      const cy = 280;
      const fillRatio = Math.max(0, Math.min(1, state.air.current / state.air.max));
      const pulse = 1 + Math.sin(state.ambient.time * 2.5) * 0.025;
      const rx = (56 + fillRatio * 18) * pulse;
      const ry = (38 + fillRatio * 12) * pulse;

      ctx.save();
      // Leather/canvas bladder body
      const bladderGrad = ctx.createRadialGradient(cx - 14, cy - 12, 8, cx, cy, rx);
      bladderGrad.addColorStop(0, "#d9a96c");
      bladderGrad.addColorStop(0.65, "#9c6b3b");
      bladderGrad.addColorStop(1, "#5c3b1e");

      ctx.fillStyle = bladderGrad;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();

      // Brass strapping & top valve
      ctx.strokeStyle = "#c99a49";
      ctx.lineWidth = 4;
      ctx.stroke();

      ctx.fillStyle = "#c99a49";
      ctx.fillRect(cx - 12, cy - ry - 10, 24, 12);

      // Air level indicator bar
      ctx.fillStyle = "rgba(10, 20, 34, 0.75)";
      ctx.fillRect(cx - 32, cy - 6, 64, 12);
      ctx.fillStyle = "#6ed3ff";
      ctx.fillRect(cx - 30, cy - 4, 60 * fillRatio, 8);
      ctx.restore();
    }

    function drawLinkedPipesAndAirflow() {
      const t = state.ambient.time;
      const pipeSegments = [
        // Port bellows (320, 520) -> Port hearth (480, 480)
        { x1: 320, y1: 520, x2: 480, y2: 520 },
        { x1: 480, y1: 520, x2: 480, y2: 480 },
        // Starboard bellows (960, 520) -> Starboard hearth (800, 480)
        { x1: 960, y1: 520, x2: 800, y2: 520 },
        { x1: 800, y1: 520, x2: 800, y2: 480 },
        // Air bladder (640, 280) -> Port & Starboard bellows
        { x1: 640, y1: 320, x2: 320, y2: 320 },
        { x1: 320, y1: 320, x2: 320, y2: 480 },
        { x1: 640, y1: 320, x2: 960, y2: 320 },
        { x1: 960, y1: 320, x2: 960, y2: 480 },
      ];

      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      // Pipe outer casing
      ctx.strokeStyle = "#53626e";
      ctx.lineWidth = 12;
      ctx.beginPath();
      for (const s of pipeSegments) {
        ctx.moveTo(s.x1, s.y1);
        ctx.lineTo(s.x2, s.y2);
      }
      ctx.stroke();

      // Pipe inner highlight
      ctx.strokeStyle = "rgba(190, 220, 240, 0.28)";
      ctx.lineWidth = 3;
      ctx.stroke();

      // Animated airflow pulses along horizontal feed pipes
      ctx.fillStyle = "#8ce0ff";
      const flowOffset = (t * 70) % 40;
      for (let x = 340 + flowOffset; x < 470; x += 40) {
        ctx.beginPath();
        ctx.arc(x, 520, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
      for (let x = 940 - flowOffset; x > 810; x -= 40) {
        ctx.beginPath();
        ctx.arc(x, 520, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    function drawBellows() {
      ctx.save();
      for (const b of state.bellows.items) {
        const squeeze = b.compression * 26;
        const topY = b.y - b.height * 0.5 + squeeze;
        const bottomY = b.y + b.height * 0.5;
        const leftX = b.x - b.width * 0.5;

        // Accordion leather folds
        ctx.fillStyle = "#7a4424";
        ctx.strokeStyle = "#3d1e0d";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(leftX + 12, topY);
        ctx.lineTo(leftX + b.width - 12, topY);
        ctx.lineTo(leftX + b.width - 4, bottomY);
        ctx.lineTo(leftX + 4, bottomY);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Top & bottom wooden paddles
        ctx.fillStyle = b.active ? "#f7d794" : "#b87a3d";
        ctx.fillRect(leftX, topY - 8, b.width, 10);
        ctx.fillRect(leftX, bottomY - 4, b.width, 10);

        // Brass nozzle
        ctx.fillStyle = "#c99a49";
        const nozzleX = b.x < 640 ? leftX + b.width : leftX - 14;
        ctx.fillRect(nozzleX, bottomY - 16, 14, 12);

        // Cooldown indicator bar under bellows
        if (b.cooldownTimer > 0) {
          const ratio = b.cooldownTimer / BELLOWS_COOLDOWN;
          ctx.fillStyle = "rgba(10, 16, 24, 0.8)";
          ctx.fillRect(leftX + 10, bottomY + 12, b.width - 20, 6);
          ctx.fillStyle = "#6ed3ff";
          ctx.fillRect(leftX + 12, bottomY + 13, (b.width - 24) * (1 - ratio), 4);
        }
      }
      ctx.restore();
    }

    function drawBellowsControl() {
      if (state.gameStatus.phase !== "playing") {
        return;
      }

      const anyActive = state.bellows.items.some((b) => b.active);
      const maxCooldown = Math.max(...state.bellows.items.map((b) => b.cooldownTimer));
      const onCooldown = maxCooldown > 0;
      const pressOffset = anyActive ? 2 : 0;

      const { x, y, width, height } = BELLOWS_CONTROL;

      ctx.save();
      ctx.fillStyle = anyActive
        ? "#e7be6a"
        : onCooldown
          ? "rgba(42, 58, 76, 0.9)"
          : "rgba(24, 42, 66, 0.92)";
      ctx.strokeStyle = anyActive ? "#fff2c6" : "#c99a49";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(x, y + pressOffset, width, height, 8);
      ctx.fill();
      ctx.stroke();

      // Cooldown progress fill
      if (onCooldown) {
        const readyRatio = 1 - maxCooldown / BELLOWS_COOLDOWN;
        ctx.fillStyle = "rgba(110, 211, 255, 0.28)";
        ctx.beginPath();
        ctx.roundRect(x + 2, y + pressOffset + 2, (width - 4) * readyRatio, height - 4, 6);
        ctx.fill();
      }

      ctx.fillStyle = anyActive ? "#1a1207" : "#f4e8d1";
      ctx.font = "bold 15px Georgia, serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("PUMP BELLOWS [SPACE]", x + width * 0.5, y + pressOffset + height * 0.5);

      if (state.air.lowAirNoticeTimer > 0) {
        ctx.fillStyle = "#ff8a7a";
        ctx.font = "bold 14px Georgia, serif";
        ctx.fillText(
          "Insufficient air! Wait for the bladder to refill.",
          x + width * 0.5,
          y - 16
        );
      }
      ctx.restore();
    }

    function drawHud() {
      if (state.gameStatus.phase !== "playing" && state.gameStatus.phase !== "paused") {
        return;
      }

      ctx.save();

      // 1. Top-Left: Air Remaining & Bellows Activation Count
      const leftX = 24;
      const topY = 16;
      const leftW = 260;
      const panelH = 68;
      const airRatio = Math.max(0, Math.min(1, state.air.current / state.air.max));
      const airPct = Math.round(airRatio * 100);

      ctx.fillStyle = "rgba(10, 22, 38, 0.88)";
      ctx.strokeStyle = "#c99a49";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(leftX, topY, leftW, panelH, 8);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#f4e8d1";
      ctx.font = "bold 13px Georgia, serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(`AIR: ${Math.floor(state.air.current)}/${state.air.max} (${airPct}%)`, leftX + 12, topY + 8);

      ctx.fillStyle = "rgba(6, 14, 24, 0.9)";
      ctx.fillRect(leftX + 12, topY + 27, leftW - 24, 10);
      ctx.fillStyle = airRatio > 0.25 ? "#6ed3ff" : "#ff6b57";
      ctx.fillRect(leftX + 13, topY + 28, (leftW - 26) * airRatio, 8);

      ctx.fillStyle = "#d6c7ae";
      ctx.font = "bold 12px Georgia, serif";
      ctx.fillText(`BELLOWS PUMPS: ${state.gameStatus.pumpsCount}`, leftX + 12, topY + 44);

      // 2. Top-Center: Level, Objective Progress & Game Status
      const centerW = 340;
      const centerX = WORLD_WIDTH * 0.5 - centerW * 0.5;
      const progressRatio = Math.max(
        0,
        Math.min(1, state.level.holdTime / state.level.targetHoldTime)
      );

      ctx.fillStyle = "rgba(10, 22, 38, 0.88)";
      ctx.strokeStyle = "#c99a49";
      ctx.beginPath();
      ctx.roundRect(centerX, topY, centerW, panelH, 8);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#f7d794";
      ctx.font = "bold 14px Georgia, serif";
      ctx.textAlign = "center";
      ctx.fillText(
        `LEVEL ${state.level.number}: ${state.level.name.toUpperCase()}`,
        WORLD_WIDTH * 0.5,
        topY + 8
      );

      ctx.fillStyle = "rgba(6, 14, 24, 0.9)";
      ctx.fillRect(centerX + 16, topY + 28, centerW - 32, 10);
      ctx.fillStyle = "#5cd68d";
      ctx.fillRect(centerX + 17, topY + 29, (centerW - 34) * progressRatio, 8);

      ctx.fillStyle = "#d6c7ae";
      ctx.font = "12px Georgia, serif";
      ctx.fillText(
        `HOLD SAFE: ${state.level.holdTime.toFixed(1)} / ${state.level.targetHoldTime}s  •  ${state.gameStatus.phase.toUpperCase()}`,
        WORLD_WIDTH * 0.5,
        topY + 44
      );

      // 3. Top-Right: Both Hearth Temperatures
      const rightW = 280;
      const rightX = WORLD_WIDTH - rightW - 24;

      ctx.fillStyle = "rgba(10, 22, 38, 0.88)";
      ctx.strokeStyle = "#c99a49";
      ctx.beginPath();
      ctx.roundRect(rightX, topY, rightW, panelH, 8);
      ctx.fill();
      ctx.stroke();

      const portHearth = state.hearths.items[0];
      const stbdHearth = state.hearths.items[1];
      const hearthRows = [
        { label: "PORT HEARTH", hearth: portHearth, yOffset: 12 },
        { label: "STBD HEARTH", hearth: stbdHearth, yOffset: 40 },
      ];

      for (const row of hearthRows) {
        if (!row.hearth) continue;
        const ratio = Math.max(0, Math.min(1, row.hearth.heat / row.hearth.maxHeat));
        const color =
          row.hearth.heat >= HEARTH_OVERHEAT
            ? "#ff4d4d"
            : row.hearth.heat >= HEARTH_MIN_SAFE
              ? "#ff8c2b"
              : "#3a9bdc";

        ctx.fillStyle = "#f4e8d1";
        ctx.font = "bold 12px Georgia, serif";
        ctx.textAlign = "left";
        ctx.fillText(`${row.label}: ${Math.round(row.hearth.heat)}°`, rightX + 12, topY + row.yOffset);

        ctx.fillStyle = "rgba(6, 14, 24, 0.9)";
        ctx.fillRect(rightX + 148, topY + row.yOffset + 2, 118, 10);
        ctx.fillStyle = color;
        ctx.fillRect(rightX + 149, topY + row.yOffset + 3, 116 * ratio, 8);
      }

      // 4. Short Feedback Banner (below center HUD, clear of machinery)
      if (state.gameStatus.feedback.timer > 0 && state.gameStatus.feedback.message) {
        const toneColors = {
          info: "#6ed3ff",
          success: "#7ee8a2",
          warning: "#ffd166",
          danger: "#ff7b6b",
        };
        const bannerColor = toneColors[state.gameStatus.feedback.tone] || "#f4e8d1";

        ctx.fillStyle = "rgba(8, 18, 32, 0.9)";
        ctx.strokeStyle = bannerColor;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(WORLD_WIDTH * 0.5 - 210, topY + panelH + 8, 420, 28, 6);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = bannerColor;
        ctx.font = "bold 13px Georgia, serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(state.gameStatus.feedback.message, WORLD_WIDTH * 0.5, topY + panelH + 22);
      }

      // 5. Bottom-Right: Pause & Restart controls
      const hudButtons = [
        { rect: PAUSE_BTN, label: state.gameStatus.phase === "paused" ? "RESUME [P]" : "PAUSE [P]" },
        { rect: RESTART_BTN, label: "RESTART [R]" },
      ];
      for (const btn of hudButtons) {
        ctx.fillStyle = "rgba(10, 22, 38, 0.9)";
        ctx.strokeStyle = "#c99a49";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(btn.rect.x, btn.rect.y, btn.rect.width, btn.rect.height, 6);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "#f4e8d1";
        ctx.font = "bold 11px Georgia, serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(
          btn.label,
          btn.rect.x + btn.rect.width * 0.5,
          btn.rect.y + btn.rect.height * 0.5
        );
      }

      // 6. Bottom-Left: Brief Controls Panel
      ctx.fillStyle = "rgba(10, 22, 38, 0.88)";
      ctx.strokeStyle = "#c99a49";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(24, WORLD_HEIGHT - 56, 420, 34, 6);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#f4e8d1";
      ctx.font = "11px Georgia, serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(
        "CONTROLS: [SPACE]/Click: Pump  •  [A/D] or [←/→]: Move  •  [P]: Pause  •  [R]: Restart",
        34,
        WORLD_HEIGHT - 39
      );

      ctx.restore();
    }

    function drawHearths() {
      const t = state.ambient.time;
      ctx.save();
      for (const h of state.hearths.items) {
        const leftX = h.x - h.width * 0.5;
        const topY = h.y - h.height * 0.5;
        const heatRatio = Math.max(0, Math.min(1, h.heat / h.maxHeat));

        // Iron forge housing
        const forgeGrad = ctx.createLinearGradient(leftX, topY, leftX, topY + h.height);
        forgeGrad.addColorStop(0, "#3b4248");
        forgeGrad.addColorStop(1, "#1e2226");
        ctx.fillStyle = forgeGrad;
        ctx.fillRect(leftX, topY, h.width, h.height);
        ctx.strokeStyle = "#6c7680";
        ctx.lineWidth = 3;
        ctx.strokeRect(leftX, topY, h.width, h.height);

        // Glowing firebox opening with smooth cool-blue -> warm-orange -> bright-forge transition
        const flicker = 0.92 + Math.sin(t * 8 + h.x) * 0.08;
        const fireGrad = ctx.createRadialGradient(h.x, h.y + 12, 4, h.x, h.y + 12, 34 * flicker);

        if (heatRatio < 0.25) {
          fireGrad.addColorStop(0, "#a8e6ff");
          fireGrad.addColorStop(0.5, "#3a9bdc");
          fireGrad.addColorStop(1, "rgba(18, 60, 110, 0)");
        } else if (heatRatio < 0.88) {
          fireGrad.addColorStop(0, "#ffe08a");
          fireGrad.addColorStop(0.48, "#ff7b1c");
          fireGrad.addColorStop(1, "rgba(180, 30, 10, 0)");
        } else {
          fireGrad.addColorStop(0, "#ffffff");
          fireGrad.addColorStop(0.45, "#fff2a6");
          fireGrad.addColorStop(0.8, "#ff8c2b");
          fireGrad.addColorStop(1, "rgba(255, 60, 20, 0)");
        }

        ctx.fillStyle = "#170b06";
        ctx.fillRect(leftX + 18, topY + 28, h.width - 36, h.height - 42);
        ctx.fillStyle = fireGrad;
        ctx.beginPath();
        ctx.arc(h.x, h.y + 14, 28 * flicker, 0, Math.PI * 2);
        ctx.fill();

        // Heat indicator bar above hearth with min-safe & overheat markers
        const barX = leftX + 6;
        const barY = topY - 20;
        const barW = h.width - 12;
        ctx.fillStyle = "rgba(10, 16, 24, 0.85)";
        ctx.fillRect(barX, barY, barW, 10);

        let barColor = "#3a9bdc";
        if (h.heat >= HEARTH_OVERHEAT) {
          barColor = "#ff4d4d";
        } else if (h.heat >= HEARTH_MIN_SAFE) {
          barColor = "#ff8c2b";
        }
        ctx.fillStyle = barColor;
        ctx.fillRect(barX + 2, barY + 2, (barW - 4) * heatRatio, 6);

        // Threshold tick marks
        ctx.fillStyle = "rgba(244, 232, 209, 0.7)";
        ctx.fillRect(barX + 2 + (barW - 4) * (HEARTH_MIN_SAFE / h.maxHeat), barY, 1.5, 10);
        ctx.fillRect(barX + 2 + (barW - 4) * (HEARTH_OVERHEAT / h.maxHeat), barY, 1.5, 10);

        // Numeric temperature & status label
        ctx.fillStyle = "#f4e8d1";
        ctx.font = "bold 11px Georgia, serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "bottom";
        const statusText =
          h.heat < HEARTH_MIN_SAFE ? "COLD" : h.heat >= HEARTH_OVERHEAT ? "OVERHEAT" : "SAFE";
        ctx.fillText(`${Math.round(h.heat)}° ${statusText}`, h.x, barY - 3);
      }
      ctx.restore();
    }

    function drawConveyors() {
      const t = state.ambient.time;
      const isWarning = state.gameStatus.phase === "playing" && state.gameStatus.pumpsCount % 3 === 2;
      const isFlashing = state.conveyors.reversalFlashTimer > 0;

      ctx.save();
      for (const lane of state.conveyors.lanes) {
        // Conveyor belt frame
        ctx.fillStyle = isFlashing ? "#3c4b59" : "#2b333b";
        ctx.fillRect(lane.x, lane.y, lane.width, lane.height);
        ctx.strokeStyle = isFlashing ? "#6ed3ff" : isWarning ? "#ffd166" : "#7a8691";
        ctx.lineWidth = isFlashing || isWarning ? 2.5 : 2;
        ctx.strokeRect(lane.x, lane.y, lane.width, lane.height);

        // Moving belt cleats
        const offset = ((t * state.conveyors.speed * lane.direction) % 24 + 24) % 24;
        ctx.fillStyle = "#c99a49";
        for (let x = lane.x + offset; x < lane.x + lane.width - 4; x += 24) {
          ctx.fillRect(x, lane.y + 4, 4, lane.height - 8);
        }

        // Visible direction arrows
        const arrowChar = lane.direction > 0 ? "▶" : "◀";
        ctx.fillStyle = isFlashing ? "#6ed3ff" : "#f4e8d1";
        ctx.font = "bold 12px Georgia, serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        for (let ax = lane.x + 36; ax < lane.x + lane.width - 20; ax += 64) {
          ctx.fillText(arrowChar, ax, lane.y + lane.height * 0.5);
        }

        if (isWarning) {
          ctx.fillStyle = "#ffd166";
          ctx.font = "bold 11px Georgia, serif";
          ctx.fillText("NEXT PUMP: REVERSAL", lane.x + lane.width * 0.5, lane.y - 12);
        }
      }

      // Supported cargo/coal crates moving along the conveyors
      for (const item of state.conveyors.items) {
        ctx.fillStyle = "#7a4e2a";
        ctx.strokeStyle = "#f4e8d1";
        ctx.lineWidth = 1.5;
        ctx.fillRect(item.x, item.y, item.width, item.height);
        ctx.strokeRect(item.x, item.y, item.width, item.height);
      }
      ctx.restore();
    }

    function drawCannonBallast() {
      const cx = 640 + state.ballast.tilt * 180;
      const cy = 580;

      ctx.save();
      // Wooden rail track
      ctx.fillStyle = "#2d1d12";
      ctx.fillRect(420, cy + 20, 440, 10);

      // Clear warning zone before moving ballast enters critical center area
      if (state.ballast.warningActive) {
        const pulse = 0.35 + Math.abs(Math.sin(state.ambient.time * 8)) * 0.4;
        ctx.fillStyle = `rgba(255, 193, 7, ${pulse * 0.35})`;
        ctx.fillRect(540, cy - 32, 200, 62);
        ctx.strokeStyle = `rgba(255, 193, 7, ${pulse})`;
        ctx.lineWidth = 2;
        ctx.strokeRect(540, cy - 32, 200, 62);

        ctx.fillStyle = "#ffd166";
        ctx.font = "bold 12px Georgia, serif";
        ctx.textAlign = "center";
        ctx.fillText("⚠ BALLAST CROSSING", 640, cy - 38);
      }

      // Cannon carriage
      ctx.fillStyle = "#6e4726";
      ctx.fillRect(cx - 36, cy, 72, 22);

      // Iron cannon barrel
      const barrelGrad = ctx.createLinearGradient(cx - 42, cy - 22, cx - 42, cy + 4);
      barrelGrad.addColorStop(0, "#5c6670");
      barrelGrad.addColorStop(0.5, "#2f353b");
      barrelGrad.addColorStop(1, "#181c20");
      ctx.fillStyle = barrelGrad;
      ctx.beginPath();
      ctx.roundRect(cx - 42, cy - 20, 84, 24, 8);
      ctx.fill();

      // Carriage wheels
      ctx.fillStyle = "#1c140e";
      ctx.beginPath();
      ctx.arc(cx - 22, cy + 22, 9, 0, Math.PI * 2);
      ctx.arc(cx + 22, cy + 22, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    function drawPlayer() {
      if (state.gameStatus.phase !== "playing") {
        return;
      }

      // Blink briefly during post-collision invulnerability
      if (state.ballast.hitCooldown > 0 && Math.floor(state.ballast.hitCooldown * 10) % 2 === 0) {
        return;
      }

      const p = state.player;
      const x = p.x - p.width * 0.5;
      const y = p.y - p.height * 0.5;

      ctx.save();
      // Diver/engineer coat
      ctx.fillStyle = "#2f5d7c";
      ctx.strokeStyle = "#f4e8d1";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(x + 6, y + 20, p.width - 12, p.height - 20, 8);
      ctx.fill();
      ctx.stroke();

      // Brass diving helmet
      ctx.fillStyle = "#c99a49";
      ctx.beginPath();
      ctx.arc(p.x, y + 14, 15, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Helmet visor
      ctx.fillStyle = "#8ce0ff";
      ctx.beginPath();
      ctx.arc(p.x, y + 14, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    function render() {
      // Clear full physical canvas
      ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
      ctx.fillStyle = "#060e1a";
      ctx.fillRect(0, 0, view.width, view.height);

      // Apply logical world transform
      ctx.setTransform(
        view.dpr * view.scale,
        0,
        0,
        view.dpr * view.scale,
        view.dpr * view.offsetX,
        view.dpr * view.offsetY
      );

      drawOceanBackdrop();
      drawLightShafts();
      drawHullAndRibs();
      drawPortholes();
      drawPipesAndFittings();
      drawRopes();
      drawTimberDeck();
      drawLinkedPipesAndAirflow();
      drawAirBladder();
      drawConveyors();
      drawHearths();
      drawBellows();
      drawCannonBallast();
      drawPlayer();
      drawBubbles();
      drawBellowsControl();
    function drawTutorial() {
      if (!state.tutorial.active || state.gameStatus.phase !== "playing") {
        return;
      }

      const steps = [
        {
          text: "1/4: Press SPACE or click a Bellows to pump air.",
          hint: "Hint: Use SPACE or click 'PUMP BELLOWS' at the bottom.",
          targets: [
            { x: 254, y: 472, w: 132, h: 96 },
            { x: 894, y: 472, w: 132, h: 96 },
          ],
        },
        {
          text: "2/4: Watch your Air Bladder gauge—each pump uses air.",
          hint: "Hint: Air refills automatically when you pause pumping.",
          targets: [{ x: 22, y: 14, w: 264, h: 72 }],
        },
        {
          text: "3/4: Pump again to supply both linked forge hearths.",
          hint: "Hint: Press SPACE to stoke both hearths at once.",
          targets: [
            { x: 424, y: 424, w: 112, h: 112 },
            { x: 744, y: 424, w: 112, h: 112 },
          ],
        },
        {
          text: "4/4: Keep both hearths in the SAFE zone (25°–88°).",
          hint: "Hint: Watch the top-right Hearth gauges.",
          targets: [{ x: WORLD_WIDTH - 306, y: 14, w: 284, h: 72 }],
        },
      ];

      const current = steps[state.tutorial.step];
      if (!current) return;

      const pulse = 0.55 + Math.abs(Math.sin(state.ambient.time * 5)) * 0.45;
      const bounce = Math.sin(state.ambient.time * 6) * 5;

      ctx.save();

      // Highlighted outlines & pulsing arrows on targets
      for (const t of current.targets) {
        ctx.strokeStyle = `rgba(255, 215, 102, ${pulse})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.roundRect(t.x, t.y, t.w, t.h, 8);
        ctx.stroke();

        // Pointing arrow above/below target
        const arrowX = t.x + t.w * 0.5;
        const isTopHud = t.y < 100;
        const arrowY = isTopHud ? t.y + t.h + 16 + bounce : t.y - 16 - bounce;
        ctx.fillStyle = "#ffd166";
        ctx.font = "bold 18px Georgia, serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(isTopHud ? "▲" : "▼", arrowX, arrowY);
      }

      // Friendly tutorial panel (top-left below Air HUD)
      const panelX = 24;
      const panelY = 102;
      const panelW = 340;
      const panelH = 76;

      ctx.fillStyle = "rgba(10, 22, 38, 0.92)";
      ctx.strokeStyle = "#ffd166";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(panelX, panelY, panelW, panelH, 8);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#f4e8d1";
      ctx.font = "bold 12px Georgia, serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(current.text, panelX + 12, panelY + 12);

      if (state.tutorial.stepTimer > 6.0) {
        ctx.fillStyle = "#ffd166";
        ctx.font = "italic 11px Georgia, serif";
        ctx.fillText(current.hint, panelX + 12, panelY + 32);
      }

      // Skip Tutorial button
      ctx.fillStyle = "rgba(255, 255, 255, 0.1)";
      ctx.strokeStyle = "#c99a49";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(
        TUTORIAL_SKIP_BTN.x,
        TUTORIAL_SKIP_BTN.y,
        TUTORIAL_SKIP_BTN.width,
        TUTORIAL_SKIP_BTN.height,
        4
      );
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#d6c7ae";
      ctx.font = "bold 11px Georgia, serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        "Skip Tutorial",
        TUTORIAL_SKIP_BTN.x + TUTORIAL_SKIP_BTN.width * 0.5,
        TUTORIAL_SKIP_BTN.y + TUTORIAL_SKIP_BTN.height * 0.5
      );

      ctx.restore();
    }

      drawHud();
      drawTutorial();
      drawLevelIntro();
      drawPauseOverlay();
      drawEndScreen();
    }

    function drawPauseOverlay() {
      if (state.gameStatus.phase !== "paused") {
        return;
      }

      ctx.save();
      ctx.fillStyle = "rgba(6, 14, 26, 0.72)";
      ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);

      const cardW = 360;
      const cardH = 160;
      const cardX = WORLD_WIDTH * 0.5 - cardW * 0.5;
      const cardY = WORLD_HEIGHT * 0.5 - cardH * 0.5;

      ctx.fillStyle = "rgba(14, 28, 48, 0.96)";
      ctx.strokeStyle = "#c99a49";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(cardX, cardY, cardW, cardH, 12);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#f7d794";
      ctx.font = "bold 26px Georgia, serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("PAUSED", WORLD_WIDTH * 0.5, cardY + 54);

      ctx.fillStyle = "#d6c7ae";
      ctx.font = "14px Georgia, serif";
      ctx.fillText("Press P / Esc to Resume  •  Press R to Restart", WORLD_WIDTH * 0.5, cardY + 104);
      ctx.restore();
    }

    function drawLevelIntro() {
      if (state.gameStatus.phase !== "playing" || state.level.introTimer <= 0) {
        return;
      }

      ctx.save();
      ctx.fillStyle = "rgba(10, 22, 38, 0.92)";
      ctx.strokeStyle = "#f7d794";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(WORLD_WIDTH * 0.5 - 270, 128, 540, 62, 8);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#f7d794";
      ctx.font = "bold 15px Georgia, serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        `LEVEL ${state.level.number}: ${state.level.name.toUpperCase()}`,
        WORLD_WIDTH * 0.5,
        148
      );

      ctx.fillStyle = "#d6c7ae";
      ctx.font = "13px Georgia, serif";
      const introText =
        state.level.number >= 3
          ? `FINAL CHALLENGE: Hold both hearths safe for ${state.level.targetHoldTime}s amid faster ballast!`
          : "Watch the moving cannon ballast. Every 3rd pump reverses conveyors!";
      ctx.fillText(introText, WORLD_WIDTH * 0.5, 170);
      ctx.restore();
    }

    function drawEndScreen() {
      const phase = state.gameStatus.phase;
      if (phase !== "levelcomplete" && phase !== "gameover") {
        return;
      }

      const isWin = phase === "levelcomplete";
      const isFinalVictory = isWin && state.level.number >= 3;
      const cardW = 460;
      const cardH = 220;
      const cardX = WORLD_WIDTH * 0.5 - cardW * 0.5;
      const cardY = WORLD_HEIGHT * 0.5 - cardH * 0.5;

      ctx.save();
      ctx.fillStyle = "rgba(6, 14, 26, 0.72)";
      ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);

      ctx.fillStyle = "rgba(14, 28, 48, 0.96)";
      ctx.strokeStyle = isWin ? "#5cd68d" : "#ff6b57";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(cardX, cardY, cardW, cardH, 12);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isWin ? "#f7d794" : "#ff8a7a";
      ctx.font = "bold 28px Georgia, serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        isFinalVictory
          ? "Victory! Galleon Mastered!"
          : isWin
            ? `Level ${state.level.number} Complete!`
            : "Voyage Failed",
        WORLD_WIDTH * 0.5,
        cardY + 54
      );

      const cfg = LEVEL_CONFIGS[state.level.number] || LEVEL_CONFIGS[1];
      const nextCfg = LEVEL_CONFIGS[state.level.number + 1];

      ctx.fillStyle = "#f4e8d1";
      ctx.font = "16px Georgia, serif";
      ctx.fillText(
        isFinalVictory
          ? "You conquered the Abyssal Tempest!"
          : isWin
            ? `Next: Level ${state.level.number + 1} (${nextCfg ? nextCfg.name : ""})`
            : state.gameStatus.failureReason || "A forge hearth failed.",
        WORLD_WIDTH * 0.5,
        cardY + 94
      );

      if (isWin && !isFinalVictory && cfg.nextObjective) {
        ctx.fillStyle = "#d6c7ae";
        ctx.font = "13px Georgia, serif";
        ctx.fillText(cfg.nextObjective, WORLD_WIDTH * 0.5, cardY + 120);
      }

      // Action button (Continue / Retry Level)
      ctx.fillStyle = isWin ? "#e7be6a" : "#ff7b6b";
      ctx.strokeStyle = "#fff2c6";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(
        END_SCREEN_BTN.x,
        END_SCREEN_BTN.y,
        END_SCREEN_BTN.width,
        END_SCREEN_BTN.height,
        8
      );
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#1a1207";
      ctx.font = "bold 16px Georgia, serif";
      ctx.fillText(
        isFinalVictory ? "Play Again" : isWin ? "Continue" : "Retry Level",
        WORLD_WIDTH * 0.5,
        END_SCREEN_BTN.y + END_SCREEN_BTN.height * 0.5
      );
      ctx.restore();
    }

    function gameLoop(timestamp) {
      if (lastTimestamp === 0) {
        lastTimestamp = timestamp;
      }

      const rawDt = (timestamp - lastTimestamp) / 1000;
      const dt = Math.min(Math.max(rawDt, 0), MAX_DELTA_TIME);
      lastTimestamp = timestamp;

      update(dt);
      render();

      animationFrameId = window.requestAnimationFrame(gameLoop);
    }

    function startLoop() {
      if (animationFrameId !== null) {
        window.cancelAnimationFrame(animationFrameId);
      }
      lastTimestamp = 0;
      animationFrameId = window.requestAnimationFrame(gameLoop);
    }

    startButton.addEventListener("click", () => {
      initAudio();
      resetGameState("playing");
      startScreen.classList.add("hidden");
    });

    window.addEventListener("keydown", (e) => {
      initAudio();
      if (e.code === "KeyP" || e.code === "Escape") {
        if (!e.repeat) togglePause();
      } else if (e.code === "KeyR") {
        if (!e.repeat && state.gameStatus.phase !== "start") {
          const targetLevel =
            state.gameStatus.phase === "levelcomplete" && state.level.number >= 3
              ? 1
              : state.level.number;
          restartLevel(targetLevel);
        }
      } else if (e.code === "ArrowLeft" || e.code === "KeyA") {
        if (state.gameStatus.phase !== "start") e.preventDefault();
        input.left = true;
      } else if (e.code === "ArrowRight" || e.code === "KeyD") {
        if (state.gameStatus.phase !== "start") e.preventDefault();
        input.right = true;
      } else if (e.code === "Space") {
        e.preventDefault();
        if (e.repeat || input.spaceHeld) {
          return;
        }
        input.spaceHeld = true;
        activateBellows("all");
      }
    });

    window.addEventListener("keyup", (e) => {
      if (e.code === "ArrowLeft" || e.code === "KeyA") {
        input.left = false;
      } else if (e.code === "ArrowRight" || e.code === "KeyD") {
        input.right = false;
      } else if (e.code === "Space") {
        input.spaceHeld = false;
        releaseBellows();
      }
    });

    canvas.addEventListener("pointerdown", (e) => {
      initAudio();
      const worldPos = screenToWorld(e.clientX, e.clientY);

      if (
        (state.gameStatus.phase === "playing" || state.gameStatus.phase === "paused") &&
        isPointInRect(
          worldPos.x,
          worldPos.y,
          PAUSE_BTN.x,
          PAUSE_BTN.y,
          PAUSE_BTN.width,
          PAUSE_BTN.height
        )
      ) {
        togglePause();
        return;
      }

      if (
        (state.gameStatus.phase === "playing" || state.gameStatus.phase === "paused") &&
        isPointInRect(
          worldPos.x,
          worldPos.y,
          RESTART_BTN.x,
          RESTART_BTN.y,
          RESTART_BTN.width,
          RESTART_BTN.height
        )
      ) {
        restartLevel(state.level.number);
        return;
      }

      if (
        (state.gameStatus.phase === "levelcomplete" || state.gameStatus.phase === "gameover") &&
        state.gameStatus.endScreenLockTimer <= 0 &&
        isPointInRect(
          worldPos.x,
          worldPos.y,
          END_SCREEN_BTN.x,
          END_SCREEN_BTN.y,
          END_SCREEN_BTN.width,
          END_SCREEN_BTN.height
        )
      ) {
        const nextLevel =
          state.gameStatus.phase === "levelcomplete"
            ? state.level.number >= 3
              ? 1
              : state.level.number + 1
            : state.level.number;
        resetLevel(nextLevel);
        resetPlayer();
        resetShipSystems();
        state.gameStatus.phase = "playing";
        return;
      }

      if (state.gameStatus.phase !== "playing" || input.pointerHeld) {
        return;
      }

      if (
        state.tutorial.active &&
        isPointInRect(
          worldPos.x,
          worldPos.y,
          TUTORIAL_SKIP_BTN.x,
          TUTORIAL_SKIP_BTN.y,
          TUTORIAL_SKIP_BTN.width,
          TUTORIAL_SKIP_BTN.height
        )
      ) {
        state.tutorial.active = false;
        showFeedback("Tutorial skipped.", "info", 1.2);
        return;
      }

      if (
        isPointInRect(
          worldPos.x,
          worldPos.y,
          BELLOWS_CONTROL.x,
          BELLOWS_CONTROL.y,
          BELLOWS_CONTROL.width,
          BELLOWS_CONTROL.height
        )
      ) {
        input.pointerHeld = true;
        activateBellows("all");
        return;
      }

      for (const b of state.bellows.items) {
        if (
          isPointInRect(
            worldPos.x,
            worldPos.y,
            b.x - b.width * 0.5,
            b.y - b.height * 0.5,
            b.width,
            b.height
          )
        ) {
          input.pointerHeld = true;
          activateBellows(b.id);
          return;
        }
      }
    });

    window.addEventListener("pointerup", () => {
      if (input.pointerHeld) {
        input.pointerHeld = false;
        releaseBellows();
      }
    });

    window.addEventListener("blur", () => {
      input.spaceHeld = false;
      input.pointerHeld = false;
      releaseBellows();
    });

    window.addEventListener("resize", resizeCanvas);

    resetGameState("start");
    resizeCanvas();
    startLoop();
  }) ();
