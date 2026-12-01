/* =============================================================================
 * A REPORT FROM A PHOTO (build 27, Gloria, 19 November: "identify the issue that
 * a customer is reporting from the photo they upload, including the location as
 * the address and the urgency as well, all from the photo").
 *
 * Three answers, each from the photo, each a SUGGESTION the person confirms:
 *
 *   what it is    the council's configured AI (AI Intake Settings) is shown the
 *                 photo and the request types the reader may lodge, and picks
 *                 one, writes a plain description and judges the urgency. With
 *                 no AI configured, or the provider unreachable, there is no
 *                 guess: the person picks the type as they always have.
 *
 *   where         the place the camera recorded inside the photo (EXIF GPS,
 *                 read by common/image-geotag.ts), matched to the nearest
 *                 property in the council's own register (SrService
 *                 reverseGeocode). This needs no AI at all. The position is used
 *                 to find the address and nothing else: it is not shown to anyone
 *                 else, and a position outside Australia is ignored (a holiday
 *                 photo still in the camera roll).
 *
 *   how urgent    low, normal, high or urgent, from the AI's reading of what
 *                 the photo shows (a deep pothole in a traffic lane is high; a
 *                 faded sign is low), with whether it looks like a safety hazard.
 *
 * Nothing is lodged here. The caller fills the form and the person submits it.
 * ===========================================================================*/
import { readGeotag, withinAustralia } from '../common/image-geotag';
import { deflateSync } from 'node:zlib';

export type PhotoReading = {
  description: string | null;
  typeId: string | null; typeName: string | null; typeCode: string | null; category: string | null;
  priority: 'low' | 'normal' | 'high' | 'urgent' | null;
  isHazard: boolean;
  notAnIssue: boolean;
  location: { label: string; propertyId: string | null; street: string | null; distanceM: number | null; alternatives: Array<{ id: string; label: string; distanceM: number }> } | null;
  locationNote: string | null;
  engine: 'llm' | 'none';
  aiNote: string | null;
  /** Build 28: the administrator's reason when the AI was not used, for the staff screen and the settings test. */
  aiReason?: string | null;
};

const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
/** The provider's own limit for one image is about 5 MB of base64; a phone photo
 *  over that is read from the smaller copy the app sends beside it. */
const MAX_VISION_B64 = 4_800_000;

/** The image type from its first bytes, or null when it is not one the AI reads. */
export function sniffImage(b64: string): string | null {
  if (!b64) return null;
  const head = Buffer.from(b64.slice(0, 24), 'base64');
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'image/png';
  if (head.slice(0, 3).toString('latin1') === 'GIF') return 'image/gif';
  if (head.slice(0, 4).toString('latin1') === 'RIFF' && head.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

export function stripB64(s: any): string { return String(s || '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, ''); }

export async function readPhoto(deps: {
  ai: { diagnose(c: string): Promise<{ ok: boolean; reason: string | null; photoModel?: string | null }>; lastFailure(c: string): string | null; completeJson<T = any>(c: string, s: string, u: string, o?: any): Promise<T | null>;
        recordPhoto?(c: string, r: { ok: boolean; detail: string | null; model: string | null; seconds: number; bytes: number }): Promise<void> };
  reverseGeocode(c: string, lat: number, lng: number): Promise<any>;
  types(c: string): Promise<Array<{ id: string; code: string; name: string; category: string | null; descr?: string | null }>>;
}, council: string, dto: any): Promise<PhotoReading> {
  const image = dto?.image || {};
  const original = stripB64(image.dataBase64);
  if (!original) throw Object.assign(new Error('Add a photo first.'), { status: 400 });
  const maxBytes = Number(process.env.PORTAL_MAX_IMAGE_BYTES ?? 8 * 1024 * 1024);
  if (Math.floor(original.length * 3 / 4) > maxBytes) throw Object.assign(new Error(`That photo is larger than ${Math.round(maxBytes / 1048576)} MB. Choose a smaller one.`), { status: 400 });

  // ---- where: from the photo itself, then the register ------------------------
  let location: PhotoReading['location'] = null; let locationNote: string | null = null;
  const tag = readGeotag(Buffer.from(original, 'base64'));
  const gps = tag ? { lat: tag.latitude, lng: tag.longitude }
    : (dto?.gps && Number.isFinite(Number(dto.gps.lat)) && Number.isFinite(Number(dto.gps.lng)) ? { lat: Number(dto.gps.lat), lng: Number(dto.gps.lng) } : null);
  if (!gps) locationNote = 'This photo does not say where it was taken (the camera\'s location setting may be off), so add the address yourself.';
  else if (!withinAustralia(gps.lat, gps.lng)) locationNote = 'This photo was taken outside Australia, so its location was not used. Add the address yourself.';
  else {
    const place = await deps.reverseGeocode(council, gps.lat, gps.lng).catch(() => null);
    if (place?.property) location = { label: place.property.label, propertyId: place.property.id, street: place.property.street || null, distanceM: place.property.distanceM ?? null, alternatives: (place.alternatives || []).slice(0, 3) };
    else if (place?.external?.label) {
      location = { label: place.external.label, propertyId: null, street: null, distanceM: null, alternatives: (place.alternatives || []).slice(0, 3) };
      locationNote = 'The address is Google Maps\' answer for where the photo was taken. Check it before you submit.';
    } else if (place?.streets?.length || place?.street) {
      const st = place.street || place.streets[0];
      location = { label: st.name || st.label, propertyId: null, street: st.name || st.label, distanceM: st.distanceM ?? null, alternatives: [] };
      locationNote = 'The photo was taken on this street, but not close enough to one property to name it. Add the house number if you know it.';
    } else locationNote = 'The photo\'s location is not near any property in the council\'s register, so add the address yourself.';
  }

  // ---- what and how urgent: the council's AI, when it has one -------------------
  const base: PhotoReading = { description: null, typeId: null, typeName: null, typeCode: null, category: null, priority: null, isHazard: false, notAnIssue: false, location, locationNote, engine: 'none', aiNote: null };
  /* WHY, NOT JUST THAT (build 28). One sentence used to stand for every cause.
     The reason is the administrator's to act on; the resident is told what to
     do, and staff (opts.staff) are told the reason as well. */
  const diag = await deps.ai.diagnose(council).catch(() => ({ ok: false, reason: 'The AI settings could not be read.' }));
  if (!diag.ok) await deps.ai.recordPhoto?.(council, { ok: false, detail: diag.reason, model: (diag as any).photoModel ?? null, seconds: 0, bytes: Math.floor(original.length * 3 / 4) });
  if (!diag.ok) return { ...base, aiNote: dto?.staff ? `The AI did not read this photo: ${diag.reason} Choose the request type yourself.` : 'The council\'s AI could not read this photo, so choose the request type below and describe the problem.', aiReason: diag.reason } as any;
  /* WHICH COPY THE AI READS (build 37). The device draws a 1280 pixel JPEG of
     every photo; that copy is read first, because it is a fraction of the size
     (a phone photo is 3 to 5 MB, and uploading it to the AI is most of the time
     a read takes) and its type is certain. The original is read only when there
     is no copy. Its type is taken from its first bytes, not from what the
     browser called it: a PNG screenshot labelled image/jpeg, or an iPhone HEIC
     photo, is refused by the AI service outright. */
  const preview = stripB64(dto?.preview?.dataBase64);
  const sniffed = sniffImage(original);
  let data: string | null = null; let mediaType = 'image/jpeg';
  if (preview && preview.length <= MAX_VISION_B64 && sniffImage(preview)) { data = preview; mediaType = sniffImage(preview)!; }
  else if (sniffed && original.length <= MAX_VISION_B64) { data = original; mediaType = sniffed; }
  const recordAs = async (ok: boolean, detail: string | null, t0: number) => { await deps.ai.recordPhoto?.(council, { ok, detail, model: (diag as any).photoModel ?? null, seconds: (Date.now() - t0) / 1000, bytes: Math.floor((data || original).length * 3 / 4) }); };
  if (!data) {
    const why = !sniffed ? 'The photo is not a JPEG, PNG, WebP or GIF image (an iPhone HEIC photo, for example), and the app did not send a readable copy.' : 'The photo is larger than the AI accepts, and the app did not send a smaller copy.';
    await recordAs(false, why, Date.now());
    return { ...base, aiNote: dto?.staff ? `The AI did not read this photo: ${why} Choose the request type yourself.` : 'This photo could not be read by the council\'s AI, so choose the request type below and describe the problem.', aiReason: why } as any;
  }
  const types = await deps.types(council);
  if (!types.length) return { ...base, aiNote: 'There are no request types to choose from.' };
  const list = types.map((t) => `${t.code}: ${t.name}${t.category ? ` (${t.category})` : ''}`).join('\n');
  const sys = 'You are the intake assistant for an Australian local council. You are shown ONE photo a member of the public took to report a problem. '
    + 'Choose the single best request type CODE from the list for what the photo shows, or "NONE" if nothing fits or the photo does not show a council problem. '
    + 'Write a short, factual description of the problem for the council record (one or two sentences, Australian English, no dashes), describing only what is visible: the defect, its size and where it sits (road, footpath, nature strip, park). '
    + 'Never describe or identify people, faces or number plates, and never guess an address. '
    + 'Judge urgency: "urgent" for an immediate danger to people (exposed wires, a large hole in a traffic lane, a fallen tree across a road), "high" for a likely hazard soon, "normal" for an ordinary defect, "low" for cosmetic issues. '
    + 'Reply ONLY with compact JSON: {"typeCode":"CODE or NONE","description":"...","priority":"low|normal|high|urgent","isHazard":true|false,"notAnIssue":true|false}.';
  const usr = `Request types this person can lodge:\n${list}\n\nRead the photo and answer in the JSON shape given.`;
  const t0 = Date.now();
  const json: any = await deps.ai.completeJson(council, sys, usr, { maxTokens: 500, images: [{ mediaType, dataBase64: data }] }).catch(() => null);
  await recordAs(!!json, json ? null : (deps.ai.lastFailure(council) || 'The AI answered, but not in the shape asked for.'), t0);
  if (!json) { const why = deps.ai.lastFailure(council); return { ...base, aiNote: dto?.staff ? `The AI could not read this photo${why ? `: ${why}` : ' just now'}. Choose the request type yourself.` : 'The council\'s AI could not read this photo just now, so choose the request type below and describe the problem.', aiReason: why } as any; }
  const code = String(json.typeCode || '').trim();
  const t = code && code !== 'NONE' ? types.find((x) => x.code === code) || null : null;
  const description = typeof json.description === 'string' ? json.description.replace(/[\u2013\u2014]/g, ',').trim().slice(0, 600) || null : null;
  const priority = PRIORITIES.includes(String(json.priority)) ? json.priority : 'normal';
  return {
    ...base, engine: 'llm', description,
    typeId: t?.id || null, typeName: t?.name || null, typeCode: t?.code || null, category: t?.category || null,
    priority, isHazard: json.isHazard === true, notAnIssue: json.notAnIssue === true || (!t && code === 'NONE'),
    aiNote: t ? null : 'The AI could not match this photo to one of the request types, so choose the type yourself.',
  };
}

/** Build 37: a photo-sized test image (1024 by 768 pixels of varied colour, about
 *  the size of the copy the resident app sends), so Test the AI tries what a
 *  real report sends rather than one pixel. A PNG, built here with no library. */
export function testPhotoPng(width = 1024, height = 768): string {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf: Buffer) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'latin1'), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let seed = 12345; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed & 0xff; };
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1); raw[row] = 0;
    for (let x = 0; x < width; x++) { const i = row + 1 + x * 3; raw[i] = (x * 255 / width + rnd() / 4) & 0xff; raw[i + 1] = (y * 255 / height + rnd() / 4) & 0xff; raw[i + 2] = (128 + rnd() / 3) & 0xff; }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}
