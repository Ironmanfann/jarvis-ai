
/*
 * J.A.R.V.I.S.
 * Gesture Control Module 0.1
 *
 * Independent camera and hand-tracking system.
 *
 * Gestures:
 * - One index finger: move targeting reticle
 * - Open hand: move targeting reticle
 * - Thumb + index pinch: select
 * - Pinch and hold: drag designated objects
 * - Two fingers: scroll
 * - Horizontal flick: stop scrolling
 *
 * Two-hand zoom will be added in version 0.2.
 */

const MEDIAPIPE_URL =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/vision_bundle.mjs";

const HAND_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

const SETTINGS = {
  maxHands: 2,
  pinchStart: 0.32,
  pinchRelease: 0.45,
  pointerSmoothness: 0.35,
  scrollSensitivity: 1100,
  flickDistance: 0.16,
  flickTime: 240,
  minimumFrameInterval: 30
};

export function createGestureController() {

  let detector = null;
  let video = null;
  let stream = null;

  let reticle = null;
  let statusElement = null;

  let active = false;
  let loading = false;
  let animationFrame = null;

  let previousVideoTime = -1;
  let previousFrameTime = 0;

  let currentX = window.innerWidth / 2;
  let currentY = window.innerHeight / 2;

  let isPinching = false;
  let pinchStartTime = 0;
  let pinchStartX = 0;
  let pinchStartY = 0;

  let pinchTarget = null;
  let dragTarget = null;
  let dragStartX = 0;
  let dragStartY = 0;

  let previousScroll = null;
  let scrollLocked = false;

  // =====================================
  // STATUS
  // =====================================

  function setStatus(message) {

    if (statusElement) {
      statusElement.textContent = message;
    }

    console.log("[JARVIS Gesture]", message);

    window.dispatchEvent(
      new CustomEvent("jarvis:gesture-status", {
        detail: {
          active,
          message
        }
      })
    );
  }

  // =====================================
  // VISUAL OVERLAY
  // =====================================

  function createOverlay() {

    if (document.getElementById("jarvisGestureStyle")) {
      return;
    }

    const style = document.createElement("style");

    style.id = "jarvisGestureStyle";

    style.textContent = `
      #jarvisGestureReticle {
        position: fixed;
        width: 42px;
        height: 42px;
        left: 50%;
        top: 50%;
        z-index: 99990;
        pointer-events: none;
        display: none;
        transform: translate(-50%, -50%);
        filter: drop-shadow(0 0 8px #36baff);
      }

      #jarvisGestureReticle .reticle-outer {
        position: absolute;
        inset: 0;
        border: 1px solid #72e4ff;
        border-radius: 50%;
      }

      #jarvisGestureReticle .reticle-inner {
        position: absolute;
        inset: 8px;
        border: 1px dashed #36baff;
        border-radius: 50%;
        animation: jarvisReticleSpin 6s linear infinite;
      }

      #jarvisGestureReticle .reticle-dot {
        position: absolute;
        width: 5px;
        height: 5px;
        background: #e8ffff;
        border-radius: 50%;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        box-shadow: 0 0 12px #72e4ff;
      }

      #jarvisGestureReticle.pinching {
        filter: drop-shadow(0 0 16px #48ffcf);
      }

      #jarvisGestureReticle.pinching .reticle-outer {
        border-color: #48ffcf;
        transform: scale(.8);
      }

      #jarvisGestureStatus {
        position: fixed;
        bottom: 15px;
        right: 15px;
        z-index: 99991;
        color: #72e4ff;
        background: rgba(4, 17, 31, .94);
        border: 1px solid rgba(70, 185, 235, .5);
        border-radius: 5px;
        padding: 9px 13px;
        font: 10px Arial, sans-serif;
        letter-spacing: 1px;
        pointer-events: none;
        box-shadow: 0 0 14px rgba(54, 186, 255, .12);
      }

      @keyframes jarvisReticleSpin {
        to { transform: rotate(360deg); }
      }

      @media (prefers-reduced-motion: reduce) {
        #jarvisGestureReticle .reticle-inner {
          animation: none;
        }
      }
    `;

    document.head.appendChild(style);

    reticle = document.createElement("div");
    reticle.id = "jarvisGestureReticle";

    reticle.innerHTML = `
      <div class="reticle-outer"></div>
      <div class="reticle-inner"></div>
      <div class="reticle-dot"></div>
    `;

    document.body.appendChild(reticle);

    statusElement = document.createElement("div");
    statusElement.id = "jarvisGestureStatus";
    statusElement.textContent = "GESTURE CONTROL: OFF";

    document.body.appendChild(statusElement);
  }

  function updateReticle(x, y) {

    if (!reticle) return;

    const alpha = SETTINGS.pointerSmoothness;

    currentX += (x - currentX) * alpha;
    currentY += (y - currentY) * alpha;

    reticle.style.left = currentX + "px";
    reticle.style.top = currentY + "px";
    reticle.style.display = "block";
  }

  // =====================================
  // HIDDEN CAMERA
  // =====================================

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

  // =====================================
  // LOAD MEDIAPIPE
  // =====================================

  async function loadDetector() {

    setStatus("LOADING HAND TRACKING...");

    const { HandLandmarker } =
      await import(MEDIAPIPE_URL);

    const options = {
      baseOptions: {
        modelAssetPath: HAND_MODEL_URL,
        delegate: "GPU"
      },

      runningMode: "VIDEO",
      numHands: SETTINGS.maxHands,

      minHandDetectionConfidence: 0.55,
      minHandPresenceConfidence: 0.55,
      minTrackingConfidence: 0.55
    };

    try {

      detector = await HandLandmarker.createFromOptions(
        options
      );

    } catch (gpuError) {

      console.warn(
        "GPU unavailable. Trying CPU processing.",
        gpuError
      );

      detector = await HandLandmarker.createFromOptions({
        ...options,

        baseOptions: {
          modelAssetPath: HAND_MODEL_URL,
          delegate: "CPU"
        }
      });
    }
  }

  // =====================================
  // CAMERA INITIALISATION
  // =====================================

  async function start() {

    if (active || loading) return;

    loading = true;

    try {

      if (
        !navigator.mediaDevices ||
        !navigator.mediaDevices.getUserMedia
      ) {
        throw new Error(
          "Camera access is unavailable. Use a supported HTTPS browser."
        );
      }

      createOverlay();
      createHiddenVideo();

      await loadDetector();

      setStatus("REQUESTING CAMERA ACCESS...");

      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,

        video: {
          facingMode: "user",
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30, max: 30 }
        }
      });

      video.srcObject = stream;

      await video.play();

      active = true;
      loading = false;

      previousVideoTime = -1;

      setStatus("GESTURE CONTROL: ACTIVE");

      runTrackingLoop();

    } catch (error) {

      console.error(
        "Gesture controller failed:",
        error
      );

      await stop();

      loading = false;

      setStatus("GESTURE CONTROL: ERROR");

      window.dispatchEvent(
        new CustomEvent("jarvis:gesture-error", {
          detail: {
            message: error.message || "Camera initialisation failed."
          }
        })
      );
    }
  }

  // =====================================
  // HAND GEOMETRY
  // =====================================

  function distance(a, b) {

    const dx = a.x - b.x;
    const dy = a.y - b.y;

    return Math.sqrt(dx * dx + dy * dy);
  }

  function isFingerExtended(points, tip, joint) {

    const wrist = points[0];

    return (
      distance(points[tip], wrist) >
      distance(points[joint], wrist) * 1.12
    );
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

    const pinched =
      pinchDistance < SETTINGS.pinchStart;

    const released =
      pinchDistance > SETTINGS.pinchRelease;

    if (pinched) {
      return {
        type: "PINCH",
        pinched: true,
        released: false
      };
    }

    if (index && middle && !ring && !pinky) {
      return {
        type: "SCROLL",
        pinched: false,
        released: true
      };
    }

    if (
      index && middle && ring && pinky
    ) {
      return {
        type: "OPEN_HAND",
        pinched: false,
        released: true
      };
    }

    if (
      index && !middle && !ring && !pinky
    ) {
      return {
        type: "POINT",
        pinched: false,
        released: true
      };
    }

    return {
      type: "IDLE",
      pinched: false,
      released
    };
  }

  // =====================================
  // RETICLE POSITION
  // =====================================

  function getPointerPosition(points, type) {

    let point;

    if (type === "POINT" || type === "PINCH") {

      point = points[8];

    } else {

      // Centre of the palm for whole-hand control.

      const centrePoints = [
        points[0],
        points[5],
        points[9],
        points[13],
        points[17]
      ];

      point = {
        x: centrePoints.reduce(
          (sum, item) => sum + item.x, 0
        ) / centrePoints.length,

        y: centrePoints.reduce(
          (sum, item) => sum + item.y, 0
        ) / centrePoints.length
      };
    }

    // Mirror horizontally for front-camera behaviour.

    const x = (1 - point.x) * window.innerWidth;
    const y = point.y * window.innerHeight;

    return {
      x: Math.max(10, Math.min(window.innerWidth - 10, x)),
      y: Math.max(10, Math.min(window.innerHeight - 10, y))
    };
  }

  // =====================================
  // CLICK AND DRAG
  // =====================================

  function getElementAt(x, y) {

    const element = document.elementFromPoint(x, y);

    if (!element) return null;

    // Ignore our own tracking overlay.

    if (
      element.id === "jarvisGestureReticle" ||
      element.id === "jarvisGestureStatus"
    ) {
      return null;
    }

    return element;
  }

  function getClickableElement(element) {

    if (!element) return null;

    return element.closest(
      "button, a, [role='button'], [data-gesture-click]"
    );
  }

  function startPinch(x, y) {

    isPinching = true;

    pinchStartTime = performance.now();

    pinchStartX = x;
    pinchStartY = y;

    const element = getElementAt(x, y);

    dragTarget = element
      ? element.closest("[data-gesture-draggable='true']")
      : null;

    pinchTarget = getClickableElement(element);

    if (dragTarget) {

      dragStartX = x;
      dragStartY = y;

      setStatus("OBJECT GRABBED");

    } else {

      setStatus("TARGET SELECTED");
    }

    reticle.classList.add("pinching");
  }

  function updatePinch(x, y) {

    if (!isPinching) return;

    if (dragTarget) {

      const dx = x - dragStartX;
      const dy = y - dragStartY;

      dragTarget.style.translate =
        dx + "px " + dy + "px";

      if (
        Math.abs(dx) > 5 ||
        Math.abs(dy) > 5
      ) {
        setStatus("OBJECT MOVING");
      }
    }
  }

  function releasePinch(x, y) {

    if (!isPinching) return;

    const movement = Math.hypot(
      x - pinchStartX,
      y - pinchStartY
    );

    const duration = performance.now() - pinchStartTime;

    if (dragTarget) {

      if (movement > 12) {

        window.dispatchEvent(
          new CustomEvent("jarvis:gesture-drag", {
            detail: {
              element: dragTarget
            }
          })
        );

      }

    } else if (
      pinchTarget &&
      movement < 40 &&
      duration < 1200
    ) {

      // Trigger only genuine interactive elements.

      if (!pinchTarget.disabled) {
        pinchTarget.click();
      }
    }

    isPinching = false;
    pinchTarget = null;
    dragTarget = null;

    if (reticle) {
      reticle.classList.remove("pinching");
    }

    setStatus("GESTURE CONTROL: ACTIVE");
  }

  // =====================================
  // SCROLLING
  // =====================================

  function getScrollTarget(x, y) {

    let element = getElementAt(x, y);

    while (element && element !== document.body) {

      const style = getComputedStyle(element);

      const canScroll =
        /(auto|scroll)/.test(style.overflowY) &&
        element.scrollHeight > element.clientHeight + 2;

      if (canScroll) return element;

      element = element.parentElement;
    }

    return window;
  }

  let scrollTarget = null;

  function scrollContent(y, x) {

    const now = performance.now();

    if (!previousScroll) {

      previousScroll = {
        x,
        y,
        time: now
      };

      scrollTarget = getScrollTarget(x, y);

      setStatus("SCROLLING");
      return;
    }

    const dx = x - previousScroll.x;
    const dy = y - previousScroll.y;
    const elapsed = now - previousScroll.time;

    // A quick sideways flick stops scrolling.

    if (
      Math.abs(dx) > SETTINGS.flickDistance &&
      elapsed < SETTINGS.flickTime
    ) {

      previousScroll = null;
      scrollLocked = true;
      scrollTarget = null;

      setStatus("SCROLL STOPPED");

      return;
    }

    const scrollAmount =
      -dy * SETTINGS.scrollSensitivity;

    if (Math.abs(scrollAmount) > 1) {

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
    }

    previousScroll = {
      x,
      y,
      time: now
    };
  }

  // =====================================
  // GESTURE PROCESSING
  // =====================================

  function processHands(result) {

    const hands = result.landmarks;

    if (!hands || hands.length === 0) {

      if (isPinching) {
        releasePinch(currentX, currentY);
      }

      previousScroll = null;
      scrollTarget = null;
      scrollLocked = false;

      if (reticle) {
        reticle.style.display = "none";
      }

      setStatus("HAND NOT DETECTED");

      return;
    }

    // First hand controls the pointer and scroll.

    const points = hands[0];

    const gesture = classifyHand(points);

    const position = getPointerPosition(
      points,
      gesture.type
    );

    if (gesture.type !== "SCROLL") {
      updateReticle(position.x, position.y);
    }

    if (gesture.type === "PINCH") {

      if (!isPinching) {
        startPinch(position.x, position.y);
      } else {
        updatePinch(position.x, position.y);
      }

      previousScroll = null;
      scrollLocked = false;

      return;
    }

    if (isPinching) {
      releasePinch(position.x, position.y);
    }

    if (gesture.type === "SCROLL") {

      if (!scrollLocked) {
        scrollContent(position.y, position.x);
      }

      return;
    }

    // Reset scrolling when the gesture changes.

    previousScroll = null;
    scrollTarget = null;
    scrollLocked = false;

    if (gesture.type === "POINT") {
      setStatus("POINTER CONTROL");
    } else if (gesture.type === "OPEN_HAND") {
      setStatus("HAND CONTROL");
    } else {
      setStatus("READY");
    }

    // Keep two-hand zoom reserved for 0.2.
    // It will be added without changing the pointer system.
  }

  // =====================================
  // LIVE TRACKING LOOP
  // =====================================

  function runTrackingLoop() {

    if (!active || !video || !detector) return;

    const now = performance.now();

    if (
      video.readyState >= 2 &&
      video.currentTime !== previousVideoTime &&
      now - previousFrameTime >= SETTINGS.minimumFrameInterval
    ) {

      previousVideoTime = video.currentTime;
      previousFrameTime = now;

      try {

        const result = detector.detectForVideo(
          video,
          now
        );

        processHands(result);

      } catch (error) {

        console.error(
          "Hand tracking frame failed:",
          error
        );
      }
    }

    animationFrame =
      requestAnimationFrame(runTrackingLoop);
  }

  // =====================================
  // STOP AND CLEANUP
  // =====================================

  async function stop() {

    active = false;

    if (animationFrame) {
      cancelAnimationFrame(animationFrame);
      animationFrame = null;
    }

    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      stream = null;
    }

    if (video) {
      video.pause();
      video.srcObject = null;
      video.remove();
      video = null;
    }

    if (detector) {

      try {
        detector.close();
      } catch (error) {
        console.warn("Detector cleanup:", error);
      }

      detector = null;
    }

    isPinching = false;
    pinchTarget = null;
    dragTarget = null;

    previousScroll = null;
    scrollTarget = null;

    if (reticle) {
      reticle.style.display = "none";
      reticle.classList.remove("pinching");
    }

    setStatus("GESTURE CONTROL: OFF");
  }

  // =====================================
  // PUBLIC API
  // =====================================

  function toggle() {

    if (active || loading) {
      stop();
    } else {
      start();
    }
  }

  const controller = {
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

  // Allow the rest of JARVIS to communicate
  // with this independent module.

  window.addEventListener(
    "jarvis:gesture-command",
    event => {

      const action = event.detail?.action;

      if (action === "start") start();
      if (action === "stop") stop();
      if (action === "toggle") toggle();
    }
  );

  return controller;
}

// ========================================
// END OF GESTURE CONTROL MODULE
// ========================================
