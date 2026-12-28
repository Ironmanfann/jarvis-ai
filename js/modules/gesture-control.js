
/*
==================================================
J.A.R.V.I.S. — GESTURE CONTROL MODULE
Version 0.1
==================================================

INDEPENDENT MODULE

CONTROLS:

1. Index finger:
   Moves targeting reticle.

2. Open hand:
   Moves targeting reticle using palm centre.

3. Thumb + index pinch:
   Selects interactive elements.

4. Pinch and hold:
   Moves designated draggable objects.

5. Two extended fingers:
   Scrolls vertically.

6. Sideways flick during scrolling:
   Stops scrolling.

7. No hand detected:
   No action.

8. Two-hand zoom:
   Reserved for version 0.2.

CAMERA:
   Hidden preview.
   Local hand tracking.
   Camera shuts down when module stops.

==================================================
*/

// ================================================
// 1. CONFIGURATION
// ================================================

const CONFIG = {

  packageVersion: "1.5.0",

  handModel:
    "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",

  wasmPath:
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm",

  bundlePath:
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/vision_bundle.mjs",

  maximumHands: 2,

  pinchStart: 0.32,

  pinchRelease: 0.45,

  pointerSmoothing: 0.35,

  scrollSensitivity: 1.5,

  flickDistance: 75,

  flickDuration: 450,

  minimumFrameInterval: 35,

  dragThreshold: 12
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

  let animationFrame = null;

  let reticle = null;

  let statusElement = null;

  let previousVideoTime = -1;

  let previousFrameTime = 0;

  let currentX = window.innerWidth / 2;

  let currentY = window.innerHeight / 2;

  let isPinching = false;

  let pinchStartX = 0;

  let pinchStartY = 0;

  let pinchTarget = null;

  let dragTarget = null;

  let dragStartX = 0;

  let dragStartY = 0;

  let dragging = false;

  let previousScroll = null;

  let flickStart = null;

  let scrollTarget = null;

  let scrollLocked = false;

  // ============================================
  // 3. STATUS EVENTS
  // ============================================

  function setStatus(message) {

    if (statusElement) {
      statusElement.textContent =
        "GESTURE CONTROL: " + message;
    }

    console.log("[JARVIS GESTURE]", message);

    window.dispatchEvent(
      new CustomEvent("jarvis:gesture-status", {
        detail: {
          active: active,
          loading: loading,
          message: message
        }
      })
    );
  }


  // ============================================
  // 4. TARGETING RETICLE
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

          filter:
            drop-shadow(0 0 7px #36baff);
        }

        .jarvis-reticle-ring {
          position: absolute;
          inset: 0;

          border: 1px solid #72e4ff;

          border-radius: 50%;

          box-shadow:
            0 0 9px rgba(54,186,255,.5);
        }

        .jarvis-reticle-inner {
          position: absolute;

          inset: 9px;

          border: 1px dashed #36baff;

          border-radius: 50%;

          animation:
            jarvisReticleSpin 6s linear infinite;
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

          background:
            rgba(114,228,255,.55);
        }

        #jarvisGestureReticle.pinching {
          filter:
            drop-shadow(0 0 15px #48ffcf);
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

          background: rgba(4,17,31,.94);

          border: 1px solid rgba(70,185,235,.5);

          border-radius: 5px;

          padding: 10px 14px;

          font: 10px Arial, sans-serif;

          letter-spacing: 1px;

          pointer-events: none;

          box-shadow:
            0 0 14px rgba(54,186,255,.15);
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


  function updateReticle(x, y) {

    if (!reticle) return;

    const smooth = CONFIG.pointerSmoothing;

    currentX += (x - currentX) * smooth;

    currentY += (y - currentY) * smooth;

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

    const visionFiles = await
      FilesetResolver.forVisionTasks(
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

      detector = await
        HandLandmarker.createFromOptions(
          visionFiles,
          options
        );

    } catch (gpuError) {

      console.warn(
        "GPU initialisation failed. Trying CPU.",
        gpuError
      );

      options.baseOptions.delegate = "CPU";

      detector = await
        HandLandmarker.createFromOptions(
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

    loading = true;

    createOverlay();

    try {

      if (
        !navigator.mediaDevices ||
        !navigator.mediaDevices.getUserMedia
      ) {

        throw new Error(
          "Camera unavailable. Open JARVIS through its HTTPS website."
        );
      }

      await loadDetector();

      setStatus("REQUESTING CAMERA PERMISSION");

      cameraStream =
        await navigator.mediaDevices.getUserMedia({

          audio: false,

          video: {
            facingMode: "user",

            width: {
              ideal: 640
            },

            height: {
              ideal: 480
            },

            frameRate: {
              ideal: 30,
              max: 30
            }
          }
        });

      video = document.createElement("video");

      video.autoplay = true;

      video.muted = true;

      video.playsInline = true;

      video.setAttribute("aria-hidden", "true");

      video.style.cssText = `
        position: fixed;
        width: 640px;
        height: 480px;
        left: -2000px;
        top: 0;
        opacity: 0;
        pointer-events: none;
      `;

      document.body.appendChild(video);

      video.srcObject = cameraStream;

      await video.play();

      active = true;

      loading = false;

      previousVideoTime = -1;

      previousFrameTime = 0;

      setStatus("ACTIVE");

      runTrackingLoop();

    } catch (error) {

      console.error(
        "JARVIS camera error:",
        error
      );

      await stop();

      loading = false;

      setStatus("ERROR");

      window.dispatchEvent(
        new CustomEvent("jarvis:gesture-error", {

          detail: {
            message: error.message ||
              "Gesture initialisation failed."
          }
        })
      );
    }
  }


  // ============================================
  // 8. HAND GEOMETRY
  // ============================================

  function distance(a, b) {

    const dx = a.x - b.x;

    const dy = a.y - b.y;

    return Math.sqrt(dx * dx + dy * dy);
  }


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


  // ============================================
  // 9. GESTURE RECOGNITION
  // ============================================

  function classifyHand(points) {

    const index = isFingerExtended(
      points, 8, 6
    );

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

    // Pinch hysteresis prevents jitter.

    const pinched = isPinching
      ? pinchDistance < CONFIG.pinchRelease
      : pinchDistance < CONFIG.pinchStart;

    if (pinched) {
      return "PINCH";
    }

    // Exactly two raised fingers.
    if (
      index &&
      middle &&
      !ring &&
      !pinky
    ) {
      return "SCROLL";
    }

    // Whole open hand.
    if (
      index &&
      middle &&
      ring &&
      pinky
    ) {
      return "OPEN_HAND";
    }

    // Single pointing index finger.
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


  // ============================================
  // 10. POINTER POSITION
  // ============================================

  function getPointerPosition(points, type) {

    let point;

    if (
      type === "POINT" ||
      type === "PINCH"
    ) {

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

    // Mirror the front camera for intuitive control.

    const x =
      (1 - point.x) * window.innerWidth;

    const y =
      point.y * window.innerHeight;

    return {

      x: Math.max(
        5,
        Math.min(window.innerWidth - 5, x)
      ),

      y: Math.max(
        5,
        Math.min(window.innerHeight - 5, y)
      )
    };
  }


  // ============================================
  // 11. POINTER TARGETING
  // ============================================

  function getElementAt(x, y) {

    const element =
      document.elementFromPoint(x, y);

    if (!element) return null;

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


  // ============================================
  // 12. PINCH AND SELECT
  // ============================================

  function startPinch(x, y) {

    isPinching = true;

    pinchStartX = x;

    pinchStartY = y;

    const element = getElementAt(x, y);

    const clickable =
      getClickableElement(element);

    // Buttons take priority over dragging.

    dragTarget = clickable
      ? null
      : element
        ? element.closest(
            "[data-gesture-draggable='true']"
          )
        : null;

    pinchTarget = clickable;

    dragStartX = x;

    dragStartY = y;

    dragging = false;

    if (reticle) {
      reticle.classList.add("pinching");
    }

    setStatus("TARGET ACQUIRED");
  }


  function updatePinch(x, y) {

    if (!isPinching) return;

    if (!dragTarget) return;

    const dx = x - dragStartX;

    const dy = y - dragStartY;

    const movement = Math.hypot(dx, dy);

    if (movement > CONFIG.dragThreshold) {

      dragging = true;

      dragTarget.style.transform =
        `translate(${dx}px, ${dy}px)`;

      setStatus("OBJECT GRABBED");
    }
  }


  function releasePinch(x, y) {

    if (!isPinching) return;

    const movement = Math.hypot(
      x - pinchStartX,
      y - pinchStartY
    );

    if (dragTarget && dragging) {

      window.dispatchEvent(
        new CustomEvent("jarvis:gesture-drag", {

          detail: {
            element: dragTarget
          }
        })
      );

    } else if (
      pinchTarget &&
      movement < 40 &&
      !pinchTarget.disabled
    ) {

      // Select only an actual interactive element.

      pinchTarget.click();
    }

    isPinching = false;

    dragging = false;

    dragTarget = null;

    pinchTarget = null;

    if (reticle) {
      reticle.classList.remove("pinching");
    }

    setStatus("ACTIVE");
  }


  // Cancel a pinch if the hand disappears.
  // Losing tracking must not accidentally click.

  function cancelPinch() {

    isPinching = false;

    dragging = false;

    dragTarget = null;

    pinchTarget = null;

    if (reticle) {
      reticle.classList.remove("pinching");
    }
  }


  // ============================================
  // 13. FIND SCROLLABLE CONTENT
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


  // ============================================
  // 14. TWO-FINGER SCROLL
  // ============================================

  function scrollContent(x, y) {

    const now = performance.now();

    // Beginning of scrolling.

    if (!previousScroll) {

      previousScroll = {
        x,
        y,
        time: now
      };

      flickStart = {
        x,
        time: now
      };

      scrollTarget = getScrollTarget(x, y);

      setStatus("SCROLLING");

      return;
    }

    // Sideways flick detection.

    const flickDx = x - flickStart.x;

    const flickTime = now - flickStart.time;

    if (
      Math.abs(flickDx) > CONFIG.flickDistance &&
      flickTime < CONFIG.flickDuration
    ) {

      previousScroll = null;

      flickStart = null;

      scrollTarget = null;

      scrollLocked = true;

      setStatus("SCROLL STOPPED");

      return;
    }

    // Refresh flick detection window.

    if (flickTime >= CONFIG.flickDuration) {

      flickStart = {
        x,
        time: now
      };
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

    previousScroll = {
      x,
      y,
      time: now
    };
  }


  // ============================================
  // 15. PROCESS DETECTED HANDS
  // ============================================

  function processHands(result) {

    const hands = result.landmarks;

    if (!hands || hands.length === 0) {

      // Cancel actions if tracking is lost.

      if (isPinching) {
        cancelPinch();
      }

      previousScroll = null;

      flickStart = null;

      scrollTarget = null;

      scrollLocked = false;

      if (reticle) {
        reticle.style.display = "none";
      }

      setStatus("HAND NOT DETECTED");

      return;
    }

    const points = hands[0];

    const gesture = classifyHand(points);

    const position = getPointerPosition(
      points,
      gesture
    );

    // Show pointer except during scrolling.

    if (gesture !== "SCROLL") {

      updateReticle(
        position.x,
        position.y
      );
    }

    // PINCH

    if (gesture === "PINCH") {

      if (!isPinching) {

        startPinch(
          position.x,
          position.y
        );

      } else {

        updatePinch(
          position.x,
          position.y
        );
      }

      previousScroll = null;

      flickStart = null;

      scrollLocked = false;

      return;
    }

    // Release a previous pinch.

    if (isPinching) {

      releasePinch(
        position.x,
        position.y
      );
    }

    // SCROLL

    if (gesture === "SCROLL") {

      if (!scrollLocked) {

        scrollContent(
          position.x,
          position.y
        );
      }

      return;
    }

    // Reset scroll state after changing gesture.

    previousScroll = null;

    flickStart = null;

    scrollTarget = null;

    scrollLocked = false;

    if (gesture === "POINT") {

      setStatus("POINTING");

    } else if (gesture === "OPEN_HAND") {

      setStatus("HAND CONTROL");

    } else {

      setStatus("READY");
    }

    // Two-hand zoom will be implemented in 0.2.
  }


  // ============================================
  // 16. CAMERA TRACKING LOOP
  // ============================================

  function trackingLoop() {

    if (!active || !video || !detector) {
      return;
    }

    const now = performance.now();

    if (
      video.readyState >= 2 &&
      video.currentTime !== previousVideoTime &&
      now - previousFrameTime >=
        CONFIG.minimumFrameInterval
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
          "Gesture tracking error:",
          error
        );

        setStatus("TRACKING ERROR");
      }
    }

    animationFrame =
      requestAnimationFrame(trackingLoop);
  }


  // ============================================
  // 17. STOP AND RELEASE CAMERA
  // ============================================

  async function stop() {

    active = false;

    if (animationFrame) {

      cancelAnimationFrame(animationFrame);

      animationFrame = null;
    }

    if (cameraStream) {

      cameraStream.getTracks().forEach(track => {
        track.stop();
      });

      cameraStream = null;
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

        console.warn(
          "Detector cleanup error:",
          error
        );
      }

      detector = null;
    }

    cancelPinch();

    previousScroll = null;

    flickStart = null;

    scrollTarget = null;

    scrollLocked = false;

    if (reticle) {

      reticle.style.display = "none";

      reticle.classList.remove("pinching");
    }

    setStatus("OFF");
  }


  // ============================================
  // 18. TOGGLE CONTROL
  // ============================================

  function toggle() {

    if (loading) return;

    if (active) {

      stop();

    } else {

      start();
    }
  }


  // ============================================
  // 19. EXTERNAL COMMAND SUPPORT
  // ============================================

  window.addEventListener(
    "jarvis:gesture-command",
    event => {

      const action = event.detail?.action;

      if (action === "start") {
        start();
      }

      if (action === "stop") {
        stop();
      }

      if (action === "toggle") {
        toggle();
      }
    }
  );


  // ============================================
  // 20. PUBLIC MODULE INTERFACE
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
// END OF JARVIS GESTURE CONTROL
// ================================================
