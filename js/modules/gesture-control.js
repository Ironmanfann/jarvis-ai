
/*
==================================================
J.A.R.V.I.S. — ADVANCED GESTURE CONTROL
VERSION 0.5

FEATURES:
- Two-hand detection.
- Primary-hand pointer control.
- More reliable pinch-to-click.
- Pinch-and-hold panel dragging.
- Two-hand pinch-to-zoom.
- Adaptive pointer smoothing.
- Brief hand-loss recovery.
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
  minimumPinchHold: 65,

  pointerMinCutoff: 1.5,
  pointerBeta: 0.018,
  pointerDerivativeCutoff: 1.2,

  pointerRenderSpeed: 30,
  pointerDeadZone: 0.22,
  screenMargin: 0.015,

  scrollSensitivity: 1.5,

  handLossGraceMs: 180,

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

  let reticle = null;
  let statusElement = null;

  let lastStatusMessage = "";
  let lastSentActive = null;
  let lastSentLoading = null;

  // Pointer state.
  let targetX = window.innerWidth / 2;
  let targetY = window.innerHeight / 2;

  let renderX = targetX;
  let renderY = targetY;

  let pointerVisible = false;
  let lastRenderTime = 0;

  // Adaptive One Euro filter.
  let pointerFilterInitialised = false;

  let filterX = targetX;
  let filterY = targetY;

  let filterVelocityX = 0;
  let filterVelocityY = 0;

  let previousRawX = targetX;
  let previousRawY = targetY;
  let previousFilterTime = 0;

  // Hand identity and tracking.
  let primaryHandKey = null;
  let lastPrimaryPalm = null;
  let lastHandSeenAt = 0;

  const handPinchStates = new Map();

  // Single-hand pinch.
  let isPinching = false;

  let pinchStartX = 0;
  let pinchStartY = 0;
  let pinchStartTime = 0;

  let pinchTarget = null;

  let dragStartX = 0;
  let dragStartY = 0;

  let dragTarget = null;
  let dragStartRect = null;

  let dragOrigin = { x: 0, y: 0 };
  let dragging = false;

  const dragPositions = new WeakMap();

  // Two-hand zoom.
  let twoHandMode = false;
  let twoHandZoomTarget = null;
  let twoHandStartDistance = 0;
  let twoHandStartScale = 1;

  // Scrolling.
  let previousScroll = null;
  let scrollTarget = null;

  // Deactivation gesture.
  let openHandFlickSamples = [];


  // ============================================
  // 2. BASIC UTILITIES
  // ============================================

  function clamp(value, minimum, maximum) {
    return Math.max(
      minimum,
      Math.min(maximum, value)
    );
  }

  function calculateAlpha(cutoff, deltaSeconds) {
    const safeCutoff = Math.max(0.001, cutoff);

    const tau = 1 / (
      2 * Math.PI * safeCutoff
    );

    return 1 / (
      1 + tau / deltaSeconds
    );
  }

  function distance(a, b) {
    return Math.hypot(
      a.x - b.x,
      a.y - b.y
    );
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


  // ============================================
  // 3. OVERLAY AND VISUAL TARGETING
  // ============================================

  function createOverlay() {
    if (
      !document.getElementById(
        "jarvisGestureStyle"
      )
    ) {
      const style = document.createElement("style");

      style.id = "jarvisGestureStyle";

      style.textContent = `
        #jarvisGestureReticle {
          position: fixed;
          left: 0;
          top: 0;
          width: 48px;
          height: 48px;
          z-index: 99990;
          pointer-events: none;
          display: none;
          transform:
            translate3d(50vw, 50vh, 0)
            translate(-50%, -50%);
          filter: drop-shadow(0 0 8px #36baff);
          will-change: transform;
        }

        .jarvis-reticle-ring {
          position: absolute;
          inset: 0;
          border: 1px solid #72e4ff;
          border-radius: 50%;
          box-shadow: 0 0 10px rgba(54,186,255,.6);
        }

        .jarvis-reticle-inner {
          position: absolute;
          inset: 9px;
          border: 1px dashed #36baff;
          border-radius: 50%;
          animation: jarvisReticleSpin 6s linear infinite;
        }

        .jarvis-reticle-dot {
          position: absolute;
          width: 5px;
          height: 5px;
          top: 50%;
          left: 50%;
          transform: translate(-50%, -50%);
          border-radius: 50%;
          background: #ffffff;
          box-shadow: 0 0 12px #72e4ff;
        }

        .jarvis-reticle-cross {
          position: absolute;
          top: 50%;
          left: 50%;
          width: 64px;
          height: 1px;
          transform: translate(-50%, -50%);
          background: rgba(114,228,255,.5);
        }

        #jarvisGestureReticle.pinching {
          filter: drop-shadow(0 0 16px #48ffcf);
        }

        #jarvisGestureReticle.pinching
        .jarvis-reticle-ring {
          border-color: #48ffcf;
          transform: scale(.8);
        }

        #jarvisGestureStatus {
          position: fixed;
          bottom: 15px;
          right: 15px;
          z-index: 99991;
          color: #72e4ff;
          background: rgba(4,17,31,.96);
          border: 1px solid rgba(70,185,235,.6);
          border-radius: 5px;
          padding: 11px 15px;
          font: 10px Arial, sans-serif;
          letter-spacing: 1px;
          pointer-events: none;
          box-shadow: 0 0 14px rgba(54,186,255,.2);
        }

        .jarvis-gesture-dragging {
          z-index: 9998 !important;
          outline: 1px solid rgba(72,255,207,.9) !important;
          box-shadow: 0 0 22px rgba(54,186,255,.3) !important;
          cursor: grabbing !important;
        }

        .jarvis-gesture-zoom-target {
          position: relative !important;
          z-index: 9997 !important;
          transform-origin: center center !important;
          will-change: scale;
          transition: none !important;
        }

        @keyframes jarvisReticleSpin {
          to {
            transform: rotate(360deg);
          }
        }

        @media (prefers-reduced-motion: reduce) {
          .jarvis-reticle-inner {
            animation: none;
          }
        }
      `;

      document.head.appendChild(style);
    }

    reticle = document.getElementById(
      "jarvisGestureReticle"
    );

    if (!reticle) {
      reticle = document.createElement("div");

      reticle.id = "jarvisGestureReticle";

      reticle.innerHTML = `
        <div class="jarvis-reticle-ring"></div>
        <div class="jarvis-reticle-inner"></div>
        <div class="jarvis-reticle-dot"></div>
        <div class="jarvis-reticle-cross"></div>
      `;

      document.body.appendChild(reticle);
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


  // ============================================
  // 4. SCREEN COORDINATES
  // ============================================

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


  // ============================================
  // 5. ADAPTIVE POINTER FILTER
  // ============================================

  function resetPointerFilter(x, y, timestamp) {
    pointerFilterInitialised = true;

    filterX = x;
    filterY = y;

    filterVelocityX = 0;
    filterVelocityY = 0;

    previousRawX = x;
    previousRawY = y;

    previousFilterTime = timestamp;

    targetX = x;
    targetY = y;

    renderX = x;
    renderY = y;

    pointerVisible = true;
  }

  function filterPointer(x, y, timestamp) {
    if (!pointerFilterInitialised) {
      resetPointerFilter(x, y, timestamp);
      return;
    }

    const elapsedMs = clamp(
      timestamp - previousFilterTime,
      8,
      100
    );

    const dt = elapsedMs / 1000;

    const rawVelocityX =
      (x - previousRawX) / dt;

    const rawVelocityY =
      (y - previousRawY) / dt;

    const derivativeAlpha = calculateAlpha(
      CONFIG.pointerDerivativeCutoff,
      dt
    );

    filterVelocityX +=
      (rawVelocityX - filterVelocityX) *
      derivativeAlpha;

    filterVelocityY +=
      (rawVelocityY - filterVelocityY) *
      derivativeAlpha;

    // More responsive during fast movement.
    // More stable when the hand is nearly still.

    const cutoffX =
      CONFIG.pointerMinCutoff +
      CONFIG.pointerBeta *
      Math.abs(filterVelocityX);

    const cutoffY =
      CONFIG.pointerMinCutoff +
      CONFIG.pointerBeta *
      Math.abs(filterVelocityY);

    const alphaX = calculateAlpha(
      cutoffX,
      dt
    );

    const alphaY = calculateAlpha(
      cutoffY,
      dt
    );

    const nextX =
      filterX + alphaX * (x - filterX);

    const nextY =
      filterY + alphaY * (y - filterY);

    if (
      Math.abs(nextX - filterX) >
      CONFIG.pointerDeadZone
    ) {
      filterX = nextX;
    }

    if (
      Math.abs(nextY - filterY) >
      CONFIG.pointerDeadZone
    ) {
      filterY = nextY;
    }

    previousRawX = x;
    previousRawY = y;
    previousFilterTime = timestamp;

    targetX = filterX;
    targetY = filterY;

    pointerVisible = true;
  }

  function setPointerFromHand(
    points,
    gesture,
    timestamp
  ) {
    let point;

    if (gesture === "PINCH") {
      point = {
        x: (points[4].x + points[8].x) / 2,
        y: (points[4].y + points[8].y) / 2
      };

    } else if (gesture === "POINT") {
      point = {
        x: points[8].x * 0.82 +
           points[7].x * 0.18,

        y: points[8].y * 0.82 +
           points[7].y * 0.18
      };

    } else {
      point = getPalmPosition(points);
    }

    const screen = mapToScreen(point);

    filterPointer(
      screen.x,
      screen.y,
      timestamp
    );

    return screen;
  }

  function renderPointer(timestamp) {
    if (!active) return;

    if (reticle && pointerVisible) {
      const dt = lastRenderTime
        ? clamp(timestamp - lastRenderTime, 1, 50) / 1000
        : 1 / 60;

      const blend = 1 - Math.exp(
        -CONFIG.pointerRenderSpeed * dt
      );

      renderX +=
        (targetX - renderX) * blend;

      renderY +=
        (targetY - renderY) * blend;

      reticle.style.transform =
        `translate3d(${renderX}px, ${renderY}px, 0) translate(-50%, -50%)`;

      reticle.style.display = "block";

    } else if (reticle) {
      reticle.style.display = "none";
    }

    lastRenderTime = timestamp;

    renderFrameId =
      requestAnimationFrame(renderPointer);
  }


  // ============================================
  // 6. HIDDEN CAMERA AND MEDIAPIPE
  // ============================================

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
        "GPU initialisation failed. Trying CPU instead.",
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


  // ============================================
  // 7. HAND GEOMETRY AND IDENTITY
  // ============================================

  function isFingerExtended(points, tip, joint) {
    const wrist = points[0];

    const tipDistance = distance(
      points[tip],
      wrist
    );

    const jointDistance = distance(
      points[joint],
      wrist
    );

    return tipDistance > jointDistance * 1.12;
  }

  function getHandKey(result, index) {
    const handedness =
      result.handedness?.[index] ||
      result.handednesses?.[index];

    const category = handedness?.[0];

    return (
      category?.categoryName ||
      category?.displayName ||
      "hand-" + index
    );
  }

  function classifyHand(points, handKey) {
    const index = isFingerExtended(points, 8, 6);
    const middle = isFingerExtended(points, 12, 10);
    const ring = isFingerExtended(points, 16, 14);
    const pinky = isFingerExtended(points, 20, 18);

    const palmScale = Math.max(
      distance(points[0], points[9]),
      0.001
    );

    const pinchDistance =
      distance(points[4], points[8]) /
      palmScale;

    const wasPinching =
      handPinchStates.get(handKey) || false;

    const pinched = wasPinching
      ? pinchDistance < CONFIG.pinchRelease
      : pinchDistance < CONFIG.pinchStart;

    handPinchStates.set(
      handKey,
      pinched
    );

    if (pinched) return "PINCH";

    if (
      index &&
      middle &&
      !ring &&
      !pinky
    ) {
      return "SCROLL";
    }

    if (
      index &&
      middle &&
      ring &&
      pinky
    ) {
      return "OPEN_HAND";
    }

    if (
      index &&
      !middle &&
      !ring &&
      !pinky
    ) {
      return "POINT";
    }

    return "IDLE";
  }

  function buildHandRecords(result) {
    const landmarks = result.landmarks || [];

    return landmarks.map((points, index) => {
      const key = getHandKey(result, index);
      const palm = getPalmPosition(points);
      const gesture = classifyHand(points, key);

      const pinchCentre = mapToScreen({
        x: (points[4].x + points[8].x) / 2,
        y: (points[4].y + points[8].y) / 2
      });

      return {
        key,
        points,
        palm,
        gesture,
        pinchCentre
      };
    });
  }

  function choosePrimaryHand(records) {
    if (!records.length) return null;

    let primary = records.find(
      hand => hand.key === primaryHandKey
    );

    // Keep control with the same hand where possible.
    // If it disappears, choose the closest remaining hand.

    if (!primary && lastPrimaryPalm) {
      primary = records.reduce(
        (closest, current) => {
          if (!closest) return current;

          return distance(
            current.palm,
            lastPrimaryPalm
          ) < distance(
            closest.palm,
            lastPrimaryPalm
          )
            ? current
            : closest;
        },
        null
      );
    }

    if (!primary) {
      primary = records[0];
    }

    primaryHandKey = primary.key;
    lastPrimaryPalm = primary.palm;

    return primary;
  }


  // ============================================
  // 8. ELEMENT TARGETING
  // ============================================

  function getElementAt(x, y) {
    const element = document.elementFromPoint(x, y);

    if (!element) return null;

    if (
      element.id === "jarvisGestureReticle" ||
      element.id === "jarvisGestureStatus" ||
      element.closest(
        "#jarvisGestureReticle, #jarvisGestureStatus"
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

    const noteCard = element.closest(".note-card");

    if (noteCard) return noteCard;

    const panel = element.closest(".panel");

    if (panel) return panel;

    return element.closest(
      "[data-gesture-draggable='true']"
    );
  }

  function getZoomableElement(element) {
    if (!element) return null;

    return element.closest(
      ".panel, .note-card, .response-panel"
    );
  }


  // ============================================
  // 9. PINCH-TO-CLICK AND PANEL DRAGGING
  // ============================================

  function getSavedDragPosition(element) {
    const saved = dragPositions.get(element);

    if (saved) return saved;

    const computed = getComputedStyle(element).translate;

    if (computed && computed !== "none") {
      const values =
        computed.match(/-?\d*\.?\d+px/g) || [];

      return {
        x: values[0]
          ? parseFloat(values[0])
          : 0,

        y: values[1]
          ? parseFloat(values[1])
          : 0
      };
    }

    return { x: 0, y: 0 };
  }

  function startPinch(x, y, timestamp) {
    isPinching = true;

    pinchStartX = x;
    pinchStartY = y;
    pinchStartTime = timestamp;

    dragStartX = x;
    dragStartY = y;

    const element = getElementAt(x, y);

    const clickable =
      getClickableElement(element);

    pinchTarget = clickable;

    // Buttons are selected, not dragged.
    dragTarget = clickable
      ? null
      : getDraggableElement(element);

    dragStartRect = null;
    dragOrigin = { x: 0, y: 0 };
    dragging = false;

    if (dragTarget) {
      dragStartRect =
        dragTarget.getBoundingClientRect();

      dragOrigin =
        getSavedDragPosition(dragTarget);
    }

    if (reticle) {
      reticle.classList.add("pinching");
    }

    if (pinchTarget) {
      setStatus(
        "BUTTON TARGET ACQUIRED · RELEASE TO SELECT"
      );

    } else if (dragTarget) {
      setStatus(
        "PANEL GRABBED · MOVE TO REPOSITION"
      );

    } else {
      setStatus("PINCH DETECTED");
    }
  }

  function updatePinch(x, y) {
    if (
      !isPinching ||
      !dragTarget ||
      !dragStartRect
    ) {
      return;
    }

    const dx = x - dragStartX;
    const dy = y - dragStartY;

    const movement = Math.hypot(dx, dy);

    if (
      !dragging &&
      movement <= CONFIG.dragThreshold
    ) {
      return;
    }

    dragging = true;

    dragTarget.classList.add(
      "jarvis-gesture-dragging"
    );

    const rect = dragStartRect;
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

    const nextX = dragOrigin.x + boundedDx;
    const nextY = dragOrigin.y + boundedDy;

    dragPositions.set(
      dragTarget,
      { x: nextX, y: nextY }
    );

    dragTarget.style.translate =
      `${nextX}px ${nextY}px`;

    setStatus(
      dragTarget.classList.contains("panel")
        ? "MOVING PANEL"
        : "MOVING NOTE"
    );
  }

  function clearDragHighlight() {
    if (dragTarget) {
      dragTarget.classList.remove(
        "jarvis-gesture-dragging"
      );
    }
  }

  function isEnabledClickTarget(element) {
    if (!element || !element.isConnected) {
      return false;
    }

    if (element.disabled) return false;

    if (
      element.getAttribute("aria-disabled") === "true"
    ) {
      return false;
    }

    return true;
  }

  function isPointInsideTarget(x, y, target, padding = 22) {
    const rect = target.getBoundingClientRect();

    return (
      x >= rect.left - padding &&
      x <= rect.right + padding &&
      y >= rect.top - padding &&
      y <= rect.bottom + padding
    );
  }

  function releasePinch(x, y, timestamp) {
    if (!isPinching) return;

    const movement = Math.hypot(
      x - pinchStartX,
      y - pinchStartY
    );

    if (dragTarget && dragging) {
      setStatus("PANEL POSITION SET");

    } else {
      const releaseElement = getElementAt(x, y);

      const releaseClick =
        getClickableElement(releaseElement);

      // Prefer the button acquired when the pinch began.
      // This prevents accidentally clicking a different button.

      let candidate = pinchTarget;

      if (!candidate && releaseClick) {
        candidate = releaseClick;
      }

      const heldFor =
        timestamp - pinchStartTime;

      const insideTarget = candidate
        ? isPointInsideTarget(x, y, candidate, 22)
        : false;

      const smallMovement = movement <= 85;

      const canClick =
        candidate &&
        isEnabledClickTarget(candidate) &&
        heldFor >= CONFIG.minimumPinchHold &&
        (
          insideTarget ||
          (
            candidate === releaseClick &&
            smallMovement
          )
        );

      if (canClick) {
        try {
          candidate.focus({
            preventScroll: true
          });
        } catch (error) {
          // Some controls do not support focus options.
        }

        // Native click activates the existing app listener.
        candidate.click();

        setStatus("BUTTON SELECTED");

      } else if (candidate) {
        setStatus(
          "TARGET MISSED · AIM AND PINCH AGAIN"
        );

      } else {
        setStatus("ACTIVE · READY");
      }
    }

    clearDragHighlight();

    isPinching = false;
    dragging = false;

    dragTarget = null;
    pinchTarget = null;
    dragStartRect = null;

    if (reticle) {
      reticle.classList.remove("pinching");
    }
  }

  function cancelPinch() {
    clearDragHighlight();

    isPinching = false;
    dragging = false;

    dragTarget = null;
    pinchTarget = null;
    dragStartRect = null;

    if (reticle) {
      reticle.classList.remove("pinching");
    }
  }


  // ============================================
  // 10. TWO-HAND PINCH-TO-ZOOM
  // ============================================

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

  function findZoomTarget(records) {
    const first = records[0].pinchCentre;
    const second = records[1].pinchCentre;

    const midpoint = {
      x: (first.x + second.x) / 2,
      y: (first.y + second.y) / 2
    };

    return (
      getZoomableElement(
        getElementAt(midpoint.x, midpoint.y)
      ) ||

      getZoomableElement(
        getElementAt(first.x, first.y)
      ) ||

      getZoomableElement(
        getElementAt(second.x, second.y)
      )
    );
  }

  function updateTwoHandZoom(records) {
    const first = records[0].pinchCentre;
    const second = records[1].pinchCentre;

    const currentDistance = distance(
      first,
      second
    );

    if (!twoHandZoomTarget) {
      const target = findZoomTarget(records);

      if (!target) {
        setStatus(
          "TWO HANDS DETECTED · PLACE OVER A PANEL TO ZOOM"
        );

        return;
      }

      twoHandZoomTarget = target;

      twoHandStartDistance = Math.max(
        currentDistance,
        40
      );

      twoHandStartScale =
        getCurrentScale(target);

      target.classList.add(
        "jarvis-gesture-zoom-target"
      );

      target.style.transformOrigin =
        "center center";

      setStatus("TWO-HAND ZOOM READY");
      return;
    }

    const ratio =
      currentDistance / twoHandStartDistance;

    const nextScale = clamp(
      twoHandStartScale * ratio,
      CONFIG.minimumZoom,
      CONFIG.maximumZoom
    );

    twoHandZoomTarget.style.scale =
      nextScale.toFixed(2);

    setStatus(
      "TWO-HAND ZOOM · " +
      Math.round(nextScale * 100) +
      "%"
    );
  }

  function finishTwoHandZoom() {
    if (twoHandZoomTarget) {
      twoHandZoomTarget.classList.remove(
        "jarvis-gesture-zoom-target"
      );
    }

    twoHandZoomTarget = null;
    twoHandStartDistance = 0;
    twoHandStartScale = 1;

    twoHandMode = false;

    setStatus("ZOOM SET");
  }


  // ============================================
  // 11. SCROLLING
  // ============================================

  function getScrollTarget(x, y) {
    let element = getElementAt(x, y);

    while (
      element &&
      element !== document.body
    ) {
      const style = getComputedStyle(element);

      const isScrollable =
        /(auto|scroll)/.test(style.overflowY) &&
        element.scrollHeight >
          element.clientHeight + 2;

      if (isScrollable) {
        return element;
      }

      element = element.parentElement;
    }

    return window;
  }

  function resetScroll() {
    previousScroll = null;
    scrollTarget = null;
  }

  function scrollContent(x, y) {
    if (!previousScroll) {
      previousScroll = { x, y };

      scrollTarget = getScrollTarget(x, y);

      setStatus("SCROLLING");

      return;
    }

    const dy = y - previousScroll.y;

    const scrollAmount =
      -dy * CONFIG.scrollSensitivity;

    if (
      scrollTarget === window ||
      !scrollTarget
    ) {
      window.scrollBy({
        top: scrollAmount,
        behavior: "auto"
      });

    } else {
      scrollTarget.scrollTop += scrollAmount;
    }

    previousScroll = { x, y };
  }


  // ============================================
  // 12. SIDEWAYS OPEN-HAND DEACTIVATION
  // ============================================

  function detectDeactivateFlick(x, y, timestamp) {
    openHandFlickSamples.push({
      x,
      y,
      time: timestamp
    });

    openHandFlickSamples =
      openHandFlickSamples.filter(
        sample =>
          timestamp - sample.time <=
          CONFIG.deactivateFlickWindow
      );

    if (
      openHandFlickSamples.length <
      CONFIG.deactivateFlickMinimumSamples
    ) {
      return false;
    }

    const first = openHandFlickSamples[0];

    const last =
      openHandFlickSamples[
        openHandFlickSamples.length - 1
      ];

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

    const yValues = openHandFlickSamples.map(
      sample => sample.y
    );

    const verticalRange =
      Math.max(...yValues) -
      Math.min(...yValues);

    let totalHorizontalTravel = 0;

    for (
      let i = 1;
      i < openHandFlickSamples.length;
      i += 1
    ) {
      totalHorizontalTravel += Math.abs(
        openHandFlickSamples[i].x -
        openHandFlickSamples[i - 1].x
      );
    }

    const mostlyStraight =
      totalHorizontalTravel > 0 &&
      Math.abs(dx) / totalHorizontalTravel > 0.65;

    return (
      Math.abs(dx) >= distanceThreshold &&
      Math.abs(dy) <= verticalTolerance &&
      verticalRange <= verticalTolerance * 1.25 &&
      mostlyStraight
    );
  }


  // ============================================
  // 13. PROCESS ALL DETECTED HANDS
  // ============================================

  function processHands(result, timestamp) {
    const records = buildHandRecords(result);

    if (!records.length) {
      // Brief camera tracking losses no longer
      // immediately cancel the pointer.

      if (
        lastHandSeenAt &&
        timestamp - lastHandSeenAt <
          CONFIG.handLossGraceMs
      ) {
        setStatus("ACTIVE · REACQUIRING HAND");
        return;
      }

      if (isPinching) {
        cancelPinch();
      }

      if (twoHandMode) {
        finishTwoHandZoom();
      }

      resetScroll();

      openHandFlickSamples = [];

      pointerVisible = false;
      pointerFilterInitialised = false;

      primaryHandKey = null;
      lastPrimaryPalm = null;

      handPinchStates.clear();

      setStatus("ACTIVE · HAND NOT DETECTED");

      return;
    }

    lastHandSeenAt = timestamp;

    const primary = choosePrimaryHand(records);

    const handCount = records.length;

    // Both hands pinching means zoom mode.
    // This takes priority over one-hand clicking.

    const bothPinching =
      records.length >= 2 &&
      records[0].gesture === "PINCH" &&
      records[1].gesture === "PINCH";

    if (bothPinching) {
      if (isPinching) {
        cancelPinch();
      }

      twoHandMode = true;

      pointerVisible = false;

      resetScroll();

      openHandFlickSamples = [];

      updateTwoHandZoom(records);

      return;
    }

    // Once two-hand zoom has been used,
    // release it before resuming normal control.

    if (twoHandMode) {
      finishTwoHandZoom();
      return;
    }

    const gesture = primary.gesture;
    const points = primary.points;

    if (gesture === "OPEN_HAND") {
      const palmScreen =
        mapToScreen(primary.palm);

      if (
        detectDeactivateFlick(
          palmScreen.x,
          palmScreen.y,
          timestamp
        )
      ) {
        openHandFlickSamples = [];

        setStatus(
          "SIDEWAYS FLICK DETECTED · DEACTIVATING"
        );

        void stop();

        return;
      }

    } else {
      openHandFlickSamples = [];
    }

    // Only the primary hand controls the pointer.
    // The second hand remains available for zooming.

    if (
      gesture === "POINT" ||
      gesture === "OPEN_HAND" ||
      gesture === "PINCH" ||
      gesture === "SCROLL"
    ) {
      setPointerFromHand(
        points,
        gesture === "SCROLL"
          ? "OPEN_HAND"
          : gesture,
        timestamp
      );

      if (gesture === "SCROLL") {
        pointerVisible = false;
      }
    }

    const position = {
      x: targetX,
      y: targetY
    };

    if (gesture === "PINCH") {
      if (!isPinching) {
        startPinch(
          position.x,
          position.y,
          timestamp
        );

      } else {
        updatePinch(
          position.x,
          position.y
        );
      }

      resetScroll();

      return;
    }

    if (isPinching) {
      releasePinch(
        position.x,
        position.y,
        timestamp
      );
    }

    if (gesture === "SCROLL") {
      scrollContent(
        position.x,
        position.y
      );

      return;
    }

    resetScroll();

    const handSuffix = handCount === 2
      ? " · 2 HANDS TRACKED"
      : "";

    if (gesture === "POINT") {
      setStatus(
        "ACTIVE · POINTING" + handSuffix
      );

    } else if (gesture === "OPEN_HAND") {
      setStatus(
        "ACTIVE · OPEN HAND · FLICK TO DEACTIVATE" +
        handSuffix
      );

    } else {
      setStatus(
        "ACTIVE · READY" + handSuffix
      );
    }
  }


  // ============================================
  // 14. CAMERA FRAME LOOP
  // ============================================

  function processVideoFrame(timestamp) {
    if (!active || !video || !detector) {
      return;
    }

    if (video.readyState < 2) {
      return;
    }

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
        "Gesture tracking error:",
        error
      );

      setStatus(
        "TRACKING ERROR · CHECK CONSOLE"
      );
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


  // ============================================
  // 15. START CAMERA AND TRACKING
  // ============================================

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
          "Camera access is unavailable. Open JARVIS using its HTTPS website."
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
        stream.getTracks().forEach(track => track.stop());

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

      pointerFilterInitialised = false;
      pointerVisible = false;

      primaryHandKey = null;
      lastPrimaryPalm = null;
      lastHandSeenAt = 0;

      handPinchStates.clear();

      openHandFlickSamples = [];

      isPinching = false;
      twoHandMode = false;

      setStatus(
        "ACTIVE · TRACKING UP TO TWO HANDS"
      );

      renderFrameId =
        requestAnimationFrame(renderPointer);

      scheduleTrackingFrame();

    } catch (error) {
      if (thisStart !== startSequence) return;

      console.error(
        "JARVIS gesture start error:",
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


  // ============================================
  // 16. STOP AND RELEASE CAMERA
  // ============================================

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
          "Video cleanup issue:",
          error
        );
      }

      video = null;
    }

    closeDetector();

    cancelPinch();

    if (twoHandZoomTarget) {
      twoHandZoomTarget.classList.remove(
        "jarvis-gesture-zoom-target"
      );
    }

    twoHandZoomTarget = null;
    twoHandMode = false;

    resetScroll();

    openHandFlickSamples = [];

    handPinchStates.clear();

    primaryHandKey = null;
    lastPrimaryPalm = null;
    lastHandSeenAt = 0;

    pointerVisible = false;
    pointerFilterInitialised = false;

    if (reticle) {
      reticle.style.display = "none";
      reticle.classList.remove("pinching");
    }

    setStatus("OFF · CAMERA RELEASED");
  }


  // ============================================
  // 17. EXTERNAL COMMANDS
  // ============================================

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


  // ============================================
  // 18. PUBLIC CONTROLLER INTERFACE
  // ============================================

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
// END OF J.A.R.V.I.S. GESTURE CONTROL 0.5
// ================================================
