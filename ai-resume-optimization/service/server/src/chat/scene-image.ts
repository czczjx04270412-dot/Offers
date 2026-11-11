export interface ValidatedSceneImage {
  mediaType: 'image/png' | 'image/jpeg';
  data: string;
  width: number;
  height: number;
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_EDGE = 2048;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_START_OF_FRAME = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

export function validateSceneImage(value: { mediaType: 'image/png' | 'image/jpeg'; data: string }): ValidatedSceneImage {
  if (typeof value.data !== 'string' || value.data.length < 4) throw invalidImage('screenshot image data is invalid');
  const bytes = Buffer.from(value.data, 'base64');
  if (bytes.toString('base64') !== value.data) throw invalidImage('screenshot image data is invalid');
  if (bytes.length > MAX_IMAGE_BYTES) throw new SceneImageError('PAYLOAD_TOO_LARGE', 'screenshot image exceeds five MiB', 413);
  const dimensions = value.mediaType === 'image/png' ? pngDimensions(bytes) : jpegDimensions(bytes);
  if (dimensions.width < 1 || dimensions.height < 1 || Math.max(dimensions.width, dimensions.height) > MAX_IMAGE_EDGE) {
    throw new SceneImageError('IMAGE_DIMENSIONS_INVALID', 'screenshot image dimensions exceed the supported boundary', 422);
  }
  return { mediaType: value.mediaType, data: value.data, ...dimensions };
}

export class SceneImageError extends Error {
  constructor(readonly code: string, message: string, readonly statusCode: number) {
    super(message);
    this.name = 'SceneImageError';
  }
}

function pngDimensions(bytes: Buffer): { width: number; height: number } {
  if (bytes.length < 24 || !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
    || bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') {
    throw new SceneImageError('IMAGE_SIGNATURE_INVALID', 'screenshot PNG signature is invalid', 415);
  }
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function jpegDimensions(bytes: Buffer): { width: number; height: number } {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new SceneImageError('IMAGE_SIGNATURE_INVALID', 'screenshot JPEG signature is invalid', 415);
  }
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) throw invalidImage('screenshot JPEG structure is invalid');
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset];
    offset += 1;
    if (marker === undefined || marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) throw invalidImage('screenshot JPEG structure is invalid');
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) throw invalidImage('screenshot JPEG structure is invalid');
    if (JPEG_START_OF_FRAME.has(marker)) {
      if (length < 7) throw invalidImage('screenshot JPEG dimensions are invalid');
      return { height: bytes.readUInt16BE(offset + 3), width: bytes.readUInt16BE(offset + 5) };
    }
    offset += length;
  }
  throw invalidImage('screenshot JPEG dimensions are invalid');
}

function invalidImage(message: string): SceneImageError {
  return new SceneImageError('IMAGE_INVALID', message, 422);
}
