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

    // Visual theme — Futuristic Percussion Amphitheater
    COLORS: Object.freeze({
      backgroundInner: "#0f172a",
      backgroundOuter: "#05080f",
      stageDark: "#0b1120",
      metalLight: "#475569",
      metalMid: "#1e293b",
      metalDark: "#0f172a",
      electricBlue: "#38bdf8",
      electricBlueDeep: "#0284c7",
      amber: "#f59e0b",
      amberLight: "#fbbf24",
      amberDeep: "#b45309",
      danger: "#ef4444",
      text: "#f1f5f9",
      muted: "#94a3b8",
      border: "rgba(148, 163, 184, 0.18)",
      surface: "rgba(5, 8, 15, 0.72)",
      grid: "rgba(56, 189, 248, 0.045)",
    }),
    AMBIENT_PARTICLE_COUNT: 36,
    GRID_SPACING: 56,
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
    selectedLevel: 1,
    unlockedLevel: 1,
    streakMultiplier: 1.0,
    rotorSpeed: CONFIG.BASE_ROTOR_SPEED,
    currentFlow: CONFIG.BASE_CURRENT_FLOW,
    circuitStability: 1.0, // 0.0 - 1.0

    // Electrical network links (computed each frame)
    networkLinks: [],

    // Objective tracking (e.g. sustain continuous valid current)
    objective: {
      holdTime: 0,
      targetHoldTime: 5.0,
      minFlow: 0.6,
      minStability: 0.72,
      active: false,
    },
    // Charge collision / validation warnings
    warnings: {
      message: "",
      timer: 0,
      conflictIndices: new Set(),
    },

    // Audio settings
    audio: {
      enabled: true,
      volume: 0.7,
    },

    // Active rotor selection / drag
    input: {
      keys: new Set(),
      pointerDown: false,
      pointerX: 0,
      pointerY: 0,
      hoveredNodeIndex: -1,
      selectedNodeIndex: -1,
      draggingNodeIndex: -1,
      draggingRotorIndex: -1,
    },

    // Simulation state
    rotorAngle: 0,
    targetRotorSpeed: CONFIG.BASE_ROTOR_SPEED,

    // Ambient visual effects
    particles: [],

    // Gameplay environment entities (single-screen arena)
    environment: {
      bounds: { x: 0, y: 0, w: 0, h: 0, cx: 0, cy: 0, r: 0 },
      rails: [],
      nodes: [],
      commutators: [],
      dampeners: [],
    },

    // Input state
    input: {
      keys: new Set(),
      pointerDown: false,
      pointerX: 0,
      pointerY: 0,
      hoveredNodeIndex: -1,
      selectedNodeIndex: -1,
      draggingNodeIndex: -1,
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
    MenuUI.syncVisibility();
  }

  function resetCoreVariables() {
    state.score = 0;
    state.lives = CONFIG.INITIAL_LIVES;
    state.level = state.selectedLevel;
    state.rotorSpeed = CONFIG.BASE_ROTOR_SPEED + (state.selectedLevel - 1) * 0.4;
    state.targetRotorSpeed = state.rotorSpeed;
    state.currentFlow = CONFIG.BASE_CURRENT_FLOW;
    state.circuitStability = 1.0;
    state.networkLinks = [];
    state.objective.holdTime = 0;
    state.objective.active = false;
    state.streakMultiplier = 1.0;
    state.rotorAngle = 0;
    if (state.width && state.height) {
      Environment.build();
    }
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
      window.addEventListener("pointercancel", Input.onPointerUp);
    },

    destroy() {
      window.removeEventListener("keydown", Input.onKeyDown);
      window.removeEventListener("keyup", Input.onKeyUp);
      state.canvas.removeEventListener("pointerdown", Input.onPointerDown);
      window.removeEventListener("pointermove", Input.onPointerMove);
      window.removeEventListener("pointerup", Input.onPointerUp);
      window.removeEventListener("pointercancel", Input.onPointerUp);
    },

    getCanvasPoint(event) {
      const rect = state.canvas.getBoundingClientRect();
      return {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      };
    },

    findNodeAt(x, y) {
      const nodes = state.environment.nodes;
      for (let i = nodes.length - 1; i >= 0; i -= 1) {
        const node = nodes[i];
        const dx = x - node.x;
        const dy = y - node.y;
        const hitRadius = node.radius + 10;
        if (dx * dx + dy * dy <= hitRadius * hitRadius) {
          return i;
        }
      }
      return -1;
    },

    moveNodeTo(index, targetX, targetY) {
      const node = state.environment.nodes[index];
      if (!node || !node.movable) return;

      const proposedX = node.axis === "x" ? Physics.clamp(targetX, node.min, node.max) : node.x;
      const proposedY = node.axis === "y" ? Physics.clamp(targetY, node.min, node.max) : node.y;

      const check = ChargeRules.checkMove(index, proposedX, proposedY);
      if (check.blocked) {
        ChargeRules.triggerWarning(check.reason, [index, check.otherIndex]);
        return;
      }

      node.x = proposedX;
      node.y = proposedY;
    },

    updateCursor() {
      if (state.mode !== GAME_STATE.PLAYING) {
        state.canvas.style.cursor = "default";
        return;
      }
      if (state.input.draggingNodeIndex >= 0) {
        state.canvas.style.cursor = "grabbing";
      } else if (state.input.hoveredNodeIndex >= 0) {
        state.canvas.style.cursor = "grab";
      } else {
        state.canvas.style.cursor = "default";
      }
    },

    onKeyDown(event) {
      const code = event.code;
      state.input.keys.add(code);

      if (code === "Space" || code === "ArrowUp" || code === "ArrowDown" || code === "Tab") {
        event.preventDefault();
      }

      // State transitions via keyboard
      if (state.mode === GAME_STATE.MENU && (code === "Enter" || code === "Space")) {
        if (!MenuUI.isModalOpen()) {
          Gameplay.startGame();
        }
        return;
      }

      if (code === "Escape" && MenuUI.isModalOpen()) {
        MenuUI.closeModal();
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
        return;
      }

      // Active gameplay node controls
      if (state.mode === GAME_STATE.PLAYING) {
        const nodes = state.environment.nodes;
        if (code === "Tab" && nodes.length > 0) {
          const next = (state.input.selectedNodeIndex + 1) % nodes.length;
          state.input.selectedNodeIndex = next;
          MenuUI.playUiTone(330 + next * 32);
          return;
        }

        const sel = state.input.selectedNodeIndex;
        if (sel >= 0 && nodes[sel]) {
          const node = nodes[sel];
          if (code === "Space") {
            node.polarity *= -1;
            ChargeRules.validateRailConflicts();
            MenuUI.playUiTone(node.polarity > 0 ? 523.25 : 349.23);
          } else if (code === "ArrowUp" || code === "KeyW") {
            Input.moveNodeTo(sel, node.x, node.y - 16);
          } else if (code === "ArrowDown" || code === "KeyS") {
            Input.moveNodeTo(sel, node.x, node.y + 16);
          } else if (code === "KeyQ" || code === "BracketLeft") {
            Input.moveNodeTo(sel, node.x - 18, node.y);
          } else if (code === "KeyE" || code === "BracketRight") {
            Input.moveNodeTo(sel, node.x + 18, node.y);
          }
        }
      }
    },

    onKeyUp(event) {
      state.input.keys.delete(event.code);
    },

    onPointerDown(event) {
      const { x, y } = Input.getCanvasPoint(event);
      state.input.pointerDown = true;
      state.input.pointerX = x;
      state.input.pointerY = y;

      if (state.mode === GAME_STATE.PLAYING) {
        const hitIndex = Input.findNodeAt(x, y);
        state.input.selectedNodeIndex = hitIndex;
        state.input.draggingNodeIndex = hitIndex;
        if (hitIndex >= 0) {
          const node = state.environment.nodes[hitIndex];
          MenuUI.playUiTone(node.polarity > 0 ? 493.88 : 329.63);
        }
        Input.updateCursor();
        return;
      }

      if (state.mode === GAME_STATE.VICTORY || state.mode === GAME_STATE.GAME_OVER) {
        Gameplay.startGame();
      } else if (state.mode === GAME_STATE.PAUSED) {
        Gameplay.resumeGame();
      }
    },

    onPointerMove(event) {
      const { x, y } = Input.getCanvasPoint(event);
      state.input.pointerX = x;
      state.input.pointerY = y;

      if (state.mode !== GAME_STATE.PLAYING) {
        state.input.hoveredNodeIndex = -1;
        Input.updateCursor();
        return;
      }

      if (state.input.draggingNodeIndex >= 0) {
        Input.moveNodeTo(state.input.draggingNodeIndex, x, y);
      } else {
        state.input.hoveredNodeIndex = Input.findNodeAt(x, y);
      }
      Input.updateCursor();
    },

    onPointerUp() {
      state.input.pointerDown = false;
      state.input.draggingNodeIndex = -1;
      Input.updateCursor();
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

      // Spin secondary commutators in alternating/adjustable directions
      for (const comm of state.environment.commutators) {
        const dir = comm.direction || 1;
        comm.angle = (comm.angle + state.rotorSpeed * comm.ratio * dir * dt) % twoPi;
        // Update live rotating electrical contact points in world space
        comm.contacts = [0, Math.PI / 2, Math.PI, (Math.PI * 3) / 2].map((offset) => ({
          x: comm.x + Math.cos(comm.angle + offset) * comm.radius * 0.82,
          y: comm.y + Math.sin(comm.angle + offset) * comm.radius * 0.82,
        }));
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
  // Electrical Network Module — Direct-Current Flow & Circuit Stability
  // ---------------------------------------------------------------------------
  const Network = {
    update(dt) {
      const nodes = state.environment.nodes;
      const comms = state.environment.commutators;
      const b = state.environment.bounds;
      if (!nodes.length || !b.r) return;

      // Include central hub as an implicit neutral commutator target
      const targets = [
        ...comms.map((c) => {
          // Use the nearest live rotating electrical contact point if available
          let bestX = c.x;
          let bestY = c.y;
          if (c.contacts && c.contacts.length > 0) {
            bestX = c.contacts[0].x;
            bestY = c.contacts[0].y;
          }
          return {
            x: bestX,
            y: bestY,
            centerX: c.x,
            centerY: c.y,
            radius: c.radius,
            polarity: c.polarity,
            contacts: c.contacts || [],
            isCenter: false,
          };
        }),
        { x: b.cx, y: b.cy, centerX: b.cx, centerY: b.cy, radius: b.r * 0.55, polarity: 0, contacts: [], isCenter: true },
      ];

      const maxConnectDist = b.r * 1.18;
      const links = [];
      let activeCount = 0;
      let interruptedCount = 0;

      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];

        // Find nearest commutator target (using live rotating contact points)
        let nearest = targets[0];
        let nearestDist = Infinity;
        let attachX = nearest.x;
        let attachY = nearest.y;
        for (const t of targets) {
          if (t.contacts && t.contacts.length > 0) {
            for (const pt of t.contacts) {
              const dist = Math.hypot(pt.x - node.x, pt.y - node.y);
              if (dist < nearestDist) {
                nearestDist = dist;
                nearest = t;
                attachX = pt.x;
                attachY = pt.y;
              }
            }
          } else {
            const dist = Math.hypot(t.centerX - node.x, t.centerY - node.y);
            if (dist < nearestDist) {
              nearestDist = dist;
              nearest = t;
              attachX = t.centerX;
              attachY = t.centerY;
            }
          }
        }

        // Determine pathway status: active, inactive, or interrupted
        let status = "inactive";
        if (nearestDist <= maxConnectDist) {
          if (Dampeners.isLinkDamped(node.x, node.y, attachX, attachY)) {
            status = "interrupted";
            interruptedCount += 1;
          } else if (nearest.isCenter) {
            status = "active";
            activeCount += 1;
          } else if (node.polarity !== nearest.polarity) {
            // Opposite polarities establish valid direct-current flow
            status = "active";
            activeCount += 1;
          } else {
            // Same polarity creates an electrical conflict / interrupted pathway
            status = "interrupted";
            interruptedCount += 1;
          }
        }

        links.push({
          x1: node.x,
          y1: node.y,
          x2: attachX,
          y2: attachY,
          polarity: node.polarity,
          status,
        });
      }

      state.networkLinks = links;

      // Player adjustments directly drive currentFlow & circuitStability
      const totalNodes = Math.max(1, nodes.length);
      const activeRatio = activeCount / totalNodes;
      const conflictRatio = interruptedCount / totalNodes;

      const rotorFactor = Physics.clamp(Math.abs(state.rotorSpeed) / CONFIG.MAX_ROTOR_SPEED, 0.15, 1);
      const targetFlow = Physics.clamp(activeRatio * 0.8 + rotorFactor * 0.25 - conflictRatio * 0.45, 0, 1);
      const targetStability = Physics.clamp(1 - conflictRatio * 1.15 - (1 - activeRatio) * 0.35, 0, 1);

      const blend = Math.min(1, dt * 5);
      state.currentFlow += (targetFlow - state.currentFlow) * blend;
      state.circuitStability += (targetStability - state.circuitStability) * blend;
    },
  };

  // ---------------------------------------------------------------------------
  // Charge Collision Rules Module — Rail Validation & Conflict Warnings
  // ---------------------------------------------------------------------------
  const ChargeRules = {
    MIN_SEPARATION_BUFFER: 18,

    checkMove(index, proposedX, proposedY) {
      const nodes = state.environment.nodes;
      const moving = nodes[index];
      if (!moving) return { blocked: false };

      // 1. Node-to-node collision (same-charge rail conflict & physical overlap)
      for (let i = 0; i < nodes.length; i += 1) {
        if (i === index) continue;
        const other = nodes[i];
        const dist = Math.hypot(proposedX - other.x, proposedY - other.y);

        if (other.railId === moving.railId && other.polarity === moving.polarity) {
          const minSameChargeDist = moving.radius + other.radius + ChargeRules.MIN_SEPARATION_BUFFER;
          if (dist < minSameChargeDist) {
            return {
              blocked: true,
              otherIndex: i,
              reason: "SAME-CHARGE COLLISION ON RAIL",
            };
          }
        }

        // Prevent visual stacking/overlap between any two nodes
        const minPhysicalDist = moving.radius + other.radius + 4;
        if (dist < minPhysicalDist) {
          return {
            blocked: true,
            otherIndex: i,
            reason: "NODE OVERLAP DETECTED",
          };
        }
      }

      // 2. Node-to-commutator mechanical housing collision
      for (const comm of state.environment.commutators) {
        const minCommDist = moving.radius + comm.radius + 6;
        if (Math.hypot(proposedX - comm.x, proposedY - comm.y) < minCommDist) {
          return {
            blocked: true,
            otherIndex: -1,
            reason: "ROTOR HOUSING COLLISION",
          };
        }
      }

      // 3. Node-to-dampener physical collision
      for (const d of state.environment.dampeners) {
        const halfW = d.w / 2 + moving.radius + 2;
        const halfH = d.h / 2 + moving.radius + 2;
        if (Math.abs(proposedX - d.x) < halfW && Math.abs(proposedY - d.y) < halfH) {
          return {
            blocked: true,
            otherIndex: -1,
            reason: "ACOUSTIC DAMPENER OBSTRUCTION",
          };
        }
      }

      return { blocked: false };
    },

    validateRailConflicts() {
      const nodes = state.environment.nodes;
      const conflicts = new Set();

      for (let i = 0; i < nodes.length; i += 1) {
        for (let j = i + 1; j < nodes.length; j += 1) {
          const a = nodes[i];
          const b = nodes[j];
          if (a.railId !== b.railId) continue;
          if (a.polarity !== b.polarity) continue;

          const minDist = a.radius + b.radius + ChargeRules.MIN_SEPARATION_BUFFER;
          const dist = Math.hypot(a.x - b.x, a.y - b.y);
          if (dist < minDist) {
            conflicts.add(i);
            conflicts.add(j);
          }
        }
      }

      state.warnings.conflictIndices = conflicts;
      if (conflicts.size > 0) {
        state.warnings.message = "INVALID CONFIGURATION: IDENTICAL CHARGES TOUCHING";
        state.warnings.timer = 1.6;
      }
    },

    triggerWarning(message, indices = []) {
      state.warnings.message = message;
      state.warnings.timer = 1.3;
      state.warnings.conflictIndices = new Set(indices.filter((idx) => idx >= 0));
      MenuUI.playUiTone(196.0);
    },

    update(dt) {
      if (state.warnings.timer > 0) {
        state.warnings.timer = Math.max(0, state.warnings.timer - dt);
        if (state.warnings.timer === 0) {
          state.warnings.conflictIndices.clear();
        }
      }
    },
  };

  // ---------------------------------------------------------------------------
  // Acoustic Dampeners Module — Off-Beat Timing & Temporary Interruptions
  // ---------------------------------------------------------------------------
  const Dampeners = {
    update(dt) {
      const speedScale = 1 + (state.level - 1) * 0.12;
      for (const d of state.environment.dampeners) {
        const wasActive = d.active;
        const cycle = (state.elapsedTime * speedScale + d.phase) % d.period;
        const activeStart = d.period - d.activeDuration;

        d.active = cycle >= activeStart;
        d.charge = d.active ? 1 : Physics.clamp(cycle / activeStart, 0, 1);

        // Play subtle muted thud when dampener engages
        if (!wasActive && d.active && state.mode === GAME_STATE.PLAYING) {
          MenuUI.playUiTone(146.83);
        }
      }
    },

    isLinkDamped(x1, y1, x2, y2) {
      const mx = (x1 + x2) * 0.5;
      const my = (y1 + y2) * 0.5;
      const influenceRadius = Math.max(95, state.environment.bounds.r * 0.36);

      for (const d of state.environment.dampeners) {
        if (!d.active) continue;
        if (Math.hypot(mx - d.x, my - d.y) <= influenceRadius) {
          return true;
        }
      }
      return false;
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
      Dampeners.update(dt);
      Network.update(dt);
      ChargeRules.update(dt);

      // Performance-based score progression with continuous-current streak multiplier
      const hasConflict = state.warnings.conflictIndices.size > 0;
      const meetsTarget =
        !hasConflict &&
        state.currentFlow >= state.objective.minFlow &&
        state.circuitStability >= state.objective.minStability;

      if (meetsTarget) {
        state.streakMultiplier = Math.min(3.0, state.streakMultiplier + dt * 0.25);
      } else {
        state.streakMultiplier = Math.max(1.0, state.streakMultiplier - dt * 0.5);
      }

      if (state.currentFlow > 0.2) {
        state.score += state.currentFlow * state.circuitStability * state.streakMultiplier * dt * 14;
      }

      // Objective tracking: sustain valid continuous current to complete the level
      state.objective.active = meetsTarget;
      if (meetsTarget) {
        state.objective.holdTime += dt;
        if (state.objective.holdTime >= state.objective.targetHoldTime) {
          // Completion bonus scaled by level, stability, and remaining lives
          const completionBonus = Math.round(
            250 * state.level + state.circuitStability * 150 + state.lives * 50
          );
          state.score += completionBonus;
          state.objective.holdTime = 0;

          // Unlock next level and persist progress
          if (state.level >= state.unlockedLevel && state.level < CONFIG.MAX_LEVEL) {
            state.unlockedLevel = state.level + 1;
            try {
              localStorage.setItem("mpc_unlocked_level", String(state.unlockedLevel));
            } catch {
              // Ignore storage errors
            }
            MenuUI.syncLevelLocks();
          }

          MenuUI.playUiTone(659.25);
          if (state.level >= 3) {
            // Victory fanfare chord after Amphitheater Master Circuit
            setTimeout(() => MenuUI.playUiTone(523.25), 0);
            setTimeout(() => MenuUI.playUiTone(659.25), 110);
            setTimeout(() => MenuUI.playUiTone(783.99), 220);
            setTimeout(() => MenuUI.playUiTone(1046.5), 340);
            setMode(GAME_STATE.VICTORY);
          } else {
            state.level += 1;
            Environment.build();
          }
        }
      } else {
        state.objective.holdTime = Math.max(0, state.objective.holdTime - dt * 0.6);
      }
    },
  };

  // ---------------------------------------------------------------------------
  // Game Environment Module — Single-Screen Arena Layout
  // ---------------------------------------------------------------------------
  const Environment = {
    build() {
      const w = state.width;
      const h = state.height;
      const cx = w / 2;
      const cy = h * 0.5;
      const arenaR = Math.min(w * 0.38, h * 0.38, 320);

      state.environment.bounds = {
        x: cx - arenaR * 1.45,
        y: cy - arenaR * 1.05,
        w: arenaR * 2.9,
        h: arenaR * 2.1,
        cx,
        cy,
        r: arenaR,
      };

      const b = state.environment.bounds;

      // Electrical rails: top (+), bottom (-), plus side feeder rails
      state.environment.rails = [
        {
          id: "top-positive",
          x1: cx - arenaR * 1.28,
          y1: cy - arenaR * 0.86,
          x2: cx + arenaR * 1.28,
          y2: cy - arenaR * 0.86,
          polarity: 1,
        },
        {
          id: "bottom-negative",
          x1: cx - arenaR * 1.28,
          y1: cy + arenaR * 0.86,
          x2: cx + arenaR * 1.28,
          y2: cy + arenaR * 0.86,
          polarity: -1,
        },
        {
          id: "left-bridge",
          x1: cx - arenaR * 1.28,
          y1: cy - arenaR * 0.55,
          x2: cx - arenaR * 0.62,
          y2: cy,
          polarity: 1,
        },
        {
          id: "right-bridge",
          x1: cx + arenaR * 0.62,
          y1: cy,
          x2: cx + arenaR * 1.28,
          y2: cy + arenaR * 0.55,
          polarity: -1,
        },
        ...(state.level >= 2
          ? [
              {
                id: "upper-cross-pos",
                x1: cx - arenaR * 0.9,
                y1: cy - arenaR * 0.86,
                x2: cx + arenaR * 0.9,
                y2: cy + arenaR * 0.86,
                polarity: 1,
              },
              {
                id: "upper-cross-neg",
                x1: cx + arenaR * 0.9,
                y1: cy - arenaR * 0.86,
                x2: cx - arenaR * 0.9,
                y2: cy + arenaR * 0.86,
                polarity: -1,
              },
            ]
          : []),
        ...(state.level >= 3
          ? [
              {
                id: "center-bus",
                x1: cx - arenaR * 1.15,
                y1: cy,
                x2: cx + arenaR * 1.15,
                y2: cy,
                polarity: 1,
              },
              {
                id: "mid-vertical-neg",
                x1: cx,
                y1: cy - arenaR * 0.86,
                x2: cx,
                y2: cy + arenaR * 0.86,
                polarity: -1,
              },
            ]
          : []),
      ];

      // Charged nodes along the rails and arena perimeter (movable along their rail axis)
      const railMinX = cx - arenaR * 1.18;
      const railMaxX = cx + arenaR * 1.18;
      const sideMinY = cy - arenaR * 0.52;
      const sideMaxY = cy + arenaR * 0.52;

      if (state.level === 1) {
        // Level 1: Basic Circuit — 4 limited charged nodes for a clean introductory layout
        state.environment.nodes = [
          { x: cx - arenaR * 0.68, y: cy - arenaR * 0.86, railId: "top", polarity: 1, radius: 15, movable: true, axis: "x", min: railMinX, max: railMaxX },
          { x: cx + arenaR * 0.68, y: cy - arenaR * 0.86, railId: "top", polarity: -1, radius: 15, movable: true, axis: "x", min: railMinX, max: railMaxX },
          { x: cx - arenaR * 0.68, y: cy + arenaR * 0.86, railId: "bottom", polarity: -1, radius: 15, movable: true, axis: "x", min: railMinX, max: railMaxX },
          { x: cx + arenaR * 0.68, y: cy + arenaR * 0.86, railId: "bottom", polarity: 1, radius: 15, movable: true, axis: "x", min: railMinX, max: railMaxX },
        ];
      } else {
        state.environment.nodes = [
          { x: cx - arenaR * 0.92, y: cy - arenaR * 0.86, railId: "top", polarity: 1, radius: 13, movable: true, axis: "x", min: railMinX, max: railMaxX },
          { x: cx, y: cy - arenaR * 0.86, railId: "top", polarity: -1, radius: 15, movable: true, axis: "x", min: railMinX, max: railMaxX },
          { x: cx + arenaR * 0.92, y: cy - arenaR * 0.86, railId: "top", polarity: 1, radius: 13, movable: true, axis: "x", min: railMinX, max: railMaxX },
          { x: cx - arenaR * 0.92, y: cy + arenaR * 0.86, railId: "bottom", polarity: -1, radius: 13, movable: true, axis: "x", min: railMinX, max: railMaxX },
          { x: cx, y: cy + arenaR * 0.86, railId: "bottom", polarity: 1, radius: 15, movable: true, axis: "x", min: railMinX, max: railMaxX },
          { x: cx + arenaR * 0.92, y: cy + arenaR * 0.86, railId: "bottom", polarity: -1, radius: 13, movable: true, axis: "x", min: railMinX, max: railMaxX },
          { x: cx - arenaR * 1.05, y: cy, railId: "left", polarity: 1, radius: 14, movable: true, axis: "y", min: sideMinY, max: sideMaxY },
          { x: cx + arenaR * 1.05, y: cy, railId: "right", polarity: -1, radius: 14, movable: true, axis: "y", min: sideMinY, max: sideMaxY },
        ];
      }

      // Secondary rotating commutators flanking the main center commutator
      const speedMult = state.level >= 3 ? 1.9 : state.level >= 2 ? 1.55 : 1.25;
      state.environment.commutators = [
        {
          x: cx - arenaR * 0.66,
          y: cy,
          minY: cy - arenaR * 0.42,
          maxY: cy + arenaR * 0.42,
          radius: Math.max(26, arenaR * 0.18),
          angle: 0,
          ratio: speedMult,
          direction: -1,
          polarity: 1,
          contacts: [],
        },
        {
          x: cx + arenaR * 0.66,
          y: cy,
          minY: cy - arenaR * 0.42,
          maxY: cy + arenaR * 0.42,
          radius: Math.max(26, arenaR * 0.18),
          angle: Math.PI / 4,
          ratio: speedMult,
          direction: 1,
          polarity: -1,
          contacts: [],
        },
        ...(state.level >= 2
          ? [
              {
                x: cx,
                y: cy - arenaR * 0.48,
                minY: cy - arenaR * 0.62,
                maxY: cy - arenaR * 0.34,
                radius: Math.max(22, arenaR * 0.14),
                angle: Math.PI / 6,
                ratio: speedMult * 1.2,
                direction: 1,
                polarity: 1,
                contacts: [],
              },
            ]
          : []),
        ...(state.level >= 3
          ? [
              {
                x: cx,
                y: cy + arenaR * 0.48,
                minY: cy + arenaR * 0.34,
                maxY: cy + arenaR * 0.62,
                radius: Math.max(22, arenaR * 0.14),
                angle: -Math.PI / 6,
                ratio: speedMult * 1.28,
                direction: -1,
                polarity: -1,
                contacts: [],
              },
            ]
          : []),
      ];

      // Acoustic dampeners (angled metallic sound-absorbing baffles with off-beat timing)
      state.environment.dampeners = [
        { x: cx - arenaR * 1.32, y: cy - arenaR * 0.42, w: 14, h: arenaR * 0.56, angle: 0.14, period: 4.8, phase: 0.0, activeDuration: 1.4, charge: 0, active: false },
        { x: cx + arenaR * 1.32, y: cy - arenaR * 0.42, w: 14, h: arenaR * 0.56, angle: -0.14, period: 5.2, phase: 1.3, activeDuration: 1.4, charge: 0, active: false },
        { x: cx - arenaR * 1.32, y: cy + arenaR * 0.42, w: 14, h: arenaR * 0.56, angle: -0.14, period: 4.6, phase: 2.6, activeDuration: 1.3, charge: 0, active: false },
        { x: cx + arenaR * 1.32, y: cy + arenaR * 0.42, w: 14, h: arenaR * 0.56, angle: 0.14, period: 5.5, phase: 3.4, activeDuration: 1.5, charge: 0, active: false },
        { x: b.x + b.w * 0.5, y: cy - arenaR * 1.02, w: arenaR * 0.46, h: 10, angle: 0, period: 6.0, phase: 0.8, activeDuration: 1.5, charge: 0, active: false },
        { x: b.x + b.w * 0.5, y: cy + arenaR * 1.02, w: arenaR * 0.46, h: 10, angle: 0, period: 6.0, phase: 3.8, activeDuration: 1.5, charge: 0, active: false },
      ];
    },
  };

  // ---------------------------------------------------------------------------
  // Rendering Module — Futuristic Percussion Amphitheater
  // ---------------------------------------------------------------------------
  const Renderer = {
    initParticles() {
      state.particles = [];
      for (let i = 0; i < CONFIG.AMBIENT_PARTICLE_COUNT; i += 1) {
        state.particles.push({
          x: Math.random(),
          y: Math.random(),
          radius: 0.8 + Math.random() * 1.8,
          speedY: 0.008 + Math.random() * 0.018,
          driftX: (Math.random() - 0.5) * 0.008,
          phase: Math.random() * Math.PI * 2,
          isAmber: Math.random() > 0.45,
        });
      }
    },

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
      Environment.build();
    },

    clear(ctx) {
      const cx = state.width / 2;
      const cy = state.height * 0.48;
      const outerRadius = Math.max(state.width, state.height) * 0.72;

      const bgGrad = ctx.createRadialGradient(cx, cy, 20, cx, cy, outerRadius);
      bgGrad.addColorStop(0, "#132038");
      bgGrad.addColorStop(0.42, CONFIG.COLORS.backgroundInner);
      bgGrad.addColorStop(1, CONFIG.COLORS.backgroundOuter);

      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, state.width, state.height);
    },

    drawSpotlight(ctx) {
      const cx = state.width / 2;
      const topY = -state.height * 0.1;
      const sweep = Math.sin(state.elapsedTime * 0.45) * state.width * 0.04;
      const beamHalfW = Math.min(state.width, state.height) * 0.48;

      ctx.save();
      const beamGrad = ctx.createLinearGradient(cx, topY, cx, state.height * 0.85);
      beamGrad.addColorStop(0, "rgba(56, 189, 248, 0.12)");
      beamGrad.addColorStop(0.55, "rgba(56, 189, 248, 0.03)");
      beamGrad.addColorStop(1, "rgba(245, 158, 11, 0)");

      ctx.fillStyle = beamGrad;
      ctx.beginPath();
      ctx.moveTo(cx - 40, topY);
      ctx.lineTo(cx + 40, topY);
      ctx.lineTo(cx + beamHalfW + sweep, state.height);
      ctx.lineTo(cx - beamHalfW + sweep, state.height);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    },

    drawAmphitheater(ctx) {
      const cx = state.width / 2;
      const cy = state.height * 0.52;
      const baseR = Math.min(state.width, state.height) * 0.28;

      ctx.save();

      // Concentric tiered acoustic rings
      for (let i = 1; i <= 5; i += 1) {
        const rx = baseR * (1.15 + i * 0.34);
        const ry = rx * 0.48;
        const pulse = 0.04 + Math.sin(state.elapsedTime * 0.8 - i * 0.7) * 0.02;

        ctx.strokeStyle =
          i % 2 === 0
            ? `rgba(56, 189, 248, ${pulse + 0.05})`
            : `rgba(148, 163, 184, ${pulse + 0.03})`;
        ctx.lineWidth = i === 1 ? 1.8 : 1;
        ctx.beginPath();
        ctx.ellipse(cx, cy + i * 8, rx, ry, 0, Math.PI, Math.PI * 2);
        ctx.stroke();

        // Lower floor reflection arc
        ctx.strokeStyle = `rgba(245, 158, 11, ${pulse * 0.55})`;
        ctx.beginPath();
        ctx.ellipse(cx, cy + i * 8, rx, ry, 0, 0.15, Math.PI - 0.15);
        ctx.stroke();
      }

      // Subtle architectural grid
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

      ctx.restore();
    },

    drawAmbientParticles(ctx) {
      ctx.save();
      for (const p of state.particles) {
        const y = (p.y - state.elapsedTime * p.speedY) % 1;
        const wrappedY = y < 0 ? y + 1 : y;
        const x = (p.x + Math.sin(state.elapsedTime * 0.6 + p.phase) * 0.015) % 1;
        const wrappedX = x < 0 ? x + 1 : x;

        const px = wrappedX * state.width;
        const py = wrappedY * state.height;
        const alpha = 0.18 + Math.sin(state.elapsedTime * 1.4 + p.phase) * 0.12;

        ctx.fillStyle = p.isAmber
          ? `rgba(251, 191, 36, ${alpha})`
          : `rgba(56, 189, 248, ${alpha})`;
        ctx.beginPath();
        ctx.arc(px, py, p.radius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    },

    drawRotorStage(ctx) {
      const cx = state.width / 2;
      const cy = state.height * 0.52;
      const radius = Math.min(state.width, state.height) * 0.22;

      ctx.save();
      ctx.translate(cx, cy);

      // Ambient stage floor glow beneath the commutator
      const glowGrad = ctx.createRadialGradient(0, 0, radius * 0.2, 0, 0, radius * 1.7);
      glowGrad.addColorStop(0, "rgba(245, 158, 11, 0.14)");
      glowGrad.addColorStop(0.55, "rgba(56, 189, 248, 0.08)");
      glowGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = glowGrad;
      ctx.beginPath();
      ctx.arc(0, 0, radius * 1.7, 0, Math.PI * 2);
      ctx.fill();

      // Brushed metallic outer bezel
      const metalGrad = ctx.createLinearGradient(-radius, -radius, radius, radius);
      metalGrad.addColorStop(0, "#64748b");
      metalGrad.addColorStop(0.3, "#1e293b");
      metalGrad.addColorStop(0.55, "#475569");
      metalGrad.addColorStop(0.8, "#0f172a");
      metalGrad.addColorStop(1, "#334155");

      ctx.shadowColor = "rgba(0, 0, 0, 0.65)";
      ctx.shadowBlur = 28;
      ctx.fillStyle = "#0b1120";
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;

      ctx.strokeStyle = metalGrad;
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.stroke();

      // Commutator segment ticks (12 marimba tone slots)
      const segments = 12;
      for (let i = 0; i < segments; i += 1) {
        const angle = (i / segments) * Math.PI * 2;
        const inner = radius * 0.78;
        const outer = radius * 0.91;
        ctx.strokeStyle =
          i % 3 === 0 ? "rgba(251, 191, 36, 0.65)" : "rgba(56, 189, 248, 0.28)";
        ctx.lineWidth = i % 3 === 0 ? 3 : 1.5;
        ctx.beginPath();
        ctx.moveTo(Math.cos(angle) * inner, Math.sin(angle) * inner);
        ctx.lineTo(Math.cos(angle) * outer, Math.sin(angle) * outer);
        ctx.stroke();
      }

      // Electric-blue current flow arc
      ctx.save();
      ctx.shadowColor = CONFIG.COLORS.electricBlue;
      ctx.shadowBlur = 16;
      ctx.strokeStyle = CONFIG.COLORS.electricBlue;
      ctx.lineWidth = 4;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(0, 0, radius + 12, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * state.currentFlow);
      ctx.stroke();
      ctx.restore();

      // Rotating amber commutator arm
      ctx.save();
      ctx.rotate(state.rotorAngle);

      const armGrad = ctx.createLinearGradient(-radius * 0.8, 0, radius * 0.8, 0);
      armGrad.addColorStop(0, CONFIG.COLORS.amberDeep);
      armGrad.addColorStop(0.5, CONFIG.COLORS.amberLight);
      armGrad.addColorStop(1, CONFIG.COLORS.amberDeep);

      ctx.shadowColor = CONFIG.COLORS.amber;
      ctx.shadowBlur = 14;
      ctx.strokeStyle = armGrad;
      ctx.lineWidth = 5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-radius * 0.78, 0);
      ctx.lineTo(radius * 0.78, 0);
      ctx.stroke();

      // Contact brushes at arm tips
      ctx.fillStyle = CONFIG.COLORS.amberLight;
      ctx.beginPath();
      ctx.arc(radius * 0.78, 0, 5.5, 0, Math.PI * 2);
      ctx.arc(-radius * 0.78, 0, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Center metallic hub
      const hubGrad = ctx.createRadialGradient(-4, -4, 2, 0, 0, 18);
      hubGrad.addColorStop(0, "#94a3b8");
      hubGrad.addColorStop(0.5, "#334155");
      hubGrad.addColorStop(1, "#0f172a");
      ctx.fillStyle = hubGrad;
      ctx.beginPath();
      ctx.arc(0, 0, 16, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = CONFIG.COLORS.electricBlue;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(0, 0, 16, 0, Math.PI * 2);
      ctx.stroke();

      ctx.restore();
    },

    drawNetworkLinks(ctx) {
      ctx.save();
      ctx.lineCap = "round";

      for (const link of state.networkLinks) {
        if (link.status === "active") {
          const isPos = link.polarity > 0;
          const color = isPos ? CONFIG.COLORS.amberLight : CONFIG.COLORS.electricBlue;

          ctx.shadowColor = color;
          ctx.shadowBlur = 10;
          ctx.strokeStyle = isPos ? "rgba(251, 191, 36, 0.72)" : "rgba(56, 189, 248, 0.72)";
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          ctx.moveTo(link.x1, link.y1);
          ctx.lineTo(link.x2, link.y2);
          ctx.stroke();
          ctx.shadowBlur = 0;

          // Animated DC pulse dot moving from node toward commutator
          const t = (state.elapsedTime * (0.65 + state.currentFlow * 0.9)) % 1;
          const px = link.x1 + (link.x2 - link.x1) * t;
          const py = link.y1 + (link.y2 - link.y1) * t;

          ctx.fillStyle = "#ffffff";
          ctx.beginPath();
          ctx.arc(px, py, 3, 0, Math.PI * 2);
          ctx.fill();
        } else if (link.status === "interrupted") {
          const flicker = 0.45 + 0.35 * Math.sin(state.elapsedTime * 18);
          ctx.setLineDash([7, 7]);
          ctx.strokeStyle = `rgba(239, 68, 68, ${flicker})`;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(link.x1, link.y1);
          ctx.lineTo(link.x2, link.y2);
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          // Inactive pathway
          ctx.strokeStyle = "rgba(148, 163, 184, 0.16)";
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(link.x1, link.y1);
          ctx.lineTo(link.x2, link.y2);
          ctx.stroke();
        }
      }

      ctx.restore();
    },

    drawHUD(ctx) {
      ctx.save();

      // Left glassmorphic telemetry card
      const cardX = 16;
      const cardY = 16;
      const cardW = 216;
      const cardH = 130;

      ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
      ctx.strokeStyle = CONFIG.COLORS.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(cardX, cardY, cardW, cardH, 10);
      ctx.fill();
      ctx.stroke();

      // Top electric-blue accent bar
      ctx.fillStyle = CONFIG.COLORS.electricBlue;
      ctx.fillRect(cardX + 12, cardY, 44, 2);

      ctx.fillStyle = CONFIG.COLORS.text;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.font = "600 12px ui-monospace, SFMono-Regular, Menlo, monospace";

      const stabPct = Math.round(state.circuitStability * 100);
      const stabColor =
        stabPct >= 75
          ? CONFIG.COLORS.electricBlue
          : stabPct >= 45
            ? CONFIG.COLORS.amberLight
            : CONFIG.COLORS.danger;

      const lines = [
        { label: "SCORE", value: `${Math.floor(state.score)}`, color: CONFIG.COLORS.amberLight },
        { label: "LIVES", value: `${state.lives}`, color: CONFIG.COLORS.text },
        { label: "LEVEL", value: `${state.level}/${CONFIG.MAX_LEVEL}`, color: CONFIG.COLORS.electricBlue },
        { label: "ROTOR", value: `${state.rotorSpeed.toFixed(2)} rad/s`, color: CONFIG.COLORS.text },
        { label: "FLOW ", value: `${Math.round(state.currentFlow * 100)}%`, color: CONFIG.COLORS.electricBlue },
        { label: "STAB ", value: `${stabPct}%`, color: stabColor },
      ];

      lines.forEach((item, i) => {
        const y = cardY + 12 + i * 18;
        ctx.fillStyle = CONFIG.COLORS.muted;
        ctx.fillText(item.label, cardX + 14, y);
        ctx.fillStyle = item.color;
        ctx.fillText(item.value, cardX + 72, y);
      });

      // Right-aligned system badge
      ctx.textAlign = "right";
      ctx.fillStyle = CONFIG.COLORS.electricBlue;
      ctx.font = "600 12px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(state.mode.toUpperCase(), state.width - 20, 22);

      ctx.fillStyle = CONFIG.COLORS.muted;
      ctx.font = "500 11px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(`${Math.round(state.fps)} FPS`, state.width - 20, 40);

      // Bottom-center objective tracker & Level 1 beginner instructions
      const objW = Math.min(state.width - 40, 380);
      const objX = (state.width - objW) / 2;
      const objY = state.height - 64;
      const progress = Physics.clamp(state.objective.holdTime / state.objective.targetHoldTime, 0, 1);

      ctx.fillStyle = "rgba(15, 23, 42, 0.78)";
      ctx.strokeStyle = state.objective.active ? CONFIG.COLORS.electricBlue : CONFIG.COLORS.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(objX, objY, objW, 46, 10);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillStyle = state.objective.active ? CONFIG.COLORS.electricBlue : CONFIG.COLORS.amberLight;
      ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
      const objLabel =
        state.level === 1
          ? "LVL 1: BASIC CIRCUIT — SUSTAIN FLOW >= 60% & STAB >= 72%"
          : state.level === 2
            ? `LVL 2: ROTATING COMMUTATORS (${Math.round(progress * 100)}%)`
            : state.level === 3
              ? `LVL 3: AMPHITHEATER MASTER CIRCUIT (${Math.round(progress * 100)}%)`
              : `OBJECTIVE: SUSTAIN CIRCUIT (${Math.round(progress * 100)}%)`;
      ctx.fillText(objLabel, state.width / 2, objY + 8);

      // Objective progress bar
      const barW = objW - 36;
      const barX = objX + 18;
      const barY = objY + 26;
      ctx.fillStyle = "rgba(148, 163, 184, 0.2)";
      ctx.beginPath();
      ctx.roundRect(barX, barY, barW, 8, 4);
      ctx.fill();

      if (progress > 0) {
        ctx.fillStyle = state.objective.active ? CONFIG.COLORS.electricBlue : CONFIG.COLORS.amber;
        ctx.beginPath();
        ctx.roundRect(barX, barY, barW * progress, 8, 4);
        ctx.fill();
      }

      if (state.level === 1) {
        ctx.fillStyle = CONFIG.COLORS.muted;
        ctx.font = "500 11px system-ui, -apple-system, sans-serif";
        ctx.fillText(
          "Drag nodes along rails • Tab to select • Space to flip +/− • Avoid same-charge collisions",
          state.width / 2,
          objY - 18
        );
      }

      // Transient charge collision warning banner
      if (state.warnings.timer > 0 && state.warnings.message) {
        const alpha = Math.min(1, state.warnings.timer * 1.4);
        const bw = Math.min(state.width - 40, 420);
        const bx = (state.width - bw) / 2;
        const by = 18;

        ctx.globalAlpha = alpha;
        ctx.fillStyle = "rgba(127, 29, 29, 0.88)";
        ctx.strokeStyle = CONFIG.COLORS.danger;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(bx, by, bw, 34, 8);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "#fecaca";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = "700 12px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText(`⚠ ${state.warnings.message}`, state.width / 2, by + 17);
        ctx.globalAlpha = 1;
      }

      ctx.restore();
    },

    drawOverlay(ctx, title, subtitle, accentColor = CONFIG.COLORS.amberLight) {
      const cx = state.width / 2;
      const cy = state.height * 0.5;
      const panelW = Math.min(state.width - 40, 460);
      const panelH = 156;

      ctx.save();
      ctx.fillStyle = CONFIG.COLORS.surface;
      ctx.fillRect(0, 0, state.width, state.height);

      // Center glassmorphic panel
      ctx.shadowColor = "rgba(0, 0, 0, 0.7)";
      ctx.shadowBlur = 32;
      ctx.fillStyle = "rgba(15, 23, 42, 0.86)";
      ctx.strokeStyle = "rgba(148, 163, 184, 0.25)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(cx - panelW / 2, cy - panelH / 2, panelW, panelH, 14);
      ctx.fill();
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Top glow hairline
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx - panelW * 0.25, cy - panelH / 2);
      ctx.lineTo(cx + panelW * 0.25, cy - panelH / 2);
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      ctx.fillStyle = accentColor;
      ctx.font = "700 28px system-ui, -apple-system, sans-serif";
      ctx.fillText(title, cx, cy - 18);

      ctx.fillStyle = CONFIG.COLORS.text;
      ctx.font = "400 14px system-ui, -apple-system, sans-serif";
      ctx.fillText(subtitle, cx, cy + 22);
      ctx.restore();
    },

    drawElectricArcs(ctx) {
      const cx = state.width / 2;
      const cy = state.height * 0.52;
      const radius = Math.min(state.width, state.height) * 0.22;

      ctx.save();
      ctx.strokeStyle = "rgba(56, 189, 248, 0.35)";
      ctx.shadowColor = CONFIG.COLORS.electricBlue;
      ctx.shadowBlur = 12;
      ctx.lineWidth = 1.6;

      // Two opposing animated lightning arcs radiating along the outer ring
      for (let arc = 0; arc < 2; arc += 1) {
        const baseAngle = state.elapsedTime * (0.9 + arc * 0.35) + arc * Math.PI;
        ctx.beginPath();
        const steps = 10;
        for (let i = 0; i <= steps; i += 1) {
          const t = i / steps;
          const a = baseAngle + t * 0.9;
          const jitter = Math.sin(state.elapsedTime * 22 + i * 3.7 + arc * 5) * 6;
          const r = radius + 24 + jitter;
          const px = cx + Math.cos(a) * r;
          const py = cy + Math.sin(a) * r;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
      ctx.restore();
    },

    drawMarimbaSilhouette(ctx) {
      const barCount = 12;
      const totalWidth = Math.min(state.width * 0.72, 680);
      const barGap = 8;
      const barWidth = (totalWidth - barGap * (barCount - 1)) / barCount;
      const startX = (state.width - totalWidth) / 2;
      const baseY = state.height - 18;

      ctx.save();
      for (let i = 0; i < barCount; i += 1) {
        const wave = 0.5 + 0.5 * Math.sin(state.elapsedTime * 2.2 - i * 0.55);
        const height = 22 + (barCount - i) * 3.5 + wave * 18;
        const x = startX + i * (barWidth + barGap);
        const y = baseY - height;

        const grad = ctx.createLinearGradient(x, y, x, baseY);
        if (i % 3 === 0) {
          grad.addColorStop(0, "rgba(251, 191, 36, 0.32)");
          grad.addColorStop(1, "rgba(180, 83, 9, 0.04)");
        } else {
          grad.addColorStop(0, "rgba(56, 189, 248, 0.24)");
          grad.addColorStop(1, "rgba(2, 132, 199, 0.03)");
        }

        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, height, [4, 4, 0, 0]);
        ctx.fill();
      }
      ctx.restore();
    },

    drawElectricalRails(ctx) {
      ctx.save();
      ctx.lineCap = "round";

      for (const rail of state.environment.rails) {
        const isPos = rail.polarity > 0;
        const color = isPos ? CONFIG.COLORS.amber : CONFIG.COLORS.electricBlue;
        const coreColor = isPos ? CONFIG.COLORS.amberLight : "#bae6fd";

        // Outer metallic conduit
        ctx.strokeStyle = "#1e293b";
        ctx.lineWidth = 10;
        ctx.beginPath();
        ctx.moveTo(rail.x1, rail.y1);
        ctx.lineTo(rail.x2, rail.y2);
        ctx.stroke();

        // Glowing live rail core
        ctx.shadowColor = color;
        ctx.shadowBlur = 14;
        ctx.strokeStyle = coreColor;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(rail.x1, rail.y1);
        ctx.lineTo(rail.x2, rail.y2);
        ctx.stroke();
        ctx.shadowBlur = 0;

        // Animated current pulse travelling along the rail
        const t = (state.elapsedTime * (0.45 + state.currentFlow * 0.7)) % 1;
        const pulseT = isPos ? t : 1 - t;
        const px = rail.x1 + (rail.x2 - rail.x1) * pulseT;
        const py = rail.y1 + (rail.y2 - rail.y1) * pulseT;

        ctx.fillStyle = "#ffffff";
        ctx.shadowColor = color;
        ctx.shadowBlur = 12;
        ctx.beginPath();
        ctx.arc(px, py, 3.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
      }

      ctx.restore();
    },

    drawAcousticDampeners(ctx) {
      ctx.save();

      for (const d of state.environment.dampeners) {
        ctx.save();
        ctx.translate(d.x, d.y);
        ctx.rotate(d.angle);

        const isActive = Boolean(d.active);
        const charge = d.charge || 0;
        const borderColor = isActive
          ? CONFIG.COLORS.danger
          : charge > 0.78
            ? CONFIG.COLORS.amberLight
            : "rgba(148, 163, 184, 0.35)";

        // Active interruption pulse halo
        if (isActive) {
          const pulse = 10 + Math.sin(state.elapsedTime * 16) * 4;
          ctx.strokeStyle = "rgba(239, 68, 68, 0.35)";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.roundRect(-d.w / 2 - pulse, -d.h / 2 - pulse, d.w + pulse * 2, d.h + pulse * 2, 10);
          ctx.stroke();
        }

        // Shadow & dark metallic housing
        ctx.shadowColor = isActive ? CONFIG.COLORS.danger : "rgba(0, 0, 0, 0.7)";
        ctx.shadowBlur = isActive ? 18 : 12;
        ctx.fillStyle = isActive ? "#2a1215" : "#1e293b";
        ctx.strokeStyle = borderColor;
        ctx.lineWidth = isActive ? 2.2 : 1.5;
        ctx.beginPath();
        ctx.roundRect(-d.w / 2, -d.h / 2, d.w, d.h, 5);
        ctx.fill();
        ctx.stroke();
        ctx.shadowBlur = 0;

        // Inner timing charge bar
        const isVertical = d.h > d.w;
        const fillColor = isActive
          ? CONFIG.COLORS.danger
          : charge > 0.78
            ? CONFIG.COLORS.amberLight
            : "rgba(56, 189, 248, 0.55)";
        ctx.fillStyle = fillColor;
        if (isVertical) {
          const fillH = Math.max(0, (d.h - 6) * charge);
          ctx.fillRect(-d.w * 0.25, d.h / 2 - 3 - fillH, d.w * 0.5, fillH);
        } else {
          const fillW = Math.max(0, (d.w - 6) * charge);
          ctx.fillRect(-d.w / 2 + 3, -d.h * 0.25, fillW, d.h * 0.5);
        }

        // Inner acoustic baffle ribs
        ctx.strokeStyle = isActive ? "rgba(254, 202, 202, 0.45)" : "rgba(56, 189, 248, 0.25)";
        ctx.lineWidth = 1;
        const ribs = 5;
        for (let i = 1; i < ribs; i += 1) {
          const frac = i / ribs - 0.5;
          ctx.beginPath();
          if (isVertical) {
            ctx.moveTo(-d.w * 0.3, frac * d.h);
            ctx.lineTo(d.w * 0.3, frac * d.h);
          } else {
            ctx.moveTo(frac * d.w, -d.h * 0.3);
            ctx.lineTo(frac * d.w, d.h * 0.3);
          }
          ctx.stroke();
        }

        ctx.restore();
      }

      ctx.restore();
    },

    drawChargedNodes(ctx) {
      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      const nodes = state.environment.nodes;
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        const isPos = node.polarity > 0;
        const isSelected = state.mode === GAME_STATE.PLAYING && i === state.input.selectedNodeIndex;
        const isHovered = state.mode === GAME_STATE.PLAYING && i === state.input.hoveredNodeIndex;
        const isDragging = state.mode === GAME_STATE.PLAYING && i === state.input.draggingNodeIndex;

        const glow = isPos ? CONFIG.COLORS.amber : CONFIG.COLORS.electricBlue;
        const fill = isPos ? "rgba(245, 158, 11, 0.22)" : "rgba(56, 189, 248, 0.22)";
        const stroke = isPos ? CONFIG.COLORS.amberLight : CONFIG.COLORS.electricBlue;
        const pulse = Math.sin(state.elapsedTime * 3 + node.x * 0.02) * 2;

        // Show valid movement rail guide for selected or dragged node
        if ((isSelected || isDragging) && node.movable) {
          ctx.save();
          ctx.setLineDash([6, 6]);
          ctx.strokeStyle = isPos ? "rgba(251, 191, 36, 0.55)" : "rgba(56, 189, 248, 0.55)";
          ctx.lineWidth = 2;
          ctx.beginPath();
          if (node.axis === "x") {
            ctx.moveTo(node.min, node.y);
            ctx.lineTo(node.max, node.y);
          } else {
            ctx.moveTo(node.x, node.min);
            ctx.lineTo(node.x, node.max);
          }
          ctx.stroke();
          ctx.restore();
        }

        // Outer charge halo
        const isConflict = state.warnings.conflictIndices.has(i);
        ctx.strokeStyle = isConflict
          ? "rgba(239, 68, 68, 0.85)"
          : isPos
            ? "rgba(251, 191, 36, 0.25)"
            : "rgba(56, 189, 248, 0.25)";
        ctx.lineWidth = isConflict ? 3 : 1.5;
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.radius + (isConflict ? 10 : 5) + pulse, 0, Math.PI * 2);
        ctx.stroke();

        // Selection / hover ring
        if (isSelected || isHovered) {
          ctx.strokeStyle = isSelected ? "#ffffff" : "rgba(255, 255, 255, 0.6)";
          ctx.lineWidth = isSelected ? 2.5 : 1.5;
          ctx.beginPath();
          ctx.arc(node.x, node.y, node.radius + (isDragging ? 11 : 9), 0, Math.PI * 2);
          ctx.stroke();
        }

        // Node body
        ctx.shadowColor = glow;
        ctx.shadowBlur = isSelected || isDragging ? 20 : 12;
        ctx.fillStyle = "#0b1120";
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = fill;
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.shadowBlur = 0;

        // Clear + / - polarity symbol
        ctx.fillStyle = stroke;
        ctx.font = "700 15px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText(isPos ? "+" : "−", node.x, node.y + 0.5);
      }

      ctx.restore();
    },

    drawSecondaryCommutators(ctx) {
      ctx.save();
      for (const comm of state.environment.commutators) {
        const isPos = comm.polarity > 0;
        const accent = isPos ? CONFIG.COLORS.amberLight : CONFIG.COLORS.electricBlue;

        ctx.save();
        ctx.translate(comm.x, comm.y);

        // Outer metallic bezel
        ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
        ctx.strokeStyle = "rgba(148, 163, 184, 0.42)";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(0, 0, comm.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Rotating split brushes
        ctx.rotate(comm.angle);
        ctx.shadowColor = accent;
        ctx.shadowBlur = 10;
        ctx.strokeStyle = accent;
        ctx.lineWidth = 3.5;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(-comm.radius * 0.72, 0);
        ctx.lineTo(comm.radius * 0.72, 0);
        ctx.moveTo(0, -comm.radius * 0.72);
        ctx.lineTo(0, comm.radius * 0.72);
        ctx.stroke();

        // Rotating electrical contact point terminals
        ctx.fillStyle = "#ffffff";
        const ptDist = comm.radius * 0.82;
        for (const offset of [0, Math.PI / 2, Math.PI, (Math.PI * 3) / 2]) {
          ctx.beginPath();
          ctx.arc(Math.cos(offset) * ptDist, Math.sin(offset) * ptDist, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.shadowBlur = 0;

        // Center cap
        ctx.fillStyle = "#0b1120";
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(0, 0, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.restore();
      }
      ctx.restore();
    },

    render() {
      const ctx = state.ctx;
      if (!ctx) return;

      Renderer.clear(ctx);
      Renderer.drawSpotlight(ctx);
      Renderer.drawAmphitheater(ctx);
      Renderer.drawMarimbaSilhouette(ctx);
      Renderer.drawAmbientParticles(ctx);
      Renderer.drawElectricalRails(ctx);
      Renderer.drawNetworkLinks(ctx);
      Renderer.drawAcousticDampeners(ctx);
      Renderer.drawChargedNodes(ctx);
      Renderer.drawElectricArcs(ctx);
      Renderer.drawSecondaryCommutators(ctx);
      Renderer.drawRotorStage(ctx);

      switch (state.mode) {
        case GAME_STATE.MENU:
          // Main menu UI is rendered cleanly via HTML/CSS overlay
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
            CONFIG.COLORS.electricBlue
          );
          break;
        case GAME_STATE.VICTORY:
          Renderer.drawHUD(ctx);
          Renderer.drawOverlay(
            ctx,
            "VICTORY",
            `Final Score: ${Math.floor(state.score)} — Press Enter, R, or Click to Play Again`,
            CONFIG.COLORS.electricBlue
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
  // Main Menu UI Module
  // ---------------------------------------------------------------------------
  const MenuUI = {
    els: {},
    audioCtx: null,

    init() {
      MenuUI.els = {
        overlay: document.getElementById("main-menu"),
        btnPlay: document.getElementById("btn-play"),
        btnLevels: document.getElementById("btn-levels"),
        btnInstructions: document.getElementById("btn-instructions"),
        btnSound: document.getElementById("btn-sound"),
        selectedLevelLabel: document.getElementById("menu-selected-level"),
        soundStatusLabel: document.getElementById("menu-sound-status"),
        modal: document.getElementById("menu-modal"),
        modalTitle: document.getElementById("modal-title"),
        btnModalClose: document.getElementById("btn-modal-close"),
        btnModalDone: document.getElementById("btn-modal-done"),
        modalInstructions: document.getElementById("modal-instructions"),
        modalLevels: document.getElementById("modal-levels"),
        modalSound: document.getElementById("modal-sound"),
        levelGrid: document.getElementById("level-grid"),
        btnToggleMute: document.getElementById("btn-toggle-mute"),
        volumeSlider: document.getElementById("volume-slider"),
        volumeValue: document.getElementById("volume-value"),
      };

      if (!MenuUI.els.overlay) return;

      MenuUI.els.btnPlay.addEventListener("click", () => {
        MenuUI.playUiTone(523.25);
        MenuUI.closeModal();
        Gameplay.startGame();
      });

      MenuUI.els.btnLevels.addEventListener("click", () => {
        MenuUI.playUiTone(392.0);
        MenuUI.openModal("Level Selection", "levels");
      });

      MenuUI.els.btnInstructions.addEventListener("click", () => {
        MenuUI.playUiTone(440.0);
        MenuUI.openModal("Instructions", "instructions");
      });

      MenuUI.els.btnSound.addEventListener("click", () => {
        MenuUI.playUiTone(329.63);
        MenuUI.openModal("Sound Settings", "sound");
      });

      MenuUI.els.btnModalClose.addEventListener("click", () => {
        MenuUI.playUiTone(293.66);
        MenuUI.closeModal();
      });

      MenuUI.els.btnModalDone.addEventListener("click", () => {
        MenuUI.playUiTone(349.23);
        MenuUI.closeModal();
      });

      MenuUI.els.modal.addEventListener("click", (event) => {
        if (event.target === MenuUI.els.modal) {
          MenuUI.closeModal();
        }
      });

      // Load saved unlocked level progress
      try {
        const saved = Number(localStorage.getItem("mpc_unlocked_level"));
        if (saved >= 1 && saved <= CONFIG.MAX_LEVEL) {
          state.unlockedLevel = saved;
        }
      } catch {
        // Ignore storage errors
      }

      // Level selection buttons (locked until previous level is completed)
      MenuUI.els.levelGrid.querySelectorAll(".level-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const level = Number(btn.dataset.level) || 1;
          if (level > state.unlockedLevel) {
            MenuUI.playUiTone(196.0);
            return;
          }
          state.selectedLevel = level;
          MenuUI.els.selectedLevelLabel.textContent = String(level);
          MenuUI.els.levelGrid.querySelectorAll(".level-btn").forEach((b) => {
            b.classList.toggle("active", b === btn);
          });
          MenuUI.playUiTone(261.63 + level * 55);
        });
      });

      MenuUI.syncLevelLocks();

      // Sound toggle & volume slider
      MenuUI.els.btnToggleMute.addEventListener("click", () => {
        state.audio.enabled = !state.audio.enabled;
        const on = state.audio.enabled;
        MenuUI.els.btnToggleMute.textContent = on ? "ON" : "OFF";
        MenuUI.els.btnToggleMute.classList.toggle("active", on);
        MenuUI.els.btnToggleMute.setAttribute("aria-pressed", String(on));
        MenuUI.els.soundStatusLabel.textContent = on ? "ON" : "OFF";
        if (on) MenuUI.playUiTone(587.33);
      });

      MenuUI.els.volumeSlider.addEventListener("input", (event) => {
        const value = Number(event.target.value);
        state.audio.volume = value / 100;
        MenuUI.els.volumeValue.textContent = `${value}%`;
      });

      MenuUI.syncVisibility();
    },

    openModal(title, section) {
      MenuUI.els.modalTitle.textContent = title;
      MenuUI.els.modalInstructions.classList.toggle("hidden", section !== "instructions");
      MenuUI.els.modalLevels.classList.toggle("hidden", section !== "levels");
      MenuUI.els.modalSound.classList.toggle("hidden", section !== "sound");
      MenuUI.els.modal.classList.remove("hidden");
    },

    closeModal() {
      if (MenuUI.els.modal) {
        MenuUI.els.modal.classList.add("hidden");
      }
    },

    isModalOpen() {
      return MenuUI.els.modal && !MenuUI.els.modal.classList.contains("hidden");
    },

    syncVisibility() {
      if (!MenuUI.els.overlay) return;
      MenuUI.els.overlay.classList.toggle("hidden", state.mode !== GAME_STATE.MENU);
    },

    syncLevelLocks() {
      if (!MenuUI.els.levelGrid) return;
      MenuUI.els.levelGrid.querySelectorAll(".level-btn").forEach((btn) => {
        const level = Number(btn.dataset.level) || 1;
        const locked = level > state.unlockedLevel;
        btn.disabled = locked;
        btn.classList.toggle("locked", locked);
        btn.title = locked ? `Complete Level ${level - 1} to unlock` : `Start Level ${level}`;
      });
    },

    playUiTone(freq) {
      if (!state.audio.enabled || state.audio.volume <= 0) return;
      try {
        if (!MenuUI.audioCtx) {
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          if (!AudioCtx) return;
          MenuUI.audioCtx = new AudioCtx();
        }
        const ctx = MenuUI.audioCtx;
        if (ctx.state === "suspended") ctx.resume();

        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(freq, ctx.currentTime);

        const peak = 0.14 * state.audio.volume;
        gain.gain.setValueAtTime(0.001, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(peak, ctx.currentTime + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.18);
      } catch {
        // Ignore audio errors if blocked by browser policy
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

    Renderer.initParticles();
    Renderer.resize();
    window.addEventListener("resize", Renderer.resize);

    Input.init();
    MenuUI.init();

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
