
/*
==================================================
J.A.R.V.I.S. — ADVANCED GESTURE CONTROL
VERSION 0.6
==================================================

CONTROLS:
- Two independent hand pointers.
- Index finger air-tap to click buttons.
- Thumb/index pinch and hold to move panels.
- Two-hand pinch to zoom panels.
- Adaptive smoothing for each hand.
- Improved recovery from brief tracking loss.
- Two-finger scrolling.
- Open-hand sideways flick to deactivate.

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

  pointerMinCutoff: 1.35,
  pointerBeta: 0.035,
  pointerDerivativeCutoff: 1.2,
  pointerRenderSpeed: 27,
  pointerDeadZone: 0.18,

  screenMargin: 0.015,

  handLossGraceMs: 200,

  scrollSensitivity: 1.5,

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
// 1. CONTROLLER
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
    return Math.max(min, Math.min(max, value));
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
      console.warn(error);
    }

    detector = null;
  }


  // ==============================================
  // 3. VISUAL POINTERS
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
          transform: translate3d(50vw,50vh,0) translate(-50%,-50%);
          will-change: transform;
          filter: drop-shadow(0 0 8px #36baff);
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
          background: white;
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

        .jarvis-hand-pointer.jarvis-left-pointer {
          filter: drop-shadow(0 0 8px #36baff);
          color: #72e4ff;
        }

        .jarvis-hand-pointer.jarvis-right-pointer {
          filter: drop-shadow(0 0 9px #48ffcf);
          color: #48ffcf;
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
          transform: translate(-50%,-50%) scale(.78);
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

  function createHandPointer(key) {

    createOverlay();

    const id = "jarvisPointer_" +
      key.replace(/[^a-z0-9_-]/gi, "");

    let pointer = document.getElementById(id);

    if (pointer) return pointer;

    pointer = document.createElement("div");

    pointer.id = id;
    pointer.className = "jarvis-hand-pointer";

    if (key === "left") {
      pointer.classList.add("jarvis-left-pointer");
    } else if (key === "right") {
      pointer.classList.add("jarvis-right-pointer");
    }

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

      filterVelocityX: 0,
      filterVelocityY: 0,

      previousRawX: 0,
      previousRawY: 0,
      previousTime: 0,

      filterInitialised: false,

      lastSeen: 0,
      visible: false,

      indexExtended: null,
      pinching: false,

      lastAirTap: 0,
      hoverTarget: null,

      pinchX: 0,
      pinchY: 0,

      handedness: key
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
  // 4. HAND IDENTITY
  // ==============================================

  function getHandKey(result, index) {

    const categories =
      result.handedness?.[index] ||
      result.handednesses?.[index];

    const category = categories?.[0];

    const name = (
      category?.categoryName ||
      category?.displayName ||
      ""
    ).toLowerCase();

    if (name.includes("left")) return "left";
    if (name.includes("right")) return "right";

    return "hand-" + index;
  }


  // ==============================================
  // 5. SCREEN POSITION AND SMOOTHING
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

  function updatePointerFilter(
    state,
    x,
    y,
    timestamp
  ) {

    if (!state.filterInitialised) {

      state.filterInitialised = true;

      state.filterX = x;
      state.filterY = y;

      state.filterVelocityX = 0;
      state.filterVelocityY = 0;

      state.previousRawX = x;
      state.previousRawY = y;

      state.previousTime = timestamp;

      state.targetX = x;
      state.targetY = y;

      state.renderX = x;
      state.renderY = y;

      state.visible = true;

      return;
    }

    const elapsed = clamp(
      timestamp - state.previousTime,
      8,
      100
    );

    const dt = elapsed / 1000;

    const velocityX =
      (x - state.previousRawX) / dt;

    const velocityY =
      (y - state.previousRawY) / dt;

    const derivativeAlpha = calculateAlpha(
      CONFIG.pointerDerivativeCutoff,
      dt
    );

    state.filterVelocityX +=
      (
        velocityX - state.filterVelocityX
      ) * derivativeAlpha;

    state.filterVelocityY +=
      (
        velocityY - state.filterVelocityY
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

    const nextX =
      state.filterX +
      alphaX * (x - state.filterX);

    const nextY =
      state.filterY +
      alphaY * (y - state.filterY);

    if (
      Math.abs(nextX - state.filterX) >
      CONFIG.pointerDeadZone
    ) {
      state.filterX = nextX;
    }

    if (
      Math.abs(nextY - state.filterY) >
      CONFIG.pointerDeadZone
    ) {
      state.filterY = nextY;
    }

    state.previousRawX = x;
    state.previousRawY = y;
    state.previousTime = timestamp;

    state.targetX = state.filterX;
    state.targetY = state.filterY;

    state.visible = true;
  }

  function renderPointers(timestamp) {

    if (!active) return;

    const dt = lastRenderTime
      ? clamp(timestamp - lastRenderTime, 1, 50) / 1000
      : 1 / 60;

    const blend = 1 - Math.exp(
      -CONFIG.pointerRenderSpeed * dt
    );

    for (const state of handStates.values()) {

      const recentlySeen =
        timestamp - state.lastSeen <=
        CONFIG.handLossGraceMs;

      if (!state.visible || !recentlySeen) {

        state.pointer.style.display = "none";

        continue;
      }

      state.renderX +=
        (state.targetX - state.renderX) * blend;

      state.renderY +=
        (state.targetY - state.renderY) * blend;

      state.pointer.style.transform =
        `translate3d(${state.renderX}px,${state.renderY}px,0) translate(-50%,-50%)`;

      state.pointer.style.display = "block";
    }

    lastRenderTime = timestamp;

    renderFrameId =
      requestAnimationFrame(renderPointers);
  }


  // ==============================================
  // 6. HAND GEOMETRY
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

    const wasIndexExtended =
      state.indexExtended;

    let indexExtended;

    if (wasIndexExtended === null) {
      indexExtended = indexAngle > 145;

    } else if (wasIndexExtended) {
      indexExtended = indexAngle > 130;

    } else {
      indexExtended = indexAngle > 150;
    }

    state.indexExtended = indexExtended;

    const middle = isFingerExtended(
      points, 12, 10
    );

    const ring = isFingerExtended(
      points, 16, 14
    );

    const pinky = isFingerExtended(
      points, 20, 18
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
  // 7. POINTER POSITION FROM FINGER
  // ==============================================

  function updateHandPosition(
    points,
    state,
    timestamp
  ) {

    // Blend a little with the previous finger joint
    // to reduce tiny fingertip movements.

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

    // The pinch centre is used for dragging and zooming.

    const pinchPoint = {
      x: (points[4].x + points[8].x) / 2,
      y: (points[4].y + points[8].y) / 2
    };

    const pinchScreen = mapToScreen(pinchPoint);

    state.pinchX = pinchScreen.x;
    state.pinchY = pinchScreen.y;
  }


  // ==============================================
  // 8. ELEMENT TARGETING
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
  // 9. AIR-TAP CLICKING
  // ==============================================

  function updateHoverTarget(state) {

    const element = getElementAt(
      state.targetX,
      state.targetY
    );

    const clickable =
      getClickableElement(element);

    if (clickable && isUsableTarget(clickable)) {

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
        state.targetX,
        state.targetY,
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

    const element = getElementAt(
      state.targetX,
      state.targetY
    );

    const currentTarget =
      getClickableElement(element);

    let target = currentTarget;

    // Keep the last hovered button as a backup.
    // This allows a small movement as the finger bends.

    if (
      !target &&
      state.hoverTarget &&
      pointInsideTarget(
        state.targetX,
        state.targetY,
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

      setStatus(
        "AIR TAP · BUTTON ACTIVATED"
      );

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

    const wasExtended = record.wasIndexExtended;
    const isExtended = state.indexExtended;

    if (
      wasExtended === true &&
      isExtended === false &&
      !state.pinching &&
      record.gesture !== "SCROLL"
    ) {
      airTap(state, timestamp);
    }
  }


  // ==============================================
  // 10. PINCH-AND-HOLD PANEL DRAGGING
  // ==============================================

  function startDrag(record) {

    const state = record.state;

    const element = getElementAt(
      state.pinchX,
      state.pinchY
    );

    if (getClickableElement(element)) {

      setStatus(
        "BUTTON UNDER POINTER · USE AIR TAP TO CLICK"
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

    const computedTranslate =
      getComputedStyle(target).translate;

    if (
      computedTranslate &&
      computedTranslate !== "none"
    ) {

      const values =
        computedTranslate.match(/-?\d*\.?\d+px/g) || [];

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

    target.classList.add(
      "jarvis-gesture-dragging"
    );

    const margin = CONFIG.dragVisibleMargin;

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
  // 11. TWO-HAND PINCH ZOOM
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
          first.state.targetX,
          first.state.targetY
        )
      );
    }

    if (!target) {

      target = getZoomableElement(
        getElementAt(
          second.state.targetX,
          second.state.targetY
        )
      );
    }

    if (!target) {

      setStatus(
        "TWO HANDS DETECTED · PLACE OVER A PANEL TO ZOOM"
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
      initialDistance: Math.max(initialDistance, 40),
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
  // 12. SCROLLING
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

    const amount =
      -dy * CONFIG.scrollSensitivity;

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
  // 13. SIDEWAYS FLICK TO DEACTIVATE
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
  // 14. BUILD HAND RECORDS
  // ==============================================

  function buildHandRecords(result, timestamp) {

    const landmarks = result.landmarks || [];

    return landmarks.map((points, index) => {

      const key = getHandKey(result, index);

      const state = getHandState(key);

      state.lastSeen = timestamp;

      const wasIndexExtended =
        state.indexExtended;

      const gesture = classifyHand(
        points,
        state
      );

      updateHandPosition(
        points,
        state,
        timestamp
      );

      updateHoverTarget(state);

      return {
        key,
        points,
        state,
        gesture,
        wasIndexExtended
      };
    });
  }


  // ==============================================
  // 15. PROCESS ALL HANDS
  // ==============================================

  function processHands(result, timestamp) {

    const records = buildHandRecords(
      result,
      timestamp
    );

    if (!records.length) {

      if (
        timestamp - lastAnyHandSeen >
        CONFIG.handLossGraceMs
      ) {

        if (dragState) finishDrag();
        if (zoomState) finishZoom();

        resetScroll();

        flickSamples = [];

        for (const state of handStates.values()) {
          state.visible = false;
        }

        setStatus("ACTIVE · HAND NOT DETECTED");

      } else {

        setStatus("ACTIVE · REACQUIRING HAND");
      }

      return;
    }

    lastAnyHandSeen = timestamp;

    // Select a stable primary hand for scrolling
    // and the sideways deactivation gesture.

    let primary = records.find(
      record => record.key === primaryHandKey
    );

    if (!primary) {
      primary = records[0];
      primaryHandKey = primary.key;
    }

    // Air-tap can be performed with either hand.

    for (const record of records) {

      if (record.gesture === "OPEN_HAND") {

        const palm = getPalmPosition(
          record.points
        );

        const screen = mapToScreen(palm);

        if (
          record.key === primaryHandKey &&
          detectDeactivateFlick(
            screen.x,
            screen.y,
            timestamp
          )
        ) {

          flickSamples = [];

          setStatus(
            "SIDEWAYS FLICK · DEACTIVATING"
          );

          void stop();

          return;
        }

      } else if (record.key === primaryHandKey) {

        flickSamples = [];
      }

      processAirTap(
        record,
        timestamp
      );
    }

    // Two simultaneous pinches = zoom mode.

    const pinchingHands = records.filter(
      record =>
        record.state.pinching
    );

    if (pinchingHands.length >= 2) {

      if (dragState) finishDrag();

      resetScroll();

      updateZoom(
        pinchingHands[0],
        pinchingHands[1]
      );

      return;
    }

    // Release zoom before resuming normal gestures.

    if (zoomState) {
      finishZoom();
      return;
    }

    // Only the primary hand moves and scrolls
    // the main interface. Both pointers remain visible.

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

      setStatus(
        "SCROLLING · " +
        records.length +
        " HAND(S) TRACKED"
      );

      return;
    }

    resetScroll();

    if (records.length === 2) {

      setStatus(
        "ACTIVE · TWO POINTERS"
      );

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
  // 16. HIDDEN CAMERA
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
  // 17. LOAD MEDIAPIPE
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

      minHandDetectionConfidence: 0.58,
      minHandPresenceConfidence: 0.58,
      minTrackingConfidence: 0.58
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
  // 18. VIDEO FRAME LOOP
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
  // 19. START CAMERA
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
            frameRate: { ideal: 30, max: 30 }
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
  // 20. STOP CAMERA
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

      state.pointer.style.display = "none";

      state.pinching = false;
      state.indexExtended = null;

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
  // 21. TOGGLE AND EXTERNAL COMMANDS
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
  // 22. PUBLIC INTERFACE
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
// END OF J.A.R.V.I.S. GESTURE CONTROL 0.6
// ================================================
