(() => {
  const canvas = document.getElementById("game-canvas");
  const ctx = canvas.getContext("2d");
  const startScreen = document.getElementById("start-screen");
  const startButton = document.getElementById("start-button");

  if (!canvas || !ctx || !startScreen || !startButton) {
    return;
  }

  let viewportWidth = 0;
  let viewportHeight = 0;

  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    viewportWidth = window.innerWidth;
    viewportHeight = window.innerHeight;

    canvas.width = Math.floor(viewportWidth * dpr);
    canvas.height = Math.floor(viewportHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    drawBackdrop();
  }

  function drawBackdrop() {
    const skyGradient = ctx.createLinearGradient(0, 0, 0, viewportHeight);
    skyGradient.addColorStop(0, "#0b192c");
    skyGradient.addColorStop(0.55, "#173252");
    skyGradient.addColorStop(1, "#091524");

    ctx.fillStyle = skyGradient;
    ctx.fillRect(0, 0, viewportWidth, viewportHeight);
  }

  startButton.addEventListener("click", () => {
    startScreen.classList.add("hidden");
  });

  window.addEventListener("resize", resizeCanvas);
  resizeCanvas();
})();
