import { HttpError } from "../lib/http-error.js";

export const imageTypes = { "image/jpeg": "jpeg", "image/png": "png", "image/webp": "webp" } as const;
export const websiteUploadTypes = [...Object.keys(imageTypes), "video/mp4", "video/webm", "text/vtt"];

type Element = { type: number; start: number; end: number };
type Box = { type: string; start: number; end: number };

function mp4Boxes(bytes: Buffer, start: number, end: number) {
  const boxes: Box[] = [];
  while (start < end) {
    if (start + 8 > end) throw Error();
    let size = bytes.readUInt32BE(start);
    const type = bytes.toString("ascii", start + 4, start + 8);
    let header = 8;
    if (size === 1) {
      if (start + 16 > end) throw Error();
      size = Number(bytes.readBigUInt64BE(start + 8));
      header = 16;
    }
    if (size === 0) size = end - start;
    if (size < header || start + size > end) throw Error();
    boxes.push({ type, start: start + header, end: start + size });
    start += size;
  }
  return boxes;
}

function readMp4(bytes: Buffer) {
  const boxes = mp4Boxes(bytes, 0, bytes.length);
  const brand = boxes.find(({ type }) => type === "ftyp");
  const media = boxes.find(({ type }) => type === "mdat");
  const movie = boxes.find(({ type }) => type === "moov");
  if (!brand || !media || !movie || media.end <= media.start ||
      !/^(isom|iso[2-9]|mp4[12]|avc1|M4V |MSNV|dash)$/.test(bytes.toString("ascii", brand.start, brand.start + 4))) throw Error();
  const list = (box: Box | undefined) => box ? mp4Boxes(bytes, box.start, box.end) : [];
  const child = (box: Box | undefined, type: string) => list(box).find((item) => item.type === type);
  const header = child(movie, "mvhd");
  if (!header) throw Error();
  const large = bytes[header.start] === 1;
  const scaleAt = header.start + (large ? 20 : 12);
  if (scaleAt + (large ? 12 : 8) > header.end) throw Error();
  const scale = bytes.readUInt32BE(scaleAt);
  const duration = large ? Number(bytes.readBigUInt64BE(scaleAt + 4)) : bytes.readUInt32BE(scaleAt + 4);
  const tracks = list(movie).filter(({ type }) => type === "trak").map((track) => child(track, "mdia"));
  const trackKind = (track: Box | undefined) => {
    const handler = child(track, "hdlr");
    return handler && handler.start + 12 <= handler.end ? bytes.toString("ascii", handler.start + 8, handler.start + 12) : "";
  };
  const video = tracks.find((track) => trackKind(track) === "vide");
  const samples = child(child(child(video, "minf"), "stbl"), "stsd");
  if (!samples || samples.start + 8 > samples.end) throw Error();
  const h264 = mp4Boxes(bytes, samples.start + 8, samples.end).find(({ type }) => ["avc1", "avc3"].includes(type));
  if (!h264 || h264.start + 78 > h264.end || !mp4Boxes(bytes, h264.start + 78, h264.end).some(({ type }) => type === "avcC")) throw Error();
  return {
    durationMs: Math.round(duration * 1000 / scale), width: bytes.readUInt16BE(h264.start + 24),
    height: bytes.readUInt16BE(h264.start + 26), hasAudio: tracks.some((track) => trackKind(track) === "soun")
  };
}

function vint(bytes: Buffer, start: number, end: number, id: boolean) {
  let mask = 128;
  let width = 1;
  const first = bytes[start] ?? 0;
  if (!first) throw Error();
  while (!(first & mask)) { width++; mask >>= 1; }
  if (start + width > end || (id && width > 4)) throw Error();
  let value = BigInt(id ? first : first & (mask - 1));
  for (let i = 1; i < width; i++) value = value * 256n + BigInt(bytes[start + i]!);
  const unknown = !id && value === (1n << BigInt(width * 7)) - 1n;
  if (!unknown && value > BigInt(Number.MAX_SAFE_INTEGER)) throw Error();
  return { value: Number(value), width, unknown };
}

function ebmlElements(bytes: Buffer, start: number, end: number) {
  const elements: Element[] = [];
  while (start < end) {
    const id = vint(bytes, start, end, true);
    const size = vint(bytes, start + id.width, end, false);
    const content = start + id.width + size.width;
    const finish = size.unknown ? end : content + size.value;
    if (finish > end || (size.unknown && ![0x18538067, 0x1f43b675].includes(id.value))) throw Error();
    elements.push({ type: id.value, start: content, end: finish });
    start = finish;
  }
  return elements;
}

function readWebm(bytes: Buffer) {
  const all = ebmlElements(bytes, 0, bytes.length);
  const list = (element?: Element) => element ? ebmlElements(bytes, element.start, element.end) : [];
  const child = (element: Element | undefined, type: number) => list(element).find((item) => item.type === type);
  const text = (element?: Element) => element ? bytes.toString("ascii", element.start, element.end) : "";
  const number = (element?: Element) => !element ? 0 : bytes.readUIntBE(element.start, element.end - element.start);
  if (text(child(all[0]?.type === 0x1a45dfa3 ? all[0] : undefined, 0x4282)) !== "webm") throw Error();
  const segment = all.find(({ type }) => type === 0x18538067);
  if (!child(segment, 0x1f43b675)) throw Error();
  const tracks = list(child(segment, 0x1654ae6b)).filter(({ type }) => type === 0xae);
  const video = tracks.find((track) => number(child(track, 0x83)) === 1 &&
    ["V_VP8", "V_VP9", "V_AV1"].includes(text(child(track, 0x86))));
  const geometry = child(video, 0xe0);
  const info = child(segment, 0x1549a966);
  const duration = child(info, 0x4489);
  let durationMs: number | null = null;
  if (duration) {
    const durationLength = duration.end - duration.start;
    if (![4, 8].includes(durationLength)) throw Error();
    const ticks = durationLength === 4 ? bytes.readFloatBE(duration.start) : bytes.readDoubleBE(duration.start);
    durationMs = Math.round(ticks * (number(child(info, 0x2ad7b1)) || 1_000_000) / 1_000_000);
  }
  return { durationMs, width: number(child(geometry, 0xb0)), height: number(child(geometry, 0xba)),
    hasAudio: tracks.some((track) => number(child(track, 0x83)) === 2) };
}

export function inspectVideo(bytes: Buffer, mime: "video/mp4" | "video/webm") {
  try {
    const result = mime === "video/mp4" ? readMp4(bytes) : readWebm(bytes);
    if (result.width < 32 || result.height < 32 || Math.max(result.width, result.height) > 1920 ||
        result.width * result.height > 2_073_600 ||
        (result.durationMs !== null && (!Number.isFinite(result.durationMs) || result.durationMs < 1 || result.durationMs > 60_000))) throw Error();
    return result;
  } catch {
    throw new HttpError(422, "Choose a valid H.264 MP4 or VP8, VP9 or AV1 WebM clip at up to 1080p and 60 seconds.", "INVALID_VIDEO");
  }
}

export function cleanCaptions(bytes: Buffer) {
  const invalid = () => new HttpError(422, "Upload a plain UTF-8 WebVTT captions file with timed cues.", "INVALID_CAPTIONS");
  if (bytes.length > 256 * 1024) throw invalid();
  const timing = /^(?:[0-9]{2,}:)?[0-5][0-9]:[0-5][0-9]\.[0-9]{3} --> (?:[0-9]{2,}:)?[0-5][0-9]:[0-5][0-9]\.[0-9]{3}$/;
  let source: string;
  try { source = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/\r\n?/g, "\n").trimEnd(); }
  catch { throw invalid(); }
  const [header, ...cues] = source.split(/\n{2,}/);
  if (header !== "WEBVTT" || !cues.length || /[\u0000-\u0008\u000b-\u001f]/.test(source)) throw invalid();
  for (const cue of cues) {
    const lines = cue.split("\n");
    const index = lines[0]?.includes("-->") ? 0 : 1;
    const text = lines.slice(index + 1);
    if (!timing.test(lines[index] ?? "") || !text.some((line) => line.trim()) ||
        [...lines.slice(0, index), ...text].some((line) => /[<>]/.test(line))) throw invalid();
  }
  return Buffer.from(source + "\n");
}
