import {
  BarcodeFormat, BinaryBitmap, DecodeHintType, HybridBinarizer,
  MultiFormatReader, RGBLuminanceSource
} from "./vendor-zxing-library.mjs";

const reader = new MultiFormatReader();
reader.setHints(new Map([
  [DecodeHintType.POSSIBLE_FORMATS, [
    BarcodeFormat.DATA_MATRIX, BarcodeFormat.CODE_128, BarcodeFormat.QR_CODE,
    BarcodeFormat.CODE_39, BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A
  ]],
  [DecodeHintType.ASSUME_GS1, true]
]));

let nextRegion = 0;

export function decodePixels(rgba, width, height) {
  const luminance = new Uint8ClampedArray(width * height);
  for (let pixel = 0, offset = 0; pixel < luminance.length; pixel++, offset += 4) {
    luminance[pixel] = (rgba[offset] + 2 * rgba[offset + 1] + rgba[offset + 2]) >> 2;
  }
  const source = new RGBLuminanceSource(luminance, width, height);
  const fullResult = read(source);
  if (fullResult || width < 160 || height < 160) return fullResult;

  // The ZXing Data Matrix detector starts near the center of its input.
  // Shift that center across four overlapping regions without queuing more video frames.
  const region = nextRegion++ % 4;
  const cropWidth = Math.floor(width * .66);
  const cropHeight = Math.floor(height * .66);
  const x = region % 2 ? width - cropWidth : 0;
  const y = region >= 2 ? height - cropHeight : 0;
  return read(source.crop(x, y, cropWidth, cropHeight));
}

function read(source) {
  const bitmap = new BinaryBitmap(new HybridBinarizer(source));
  try {
    return reader.decodeWithState(bitmap).getText();
  } catch (error) {
    if (["NotFoundException", "FormatException", "ChecksumException"].includes(error.name) ||
        ["NotFoundException", "FormatException", "ChecksumException"].includes(error.constructor.kind)) return "";
    throw error;
  }
}
