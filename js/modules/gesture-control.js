/*
==================================================
J.A.R.V.I.S. — GESTURE CONTROL
VERSION 1.3 — PRECISION + THUMBS-UP RELIABILITY

LEFT OR RIGHT HAND: pinch and hold to grab/move a panel
RIGHT HAND ONLY: index + middle fingers extended to scroll
BOTH HANDS: thumbs-up held together to activate zoom
AIR TAP: bend an extended index finger over a button

Finger extension uses the actual MCP-PIP-DIP-TIP joint angles.
Thumbs-up uses relaxed angle thresholds plus vertical extension,
then requires a short stable confirmation to reject flicker.
==================================================
*/

const CONFIG = {
  handModel: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
  wasmPath: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm",
  bundlePath: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/vision_bundle.mjs",

  maximumHands: 2,
  minHandDetectionConfidence: 0.42,
  minHandPresenceConfidence: 0.42,
  minTrackingConfidence: 0.42,

  cameraWidth: 480,
  cameraHeight: 360,
  cameraFrameRate: 30,
  processingWidth: 360,
  processingHeight: 270,

  initialFrameInterval: 38,
  pinchStart: 0.40,
  pinchRelease: 0.55,
  airTapCooldown: 550,

  fingerPipEnterAngle: 142,
  fingerPipHoldAngle: 130,
  fingerDipEnterAngle: 132,
  fingerDipHoldAngle: 120,

  thumbMcpEnterAngle: 112,
  thumbMcpHoldAngle: 100,
  thumbIpEnterAngle: 118,
  thumbIpHoldAngle: 108,
  thumbRiseEnterRatio: 0.13,
  thumbRiseHoldRatio: 0.09,
  thumbLengthRatio: 0.34,
  thumbStableMs: 100,
  thumbLostGraceMs: 150,

  cursorSensitivityX: 1.48,
  cursorSensitivityY: 1.38,
  pointerFadeMs: 2200,
  pointerHideMs: 7000,
  pointerTimeConstant: 21,
  pointerFastTimeConstant: 8,
  pointerFastSpeed: 260,
  pointerDeadband: 0.28,

  scrollSensitivity: 2.6,
  scrollDeadZone: 0.6,
  dragThreshold: 7,
  dragMargin: 30,
  lostHandCancelMs: 700,

  zoomArmMs: 320,
  zoomGraceMs: 220,
  zoomSensitivity: 1.25,
  minimumZoom: 0.70,
  maximumZoom: 1.55,

  flickWindowMs: 460,
  flickDistance: 155,
  flickVerticalTolerance: 90,
  minimumFlickSamples: 5
};

export function createGestureController() {
  let detector = null;
  let video = null;
  let cameraStream = null;
  let worker = null;
  let workerBlobUrl = null;
  let workerReady = false;
  let workerBusy = false;
  let usingWorker = false;

  let active = false;
  let loading = false;
  let startSequence = 0;
  let trackingFrameId = null;
  let videoFrameCallbackId = null;
  let renderFrameId = null;
  let previousVideoTime = -1;
  let previousDetectionTime = 0;
  let lastDetectionTimestamp = 0;
  let detectionInterval = CONFIG.initialFrameInterval;
  let lastRenderTime = 0;
  let statusElement = null;
  let lastStatusMessage = "";

  const hands = new Map();
  const dragStates = new Map();
  let scrollState = null;
  let zoomCandidate = null;
  let zoomState = null;
  let flickSamples = [];
  let lastAnyHandSeen = 0;

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  function setStatus(message) {
    if (statusElement) statusElement.textContent = `GESTURE CONTROL: ${message}`;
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
        .jarvis-hand-pointer{position:fixed;left:0;top:0;width:46px;height:46px;z-index:99990;pointer-events:none;display:none;opacity:1;transform:translate3d(50vw,50vh,0) translate(-50%,-50%);will-change:transform,opacity}
        .jarvis-pointer-ring{position:absolute;inset:0;border:2px solid #72e4ff;border-radius:50%;box-shadow:0 0 10px rgba(54,186,255,.55)}
        .jarvis-pointer-inner{position:absolute;inset:10px;border:1px dashed #36baff;border-radius:50%}
        .jarvis-pointer-centre{position:absolute;left:50%;top:50%;width:6px;height:6px;border-radius:50%;transform:translate(-50%,-50%);background:#fff;box-shadow:0 0 10px #72e4ff}
        .jarvis-pointer-label{position:absolute;left:50%;top:-16px;transform:translateX(-50%);color:#72e4ff;font:bold 8px Arial,sans-serif;letter-spacing:1px;white-space:nowrap;text-shadow:0 0 6px #36baff}
        .jarvis-right-pointer .jarvis-pointer-ring{border-color:#48ffcf;box-shadow:0 0 10px rgba(72,255,207,.55)}
        .jarvis-right-pointer .jarvis-pointer-inner{border-color:#48ffcf}
        .jarvis-right-pointer .jarvis-pointer-label{color:#48ffcf;text-shadow:0 0 6px #48ffcf}
        .jarvis-hand-pointer.air-tap .jarvis-pointer-ring{border-color:#fff;box-shadow:0 0 22px #fff}
        .jarvis-gesture-dragging{z-index:9998!important;outline:1px solid rgba(72,255,207,.9)!important;box-shadow:0 0 18px rgba(54,186,255,.3)!important;cursor:grabbing!important}
        .jarvis-gesture-zoom-target{transform-origin:center center!important;transition:none!important}
        #jarvisGestureStatus{position:fixed;right:15px;bottom:15px;z-index:99991;padding:9px 12px;color:#72e4ff;background:rgba(4,17,31,.96);border:1px solid rgba(70,185,235,.6);border-radius:5px;font:10px Arial,sans-serif;letter-spacing:1px;pointer-events:none;max-width:min(90vw,420px)}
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
        palmX: window.innerWidth / 2,
        palmY: window.innerHeight / 2,
        lastSeen: 0,
        pinching: false,
        thumbUp: false,
        thumbUpStartedAt: 0,
        lastThumbUpSeen: 0,
        indexExtended: null,
        fingerFlags: { index: null, middle: null, ring: null, pinky: null },
        lastAirTap: 0
      });
    }
    return hands.get(key);
  }

  function mapToScreen(point) {
    const nx = clamp(0.5 + (point.x - 0.5) * CONFIG.cursorSensitivityX, 0, 1);
    const ny = clamp(0.5 + (point.y - 0.5) * CONFIG.cursorSensitivityY, 0, 1);
    return {
      x: clamp((1 - nx) * window.innerWidth, 4, window.innerWidth - 4),
      y: clamp(ny * window.innerHeight, 4, window.innerHeight - 4)
    };
  }

  function getHandLabel(result, index, points, used) {
    const categories = result.handedness?.[index] || result.handednesses?.[index];
    const label = (categories?.[0]?.categoryName || categories?.[0]?.displayName || "").toLowerCase();
    let key = label.includes("left") ? "left" : label.includes("right") ? "right" : null;
    if (!key) key = points[0].x >= 0.5 ? "left" : "right";
    if (used.has(key)) key = used.has("left") ? "right" : "left";
    return key;
  }

  function angleAt(a, b, c) {
    const ab = { x: a.x - b.x, y: a.y - b.y };
    const cb = { x: c.x - b.x, y: c.y - b.y };
    const denominator = Math.hypot(ab.x, ab.y) * Math.hypot(cb.x, cb.y);
    if (!denominator) return 0;
    const cosine = clamp((ab.x * cb.x + ab.y * cb.y) / denominator, -1, 1);
    return Math.acos(cosine) * 180 / Math.PI;
  }

  // Use the actual adjacent bones: MCP-PIP-DIP and PIP-DIP-TIP.
  // The previous version used the fingertip as the PIP's next joint,
  // which distorted the measured angle and made finger poses inconsistent.
  function fingerIsExtended(points, mcp, pip, dip, tip, previous) {
    const pipAngle = angleAt(points[mcp], points[pip], points[dip]);
    const dipAngle = angleAt(points[pip], points[dip], points[tip]);
    const pipLimit = previous === true ? CONFIG.fingerPipHoldAngle : CONFIG.fingerPipEnterAngle;
    const dipLimit = previous === true ? CONFIG.fingerDipHoldAngle : CONFIG.fingerDipEnterAngle;
    return pipAngle >= pipLimit && dipAngle >= dipLimit;
  }

  function classifyHand(points, state, now) {
    const old = state.fingerFlags;
    const wasIndexExtended = state.indexExtended;
    const wasThumbUp = state.thumbUp;
    const wasPinching = state.pinching;

    const index = fingerIsExtended(points, 5, 6, 7, 8, old.index);
    const middle = fingerIsExtended(points, 9, 10, 11, 12, old.middle);
    const ring = fingerIsExtended(points, 13, 14, 15, 16, old.ring);
    const pinky = fingerIsExtended(points, 17, 18, 19, 20, old.pinky);
    state.fingerFlags = { index, middle, ring, pinky };
    state.indexExtended = index;

    const palmLength = Math.max(distance(points[0], points[9]), 0.001);
    const thumbMcpAngle = angleAt(points[1], points[2], points[3]);
    const thumbIpAngle = angleAt(points[2], points[3], points[4]);
    const thumbMcpLimit = wasThumbUp ? CONFIG.thumbMcpHoldAngle : CONFIG.thumbMcpEnterAngle;
    const thumbIpLimit = wasThumbUp ? CONFIG.thumbIpHoldAngle : CONFIG.thumbIpEnterAngle;
    const thumbRiseLimit = palmLength * (wasThumbUp ? CONFIG.thumbRiseHoldRatio : CONFIG.thumbRiseEnterRatio);
    const thumbRise = points[2].y - points[4].y;
    const thumbLength = distance(points[2], points[4]);
    const curledCount = [index, middle, ring, pinky].filter(value => !value).length;

    // Thumbs-up needs an extended thumb pointing above its MCP, while
    // at least three fingers are curled. A looser angle threshold and
    // two-frame time confirmation make it less sensitive to hand tilt.
    const rawThumbUp =
      thumbMcpAngle >= thumbMcpLimit &&
      thumbIpAngle >= thumbIpLimit &&
      thumbRise >= thumbRiseLimit &&
      thumbLength >= palmLength * CONFIG.thumbLengthRatio &&
      curledCount >= 3;

    if (rawThumbUp) {
      if (!state.thumbUpStartedAt) state.thumbUpStartedAt = now;
      state.lastThumbUpSeen = now;
    } else if (now - state.lastThumbUpSeen > CONFIG.thumbLostGraceMs) {
      state.thumbUpStartedAt = 0;
    }

    state.thumbUp = Boolean(
      state.thumbUpStartedAt &&
      now - state.thumbUpStartedAt >= CONFIG.thumbStableMs &&
      now - state.lastThumbUpSeen <= CONFIG.thumbLostGraceMs
    );

    const pinchRatio = distance(points[4], points[8]) / palmLength;
    state.pinching = !state.thumbUp && (wasPinching
      ? pinchRatio < CONFIG.pinchRelease
      : pinchRatio < CONFIG.pinchStart);

    let gesture = "IDLE";
    if (state.thumbUp) gesture = "THUMBS_UP";
    else if (state.pinching) gesture = "PINCH";
    else if (index && middle && !ring && !pinky) gesture = "SCROLL";
    else if (index && middle && ring && pinky) gesture = "OPEN_HAND";
    else if (index && !middle && !ring && !pinky) gesture = "POINT";

    return { gesture, wasIndexExtended, wasThumbUp, wasPinching };
  }

  function updateHandPosition(points, state, now) {
    const cursor = mapToScreen({
      x: points[8].x * 0.92 + points[7].x * 0.08,
      y: points[8].y * 0.92 + points[7].y * 0.08
    });
    const palm = mapToScreen({
      x: (points[0].x + points[5].x + points[9].x + points[13].x + points[17].x) / 5,
      y: (points[0].y + points[5].y + points[9].y + points[13].y + points[17].y) / 5
    });
    if (!state.lastSeen || now - state.lastSeen > CONFIG.pointerHideMs) {
      state.x = cursor.x;
      state.y = cursor.y;
    }
    state.targetX = cursor.x;
    state.targetY = cursor.y;
    state.palmX = palm.x;
    state.palmY = palm.y;
    state.lastSeen = now;
  }

  function getElementAt(x, y) {
    const element = document.elementFromPoint(x, y);
    if (!element || element.closest(".jarvis-hand-pointer, #jarvisGestureStatus")) return null;
    return element;
  }
  function getClickable(element) {
    return element?.closest("button, a, [role='button'], [data-gesture-click], input, select, textarea, [contenteditable='true']") || null;
  }
  function getPanel(element) {
    return element?.closest(".panel, .note-card, [data-gesture-draggable='true']") || null;
  }

  function processAirTap(record, now) {
    const state = record.state;
    if (
      record.wasIndexExtended === true &&
      state.indexExtended === false &&
      !state.pinching &&
      !state.thumbUp &&
      !record.wasThumbUp &&
      record.gesture !== "SCROLL" &&
      now - state.lastAirTap >= CONFIG.airTapCooldown
    ) {
      const target = getClickable(getElementAt(state.x, state.y));
      if (!target || !target.isConnected || target.disabled || target.getAttribute("aria-disabled") === "true") return;
      const style = getComputedStyle(target);
      const rect = target.getBoundingClientRect();
      if (style.visibility === "hidden" || !rect.width || !rect.height) return;
      target.click();
      state.lastAirTap = now;
      state.pointer.classList.add("air-tap");
      window.setTimeout(() => state.pointer?.classList.remove("air-tap"), 180);
      setStatus(`${record.key.toUpperCase()} HAND · BUTTON ACTIVATED`);
    }
  }

  function readTranslate(target) {
    const value = getComputedStyle(target).translate;
    const parts = value && value !== "none" ? value.match(/-?\d*\.?\d+px/g) || [] : [];
    return {
      x: parts[0] ? parseFloat(parts[0]) : 0,
      y: parts[1] ? parseFloat(parts[1]) : 0
    };
  }
  function startDrag(record, now) {
    const key = record.key;
    const state = record.state;
    const element = getElementAt(state.x, state.y);
    if (getClickable(element)) {
      setStatus(`${key.toUpperCase()} HAND · USE AIR TAP ON BUTTONS`);
      return;
    }
    const target = getPanel(element);
    if (!target) {
      setStatus(`${key.toUpperCase()} HAND · PINCH OVER A PANEL TO GRAB IT`);
      return;
    }
    for (const [otherKey, drag] of dragStates) {
      if (otherKey !== key && drag.target === target) {
        setStatus("PANEL ALREADY HELD BY THE OTHER HAND");
        return;
      }
    }
    const origin = readTranslate(target);
    dragStates.set(key, {
      key, target,
      startX: state.x, startY: state.y,
      originX: origin.x, originY: origin.y,
      rect: target.getBoundingClientRect(),
      dragging: false, lastSeen: now
    });
    setStatus(`${key.toUpperCase()} HAND · PANEL GRABBED`);
  }
  function updateDrag(record, now) {
    let drag = dragStates.get(record.key);
    if (!drag) {
      startDrag(record, now);
      drag = dragStates.get(record.key);
    }
    if (!drag) return;
    drag.lastSeen = now;
    const state = record.state;
    const dx = state.x - drag.startX;
    const dy = state.y - drag.startY;
    if (!drag.dragging && Math.hypot(dx, dy) < CONFIG.dragThreshold) return;
    drag.dragging = true;
    const rect = drag.rect;
    const minX = CONFIG.dragMargin - (rect.left + drag.originX);
    const maxX = window.innerWidth - CONFIG.dragMargin - (rect.right + drag.originX);
    const minY = CONFIG.dragMargin - (rect.top + drag.originY);
    const maxY = window.innerHeight - CONFIG.dragMargin - (rect.bottom + drag.originY);
    const boundedX = clamp(dx, Math.min(minX, maxX), Math.max(minX, maxX));
    const boundedY = clamp(dy, Math.min(minY, maxY), Math.max(minY, maxY));
    drag.target.style.translate = `${drag.originX + boundedX}px ${drag.originY + boundedY}px`;
    drag.target.classList.add("jarvis-gesture-dragging");
    setStatus(`${record.key.toUpperCase()} HAND · MOVING PANEL`);
  }
  function finishDrag(key) {
    const drag = dragStates.get(key);
    if (!drag) return;
    drag.target.classList.remove("jarvis-gesture-dragging");
    dragStates.delete(key);
    setStatus(`${key.toUpperCase()} HAND · PANEL RELEASED`);
  }

  function findScrollTarget(x, y) {
    let element = getElementAt(x, y);
    while (element && element !== document.body && element !== document.documentElement) {
      const style = getComputedStyle(element);
      const canScroll = /(auto|scroll)/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 2;
      if (canScroll) return element;
      element = element.parentElement;
    }
    return window;
  }
  function updateRightScroll(state) {
    if (!scrollState) {
      scrollState = {
        target: findScrollTarget(state.x, state.y),
        previousY: state.palmY
      };
      setStatus("RIGHT HAND · SCROLL READY");
      return;
    }
    const delta = state.palmY - scrollState.previousY;
    if (Math.abs(delta) > CONFIG.scrollDeadZone) {
      const amount = -delta * CONFIG.scrollSensitivity;
      if (scrollState.target === window) {
        window.scrollBy({ top: amount, behavior: "auto" });
      } else if (scrollState.target?.isConnected) {
        scrollState.target.scrollTop += amount;
      } else {
        scrollState.target = findScrollTarget(state.x, state.y);
      }
    }
    scrollState.previousY = state.palmY;
  }

  function getCommonZoomPanel(left, right) {
    const midpoint = {
      x: (left.state.palmX + right.state.palmX) / 2,
      y: (left.state.palmY + right.state.palmY) / 2
    };
    const midpointPanel = getPanel(getElementAt(midpoint.x, midpoint.y));
    if (midpointPanel) return midpointPanel;
    const leftPanel = getPanel(getElementAt(left.state.palmX, left.state.palmY));
    const rightPanel = getPanel(getElementAt(right.state.palmX, right.state.palmY));
    return leftPanel && leftPanel === rightPanel ? leftPanel : null;
  }
  function getCurrentScale(element) {
    const value = parseFloat(element.style.scale || getComputedStyle(element).scale);
    return Number.isFinite(value) ? value : 1;
  }
  function updateZoom(left, right, now) {
    const target = getCommonZoomPanel(left, right);
    if (!target) {
      zoomCandidate = null;
      setStatus("ZOOM · PUT BOTH THUMBS-UP HANDS AROUND THE SAME PANEL");
      return;
    }
    const handDistance = Math.max(distance(
      { x: left.state.palmX, y: left.state.palmY },
      { x: right.state.palmX, y: right.state.palmY }
    ), 35);
    if (!zoomState) {
      if (!zoomCandidate || zoomCandidate.target !== target) {
        zoomCandidate = { target, startedAt: now, lastPoseAt: now };
        setStatus("ZOOM · HOLD BOTH THUMBS-UP SIGNS");
        return;
      }
      zoomCandidate.lastPoseAt = now;
      if (now - zoomCandidate.startedAt < CONFIG.zoomArmMs) {
        setStatus("ZOOM · KEEP BOTH THUMBS-UP SIGNS HELD");
        return;
      }
      zoomState = {
        target,
        startDistance: handDistance,
        startScale: getCurrentScale(target),
        lastPoseAt: now
      };
      target.classList.add("jarvis-gesture-zoom-target");
      setStatus("ZOOM ACTIVE · MOVE THUMBS APART OR TOGETHER");
      return;
    }
    if (zoomState.target !== target) return;
    zoomState.lastPoseAt = now;
    const ratio = handDistance / zoomState.startDistance;
    const scale = clamp(
      zoomState.startScale * Math.pow(ratio, CONFIG.zoomSensitivity),
      CONFIG.minimumZoom,
      CONFIG.maximumZoom
    );
    zoomState.target.style.scale = scale.toFixed(2);
    setStatus(`THUMBS-UP ZOOM · ${Math.round(scale * 100)}%`);
  }
  function finishZoom() {
    zoomCandidate = null;
    if (!zoomState) return;
    zoomState.target.classList.remove("jarvis-gesture-zoom-target");
    zoomState = null;
    setStatus("ZOOM SET");
  }

  function detectFlick(point, now) {
    flickSamples.push({ x: point.x, y: point.y, time: now });
    flickSamples = flickSamples.filter(sample => now - sample.time <= CONFIG.flickWindowMs);
    if (flickSamples.length < CONFIG.minimumFlickSamples) return false;
    const first = flickSamples[0];
    const last = flickSamples[flickSamples.length - 1];
    const ys = flickSamples.map(sample => sample.y);
    return (
      Math.abs(last.x - first.x) >= CONFIG.flickDistance &&
      Math.abs(last.y - first.y) <= CONFIG.flickVerticalTolerance &&
      Math.max(...ys) - Math.min(...ys) <= CONFIG.flickVerticalTolerance
    );
  }

  function buildRecords(result, now) {
    const landmarks = result.landmarks || [];
    const used = new Set();
    const records = [];
    for (let i = 0; i < landmarks.length && i < CONFIG.maximumHands; i += 1) {
      const points = landmarks[i];
      if (!points || points.length < 21) continue;
      const key = getHandLabel(result, i, points, used);
      used.add(key);
      const state = getHandState(key);
      const classification = classifyHand(points, state, now);
      updateHandPosition(points, state, now);
      records.push({
        key, points, state,
        gesture: classification.gesture,
        wasIndexExtended: classification.wasIndexExtended,
        wasThumbUp: classification.wasThumbUp
      });
    }
    return records;
  }

  function processHands(result) {
    const now = performance.now();
    const records = buildRecords(result, now);
    const left = records.find(record => record.key === "left") || null;
    const right = records.find(record => record.key === "right") || null;
    if (records.length) lastAnyHandSeen = now;

    for (const record of records) processAirTap(record, now);

    if (left?.gesture === "THUMBS_UP" && right?.gesture === "THUMBS_UP") {
      flickSamples = [];
      for (const key of [...dragStates.keys()]) finishDrag(key);
      scrollState = null;
      updateZoom(left, right, now);
      return;
    }

    const zoomLastSeen = zoomState?.lastPoseAt ?? zoomCandidate?.lastPoseAt ?? 0;
    if ((zoomState || zoomCandidate) && now - zoomLastSeen <= CONFIG.zoomGraceMs) {
      setStatus("ZOOM · REACQUIRING BOTH THUMBS-UP SIGNS");
      return;
    }
    if (zoomState || zoomCandidate) finishZoom();

    if (left && left.gesture === "OPEN_HAND") {
      if (detectFlick({ x: left.state.palmX, y: left.state.palmY }, now)) {
        flickSamples = [];
        setStatus("LEFT-HAND FLICK · GESTURE CONTROL STOPPING");
        void stop();
        return;
      }
    } else {
      flickSamples = [];
    }

    for (const record of records) {
      if (record.gesture === "PINCH") updateDrag(record, now);
      else if (dragStates.has(record.key)) finishDrag(record.key);
    }
    for (const [key, drag] of [...dragStates.entries()]) {
      const currentlySeen = records.some(record => record.key === key);
      if (!currentlySeen && now - drag.lastSeen > CONFIG.lostHandCancelMs) finishDrag(key);
    }

    if (right && right.gesture === "SCROLL") updateRightScroll(right.state);
    else scrollState = null;

    const dragging = [...dragStates.keys()];
    if (dragging.length && right?.gesture === "SCROLL") {
      setStatus("GRAB/MOVE ACTIVE · RIGHT HAND SCROLLING");
    } else if (dragging.length === 2) {
      setStatus("BOTH HANDS · MOVING TWO PANELS");
    } else if (dragging.length === 1) {
      setStatus(`${dragging[0].toUpperCase()} HAND · MOVING PANEL`);
    } else if (right?.gesture === "SCROLL") {
      setStatus("RIGHT HAND · SCROLLING");
    } else if (left?.gesture === "THUMBS_UP" || right?.gesture === "THUMBS_UP") {
      setStatus("ONE THUMBS-UP DETECTED · SHOW BOTH TO ZOOM");
    } else if (left || right) {
      setStatus("ACTIVE · PINCH TO GRAB · RIGHT TWO FINGERS TO SCROLL");
    } else {
      const lostFor = lastAnyHandSeen ? now - lastAnyHandSeen : Infinity;
      if (lostFor > CONFIG.lostHandCancelMs) scrollState = null;
      setStatus("ACTIVE · SHOW YOUR HANDS");
    }
  }

  function renderPointers() {
    if (!active) return;
    const now = performance.now();
    const dt = lastRenderTime ? clamp(now - lastRenderTime, 8, 50) : 16;
    lastRenderTime = now;
    for (const state of hands.values()) {
      if (!state.lastSeen) {
        state.pointer.style.display = "none";
        continue;
      }
      const age = Math.max(0, now - state.lastSeen);
      if (age > CONFIG.pointerHideMs) {
        state.pointer.style.display = "none";
        state.pointer.style.opacity = "0";
        continue;
      }
      const dx = state.targetX - state.x;
      const dy = state.targetY - state.y;
      const error = Math.hypot(dx, dy);
      const speed = error / (dt / 1000);
      const tau = speed > CONFIG.pointerFastSpeed
        ? CONFIG.pointerFastTimeConstant
        : CONFIG.pointerTimeConstant;
      const alpha = 1 - Math.exp(-dt / tau);
      if (error < CONFIG.pointerDeadband) {
        state.x = state.targetX;
        state.y = state.targetY;
      } else {
        state.x += dx * alpha;
        state.y += dy * alpha;
      }
      let opacity = 1;
      if (age > CONFIG.pointerFadeMs) {
        opacity = 1 - (age - CONFIG.pointerFadeMs) / (CONFIG.pointerHideMs - CONFIG.pointerFadeMs);
      }
      state.pointer.style.opacity = String(clamp(opacity, 0.25, 1));
      state.pointer.style.transform = `translate3d(${state.x}px,${state.y}px,0) translate(-50%,-50%)`;
      state.pointer.style.display = "block";
    }
    renderFrameId = requestAnimationFrame(renderPointers);
  }

  function makeWorkerSource() {
    return `
      let detector = null;
      self.onmessage = async (event) => {
        const data = event.data || {};
        if (data.type === "INIT") {
          try {
            const vision = await import(data.bundlePath);
            const files = await vision.FilesetResolver.forVisionTasks(data.wasmPath);
            const options = {
              baseOptions: { modelAssetPath: data.handModel, delegate: "GPU" },
              runningMode: "VIDEO", numHands: data.maximumHands,
              minHandDetectionConfidence: data.minHandDetectionConfidence,
              minHandPresenceConfidence: data.minHandPresenceConfidence,
              minTrackingConfidence: data.minTrackingConfidence
            };
            try {
              detector = await vision.HandLandmarker.createFromOptions(files, options);
              self.postMessage({ type: "READY", delegate: "GPU" });
            } catch (gpuError) {
              options.baseOptions.delegate = "CPU";
              detector = await vision.HandLandmarker.createFromOptions(files, options);
              self.postMessage({ type: "READY", delegate: "CPU" });
            }
          } catch (error) {
            self.postMessage({ type: "INIT_ERROR", message: error && error.message ? error.message : String(error) });
          }
          return;
        }
        if (data.type === "DETECT") {
          const bitmap = data.bitmap;
          try {
            if (!detector) throw new Error("Hand tracker is not initialised.");
            const started = performance.now();
            const result = detector.detectForVideo(bitmap, data.timestamp);
            const inferenceMs = performance.now() - started;
            self.postMessage({
              type: "RESULT", inferenceMs,
              result: { landmarks: result.landmarks, handedness: result.handedness || result.handednesses || [] }
            });
          } catch (error) {
            self.postMessage({ type: "DETECT_ERROR", message: error && error.message ? error.message : String(error) });
          } finally {
            if (bitmap && typeof bitmap.close === "function") bitmap.close();
          }
          return;
        }
        if (data.type === "CLOSE") {
          try { detector && detector.close(); } catch (_) {}
          detector = null;
          self.close();
        }
      };
    `;
  }

  async function createWorkerDetector() {
    if (typeof Worker === "undefined" || typeof createImageBitmap !== "function") {
      throw new Error("Background worker or ImageBitmap is unavailable.");
    }
    const blob = new Blob([makeWorkerSource()], { type: "text/javascript" });
    workerBlobUrl = URL.createObjectURL(blob);
    worker = new Worker(workerBlobUrl, { type: "module", name: "JARVIS-Hand-Tracking" });
    workerBusy = false;
    workerReady = false;

    let resolveReady;
    let rejectReady;
    const readyPromise = new Promise((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    const timeoutId = window.setTimeout(() => {
      rejectReady(new Error("Background hand tracker timed out while loading."));
    }, 25000);

    worker.onmessage = event => {
      const data = event.data || {};
      if (data.type === "READY") {
        workerReady = true;
        detectionInterval = CONFIG.initialFrameInterval;
        window.clearTimeout(timeoutId);
        setStatus(`${data.delegate} BACKGROUND TRACKING READY`);
        resolveReady(true);
        return;
      }
      if (data.type === "INIT_ERROR") {
        window.clearTimeout(timeoutId);
        rejectReady(new Error(data.message || "Background tracker failed to initialise."));
        return;
      }
      if (data.type === "RESULT") {
        workerBusy = false;
        const inferenceMs = Number(data.inferenceMs) || 0;
        detectionInterval = Math.round(clamp(inferenceMs * 1.08, 38, 82));
        if (active && data.result) processHands(data.result);
        return;
      }
      if (data.type === "DETECT_ERROR") {
        workerBusy = false;
        console.warn("JARVIS worker detection error:", data.message);
        setStatus("TRACKING FRAME SKIPPED · RECOVERING");
      }
    };
    worker.onerror = event => {
      const message = event.message || "Background worker failed.";
      window.clearTimeout(timeoutId);
      if (!workerReady) rejectReady(new Error(message));
      else {
        workerBusy = false;
        setStatus("BACKGROUND TRACKER ERROR · RESTART GESTURE CONTROL");
      }
    };
    worker.postMessage({
      type: "INIT",
      bundlePath: CONFIG.bundlePath,
      wasmPath: CONFIG.wasmPath,
      handModel: CONFIG.handModel,
      maximumHands: CONFIG.maximumHands,
      minHandDetectionConfidence: CONFIG.minHandDetectionConfidence,
      minHandPresenceConfidence: CONFIG.minHandPresenceConfidence,
      minTrackingConfidence: CONFIG.minTrackingConfidence
    });
    try {
      await readyPromise;
      usingWorker = true;
    } catch (error) {
      try { worker.terminate(); } catch (_) {}
      worker = null;
      workerReady = false;
      workerBusy = false;
      if (workerBlobUrl) URL.revokeObjectURL(workerBlobUrl);
      workerBlobUrl = null;
      throw error;
    }
  }

  async function loadMainThreadDetector() {
    setStatus("LOADING COMPATIBILITY TRACKER");
    const vision = await import(CONFIG.bundlePath);
    const files = await vision.FilesetResolver.forVisionTasks(CONFIG.wasmPath);
    const options = {
      baseOptions: { modelAssetPath: CONFIG.handModel, delegate: "GPU" },
      runningMode: "VIDEO", numHands: CONFIG.maximumHands,
      minHandDetectionConfidence: CONFIG.minHandDetectionConfidence,
      minHandPresenceConfidence: CONFIG.minHandPresenceConfidence,
      minTrackingConfidence: CONFIG.minTrackingConfidence
    };
    try {
      detector = await vision.HandLandmarker.createFromOptions(files, options);
      setStatus("GPU TRACKING READY · COMPATIBILITY MODE");
    } catch (gpuError) {
      console.warn("JARVIS: GPU setup failed, trying CPU.", gpuError);
      options.baseOptions.delegate = "CPU";
      detector = await vision.HandLandmarker.createFromOptions(files, options);
      setStatus("CPU TRACKING READY · COMPATIBILITY MODE");
    }
    usingWorker = false;
    detectionInterval = 75;
  }

  async function loadDetector() {
    try {
      await createWorkerDetector();
    } catch (workerError) {
      console.warn("JARVIS: Background worker unavailable; using compatibility mode.", workerError);
      setStatus("BACKGROUND WORKER UNAVAILABLE · USING COMPATIBILITY MODE");
      await loadMainThreadDetector();
    }
  }

  async function sendFrameToWorker(timestamp) {
    if (!workerReady || !worker || workerBusy || !video) return;
    workerBusy = true;
    const frameTimestamp = Math.max(timestamp, lastDetectionTimestamp + 1);
    lastDetectionTimestamp = frameTimestamp;
    try {
      const bitmap = await createImageBitmap(video, {
        resizeWidth: CONFIG.processingWidth,
        resizeHeight: CONFIG.processingHeight,
        resizeQuality: "medium"
      });
      if (!active || !workerReady || !worker) {
        bitmap.close();
        workerBusy = false;
        return;
      }
      worker.postMessage({ type: "DETECT", bitmap, timestamp: frameTimestamp }, [bitmap]);
    } catch (error) {
      workerBusy = false;
      console.warn("JARVIS could not prepare camera frame:", error);
    }
  }

  function processVideoFrame(timestamp) {
    if (!active || !video || video.readyState < 2) return;
    if (video.currentTime === previousVideoTime) return;
    if (previousDetectionTime && timestamp - previousDetectionTime < detectionInterval) return;
    previousVideoTime = video.currentTime;
    previousDetectionTime = timestamp;
    if (usingWorker && workerReady) {
      if (!workerBusy) void sendFrameToWorker(timestamp);
      return;
    }
    if (!detector) return;
    const frameTimestamp = Math.max(timestamp, lastDetectionTimestamp + 1);
    lastDetectionTimestamp = frameTimestamp;
    const started = performance.now();
    try {
      const result = detector.detectForVideo(video, frameTimestamp);
      const inferenceMs = performance.now() - started;
      detectionInterval = Math.round(clamp(inferenceMs * 1.08, 45, 82));
      processHands(result);
    } catch (error) {
      console.error("JARVIS tracking error:", error);
      setStatus("TRACKING ERROR · CHECK CONSOLE");
    }
  }

  function scheduleTrackingFrame() {
    if (!active || !video) return;
    if (typeof video.requestVideoFrameCallback === "function") {
      videoFrameCallbackId = video.requestVideoFrameCallback(timestamp => {
        videoFrameCallbackId = null;
        processVideoFrame(timestamp);
        scheduleTrackingFrame();
      });
    } else {
      trackingFrameId = requestAnimationFrame(timestamp => {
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
    if (video && videoFrameCallbackId !== null && typeof video.cancelVideoFrameCallback === "function") {
      video.cancelVideoFrameCallback(videoFrameCallbackId);
      videoFrameCallbackId = null;
    }
    if (renderFrameId !== null) {
      cancelAnimationFrame(renderFrameId);
      renderFrameId = null;
    }
  }

  function disposeWorker() {
    if (worker) {
      try { worker.postMessage({ type: "CLOSE" }); } catch (_) {}
      try { worker.terminate(); } catch (_) {}
      worker = null;
    }
    if (workerBlobUrl) {
      URL.revokeObjectURL(workerBlobUrl);
      workerBlobUrl = null;
    }
    workerReady = false;
    workerBusy = false;
    usingWorker = false;
  }

  async function start() {
    if (active || loading) return;
    const thisStart = ++startSequence;
    loading = true;
    createOverlay();
    setStatus("STARTING CAMERA");
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Camera access is unavailable in this browser.");
      }
      cameraStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: "user",
          width: { ideal: CONFIG.cameraWidth, max: 640 },
          height: { ideal: CONFIG.cameraHeight, max: 480 },
          frameRate: { ideal: CONFIG.cameraFrameRate, max: 30 }
        }
      });
      if (thisStart !== startSequence) {
        cameraStream.getTracks().forEach(track => track.stop());
        cameraStream = null;
        return;
      }
      video = document.createElement("video");
      video.autoplay = true;
      video.muted = true;
      video.playsInline = true;
      video.setAttribute("aria-hidden", "true");
      video.style.cssText = "position:fixed;left:-2000px;top:0;width:480px;height:360px;opacity:0;pointer-events:none;";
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
      scrollState = null;
      zoomCandidate = null;
      zoomState = null;
      flickSamples = [];
      dragStates.clear();
      setStatus(usingWorker ? "ACTIVE · PRECISION BACKGROUND TRACKING" : "ACTIVE · PRECISION COMPATIBILITY TRACKING");
      renderFrameId = requestAnimationFrame(renderPointers);
      scheduleTrackingFrame();
    } catch (error) {
      console.error("JARVIS gesture initialisation error:", error);
      await stop();
      loading = false;
      setStatus("ERROR · CAMERA OR TRACKING ENGINE FAILED");
      window.dispatchEvent(new CustomEvent("jarvis:gesture-error", {
        detail: { message: error?.message || "Gesture initialisation failed." }
      }));
    }
  }

  async function stop() {
    startSequence += 1;
    active = false;
    loading = false;
    cancelTrackingFrames();
    if (cameraStream) {
      cameraStream.getTracks().forEach(track => track.stop());
      cameraStream = null;
    }
    if (video) {
      try {
        video.pause();
        video.srcObject = null;
        video.remove();
      } catch (error) {
        console.warn("JARVIS camera cleanup issue:", error);
      }
      video = null;
    }
    if (detector) {
      try { detector.close(); } catch (error) {
        console.warn("JARVIS detector cleanup issue:", error);
      }
      detector = null;
    }
    disposeWorker();
    for (const [, drag] of dragStates) {
      drag.target.classList.remove("jarvis-gesture-dragging");
    }
    dragStates.clear();
    if (zoomState) zoomState.target.classList.remove("jarvis-gesture-zoom-target");
    zoomState = null;
    zoomCandidate = null;
    scrollState = null;
    flickSamples = [];
    for (const state of hands.values()) {
      state.pointer.style.display = "none";
      state.pointer.style.opacity = "0";
      state.pinching = false;
      state.thumbUp = false;
      state.thumbUpStartedAt = 0;
      state.lastThumbUpSeen = 0;
      state.indexExtended = null;
      state.fingerFlags = { index: null, middle: null, ring: null, pinky: null };
      state.lastSeen = 0;
    }
    setStatus("OFF · CAMERA RELEASED");
  }

  function toggle() {
    if (loading) return;
    if (active) void stop();
    else void start();
  }

  window.addEventListener("jarvis:gesture-command", event => {
    const action = event.detail?.action;
    if (action === "start") void start();
    if (action === "stop") void stop();
    if (action === "toggle") toggle();
  });

  return {
    start,
    stop,
    toggle,
    get active() { return active; },
    get loading() { return loading; }
  };
}
