import { decodePixels } from "./decode.mjs";

let canvas;
let detector;
let nativeAvailable = true;
let frames = 0;
const formats = ["data_matrix", "code_128", "qr_code", "code_39", "ean_13", "ean_8", "upc_a"];

async function detect(bitmap) {
  if (!nativeAvailable || frames++ % 3 === 2) return [];
  try {
    if (!detector) {
      const supported = await self.BarcodeDetector.getSupportedFormats();
      const usable = formats.filter((format) => supported.includes(format));
      if (!usable.length) throw new Error("Formatos nativos no disponibles");
      detector = new self.BarcodeDetector({ formats: usable });
    }
    return (await detector.detect(bitmap)).map((code) => code.rawValue);
  } catch {
    nativeAvailable = false;
    return [];
  }
}

self.onmessage = async ({ data }) => {
  const { bitmap, pixels, width, height } = data;
  try {
    let codes = bitmap ? await detect(bitmap) : [];
    if (!codes.length) {
      let rgba = pixels;
      if (bitmap) {
        canvas ??= new OffscreenCanvas(width, height);
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        context.drawImage(bitmap, 0, 0);
        rgba = context.getImageData(0, 0, width, height).data;
      }
      const code = decodePixels(rgba, width, height);
      if (code) codes = [code];
    }
    self.postMessage({ codes });
  } catch {
    self.postMessage({ failed: true });
  } finally {
    bitmap?.close();
  }
};
