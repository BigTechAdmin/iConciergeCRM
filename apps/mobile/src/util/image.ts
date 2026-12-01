import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';

export interface PickedImage {
  dataBase64: string;
  contentType: string;
  filename: string;
  uri: string;
  /** A small JPEG preview drawn on the phone, for the request list's card. */
  thumbBase64?: string;
  /** Where the camera said the photo was taken, when the phone reported it
   *  separately from the file (native apps; the web build keeps it in the file). */
  gps?: { lat: number; lng: number } | null;
  /** Build 53: when the file was last changed, as the device says (web). A photo
   *  taken a few minutes ago was taken where the resident is standing. */
  fileTime?: number | null;
}

/** A copy of a photo small enough for the council's AI to read (build 27), drawn
 *  on the device. Web only; anything that goes wrong answers undefined and the
 *  server reads the original instead. */
export async function webReadableCopy(uri: string, edge = 1280, maxBytes = 1_500_000): Promise<string | undefined> {
  if (Platform.OS !== 'web' || !uri) return undefined;
  try {
    const doc = (globalThis as any).document; const Img = (globalThis as any).Image;
    if (!doc || !Img) return undefined;
    const img: any = await new Promise((resolve, reject) => { const i = new Img(); i.onload = () => resolve(i); i.onerror = () => reject(new Error('no copy')); i.src = uri; });
    const w = img.naturalWidth || img.width; const h = img.naturalHeight || img.height;
    if (!w || !h) return undefined;
    const scale = Math.min(1, edge / Math.max(w, h));
    const canvas = doc.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale)); canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d'); if (!ctx) return undefined;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const q of [0.8, 0.65, 0.5]) {
      const b64 = String(canvas.toDataURL('image/jpeg', q)).replace(/^data:image\/jpeg;base64,/, '');
      if (b64 && !b64.startsWith('data:') && base64Bytes(b64) <= maxBytes) return b64;
    }
    return undefined;
  } catch { return undefined; }
}

/** The camera's position from expo-image-picker's EXIF, in either shape the two
 *  platforms use, or null. */
export function gpsFromExif(exif: any): { lat: number; lng: number } | null {
  if (!exif) return null;
  const g = exif.GPS || exif['{GPS}'] || exif;
  let lat = Number(g.GPSLatitude ?? g.Latitude); let lng = Number(g.GPSLongitude ?? g.Longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const latRef = String(g.GPSLatitudeRef ?? g.LatitudeRef ?? ''); const lngRef = String(g.GPSLongitudeRef ?? g.LongitudeRef ?? '');
  if (latRef === 'S' && lat > 0) lat = -lat;
  if (lngRef === 'W' && lng > 0) lng = -lng;
  return { lat, lng };
}

/**
 * A small JPEG preview of a photo, drawn on the device. Web only.
 *
 * A photo taken through a web page's camera button comes back from the browser
 * re-encoded, without the EXIF block that carries the camera's own little
 * preview, so the server had nothing small to show on the request card and
 * every card had to download the full original. A canvas can draw one here with
 * no library at all. The original is still sent untouched beside it: it is the
 * evidence, and it keeps any position the camera recorded.
 *
 * Anything that goes wrong answers undefined, and the card simply uses the
 * photo link as before. The server checks the preview again in any case.
 */
const THUMB_EDGE = 320;
const THUMB_MAX_BYTES = 60 * 1024;
async function webThumbnail(uri: string): Promise<string | undefined> {
  if (Platform.OS !== 'web' || !uri) return undefined;
  try {
    const doc = (globalThis as any).document;
    const Img = (globalThis as any).Image;
    if (!doc || !Img) return undefined;
    const img: any = await new Promise((resolve, reject) => {
      const i = new Img();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('no preview'));
      i.src = uri;
    });
    const w = img.naturalWidth || img.width; const h = img.naturalHeight || img.height;
    if (!w || !h) return undefined;
    const scale = Math.min(1, THUMB_EDGE / Math.max(w, h));
    const canvas = doc.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const q of [0.72, 0.55, 0.4]) {
      const b64 = String(canvas.toDataURL('image/jpeg', q)).replace(/^data:image\/jpeg;base64,/, '');
      if (b64 && !b64.startsWith('data:') && base64Bytes(b64) <= THUMB_MAX_BYTES) return b64;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * The largest attachment the council's API will accept
 * (PORTAL_MAX_IMAGE_BYTES, default 8 MB — see apps/api portal.service).
 *
 * Checked HERE, before anything is sent, because the alternative is what the
 * app used to do: upload the whole file — over mobile data, on a phone, with a
 * spinner running — and only then be told by the server that it was too big.
 * The resident paid for those megabytes and got nothing for them.
 *
 * The number is duplicated from the server on purpose. It is a client-side
 * COURTESY, not the rule: the server still enforces its own limit, so if a
 * council raises theirs the worst that happens is the app is politely
 * conservative until this constant catches up — never that an oversized file
 * gets through.
 */
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

/** Decoded byte length of a base64 string, without decoding it. */
export function base64Bytes(b64: string): number {
  const s = b64.replace(/^data:[^;]+;base64,/, '').replace(/[\r\n]/g, '');
  if (!s) return 0;
  const padding = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0;
  return Math.floor((s.length * 3) / 4) - padding;
}

const tooBigMessage = (bytes: number) =>
  `That file is ${(bytes / (1024 * 1024)).toFixed(1)} MB, and the council can accept up to ` +
  `${MAX_UPLOAD_BYTES / (1024 * 1024)} MB. Please choose a smaller one, or take the photo at a lower quality.`;

/** Read a web File into base64 (strips the data-URL prefix). */
function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error('Could not read that file.'));
    r.onload = () => resolve(String(r.result).replace(/^data:[^;]+;base64,/, ''));
    r.readAsDataURL(file);
  });
}

/** Web-only: open the native file picker via a hidden <input type=file>. */
function pickDocumentWeb(): Promise<PickedImage | null> {
  return new Promise((resolve, reject) => {
    try {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'application/pdf,image/*';
      input.onchange = async () => {
        const file = input.files && input.files[0];
        if (!file) { resolve(null); return; }
        // Size first, before reading. The browser already knows how big the file
        // is, so an oversized one is refused without ever being loaded into
        // memory or base64-encoded — a 40 MB scan would otherwise be read in
        // full, expanded by a third, and only then rejected.
        if (file.size > MAX_UPLOAD_BYTES) { reject(new Error(tooBigMessage(file.size))); return; }
        try {
          const dataBase64 = await readFileBase64(file);
          resolve({ dataBase64, contentType: file.type || 'application/octet-stream', filename: file.name || 'certificate', uri: '' });
        } catch (e) { reject(e); }
      };
      // If the dialog is dismissed no change fires — resolve null on window refocus.
      const onFocus = () => { setTimeout(() => { if (!input.files || !input.files.length) resolve(null); window.removeEventListener('focus', onFocus); }, 400); };
      window.addEventListener('focus', onFocus);
      input.click();
    } catch (e) { reject(e); }
  });
}

/**
 * Let the resident attach their certificate of currency. On the web this opens a
 * plain file picker that accepts a PDF or an image; on iOS/Android it uses the
 * photo picker (so the resident photographs the certificate). Returns the file as
 * base64 ready to POST, or null if cancelled.
 */
export async function pickDocument(): Promise<PickedImage | null> {
  if (Platform.OS === 'web') return pickDocumentWeb();
  return pickImage();
}

/* =============================================================================
 * THE CAMERA — the button this app's flagship journey was missing.
 *
 * The one thing this product is for is a resident standing over a pothole with
 * a phone in their hand. Until now the only way to attach a photograph was
 * `launchImageLibraryAsync`: the resident was shown their own photo library and
 * had to find "Take Photo" inside somebody else's picker, having first taken
 * the photograph in another app and come back. `launchCameraAsync` has been in
 * the dependency the whole time and was never called anywhere.
 *
 * ---- WHAT launchCameraAsync ACTUALLY DOES ON THE WEB BUILD -----------------
 *
 * This matters more than it would elsewhere, because the web build IS the
 * resident app: Start-Resident-App.bat serves the prebuilt PWA. Read out of
 * expo-image-picker's own web implementation
 * (node_modules/expo-image-picker/build/ExponentImagePicker.web.js), it is:
 *
 *     <input type="file" accept="image/*" capture="camera">
 *
 * So there is no Expo camera module on the web and nothing that can be
 * "unsupported": it is the browser's own file input with the `capture`
 * attribute set. On a PHONE browser that opens the camera directly, which is
 * exactly the behaviour wanted. On a DESKTOP browser the attribute is ignored
 * and the same file dialog opens as the library button — so a camera button
 * there is not broken, it is a second button doing the same thing under a name
 * that is not true. That is why `cameraAvailable()` hides it on a desktop
 * rather than offering it and hoping.
 *
 * Its permissions are the browser's: `requestCameraPermissionsAsync` on web
 * returns granted without asking anything, and the real prompt, if there is
 * one, comes from the browser when the input is activated. So on web we do not
 * ask first — for a second reason as well: expo's own documentation says the
 * picker must be opened "immediately in a user interaction ... otherwise the
 * browser will block the request without a warning", and an awaited permission
 * round trip in front of it is how a press stops counting as one.
 *
 * On iOS and Android it is the real camera, it needs the real permission, and
 * that permission is asked for HERE — at the moment the resident presses "Take
 * a photo" — rather than at launch. A refusal is not a dead end: the library
 * opens instead and the caller is handed a sentence saying why.
 * ===========================================================================*/

/**
 * Is offering "Take a photo" honest on this device?
 *
 * Native: always — a phone has a camera, and where it does not the OS picker
 * says so far better than a guess here would.
 *
 * Web: only where the `capture` attribute means anything, which in practice is
 * a touch device. `pointer: coarse` is the test browsers answer correctly for a
 * phone and a tablet and not for a laptop with a webcam, where `capture` is
 * ignored and the button would open the ordinary file dialog under a label
 * promising a camera. Anything unexpected (no matchMedia, a throw) answers
 * false, because the cost of being wrong is a button that does not do what it
 * says, and the library button is right beside it either way.
 */
export function cameraAvailable(): boolean {
  if (Platform.OS !== 'web') return true;
  try {
    const w = (globalThis as any)?.window;
    if (!w || typeof w.matchMedia !== 'function') return false;
    return !!w.matchMedia('(pointer: coarse)').matches;
  } catch {
    return false;
  }
}

/** What a camera attempt produced: the photo, and why it is not from the camera. */
export interface CameraPhoto {
  image: PickedImage | null;
  /**
   * Set when the camera could not be used and the photo library was opened
   * instead. It is a whole sentence because the caller shows it to the resident
   * in the screen's live-region banner — a fallback nobody is told about reads
   * as the button having done the wrong thing.
   */
  fellBackBecause?: string;
}

/**
 * Take a photo with the camera, asking for permission at the moment it is
 * needed and falling back to the library rather than dead-ending on a refusal.
 *
 * Returns `{ image: null }` when the resident simply cancelled, which is not an
 * error and must not be reported as one.
 */
export async function takePhoto(): Promise<CameraPhoto> {
  let fellBackBecause: string | undefined;

  // The web build asks nothing: see the note above. The browser owns this
  // permission, and an awaited round trip in front of the input is how a user
  // gesture stops being one.
  if (Platform.OS !== 'web') {
    let granted = false;
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      granted = perm.status === 'granted';
    } catch {
      granted = false;
    }
    if (!granted) {
      fellBackBecause = 'The camera is not available to this app, so we have opened your photos instead. '
        + 'You can turn the camera on for this app in Settings, or choose a photo you have already taken.';
    }
  }

  if (fellBackBecause) {
    const image = await pickImage();
    // Nothing chosen means they backed out of the library too, and there is
    // then nothing on screen for the sentence to explain.
    return { image, fellBackBecause: image ? fellBackBecause : undefined };
  }

  const res = await ImagePicker.launchCameraAsync({
    mediaTypes: ImagePicker.MediaTypeOptions.Images,
    base64: true,
    quality: 0.6,
  });
  if (res.canceled || !res.assets?.length) return { image: null };
  const a = res.assets[0];
  if (!a.base64) throw new Error('Could not read that photo — please try again.');
  // The same courtesy check the library path makes, and for the same reason: a
  // 48-megapixel phone camera can pass the council's limit even at quality 0.6,
  // and the resident should not pay for an upload the server will refuse.
  const bytes = base64Bytes(a.base64);
  if (bytes > MAX_UPLOAD_BYTES) throw new Error(tooBigMessage(bytes));
  return {
    image: {
      dataBase64: a.base64,
      contentType: a.mimeType || 'image/jpeg',
      filename: a.fileName || 'photo.jpg',
      uri: a.uri,
      thumbBase64: await webThumbnail(a.uri),
    },
  };
}

/**
 * Let the resident choose a photo from their library (works on iOS, Android and
 * the web preview). Returns the image as base64 ready to POST to the portal, or
 * null if they cancelled. Kept modest in size/quality so uploads stay quick.
 */
export async function pickImage(): Promise<PickedImage | null> {
  const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (perm.status !== 'granted' && perm.canAskAgain === false) {
    throw new Error('Photo access is turned off for this app. Enable it in Settings to attach a photo.');
  }
  const res = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ImagePicker.MediaTypeOptions.Images,
    base64: true,
    quality: 0.6,
    allowsMultipleSelection: false,
    exif: true,
  });
  if (res.canceled || !res.assets?.length) return null;
  const a = res.assets[0];
  if (!a.base64) throw new Error('Could not read that image — please try another.');
  // `quality: 0.6` keeps most phone photos well under the limit, but not a
  // 48-megapixel one or a screenshot of a PDF. Refuse it here rather than
  // spending the resident's mobile data on an upload the server will reject.
  const bytes = base64Bytes(a.base64);
  if (bytes > MAX_UPLOAD_BYTES) throw new Error(tooBigMessage(bytes));
  return {
    dataBase64: a.base64,
    contentType: a.mimeType || 'image/jpeg',
    gps: gpsFromExif((a as any).exif),
    filename: a.fileName || 'photo.jpg',
    uri: a.uri,
    thumbBase64: await webThumbnail(a.uri),
    fileTime: Number((a as any).file?.lastModified) || null,
  };
}

/**
 * Several photos at once from the library (crm-2026-11-06a). A waste booking
 * takes up to six, and choosing them one trip to the library at a time read
 * as "only one photo is possible". `limit` is how many more there is room for.
 * Each one gets the same size check as a single photo; one that is too big is
 * reported and the rest are still returned.
 */
export async function pickImages(limit: number): Promise<{ images: PickedImage[]; refused: string | null }> {
  if (limit <= 1) { const one = await pickImage(); return { images: one ? [one] : [], refused: null }; }
  const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (perm.status !== 'granted' && perm.canAskAgain === false) {
    throw new Error('Photo access is turned off for this app. Enable it in Settings to attach a photo.');
  }
  const res = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ImagePicker.MediaTypeOptions.Images,
    base64: true,
    quality: 0.6,
    allowsMultipleSelection: true,
    selectionLimit: limit,
  });
  if (res.canceled || !res.assets?.length) return { images: [], refused: null };
  const images: PickedImage[] = [];
  let refused: string | null = null;
  for (const a of res.assets.slice(0, limit)) {
    if (!a.base64) { refused = 'One of those photos could not be read, so it was left out.'; continue; }
    const bytes = base64Bytes(a.base64);
    if (bytes > MAX_UPLOAD_BYTES) { refused = tooBigMessage(bytes); continue; }
    images.push({ dataBase64: a.base64, contentType: a.mimeType || 'image/jpeg', filename: a.fileName || 'photo.jpg', uri: a.uri, thumbBase64: await webThumbnail(a.uri) });
  }
  if (res.assets.length > limit) refused = `Only ${limit} more photo${limit === 1 ? '' : 's'} could be added, so the rest were left out.`;
  return { images, refused };
}
