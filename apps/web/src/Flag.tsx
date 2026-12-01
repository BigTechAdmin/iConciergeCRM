/* =============================================================================
 * A FLAG BESIDE A LANGUAGE (build 39, Changes for Claude version 9).
 *
 * Drawn from the SVG flags the app carries (public/flags), not emoji: Windows
 * draws a flag emoji as two letters, so on a council desktop "🇦🇺" reads "AU".
 * The flag is decoration beside the language's own name, so it has no alt text
 * of its own and the name is still what a screen reader reads.
 * ===========================================================================*/
export const FLAG_CODES: Array<{ code: string; name: string }> = [
  { code: 'au', name: 'Australia' }, { code: 'gb', name: 'United Kingdom' }, { code: 'nz', name: 'New Zealand' },
  { code: 'sa', name: 'Saudi Arabia' }, { code: 'lb', name: 'Lebanon' }, { code: 'cn', name: 'China' }, { code: 'tw', name: 'Taiwan' },
  { code: 'hk', name: 'Hong Kong' }, { code: 'vn', name: 'Vietnam' }, { code: 'gr', name: 'Greece' }, { code: 'it', name: 'Italy' },
  { code: 'kr', name: 'Korea' }, { code: 'in', name: 'India' }, { code: 'np', name: 'Nepal' }, { code: 'es', name: 'Spain' },
  /* Build 58 (Changes v18): French, Japanese, German and Portuguese. */
  { code: 'fr', name: 'France' }, { code: 'jp', name: 'Japan' }, { code: 'de', name: 'Germany' }, { code: 'pt', name: 'Portugal' }, { code: 'br', name: 'Brazil' },
  { code: 'un', name: 'No country (a neutral mark)' },
];
const BASE = (import.meta as any).env?.BASE_URL || '/';
export function Flag({ code, className }: { code?: string | null; className?: string }) {
  if (!code || !FLAG_CODES.some((f) => f.code === code)) return <span className={`lg-flag lg-flag--none${className ? ' ' + className : ''}`} aria-hidden="true" />;
  return <img className={`lg-flag${className ? ' ' + className : ''}`} src={`${BASE}flags/${code}.svg`} alt="" aria-hidden="true" width={20} height={14} />;
}
