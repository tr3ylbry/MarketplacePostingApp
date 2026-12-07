import "server-only";
import { ImageComparisonError, type ImageComparisonDimensions } from "../../application/imageComparison";
import type { DiagnosticComparison } from "../ebay/diagnosticImageWorkflow";
import { compareOrdinaryRgb, ORDINARY_RGB_POLICY, ORDINARY_RGB_RECIPE } from "./ordinaryRgbComparison";
import { classifyPhoto, pngChunks } from "./photoDerivative/photoContainer";

type Compared = Awaited<ReturnType<typeof compareOrdinaryRgb>>;
interface PrimaryVisual extends Omit<Compared, "verdict" | "reason"> {
  verdict: Compared["verdict"] | "inconclusive";
  reason: Compared["reason"];
  settlement: "settled" | "unsettled";
  encodedDimensions: Readonly<ImageComparisonDimensions> | null;
  associated: false;
}

function dimensions(bytes: Uint8Array, mime: string) {
  if (bytes.byteLength > ORDINARY_RGB_POLICY.encodedBytes) return null;
  try {
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (mime === "image/png") {
      const header = pngChunks(buffer)[0]?.data;
      if (header?.length !== 13) return null;
      return Object.freeze({ width: header.readUInt32BE(0), height: header.readUInt32BE(4) });
    }
    const { width, height } = classifyPhoto(buffer, mime);
    return Object.freeze({ width, height }); // Header claims, not decoded dimensions.
  } catch { return null; }
}

export const strictPrimaryComparison: DiagnosticComparison<PrimaryVisual> = {
  async prepare(photo, _operationId, originalWindow, signal) {
    signal.throwIfAborted();
    const size = classifyPhoto(photo.bytes, photo.contentType);
    // Checked framing plus PNG IHDR color type 2 (truecolor RGB8).
    if (photo.contentType !== "image/png" || photo.bytes.length > ORDINARY_RGB_POLICY.encodedBytes ||
      size.width !== photo.width || size.height !== photo.height || photo.bytes[25] !== 2) {
      throw new ImageComparisonError("reference");
    }
    const reference = { bytes: photo.bytes, mime: photo.contentType, digest: photo.derivativeDigest } as const;
    let available = true;
    return {
      start(bytes, mime, window, callerSignal, capacity) {
        if (!available) throw new ImageComparisonError("reference");
        available = false;
        const cancel = new AbortController();
        const encodedDimensions = dimensions(bytes, mime);
        // A different header size is already enough to refuse. Preserve the
        // claim even when a 334×400 image fails the derivative classifier.
        const wrongSize = encodedDimensions && (encodedDimensions.width !== size.width || encodedDimensions.height !== size.height);
        const work = wrongSize
          ? Promise.resolve({ recipe: ORDINARY_RGB_RECIPE, verdict: "refused", reason: "geometry" } as const)
          : compareOrdinaryRgb(reference, { bytes, mime }, {
          wallUntil: Math.min(originalWindow.wallUntil, window.wallUntil),
          monoUntil: Math.min(originalWindow.monoUntil, window.monoUntil),
        }, AbortSignal.any([signal, callerSignal, cancel.signal]), capacity);
        const result = work.then(value => Object.freeze({
          ...value, settlement: "settled" as const, encodedDimensions, associated: false as const,
        }));
        return { result, settled: result.then(() => {}, () => {}), cancel: () => cancel.abort() };
      },
      discard: () => { available = false; },
    };
  },
  inconclusive(reason, settlement = "settled") {
    return Object.freeze({
      recipe: ORDINARY_RGB_RECIPE, verdict: "inconclusive",
      reason: reason === "orientation" || reason === "marker" || reason === "color" || reason === "similarity" ? "context" : reason,
      settlement, encodedDimensions: null, associated: false,
    });
  },
};
