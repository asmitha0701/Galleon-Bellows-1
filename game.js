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
      consumptionRate: 0,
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

  function createInitialBellows() {
    return [
      { id: "bellows-port", x: 320, y: 500, active: false, charge: 0 },
      { id: "bellows-starboard", x: 960, y: 500, active: false, charge: 0 },
    ];
  }

  function createInitialHearths() {
    return [
      { id: "hearth-main", x: 640, y: 460, heat: 50, maxHeat: 100, fuel: 50 },
    ];
  }

  function createInitialConveyors() {
    return [
      { id: "conveyor-left", x: 180, y: 360, width: 240, height: 24, direction: 1 },
      { id: "conveyor-right", x: 860, y: 360, width: 240, height: 24, direction: -1 },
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
    state.air.consumptionRate = 0;

    state.ballast.tilt = 0;
    state.ballast.stability = state.ballast.maxStability;

    state.conveyors.lanes = createInitialConveyors();
    state.ambient.bubbles = createInitialBubbles();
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
    drawBubbles();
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

  window.addEventListener("resize", resizeCanvas);

  resetGameState("start");
  resizeCanvas();
  startLoop();
})();
