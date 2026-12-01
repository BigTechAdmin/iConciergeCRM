import React, { useCallback, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { Banner, Loading } from '../components/ui';
import { Screen } from '../components/Screen';
import { DynamicForm } from '../lowcode/DynamicForm';
import { portal } from '../api/portal';
import { ScreenDef } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/**
 * Runtime host for a metadata-driven screen. It asks the portal for the current
 * PUBLISHED definition of a screen by key and renders it — so when an admin
 * publishes a new version, this screen shows it on next open, with no app build.
 */
export function DynamicScreen({ route }: AppScreenProps<'DynamicScreen'>) {
  const { key, title } = route.params;
  const [def, setDef] = useState<ScreenDef | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const load = useCallback(async () => {
    try { setError(null); setDef(await portal.screen(key)); }
    catch (e: any) { setError(e?.message || 'This screen is not available right now.'); }
  }, [key, reloadKey]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  return (
    <Screen title={title || def?.name || 'Form'}>
      <Banner kind="error">{error}</Banner>
      {!def && !error ? (
        <Loading label="Loading…" />
      ) : def ? (
        <DynamicForm key={def.version} def={def} onDone={() => setReloadKey((k) => k + 1)} />
      ) : null}
    </Screen>
  );
}
