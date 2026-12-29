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
      phase: "start", // "start" | "playing" | "paused" | "gameover"
      elapsedTime: 0,
      score: 0,
    },
    level: {
      number: 1,
      name: "Maiden Voyage",
      targetDistance: 1000,
      distanceTraveled: 0,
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
    },
    conveyors: {
      lanes: [],
      speed: 60,
    },
    ambient: {
      time: 0,
      bubbles: [],
    },
  };

  let lastTimestamp = 0;
  let animationFrameId = null;

  const input = {
    spaceHeld: false,
    pointerHeld: false,
  };

  const BELLOWS_COOLDOWN = 0.45;
  const AIR_COST_PER_BELLOWS = 12;
  const AIR_RECOVERY_RATE = 10; // Air units per second when idle
  const HEARTH_COOL_RATE = 4.5; // Heat units lost per second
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

    state.air.current = state.air.max;
    state.air.recoveryDelay = 0;
    state.air.lowAirNoticeTimer = 0;

    state.ballast.tilt = 0;
    state.ballast.stability = state.ballast.maxStability;

    state.conveyors.lanes = createInitialConveyors();
    state.ambient.bubbles = createInitialBubbles();

    input.spaceHeld = false;
    input.pointerHeld = false;
  }

  function resetLevel(levelNumber = 1) {
    state.level.number = levelNumber;
    state.level.name = levelNumber === 1 ? "Maiden Voyage" : `Voyage ${levelNumber}`;
    state.level.targetDistance = 1000 * levelNumber;
    state.level.distanceTraveled = 0;
  }

  function resetGameState(nextPhase = "start") {
    state.gameStatus.phase = nextPhase;
    state.gameStatus.elapsedTime = 0;
    state.gameStatus.score = 0;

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

      if (!activatedAny && state.air.current < AIR_COST_PER_BELLOWS) {
        state.air.lowAirNoticeTimer = 1.6;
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
    let total = 0;
    for (const h of state.hearths.items) {
      h.heat = Math.max(0, h.heat - HEARTH_COOL_RATE * dt);
      total += h.heat;
    }
    state.hearths.totalHeat = total;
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

    function updateAmbient(dt) {
      state.ambient.time += dt;
      for (const bubble of state.ambient.bubbles) {
        bubble.y -= bubble.speed * dt;
        if (bubble.y < 60) {
          bubble.y = WORLD_HEIGHT - 90;
        }
      }
    }

    function update(dt) {
      updateAmbient(dt);

      if (state.gameStatus.phase !== "playing") {
        return;
      }

      state.gameStatus.elapsedTime += dt;
      updateBellows(dt);
      updateAir(dt);
      updateHearths(dt);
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

    function drawAirHud() {
      if (state.gameStatus.phase !== "playing") {
        return;
      }

      const x = 32;
      const y = 24;
      const width = 220;
      const height = 22;
      const ratio = Math.max(0, Math.min(1, state.air.current / state.air.max));
      const pct = Math.round(ratio * 100);

      ctx.save();
      ctx.fillStyle = "rgba(12, 24, 40, 0.85)";
      ctx.strokeStyle = "#c99a49";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(x, y, width, height + 22, 6);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#f4e8d1";
      ctx.font = "bold 13px Georgia, serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(`AIR BLADDER: ${Math.floor(state.air.current)} / ${state.air.max} (${pct}%)`, x + 10, y + 6);

      ctx.fillStyle = "rgba(6, 14, 24, 0.9)";
      ctx.fillRect(x + 10, y + 24, width - 20, 10);

      ctx.fillStyle = ratio > 0.25 ? "#6ed3ff" : "#ff6b57";
      ctx.fillRect(x + 11, y + 25, (width - 22) * ratio, 8);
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
      ctx.save();
      for (const lane of state.conveyors.lanes) {
        // Conveyor belt frame
        ctx.fillStyle = "#2b333b";
        ctx.fillRect(lane.x, lane.y, lane.width, lane.height);
        ctx.strokeStyle = "#7a8691";
        ctx.lineWidth = 2;
        ctx.strokeRect(lane.x, lane.y, lane.width, lane.height);

        // Moving belt cleats
        const offset = ((t * state.conveyors.speed * lane.direction) % 24 + 24) % 24;
        ctx.fillStyle = "#c99a49";
        for (let x = lane.x + offset; x < lane.x + lane.width - 4; x += 24) {
          ctx.fillRect(x, lane.y + 4, 4, lane.height - 8);
        }
      }
      ctx.restore();
    }

    function drawCannonBallast() {
      const cx = 640 + state.ballast.tilt * 80;
      const cy = 580;

      ctx.save();
      // Wooden rail track
      ctx.fillStyle = "#2d1d12";
      ctx.fillRect(520, cy + 20, 240, 10);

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
      drawBubbles();
      drawBellowsControl();
      drawAirHud();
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
      resetGameState("playing");
      startScreen.classList.add("hidden");
    });

    window.addEventListener("keydown", (e) => {
      if (e.code === "Space") {
        e.preventDefault();
        if (e.repeat || input.spaceHeld) {
          return;
        }
        input.spaceHeld = true;
        activateBellows("all");
      }
    });

    window.addEventListener("keyup", (e) => {
      if (e.code === "Space") {
        input.spaceHeld = false;
        releaseBellows();
      }
    });

    canvas.addEventListener("pointerdown", (e) => {
      if (state.gameStatus.phase !== "playing" || input.pointerHeld) {
        return;
      }

      const worldPos = screenToWorld(e.clientX, e.clientY);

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
