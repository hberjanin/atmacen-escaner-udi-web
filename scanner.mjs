const FRAME_TIMEOUT = 2500;

export function createScanner(video, { mobile, onCode, onStatus, onTorch, onCamera }) {
  let session;

  function stop() {
    if (!session) return;
    const current = session;
    session = null;
    clearTimeout(current.timer);
    current.worker?.terminate();
    current.stream?.getTracks().forEach((track) => track.stop());
    video.srcObject = null;
    onTorch(false);
    onStatus(false, "Cámara desactivada");
  }

  function fail(message) {
    stop();
    onStatus(false, message);
  }

  async function start(deviceId) {
    if (session) return;
    const current = { started: performance.now(), worker: null };
    session = current;
    onStatus(true, "Abriendo cámara…");
    current.timer = setTimeout(() => fail("No se pudo abrir la cámara. Comprueba el permiso y vuelve a intentarlo."), 30000);

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Abre la app con HTTPS o en localhost para usar la cámara.");
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          ...(deviceId ? { deviceId: { exact: deviceId } } :
            mobile ? { facingMode: { ideal: "environment" } } : {}),
          width: { ideal: 1280 }, height: { ideal: 720 }
        }
      });
      if (session !== current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      current.stream = stream;
      for (const track of stream.getVideoTracks()) {
        track.addEventListener("ended", () => {
          if (session === current) fail("La cámara se desconectó. Puedes volver a escanear.");
        });
      }
      video.srcObject = stream;
      await video.play();
      if (session !== current) return;
      const [track] = stream.getVideoTracks();
      onCamera(track?.getSettings?.()?.deviceId || deviceId || "");
      if (mobile) {
        if (track?.getCapabilities?.()?.torch === true) {
          current.torchTrack = track;
          onTorch(true);
        }
      }
      clearTimeout(current.timer);
      current.started = performance.now();
      current.canvas = document.createElement("canvas");
      current.context = current.canvas.getContext("2d", { willReadFrequently: true });
      current.useBitmap = typeof createImageBitmap === "function" && typeof OffscreenCanvas === "function";
      onStatus(true, "Acerca el código a la cámara");
      try {
        current.worker = new Worker(new URL("./scanner-worker.mjs", import.meta.url), { type: "module" });
        current.worker.onmessage = ({ data }) => {
          if (session !== current || !current.worker) return;
          if (data.failed) return fallback(current);
          for (const code of data.codes) onCode(code);
          schedule(current, 75);
        };
        current.worker.onerror = () => fallback(current);
      } catch {
        return fallback(current);
      }
      schedule(current, 0);
    } catch (error) {
      if (session !== current) return;
      const messages = {
        NotAllowedError: "Acceso a la cámara denegado. Revisa el permiso del navegador.",
        NotFoundError: "No se encontró una cámara.",
        OverconstrainedError: "La cámara seleccionada ya no está disponible.",
        NotReadableError: "La cámara está ocupada o no se puede abrir."
      };
      fail(messages[error.name] || error.message || "No se pudo abrir la cámara.");
    }
  }

  function schedule(current, delay) {
    clearTimeout(current.timer);
    current.timer = setTimeout(() => scanFrame(current), delay);
  }

  async function fallback(current) {
    if (session !== current || current.loadingFallback) return;
    current.loadingFallback = true;
    clearTimeout(current.timer);
    current.worker?.terminate();
    current.worker = null;
    try {
      const { decodePixels } = await import("./decode.mjs");
      if (session !== current) return;
      current.decode = decodePixels;
      schedule(current, 0);
    } catch {
      if (session === current) fail("No se pudo iniciar el lector. Vuelve a intentarlo.");
    }
  }

  async function scanFrame(current) {
    if (session !== current) return;
    if (document.hidden) {
      current.started = performance.now();
      schedule(current, 250);
      return;
    }
    const { videoWidth, videoHeight, currentTime } = video;
    if (video.readyState < 2 || !videoWidth || current.lastFrame === currentTime) {
      if (performance.now() - current.started > 5500) {
        fail("La cámara dejó de enviar imagen. Vuelve a escanear.");
      } else {
        schedule(current, 80);
      }
      return;
    }
    current.started = performance.now();
    current.lastFrame = currentTime;
    const { canvas, context } = current;
    // Alternate sizes to balance decode cost with small or distant labels.
    const maxWidth = (current.frames = (current.frames ?? 0) + 1) % 3 === 0 ? 1280 : 960;
    const scale = Math.min(1, maxWidth / Math.max(videoWidth, videoHeight));
    const width = Math.max(1, Math.round(videoWidth * scale));
    const height = Math.max(1, Math.round(videoHeight * scale));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;

    try {
      context.drawImage(video, 0, 0, width, height);
      if (current.worker && current.useBitmap) {
        let bitmap;
        try {
          bitmap = await createImageBitmap(canvas);
          if (session !== current || !current.worker) return bitmap.close();
          current.worker.postMessage({ bitmap, width, height }, [bitmap]);
          current.timer = setTimeout(() => fallback(current), FRAME_TIMEOUT);
          return;
        } catch {
          bitmap?.close();
          current.useBitmap = false;
        }
      }
      const pixels = context.getImageData(0, 0, width, height).data;
      if (current.worker) {
        current.worker.postMessage({ pixels, width, height }, [pixels.buffer]);
        current.timer = setTimeout(() => fallback(current), FRAME_TIMEOUT);
      } else {
        const code = current.decode(pixels, width, height);
        if (code) onCode(code);
        schedule(current, 150);
      }
    } catch {
      if (session !== current) return;
      if (current.worker) fallback(current);
      else fail("Se interrumpió la lectura. Vuelve a escanear.");
    }
  }

  async function setTorch(enabled) {
    const current = session;
    if (!current?.torchTrack) return null;
    await current.torchTrack.applyConstraints({ advanced: [{ torch: enabled }] });
    if (session !== current) return null;
    return current.torchTrack.getSettings?.().torch ?? enabled;
  }

  return { start, stop, setTorch, get active() { return Boolean(session); } };
}
