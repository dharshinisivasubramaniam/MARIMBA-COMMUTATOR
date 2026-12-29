(() => {
  "use strict";

  // ---------------------------------------------------------------------------
  // Configuration & Constants
  // ---------------------------------------------------------------------------
  const CONFIG = Object.freeze({
    TARGET_FPS: 60,
    MAX_DELTA_TIME: 0.05, // Clamp dt (seconds) to avoid huge simulation jumps
    BACKGROUND_COLOR: "#161b22",
    GRID_COLOR: "rgba(255, 255, 255, 0.04)",
    GRID_SPACING: 48,
    ACCENT_COLOR: "#f4a261",
    TEXT_COLOR: "#e6edf3",
    MUTED_TEXT_COLOR: "#8b949e",
  });

  // ---------------------------------------------------------------------------
  // Application State
  // ---------------------------------------------------------------------------
  const state = {
    canvas: null,
    ctx: null,
    width: 0,
    height: 0,
    dpr: 1,
    isRunning: false,
    rafId: null,
    lastTimestamp: 0,
    elapsedTime: 0,
    fps: 0,
  };

  // ---------------------------------------------------------------------------
  // Viewport & Canvas Sizing
  // ---------------------------------------------------------------------------
  function resizeCanvas() {
    if (!state.canvas || !state.ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = window.innerWidth;
    const height = window.innerHeight;

    state.dpr = dpr;
    state.width = width;
    state.height = height;

    state.canvas.width = Math.floor(width * dpr);
    state.canvas.height = Math.floor(height * dpr);
    state.canvas.style.width = `${width}px`;
    state.canvas.style.height = `${height}px`;

    // Scale drawing operations so coordinates stay in CSS pixels
    state.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // ---------------------------------------------------------------------------
  // Update & Render
  // ---------------------------------------------------------------------------
  function update(dt) {
    state.elapsedTime += dt;
    if (dt > 0) {
      // Smooth FPS readout
      const instantFps = 1 / dt;
      state.fps = state.fps === 0 ? instantFps : state.fps * 0.9 + instantFps * 0.1;
    }
  }

  function renderGrid(ctx) {
    ctx.strokeStyle = CONFIG.GRID_COLOR;
    ctx.lineWidth = 1;
    ctx.beginPath();

    for (let x = 0; x <= state.width; x += CONFIG.GRID_SPACING) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, state.height);
    }

    for (let y = 0; y <= state.height; y += CONFIG.GRID_SPACING) {
      ctx.moveTo(0, y);
      ctx.lineTo(state.width, y);
    }

    ctx.stroke();
  }

  function renderPlaceholder(ctx) {
    const cx = state.width / 2;
    const cy = state.height / 2;
    const pulse = Math.sin(state.elapsedTime * 2) * 6;

    // Subtle pulsing ring to verify the loop is active
    ctx.strokeStyle = CONFIG.ACCENT_COLOR;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy - 36, 20 + pulse, 0, Math.PI * 2);
    ctx.stroke();

    // Title
    ctx.fillStyle = CONFIG.TEXT_COLOR;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "600 28px system-ui, -apple-system, sans-serif";
    ctx.fillText("MARIMBA COMMUTATOR", cx, cy + 20);

    // Subtitle / Phase status
    ctx.fillStyle = CONFIG.MUTED_TEXT_COLOR;
    ctx.font = "400 14px system-ui, -apple-system, sans-serif";
    ctx.fillText("Phase 1 Ready — Canvas & Game Loop Initialized", cx, cy + 52);

    // Compact debug HUD (top-left)
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.font = "12px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText(`Viewport: ${state.width}x${state.height} @ ${state.dpr}x`, 16, 16);
    ctx.fillText(`FPS: ${Math.round(state.fps)}`, 16, 34);
  }

  function render() {
    const ctx = state.ctx;
    if (!ctx) return;

    // Clear frame
    ctx.fillStyle = CONFIG.BACKGROUND_COLOR;
    ctx.fillRect(0, 0, state.width, state.height);

    renderGrid(ctx);
    renderPlaceholder(ctx);
  }

  // ---------------------------------------------------------------------------
  // Game Loop
  // ---------------------------------------------------------------------------
  function loop(timestamp) {
    if (!state.isRunning) return;

    if (state.lastTimestamp === 0) {
      state.lastTimestamp = timestamp;
    }

    const rawDt = (timestamp - state.lastTimestamp) / 1000;
    const dt = Math.min(rawDt, CONFIG.MAX_DELTA_TIME);
    state.lastTimestamp = timestamp;

    update(dt);
    render();

    state.rafId = window.requestAnimationFrame(loop);
  }

  function start() {
    if (state.isRunning) return;
    state.isRunning = true;
    state.lastTimestamp = 0;
    state.rafId = window.requestAnimationFrame(loop);
  }

  function stop() {
    state.isRunning = false;
    if (state.rafId !== null) {
      window.cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Initialization
  // ---------------------------------------------------------------------------
  function init() {
    const canvas = document.getElementById("game-canvas");
    if (!(canvas instanceof HTMLCanvasElement)) {
      throw new Error('Canvas element "#game-canvas" not found.');
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Could not initialize 2D rendering context.");
    }

    state.canvas = canvas;
    state.ctx = ctx;

    resizeCanvas();
    window.addEventListener("resize", resizeCanvas);

    // Pause/resume cleanly when tab visibility changes
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        stop();
      } else {
        start();
      }
    });

    start();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
