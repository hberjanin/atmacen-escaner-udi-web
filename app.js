import { parseUdi, normalizeRawCode, analyzeGtin } from "./udi-parser.mjs";
import { createScanner } from "./scanner.mjs";

const ui = Object.fromEntries([
  "scan", "camera-status", "workspace", "camera", "video", "count", "scroll",
  "empty", "codes", "feedback", "reset", "resume", "row", "install", "torch",
  "camera-picker", "camera-select"
].map((id) => [id, document.getElementById(id)]));

const android = navigator.userAgentData?.platform === "Android" || /Android/i.test(navigator.userAgent);
const mobile = android || /iPhone|iPad|iPod/.test(navigator.userAgent);
const rows = new Map();
const products = new Map();
const rowForElement = new WeakMap();
let lookupSession = new AbortController();
let resumePending = false;
let restartOnReturn = false;
let installPrompt;
let ignoredCode;
let audio;
let selectedCamera = "";
let cameraListRequest = 0;
const recentReads = new Map();
const SAME_PRESENTATION_MS = 900;

function unlockAudio() {
  try {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) return;
    audio ??= new Audio();
    if (audio.state !== "running") audio.resume().catch(() => {});
  } catch {
    // A browser without audio can still scan.
  }
}

function playScanSound(duplicate) {
  if (audio?.state !== "running") return;
  try {
    const time = audio.currentTime;
    const notes = duplicate ? [260, 175] : [1047, 1568];
    notes.forEach((frequency, index) => {
      const start = time + index * .07;
      const end = start + (duplicate ? .13 : .25);
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = duplicate ? "triangle" : "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(.001, start);
      gain.gain.exponentialRampToValueAtTime(duplicate ? .19 : .16, start + .012);
      gain.gain.exponentialRampToValueAtTime(.001, end);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(start);
      oscillator.stop(end);
    });
  } catch {
    // Audio feedback must never interrupt capture.
  }
}

function capture(raw) {
  if (typeof raw !== "string" || document.hidden || ui.resume.open) return;
  // Strip reader framing only. Serial and lot identifiers are case-sensitive.
  const key = raw.replace(/^\][A-Za-z]\d/, "").replace(/^\x1d/, "");
  if (!key.trim()) return;
  const now = performance.now();
  if (ignoredCode?.key === key) {
    const stillVisible = now - ignoredCode.seen < 1000;
    ignoredCode.seen = now;
    if (stillVisible) return;
    ignoredCode = null;
  }
  for (const [code, seen] of recentReads) {
    if (now - seen < SAME_PRESENTATION_MS) break;
    recentReads.delete(code);
  }
  const stillPresented = recentReads.delete(key);
  recentReads.set(key, now);
  if (rows.has(key)) {
    if (!stillPresented) {
      playScanSound(true);
      ui.feedback.textContent = "UDI duplicado.";
    }
    return;
  }

  const element = ui.row.content.firstElementChild.cloneNode(true);
  element.querySelector("code").textContent = raw;
  const item = { raw, key, element };
  rows.set(key, item);
  rowForElement.set(element, item);
  const nearBottom = ui.scroll.scrollHeight - ui.scroll.scrollTop - ui.scroll.clientHeight <= 24;
  ui.codes.append(element);
  updateCount();
  playScanSound(false);
  ui.feedback.textContent = "UDI capturado.";
  if (nearBottom) ui.scroll.scrollTop = ui.scroll.scrollHeight;
}

function updateCount() {
  ui.count.textContent = rows.size;
  ui.empty.hidden = rows.size > 0;
  ui.reset.disabled = rows.size === 0;
}

function clearSession() {
  lookupSession.abort();
  lookupSession = new AbortController();
  products.clear();
  rows.clear();
  recentReads.clear();
  ignoredCode = null;
  ui.codes.replaceChildren();
  ui.feedback.textContent = "Lista vaciada.";
  updateCount();
}

const scanner = createScanner(ui.video, {
  mobile,
  onCode: capture,
  onCamera(deviceId) {
    selectedCamera = deviceId;
    refreshCameras();
  },
  onTorch(available) {
    ui.torch.hidden = !available;
    ui.torch.disabled = false;
    ui.torch.setAttribute("aria-pressed", "false");
  },
  onStatus(active, message) {
    ui.scan.textContent = active ? "Detener escaneo" : "Escanear código";
    ui.scan.setAttribute("aria-pressed", active);
    ui.camera.hidden = !active;
    ui.workspace.classList.toggle("scanning", active);
    ui["camera-status"].textContent = message;
    if (!active) recentReads.clear();
  }
});

async function refreshCameras() {
  if (mobile || !navigator.mediaDevices?.enumerateDevices) return;
  const request = ++cameraListRequest;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    if (request !== cameraListRequest) return;
    const cameras = devices.filter((device) => device.kind === "videoinput" && device.deviceId);
    if (!cameras.some((camera) => camera.deviceId === selectedCamera)) selectedCamera = "";
    const options = [new Option("Predeterminada", ""), ...cameras.map((camera, index) =>
      new Option(camera.label || `Cámara ${index + 1}`, camera.deviceId))];
    ui["camera-select"].replaceChildren(...options);
    ui["camera-select"].value = selectedCamera;
    ui["camera-picker"].hidden = cameras.length < 2;
  } catch {
    // The default camera is still available without device enumeration.
  }
}

refreshCameras();
navigator.mediaDevices?.addEventListener?.("devicechange", refreshCameras);
ui["camera-select"].addEventListener("change", () => {
  selectedCamera = ui["camera-select"].value;
  if (scanner.active) {
    scanner.stop();
    scanner.start(selectedCamera);
  }
});

ui.scan.addEventListener("click", () => {
  if (scanner.active) scanner.stop();
  else {
    unlockAudio();
    scanner.start(selectedCamera);
  }
});
ui.torch.addEventListener("click", async () => {
  ui.torch.disabled = true;
  try {
    const enabled = await scanner.setTorch(ui.torch.getAttribute("aria-pressed") !== "true");
    if (enabled !== null) ui.torch.setAttribute("aria-pressed", enabled);
  } catch {
    if (!ui.torch.hidden) ui.feedback.textContent = "No se pudo cambiar la linterna.";
  } finally {
    ui.torch.disabled = false;
  }
});
ui.reset.addEventListener("click", () => {
  scanner.stop();
  clearSession();
  ui.scan.focus();
});
ui.codes.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  const item = button && rowForElement.get(button.closest("li"));
  if (!item) return;
  switch (button.dataset.action) {
    case "copy":
      try {
        await navigator.clipboard.writeText(item.raw);
        if (rows.get(item.key) === item) ui.feedback.textContent = "UDI copiado.";
      } catch {
        if (rows.get(item.key) === item) ui.feedback.textContent = "No se pudo copiar. Puedes seleccionar el código.";
      }
      break;
    case "delete": {
      const nextButton = item.element.nextElementSibling?.querySelector("button") ||
        item.element.previousElementSibling?.querySelector("button") || ui.scan;
      rows.delete(item.key);
      item.element.remove();
      updateCount();
      if (!rows.size) clearSession();
      if (scanner.active) ignoredCode = { key: item.key, seen: performance.now() };
      nextButton.focus({ preventScroll: true });
      break;
    }
    case "product":
      await toggleProduct(item, button);
      break;
  }
});

function productIdentifiers(raw) {
  const normalized = normalizeRawCode(raw).replace(/^\|/, "");
  const parsed = parseUdi(normalized);
  if (parsed?.standard === "HIBC probable") {
    // Prefer the primary segment. The trailing HIBC check character can vary by representation.
    const primary = normalized.split("/")[0].slice(1);
    return /^[A-Z][A-Z0-9]{4,}$/.test(primary) ? [primary, primary.slice(0, -1)] : [];
  }
  const gtin = /^\d{8}$|^\d{12,14}$/.test(normalized) ? analyzeGtin(normalized) : parsed?.gtinInfo;
  if (!gtin?.isValidLength || !gtin.checkDigitValid) return [];
  return [...new Set([gtin.normalized14, gtin.gtin13, gtin.upc12, gtin.raw].filter(Boolean))];
}

async function requestProduct(identifiers, sessionSignal) {
  if (!navigator.onLine) throw new Error("Sin conexión a Internet.");
  const controller = new AbortController();
  const abort = () => controller.abort();
  sessionSignal.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(abort, 7000);
  try {
    return await Promise.any(identifiers.map(async (di) => {
      const url = new URL("https://accessgudid.nlm.nih.gov/api/v3/devices/lookup.json");
      url.searchParams.set("di", di);
      const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
      if (response.status === 404) throw new Error("not-found");
      if (!response.ok) throw new Error("unavailable");
      const payload = await response.json();
      const device = payload?.gudid?.device || payload?.device;
      if (!device?.brandName && !device?.companyName && !device?.deviceDescription) {
        throw new Error("not-found");
      }
      return { di, device };
    }));
  } catch (error) {
    if (error.errors?.every((failure) => failure.message === "not-found")) {
      throw new Error("Sin ficha en AccessGUDID.");
    }
    throw new Error("No se pudo consultar AccessGUDID. Vuelve a intentarlo.");
  } finally {
    clearTimeout(timeout);
    sessionSignal.removeEventListener("abort", abort);
    controller.abort();
  }
}

function showProduct(panel, { di, device }) {
  const fields = [
    ["Marca", device.brandName], ["Empresa", device.companyName],
    ["Descripción", device.deviceDescription], ["Modelo", device.versionModelNumber],
    ["Referencia", device.catalogNumber], ["UDI-DI", di]
  ];
  const list = document.createElement("dl");
  for (const [label, value] of fields) {
    if (typeof value !== "string" || !value) continue;
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    term.textContent = label;
    description.textContent = value;
    list.append(term, description);
  }
  const source = document.createElement("strong");
  source.textContent = "AccessGUDID";
  panel.replaceChildren(source, list);
}

async function toggleProduct(item, button) {
  const panel = item.element.querySelector(".product");
  if (!panel.hidden && !item.lookupFailed) {
    panel.hidden = true;
    button.textContent = "Ver producto";
    button.setAttribute("aria-expanded", "false");
    return;
  }
  panel.hidden = false;
  button.setAttribute("aria-expanded", "true");
  button.textContent = "Ocultar producto";
  item.lookupFailed = false;
  panel.textContent = "Buscando producto…";

  const identifiers = productIdentifiers(item.raw);
  if (!identifiers.length) {
    panel.textContent = "El código no contiene un identificador de producto válido para la consulta.";
    return;
  }
  const cacheKey = identifiers[0];
  const signal = lookupSession.signal;
  let lookup = products.get(cacheKey);
  if (!lookup) {
    lookup = requestProduct(identifiers, signal).catch((error) => {
      if (!signal.aborted) products.delete(cacheKey);
      throw error;
    });
    products.set(cacheKey, lookup);
  }
  try {
    const product = await lookup;
    if (rows.get(item.key) === item) showProduct(panel, product);
  } catch (error) {
    if (rows.get(item.key) !== item) return;
    panel.textContent = error.message;
    item.lookupFailed = !panel.hidden;
    if (item.lookupFailed) button.textContent = "Reintentar";
  }
}

function resumeCamera() {
  if (!restartOnReturn || document.hidden || ui.resume.open) return;
  restartOnReturn = false;
  unlockAudio();
  scanner.start();
}

document.addEventListener("visibilitychange", () => {
  if (!android) return;
  if (document.hidden) {
    resumePending ||= rows.size > 0;
    restartOnReturn ||= scanner.active;
    scanner.stop();
  } else if (resumePending && rows.size) {
    resumePending = false;
    if (!ui.resume.open) ui.resume.showModal();
  } else {
    resumePending = false;
    resumeCamera();
  }
});

ui.resume.addEventListener("cancel", (event) => event.preventDefault());
ui.resume.addEventListener("close", () => {
  if (ui.resume.returnValue === "clear") {
    restartOnReturn = false;
    clearSession();
    ui.scan.focus();
  } else {
    resumeCamera();
  }
});

window.addEventListener("pagehide", () => scanner.stop());
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
  ui.install.hidden = false;
});
window.addEventListener("appinstalled", () => {
  installPrompt = null;
  ui.install.hidden = true;
});
ui.install.addEventListener("click", async () => {
  const prompt = installPrompt;
  installPrompt = null;
  ui.install.hidden = true;
  try {
    await prompt?.prompt();
  } catch {
    ui.feedback.textContent = "Usa el menú del navegador para instalar la aplicación.";
  }
});

navigator.serviceWorker?.register("./sw.js").catch(() => {
  ui.feedback.textContent = "No se pudo preparar la app para usarla sin conexión.";
});
