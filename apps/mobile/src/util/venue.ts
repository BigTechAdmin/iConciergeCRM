import { Ionicons } from '../components/icons';

/** Amenity key → label + icon (mirrors the staff web map). */
export const AMENITIES: Record<string, { label: string; icon: keyof typeof Ionicons.glyphMap }> = {
  kitchen: { label: 'Kitchen', icon: 'restaurant-outline' },
  restroom: { label: 'Restroom', icon: 'body-outline' },
  tables: { label: 'Tables', icon: 'grid-outline' },
  chairs: { label: 'Chairs', icon: 'people-outline' },
  aircon: { label: 'Air Conditioning', icon: 'snow-outline' },
  av: { label: 'Audio Visual', icon: 'videocam-outline' },
  parking: { label: 'Parking', icon: 'car-outline' },
  disabled: { label: 'Disabled Access', icon: 'accessibility-outline' },
  wifi: { label: 'Wi-Fi', icon: 'wifi-outline' },
  stage: { label: 'Stage', icon: 'musical-notes-outline' },
  heating: { label: 'Heating', icon: 'flame-outline' },
  kiosk: { label: 'Kiosk', icon: 'storefront-outline' },
};

export const amenityLabel = (key: string) => AMENITIES[key]?.label || key;
export const amenityIcon = (key: string): keyof typeof Ionicons.glyphMap => AMENITIES[key]?.icon || 'checkmark-circle-outline';

// Re-exported rather than reimplemented: this used the DEVICE's locale, so the
// same balance read differently on two screens of the same app. See format.ts.
export { money } from './format';

/** Build an ISO datetime from a date (YYYY-MM-DD) + time (HH:MM), local-time. */
export function toIso(date: string, time: string): string | null {
  const d = (date || '').trim(); const t = (time || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^\d{1,2}:\d{2}$/.test(t)) return null;
  const iso = new Date(`${d}T${t.padStart(5, '0')}:00`);
  return isNaN(iso.getTime()) ? null : iso.toISOString();
}
