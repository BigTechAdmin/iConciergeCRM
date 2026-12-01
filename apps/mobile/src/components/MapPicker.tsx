import React, { useEffect, useMemo, useRef, useState } from 'react';
import { apiBase, COUNCIL_CODE } from '../config';
import { Image, PanResponder, Pressable, Text, View } from 'react-native';
import { Ionicons } from './icons';
import { colors, radius, makeStyles, fs } from '../theme';

/* =============================================================================
 * PICK THE SPOT ON A MAP (build 33, CRM compliance pack item 19)
 *
 * The resident drags the map (or taps a spot) until the pin sits on the
 * problem, then presses Use this spot. What happens next is exactly what Use my
 * location does: the point is matched to the nearest property in the council's
 * own register and shown for the resident to confirm, or kept as a point when
 * no property is close.
 *
 * Drawn from OpenStreetMap tiles with plain Image and PanResponder, so it needs
 * no map library, works the same in the web app and a phone build, and adds
 * nothing to install. The tiles come off the network, which the address search
 * and photos already need.
 * ===========================================================================*/
const TILE = 256;
const MIN_Z = 12, MAX_Z = 19;
const HEIGHT = 300;
const osmTile = (z: number, x: number, y: number) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
/* Build 53: the map the council chose. With Google Maps chosen, the tiles come
   from Google through the council's server (which holds the key); otherwise, or
   if Google is not working, from OpenStreetMap. Asked once per visit. */
let tilesAsked: Promise<{ url: string | null; attrib: string }> | null = null;
function whichTiles() {
  if (!tilesAsked) {
    tilesAsked = fetch(`${apiBase()}/api/maps/tiles/info`, { headers: { 'X-Council-Code': COUNCIL_CODE } })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: any) => (j?.provider === 'google' && j.tileUrl ? { url: `${apiBase()}${j.tileUrl}`, attrib: j.attribution || 'Map data © Google' } : { url: null, attrib: '© OpenStreetMap contributors' }))
      .catch(() => ({ url: null, attrib: '© OpenStreetMap contributors' }));
  }
  return tilesAsked;
}

/** Longitude and latitude to world pixels at a zoom (Web Mercator). */
function toPixel(lat: number, lng: number, z: number) {
  const scale = TILE * 2 ** z;
  const s = Math.min(Math.max(Math.sin((lat * Math.PI) / 180), -0.9999), 0.9999);
  return { x: ((lng + 180) / 360) * scale, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale };
}
function toLatLng(x: number, y: number, z: number) {
  const scale = TILE * 2 ** z;
  const lng = (x / scale) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / scale;
  return { lat: (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))), lng };
}

export function MapPicker({ start, onConfirm, onCancel }: {
  start: { lat: number; lng: number };
  onConfirm: (lat: number, lng: number) => void;
  onCancel: () => void;
}) {
  const styles = useStyles();
  const [tiles0, setTiles0] = useState<{ url: string | null; attrib: string }>({ url: null, attrib: '' });
  const [tilesReady, setTilesReady] = useState(false);
  useEffect(() => { let live = true; whichTiles().then((t) => { if (live) { setTiles0(t); setTilesReady(true); } }); return () => { live = false; }; }, []);
  const [z, setZ] = useState(17);
  const [centre, setCentre] = useState(start);
  const [width, setWidth] = useState(340);
  const dragFrom = useRef<{ x: number; y: number } | null>(null);
  const centreRef = useRef(centre); centreRef.current = centre;
  const zRef = useRef(z); zRef.current = z;
  const widthRef = useRef(width); widthRef.current = width;

  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: () => { dragFrom.current = toPixel(centreRef.current.lat, centreRef.current.lng, zRef.current); },
    onPanResponderMove: (_e, g) => {
      if (!dragFrom.current) return;
      setCentre(toLatLng(dragFrom.current.x - g.dx, dragFrom.current.y - g.dy, zRef.current));
    },
    onPanResponderRelease: (e, g) => {
      /* A tap rather than a drag moves the pin to where the finger was. */
      if (Math.abs(g.dx) < 4 && Math.abs(g.dy) < 4 && dragFrom.current) {
        const lx = (e.nativeEvent as any).locationX, ly = (e.nativeEvent as any).locationY;
        if (Number.isFinite(lx) && Number.isFinite(ly)) {
          setCentre(toLatLng(dragFrom.current.x + (lx - widthRef.current / 2), dragFrom.current.y + (ly - HEIGHT / 2), zRef.current));
        }
      }
      dragFrom.current = null;
    },
  }), []);

  const c = toPixel(centre.lat, centre.lng, z);
  const left = c.x - width / 2, top = c.y - HEIGHT / 2;
  const tiles: Array<{ key: string; uri: string; pos: { left: number; top: number } }> = [];
  const max = 2 ** z;
  for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + width) / TILE); tx++) {
    for (let ty = Math.floor(top / TILE); ty <= Math.floor((top + HEIGHT) / TILE); ty++) {
      if (ty < 0 || ty >= max) continue;
      const wx = ((tx % max) + max) % max;
      tiles.push({ key: `${z}/${tx}/${ty}`, uri: tiles0.url ? tiles0.url.replace('{z}', String(z)).replace('{x}', String(wx)).replace('{y}', String(ty)) : osmTile(z, wx, ty), pos: { left: tx * TILE - left, top: ty * TILE - top } });
    }
  }
  const zoom = (d: number) => setZ((v) => Math.min(MAX_Z, Math.max(MIN_Z, v + d)));

  return (
    <View style={styles.wrap}>
      <Text style={styles.help}>Drag the map, or tap the spot, until the pin is on the problem.</Text>
      <View style={styles.map} onLayout={(e) => setWidth(Math.max(200, Math.round(e.nativeEvent.layout.width)))} {...pan.panHandlers}
        accessible accessibilityLabel="Map. Drag to move the pin, or use the buttons below.">
        {tilesReady && tiles.map((t) => <Image key={t.key} source={{ uri: t.uri }} style={[styles.tile, t.pos]} accessibilityIgnoresInvertColors />)}
        <View pointerEvents="none" style={styles.pinWrap}><Ionicons name="location" size={40} color={colors.danger} /></View>
        <Text style={styles.attrib}>{tiles0.attrib}</Text>
      </View>
      <View style={styles.row}>
        <Pressable style={styles.small} onPress={() => zoom(1)} accessibilityRole="button" accessibilityLabel="Zoom in"><Text style={styles.smallText}>+</Text></Pressable>
        <Pressable style={styles.small} onPress={() => zoom(-1)} accessibilityRole="button" accessibilityLabel="Zoom out"><Text style={styles.smallText}>−</Text></Pressable>
        <View style={styles.flex} />
        <Pressable style={styles.secondary} onPress={onCancel} accessibilityRole="button"><Text style={styles.secondaryText}>Cancel</Text></Pressable>
        <Pressable style={styles.primary} onPress={() => onConfirm(Math.round(centre.lat * 1e6) / 1e6, Math.round(centre.lng * 1e6) / 1e6)} accessibilityRole="button">
          <Text style={styles.primaryText}>Use this spot</Text>
        </Pressable>
      </View>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  wrap: { marginTop: 10, gap: 8 },
  help: { color: colors.textDim, fontSize: fs(14) },
  map: { height: HEIGHT, borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.subtle, borderWidth: 1, borderColor: colors.border, position: 'relative' },
  tile: { position: 'absolute', width: TILE, height: TILE },
  pinWrap: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', paddingBottom: 40 },
  attrib: { position: 'absolute', right: 4, bottom: 2, fontSize: fs(10), color: colors.text, backgroundColor: colors.white, paddingHorizontal: 4, opacity: 0.85 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  flex: { flex: 1 },
  small: { minWidth: 48, minHeight: 48, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.brand, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.white },
  smallText: { color: colors.brand, fontSize: fs(22), fontWeight: '700' },
  primary: { minHeight: 48, borderRadius: radius.pill, paddingHorizontal: 18, justifyContent: 'center', backgroundColor: colors.brand },
  primaryText: { color: colors.onBrand, fontWeight: '700', fontSize: fs(15) },
  secondary: { minHeight: 48, borderRadius: radius.pill, paddingHorizontal: 16, justifyContent: 'center', backgroundColor: colors.white, borderWidth: 1, borderColor: colors.brand },
  secondaryText: { color: colors.brand, fontWeight: '700', fontSize: fs(15) },
}));
