(() => {
  "use strict";

  // ---------------------------------------------------------------------------
  // Constants & Configuration
  // ---------------------------------------------------------------------------
  const GAME_STATE = Object.freeze({
    MENU: "menu",
    PLAYING: "playing",
    PAUSED: "paused",
    VICTORY: "victory",
    GAME_OVER: "game-over",
  });

  const CONFIG = Object.freeze({
    MAX_DELTA_TIME: 0.05,
    MAX_LEVEL: 5,
    INITIAL_LIVES: 3,
    TARGET_SCORE_PER_LEVEL: 500,

    // Physics / rotor & commutator defaults
    BASE_ROTOR_SPEED: 1.2,      // radians per second
    MAX_ROTOR_SPEED: 6.0,
    ROTOR_ACCEL: 2.8,           // rad/s^2 from player input
    ROTOR_DAMPING: 0.96,        // velocity decay per 60Hz tick
    BASE_CURRENT_FLOW: 0.5,     // normalized flow (0.0 - 1.0)
    CURRENT_DECAY: 0.15,        // flow decay per second when idle

    // Visual theme
    COLORS: Object.freeze({
      background: "#161b22",
      surface: "rgba(14, 17, 23, 0.78)",
      grid: "rgba(255, 255, 255, 0.04)",
      accent: "#f4a261",
      secondary: "#2a9d8f",
      danger: "#e76f51",
      text: "#e6edf3",
      muted: "#8b949e",
      border: "rgba(255, 255, 255, 0.14)",
    }),
    GRID_SPACING: 48,
  });

  // ---------------------------------------------------------------------------
  // Centralized Game State
  // ---------------------------------------------------------------------------
  const state = {
    // System / canvas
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

    // State machine
    mode: GAME_STATE.MENU,

    // Core gameplay variables (centralized)
    score: 0,
    lives: CONFIG.INITIAL_LIVES,
    level: 1,
    rotorSpeed: CONFIG.BASE_ROTOR_SPEED,
    currentFlow: CONFIG.BASE_CURRENT_FLOW,

    // Simulation state
    rotorAngle: 0,
    targetRotorSpeed: CONFIG.BASE_ROTOR_SPEED,

    // Input state
    input: {
      keys: new Set(),
      pointerDown: false,
      pointerX: 0,
      pointerY: 0,
    },
  };

  // ---------------------------------------------------------------------------
  // State Transitions
  // ---------------------------------------------------------------------------
  function setMode(nextMode) {
    if (!Object.values(GAME_STATE).includes(nextMode)) {
      console.warn(`Unknown game state: ${nextMode}`);
      return;
    }
    state.mode = nextMode;
  }

  function resetCoreVariables() {
    state.score = 0;
    state.lives = CONFIG.INITIAL_LIVES;
    state.level = 1;
    state.rotorSpeed = CONFIG.BASE_ROTOR_SPEED;
    state.targetRotorSpeed = CONFIG.BASE_ROTOR_SPEED;
    state.currentFlow = CONFIG.BASE_CURRENT_FLOW;
    state.rotorAngle = 0;
  }

  // ---------------------------------------------------------------------------
  // Input Handling Module
  // ---------------------------------------------------------------------------
  const Input = {
    init() {
      window.addEventListener("keydown", Input.onKeyDown);
      window.addEventListener("keyup", Input.onKeyUp);
      state.canvas.addEventListener("pointerdown", Input.onPointerDown);
      window.addEventListener("pointermove", Input.onPointerMove);
      window.addEventListener("pointerup", Input.onPointerUp);
    },

    destroy() {
      window.removeEventListener("keydown", Input.onKeyDown);
      window.removeEventListener("keyup", Input.onKeyUp);
      state.canvas.removeEventListener("pointerdown", Input.onPointerDown);
      window.removeEventListener("pointermove", Input.onPointerMove);
      window.removeEventListener("pointerup", Input.onPointerUp);
    },

    onKeyDown(event) {
      const code = event.code;
      state.input.keys.add(code);

      if (code === "Space" || code === "ArrowUp" || code === "ArrowDown") {
        event.preventDefault();
      }

      // State transitions via keyboard
      if (state.mode === GAME_STATE.MENU && (code === "Enter" || code === "Space")) {
        Gameplay.startGame();
        return;
      }

      if (code === "KeyP" || code === "Escape") {
        if (state.mode === GAME_STATE.PLAYING) {
          Gameplay.pauseGame();
        } else if (state.mode === GAME_STATE.PAUSED) {
          Gameplay.resumeGame();
        }
        return;
      }

      if (
        (state.mode === GAME_STATE.VICTORY || state.mode === GAME_STATE.GAME_OVER) &&
        (code === "Enter" || code === "KeyR")
      ) {
        Gameplay.restartGame();
      }
    },

    onKeyUp(event) {
      state.input.keys.delete(event.code);
    },

    onPointerDown(event) {
      state.input.pointerDown = true;
      state.input.pointerX = event.clientX;
      state.input.pointerY = event.clientY;

      if (
        state.mode === GAME_STATE.MENU ||
        state.mode === GAME_STATE.VICTORY ||
        state.mode === GAME_STATE.GAME_OVER
      ) {
        Gameplay.startGame();
      } else if (state.mode === GAME_STATE.PAUSED) {
        Gameplay.resumeGame();
      }
    },

    onPointerMove(event) {
      state.input.pointerX = event.clientX;
      state.input.pointerY = event.clientY;
    },

    onPointerUp() {
      state.input.pointerDown = false;
    },

    isPressed(...codes) {
      return codes.some((code) => state.input.keys.has(code));
    },
  };

  // ---------------------------------------------------------------------------
  // Physics Module
  // ---------------------------------------------------------------------------
  const Physics = {
    clamp(value, min, max) {
      return Math.max(min, Math.min(max, value));
    },

    update(dt) {
      // Adjust target rotor speed from input (ArrowRight/D = speed up, ArrowLeft/A = slow/reverse)
      const accelInput =
        (Input.isPressed("ArrowRight", "KeyD") ? 1 : 0) -
        (Input.isPressed("ArrowLeft", "KeyA") ? 1 : 0);

      if (accelInput !== 0) {
        state.rotorSpeed += accelInput * CONFIG.ROTOR_ACCEL * dt;
      } else {
        // Ease smoothly toward level baseline speed
        const baseline = CONFIG.BASE_ROTOR_SPEED + (state.level - 1) * 0.4;
        const damping = Math.pow(CONFIG.ROTOR_DAMPING, dt * 60);
        state.rotorSpeed = baseline + (state.rotorSpeed - baseline) * damping;
      }

      state.rotorSpeed = Physics.clamp(
        state.rotorSpeed,
        -CONFIG.MAX_ROTOR_SPEED,
        CONFIG.MAX_ROTOR_SPEED
      );

      // Integrate rotor angle
      state.rotorAngle += state.rotorSpeed * dt;

      // Keep angle bounded to [0, 2π)
      const twoPi = Math.PI * 2;
      if (state.rotorAngle >= twoPi || state.rotorAngle < 0) {
        state.rotorAngle = ((state.rotorAngle % twoPi) + twoPi) % twoPi;
      }

      // Current flow responds to absolute rotor speed
      const targetFlow = Physics.clamp(
        Math.abs(state.rotorSpeed) / CONFIG.MAX_ROTOR_SPEED,
        0,
        1
      );
      const blend = Math.min(1, dt * 4);
      state.currentFlow += (targetFlow - state.currentFlow) * blend;
    },
  };

  // ---------------------------------------------------------------------------
  // Gameplay Module
  // ---------------------------------------------------------------------------
  const Gameplay = {
    startGame() {
      resetCoreVariables();
      setMode(GAME_STATE.PLAYING);
    },

    restartGame() {
      resetCoreVariables();
      setMode(GAME_STATE.PLAYING);
    },

    pauseGame() {
      if (state.mode === GAME_STATE.PLAYING) {
        setMode(GAME_STATE.PAUSED);
      }
    },

    resumeGame() {
      if (state.mode === GAME_STATE.PAUSED) {
        setMode(GAME_STATE.PLAYING);
      }
    },

    addScore(points) {
      if (state.mode !== GAME_STATE.PLAYING) return;
      state.score += Math.max(0, Math.round(points));

      const threshold = state.level * CONFIG.TARGET_SCORE_PER_LEVEL;
      if (state.score >= threshold) {
        if (state.level >= CONFIG.MAX_LEVEL) {
          setMode(GAME_STATE.VICTORY);
        } else {
          state.level += 1;
        }
      }
    },

    loseLife(amount = 1) {
      if (state.mode !== GAME_STATE.PLAYING) return;
      state.lives = Math.max(0, state.lives - amount);
      if (state.lives <= 0) {
        setMode(GAME_STATE.GAME_OVER);
      }
    },

    update(dt) {
      if (state.mode !== GAME_STATE.PLAYING) return;

      Physics.update(dt);

      // Placeholder score progression driven by current flow (to be replaced in gameplay phase)
      if (state.currentFlow > 0.25) {
        state.score += state.currentFlow * dt * 10;
      }
    },
  };

  // ---------------------------------------------------------------------------
  // Rendering Module
  // ---------------------------------------------------------------------------
  const Renderer = {
    resize() {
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

      state.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    },

    clear(ctx) {
      ctx.fillStyle = CONFIG.COLORS.background;
      ctx.fillRect(0, 0, state.width, state.height);
    },

    drawGrid(ctx) {
      ctx.strokeStyle = CONFIG.COLORS.grid;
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
    },

    drawRotorPreview(ctx) {
      const cx = state.width / 2;
      const cy = state.height / 2;
      const radius = Math.min(state.width, state.height) * 0.2;

      ctx.save();
      ctx.translate(cx, cy);

      // Outer commutator ring
      ctx.strokeStyle = CONFIG.COLORS.border;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.stroke();

      // Current flow arc indicator
      ctx.strokeStyle = CONFIG.COLORS.secondary;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(0, 0, radius + 12, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * state.currentFlow);
      ctx.stroke();

      // Rotating commutator arm
      ctx.rotate(state.rotorAngle);
      ctx.strokeStyle = CONFIG.COLORS.accent;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(-radius * 0.85, 0);
      ctx.lineTo(radius * 0.85, 0);
      ctx.stroke();

      ctx.fillStyle = CONFIG.COLORS.accent;
      ctx.beginPath();
      ctx.arc(0, 0, 8, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    },

    drawHUD(ctx) {
      ctx.save();
      ctx.fillStyle = CONFIG.COLORS.text;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.font = "13px ui-monospace, SFMono-Regular, Menlo, monospace";

      const lines = [
        `SCORE: ${Math.floor(state.score)}`,
        `LIVES: ${state.lives}`,
        `LEVEL: ${state.level}/${CONFIG.MAX_LEVEL}`,
        `ROTOR: ${state.rotorSpeed.toFixed(2)} rad/s`,
        `FLOW : ${Math.round(state.currentFlow * 100)}%`,
      ];

      lines.forEach((line, i) => {
        ctx.fillText(line, 16, 16 + i * 18);
      });

      // Right-aligned system info
      ctx.textAlign = "right";
      ctx.fillStyle = CONFIG.COLORS.muted;
      ctx.fillText(`STATE: ${state.mode.toUpperCase()}`, state.width - 16, 16);
      ctx.fillText(`FPS: ${Math.round(state.fps)}`, state.width - 16, 34);
      ctx.restore();
    },

    drawOverlay(ctx, title, subtitle, accentColor = CONFIG.COLORS.accent) {
      const cx = state.width / 2;
      const cy = state.height / 2;

      ctx.save();
      ctx.fillStyle = CONFIG.COLORS.surface;
      ctx.fillRect(0, 0, state.width, state.height);

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      ctx.fillStyle = accentColor;
      ctx.font = "700 32px system-ui, -apple-system, sans-serif";
      ctx.fillText(title, cx, cy - 16);

      ctx.fillStyle = CONFIG.COLORS.text;
      ctx.font = "400 15px system-ui, -apple-system, sans-serif";
      ctx.fillText(subtitle, cx, cy + 24);
      ctx.restore();
    },

    render() {
      const ctx = state.ctx;
      if (!ctx) return;

      Renderer.clear(ctx);
      Renderer.drawGrid(ctx);
      Renderer.drawRotorPreview(ctx);

      switch (state.mode) {
        case GAME_STATE.MENU:
          Renderer.drawOverlay(
            ctx,
            "MARIMBA COMMUTATOR",
            "Press Enter, Space, or Click to Start"
          );
          break;
        case GAME_STATE.PLAYING:
          Renderer.drawHUD(ctx);
          break;
        case GAME_STATE.PAUSED:
          Renderer.drawHUD(ctx);
          Renderer.drawOverlay(
            ctx,
            "PAUSED",
            "Press P, Esc, or Click to Resume",
            CONFIG.COLORS.secondary
          );
          break;
        case GAME_STATE.VICTORY:
          Renderer.drawHUD(ctx);
          Renderer.drawOverlay(
            ctx,
            "VICTORY",
            `Final Score: ${Math.floor(state.score)} — Press Enter, R, or Click to Play Again`,
            CONFIG.COLORS.secondary
          );
          break;
        case GAME_STATE.GAME_OVER:
          Renderer.drawHUD(ctx);
          Renderer.drawOverlay(
            ctx,
            "GAME OVER",
            `Final Score: ${Math.floor(state.score)} — Press Enter, R, or Click to Retry`,
            CONFIG.COLORS.danger
          );
          break;
      }
    },
  };

  // ---------------------------------------------------------------------------
  // Game Loop
  // ---------------------------------------------------------------------------
  const GameLoop = {
    tick(timestamp) {
      if (!state.isRunning) return;

      if (state.lastTimestamp === 0) {
        state.lastTimestamp = timestamp;
      }

      const rawDt = (timestamp - state.lastTimestamp) / 1000;
      const dt = Math.min(rawDt, CONFIG.MAX_DELTA_TIME);
      state.lastTimestamp = timestamp;
      state.elapsedTime += dt;

      if (dt > 0) {
        const instantFps = 1 / dt;
        state.fps = state.fps === 0 ? instantFps : state.fps * 0.9 + instantFps * 0.1;
      }

      Gameplay.update(dt);
      Renderer.render();

      state.rafId = window.requestAnimationFrame(GameLoop.tick);
    },

    start() {
      if (state.isRunning) return;
      state.isRunning = true;
      state.lastTimestamp = 0;
      state.rafId = window.requestAnimationFrame(GameLoop.tick);
    },

    stop() {
      state.isRunning = false;
      if (state.rafId !== null) {
        window.cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }
    },
  };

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

    Renderer.resize();
    window.addEventListener("resize", Renderer.resize);

    Input.init();

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        GameLoop.stop();
      } else {
        GameLoop.start();
      }
    });

    GameLoop.start();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
