
/*
==================================================
J.A.R.V.I.S. — GESTURE CONTROL MODULE
Version 0.2
==================================================

CONTROLS:
- Index finger: move the targeting reticle.
- Open hand: move the reticle using the palm centre.
- Thumb + index pinch: select buttons and links.
- Pinch and hold on a panel: move that panel.
- Pinch and hold on a note card: move that card.
- Two extended fingers: scroll vertically.
- Quick sideways flick: stop gesture scrolling.
- No hand detected: no action; cancel an unfinished pinch.

The camera preview is hidden. Hand tracking runs in the browser.
Two-hand zoom is reserved for a later update.
==================================================
*/

// ================================================
// 1. CONFIGURATION
// ================================================

const CONFIG = {
  handModel:
    "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",

  wasmPath:
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm",

  bundlePath:
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/vision_bundle.mjs",

  maximumHands: 2,

  pinchStart: 0.32,
  pinchRelease: 0.45,

  // Adaptive pointer filtering.
  pointerSmoothingMin: 0.24,
  pointerSmoothingMax: 0.78,
  pointerSpeedForMaxSmoothing: 1500,
  pointerDeadZone: 0.8,
  screenMargin: 0.025,

  scrollSensitivity: 1.5,
  flickDistance: 75,
  flickDuration: 450,

  minimumFrameInterval: 30,
  dragThreshold: 12,
  dragVisibleMargin: 44
};


// ================================================
// 2. CREATE CONTROLLER
// ================================================

export function createGestureController() {
  let detector = null;
  let video = null;
  let cameraStream = null;

  let active = false;
  let loading = false;
  let startSequence = 0;

  let animationFrameId = null;
  let videoFrameCallbackId = null;
  let previousVideoTime = -1;
  let previousFrameTime = 0;
  let lastDetectionTimestamp = 0;

  let reticle = null;
  let statusElement = null;
  let lastStatusMessage = "";
  let lastSentActive = null;
  let lastSentLoading = null;

  let currentX = window.innerWidth / 2;
  let currentY = window.innerHeight / 2;
  let pointerInitialised = false;
  let lastRawX = currentX;
  let lastRawY = currentY;
  let lastPointerTime = 0;

  let isPinching = false;
  let pinchStartX = 0;
  let pinchStartY = 0;
  let pinchTarget = null;

  let dragTarget = null;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragStartRect = null;
  let dragOrigin = { x: 0, y: 0 };
  let dragging = false;
  const dragPositions = new WeakMap();

  let previousScroll = null;
  let flickStart = null;
  let scrollTarget = null;
  let scrollLocked = false;


  // ============================================
  // 3. SMALL UTILITIES AND STATUS
  // ============================================

  function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
  }

  function setStatus(message) {
    if (statusElement) {
      statusElement.textContent = "GESTURE CONTROL: " + message;
    }

    // Avoid flooding the console and the main app
    // with the same status on every camera frame.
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

    console.log("[JARVIS GESTURE]", message);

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
      console.warn("Gesture detector cleanup issue:", error);
    }

    detector = null;
  }


  // ============================================
  // 4. TARGETING RETICLE AND VISUAL FEEDBACK
  // ============================================

  function createOverlay() {
    if (!document.getElementById("jarvisGestureStyle")) {
      const style = document.createElement("style");
      style.id = "jarvisGestureStyle";
      style.textContent = `
        #jarvisGestureReticle {
          position: fixed;
          width: 46px;
          height: 46px;
          left: 50%;
          top: 50%;
          z-index: 99990;
          pointer-events: none;
          display: none;
          transform: translate(-50%, -50%);
          filter: drop-shadow(0 0 7px #36baff);
          will-change: left, top;
        }

        .jarvis-reticle-ring {
          position: absolute;
          inset: 0;
          border: 1px solid #72e4ff;
          border-radius: 50%;
          box-shadow: 0 0 9px rgba(54,186,255,.5);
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
          inset: 50% auto auto 50%;
          width: 64px;
          height: 1px;
          transform: translate(-50%, -50%);
          background: rgba(114,228,255,.55);
        }

        #jarvisGestureReticle.pinching {
          filter: drop-shadow(0 0 15px #48ffcf);
        }

        #jarvisGestureReticle.pinching .jarvis-reticle-ring {
          border-color: #48ffcf;
          transform: scale(.8);
        }

        #jarvisGestureStatus {
          position: fixed;
          bottom: 15px;
          right: 15px;
          z-index: 99991;
          color: #72e4ff;
          background: rgba(4,17,31,.94);
          border: 1px solid rgba(70,185,235,.5);
          border-radius: 5px;
          padding: 10px 14px;
          font: 10px Arial, sans-serif;
          letter-spacing: 1px;
          pointer-events: none;
          box-shadow: 0 0 14px rgba(54,186,255,.15);
        }

        .jarvis-gesture-dragging {
          position: relative !important;
          z-index: 9998 !important;
          outline: 1px solid rgba(72,255,207,.85) !important;
          box-shadow: 0 0 22px rgba(54,186,255,.28) !important;
          cursor: grabbing !important;
        }

        @keyframes jarvisReticleSpin {
          to { transform: rotate(360deg); }
        }

        @media (prefers-reduced-motion: reduce) {
          .jarvis-reticle-inner { animation: none; }
        }
      `;

      document.head.appendChild(style);
    }

    reticle = document.getElementById("jarvisGestureReticle");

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

    statusElement = document.getElementById("jarvisGestureStatus");

    if (!statusElement) {
      statusElement = document.createElement("div");
      statusElement.id = "jarvisGestureStatus";
      document.body.appendChild(statusElement);
    }
  }

  function updateReticle(x, y, timestamp) {
    if (!reticle) return;

    const now = Number.isFinite(timestamp)
      ? timestamp
      : performance.now();

    if (!pointerInitialised) {
      currentX = x;
      currentY = y;
      pointerInitialised = true;
    } else {
      const elapsed = Math.max(
        8,
        now - (lastPointerTime || now)
      );

      const rawSpeed = Math.hypot(
        x - lastRawX,
        y - lastRawY
      ) / elapsed * 1000;

      const speedRatio = clamp(
        rawSpeed / CONFIG.pointerSpeedForMaxSmoothing,
        0,
        1
      );

      const smoothing =
        CONFIG.pointerSmoothingMin +
        speedRatio * (
          CONFIG.pointerSmoothingMax -
          CONFIG.pointerSmoothingMin
        );

      let deltaX = x - currentX;
      let deltaY = y - currentY;

      if (Math.abs(deltaX) < CONFIG.pointerDeadZone) {
        deltaX = 0;
      }

      if (Math.abs(deltaY) < CONFIG.pointerDeadZone) {
        deltaY = 0;
      }

      currentX += deltaX * smoothing;
      currentY += deltaY * smoothing;
    }

    lastRawX = x;
    lastRawY = y;
    lastPointerTime = now;

    reticle.style.left = currentX + "px";
    reticle.style.top = currentY + "px";
    reticle.style.display = "block";
  }


  // ============================================
  // 5. HIDDEN CAMERA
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


  // ============================================
  // 6. INITIALISE MEDIAPIPE
  // ============================================

  async function loadDetector() {
    setStatus("LOADING HAND TRACKING ENGINE");

    const {
      FilesetResolver,
      HandLandmarker
    } = await import(CONFIG.bundlePath);

    const visionFiles = await FilesetResolver.forVisionTasks(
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
      detector = await HandLandmarker.createFromOptions(
        visionFiles,
        options
      );
    } catch (gpuError) {
      console.warn(
        "GPU initialisation failed. Trying CPU instead.",
        gpuError
      );

      options.baseOptions.delegate = "CPU";

      detector = await HandLandmarker.createFromOptions(
        visionFiles,
        options
      );
    }
  }


  // ============================================
  // 7. CAMERA START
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

      const stream = await navigator.mediaDevices.getUserMedia({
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
      previousFrameTime = 0;
      lastDetectionTimestamp = 0;
      pointerInitialised = false;

      setStatus("ACTIVE · SHOW YOUR HAND");
      scheduleTrackingFrame();

    } catch (error) {
      if (thisStart !== startSequence) return;

      console.error("JARVIS gesture start error:", error);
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
  // 8. HAND GEOMETRY AND CLASSIFICATION
  // ============================================

  function distance(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function isFingerExtended(points, tip, joint) {
    const wrist = points[0];
    const tipDistance = distance(points[tip], wrist);
    const jointDistance = distance(points[joint], wrist);
    return tipDistance > jointDistance * 1.12;
  }

  function classifyHand(points) {
    const index = isFingerExtended(points, 8, 6);
    const middle = isFingerExtended(points, 12, 10);
    const ring = isFingerExtended(points, 16, 14);
    const pinky = isFingerExtended(points, 20, 18);

    const palmScale = Math.max(
      distance(points[0], points[9]),
      0.001
    );

    const pinchDistance =
      distance(points[4], points[8]) / palmScale;

    // Separate pinch-start and pinch-release thresholds reduce jitter.
    const pinched = isPinching
      ? pinchDistance < CONFIG.pinchRelease
      : pinchDistance < CONFIG.pinchStart;

    if (pinched) return "PINCH";

    if (index && middle && !ring && !pinky) {
      return "SCROLL";
    }

    if (index && middle && ring && pinky) {
      return "OPEN_HAND";
    }

    if (index && !middle && !ring && !pinky) {
      return "POINT";
    }

    return "IDLE";
  }


  // ============================================
  // 9. POINTER POSITION
  // ============================================

  function getPointerPosition(points, type) {
    let point;

    if (type === "PINCH") {
      // The midpoint between thumb and index is a more natural
      // target while pinching than the index fingertip alone.
      point = {
        x: (points[4].x + points[8].x) / 2,
        y: (points[4].y + points[8].y) / 2
      };
    } else if (type === "POINT") {
      point = points[8];
    } else {
      const palmPoints = [
        points[0],
        points[5],
        points[9],
        points[13],
        points[17]
      ];

      point = {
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

    // Mirror the front camera and keep the pointer a little inside
    // the screen edge, where it is easier to control accurately.
    const margin = CONFIG.screenMargin;

    const x = (
      margin + (1 - 2 * margin) * (1 - point.x)
    ) * window.innerWidth;

    const y = (
      margin + (1 - 2 * margin) * point.y
    ) * window.innerHeight;

    return {
      x: clamp(x, 5, window.innerWidth - 5),
      y: clamp(y, 5, window.innerHeight - 5)
    };
  }


  // ============================================
  // 10. ELEMENT TARGETING AND DRAGGING
  // ============================================

  function getElementAt(x, y) {
    const element = document.elementFromPoint(x, y);
    if (!element) return null;

    if (
      element.id === "jarvisGestureReticle" ||
      element.id === "jarvisGestureStatus" ||
      element.closest("#jarvisGestureReticle, #jarvisGestureStatus")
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

    // Note cards take priority over the larger Notes panel.
    const noteCard = element.closest(".note-card");
    if (noteCard) return noteCard;

    // Any non-button area inside a dashboard panel can move it.
    const panel = element.closest(".panel");
    if (panel) return panel;

    return element.closest("[data-gesture-draggable='true']");
  }

  function getSavedDragPosition(element) {
    const saved = dragPositions.get(element);
    if (saved) return saved;

    // Respect an existing CSS translate if one is already present.
    const computed = getComputedStyle(element).translate;

    if (computed && computed !== "none") {
      const values = computed.match(/-?\d*\.?\d+px/g) || [];

      return {
        x: values[0] ? parseFloat(values[0]) : 0,
        y: values[1] ? parseFloat(values[1]) : 0
      };
    }

    return { x: 0, y: 0 };
  }

  function startPinch(x, y) {
    isPinching = true;
    pinchStartX = x;
    pinchStartY = y;

    const element = getElementAt(x, y);
    const clickable = getClickableElement(element);

    // A real control always wins over dragging the panel behind it.
    dragTarget = clickable
      ? null
      : getDraggableElement(element);

    pinchTarget = clickable;

    dragStartX = x;
    dragStartY = y;
    dragging = false;
    dragStartRect = null;
    dragOrigin = { x: 0, y: 0 };

    if (dragTarget) {
      dragStartRect = dragTarget.getBoundingClientRect();
      dragOrigin = getSavedDragPosition(dragTarget);
    }

    if (reticle) reticle.classList.add("pinching");

    if (pinchTarget) {
      setStatus("TARGET ACQUIRED · RELEASE TO SELECT");
    } else if (dragTarget) {
      setStatus("PANEL GRABBED · MOVE TO REPOSITION");
    } else {
      setStatus("PINCH DETECTED");
    }
  }

  function updatePinch(x, y) {
    if (!isPinching || !dragTarget || !dragStartRect) return;

    const dx = x - dragStartX;
    const dy = y - dragStartY;
    const movement = Math.hypot(dx, dy);

    if (!dragging && movement <= CONFIG.dragThreshold) return;

    dragging = true;
    dragTarget.classList.add("jarvis-gesture-dragging");

    // Keep a visible portion of the panel/card on-screen so it can
    // always be recovered if it is moved near an edge.
    const rect = dragStartRect;
    const margin = CONFIG.dragVisibleMargin;

    const minDx = margin - rect.right;
    const maxDx = window.innerWidth - margin - rect.left;
    const minDy = margin - rect.bottom;
    const maxDy = window.innerHeight - margin - rect.top;

    const boundedDx = minDx <= maxDx
      ? clamp(dx, minDx, maxDx)
      : 0;

    const boundedDy = minDy <= maxDy
      ? clamp(dy, minDy, maxDy)
      : 0;

    const nextX = dragOrigin.x + boundedDx;
    const nextY = dragOrigin.y + boundedDy;

    dragPositions.set(dragTarget, {
      x: nextX,
      y: nextY
    });

    // CSS translate moves the panel without overwriting its existing
    // transform rules (for example, note-card focus styling).
    dragTarget.style.translate = `${nextX}px ${nextY}px`;

    setStatus(
      dragTarget.classList.contains("panel")
        ? "MOVING PANEL"
        : "MOVING NOTE"
    );
  }

  function clearDragHighlight() {
    if (dragTarget) {
      dragTarget.classList.remove("jarvis-gesture-dragging");
    }
  }

  function releasePinch(x, y) {
    if (!isPinching) return;

    const movement = Math.hypot(
      x - pinchStartX,
      y - pinchStartY
    );

    if (dragTarget && dragging) {
      setStatus("POSITION SET");

    } else if (
      pinchTarget &&
      movement < 40 &&
      !pinchTarget.disabled
    ) {
      pinchTarget.click();
      setStatus("TARGET SELECTED");

    } else {
      setStatus("ACTIVE");
    }

    clearDragHighlight();

    isPinching = false;
    dragging = false;
    dragTarget = null;
    pinchTarget = null;
    dragStartRect = null;

    if (reticle) reticle.classList.remove("pinching");
  }

  function cancelPinch() {
    clearDragHighlight();

    isPinching = false;
    dragging = false;
    dragTarget = null;
    pinchTarget = null;
    dragStartRect = null;

    if (reticle) reticle.classList.remove("pinching");
  }


  // ============================================
  // 11. SCROLL TARGETING AND TWO-FINGER SCROLL
  // ============================================

  function getScrollTarget(x, y) {
    let element = getElementAt(x, y);

    while (element && element !== document.body) {
      const style = getComputedStyle(element);

      const isScrollable =
        /(auto|scroll)/.test(style.overflowY) &&
        element.scrollHeight > element.clientHeight + 2;

      if (isScrollable) return element;

      element = element.parentElement;
    }

    return window;
  }

  function resetScroll() {
    previousScroll = null;
    flickStart = null;
    scrollTarget = null;
    scrollLocked = false;
  }

  function scrollContent(x, y) {
    const now = performance.now();

    if (!previousScroll) {
      previousScroll = { x, y, time: now };
      flickStart = { x, time: now };
      scrollTarget = getScrollTarget(x, y);

      setStatus("SCROLLING · SIDEWAYS FLICK TO STOP");
      return;
    }

    if (!flickStart) {
      flickStart = { x, time: now };
    }

    const flickDx = x - flickStart.x;
    const flickTime = now - flickStart.time;

    if (
      Math.abs(flickDx) > CONFIG.flickDistance &&
      flickTime < CONFIG.flickDuration
    ) {
      resetScroll();
      scrollLocked = true;
      setStatus("SCROLL STOPPED");
      return;
    }

    if (flickTime >= CONFIG.flickDuration) {
      flickStart = { x, time: now };
    }

    const dy = y - previousScroll.y;
    const scrollAmount = -dy * CONFIG.scrollSensitivity;

    if (scrollTarget === window || !scrollTarget) {
      window.scrollBy({
        top: scrollAmount,
        behavior: "auto"
      });
    } else {
      scrollTarget.scrollTop += scrollAmount;
    }

    previousScroll = { x, y, time: now };
  }


  // ============================================
  // 12. PROCESS DETECTED HANDS
  // ============================================

  function processHands(result, timestamp) {
    const hands = result.landmarks;

    if (!hands || hands.length === 0) {
      if (isPinching) cancelPinch();

      resetScroll();
      pointerInitialised = false;

      if (reticle) reticle.style.display = "none";

      setStatus("ACTIVE · HAND NOT DETECTED");
      return;
    }

    const points = hands[0];
    const gesture = classifyHand(points);
    const position = getPointerPosition(points, gesture);

    if (gesture !== "SCROLL") {
      updateReticle(position.x, position.y, timestamp);
    }

    if (gesture === "PINCH") {
      if (!isPinching) {
        startPinch(position.x, position.y);
      } else {
        updatePinch(position.x, position.y);
      }

      resetScroll();
      return;
    }

    if (isPinching) {
      releasePinch(position.x, position.y);
    }

    if (gesture === "SCROLL") {
      if (!scrollLocked) {
        scrollContent(position.x, position.y);
      }
      return;
    }

    resetScroll();

    if (gesture === "POINT") {
      setStatus("ACTIVE · POINTING");
    } else if (gesture === "OPEN_HAND") {
      setStatus("ACTIVE · HAND CONTROL");
    } else {
      setStatus("ACTIVE · READY");
    }
  }


  // ============================================
  // 13. CAMERA FRAME LOOP
  // ============================================

  function processVideoFrame(timestamp) {
    if (!active || !video || !detector) return;
    if (video.readyState < 2) return;
    if (video.currentTime === previousVideoTime) return;

    if (
      timestamp - previousFrameTime <
      CONFIG.minimumFrameInterval
    ) {
      return;
    }

    previousVideoTime = video.currentTime;
    previousFrameTime = timestamp;

    // MediaPipe requires strictly increasing video timestamps.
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

      processHands(result, detectionTimestamp);

    } catch (error) {
      console.error("Gesture tracking error:", error);
      setStatus("TRACKING ERROR · CHECK CONSOLE");
    }
  }

  function scheduleTrackingFrame() {
    if (!active || !video) return;

    if (typeof video.requestVideoFrameCallback === "function") {
      videoFrameCallbackId =
        video.requestVideoFrameCallback(timestamp => {

          processVideoFrame(timestamp);
          scheduleTrackingFrame();
        });

      return;
    }

    animationFrameId = requestAnimationFrame(timestamp => {
      processVideoFrame(timestamp);
      scheduleTrackingFrame();
    });
  }

  function cancelTrackingFrames() {
    if (
      videoFrameCallbackId !== null &&
      video &&
      typeof video.cancelVideoFrameCallback === "function"
    ) {
      video.cancelVideoFrameCallback(videoFrameCallbackId);
    }

    videoFrameCallbackId = null;

    if (animationFrameId !== null) {
      cancelAnimationFrame(animationFrameId);
    }

    animationFrameId = null;
  }


  // ============================================
  // 14. STOP AND RELEASE CAMERA
  // ============================================

  async function stop() {
    // Invalidate an in-progress start request.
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
        console.warn("Video cleanup issue:", error);
      }

      video = null;
    }

    closeDetector();
    cancelPinch();
    resetScroll();
    pointerInitialised = false;

    if (reticle) {
      reticle.style.display = "none";
      reticle.classList.remove("pinching");
    }

    setStatus("OFF · CAMERA RELEASED");
  }


  // ============================================
  // 15. TOGGLE AND EXTERNAL COMMAND SUPPORT
  // ============================================

  function toggle() {
    if (loading) return;

    if (active) {
      stop();
    } else {
      start();
    }
  }

  window.addEventListener("jarvis:gesture-command", event => {
    const action = event.detail?.action;

    if (action === "start") start();
    if (action === "stop") stop();
    if (action === "toggle") toggle();
  });


  // ============================================
  // 16. PUBLIC MODULE INTERFACE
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
// END OF JARVIS GESTURE CONTROL MODULE 0.2
// ================================================
