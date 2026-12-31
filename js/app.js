import {
  TTL_MS,
  StorageError,
  deletePlan,
  getPlan,
  getStoragePersistenceStatus,
  isIndexedDBSupported,
  requestStoragePersistence,
  savePlan,
  updatePlanRotation,
} from "./storage.js";
import {
  createExpiryMonitor,
  formatExactTime,
  formatRemaining,
  isExpired,
} from "./expiry.js";
import {
  ImageProcessError,
  formatBytes,
  formatMimeLabel,
  processImage,
} from "./image.js";
import { createTabSync } from "./sync.js";
import { createViewer } from "./viewer.js";

const RING_CIRCUMFERENCE = 2 * Math.PI * 8; // Matches r="8" in index.html SVG.
const THEME_KEY = "daily-plan-theme";

const $ = (id) => document.getElementById(id);

const els = {
  body: document.body,
  checkingView: $("checkingView"),
  emptyView: $("emptyView"),
  viewerView: $("viewerView"),
  expiredBanner: $("expiredBanner"),
  dismissExpiredBtn: $("dismissExpiredBtn"),
  storageWarning: $("storageWarning"),
  storageWarningText: $("storageWarningText"),
  dropzone: $("dropzone"),
  pasteHint: $("pasteHint"),
  choosePhotoBtn: $("choosePhotoBtn"),
  takePhotoBtn: $("takePhotoBtn"),
  fileInput: $("fileInput"),
  cameraInput: $("cameraInput"),
  expiryPill: $("expiryPill"),
  expiryRingProgress: $("expiryRingProgress"),
  expiryText: $("expiryText"),
  themeToggleBtn: $("themeToggleBtn"),
  infoBtn: $("infoBtn"),
  infoPopover: $("infoPopover"),
  closeInfoBtn: $("closeInfoBtn"),
  infoPlanMeta: $("infoPlanMeta"),
  infoEmptyNote: $("infoEmptyNote"),
  metaUploaded: $("metaUploaded"),
  metaExpires: $("metaExpires"),
  metaDimensions: $("metaDimensions"),
  metaSize: $("metaSize"),
  metaFormat: $("metaFormat"),
  persistRow: $("persistRow"),
  persistStatusLabel: $("persistStatusLabel"),
  protectStorageBtn: $("protectStorageBtn"),
  viewerStage: $("viewerStage"),
  viewerTransform: $("viewerTransform"),
  planImage: $("planImage"),
  exitFullscreenBtn: $("exitFullscreenBtn"),
  zoomOutBtn: $("zoomOutBtn"),
  zoomResetBtn: $("zoomResetBtn"),
  zoomInBtn: $("zoomInBtn"),
  rotateBtn: $("rotateBtn"),
  fullscreenBtn: $("fullscreenBtn"),
  replaceBtn: $("replaceBtn"),
  deleteBtn: $("deleteBtn"),
  deletePopover: $("deletePopover"),
  cancelDeleteBtn: $("cancelDeleteBtn"),
  confirmDeleteBtn: $("confirmDeleteBtn"),
  processingOverlay: $("processingOverlay"),
  processingLabel: $("processingLabel"),
  dragOverlay: $("dragOverlay"),
  dragOverlayText: $("dragOverlayText"),
  toastRegion: $("toastRegion"),
};

let activePlan = null;
let activePlanUrl = null;
let isProcessing = false;
let isFocusMode = false;
let dragCounter = 0;

function revokeActivePlanUrl() {
  if (activePlanUrl) {
    URL.revokeObjectURL(activePlanUrl);
    activePlanUrl = null;
  }
}

// Platform-friendly paste hint
if (/Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)) {
  els.pasteHint.textContent = "⌘V";
}

function showToast(message, tone = "default", duration = 3400) {
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.dataset.tone = tone;
  toast.textContent = message;
  els.toastRegion.appendChild(toast);

  // Keep toast stack clean
  while (els.toastRegion.children.length > 2) {
    els.toastRegion.firstElementChild.remove();
  }

  window.setTimeout(() => {
    toast.classList.add("is-leaving");
    window.setTimeout(() => toast.remove(), 240);
  }, duration);
}

function setProcessing(visible, label = "Optimizing photo…") {
  isProcessing = visible;
  els.processingLabel.textContent = label;
  els.processingOverlay.hidden = !visible;
}

function getEffectiveTheme() {
  const explicit = document.documentElement.getAttribute("data-theme");
  if (explicit === "light" || explicit === "dark") return explicit;
  return window.matchMedia &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function toggleTheme() {
  const next = getEffectiveTheme() === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    // Ignore storage failures for UI preference.
  }
}

function closePopovers() {
  if (!els.deletePopover.hidden) {
    els.deletePopover.hidden = true;
    els.deleteBtn.setAttribute("aria-expanded", "false");
  }
  if (!els.infoPopover.hidden) {
    els.infoPopover.hidden = true;
    els.infoBtn.setAttribute("aria-expanded", "false");
  }
}

function toggleDeletePopover() {
  const willOpen = els.deletePopover.hidden;
  closePopovers();
  if (willOpen) {
    els.deletePopover.hidden = false;
    els.deleteBtn.setAttribute("aria-expanded", "true");
    els.confirmDeleteBtn.focus();
  }
}

async function refreshPersistenceUI() {
  const status = await getStoragePersistenceStatus();
  if (!status.supported) {
    els.persistRow.hidden = true;
    return;
  }
  els.persistRow.hidden = false;
  if (status.persisted) {
    els.persistStatusLabel.textContent = "Storage protection: Protected";
    els.protectStorageBtn.hidden = true;
  } else {
    els.persistStatusLabel.textContent = "Storage protection: Standard";
    els.protectStorageBtn.hidden = false;
  }
}

function updateInfoPopover() {
  if (!activePlan) {
    els.infoPlanMeta.hidden = true;
    els.infoEmptyNote.hidden = false;
    return;
  }

  els.infoEmptyNote.hidden = true;
  els.infoPlanMeta.hidden = false;

  els.metaUploaded.textContent = formatExactTime(activePlan.uploadedAt);
  els.metaExpires.textContent = formatExactTime(activePlan.expiresAt);
  els.metaDimensions.textContent = `${activePlan.width} × ${activePlan.height} px`;

  const savedBytes = Math.max(0, activePlan.originalSize - activePlan.storedSize);
  const savedPct =
    activePlan.originalSize > 0
      ? Math.round((savedBytes / activePlan.originalSize) * 100)
      : 0;

  els.metaSize.textContent =
    savedPct >= 10
      ? `${formatBytes(activePlan.storedSize)} (−${savedPct}%)`
      : formatBytes(activePlan.storedSize);

  els.metaFormat.textContent = formatMimeLabel(activePlan.mimeType);
}

function toggleInfoPopover() {
  const willOpen = els.infoPopover.hidden;
  closePopovers();
  if (willOpen) {
    updateInfoPopover();
    refreshPersistenceUI();
    els.infoPopover.hidden = false;
    els.infoBtn.setAttribute("aria-expanded", "true");
  }
}

function updateCountdownUI(remainingMs) {
  const { label, urgency, progress } = formatRemaining(remainingMs);
  els.expiryText.textContent = label;
  els.expiryPill.dataset.urgency = urgency;
  const offset = RING_CIRCUMFERENCE * (1 - progress);
  els.expiryRingProgress.style.strokeDashoffset = `${offset.toFixed(2)}`;
}

function setFocusMode(enabled, tryNativeFullscreen = true) {
  if (enabled && !activePlan) return;
  isFocusMode = enabled;
  els.body.classList.toggle("is-focus-mode", enabled);
  els.exitFullscreenBtn.hidden = !enabled;
  if (enabled) closePopovers();

  if (tryNativeFullscreen) {
    try {
      if (enabled && !document.fullscreenElement && document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {});
      } else if (!enabled && document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
    } catch {
      // Fall back to CSS focus mode seamlessly.
    }
  }
}

const viewer = createViewer({
  stageEl: els.viewerStage,
  transformEl: els.viewerTransform,
  imageEl: els.planImage,
  onZoomChange(zoom) {
    els.zoomResetBtn.textContent = `${Math.round(zoom * 100)}%`;
    els.zoomOutBtn.disabled = zoom <= 1.02;
    els.zoomInBtn.disabled = zoom >= 5.95;
  },
});

const tabSync = createTabSync(async (message) => {
  if (!message || !message.type) return;

  if (message.type === "PLAN_DELETED") {
    expiryMonitor.stop();
    activePlan = null;
    clearActiveImageElement();
    closePopovers();
    setFocusMode(false, false);
    showEmptyState({ expired: false });
    return;
  }

  if (message.type === "PLAN_EXPIRED") {
    expiryMonitor.stop();
    activePlan = null;
    clearActiveImageElement();
    closePopovers();
    setFocusMode(false, false);
    showEmptyState({ expired: true });
    return;
  }

  if (message.type === "PLAN_ROTATED" && activePlan) {
    try {
      const latest = await getPlan();
      if (!latest || isExpired(latest)) {
        await handleExpire(false);
        return;
      }
      activePlan = latest;
      viewer.setRotation(latest.rotation || 0);
    } catch {
      // Ignore transient sync read error.
    }
    return;
  }

  if (message.type === "PLAN_UPDATED") {
    await hydrateFromStorage({ fromSync: true });
  }
});

const expiryMonitor = createExpiryMonitor({
  onExpire: () => {
    handleExpire(true);
  },
  onTick: (remainingMs) => {
    updateCountdownUI(remainingMs);
  },
});

function clearActiveImageElement() {
  els.planImage.classList.remove("is-loaded");
  els.planImage.removeAttribute("src");
  revokeActivePlanUrl();
  viewer.clear();
}

function showEmptyState({ expired = false, warning = null } = {}) {
  els.body.dataset.state = "empty";
  els.checkingView.hidden = true;
  els.viewerView.hidden = true;
  els.expiryPill.hidden = true;
  els.emptyView.hidden = false;
  els.expiredBanner.hidden = !expired;

  if (warning) {
    els.storageWarningText.textContent = warning;
    els.storageWarning.hidden = false;
  } else {
    els.storageWarning.hidden = true;
  }

  updateInfoPopover();
}

async function renderPlan(record) {
  // Final safety read-time gate before creating any Object URL.
  if (isExpired(record)) {
    await handleExpire(true);
    return;
  }

  const nextUrl = URL.createObjectURL(record.blob);

  // Decode off-DOM for flicker-free visual swap.
  const preloader = new Image();
  preloader.src = nextUrl;
  try {
    if (typeof preloader.decode === "function") {
      await preloader.decode();
    }
  } catch {
    // Still attempt display on the live <img> element.
  }

  // Re-verify expiry after async decode before showing.
  if (isExpired(record)) {
    URL.revokeObjectURL(nextUrl);
    await handleExpire(true);
    return;
  }

  revokeActivePlanUrl();
  activePlanUrl = nextUrl;
  els.planImage.classList.remove("is-loaded");
  els.planImage.src = nextUrl;

  activePlan = record;

  els.body.dataset.state = "active";
  els.checkingView.hidden = true;
  els.emptyView.hidden = true;
  els.expiredBanner.hidden = true;
  els.viewerView.hidden = false;
  els.expiryPill.hidden = false;

  const naturalW = record.width || preloader.naturalWidth || 1000;
  const naturalH = record.height || preloader.naturalHeight || 1000;
  viewer.setImageDimensions(naturalW, naturalH, record.rotation || 0);

  requestAnimationFrame(() => {
    els.planImage.classList.add("is-loaded");
  });

  updateCountdownUI(record.expiresAt - Date.now());
  expiryMonitor.start(record.expiresAt);
  updateInfoPopover();
}

async function handleExpire(shouldBroadcast = true) {
  expiryMonitor.stop();
  const hadVisiblePlan = activePlan !== null;
  activePlan = null;

  els.planImage.classList.remove("is-loaded");
  els.planImage.removeAttribute("src");
  revokeActivePlanUrl();
  viewer.clear();
  closePopovers();
  setFocusMode(false, false);

  try {
    await deletePlan();
  } catch {
    // Even if IndexedDB delete errored, never show expired content.
  }

  showEmptyState({ expired: true });

  if (shouldBroadcast) {
    tabSync.broadcast("PLAN_EXPIRED");
  }
  if (hadVisiblePlan) {
    showToast("24 hours elapsed — plan permanently deleted.", "accent", 4200);
  }
}

async function handleDelete() {
  if (!activePlan) return;

  expiryMonitor.stop();
  activePlan = null;

  els.planImage.classList.remove("is-loaded");
  els.planImage.removeAttribute("src");
  revokeActivePlanUrl();
  viewer.clear();
  closePopovers();
  setFocusMode(false, false);

  try {
    await deletePlan();
    tabSync.broadcast("PLAN_DELETED");
    showEmptyState({ expired: false });
    showToast("Plan permanently deleted from this browser.");
  } catch (error) {
    showEmptyState({
      expired: false,
      warning: error instanceof Error ? error.message : "Could not delete plan.",
    });
    showToast("Could not delete stored plan.", "error");
  }
}

async function handleRotate() {
  if (!activePlan) return;
  if (isExpired(activePlan)) {
    await handleExpire(true);
    return;
  }

  const nextRotation = viewer.rotateBy(90);
  activePlan = { ...activePlan, rotation: nextRotation };

  try {
    const result = await updatePlanRotation(nextRotation);
    if (result.expired) {
      await handleExpire(true);
      return;
    }
    if (result.record) {
      activePlan = result.record;
      tabSync.broadcast("PLAN_ROTATED");
    }
  } catch {
    showToast("Rotated visually, but could not save orientation.", "error");
  }
}

async function handleIncomingFile(file) {
  if (!file || isProcessing) return;

  const isReplacing = Boolean(activePlan);
  closePopovers();
  setFocusMode(false, false);
  setProcessing(true, isReplacing ? "Replacing photo…" : "Optimizing photo…");

  try {
    let processed = await processImage(file);
    const uploadedAt = Date.now();
    const buildRecord = (imgData) => ({
      blob: imgData.blob,
      mimeType: imgData.mimeType,
      width: imgData.width,
      height: imgData.height,
      rotation: 0,
      fileName: imgData.fileName,
      originalSize: imgData.originalSize,
      storedSize: imgData.storedSize,
      uploadedAt,
      expiresAt: uploadedAt + TTL_MS,
    });

    let savedRecord;
    try {
      savedRecord = await savePlan(buildRecord(processed));
    } catch (saveError) {
      if (saveError instanceof StorageError && saveError.code === "QUOTA_EXCEEDED") {
        setProcessing(true, "Compressing further to fit storage…");
        processed = await processImage(file, {
          maxEdge: 1440,
          quality: 0.72,
          forceCompress: true,
        });
        savedRecord = await savePlan(buildRecord(processed));
      } else {
        throw saveError;
      }
    }

    await renderPlan(savedRecord);
    tabSync.broadcast("PLAN_UPDATED");

    const message = isReplacing
      ? "Plan replaced · 24h timer reset"
      : "Saved locally · Auto-deletes in 24h";
    showToast(message, "accent");
  } catch (error) {
    if (error instanceof ImageProcessError || error instanceof StorageError) {
      showToast(error.message, "error", 4400);
    } else {
      showToast("Could not save that photo. Please try again.", "error", 4200);
    }
  } finally {
    setProcessing(false);
    els.fileInput.value = "";
    els.cameraInput.value = "";
  }
}

async function hydrateFromStorage({ fromSync = false } = {}) {
  if (!isIndexedDBSupported()) {
    showEmptyState({
      warning:
        "This browser mode disables local storage (IndexedDB). Open in a normal window to store your daily plan for 24 hours.",
    });
    return;
  }

  try {
    const record = await getPlan();
    if (!record) {
      expiryMonitor.stop();
      activePlan = null;
      revokeActivePlanUrl();
      viewer.clear();
      showEmptyState({ expired: false });
      return;
    }

    // Read-time gate: never display an expired photo, purge immediately.
    if (isExpired(record)) {
      await handleExpire(!fromSync);
      return;
    }

    await renderPlan(record);
  } catch (error) {
    showEmptyState({
      warning:
        error instanceof StorageError
          ? error.message
          : "Could not access browser storage. Check site storage settings.",
    });
  }
}

// ==========================================================================
// Event Wiring
// ==========================================================================

els.themeToggleBtn.addEventListener("click", toggleTheme);

els.infoBtn.addEventListener("click", (event) => {
  event.stopPropagation();
  toggleInfoPopover();
});
els.closeInfoBtn.addEventListener("click", closePopovers);

els.protectStorageBtn.addEventListener("click", async () => {
  const granted = await requestStoragePersistence();
  await refreshPersistenceUI();
  showToast(
    granted
      ? "Storage protected from premature cleanup (still deletes at 24h)."
      : "Browser kept standard storage protection."
  );
});

els.dismissExpiredBtn.addEventListener("click", () => {
  els.expiredBanner.hidden = true;
});

// Upload inputs
els.choosePhotoBtn.addEventListener("click", (event) => {
  event.stopPropagation();
  els.fileInput.click();
});

els.takePhotoBtn.addEventListener("click", (event) => {
  event.stopPropagation();
  els.cameraInput.click();
});

els.dropzone.addEventListener("click", () => {
  els.fileInput.click();
});

els.dropzone.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    els.fileInput.click();
  }
});

els.fileInput.addEventListener("change", () => {
  const file = els.fileInput.files && els.fileInput.files[0];
  if (file) handleIncomingFile(file);
});

els.cameraInput.addEventListener("change", () => {
  const file = els.cameraInput.files && els.cameraInput.files[0];
  if (file) handleIncomingFile(file);
});

// Viewer dock controls
els.zoomInBtn.addEventListener("click", () => viewer.zoomIn());
els.zoomOutBtn.addEventListener("click", () => viewer.zoomOut());
els.zoomResetBtn.addEventListener("click", () => viewer.reset());
els.rotateBtn.addEventListener("click", handleRotate);
els.fullscreenBtn.addEventListener("click", () => setFocusMode(!isFocusMode));
els.exitFullscreenBtn.addEventListener("click", () => setFocusMode(false));

els.replaceBtn.addEventListener("click", () => {
  closePopovers();
  els.fileInput.click();
});

els.deleteBtn.addEventListener("click", (event) => {
  event.stopPropagation();
  toggleDeletePopover();
});
els.cancelDeleteBtn.addEventListener("click", closePopovers);
els.confirmDeleteBtn.addEventListener("click", handleDelete);

// Click outside closes popovers
document.addEventListener("click", (event) => {
  const target = event.target;
  if (
    !els.deletePopover.hidden &&
    !els.deletePopover.contains(target) &&
    !els.deleteBtn.contains(target)
  ) {
    closePopovers();
  }
  if (
    !els.infoPopover.hidden &&
    !els.infoPopover.contains(target) &&
    !els.infoBtn.contains(target)
  ) {
    closePopovers();
  }
});

// Sync focus state if user leaves native fullscreen via Escape or browser chrome
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement && isFocusMode) {
    isFocusMode = false;
    els.body.classList.remove("is-focus-mode");
    els.exitFullscreenBtn.hidden = true;
  }
});

// Full-viewport Drag & Drop
function hasFiles(event) {
  return Boolean(
    event.dataTransfer &&
      Array.from(event.dataTransfer.types || []).includes("Files")
  );
}

window.addEventListener("dragenter", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragCounter += 1;
  els.dragOverlayText.textContent = activePlan
    ? "Release to replace today’s plan"
    : "Release to save today’s plan";
  els.dragOverlay.hidden = false;
});

window.addEventListener("dragover", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = "copy";
  }
});

window.addEventListener("dragleave", (event) => {
  if (!hasFiles(event)) return;
  dragCounter = Math.max(0, dragCounter - 1);
  if (dragCounter === 0) {
    els.dragOverlay.hidden = true;
  }
});

window.addEventListener("drop", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragCounter = 0;
  els.dragOverlay.hidden = true;

  const files = event.dataTransfer && event.dataTransfer.files;
  if (!files || files.length === 0) return;

  const imageFile =
    Array.from(files).find((f) => (f.type || "").startsWith("image/")) ||
    files[0];
  handleIncomingFile(imageFile);
});

// Clipboard Paste (Ctrl+V / Cmd+V)
document.addEventListener("paste", (event) => {
  const tag = event.target && event.target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA") return;

  const items = event.clipboardData && event.clipboardData.items;
  if (!items) return;

  for (const item of items) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) {
        event.preventDefault();
        handleIncomingFile(file);
        return;
      }
    }
  }
});

// Desktop Keyboard Shortcuts
document.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const tag = event.target && event.target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

  if (event.key === "Escape") {
    if (!els.deletePopover.hidden || !els.infoPopover.hidden) {
      closePopovers();
    } else if (isFocusMode) {
      setFocusMode(false);
    } else if (activePlan && viewer.getZoom() > 1.02) {
      viewer.reset();
    }
    return;
  }

  if (!activePlan) return;

  if (event.key === "+" || event.key === "=") {
    event.preventDefault();
    viewer.zoomIn();
  } else if (event.key === "-" || event.key === "_") {
    event.preventDefault();
    viewer.zoomOut();
  } else if (event.key === "0") {
    event.preventDefault();
    viewer.reset();
  } else if (event.key === "r" || event.key === "R") {
    event.preventDefault();
    handleRotate();
  } else if (event.key === "f" || event.key === "F") {
    event.preventDefault();
    setFocusMode(!isFocusMode);
  }
});

// Release Object URL when truly unloading (keep intact during bfcache freeze).
window.addEventListener("pagehide", (event) => {
  if (!event.persisted) {
    expiryMonitor.destroy();
    tabSync.destroy();
    viewer.destroy();
    revokeActivePlanUrl();
  }
});

// Register App-Shell-Only Service Worker (HTTPS / localhost only)
function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  if (location.protocol !== "https:" && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") {
    return;
  }
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {
      // Service worker is a progressive enhancement; ignore registration failures.
    });
  });
}

// Boot
els.expiryRingProgress.style.strokeDasharray = `${RING_CIRCUMFERENCE.toFixed(5)}`;
registerServiceWorker();
hydrateFromStorage();
