const MIN_ZOOM = 1;
const MAX_ZOOM = 6;
const DOUBLE_TAP_ZOOM = 2.5;
const ZOOM_STEP_RATIO = 1.35;

const DESKTOP_PAD_X = 28;
const DESKTOP_PAD_TOP = 74;
const DESKTOP_PAD_BOTTOM = 88;

const MOBILE_PAD_X = 12;
const MOBILE_PAD_TOP = 60;
const MOBILE_PAD_BOTTOM = 78;

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

function getDistance(p1, p2) {
  return Math.hypot(p2.x - p1.x, p2.y - p1.y);
}

function getMidpoint(p1, p2) {
  return { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
}

/**
 * Smooth GPU-composited photo viewer supporting:
 * - Cursor-centered wheel zoom (plus trackpad pinch)
 * - Two-finger touch pinch-to-zoom around midpoint
 * - Smooth drag-to-pan with rotation-aware boundary clamping
 * - Double-tap / double-click toggle between Fit (1x) and Detail (2.5x)
 * - Non-destructive 90-degree rotation with automatic viewport refit
 */
export function createViewer({ stageEl, transformEl, imageEl, onZoomChange }) {
  let natW = 0;
  let natH = 0;
  let baseW = 0;
  let baseH = 0;

  let zoom = 1;
  let tx = 0;
  let ty = 0;
  let rotation = 0; // logical degrees (can grow smoothly: 0, 90, 180, 270, 360...)

  const pointers = new Map();
  let panStart = null;
  let pinchStart = null;
  let lastTap = { time: 0, x: 0, y: 0, pointerId: null };
  let interactionTimeoutId = null;

  function isRotatedQuarter() {
    const mod = ((Math.round(rotation) % 360) + 360) % 360;
    return mod === 90 || mod === 270;
  }

  function getStagePadding() {
    const narrow = window.innerWidth <= 640;
    return {
      x: narrow ? MOBILE_PAD_X : DESKTOP_PAD_X,
      top: narrow ? MOBILE_PAD_TOP : DESKTOP_PAD_TOP,
      bottom: narrow ? MOBILE_PAD_BOTTOM : DESKTOP_PAD_BOTTOM,
    };
  }

  function computeFitSize() {
    if (!natW || !natH) {
      baseW = 0;
      baseH = 0;
      return;
    }

    const stageRect = stageEl.getBoundingClientRect();
    const pad = getStagePadding();
    const availW = Math.max(80, stageRect.width - pad.x * 2);
    const availH = Math.max(80, stageRect.height - pad.top - pad.bottom);

    const quarter = isRotatedQuarter();
    const visualW = quarter ? natH : natW;
    const visualH = quarter ? natW : natH;

    const fitScale = Math.min(availW / visualW, availH / visualH);
    baseW = natW * fitScale;
    baseH = natH * fitScale;

    imageEl.style.width = `${baseW}px`;
    imageEl.style.height = `${baseH}px`;
  }

  function clampTranslation(nextX, nextY, nextZoom) {
    if (!baseW || !baseH || nextZoom <= 1.001) {
      return { x: 0, y: 0 };
    }

    const stageRect = stageEl.getBoundingClientRect();
    const quarter = isRotatedQuarter();
    const scaledW = (quarter ? baseH : baseW) * nextZoom;
    const scaledH = (quarter ? baseW : baseH) * nextZoom;

    const maxOffsetX = Math.max(0, (scaledW - stageRect.width) / 2 + 24);
    const maxOffsetY = Math.max(0, (scaledH - stageRect.height) / 2 + 24);

    return {
      x: clamp(nextX, -maxOffsetX, maxOffsetX),
      y: clamp(nextY, -maxOffsetY, maxOffsetY),
    };
  }

  function applyTransform() {
    const clamped = clampTranslation(tx, ty, zoom);
    tx = clamped.x;
    ty = clamped.y;

    transformEl.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${zoom.toFixed(4)}) rotate(${rotation}deg)`;
    stageEl.classList.toggle("is-zoomed", zoom > 1.02);

    if (typeof onZoomChange === "function") {
      onZoomChange(zoom);
    }
  }

  function markInteractingBriefly() {
    stageEl.classList.add("is-interacting");
    if (interactionTimeoutId !== null) {
      window.clearTimeout(interactionTimeoutId);
    }
    interactionTimeoutId = window.setTimeout(() => {
      interactionTimeoutId = null;
      if (pointers.size === 0) {
        stageEl.classList.remove("is-interacting");
      }
    }, 110);
  }

  function zoomAroundPoint(targetZoom, clientX, clientY, immediate = false) {
    const nextZoom = clamp(targetZoom, MIN_ZOOM, MAX_ZOOM);
    if (nextZoom <= 1.001) {
      zoom = 1;
      tx = 0;
      ty = 0;
      if (immediate) markInteractingBriefly();
      applyTransform();
      return;
    }

    const stageRect = stageEl.getBoundingClientRect();
    const centerX = stageRect.left + stageRect.width / 2;
    const centerY = stageRect.top + stageRect.height / 2;

    const dx = clientX - centerX;
    const dy = clientY - centerY;
    const ratio = nextZoom / zoom;

    tx = dx - (dx - tx) * ratio;
    ty = dy - (dy - ty) * ratio;
    zoom = nextZoom;

    if (immediate) markInteractingBriefly();
    applyTransform();
  }

  function toggleDoubleTapZoom(clientX, clientY) {
    stageEl.classList.remove("is-interacting");
    if (zoom > 1.08) {
      reset();
    } else {
      zoomAroundPoint(DOUBLE_TAP_ZOOM, clientX, clientY, false);
    }
  }

  function setImageDimensions(width, height, initialRotation = 0) {
    natW = width;
    natH = height;
    rotation = initialRotation;
    zoom = 1;
    tx = 0;
    ty = 0;

    stageEl.classList.add("is-interacting");
    computeFitSize();
    applyTransform();
    requestAnimationFrame(() => {
      stageEl.classList.remove("is-interacting");
    });
  }

  function clear() {
    natW = 0;
    natH = 0;
    baseW = 0;
    baseH = 0;
    zoom = 1;
    tx = 0;
    ty = 0;
    rotation = 0;
    pointers.clear();
    panStart = null;
    pinchStart = null;
    stageEl.classList.remove("is-interacting", "is-zoomed", "is-panning");
    transformEl.style.transform = "";
  }

  function reset() {
    zoom = 1;
    tx = 0;
    ty = 0;
    stageEl.classList.remove("is-interacting");
    applyTransform();
  }

  function zoomIn() {
    const rect = stageEl.getBoundingClientRect();
    zoomAroundPoint(
      zoom * ZOOM_STEP_RATIO,
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
      false
    );
  }

  function zoomOut() {
    const rect = stageEl.getBoundingClientRect();
    zoomAroundPoint(
      zoom / ZOOM_STEP_RATIO,
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
      false
    );
  }

  function rotateBy(deltaDegrees = 90) {
    rotation += deltaDegrees;
    zoom = 1;
    tx = 0;
    ty = 0;
    stageEl.classList.remove("is-interacting");
    computeFitSize();
    applyTransform();
    return ((rotation % 360) + 360) % 360;
  }

  function setRotation(targetDegrees) {
    const normalizedCurrent = ((rotation % 360) + 360) % 360;
    const normalizedTarget = ((targetDegrees % 360) + 360) % 360;
    if (normalizedCurrent === normalizedTarget) return;

    let diff = normalizedTarget - normalizedCurrent;
    if (diff < 0) diff += 360;
    rotation += diff;
    zoom = 1;
    tx = 0;
    ty = 0;
    computeFitSize();
    applyTransform();
  }

  function handleResize() {
    if (!natW || !natH) return;
    stageEl.classList.add("is-interacting");
    computeFitSize();
    applyTransform();
    if (interactionTimeoutId !== null) {
      window.clearTimeout(interactionTimeoutId);
    }
    interactionTimeoutId = window.setTimeout(() => {
      interactionTimeoutId = null;
      stageEl.classList.remove("is-interacting");
    }, 60);
  }

  function handleWheel(event) {
    if (!natW) return;
    event.preventDefault();

    // Smooth exponential zoom for mouse wheels & trackpad pinch.
    const sensitivity = event.ctrlKey ? 0.01 : 0.0022;
    const factor = Math.exp(-event.deltaY * sensitivity);
    zoomAroundPoint(zoom * factor, event.clientX, event.clientY, true);
  }

  function handlePointerDown(event) {
    if (!natW) return;
    if (event.button !== 0 && event.pointerType === "mouse") return;

    stageEl.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    });

    if (pointers.size === 1) {
      panStart = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originTx: tx,
        originTy: ty,
      };
      pinchStart = null;
      if (zoom > 1.02) {
        stageEl.classList.add("is-interacting", "is-panning");
      }
    } else if (pointers.size === 2) {
      const [p1, p2] = Array.from(pointers.values());
      const mid = getMidpoint(p1, p2);
      const rect = stageEl.getBoundingClientRect();
      pinchStart = {
        distance: Math.max(10, getDistance(p1, p2)),
        startZoom: zoom,
        startTx: tx,
        startTy: ty,
        midOffsetX: mid.x - (rect.left + rect.width / 2),
        midOffsetY: mid.y - (rect.top + rect.height / 2),
      };
      panStart = null;
      stageEl.classList.add("is-interacting");
      stageEl.classList.remove("is-panning");
    }
  }

  function handlePointerMove(event) {
    const entry = pointers.get(event.pointerId);
    if (!entry) return;

    entry.x = event.clientX;
    entry.y = event.clientY;
    if (Math.hypot(entry.x - entry.startX, entry.y - entry.startY) > 6) {
      entry.moved = true;
    }

    if (pointers.size === 2 && pinchStart) {
      const [p1, p2] = Array.from(pointers.values());
      const dist = Math.max(10, getDistance(p1, p2));
      const mid = getMidpoint(p1, p2);
      const rect = stageEl.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;

      const scaleFactor = dist / pinchStart.distance;
      const nextZoom = clamp(pinchStart.startZoom * scaleFactor, MIN_ZOOM, MAX_ZOOM);
      const zoomRatio = nextZoom / pinchStart.startZoom;

      const curOffsetX = mid.x - centerX;
      const curOffsetY = mid.y - centerY;

      zoom = nextZoom;
      tx = curOffsetX - (pinchStart.midOffsetX - pinchStart.startTx) * zoomRatio;
      ty = curOffsetY - (pinchStart.midOffsetY - pinchStart.startTy) * zoomRatio;

      applyTransform();
      return;
    }

    if (pointers.size === 1 && panStart && zoom > 1.02) {
      tx = panStart.originTx + (event.clientX - panStart.startX);
      ty = panStart.originTy + (event.clientY - panStart.startY);
      applyTransform();
    }
  }

  function handlePointerUpOrCancel(event) {
    const entry = pointers.get(event.pointerId);
    if (!entry) return;

    const wasSingleQuickTap =
      event.type === "pointerup" &&
      pointers.size === 1 &&
      !pinchStart &&
      !entry.moved &&
      event.pointerType === "touch";

    pointers.delete(event.pointerId);
    stageEl.classList.remove("is-panning");

    if (pointers.size === 1) {
      const [remainingId, remainingPt] = Array.from(pointers.entries())[0];
      panStart = {
        pointerId: remainingId,
        startX: remainingPt.x,
        startY: remainingPt.y,
        originTx: tx,
        originTy: ty,
      };
      pinchStart = null;
    } else if (pointers.size === 0) {
      panStart = null;
      pinchStart = null;
      stageEl.classList.remove("is-interacting");
    }

    if (wasSingleQuickTap) {
      const now = Date.now();
      const dt = now - lastTap.time;
      const dist = Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y);
      if (dt > 0 && dt < 300 && dist < 32) {
        lastTap = { time: 0, x: 0, y: 0, pointerId: null };
        toggleDoubleTapZoom(event.clientX, event.clientY);
      } else {
        lastTap = {
          time: now,
          x: event.clientX,
          y: event.clientY,
          pointerId: event.pointerId,
        };
      }
    }
  }

  function handleDoubleClick(event) {
    if (!natW) return;
    toggleDoubleTapZoom(event.clientX, event.clientY);
  }

  stageEl.addEventListener("wheel", handleWheel, { passive: false });
  stageEl.addEventListener("pointerdown", handlePointerDown);
  stageEl.addEventListener("pointermove", handlePointerMove);
  stageEl.addEventListener("pointerup", handlePointerUpOrCancel);
  stageEl.addEventListener("pointercancel", handlePointerUpOrCancel);
  stageEl.addEventListener("dblclick", handleDoubleClick);

  let resizeObserver = null;
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(stageEl);
  }
  window.addEventListener("resize", handleResize);

  function destroy() {
    if (interactionTimeoutId !== null) {
      window.clearTimeout(interactionTimeoutId);
    }
    stageEl.removeEventListener("wheel", handleWheel);
    stageEl.removeEventListener("pointerdown", handlePointerDown);
    stageEl.removeEventListener("pointermove", handlePointerMove);
    stageEl.removeEventListener("pointerup", handlePointerUpOrCancel);
    stageEl.removeEventListener("pointercancel", handlePointerUpOrCancel);
    stageEl.removeEventListener("dblclick", handleDoubleClick);
    if (resizeObserver) resizeObserver.disconnect();
    window.removeEventListener("resize", handleResize);
  }

  return {
    setImageDimensions,
    clear,
    reset,
    zoomIn,
    zoomOut,
    rotateBy,
    setRotation,
    resize: handleResize,
    getZoom: () => zoom,
    destroy,
  };
}
