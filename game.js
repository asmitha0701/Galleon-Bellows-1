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

  function update(dt) {
    if (state.gameStatus.phase !== "playing") {
      return;
    }

    state.gameStatus.elapsedTime += dt;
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

    // Draw logical world backdrop
    const skyGradient = ctx.createLinearGradient(0, 0, 0, WORLD_HEIGHT);
    skyGradient.addColorStop(0, "#0b192c");
    skyGradient.addColorStop(0.55, "#173252");
    skyGradient.addColorStop(1, "#091524");

    ctx.fillStyle = skyGradient;
    ctx.fillRect(0, 0, WORLD_WIDTH, WORLD_HEIGHT);

    // Subtle deck/horizon guide for verifying coordinate scaling
    ctx.strokeStyle = "rgba(247, 215, 148, 0.12)";
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, WORLD_WIDTH - 2, WORLD_HEIGHT - 2);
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
