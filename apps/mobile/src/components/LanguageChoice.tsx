import React, { useEffect, useState } from 'react';
import { Platform, View } from 'react-native';
import { Select } from './inputs';
import { portal } from '../api/portal';
import { currentLanguage, offeredLanguages, onLanguageChange, refreshLanguages, setLanguage } from '../i18n/domTranslate';

/* =============================================================================
 * CHOOSING A LANGUAGE (build 22), on the sign-in screen and in My Account.
 * Each language is named in its own script, so a resident who cannot read
 * English can still find theirs. Signed in, the choice is saved on their
 * account and follows them to another device.
 * ===========================================================================*/
export function LanguageChoice({ signedIn = false }: { signedIn?: boolean }) {
  const [langs, setLangs] = useState(offeredLanguages());
  const [cur, setCur] = useState(currentLanguage());
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const off = onLanguageChange((c) => { setCur(c); setLangs(offeredLanguages()); });
    refreshLanguages().then(setLangs).catch(() => undefined);
    if (signedIn) portal.myLanguage().then((r: any) => { if (r?.language && r.language !== currentLanguage()) setLanguage(r.language); }).catch(() => undefined);
    return off;
  }, [signedIn]);
  if (Platform.OS !== 'web' || langs.length < 2) return null;
  const options = [{ value: 'en', label: 'English' }, ...langs.filter((l) => l.code !== 'en').map((l) => ({ value: l.code, label: l.nativeName }))];
  const choose = (code: string | null) => {
    if (!code) return;
    setLanguage(code);
    if (signedIn) portal.setMyLanguage(code).catch(() => undefined);
  };
  return (
    <View>
      <Select label="Language" value={cur} options={options} onChange={choose} />
    </View>
  );
}
