import { useEffect } from 'react';
import { Platform } from 'react-native';
import { portal } from '../api/portal';
import { currentLanguage, refreshLanguages, setLanguage } from '../i18n/domTranslate';

/* Signed in, the language saved on the resident's account is applied, so the
 * choice they made on another device follows them (build 22). */
export function ResidentLanguageSync() {
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    refreshLanguages().then(() => portal.myLanguage()).then((r: any) => { if (r?.language && r.language !== currentLanguage()) setLanguage(r.language); }).catch(() => undefined);
  }, []);
  return null;
}
