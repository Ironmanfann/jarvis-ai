/*
==================================================
J.A.R.V.I.S. — GESTURE CONTROL
VERSION 1.0 — ROLE-BASED TWO-HAND CONTROL

LEFT HAND  : point, pinch-and-hold to move panels
RIGHT HAND : two-finger pose to scroll
BOTH HANDS : hold two-finger poses to arm panel zoom
BOTH HANDS : never trigger zoom merely by pinching

Also includes adaptive pointer smoothing, air-tap,
tracking recovery, and deliberate left-hand flick stop.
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
  minHandDetectionConfidence: 0.45,
  minHandPresenceConfidence: 0.45,
  minTrackingConfidence: 0.45,

  cameraWidth: 480,
  cameraHeight: 360,
  cameraFrameRate: 30,
  gpuFrameInterval: 34,
  cpuFrameInterval: 55,

  pinchStart: 0.34,
  pinchRelease: 0.47,
  airTapCooldown: 550,

  pointerFadeMs: 1800,
  pointerHideMs: 7000,
  pointerMinCutoffMs: 30,
  pointerFastCutoffMs: 10,
  pointerSpeedForFastCutoff: 1800,
  screenMargin: 0.015,

  scrollSensitivity: 2.2,
  scrollDeadZone: 0.6,
  dragThreshold: 10,
  dragMargin: 35,

  zoomArmMs: 350,
  minimumZoom: 0.75,
  maximumZoom: 1.5,

  flickWindowMs: 450,
  flickDistance: 150,
  flickVerticalTolerance: 85,
  minimumFlickSamples: 5,

  lostHandCancelMs: 650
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
  let lastRenderTime = 0;

  let statusElement = null;
  let lastStatusMessage = "";
  const hands = new Map();

  let lastAnyHandSeen = 0;
  let dragState = null;
  let scrollState = null;
  let zoomCandidate = null;
  let zoomState = null;
  let flickSamples = [];

  const clamp = (value, min, max) =>
    Math.max(min, Math.min(max, value));

  const distance = (a, b) =>
    Math.hypot(a.x - b.x, a.y - b.y);

  function setStatus(message) {
    if (statusElement) {
      statusElement.textContent = `GESTURE CONTROL: ${message}`;
    }

    if (message === lastStatusMessage) return;

    lastStatusMessage = message;

    window.dispatchEvent(new CustomEvent("jarvis:gesture-status", {
      detail: { active, loading, message }
    }));
  }

  function createOverlay() {
    if (!document.getElementById("jarvisGestureStyle")) {
      const style = document.createElement("style");

      style.id = "jarvisGestureStyle";

      style.textContent = `
        .jarvis-hand-pointer {
          position: fixed;
          left: 0;
          top: 0;
          width: 46px;
          height: 46px;
          z-index: 99990;
          pointer-events: none;
          display: none;
          opacity: 1;
          transform: translate3d(50vw,50vh,0) translate(-50%,-50%);
          will-change: transform, opacity;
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
          text-shadow: 0 0 6px #36baff;
        }

        .jarvis-right-pointer .jarvis-pointer-ring {
          border-color: #48ffcf;
          box-shadow: 0 0 10px rgba(72,255,207,.55);
        }

        .jarvis-right-pointer .jarvis-pointer-inner {
          border-color: #48ffcf;
        }

        .jarvis-right-pointer .jarvis-pointer-label {
          color: #48ffcf;
          text-shadow: 0 0 6px #48ffcf;
        }

        .jarvis-hand-pointer.air-tap .jarvis-pointer-ring {
          border-color: #fff;
          box-shadow: 0 0 22px #fff;
        }

        .jarvis-gesture-dragging {
          z-index: 9998 !important;
          outline: 1px solid rgba(72,255,207,.9) !important;
          box-shadow: 0 0 20px rgba(54,186,255,.3) !important;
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
          padding: 9px 12px;
          color: #72e4ff;
          background: rgba(4,17,31,.96);
          border: 1px solid rgba(70,185,235,.6);
          border-radius: 5px;
          font: 10px Arial,sans-serif;
          letter-spacing: 1px;
          pointer-events: none;
          max-width: min(90vw,380px);
        }
      `;

      document.head.appendChild(style);
    }

    statusElement = document.getElementById("jarvisGestureStatus");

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
      pointer.className = `jarvis-hand-pointer jarvis-${key}-pointer`;

      pointer.innerHTML = `
        <div class="jarvis-pointer-label">${key.toUpperCase()} HAND</div>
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

        palmX: window.innerWidth / 2,
        palmY: window.innerHeight / 2,

        lastSeen: 0,
        pinching: false,
        indexExtended: null,
        lastAirTap: 0
      });
    }

    return hands.get(key);
  }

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

  // The current MediaPipe Hand Landmarker returns subject-left/subject-right
  // labels for an unmirrored input frame. The hidden camera video is not
  // horizontally flipped, so keep those anatomical labels unchanged.

  function getAnatomicalHandLabel(result, index) {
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

  function assignHandKey(label, points, used) {
    let candidate = label;

    if (!candidate && points?.[0]) {
      // In the unmirrored feed, the wearer's left hand appears on image-right.
      candidate = points[0].x >= 0.5 ? "left" : "right";
    }

    if (candidate && !used.has(candidate)) return candidate;

    const fallback = used.has("left") ? "right" : "left";

    return fallback;
  }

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
    return distance(points[tip], points[0]) >
      distance(points[pip], points[0]) * 1.12;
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
    } else if (indexExtended && middle && ring && pinky) {
      gesture = "OPEN_HAND";
    } else if (indexExtended && middle && !ring && !pinky) {
      gesture = "TWO_FINGER";
    } else if (indexExtended && !middle && !ring && !pinky) {
      gesture = "POINT";
    }

    return {
      gesture,
      wasIndexExtended,
      wasPinching
    };
  }

  function updateHandPosition(points, state, now) {
    const cursor = mapToScreen({
      x: points[8].x * 0.92 + points[7].x * 0.08,
      y: points[8].y * 0.92 + points[7].y * 0.08
    });

    const pinch = mapToScreen({
      x: (points[4].x + points[8].x) / 2,
      y: (points[4].y + points[8].y) / 2
    });

    const palm = mapToScreen({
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
    });

    if (
      !state.lastSeen ||
      now - state.lastSeen > CONFIG.pointerHideMs
    ) {
      state.x = cursor.x;
      state.y = cursor.y;
    }

    state.targetX = cursor.x;
    state.targetY = cursor.y;

    state.pinchX = pinch.x;
    state.pinchY = pinch.y;

    state.palmX = palm.x;
    state.palmY = palm.y;

    state.lastSeen = now;
  }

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

  function processAirTap(record, now) {
    const state = record.state;

    if (
      record.wasIndexExtended === true &&
      state.indexExtended === false &&
      !state.pinching &&
      record.gesture !== "TWO_FINGER" &&
      now - state.lastAirTap >= CONFIG.airTapCooldown
    ) {
      const target = getClickable(
        getElementAt(state.x, state.y)
      );

      if (!isUsableTarget(target)) return;

      target.click();

      state.lastAirTap = now;

      state.pointer.classList.add("air-tap");

      window.setTimeout(() => {
        state.pointer?.classList.remove("air-tap");
      }, 180);

      setStatus(`${record.key.toUpperCase()} HAND · BUTTON ACTIVATED`);
    }
  }

  function readTranslate(target) {
    const value = getComputedStyle(target).translate;

    const parts =
      value && value !== "none"
        ? value.match(/-?\d*\.?\d+px/g) || []
        : [];

    return {
      x: parts[0] ? parseFloat(parts[0]) : 0,
      y: parts[1] ? parseFloat(parts[1]) : 0
    };
  }

  function startLeftDrag(record) {
    const state = record.state;

    const element = getElementAt(
      state.pinchX,
      state.pinchY
    );

    if (getClickable(element)) {
      setStatus("LEFT HAND · BUTTON UNDER GRAB · USE AIR TAP");
      return;
    }

    const target = getPanel(element);

    if (!target) {
      setStatus("LEFT HAND · PINCH OVER A PANEL TO GRAB IT");
      return;
    }

    const origin = readTranslate(target);

    dragState = {
      target,

      startX: state.pinchX,
      startY: state.pinchY,

      originX: origin.x,
      originY: origin.y,

      rect: target.getBoundingClientRect(),

      dragging: false,
      lastSeen: performance.now()
    };

    setStatus("LEFT HAND · PANEL GRABBED");
  }

  function updateLeftDrag(record, now) {
    const state = record.state;

    if (!dragState) startLeftDrag(record);
    if (!dragState) return;

    dragState.lastSeen = now;

    const dx = state.pinchX - dragState.startX;
    const dy = state.pinchY - dragState.startY;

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

    dragState.target.classList.add("jarvis-gesture-dragging");

    setStatus("LEFT HAND · MOVING PANEL");
  }

  function finishLeftDrag() {
    if (!dragState) return;

    dragState.target.classList.remove(
      "jarvis-gesture-dragging"
    );

    setStatus(
      dragState.dragging
        ? "LEFT HAND · PANEL POSITION SET"
        : "LEFT HAND · GRAB RELEASED"
    );

    dragState = null;
  }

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

  function updateRightScroll(state) {
    if (!scrollState) {
      scrollState = {
        target: findScrollTarget(state.x, state.y),
        previousY: state.targetY
      };

      setStatus("RIGHT HAND · SCROLL READY");
      return;
    }

    const delta = state.targetY - scrollState.previousY;

    if (Math.abs(delta) > CONFIG.scrollDeadZone) {
      const amount = -delta * CONFIG.scrollSensitivity;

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
    }

    scrollState.previousY = state.targetY;
  }

  function resetRightScroll() {
    scrollState = null;
  }

  function getZoomPanel(left, right) {
    const midpoint = {
      x: (left.state.palmX + right.state.palmX) / 2,
      y: (left.state.palmY + right.state.palmY) / 2
    };

    // Zoom only the panel physically between the two hands.
    // Never guess a panel.

    return getPanel(
      getElementAt(midpoint.x, midpoint.y)
    );
  }

  function getCurrentScale(element) {
    const value = parseFloat(
      element.style.scale ||
      getComputedStyle(element).scale
    );

    return Number.isFinite(value) ? value : 1;
  }

  function updateTwoHandZoom(left, right, now) {
    const target = getZoomPanel(left, right);

    if (!target) {
      zoomCandidate = null;
      setStatus("TWO HANDS · PLACE BOTH OVER THE SAME PANEL TO ZOOM");
      return;
    }

    const handDistance = Math.max(
      distance(
        {
          x: left.state.palmX,
          y: left.state.palmY
        },
        {
          x: right.state.palmX,
          y: right.state.palmY
        }
      ),
      30
    );

    if (!zoomState) {
      if (!zoomCandidate || zoomCandidate.target !== target) {
        zoomCandidate = {
          target,
          startedAt: now
        };

        setStatus("ZOOM · HOLD BOTH TWO-FINGER POSES");
        return;
      }

      if (now - zoomCandidate.startedAt < CONFIG.zoomArmMs) {
        setStatus("ZOOM · KEEP BOTH TWO-FINGER POSES STILL TO ARM");
        return;
      }

      zoomState = {
        target,
        startDistance: handDistance,
        startScale: getCurrentScale(target)
      };

      target.classList.add("jarvis-gesture-zoom-target");

      setStatus("ZOOM ACTIVE · MOVE HANDS APART OR TOGETHER");
      return;
    }

    if (zoomState.target !== target) return;

    const ratio = handDistance / zoomState.startDistance;

    const scale = clamp(
      zoomState.startScale * ratio,
      CONFIG.minimumZoom,
      CONFIG.maximumZoom
    );

    zoomState.target.style.scale = scale.toFixed(2);

    setStatus(`ZOOM ACTIVE · ${Math.round(scale * 100)}%`);
  }

  function finishZoom() {
    zoomCandidate = null;

    if (!zoomState) return;

    zoomState.target.classList.remove(
      "jarvis-gesture-zoom-target"
    );

    zoomState = null;

    setStatus("ZOOM SET");
  }

  function detectLeftFlick(point, now) {
    flickSamples.push({
      x: point.x,
      y: point.y,
      time: now
    });

    flickSamples = flickSamples.filter(
      sample => now - sample.time <= CONFIG.flickWindowMs
    );

    if (flickSamples.length < CONFIG.minimumFlickSamples) {
      return false;
    }

    const first = flickSamples[0];
    const last = flickSamples[flickSamples.length - 1];

    const dx = last.x - first.x;
    const dy = last.y - first.y;

    const ys = flickSamples.map(sample => sample.y);

    return (
      Math.abs(dx) >= CONFIG.flickDistance &&
      Math.abs(dy) <= CONFIG.flickVerticalTolerance &&
      Math.max(...ys) - Math.min(...ys) <=
        CONFIG.flickVerticalTolerance
    );
  }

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
        getAnatomicalHandLabel(result, i),
        points,
        used
      );

      used.add(key);

      const state = getHandState(key);

      const classification =
        classifyHand(points, state);

      updateHandPosition(points, state, now);

      records.push({
        key,
        points,
        state,
        gesture: classification.gesture,
        wasIndexExtended: classification.wasIndexExtended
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

      if (
        dragState &&
        now - dragState.lastSeen > CONFIG.lostHandCancelMs
      ) {
        finishLeftDrag();
      }

      if (zoomState || zoomCandidate) {
        finishZoom();
      }

      if (lostFor > CONFIG.lostHandCancelMs) {
        resetRightScroll();
      }

      setStatus(
        lastAnyHandSeen && lostFor < CONFIG.pointerHideMs
          ? "ACTIVE · REACQUIRING HANDS"
          : "ACTIVE · SHOW YOUR HANDS"
      );

      return;
    }

    lastAnyHandSeen = now;

    const left = records.find(
      record => record.key === "left"
    );

    const right = records.find(
      record => record.key === "right"
    );

    // Air-tap can select buttons with either hand.
    // Pinching is never a click.

    for (const record of records) {
      processAirTap(record, now);
    }

    // Deliberate left-hand open-palm flick remains
    // the emergency gesture stop.

    if (left && left.gesture === "OPEN_HAND") {
      const palm = mapToScreen({
        x: (
          left.points[0].x +
          left.points[5].x +
          left.points[9].x +
          left.points[13].x +
          left.points[17].x
        ) / 5,

        y: (
          left.points[0].y +
          left.points[5].y +
          left.points[9].y +
          left.points[13].y +
          left.points[17].y
        ) / 5
      });

      if (detectLeftFlick(palm, now)) {
        flickSamples = [];

        setStatus("LEFT-HAND FLICK · GESTURE CONTROL STOPPING");

        void stop();
        return;
      }
    } else {
      flickSamples = [];
    }

    // Zoom is a separate two-hand gesture:
    // both hands must show TWO_FINGER.
    // A one-hand pinch, or even two pinches, can never activate zoom.

    if (
      left &&
      right &&
      left.gesture === "TWO_FINGER" &&
      right.gesture === "TWO_FINGER"
    ) {
      if (dragState) finishLeftDrag();

      resetRightScroll();

      updateTwoHandZoom(left, right, now);
      return;
    }

    if (zoomState || zoomCandidate) {
      finishZoom();
    }

    // LEFT HAND: pinch and hold to pick up and move a dashboard panel.

    if (left && left.state.pinching) {
      updateLeftDrag(left, now);
    } else if (left) {
      // A visible left hand releasing its pinch ends the grab immediately.
      finishLeftDrag();
    } else if (
      dragState &&
      now - dragState.lastSeen > CONFIG.lostHandCancelMs
    ) {
      // Brief camera dropouts do not instantly drop a held panel.
      finishLeftDrag();
    }

    // RIGHT HAND: V / two-finger pose to scroll.
    // This can operate while the left hand is holding a panel.

    if (right && right.gesture === "TWO_FINGER") {
      updateRightScroll(right.state);
    } else {
      resetRightScroll();
    }

    if (
      left?.state.pinching &&
      right?.gesture === "TWO_FINGER"
    ) {
      setStatus("LEFT HAND · MOVING PANEL  |  RIGHT HAND · SCROLLING");
    } else if (left?.state.pinching) {
      setStatus("LEFT HAND · GRABBING PANEL");
    } else if (right?.gesture === "TWO_FINGER") {
      setStatus("RIGHT HAND · SCROLLING");
    } else if (left || right) {
      setStatus("ACTIVE · LEFT GRAB  |  RIGHT SCROLL");
    }
  }

  function renderPointers() {
    if (!active) return;

    const now = performance.now();

    const dt = lastRenderTime
      ? clamp(now - lastRenderTime, 8, 50)
      : 16;

    lastRenderTime = now;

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

      const dx = state.targetX - state.x;
      const dy = state.targetY - state.y;

      const error = Math.hypot(dx, dy);
      const speed = error / (dt / 1000);

      const tau = clamp(
        CONFIG.pointerMinCutoffMs -
          (speed / CONFIG.pointerSpeedForFastCutoff) *
          (
            CONFIG.pointerMinCutoffMs -
            CONFIG.pointerFastCutoffMs
          ),
        CONFIG.pointerFastCutoffMs,
        CONFIG.pointerMinCutoffMs
      );

      const alpha = 1 - Math.exp(-dt / tau);

      if (error < 0.45) {
        state.x = state.targetX;
        state.y = state.targetY;
      } else {
        state.x += dx * alpha;
        state.y += dy * alpha;
      }

      let opacity = 1;

      if (age > CONFIG.pointerFadeMs) {
        opacity = 1 -
          (age - CONFIG.pointerFadeMs) /
          (CONFIG.pointerHideMs - CONFIG.pointerFadeMs);
      }

      state.pointer.style.opacity =
        String(clamp(opacity, 0.25, 1));

      state.pointer.style.transform =
        `translate3d(${state.x}px,${state.y}px,0) ` +
        "translate(-50%,-50%)";

      state.pointer.style.display = "block";
    }

    renderFrameId =
      requestAnimationFrame(renderPointers);
  }

  async function loadDetector() {
    setStatus("LOADING HAND TRACKING ENGINE");

    const {
      FilesetResolver,
      HandLandmarker
    } = await import(CONFIG.bundlePath);

    const visionFiles =
      await FilesetResolver.forVisionTasks(CONFIG.wasmPath);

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

      setStatus("GPU HAND TRACKING READY");

    } catch (gpuError) {
      console.warn(
        "JARVIS: GPU unavailable; using CPU.",
        gpuError
      );

      options.baseOptions.delegate = "CPU";

      detector =
        await HandLandmarker.createFromOptions(
          visionFiles,
          options
        );

      detectionInterval = CONFIG.cpuFrameInterval;

      setStatus("CPU HAND TRACKING READY");
    }
  }

  function processVideoFrame(timestamp) {
    if (
      !active ||
      !video ||
      !detector ||
      video.readyState < 2
    ) {
      return;
    }

    if (video.currentTime === previousVideoTime) return;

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

    const startedAt = performance.now();

    try {
      const result = detector.detectForVideo(
        video,
        detectionTimestamp
      );

      const inferenceMs =
        performance.now() - startedAt;

      // Adapt the detection interval to the Chromebook's
      // real inference speed.

      if (inferenceMs > 65) {
        detectionInterval = 85;
      } else if (inferenceMs > 48) {
        detectionInterval = 65;
      } else if (inferenceMs > 34) {
        detectionInterval = 48;
      } else {
        detectionInterval = 34;
      }

      processHands(result);

    } catch (error) {
      console.error("JARVIS tracking error:", error);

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

            width: {
              ideal: CONFIG.cameraWidth,
              max: 640
            },

            height: {
              ideal: CONFIG.cameraHeight,
              max: 480
            },

            frameRate: {
              ideal: CONFIG.cameraFrameRate,
              max: 30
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
        "position:fixed;left:-2000px;top:0;width:480px;height:360px;" +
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
      lastRenderTime = 0;

      dragState = null;
      scrollState = null;
      zoomCandidate = null;
      zoomState = null;
      flickSamples = [];

      setStatus("ACTIVE · LEFT GRAB  |  RIGHT SCROLL");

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

    zoomCandidate = null;

    resetRightScroll();

    flickSamples = [];

    for (const state of hands.values()) {
      state.pointer.style.display = "none";
      state.pointer.style.opacity = "0";

      state.pinching = false;
      state.indexExtended = null;
      state.lastSeen = 0;
    }

    setStatus("OFF · CAMERA RELEASED");
  }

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

      if (action === "start") void start();
      if (action === "stop") void stop();
      if (action === "toggle") toggle();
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
