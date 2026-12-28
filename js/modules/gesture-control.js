
/*
==================================================
J.A.R.V.I.S. — ADVANCED GESTURE CONTROL
VERSION 0.7
==================================================

UPGRADES:
- Two independently tracked hands.
- Stable left/right pointer identities.
- Gradual pointer recovery after tracking loss.
- Adaptive One Euro pointer smoothing.
- Smooth 60fps pointer rendering.
- Air-tap button clicking.
- Pinch-and-hold panel dragging.
- Two-hand pinch zoom.
- Two-finger scrolling.
- Open-hand sideways deactivation.

==================================================
*/

const CONFIG = {
  handModel:
    "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",

  wasmPath:
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm",

  bundlePath:
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/vision_bundle.mjs",

  maximumHands: 2,

  pinchStart: 0.34,
  pinchRelease: 0.48,

  airTapCooldown: 500,
  airTapTargetPadding: 45,

  pointerMinCutoff: 1.15,
  pointerBeta: 0.035,
  pointerDerivativeCutoff: 1.2,

  pointerRenderSpeed: 24,
  pointerDeadZone: 0.12,

  screenMargin: 0.015,

  handLossFadeMs: 250,
  handLossHideMs: 1200,
  handLossCancelMs: 700,

  deactivateFlickDistance: 0.14,
  deactivateFlickMinimumPixels: 125,
  deactivateFlickWindow: 420,
  deactivateFlickMinimumSamples: 3,
  deactivateFlickVerticalTolerance: 0.16,

  minimumFrameInterval: 30,

  dragThreshold: 14,
  dragVisibleMargin: 50,

  minimumZoom: 0.75,
  maximumZoom: 1.5
};


// ================================================
// 1. CREATE CONTROLLER
// ================================================

export function createGestureController() {

  let detector = null;
  let video = null;
  let cameraStream = null;

  let active = false;
  let loading = false;
  let startSequence = 0;

  let trackingFrameId = null;
  let videoFrameCallbackId = null;
  let renderFrameId = null;

  let previousVideoTime = -1;
  let previousDetectionTime = 0;
  let lastDetectionTimestamp = 0;

  let statusElement = null;

  let lastStatusMessage = "";
  let lastSentActive = null;
  let lastSentLoading = null;

  const handStates = new Map();

  let primaryHandKey = null;
  let lastAnyHandSeen = 0;

  let dragState = null;
  let zoomState = null;

  let previousScroll = null;
  let scrollTarget = null;

  let flickSamples = [];

  let lastRenderTime = 0;


  // ==============================================
  // 2. UTILITIES
  // ==============================================

  function clamp(value, min, max) {
    return Math.max(
      min,
      Math.min(max, value)
    );
  }

  function distance(a, b) {
    return Math.hypot(
      a.x - b.x,
      a.y - b.y
    );
  }

  function calculateAlpha(cutoff, dt) {

    const tau = 1 / (
      2 * Math.PI * Math.max(cutoff, 0.001)
    );

    return 1 / (1 + tau / dt);
  }

  function setStatus(message) {

    if (statusElement) {
      statusElement.textContent =
        "GESTURE CONTROL: " + message;
    }

    if (
      message === lastStatusMessage &&
      active === lastSentActive &&
      loading === lastSentLoading
    ) {
      return;
    }

    lastStatusMessage = message;
    lastSentActive = active;
    lastSentLoading = loading;

    console.log(
      "[JARVIS GESTURE]",
      message
    );

    window.dispatchEvent(
      new CustomEvent("jarvis:gesture-status", {
        detail: {
          active,
          loading,
          message
        }
      })
    );
  }

  function closeDetector() {

    if (!detector) return;

    try {
      detector.close();
    } catch (error) {
      console.warn(
        "Gesture detector cleanup issue:",
        error
      );
    }

    detector = null;
  }


  // ==============================================
  // 3. POINTER APPEARANCE
  // ==============================================

  function createOverlay() {

    if (!document.getElementById("jarvisGestureStyle")) {

      const style = document.createElement("style");

      style.id = "jarvisGestureStyle";

      style.textContent = `

        .jarvis-hand-pointer {
          position: fixed;
          left: 0;
          top: 0;
          width: 48px;
          height: 48px;
          z-index: 99990;
          pointer-events: none;
          display: none;
          opacity: 0;
          transform: translate3d(50vw,50vh,0) translate(-50%,-50%);
          will-change: transform, opacity;
          transition: opacity 0.12s ease;
        }

        .jarvis-pointer-ring {
          position: absolute;
          inset: 0;
          border: 2px solid #72e4ff;
          border-radius: 50%;
          box-shadow: 0 0 10px rgba(54,186,255,.55);
        }

        .jarvis-pointer-inner {
          position: absolute;
          inset: 10px;
          border: 1px dashed #36baff;
          border-radius: 50%;
          animation: jarvisPointerSpin 6s linear infinite;
        }

        .jarvis-pointer-centre {
          position: absolute;
          top: 50%;
          left: 50%;
          width: 6px;
          height: 6px;
          transform: translate(-50%,-50%);
          border-radius: 50%;
          background: #ffffff;
          box-shadow: 0 0 12px currentColor;
        }

        .jarvis-pointer-label {
          position: absolute;
          top: -15px;
          left: 50%;
          transform: translateX(-50%);
          font: bold 8px Arial;
          letter-spacing: 1px;
          white-space: nowrap;
          color: #72e4ff;
          text-shadow: 0 0 6px #36baff;
        }

        .jarvis-left-pointer {
          filter: drop-shadow(0 0 8px #36baff);
        }

        .jarvis-right-pointer {
          filter: drop-shadow(0 0 9px #48ffcf);
        }

        .jarvis-right-pointer .jarvis-pointer-ring {
          border-color: #48ffcf;
          box-shadow: 0 0 12px rgba(72,255,207,.55);
        }

        .jarvis-right-pointer .jarvis-pointer-inner {
          border-color: #48ffcf;
        }

        .jarvis-right-pointer .jarvis-pointer-label {
          color: #48ffcf;
          text-shadow: 0 0 6px #48ffcf;
        }

        .jarvis-hand-pointer.air-tap {
          scale: .78;
          filter: drop-shadow(0 0 18px #ffffff);
        }

        .jarvis-hand-pointer.air-tap .jarvis-pointer-ring {
          border-color: white;
          box-shadow: 0 0 22px #ffffff;
        }

        .jarvis-gesture-hover {
          outline: 1px solid rgba(114,228,255,.5);
        }

        .jarvis-gesture-dragging {
          z-index: 9998 !important;
          outline: 1px solid rgba(72,255,207,.9) !important;
          box-shadow: 0 0 22px rgba(54,186,255,.3) !important;
          cursor: grabbing !important;
        }

        .jarvis-gesture-zoom-target {
          transform-origin: center center !important;
          will-change: scale;
          transition: none !important;
        }

        #jarvisGestureStatus {
          position: fixed;
          bottom: 15px;
          right: 15px;
          z-index: 99991;
          padding: 11px 15px;
          color: #72e4ff;
          background: rgba(4,17,31,.96);
          border: 1px solid rgba(70,185,235,.6);
          border-radius: 5px;
          font: 10px Arial, sans-serif;
          letter-spacing: 1px;
          pointer-events: none;
          box-shadow: 0 0 14px rgba(54,186,255,.2);
        }

        @keyframes jarvisPointerSpin {
          to {
            transform: rotate(360deg);
          }
        }

        @media (prefers-reduced-motion: reduce) {
          .jarvis-pointer-inner {
            animation: none;
          }
        }
      `;

      document.head.appendChild(style);
    }

    statusElement = document.getElementById(
      "jarvisGestureStatus"
    );

    if (!statusElement) {

      statusElement = document.createElement("div");

      statusElement.id = "jarvisGestureStatus";

      document.body.appendChild(statusElement);
    }
  }


  // ==============================================
  // 4. POINTER AND HAND STATE
  // ==============================================

  function createHandPointer(key) {

    createOverlay();

    const id = "jarvisPointer_" + key;

    let pointer = document.getElementById(id);

    if (pointer) return pointer;

    pointer = document.createElement("div");

    pointer.id = id;
    pointer.className = "jarvis-hand-pointer";

    pointer.classList.add(
      key === "left"
        ? "jarvis-left-pointer"
        : "jarvis-right-pointer"
    );

    pointer.innerHTML = `
      <div class="jarvis-pointer-label">
        ${key.toUpperCase()} HAND
      </div>
      <div class="jarvis-pointer-ring"></div>
      <div class="jarvis-pointer-inner"></div>
      <div class="jarvis-pointer-centre"></div>
    `;

    document.body.appendChild(pointer);

    return pointer;
  }

  function createHandState(key) {

    return {
      key,
      pointer: createHandPointer(key),

      targetX: window.innerWidth / 2,
      targetY: window.innerHeight / 2,

      renderX: window.innerWidth / 2,
      renderY: window.innerHeight / 2,

      filterX: window.innerWidth / 2,
      filterY: window.innerHeight / 2,

      velocityX: 0,
      velocityY: 0,

      filterVelocityX: 0,
      filterVelocityY: 0,

      previousRawX: 0,
      previousRawY: 0,
      previousTime: 0,

      filterInitialised: false,

      lastSeen: 0,
      lastPalm: null,
      visible: false,

      indexExtended: null,
      pinching: false,

      lastAirTap: 0,
      hoverTarget: null,

      pinchX: 0,
      pinchY: 0
    };
  }

  function getHandState(key) {

    if (!handStates.has(key)) {

      handStates.set(
        key,
        createHandState(key)
      );
    }

    return handStates.get(key);
  }


  // ==============================================
  // 5. SCREEN COORDINATES
  // ==============================================

  function mapToScreen(point) {

    const margin = CONFIG.screenMargin;

    return {
      x: clamp(
        (
          margin +
          (1 - 2 * margin) * (1 - point.x)
        ) * window.innerWidth,
        5,
        window.innerWidth - 5
      ),

      y: clamp(
        (
          margin +
          (1 - 2 * margin) * point.y
        ) * window.innerHeight,
        5,
        window.innerHeight - 5
      )
    };
  }

  function getPalmPosition(points) {

    const palmPoints = [
      points[0],
      points[5],
      points[9],
      points[13],
      points[17]
    ];

    return {
      x: palmPoints.reduce(
        (sum, item) => sum + item.x,
        0
      ) / palmPoints.length,

      y: palmPoints.reduce(
        (sum, item) => sum + item.y,
        0
      ) / palmPoints.length
    };
  }


  // ==============================================
  // 6. STABLE HAND IDENTITY
  // ==============================================

  function getHandLabel(result, index) {

    const categories =
      result.handedness?.[index] ||
      result.handednesses?.[index];

    const name = (
      categories?.[0]?.categoryName ||
      categories?.[0]?.displayName ||
      ""
    ).toLowerCase();

    if (name.includes("left")) return "left";
    if (name.includes("right")) return "right";

    return null;
  }

  function chooseHandKey(
    label,
    palm,
    timestamp,
    usedKeys
  ) {

    const candidates = ["left", "right"]
      .filter(key => !usedKeys.has(key));

    if (!candidates.length) {
      return label || "left";
    }

    let nearestKey = null;
    let nearestDistance = Infinity;

    candidates.forEach(key => {

      const state = handStates.get(key);

      if (
        !state ||
        !state.lastPalm ||
        timestamp - state.lastSeen > 1500
      ) {
        return;
      }

      const difference = distance(
        palm,
        state.lastPalm
      );

      if (difference < nearestDistance) {
        nearestDistance = difference;
        nearestKey = key;
      }
    });

    if (label && candidates.includes(label)) {

      const labelledState =
        handStates.get(label);

      if (
        labelledState &&
        labelledState.lastPalm &&
        timestamp - labelledState.lastSeen < 1500
      ) {

        const labelledDistance = distance(
          palm,
          labelledState.lastPalm
        );

        // Prefer spatial continuity if labels briefly flip.
        if (
          nearestKey &&
          nearestKey !== label &&
          nearestDistance + 0.10 < labelledDistance
        ) {
          return nearestKey;
        }
      }

      return label;
    }

    if (
      nearestKey &&
      nearestDistance < 0.4
    ) {
      return nearestKey;
    }

    // When no prior identity exists, give the pointers
    // consistent visual left/right positions.
    if (candidates.length === 2) {
      return palm.x > 0.5
        ? "left"
        : "right";
    }

    return candidates[0];
  }


  // ==============================================
  // 7. ADAPTIVE SMOOTHING
  // ==============================================

  function resetPointerFilter(
    state,
    x,
    y,
    timestamp
  ) {

    state.filterInitialised = true;

    state.filterX = x;
    state.filterY = y;

    state.targetX = x;
    state.targetY = y;

    state.renderX = x;
    state.renderY = y;

    state.velocityX = 0;
    state.velocityY = 0;

    state.filterVelocityX = 0;
    state.filterVelocityY = 0;

    state.previousRawX = x;
    state.previousRawY = y;

    state.previousTime = timestamp;

    state.visible = true;
  }

  function updatePointerFilter(
    state,
    x,
    y,
    timestamp
  ) {

    if (
      !state.filterInitialised ||
      timestamp - state.previousTime > 800
    ) {
      resetPointerFilter(
        state,
        x,
        y,
        timestamp
      );

      return;
    }

    const elapsed = clamp(
      timestamp - state.previousTime,
      8,
      100
    );

    const dt = elapsed / 1000;

    const rawVelocityX =
      (x - state.previousRawX) / dt;

    const rawVelocityY =
      (y - state.previousRawY) / dt;

    const derivativeAlpha = calculateAlpha(
      CONFIG.pointerDerivativeCutoff,
      dt
    );

    state.filterVelocityX +=
      (
        rawVelocityX - state.filterVelocityX
      ) * derivativeAlpha;

    state.filterVelocityY +=
      (
        rawVelocityY - state.filterVelocityY
      ) * derivativeAlpha;

    const cutoffX =
      CONFIG.pointerMinCutoff +
      CONFIG.pointerBeta *
      Math.abs(state.filterVelocityX);

    const cutoffY =
      CONFIG.pointerMinCutoff +
      CONFIG.pointerBeta *
      Math.abs(state.filterVelocityY);

    const alphaX = calculateAlpha(cutoffX, dt);
    const alphaY = calculateAlpha(cutoffY, dt);

    const previousX = state.filterX;
    const previousY = state.filterY;

    const nextX =
      previousX + alphaX * (x - previousX);

    const nextY =
      previousY + alphaY * (y - previousY);

    if (
      Math.abs(nextX - previousX) >
      CONFIG.pointerDeadZone
    ) {
      state.filterX = nextX;
    }

    if (
      Math.abs(nextY - previousY) >
      CONFIG.pointerDeadZone
    ) {
      state.filterY = nextY;
    }

    // Track movement for gentle prediction during
    // very short gaps in camera detection.

    state.velocityX =
      (state.filterX - previousX) / dt;

    state.velocityY =
      (state.filterY - previousY) / dt;

    state.previousRawX = x;
    state.previousRawY = y;
    state.previousTime = timestamp;

    state.targetX = state.filterX;
    state.targetY = state.filterY;

    state.visible = true;
  }

  function updateHandPosition(
    points,
    state,
    timestamp
  ) {

    // Blend fingertip with its neighbouring joint.
    // This reduces small fingertip tracking movements.

    const fingertip = {
      x: points[8].x * 0.88 +
         points[7].x * 0.12,

      y: points[8].y * 0.88 +
         points[7].y * 0.12
    };

    const screen = mapToScreen(fingertip);

    updatePointerFilter(
      state,
      screen.x,
      screen.y,
      timestamp
    );

    const pinchPoint = {
      x: (points[4].x + points[8].x) / 2,
      y: (points[4].y + points[8].y) / 2
    };

    const pinchScreen = mapToScreen(pinchPoint);

    state.pinchX = pinchScreen.x;
    state.pinchY = pinchScreen.y;
  }


  // ==============================================
  // 8. CONTINUOUS POINTER RENDERING
  // ==============================================

  function renderPointers(timestamp) {

    if (!active) return;

    const now = performance.now();

    const dt = lastRenderTime
      ? clamp(timestamp - lastRenderTime, 1, 50) / 1000
      : 1 / 60;

    const blend = 1 - Math.exp(
      -CONFIG.pointerRenderSpeed * dt
    );

    for (const state of handStates.values()) {

      if (!state.lastSeen) {
        state.pointer.style.display = "none";
        continue;
      }

      const age = Math.max(
        0,
        now - state.lastSeen
      );

      if (age > CONFIG.handLossHideMs) {

        state.pointer.style.display = "none";
        state.visible = false;

        continue;
      }

      // Retain the pointer through brief detection
      // gaps, then fade it instead of blinking.

      let opacity = 1;

      if (age > CONFIG.handLossFadeMs) {

        opacity = 1 - (
          (age - CONFIG.handLossFadeMs) /
          (
            CONFIG.handLossHideMs -
            CONFIG.handLossFadeMs
          )
        );
      }

      state.pointer.style.opacity =
        String(clamp(opacity, 0, 1));

      // Only predict for a very short period.
      // This prevents sudden pointer freezing without
      // allowing it to drift too far.

      const predictionTime =
        Math.min(age, 55) / 1000;

      const predictedX =
        state.targetX +
        clamp(state.velocityX, -700, 700) *
        predictionTime;

      const predictedY =
        state.targetY +
        clamp(state.velocityY, -700, 700) *
        predictionTime;

      state.renderX +=
        (predictedX - state.renderX) * blend;

      state.renderY +=
        (predictedY - state.renderY) * blend;

      state.pointer.style.transform =
        `translate3d(${state.renderX}px,${state.renderY}px,0) translate(-50%,-50%)`;

      state.pointer.style.display = "block";

      updateHoverTarget(state);
    }

    lastRenderTime = timestamp;

    renderFrameId =
      requestAnimationFrame(renderPointers);
  }


  // ==============================================
  // 9. HAND GEOMETRY
  // ==============================================

  function angleBetween(a, b, c) {

    const abx = a.x - b.x;
    const aby = a.y - b.y;

    const cbx = c.x - b.x;
    const cby = c.y - b.y;

    const dot =
      abx * cbx + aby * cby;

    const magAB = Math.hypot(abx, aby);
    const magCB = Math.hypot(cbx, cby);

    if (!magAB || !magCB) return 0;

    return Math.acos(
      clamp(
        dot / (magAB * magCB),
        -1,
        1
      )
    ) * 180 / Math.PI;
  }

  function isFingerExtended(points, tip, joint) {

    const wrist = points[0];

    return distance(points[tip], wrist) >
      distance(points[joint], wrist) * 1.12;
  }

  function classifyHand(points, state) {

    const indexAngle = angleBetween(
      points[5],
      points[6],
      points[8]
    );

    const previousIndexState =
      state.indexExtended;

    let indexExtended;

    if (previousIndexState === null) {

      indexExtended = indexAngle > 145;

    } else if (previousIndexState) {

      indexExtended = indexAngle > 130;

    } else {

      indexExtended = indexAngle > 150;
    }

    state.indexExtended = indexExtended;

    const middle = isFingerExtended(
      points,
      12,
      10
    );

    const ring = isFingerExtended(
      points,
      16,
      14
    );

    const pinky = isFingerExtended(
      points,
      20,
      18
    );

    const palmScale = Math.max(
      distance(points[0], points[9]),
      0.001
    );

    const pinchDistance =
      distance(points[4], points[8]) /
      palmScale;

    const wasPinching = state.pinching;

    state.pinching = wasPinching
      ? pinchDistance < CONFIG.pinchRelease
      : pinchDistance < CONFIG.pinchStart;

    if (state.pinching) return "PINCH";

    if (
      indexExtended &&
      middle &&
      !ring &&
      !pinky
    ) {
      return "SCROLL";
    }

    if (
      indexExtended &&
      middle &&
      ring &&
      pinky
    ) {
      return "OPEN_HAND";
    }

    if (
      indexExtended &&
      !middle &&
      !ring &&
      !pinky
    ) {
      return "POINT";
    }

    return "IDLE";
  }


  // ==============================================
  // 10. ELEMENT TARGETING
  // ==============================================

  function getElementAt(x, y) {

    const element = document.elementFromPoint(x, y);

    if (!element) return null;

    if (
      element.closest(
        ".jarvis-hand-pointer, #jarvisGestureStatus"
      )
    ) {
      return null;
    }

    return element;
  }

  function getClickableElement(element) {

    if (!element) return null;

    return element.closest(
      "button, a, [role='button'], [data-gesture-click], input, select, textarea, [contenteditable='true']"
    );
  }

  function getDraggableElement(element) {

    if (!element) return null;

    return element.closest(
      ".note-card, .panel, [data-gesture-draggable='true']"
    );
  }

  function getZoomableElement(element) {

    if (!element) return null;

    return element.closest(
      ".panel, .note-card, .response-panel"
    );
  }

  function isUsableTarget(element) {

    if (!element || !element.isConnected) {
      return false;
    }

    if (element.disabled) return false;

    if (
      element.getAttribute("aria-disabled") === "true"
    ) {
      return false;
    }

    if (
      getComputedStyle(element).visibility === "hidden"
    ) {
      return false;
    }

    const rect = element.getBoundingClientRect();

    return rect.width > 0 && rect.height > 0;
  }

  function pointInsideTarget(
    x,
    y,
    target,
    padding = 0
  ) {

    if (!target) return false;

    const rect = target.getBoundingClientRect();

    return (
      x >= rect.left - padding &&
      x <= rect.right + padding &&
      y >= rect.top - padding &&
      y <= rect.bottom + padding
    );
  }


  // ==============================================
  // 11. AIR-TAP CLICKING
  // ==============================================

  function updateHoverTarget(state) {

    const element = getElementAt(
      state.renderX,
      state.renderY
    );

    const clickable =
      getClickableElement(element);

    if (
      clickable &&
      isUsableTarget(clickable)
    ) {

      if (
        state.hoverTarget &&
        state.hoverTarget !== clickable
      ) {
        state.hoverTarget.classList.remove(
          "jarvis-gesture-hover"
        );
      }

      state.hoverTarget = clickable;

      state.hoverTarget.classList.add(
        "jarvis-gesture-hover"
      );

      return;
    }

    if (
      state.hoverTarget &&
      !pointInsideTarget(
        state.renderX,
        state.renderY,
        state.hoverTarget,
        12
      )
    ) {

      state.hoverTarget.classList.remove(
        "jarvis-gesture-hover"
      );

      state.hoverTarget = null;
    }
  }

  function airTap(state, timestamp) {

    if (
      timestamp - state.lastAirTap <
      CONFIG.airTapCooldown
    ) {
      return;
    }

    // Use the visible pointer position so the target
    // matches what appears on screen.

    const element = getElementAt(
      state.renderX,
      state.renderY
    );

    const currentTarget =
      getClickableElement(element);

    let target = currentTarget;

    if (
      !target &&
      state.hoverTarget &&
      pointInsideTarget(
        state.renderX,
        state.renderY,
        state.hoverTarget,
        CONFIG.airTapTargetPadding
      )
    ) {
      target = state.hoverTarget;
    }

    if (!isUsableTarget(target)) {

      setStatus(
        "AIR TAP · NO BUTTON UNDER POINTER"
      );

      return;
    }

    try {

      target.click();

      state.lastAirTap = timestamp;

      state.pointer.classList.add("air-tap");

      setTimeout(() => {
        state.pointer?.classList.remove("air-tap");
      }, 160);

      setStatus("AIR TAP · BUTTON ACTIVATED");

    } catch (error) {

      console.error(
        "JARVIS air-tap click failed:",
        error
      );

      setStatus("CLICK ERROR");
    }
  }

  function processAirTap(record, timestamp) {

    const state = record.state;

    if (
      record.wasIndexExtended === true &&
      state.indexExtended === false &&
      !state.pinching &&
      record.gesture === "IDLE"
    ) {
      airTap(state, timestamp);
    }
  }


  // ==============================================
  // 12. PINCH-AND-HOLD DRAGGING
  // ==============================================

  function startDrag(record) {

    const state = record.state;

    const element = getElementAt(
      state.pinchX,
      state.pinchY
    );

    if (getClickableElement(element)) {

      setStatus(
        "BUTTON UNDER POINTER · USE AIR TAP"
      );

      return;
    }

    const target = getDraggableElement(element);

    if (!target) {

      setStatus("PINCH · NO PANEL TO MOVE");

      return;
    }

    dragState = {
      owner: state.key,
      target,

      startX: state.pinchX,
      startY: state.pinchY,

      rect: target.getBoundingClientRect(),

      originX: 0,
      originY: 0,

      dragging: false
    };

    const computed =
      getComputedStyle(target).translate;

    if (computed && computed !== "none") {

      const values =
        computed.match(/-?\d*\.?\d+px/g) || [];

      dragState.originX = values[0]
        ? parseFloat(values[0])
        : 0;

      dragState.originY = values[1]
        ? parseFloat(values[1])
        : 0;
    }

    setStatus("PANEL GRABBED");
  }

  function updateDrag(record) {

    if (
      !dragState ||
      dragState.owner !== record.state.key
    ) {
      return;
    }

    const state = record.state;

    const dx = state.pinchX - dragState.startX;
    const dy = state.pinchY - dragState.startY;

    if (
      !dragState.dragging &&
      Math.hypot(dx, dy) <= CONFIG.dragThreshold
    ) {
      return;
    }

    dragState.dragging = true;

    const target = dragState.target;
    const rect = dragState.rect;
    const margin = CONFIG.dragVisibleMargin;

    target.classList.add(
      "jarvis-gesture-dragging"
    );

    const minDx = margin - rect.right;
    const maxDx =
      window.innerWidth - margin - rect.left;

    const minDy = margin - rect.bottom;
    const maxDy =
      window.innerHeight - margin - rect.top;

    const boundedDx = minDx <= maxDx
      ? clamp(dx, minDx, maxDx)
      : 0;

    const boundedDy = minDy <= maxDy
      ? clamp(dy, minDy, maxDy)
      : 0;

    const nextX =
      dragState.originX + boundedDx;

    const nextY =
      dragState.originY + boundedDy;

    target.style.translate =
      `${nextX}px ${nextY}px`;

    setStatus("MOVING PANEL");
  }

  function finishDrag() {

    if (!dragState) return;

    dragState.target.classList.remove(
      "jarvis-gesture-dragging"
    );

    setStatus(
      dragState.dragging
        ? "PANEL POSITION SET"
        : "PINCH RELEASED"
    );

    dragState = null;
  }


  // ==============================================
  // 13. TWO-HAND PINCH ZOOM
  // ==============================================

  function getCurrentScale(element) {

    const inlineScale = parseFloat(
      element.style.scale
    );

    if (Number.isFinite(inlineScale)) {
      return inlineScale;
    }

    const computedScale = parseFloat(
      getComputedStyle(element).scale
    );

    return Number.isFinite(computedScale)
      ? computedScale
      : 1;
  }

  function startZoom(first, second) {

    const midpoint = {
      x: (
        first.state.pinchX +
        second.state.pinchX
      ) / 2,

      y: (
        first.state.pinchY +
        second.state.pinchY
      ) / 2
    };

    let target = getZoomableElement(
      getElementAt(midpoint.x, midpoint.y)
    );

    if (!target) {

      target = getZoomableElement(
        getElementAt(
          first.state.renderX,
          first.state.renderY
        )
      );
    }

    if (!target) {

      target = getZoomableElement(
        getElementAt(
          second.state.renderX,
          second.state.renderY
        )
      );
    }

    if (!target) {

      setStatus(
        "TWO HANDS DETECTED · POSITION OVER A PANEL"
      );

      return;
    }

    const initialDistance = distance(
      {
        x: first.state.pinchX,
        y: first.state.pinchY
      },
      {
        x: second.state.pinchX,
        y: second.state.pinchY
      }
    );

    zoomState = {
      target,

      initialDistance: Math.max(
        initialDistance,
        40
      ),

      initialScale: getCurrentScale(target)
    };

    target.classList.add(
      "jarvis-gesture-zoom-target"
    );

    setStatus("TWO-HAND ZOOM READY");
  }

  function updateZoom(first, second) {

    if (!zoomState) {
      startZoom(first, second);
      return;
    }

    const currentDistance = distance(
      {
        x: first.state.pinchX,
        y: first.state.pinchY
      },
      {
        x: second.state.pinchX,
        y: second.state.pinchY
      }
    );

    const ratio =
      currentDistance / zoomState.initialDistance;

    const newScale = clamp(
      zoomState.initialScale * ratio,
      CONFIG.minimumZoom,
      CONFIG.maximumZoom
    );

    zoomState.target.style.scale =
      newScale.toFixed(2);

    setStatus(
      "TWO-HAND ZOOM · " +
      Math.round(newScale * 100) +
      "%"
    );
  }

  function finishZoom() {

    if (!zoomState) return;

    zoomState.target.classList.remove(
      "jarvis-gesture-zoom-target"
    );

    zoomState = null;

    setStatus("ZOOM SET");
  }


  // ==============================================
  // 14. SCROLLING
  // ==============================================

  function getScrollTarget(x, y) {

    let element = getElementAt(x, y);

    while (
      element &&
      element !== document.body
    ) {

      const style = getComputedStyle(element);

      const canScroll =
        /(auto|scroll)/.test(style.overflowY) &&
        element.scrollHeight >
          element.clientHeight + 2;

      if (canScroll) return element;

      element = element.parentElement;
    }

    return window;
  }

  function resetScroll() {
    previousScroll = null;
    scrollTarget = null;
  }

  function scrollContent(state) {

    const x = state.targetX;
    const y = state.targetY;

    if (!previousScroll) {

      previousScroll = { x, y };

      scrollTarget = getScrollTarget(x, y);

      setStatus("SCROLLING");

      return;
    }

    const dy = y - previousScroll.y;

    const amount = -dy * CONFIG.scrollSensitivity;

    if (
      !scrollTarget ||
      scrollTarget === window
    ) {

      window.scrollBy({
        top: amount,
        behavior: "auto"
      });

    } else {

      scrollTarget.scrollTop += amount;
    }

    previousScroll = { x, y };
  }


  // ==============================================
  // 15. SIDEWAYS FLICK TO DEACTIVATE
  // ==============================================

  function detectDeactivateFlick(
    x,
    y,
    timestamp
  ) {

    flickSamples.push({
      x,
      y,
      time: timestamp
    });

    flickSamples = flickSamples.filter(
      sample =>
        timestamp - sample.time <=
        CONFIG.deactivateFlickWindow
    );

    if (
      flickSamples.length <
      CONFIG.deactivateFlickMinimumSamples
    ) {
      return false;
    }

    const first = flickSamples[0];

    const last =
      flickSamples[flickSamples.length - 1];

    const duration = last.time - first.time;

    if (
      duration < 55 ||
      duration > CONFIG.deactivateFlickWindow
    ) {
      return false;
    }

    const dx = last.x - first.x;
    const dy = last.y - first.y;

    const distanceThreshold = Math.max(
      CONFIG.deactivateFlickMinimumPixels,
      window.innerWidth *
        CONFIG.deactivateFlickDistance
    );

    const verticalTolerance = Math.max(
      85,
      window.innerHeight *
        CONFIG.deactivateFlickVerticalTolerance
    );

    const yValues = flickSamples.map(
      sample => sample.y
    );

    const verticalRange =
      Math.max(...yValues) -
      Math.min(...yValues);

    let totalTravel = 0;

    for (let i = 1; i < flickSamples.length; i++) {

      totalTravel += Math.abs(
        flickSamples[i].x -
        flickSamples[i - 1].x
      );
    }

    const mostlyStraight =
      totalTravel > 0 &&
      Math.abs(dx) / totalTravel > 0.65;

    return (
      Math.abs(dx) >= distanceThreshold &&
      Math.abs(dy) <= verticalTolerance &&
      verticalRange <= verticalTolerance * 1.25 &&
      mostlyStraight
    );
  }


  // ==============================================
  // 16. BUILD HAND RECORDS
  // ==============================================

  function buildHandRecords(result, timestamp) {

    const landmarks = result.landmarks || [];

    const usedKeys = new Set();

    const records = [];

    for (
      let index = 0;
      index < landmarks.length;
      index += 1
    ) {

      const points = landmarks[index];

      const palm = getPalmPosition(points);

      const label = getHandLabel(
        result,
        index
      );

      const key = chooseHandKey(
        label,
        palm,
        timestamp,
        usedKeys
      );

      usedKeys.add(key);

      const state = getHandState(key);

      const wasIndexExtended =
        state.indexExtended;

      const wasPinching = state.pinching;

      const gesture = classifyHand(
        points,
        state
      );

      const timeSinceLastSeen =
        state.lastSeen
          ? timestamp - state.lastSeen
          : Infinity;

      // Preserve the previous filter through short gaps.
      // Reset only after a long loss of the hand.

      if (
        timeSinceLastSeen >
        CONFIG.handLossHideMs
      ) {
        state.filterInitialised = false;
      }

      state.lastSeen = timestamp;
      state.lastPalm = palm;
      state.visible = true;

      updateHandPosition(
        points,
        state,
        timestamp
      );

      records.push({
        key,
        points,
        palm,
        state,
        gesture,
        wasIndexExtended,
        wasPinching
      });
    }

    return records;
  }


  // ==============================================
  // 17. PROCESS HANDS
  // ==============================================

  function processHands(result, detectionTime) {

    // Use the same clock as requestAnimationFrame
    // for pointer retention and recovery.

    const now = performance.now();

    const records = buildHandRecords(
      result,
      now
    );

    if (!records.length) {

      const lostFor =
        now - lastAnyHandSeen;

      if (
        lastAnyHandSeen &&
        lostFor < CONFIG.handLossCancelMs
      ) {

        setStatus("ACTIVE · REACQUIRING HAND");

        return;
      }

      if (dragState) finishDrag();
      if (zoomState) finishZoom();

      resetScroll();

      flickSamples = [];

      if (lostFor > CONFIG.handLossHideMs) {
        setStatus("ACTIVE · HAND NOT DETECTED");
      }

      return;
    }

    lastAnyHandSeen = now;

    // Keep a consistent primary hand for normal
    // scrolling and the deactivation gesture.

    let primary = records.find(
      record => record.key === primaryHandKey
    );

    if (!primary) {
      primary = records[0];
      primaryHandKey = primary.key;
    }

    // Air-tap can be performed using either hand.

    for (const record of records) {

      processAirTap(
        record,
        now
      );

      if (
        record.key === primaryHandKey &&
        record.gesture === "OPEN_HAND"
      ) {

        const screen = mapToScreen(
          record.palm
        );

        if (
          detectDeactivateFlick(
            screen.x,
            screen.y,
            now
          )
        ) {

          flickSamples = [];

          setStatus(
            "SIDEWAYS FLICK · DEACTIVATING"
          );

          void stop();

          return;
        }

      } else if (
        record.key === primaryHandKey
      ) {

        flickSamples = [];
      }
    }

    // Both hands pinching activates zoom mode.

    const pinchingHands = records.filter(
      record => record.state.pinching
    );

    if (pinchingHands.length >= 2) {

      if (dragState) finishDrag();

      resetScroll();

      updateZoom(
        pinchingHands[0],
        pinchingHands[1]
      );

      setStatus("TWO-HAND ZOOM ACTIVE");

      return;
    }

    if (zoomState) {
      finishZoom();
      return;
    }

    // One hand can grab and move a panel.

    if (primary.state.pinching) {

      resetScroll();

      if (
        !dragState ||
        dragState.owner !== primary.key
      ) {

        if (dragState) finishDrag();

        startDrag(primary);
      }

      updateDrag(primary);

      return;
    }

    if (
      dragState &&
      dragState.owner === primary.key
    ) {
      finishDrag();
    }

    if (primary.gesture === "SCROLL") {

      scrollContent(primary.state);

      setStatus("SCROLLING");

      return;
    }

    resetScroll();

    if (records.length === 2) {

      setStatus("ACTIVE · TWO POINTERS");

    } else if (
      primary.gesture === "POINT"
    ) {

      setStatus("ACTIVE · AIR-TAP READY");

    } else if (
      primary.gesture === "OPEN_HAND"
    ) {

      setStatus(
        "ACTIVE · OPEN HAND · FLICK TO DEACTIVATE"
      );

    } else {

      setStatus("ACTIVE · READY");
    }
  }


  // ==============================================
  // 18. CAMERA VIDEO
  // ==============================================

  function createHiddenVideo() {

    video = document.createElement("video");

    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;

    video.setAttribute("aria-hidden", "true");

    video.style.cssText = `
      position: fixed;
      left: -2000px;
      top: 0;
      width: 640px;
      height: 480px;
      opacity: 0;
      pointer-events: none;
    `;

    document.body.appendChild(video);
  }


  // ==============================================
  // 19. LOAD MEDIAPIPE
  // ==============================================

  async function loadDetector() {

    setStatus("LOADING HAND TRACKING ENGINE");

    const {
      FilesetResolver,
      HandLandmarker
    } = await import(CONFIG.bundlePath);

    const visionFiles =
      await FilesetResolver.forVisionTasks(
        CONFIG.wasmPath
      );

    const options = {

      baseOptions: {
        modelAssetPath: CONFIG.handModel,
        delegate: "GPU"
      },

      runningMode: "VIDEO",

      numHands: CONFIG.maximumHands,

      minHandDetectionConfidence: 0.55,
      minHandPresenceConfidence: 0.55,
      minTrackingConfidence: 0.55
    };

    try {

      detector =
        await HandLandmarker.createFromOptions(
          visionFiles,
          options
        );

    } catch (gpuError) {

      console.warn(
        "GPU setup failed. Trying CPU.",
        gpuError
      );

      options.baseOptions.delegate = "CPU";

      detector =
        await HandLandmarker.createFromOptions(
          visionFiles,
          options
        );
    }
  }


  // ==============================================
  // 20. CAMERA FRAME LOOP
  // ==============================================

  function processVideoFrame(timestamp) {

    if (!active || !video || !detector) return;

    if (video.readyState < 2) return;

    if (video.currentTime === previousVideoTime) {
      return;
    }

    if (
      previousDetectionTime &&
      timestamp - previousDetectionTime <
        CONFIG.minimumFrameInterval
    ) {
      return;
    }

    previousVideoTime = video.currentTime;
    previousDetectionTime = timestamp;

    const detectionTimestamp = Math.max(
      timestamp,
      lastDetectionTimestamp + 1
    );

    lastDetectionTimestamp =
      detectionTimestamp;

    try {

      const result = detector.detectForVideo(
        video,
        detectionTimestamp
      );

      processHands(
        result,
        detectionTimestamp
      );

    } catch (error) {

      console.error(
        "JARVIS tracking error:",
        error
      );

      setStatus("TRACKING ERROR");
    }
  }

  function scheduleTrackingFrame() {

    if (!active || !video) return;

    if (
      typeof video.requestVideoFrameCallback ===
      "function"
    ) {

      videoFrameCallbackId =
        video.requestVideoFrameCallback(
          timestamp => {

            videoFrameCallbackId = null;

            processVideoFrame(timestamp);

            scheduleTrackingFrame();
          }
        );

      return;
    }

    trackingFrameId =
      requestAnimationFrame(timestamp => {

        trackingFrameId = null;

        processVideoFrame(timestamp);

        scheduleTrackingFrame();
      });
  }

  function cancelTrackingFrames() {

    if (
      videoFrameCallbackId !== null &&
      video &&
      typeof video.cancelVideoFrameCallback ===
        "function"
    ) {

      video.cancelVideoFrameCallback(
        videoFrameCallbackId
      );
    }

    videoFrameCallbackId = null;

    if (trackingFrameId !== null) {
      cancelAnimationFrame(trackingFrameId);
    }

    trackingFrameId = null;

    if (renderFrameId !== null) {
      cancelAnimationFrame(renderFrameId);
    }

    renderFrameId = null;
  }


  // ==============================================
  // 21. START CAMERA
  // ==============================================

  async function start() {

    if (active || loading) return;

    const thisStart = ++startSequence;

    loading = true;

    createOverlay();

    setStatus("STARTING");

    try {

      if (
        !navigator.mediaDevices ||
        !navigator.mediaDevices.getUserMedia
      ) {

        throw new Error(
          "Camera access is unavailable. Open JARVIS using HTTPS."
        );
      }

      await loadDetector();

      if (thisStart !== startSequence) {
        closeDetector();
        return;
      }

      setStatus("REQUESTING CAMERA PERMISSION");

      const stream =
        await navigator.mediaDevices.getUserMedia({

          audio: false,

          video: {
            facingMode: "user",
            width: { ideal: 640 },
            height: { ideal: 480 },
            frameRate: {
              ideal: 24,
              max: 30
            }
          }
        });

      if (thisStart !== startSequence) {

        stream.getTracks().forEach(track => {
          track.stop();
        });

        closeDetector();

        return;
      }

      cameraStream = stream;

      createHiddenVideo();

      video.srcObject = cameraStream;

      await video.play();

      if (thisStart !== startSequence) {
        await stop();
        return;
      }

      active = true;
      loading = false;

      previousVideoTime = -1;
      previousDetectionTime = 0;
      lastDetectionTimestamp = 0;

      lastAnyHandSeen = 0;

      primaryHandKey = null;

      flickSamples = [];

      for (const state of handStates.values()) {

        state.visible = false;

        state.pointer.style.display = "none";
      }

      setStatus(
        "ACTIVE · READY FOR TWO HANDS"
      );

      renderFrameId =
        requestAnimationFrame(renderPointers);

      scheduleTrackingFrame();

    } catch (error) {

      if (thisStart !== startSequence) return;

      console.error(
        "JARVIS gesture initialisation error:",
        error
      );

      await stop();

      loading = false;

      setStatus("ERROR");

      window.dispatchEvent(
        new CustomEvent("jarvis:gesture-error", {
          detail: {
            message: error?.message ||
              "Gesture initialisation failed."
          }
        })
      );
    }
  }


  // ==============================================
  // 22. STOP CAMERA AND CLEAN UP
  // ==============================================

  async function stop() {

    startSequence += 1;

    active = false;
    loading = false;

    cancelTrackingFrames();

    if (cameraStream) {

      cameraStream.getTracks().forEach(track => {
        track.stop();
      });

      cameraStream = null;
    }

    if (video) {

      try {

        video.pause();
        video.srcObject = null;
        video.remove();

      } catch (error) {

        console.warn(
          "Camera cleanup issue:",
          error
        );
      }

      video = null;
    }

    closeDetector();

    if (dragState) {

      dragState.target.classList.remove(
        "jarvis-gesture-dragging"
      );

      dragState = null;
    }

    if (zoomState) {

      zoomState.target.classList.remove(
        "jarvis-gesture-zoom-target"
      );

      zoomState = null;
    }

    resetScroll();

    flickSamples = [];

    for (const state of handStates.values()) {

      state.visible = false;
      state.pinching = false;
      state.indexExtended = null;

      state.pointer.style.display = "none";

      if (state.hoverTarget) {

        state.hoverTarget.classList.remove(
          "jarvis-gesture-hover"
        );

        state.hoverTarget = null;
      }
    }

    setStatus("OFF · CAMERA RELEASED");
  }


  // ==============================================
  // 23. TOGGLE AND EXTERNAL COMMANDS
  // ==============================================

  function toggle() {

    if (loading) return;

    if (active) {
      void stop();
    } else {
      void start();
    }
  }

  window.addEventListener(
    "jarvis:gesture-command",
    event => {

      const action = event.detail?.action;

      if (action === "start") {
        void start();
      }

      if (action === "stop") {
        void stop();
      }

      if (action === "toggle") {
        toggle();
      }
    }
  );


  // ==============================================
  // 24. PUBLIC INTERFACE
  // ==============================================

  return {
    start,
    stop,
    toggle,

    get active() {
      return active;
    },

    get loading() {
      return loading;
    }
  };
}

// ================================================
// END OF J.A.R.V.I.S. GESTURE CONTROL 0.7
// ================================================
