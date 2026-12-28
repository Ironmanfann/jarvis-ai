/*
==================================================
J.A.R.V.I.S. — GESTURE CONTROL
VERSION 0.9 — PERFORMANCE UPGRADE

Improvements:
- Lighter camera workload
- GPU and CPU-specific detection rates
- Smooth pointer animation between camera frames
- Adaptive pointer response
- Two-hand tracking
- Air-tap clicking
- Pinch-and-hold panel dragging
- Two-hand zoom
- Two-finger scrolling
- Open-hand sideways deactivation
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

  minHandDetectionConfidence: 0.4,
  minHandPresenceConfidence: 0.4,
  minTrackingConfidence: 0.4,

  pinchStart: 0.38,
  pinchRelease: 0.52,

  airTapCooldown: 550,

  // Pointer movement
  pointerSmoothing: 0.66,
  maximumPointerSmoothing: 0.90,
  pointerRenderTimeConstant: 28,

  // Tracking performance
  gpuFrameInterval: 45,
  cpuFrameInterval: 70,

  // Pointer visibility
  pointerFadeMs: 1400,
  pointerHideMs: 4000,

  screenMargin: 0.02,

  // Gesture controls
  scrollSensitivity: 2.4,
  dragThreshold: 12,
  dragMargin: 45,

  minimumZoom: 0.72,
  maximumZoom: 1.55,

  flickWindowMs: 450,
  flickDistance: 145,
  flickVerticalTolerance: 95,
  minimumFlickSamples: 4
};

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

  let detectionInterval = CONFIG.gpuFrameInterval;
  let statusElement = null;
  let lastStatusMessage = "";

  const hands = new Map();

  let primaryHandKey = null;
  let lastAnyHandSeen = 0;

  let dragState = null;
  let zoomState = null;
  let scrollState = null;

  let flickSamples = [];
  let lastRenderTime = 0;

  const clamp = (value, min, max) =>
    Math.max(min, Math.min(max, value));

  const distance = (a, b) =>
    Math.hypot(a.x - b.x, a.y - b.y);

  // ================================================
  // STATUS
  // ================================================

  function setStatus(message) {
    if (statusElement) {
      statusElement.textContent =
        `GESTURE CONTROL: ${message}`;
    }

    if (message === lastStatusMessage) return;

    lastStatusMessage = message;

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

  // ================================================
  // POINTER APPEARANCE
  // ================================================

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
          opacity: 1;
          transform: translate3d(50vw,50vh,0)
                     translate(-50%,-50%);
          will-change: transform, opacity;
        }

        .jarvis-pointer-ring {
          position: absolute;
          inset: 0;
          border: 2px solid #72e4ff;
          border-radius: 50%;
          box-shadow: 0 0 9px rgba(54,186,255,.5);
        }

        .jarvis-pointer-inner {
          position: absolute;
          inset: 10px;
          border: 1px dashed #36baff;
          border-radius: 50%;
        }

        .jarvis-pointer-centre {
          position: absolute;
          left: 50%;
          top: 50%;
          width: 6px;
          height: 6px;
          border-radius: 50%;
          transform: translate(-50%,-50%);
          background: #fff;
          box-shadow: 0 0 10px #72e4ff;
        }

        .jarvis-pointer-label {
          position: absolute;
          left: 50%;
          top: -16px;
          transform: translateX(-50%);
          color: #72e4ff;
          font: bold 8px Arial,sans-serif;
          letter-spacing: 1px;
          white-space: nowrap;
        }

        .jarvis-right-pointer .jarvis-pointer-ring {
          border-color: #48ffcf;
          box-shadow: 0 0 9px rgba(72,255,207,.5);
        }

        .jarvis-right-pointer .jarvis-pointer-inner {
          border-color: #48ffcf;
        }

        .jarvis-right-pointer .jarvis-pointer-label {
          color: #48ffcf;
        }

        .jarvis-hand-pointer.air-tap
        .jarvis-pointer-ring {
          border-color: #fff;
          box-shadow: 0 0 20px #fff;
        }

        .jarvis-gesture-hover {
          outline: 1px solid rgba(114,228,255,.55);
        }

        .jarvis-gesture-dragging {
          z-index: 9998 !important;
          outline: 1px solid rgba(72,255,207,.9) !important;
          box-shadow: 0 0 18px rgba(54,186,255,.3) !important;
          cursor: grabbing !important;
        }

        .jarvis-gesture-zoom-target {
          transform-origin: center center !important;
          transition: none !important;
        }

        #jarvisGestureStatus {
          position: fixed;
          right: 15px;
          bottom: 15px;
          z-index: 99991;
          padding: 10px 13px;
          color: #72e4ff;
          background: rgba(4,17,31,.96);
          border: 1px solid rgba(70,185,235,.6);
          border-radius: 5px;
          font: 10px Arial,sans-serif;
          letter-spacing: 1px;
          pointer-events: none;
        }
      `;

      document.head.appendChild(style);
    }

    statusElement =
      document.getElementById("jarvisGestureStatus");

    if (!statusElement) {
      statusElement = document.createElement("div");
      statusElement.id = "jarvisGestureStatus";
      document.body.appendChild(statusElement);
    }
  }

  function getHandState(key) {
    if (!hands.has(key)) {
      createOverlay();

      const pointer = document.createElement("div");

      pointer.id = `jarvisPointer_${key}`;
      pointer.className =
        `jarvis-hand-pointer jarvis-${key}-pointer`;

      pointer.innerHTML = `
        <div class="jarvis-pointer-label">
          ${key.toUpperCase()} HAND
        </div>
        <div class="jarvis-pointer-ring"></div>
        <div class="jarvis-pointer-inner"></div>
        <div class="jarvis-pointer-centre"></div>
      `;

      document.body.appendChild(pointer);

      hands.set(key, {
        key,
        pointer,

        x: window.innerWidth / 2,
        y: window.innerHeight / 2,

        targetX: window.innerWidth / 2,
        targetY: window.innerHeight / 2,

        pinchX: window.innerWidth / 2,
        pinchY: window.innerHeight / 2,

        lastSeen: 0,
        lastPalm: null,

        pinching: false,
        indexExtended: null,

        lastAirTap: 0,
        hoverTarget: null
      });
    }

    return hands.get(key);
  }

  // ================================================
  // COORDINATES
  // ================================================

  function mapToScreen(point) {
    const margin = CONFIG.screenMargin;

    return {
      x: clamp(
        (margin + (1 - 2 * margin) * (1 - point.x)) *
          window.innerWidth,
        4,
        window.innerWidth - 4
      ),

      y: clamp(
        (margin + (1 - 2 * margin) * point.y) *
          window.innerHeight,
        4,
        window.innerHeight - 4
      )
    };
  }

  function getHandLabel(result, index) {
    const categories =
      result.handedness?.[index] ||
      result.handednesses?.[index];

    const label = (
      categories?.[0]?.categoryName ||
      categories?.[0]?.displayName ||
      ""
    ).toLowerCase();

    if (label.includes("left")) return "left";
    if (label.includes("right")) return "right";

    return null;
  }

  function assignHandKey(label, index, used) {
    if (label && !used.has(label)) return label;

    const fallback = index === 0 ? "left" : "right";

    if (!used.has(fallback)) return fallback;

    return used.has("left") ? "right" : "left";
  }

  // ================================================
  // HAND SHAPE
  // ================================================

  function angleAt(a, b, c) {
    const ab = {
      x: a.x - b.x,
      y: a.y - b.y
    };

    const cb = {
      x: c.x - b.x,
      y: c.y - b.y
    };

    const denominator =
      Math.hypot(ab.x, ab.y) *
      Math.hypot(cb.x, cb.y);

    if (!denominator) return 0;

    const cosine = clamp(
      (ab.x * cb.x + ab.y * cb.y) / denominator,
      -1,
      1
    );

    return Math.acos(cosine) * 180 / Math.PI;
  }

  function fingerExtended(points, tip, pip) {
    return (
      distance(points[tip], points[0]) >
      distance(points[pip], points[0]) * 1.12
    );
  }

  function classifyHand(points, state) {
    const indexAngle =
      angleAt(points[5], points[6], points[8]);

    let indexExtended;

    if (state.indexExtended === null) {
      indexExtended = indexAngle > 145;
    } else if (state.indexExtended) {
      indexExtended = indexAngle > 132;
    } else {
      indexExtended = indexAngle > 150;
    }

    const middle = fingerExtended(points, 12, 10);
    const ring = fingerExtended(points, 16, 14);
    const pinky = fingerExtended(points, 20, 18);

    const palmSize = Math.max(
      distance(points[0], points[9]),
      0.001
    );

    const pinchRatio =
      distance(points[4], points[8]) / palmSize;

    const wasIndexExtended = state.indexExtended;
    const wasPinching = state.pinching;

    state.indexExtended = indexExtended;

    state.pinching = wasPinching
      ? pinchRatio < CONFIG.pinchRelease
      : pinchRatio < CONFIG.pinchStart;

    let gesture = "IDLE";

    if (state.pinching) {
      gesture = "PINCH";
    } else if (
      indexExtended && middle && ring && pinky
    ) {
      gesture = "OPEN_HAND";
    } else if (
      indexExtended && middle && !ring && !pinky
    ) {
      gesture = "SCROLL";
    } else if (
      indexExtended && !middle && !ring && !pinky
    ) {
      gesture = "POINT";
    }

    return {
      gesture,
      wasIndexExtended,
      wasPinching
    };
  }

  // ================================================
  // ADAPTIVE POINTER TRACKING
  // ================================================

  function updateHandPosition(points, state, now) {
    // Follow the index fingertip, with a small amount
    // of neighbouring-joint blending for stability.

    const fingertip = {
      x: points[8].x * 0.92 + points[7].x * 0.08,
      y: points[8].y * 0.92 + points[7].y * 0.08
    };

    const screen = mapToScreen(fingertip);

    if (!state.lastSeen ||
        now - state.lastSeen > CONFIG.pointerHideMs) {

      state.x = screen.x;
      state.y = screen.y;

      state.targetX = screen.x;
      state.targetY = screen.y;

    } else {
      const dx = screen.x - state.targetX;
      const dy = screen.y - state.targetY;

      const movement = Math.hypot(dx, dy);

      // Faster movements get a quicker response.
      // Small movements keep more smoothing.

      const alpha = clamp(
        CONFIG.pointerSmoothing + movement / 240,
        CONFIG.pointerSmoothing,
        CONFIG.maximumPointerSmoothing
      );

      state.targetX += dx * alpha;
      state.targetY += dy * alpha;
    }

    const pinchPoint = {
      x: (points[4].x + points[8].x) / 2,
      y: (points[4].y + points[8].y) / 2
    };

    const pinchScreen = mapToScreen(pinchPoint);

    state.pinchX = pinchScreen.x;
    state.pinchY = pinchScreen.y;

    state.lastSeen = now;

    state.lastPalm = {
      x: (
        points[0].x +
        points[5].x +
        points[9].x +
        points[13].x +
        points[17].x
      ) / 5,

      y: (
        points[0].y +
        points[5].y +
        points[9].y +
        points[13].y +
        points[17].y
      ) / 5
    };
  }

  // ================================================
  // POINTER TARGETS
  // ================================================

  function getElementAt(x, y) {
    const element = document.elementFromPoint(x, y);

    if (
      !element ||
      element.closest(".jarvis-hand-pointer, #jarvisGestureStatus")
    ) {
      return null;
    }

    return element;
  }

  function getClickable(element) {
    return element?.closest(
      "button, a, [role='button'], [data-gesture-click], " +
      "input, select, textarea, [contenteditable='true']"
    ) || null;
  }

  function getPanel(element) {
    return element?.closest(
      ".panel, .note-card, [data-gesture-draggable='true']"
    ) || null;
  }

  function isUsableTarget(element) {
    if (!element || !element.isConnected || element.disabled) {
      return false;
    }

    if (element.getAttribute("aria-disabled") === "true") {
      return false;
    }

    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();

    return (
      style.visibility !== "hidden" &&
      rect.width > 0 &&
      rect.height > 0
    );
  }

  // ================================================
  // AIR-TAP CLICKING
  // ================================================

  function processAirTap(record, now) {
    const state = record.state;

    if (
      record.wasIndexExtended === true &&
      state.indexExtended === false &&
      !state.pinching &&
      now - state.lastAirTap >= CONFIG.airTapCooldown
    ) {
      const target = getClickable(
        getElementAt(state.x, state.y)
      );

      if (!isUsableTarget(target)) {
        setStatus("AIR TAP · MOVE POINTER OVER BUTTON");
        return;
      }

      target.click();

      state.lastAirTap = now;

      state.pointer.classList.add("air-tap");

      window.setTimeout(() => {
        state.pointer?.classList.remove("air-tap");
      }, 180);

      setStatus("AIR TAP · BUTTON ACTIVATED");
    }
  }

  // ================================================
  // PANEL DRAGGING
  // ================================================

  function startDrag(record) {
    const state = record.state;

    const element = getElementAt(
      state.pinchX,
      state.pinchY
    );

    if (getClickable(element)) {
      setStatus("BUTTON UNDER POINTER · USE AIR TAP");
      return;
    }

    const target = getPanel(element);

    if (!target) {
      setStatus("PINCH · PLACE HAND OVER A PANEL");
      return;
    }

    const translateValue =
      getComputedStyle(target).translate;

    const values =
      translateValue && translateValue !== "none"
        ? translateValue.match(/-?\d*\.?\d+px/g) || []
        : [];

    dragState = {
      owner: state.key,
      target,

      startX: state.pinchX,
      startY: state.pinchY,

      rect: target.getBoundingClientRect(),

      originX: values[0] ? parseFloat(values[0]) : 0,
      originY: values[1] ? parseFloat(values[1]) : 0,

      dragging: false
    };

    setStatus("PANEL GRABBED · MOVE HAND TO DRAG");
  }

  function updateDrag(record) {
    if (!dragState ||
        dragState.owner !== record.state.key) {
      return;
    }

    const dx =
      record.state.pinchX - dragState.startX;

    const dy =
      record.state.pinchY - dragState.startY;

    if (
      !dragState.dragging &&
      Math.hypot(dx, dy) < CONFIG.dragThreshold
    ) {
      return;
    }

    dragState.dragging = true;

    const rect = dragState.rect;

    const boundedX = clamp(
      dx,
      -rect.left + CONFIG.dragMargin,
      window.innerWidth - rect.right - CONFIG.dragMargin
    );

    const boundedY = clamp(
      dy,
      -rect.top + CONFIG.dragMargin,
      window.innerHeight - rect.bottom - CONFIG.dragMargin
    );

    dragState.target.style.translate =
      `${dragState.originX + boundedX}px ` +
      `${dragState.originY + boundedY}px`;

    dragState.target.classList.add(
      "jarvis-gesture-dragging"
    );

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

  // ================================================
  // TWO-HAND ZOOM
  // ================================================

  function getZoomPanel(first, second) {
    const middle = {
      x: (
        first.state.pinchX +
        second.state.pinchX
      ) / 2,

      y: (
        first.state.pinchY +
        second.state.pinchY
      ) / 2
    };

    let panel = getPanel(
      getElementAt(middle.x, middle.y)
    );

    if (!panel) {
      panel = getPanel(
        getElementAt(first.state.x, first.state.y)
      );
    }

    if (!panel) {
      panel = getPanel(
        getElementAt(second.state.x, second.state.y)
      );
    }

    if (panel) return panel;

    const panels = [
      ...document.querySelectorAll(
        ".panel, .note-card, [data-gesture-draggable='true']"
      )
    ].filter(item =>
      item.isConnected &&
      item.getBoundingClientRect().width > 0
    );

    if (!panels.length) return null;

    let nearest = null;
    let nearestDistance = Infinity;

    for (const item of panels) {
      const rect = item.getBoundingClientRect();

      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;

      const d = Math.hypot(
        cx - middle.x,
        cy - middle.y
      );

      if (d < nearestDistance) {
        nearest = item;
        nearestDistance = d;
      }
    }

    return nearest;
  }

  function currentScale(element) {
    const value = parseFloat(
      element.style.scale ||
      getComputedStyle(element).scale
    );

    return Number.isFinite(value) ? value : 1;
  }

  function updateZoom(first, second) {
    if (!zoomState) {
      const target = getZoomPanel(first, second);

      if (!target) {
        setStatus("ZOOM · NO PANEL FOUND");
        return;
      }

      const initialDistance = Math.max(
        distance(
          {
            x: first.state.pinchX,
            y: first.state.pinchY
          },
          {
            x: second.state.pinchX,
            y: second.state.pinchY
          }
        ),
        35
      );

      zoomState = {
        target,
        initialDistance,
        initialScale: currentScale(target)
      };

      target.classList.add(
        "jarvis-gesture-zoom-target"
      );

      setStatus("TWO-HAND ZOOM READY · MOVE HANDS APART OR TOGETHER");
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

    const scale = clamp(
      zoomState.initialScale * ratio,
      CONFIG.minimumZoom,
      CONFIG.maximumZoom
    );

    zoomState.target.style.scale =
      scale.toFixed(2);

    setStatus(
      `TWO-HAND ZOOM · ${Math.round(scale * 100)}%`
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

  // ================================================
  // SCROLLING
  // ================================================

  function findScrollTarget(x, y) {
    let element = getElementAt(x, y);

    while (
      element &&
      element !== document.body &&
      element !== document.documentElement
    ) {
      const style = getComputedStyle(element);

      const canScroll =
        /(auto|scroll)/.test(style.overflowY) &&
        element.scrollHeight > element.clientHeight + 2;

      if (canScroll) return element;

      element = element.parentElement;
    }

    return window;
  }

  function resetScroll() {
    scrollState = null;
  }

  function scrollContent(state) {
    if (!scrollState) {
      scrollState = {
        target: findScrollTarget(state.x, state.y),
        previousY: state.targetY
      };

      setStatus("SCROLLING · MOVE TWO FINGERS UP OR DOWN");
      return;
    }

    const deltaY =
      state.targetY - scrollState.previousY;

    const amount =
      -deltaY * CONFIG.scrollSensitivity;

    if (scrollState.target === window) {
      window.scrollBy({
        top: amount,
        behavior: "auto"
      });
    } else if (scrollState.target?.isConnected) {
      scrollState.target.scrollTop += amount;
    } else {
      scrollState.target =
        findScrollTarget(state.x, state.y);
    }

    scrollState.previousY = state.targetY;
  }

  // ================================================
  // SIDEWAYS FLICK TO DEACTIVATE
  // ================================================

  function detectFlick(point, now) {
    flickSamples.push({
      x: point.x,
      y: point.y,
      time: now
    });

    flickSamples = flickSamples.filter(
      sample =>
        now - sample.time <= CONFIG.flickWindowMs
    );

    if (
      flickSamples.length <
      CONFIG.minimumFlickSamples
    ) {
      return false;
    }

    const first = flickSamples[0];

    const last =
      flickSamples[flickSamples.length - 1];

    const dx = last.x - first.x;
    const dy = last.y - first.y;

    const yValues =
      flickSamples.map(sample => sample.y);

    const yRange =
      Math.max(...yValues) - Math.min(...yValues);

    return (
      Math.abs(dx) >= CONFIG.flickDistance &&
      Math.abs(dy) <= CONFIG.flickVerticalTolerance &&
      yRange <= CONFIG.flickVerticalTolerance * 1.3
    );
  }

  // ================================================
  // PROCESS HANDS
  // ================================================

  function buildRecords(result, now) {
    const landmarks = result.landmarks || [];

    const used = new Set();
    const records = [];

    for (
      let i = 0;
      i < landmarks.length && i < CONFIG.maximumHands;
      i += 1
    ) {
      const points = landmarks[i];

      if (!points || points.length < 21) continue;

      const key = assignHandKey(
        getHandLabel(result, i),
        i,
        used
      );

      used.add(key);

      const state = getHandState(key);

      const previousIndexExtended =
        state.indexExtended;

      const classification =
        classifyHand(points, state);

      updateHandPosition(points, state, now);

      records.push({
        key,
        points,
        state,

        gesture: classification.gesture,

        wasIndexExtended: previousIndexExtended,
        wasPinching: classification.wasPinching
      });
    }

    return records;
  }

  function processHands(result) {
    const now = performance.now();

    const records = buildRecords(result, now);

    if (!records.length) {
      const lostFor = lastAnyHandSeen
        ? now - lastAnyHandSeen
        : Infinity;

      if (lostFor > 900) {
        if (dragState) finishDrag();
        if (zoomState) finishZoom();

        resetScroll();
        flickSamples = [];
      }

      if (
        lastAnyHandSeen &&
        lostFor <= CONFIG.pointerHideMs
      ) {
        setStatus("ACTIVE · REACQUIRING HAND");
      } else {
        setStatus("ACTIVE · SHOW HAND TO CAMERA");
      }

      return;
    }

    lastAnyHandSeen = now;

    let primary = records.find(
      record => record.key === primaryHandKey
    );

    if (!primary) {
      primary = records[0];
      primaryHandKey = primary.key;
    }

    for (const record of records) {
      processAirTap(record, now);

      if (
        record.key === primaryHandKey &&
        record.gesture === "OPEN_HAND"
      ) {
        const palm = {
          x: (
            record.points[0].x +
            record.points[5].x +
            record.points[9].x +
            record.points[13].x +
            record.points[17].x
          ) / 5,

          y: (
            record.points[0].y +
            record.points[5].y +
            record.points[9].y +
            record.points[13].y +
            record.points[17].y
          ) / 5
        };

        const screenPalm = mapToScreen(palm);

        if (detectFlick(screenPalm, now)) {
          flickSamples = [];
          setStatus("SIDEWAYS FLICK · DEACTIVATING");
          void stop();
          return;
        }
      } else if (record.key === primaryHandKey) {
        flickSamples = [];
      }
    }

    const pinchingHands =
      records.filter(record => record.state.pinching);

    if (pinchingHands.length >= 2) {
      if (dragState) finishDrag();

      resetScroll();

      updateZoom(
        pinchingHands[0],
        pinchingHands[1]
      );

      return;
    }

    if (zoomState) {
      finishZoom();
      return;
    }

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
      return;
    }

    resetScroll();

    if (records.length === 2) {
      setStatus("ACTIVE · TWO POINTERS");
    } else if (primary.gesture === "POINT") {
      setStatus("ACTIVE · AIR-TAP READY");
    } else if (primary.gesture === "OPEN_HAND") {
      setStatus("ACTIVE · OPEN HAND · FLICK TO DEACTIVATE");
    } else {
      setStatus("ACTIVE · READY");
    }
  }

  // ================================================
  // SMOOTH 60FPS POINTER RENDERING
  // ================================================

  function renderPointers() {
    if (!active) return;

    const now = performance.now();

    const elapsed = lastRenderTime
      ? clamp(now - lastRenderTime, 8, 50)
      : 16;

    lastRenderTime = now;

    // Smoothly animate towards the latest hand
    // position, independently of camera detection.

    const renderAlpha =
      1 - Math.exp(
        -elapsed / CONFIG.pointerRenderTimeConstant
      );

    for (const state of hands.values()) {
      if (!state.lastSeen) {
        state.pointer.style.display = "none";
        continue;
      }

      const age = Math.max(
        0,
        now - state.lastSeen
      );

      if (age > CONFIG.pointerHideMs) {
        state.pointer.style.display = "none";
        state.pointer.style.opacity = "0";
        continue;
      }

      state.x +=
        (state.targetX - state.x) * renderAlpha;

      state.y +=
        (state.targetY - state.y) * renderAlpha;

      let opacity = 1;

      if (age > CONFIG.pointerFadeMs) {
        opacity =
          1 -
          (
            (age - CONFIG.pointerFadeMs) /
            (CONFIG.pointerHideMs - CONFIG.pointerFadeMs)
          );
      }

      state.pointer.style.opacity =
        String(clamp(opacity, 0.35, 1));

      state.pointer.style.transform =
        `translate3d(${state.x}px,${state.y}px,0) ` +
        "translate(-50%,-50%)";

      state.pointer.style.display = "block";
    }

    renderFrameId =
      requestAnimationFrame(renderPointers);
  }

  // ================================================
  // LOAD MEDIAPIPE
  // ================================================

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

      minHandDetectionConfidence:
        CONFIG.minHandDetectionConfidence,

      minHandPresenceConfidence:
        CONFIG.minHandPresenceConfidence,

      minTrackingConfidence:
        CONFIG.minTrackingConfidence
    };

    try {
      detector =
        await HandLandmarker.createFromOptions(
          visionFiles,
          options
        );

      detectionInterval = CONFIG.gpuFrameInterval;

      setStatus("GPU TRACKING READY");

    } catch (gpuError) {
      console.warn(
        "JARVIS: GPU unavailable. Trying CPU.",
        gpuError
      );

      options.baseOptions.delegate = "CPU";

      detector =
        await HandLandmarker.createFromOptions(
          visionFiles,
          options
        );

      detectionInterval = CONFIG.cpuFrameInterval;

      setStatus("CPU TRACKING READY");
    }
  }

  // ================================================
  // CAMERA PROCESSING
  // ================================================

  function processVideoFrame(timestamp) {
    if (
      !active ||
      !video ||
      !detector ||
      video.readyState < 2
    ) {
      return;
    }

    if (video.currentTime === previousVideoTime) {
      return;
    }

    if (
      previousDetectionTime &&
      timestamp - previousDetectionTime < detectionInterval
    ) {
      return;
    }

    previousVideoTime = video.currentTime;
    previousDetectionTime = timestamp;

    const detectionTimestamp = Math.max(
      timestamp,
      lastDetectionTimestamp + 1
    );

    lastDetectionTimestamp = detectionTimestamp;

    try {
      const result = detector.detectForVideo(
        video,
        detectionTimestamp
      );

      processHands(result);

    } catch (error) {
      console.error(
        "JARVIS tracking error:",
        error
      );

      setStatus("TRACKING ERROR · CHECK CONSOLE");
    }
  }

  function scheduleTrackingFrame() {
    if (!active || !video) return;

    if (
      typeof video.requestVideoFrameCallback === "function"
    ) {
      videoFrameCallbackId =
        video.requestVideoFrameCallback(timestamp => {
          videoFrameCallbackId = null;

          processVideoFrame(timestamp);

          scheduleTrackingFrame();
        });

    } else {
      trackingFrameId =
        requestAnimationFrame(timestamp => {
          trackingFrameId = null;

          processVideoFrame(timestamp);

          scheduleTrackingFrame();
        });
    }
  }

  function cancelTrackingFrames() {
    if (trackingFrameId !== null) {
      cancelAnimationFrame(trackingFrameId);
      trackingFrameId = null;
    }

    if (
      video &&
      videoFrameCallbackId !== null &&
      typeof video.cancelVideoFrameCallback === "function"
    ) {
      video.cancelVideoFrameCallback(
        videoFrameCallbackId
      );

      videoFrameCallbackId = null;
    }

    if (renderFrameId !== null) {
      cancelAnimationFrame(renderFrameId);
      renderFrameId = null;
    }
  }

  // ================================================
  // START
  // ================================================

  async function start() {
    if (active || loading) return;

    const thisStart = ++startSequence;

    loading = true;

    createOverlay();

    setStatus("STARTING CAMERA");

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error(
          "Camera access is unavailable in this browser."
        );
      }

      cameraStream =
        await navigator.mediaDevices.getUserMedia({
          audio: false,

          video: {
            facingMode: "user",

            // Lower resolution reduces the work
            // needed to process every camera frame.

            width: {
              ideal: 480,
              max: 640
            },

            height: {
              ideal: 360,
              max: 480
            },

            frameRate: {
              ideal: 24,
              max: 24
            }
          }
        });

      if (thisStart !== startSequence) {
        cameraStream.getTracks().forEach(
          track => track.stop()
        );

        cameraStream = null;
        return;
      }

      video = document.createElement("video");

      video.autoplay = true;
      video.muted = true;
      video.playsInline = true;

      video.setAttribute("aria-hidden", "true");

      video.style.cssText =
        "position:fixed;left:-2000px;top:0;" +
        "width:480px;height:360px;" +
        "opacity:0;pointer-events:none;";

      video.srcObject = cameraStream;

      document.body.appendChild(video);

      await video.play();

      await loadDetector();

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
      lastRenderTime = 0;

      setStatus("ACTIVE · SHOW ONE OR BOTH HANDS");

      renderFrameId =
        requestAnimationFrame(renderPointers);

      scheduleTrackingFrame();

    } catch (error) {
      console.error(
        "JARVIS gesture initialisation error:",
        error
      );

      await stop();

      loading = false;

      setStatus(
        "ERROR · CAMERA OR TRACKING ENGINE FAILED"
      );

      window.dispatchEvent(
        new CustomEvent("jarvis:gesture-error", {
          detail: {
            message:
              error?.message ||
              "Gesture initialisation failed."
          }
        })
      );
    }
  }

  // ================================================
  // STOP
  // ================================================

  async function stop() {
    startSequence += 1;

    active = false;
    loading = false;

    cancelTrackingFrames();

    if (cameraStream) {
      cameraStream.getTracks().forEach(
        track => track.stop()
      );

      cameraStream = null;
    }

    if (video) {
      try {
        video.pause();
        video.srcObject = null;
        video.remove();

      } catch (error) {
        console.warn(
          "JARVIS camera cleanup issue:",
          error
        );
      }

      video = null;
    }

    if (detector) {
      try {
        detector.close();

      } catch (error) {
        console.warn(
          "JARVIS detector cleanup issue:",
          error
        );
      }

      detector = null;
    }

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

    for (const state of hands.values()) {
      state.pointer.style.display = "none";
      state.pointer.style.opacity = "0";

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

  // ================================================
  // TOGGLE AND COMMANDS
  // ================================================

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
