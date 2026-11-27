// Pure validation and sanitization helpers for the Account Center (#51). No I/O here, so the
// unit tests can import this module without a database or Better Auth configuration.

export const MAX_AVATAR_BYTES = 512 * 1024;
export const MAX_AVATAR_DIMENSION = 4096;
export const BRAZIL_UF = Object.freeze([
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR',
  'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
]);

export class AvatarError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AvatarError';
  }
}

export function normalizeCpf(value) {
  return String(value ?? '').replace(/\D/g, '');
}

export function isValidCpf(value) {
  const d = normalizeCpf(value);
  if (!/^\d{11}$/.test(d) || /^(\d)\1{10}$/.test(d)) return false;
  for (const length of [9, 10]) {
    let sum = 0;
    for (let i = 0; i < length; i += 1) sum += Number(d[i]) * (length + 1 - i);
    if (((sum * 10) % 11) % 10 !== Number(d[length])) return false;
  }
  return true;
}

// CNPJ accepts the alphanumeric format (IN RFB 2.229/2024, issued from July 2026): 12 characters
// in [0-9A-Z] followed by 2 numeric check digits; each character is worth its ASCII code minus 48.
export function normalizeCnpj(value) {
  return String(value ?? '').toUpperCase().replace(/[.\/\-\s]/g, '');
}

export function isValidCnpj(value) {
  const c = normalizeCnpj(value);
  if (!/^[0-9A-Z]{12}\d{2}$/.test(c) || /^(.)\1{13}$/.test(c)) return false;
  const digit = (length) => {
    let sum = 0;
    let weight = length - 7;
    for (let i = 0; i < length; i += 1) {
      sum += (c.charCodeAt(i) - 48) * weight;
      weight = weight === 2 ? 9 : weight - 1;
    }
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  return digit(12) === Number(c[12]) && digit(13) === Number(c[13]);
}

export function normalizePhone(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits || null;
}

function assertDimensions(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
    || width > MAX_AVATAR_DIMENSION || height > MAX_AVATAR_DIMENSION) {
    throw new AvatarError(`A imagem deve ter entre 1 e ${MAX_AVATAR_DIMENSION} px por lado.`);
  }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND', 'sRGB', 'gAMA', 'cHRM', 'pHYs']);

function sanitizePng(buf) {
  const out = [PNG_SIGNATURE];
  let offset = 8;
  let width = 0;
  let height = 0;
  let sawData = false;
  let first = true;
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('latin1', offset + 4, offset + 8);
    const end = offset + 12 + length;
    if (!/^[A-Za-z]{4}$/.test(type) || end > buf.length) throw new AvatarError('PNG corrompido.');
    if (first) {
      if (type !== 'IHDR' || length !== 13) throw new AvatarError('PNG sem cabeçalho IHDR válido.');
      width = buf.readUInt32BE(offset + 8);
      height = buf.readUInt32BE(offset + 12);
      first = false;
    }
    if (type === 'IDAT') sawData = true;
    // Text, EXIF, animation and private chunks are dropped; only rendering chunks survive.
    if (PNG_KEEP.has(type)) out.push(buf.subarray(offset, end));
    offset = end;
    if (type === 'IEND') {
      if (!sawData) break;
      assertDimensions(width, height);
      return { mimeType: 'image/png', bytes: Buffer.concat(out), width, height };
    }
  }
  throw new AvatarError('PNG incompleto.');
}

function sanitizeJpeg(buf) {
  const out = [Buffer.from([0xff, 0xd8])];
  let offset = 2;
  let width = 0;
  let height = 0;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) throw new AvatarError('JPEG corrompido.');
    let marker = buf[offset + 1];
    while (marker === 0xff && offset + 2 < buf.length) {
      offset += 1;
      marker = buf[offset + 1];
    }
    if (marker === 0xd9) break;
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      offset += 2;
      continue;
    }
    const length = buf.readUInt16BE(offset + 2);
    const end = offset + 2 + length;
    if (length < 2 || end > buf.length) throw new AvatarError('JPEG corrompido.');
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) {
      if (length < 7) throw new AvatarError('JPEG corrompido.');
      height = buf.readUInt16BE(offset + 5);
      width = buf.readUInt16BE(offset + 7);
    }
    // APP1..APP13 and APP15 (EXIF/XMP/ICC/maker notes) and COM are dropped; APP0 (JFIF) and APP14 (Adobe) stay.
    const isApp = marker >= 0xe0 && marker <= 0xef;
    const dropped = marker === 0xfe || (isApp && marker !== 0xe0 && marker !== 0xee);
    if (!dropped) out.push(buf.subarray(offset, end));
    if (marker === 0xda) {
      const rest = buf.subarray(end);
      const eoi = rest.lastIndexOf(Buffer.from([0xff, 0xd9]));
      if (eoi < 0) throw new AvatarError('JPEG incompleto.');
      out.push(rest.subarray(0, eoi + 2)); // trailing bytes after EOI are discarded
      assertDimensions(width, height);
      return { mimeType: 'image/jpeg', bytes: Buffer.concat(out), width, height };
    }
    offset = end;
  }
  throw new AvatarError('JPEG sem dados de imagem.');
}

const WEBP_KEEP = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);

function sanitizeWebp(buf) {
  if (buf.length < 20) throw new AvatarError('WebP corrompido.');
  const total = buf.readUInt32LE(4) + 8;
  if (total > buf.length || total < 20) throw new AvatarError('WebP corrompido.');
  const chunks = [];
  let offset = 12;
  let width = 0;
  let height = 0;
  let hasImage = false;
  while (offset + 8 <= total) {
    const type = buf.toString('latin1', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const end = offset + 8 + size + (size & 1);
    if (end > total) throw new AvatarError('WebP corrompido.');
    const chunk = Buffer.from(buf.subarray(offset, end));
    if (type === 'VP8X') {
      if (size < 10) throw new AvatarError('WebP corrompido.');
      chunk[8] &= ~0x0c; // clear the EXIF and XMP flags; those chunks are dropped below
      width = chunk.readUIntLE(12, 3) + 1;
      height = chunk.readUIntLE(15, 3) + 1;
    } else if (type === 'VP8 ') {
      if (size < 10 || chunk[11] !== 0x9d || chunk[12] !== 0x01 || chunk[13] !== 0x2a) throw new AvatarError('WebP corrompido.');
      if (!width) {
        width = chunk.readUInt16LE(14) & 0x3fff;
        height = chunk.readUInt16LE(16) & 0x3fff;
      }
      hasImage = true;
    } else if (type === 'VP8L') {
      if (size < 5 || chunk[8] !== 0x2f) throw new AvatarError('WebP corrompido.');
      if (!width) {
        const bits = chunk.readUInt32LE(9);
        width = (bits & 0x3fff) + 1;
        height = ((bits >>> 14) & 0x3fff) + 1;
      }
      hasImage = true;
    } else if (type === 'ANMF') {
      hasImage = true;
    }
    if (WEBP_KEEP.has(type)) chunks.push(chunk);
    offset = end;
  }
  if (!hasImage) throw new AvatarError('WebP sem dados de imagem.');
  assertDimensions(width, height);
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(body.length + 4, 4);
  header.write('WEBP', 8, 'latin1');
  return { mimeType: 'image/webp', bytes: Buffer.concat([header, body]), width, height };
}

export function detectAvatarType(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

// Validates the magic signature against the declared type, enforces size and dimension limits,
// and rebuilds the file keeping only allow-listed segments (no SVG, metadata or trailing data).
export function sanitizeAvatar(buf, declaredType) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw new AvatarError('Imagem vazia.');
  if (buf.length > MAX_AVATAR_BYTES) throw new AvatarError('A imagem deve ter no máximo 512 KB.');
  const detected = detectAvatarType(buf);
  if (!detected) throw new AvatarError('Formato não suportado. Use PNG, JPEG ou WebP.');
  if (declaredType && declaredType !== detected) throw new AvatarError('O tipo declarado não corresponde ao conteúdo da imagem.');
  if (detected === 'image/png') return sanitizePng(buf);
  if (detected === 'image/jpeg') return sanitizeJpeg(buf);
  return sanitizeWebp(buf);
}
