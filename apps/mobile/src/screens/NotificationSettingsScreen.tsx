import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { Ionicons } from '../components/icons';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, shadow, spacing, type, makeStyles, fs } from '../theme';
import { Screen } from '../components/Screen';
import { Banner, Button, EmptyState, Explainer, Lede, Loading } from '../components/ui';
import { switchTakesEnterToo, switchTakesSpaceToo, switchTargetStyle } from '../components/inputs';
import { portal } from '../api/portal';
import {
  NotificationCategoryPref, NotificationChannelPref, NotificationTopicPref,
  PushConfig, PushDevice, PushState,
} from '../api/types';
import { notificationIcon, notificationTint } from '../util/notify';
import { disablePush, enablePush, pushStatus } from '../util/push';
// Resolved per platform by Metro: the browser's wording in the exported PWA,
// the store build's in a binary, and neither bundle carries the other's. See
// the header of util/pushCopy.ts.
import { pushExplanation } from '../util/pushCopy';
import { useAuth } from '../auth/AuthContext';
import type { AppScreenProps } from '../navigation/types';

/**
 * Notification Settings — the resident's own consent, category by category.
 *
 * This screen is never hidden by the council's module switches. A resident who
 * cannot find the way to stop being messaged will unsubscribe by deleting the
 * app, so the door out stays open even where Notifications themselves are
 * switched off (the drawer entry carries no `module` key for the same reason).
 *
 * Consent is read at SEND time on the server, so a change here affects what
 * arrives next — it never removes something already delivered. That is why the
 * screen promises "you'll stop receiving" rather than "you won't see".
 *
 * The screen answers two different questions, and keeping them apart is what
 * makes it readable: the category switch is "do I want to hear about this?", and
 * the channel switches under it are "how should you tell me?". Nothing in the
 * second set can silence a category — the in-app copy is always delivered,
 * because it is the record of what the council said and where the resident goes
 * to answer "what was I told?". Turning the CATEGORY off is the one control that
 * stops everything at once, and the screen says so rather than leaving somebody
 * hunting for an in-app switch that deliberately does not exist.
 */
export function NotificationSettingsScreen({ navigation }: AppScreenProps<'NotificationSettings'>) {
  const { isModuleOn } = useAuth();
  const [cats, setCats] = useState<NotificationCategoryPref[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  /* Push is asked about separately from the preferences, because it is a
     different KIND of question: the categories are decisions stored on the
     council's server, this is the state of the device in the resident's hand
     (the browser's permission in the PWA, the operating system's in a store
     build). A slow or failed answer here must not hold up the rest of the
     screen — the card simply does not appear. */
  const [push, setPush] = useState<{ state: PushState; config: PushConfig | null } | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setError(null); setCats(await portal.notificationPreferences()); }
    catch (e: any) { setError(e?.message || 'Could not load your notification settings.'); setCats([]); }
    try { setPush(await pushStatus()); } catch { setPush({ state: 'unsupported', config: null }); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  /**
   * Turning alerts on for this device — the ONE place in the whole app that
   * raises a notification prompt, whether that prompt comes from the browser or
   * from the operating system.
   *
   * It is here, behind a switch the resident deliberately pressed on a screen
   * they navigated to, and nowhere else. A permission prompt on first load gets
   * "Block" from most people, and a blocked permission cannot be asked for
   * again from code: it is a permanent, silent end to the feature for that
   * resident. See the note at the top of src/util/push.ts, and the same
   * reasoning for Apple and Google at the top of src/util/nativePush.ts.
   */
  const togglePush = async (on: boolean) => {
    setPushBusy(true);
    setPushError(null);
    try {
      const r = on ? await enablePush() : await disablePush();
      if ((r as any).error) setPushError((r as any).error);
      // Re-read rather than trusting the returned state: enabling push changes
      // whether every category's push switch is reachable, and the server is the
      // one that knows.
      setPush(await pushStatus());
      setCats(await portal.notificationPreferences());
    } catch (e: any) {
      setPushError(e?.message || 'Could not change alerts on this device.');
    } finally {
      setPushBusy(false);
    }
  };

  const forgetDevice = async (d: PushDevice) => {
    try {
      await portal.removePushDevice(d.id);
      setPush(await pushStatus());
    } catch (e: any) {
      setPushError(e?.message || 'Could not remove that device.');
    }
  };

  /**
   * Every switch on this screen works the same way: draw the new state at once,
   * then save it.
   *
   * A toggle that waits for the network before it moves feels broken, and people
   * respond by tapping it again — which on a preference screen means saving the
   * opposite of what they wanted. So the flip is optimistic, and a failure puts
   * the switch back exactly where it was and says so, because silently keeping a
   * switch that reads "on" when the council has it "off" is the one outcome that
   * matters here.
   */
  const save = async (
    apply: (cur: NotificationCategoryPref[]) => NotificationCategoryPref[],
    call: () => Promise<unknown>,
  ) => {
    const before = cats || [];
    setCats(apply(before));
    try { setError(null); await call(); }
    catch (e: any) { setCats(before); setError(e?.message || 'Could not save that change. Please try again.'); }
  };

  const toggleCategory = (c: NotificationCategoryPref, enabled: boolean) =>
    save(
      (cur) => cur.map((x) => (x.id === c.id ? { ...x, enabled, chosen: true } : x)),
      () => portal.setNotificationPreference({ categoryId: c.id, enabled }),
    );

  const toggleTopic = (c: NotificationCategoryPref, t: NotificationTopicPref) =>
    save(
      (cur) => cur.map((x) => (x.id !== c.id ? x : {
        ...x,
        topics: x.topics.map((y) => (y.id === t.id ? { ...y, subscribed: !t.subscribed, chosen: true } : y)),
      })),
      () => portal.setNotificationPreference({ topicId: t.id, enabled: !t.subscribed }),
    );

  /**
   * Channels are always saved against the CATEGORY they were changed under, even
   * though the API would also accept an account-wide default. Somebody switching
   * "Text message" off inside Rates & payments is saying something about rates,
   * not about every notice the council will ever send — silently applying it
   * everywhere would quietly cancel choices they made on other cards.
   */
  const toggleChannel = (c: NotificationCategoryPref, ch: NotificationChannelPref, enabled: boolean) =>
    save(
      (cur) => cur.map((x) => (x.id !== c.id ? x : {
        ...x,
        channels: x.channels.map((y) => (y.channel === ch.channel ? { ...y, enabled, chosen: true } : y)),
      })),
      () => portal.setNotificationChannel({ categoryId: c.id, channel: ch.channel, enabled }),
    );

  return (
    <Screen title="Notification Settings" refreshing={refreshing} onRefresh={onRefresh}>
      {/* ---- ONE LINE OPEN, THE REST BY NAME ---------------------------------
          This screen opened with two paragraphs and then repeated the second of
          them once per category further down. Measured by
          db/shot-resident-sweep.mjs it carried 1,221 characters of prose, the
          most of any screen in the resident app, for a screen whose whole
          content is a column of switches.

          The sentence a resident needs before touching anything is the first
          one: a switch here stops future messages and leaves the ones they
          already have. Everything else is the answer to a question they have
          not asked yet, so it is put away behind a label that says what it is —
          the same arrangement, and the same component, as the staff app's
          Explainer. */}
      <Lede>
        Choose what the council can send you. Turning something off stops future messages of that kind, and anything
        already in your notifications stays there until you remove it.
      </Lede>
      <Explainer summary="Why there is no in-app switch">
        <Lede>
          Everything the council sends you always appears in this app, which is where your notifications are kept, so
          there is nothing to switch off there. Email and text messages are extra ways of being told the same thing.
          To stop hearing about something altogether, switch the whole category off.
        </Lede>
      </Explainer>

      <Banner kind="error">{error}</Banner>

      {/* Alerts on this device, ABOVE the categories. The order is the order of
          the questions: "can the council reach this phone at all?" has to be
          answered before "and about what?" means anything. */}
      {push && (
        <PushCard
          state={push.state}
          devices={push.config?.devices || []}
          busy={pushBusy}
          error={pushError}
          onToggle={togglePush}
          onForget={forgetDevice}
        />
      )}

      {cats === null ? (
        <Loading label="Loading your settings…" />
      ) : cats.length === 0 ? (
        <EmptyState
          icon={<Ionicons name="options-outline" size={44} color={colors.brandLight} />}
          title="Nothing to set up yet"
          body="Your council hasn’t published any notification categories."
        />
      ) : (
        cats.map((c) => (
          <CategoryCard
            key={c.id}
            c={c}
            onToggle={(v) => toggleCategory(c, v)}
            onToggleTopic={(t) => toggleTopic(c, t)}
            onToggleChannel={(ch, v) => toggleChannel(c, ch, v)}
            /* My Account is a module a council can switch off, and when it is
               off the Account screen is gone from the tile grid and the drawer.
               These "fix it under My Account" buttons were still drawn, and
               were the last unguarded way into it. Passing null keeps the
               EXPLANATION — which is the part the resident needs either way —
               and drops only the button that would go nowhere. */
            onOpenAccount={isModuleOn('account') ? () => navigation.navigate('Account') : null}
          />
        ))
      )}
    </Screen>
  );
}

/**
 * Alerts on this device. Drawn on BOTH platforms.
 *
 * Every state this can be in gets an honest, specific answer, because the FIX is
 * different for each one and "alerts are off" on its own leaves the resident with
 * nothing to do. The wording lives in util/pushCopy.ts, which Metro resolves per
 * platform, because almost none of those answers is true on both: a browser's
 * reasons are an http origin, a service worker and a site permission, and a
 * store build's are an operating-system permission and a device token.
 *
 * The `denied` case is the one that matters most, and it is the reason this card
 * is no longer web-only. Once a browser has recorded "blocked", or iOS has
 * recorded a refusal, the prompt will never be raised again no matter what this
 * app does, so the only honest thing to say is where the switch actually lives.
 * Pretending otherwise produces a resident tapping a switch that silently does
 * nothing.
 *
 * THIS USED TO RETURN NULL ON NATIVE, which was right while `util/push.ts` was
 * Web Push and nothing else: there was no browser to talk about and no
 * mechanism behind the switch. It is now the opposite of right. push.ts hands a
 * store build to the native path, so the card being absent meant the one thing a
 * per-council binary exists to do had no control anywhere in the app, and a
 * resident had no way to turn alerts on at all. db/nativeapptest.js fails if the
 * guard comes back.
 */
function PushCard({
  state, devices, busy, error, onToggle, onForget,
}: {
  state: PushState;
  devices: PushDevice[];
  busy: boolean;
  error: string | null;
  onToggle: (on: boolean) => void;
  onForget: (d: PushDevice) => void;
}) {
  const styles = useStyles();
  const on = state === 'on';
  /* The three states a press can actually change, and the list is the honesty
     rule of this screen written as code: `unsupported`, `insecure`,
     `unavailable` and `denied` are all states where flipping a switch could not
     possibly produce an alert, so no switch is drawn and the sentence beside the
     title is the whole answer. Adding one of them here would put back exactly
     the control this product refuses to ship. */
  const canToggle = state === 'on' || state === 'ready' || state === 'off';

  const explanation = pushExplanation(state);

  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <View style={[styles.badge, { backgroundColor: on ? colors.brandLight : colors.bg }]}>
          <Ionicons
            name={on ? 'notifications' : 'notifications-off-outline'}
            size={22}
            color={on ? colors.brand : colors.textDim}
          />
        </View>
        <View style={styles.fill}>
          <Text style={styles.name}>Alerts on this device</Text>
          <Text style={styles.desc}>{explanation}</Text>
        </View>
        {canToggle && (
          <Switch
            style={switchTargetStyle}
            value={on}
            disabled={busy}
            onValueChange={onToggle}
            trackColor={{ false: colors.line, true: colors.brandLight }}
            thumbColor={on ? colors.brand : colors.white}
            ios_backgroundColor={colors.line}
            accessibilityLabel="Alerts on this device"
            accessibilityState={{ checked: on, disabled: busy }}
            // Enter as well as Space. See switchTakesEnterToo in components/inputs.tsx.
            {...switchTakesEnterToo(() => { if (!busy) onToggle(!on); })}
          />
        )}
      </View>

      {!!error && <Text style={styles.pushError}>{error}</Text>}

      {/* Only shown when there is more than one, because with one device the
          list says nothing the switch above has not already said — and the whole
          reason the list exists is "which of these do I no longer have?". */}
      {devices.length > 1 && (
        <>
          <View style={styles.divider} />
          <Text style={styles.channelHead}>Devices getting alerts</Text>
          {devices.map((d) => (
            <View key={d.id} style={styles.deviceRow}>
              <Ionicons name="phone-portrait-outline" size={16} color={colors.textDim} />
              <Text style={styles.deviceName}>{d.deviceLabel || 'A device'}</Text>
              <Button title="Remove" variant="ghost" onPress={() => onForget(d)} style={styles.channelLink} />
            </View>
          ))}
          <Text style={styles.helper}>
            Removing a device stops alerts there. It doesn’t change anything else about your notifications.
          </Text>
        </>
      )}
    </View>
  );
}

/**
 * One category: the switch that decides whether the council may send this kind
 * of message at all, and the topics inside it.
 *
 * The category switch is the parent of the topics, not a peer of them — with it
 * off, nothing in the category is delivered no matter what the topic chips say.
 * Rather than silently rewriting the topics (which would throw away choices the
 * resident would have to make again when they switch the category back on), the
 * chips keep their state, go dim, stop responding, and the screen says plainly
 * why.
 */
function CategoryCard({
  c, onToggle, onToggleTopic, onToggleChannel, onOpenAccount,
}: {
  c: NotificationCategoryPref;
  onToggle: (enabled: boolean) => void;
  onToggleTopic: (t: NotificationTopicPref) => void;
  onToggleChannel: (ch: NotificationChannelPref, enabled: boolean) => void;
  /** Null when the council has My Account switched off — see the caller. */
  onOpenAccount: (() => void) | null;
}) {
  const styles = useStyles();
  const t = notificationTint(c.tone);
  // Defaulted rather than assumed: this screen is the resident's way OUT of being
  // messaged, so an older API that answers without a channel list must still
  // render the category switch rather than failing the whole screen.
  const channels = c.channels || [];
  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <View style={[styles.badge, { backgroundColor: c.enabled ? t.bg : colors.bg }]}>
          <Ionicons name={notificationIcon(c.icon)} size={22} color={c.enabled ? t.fg : colors.textDim} />
        </View>
        <View style={styles.fill}>
          <Text style={styles.name}>{c.name}</Text>
          {!!c.description && <Text style={styles.desc}>{c.description}</Text>}
        </View>
        <Switch
          style={switchTargetStyle}
          value={c.enabled}
          onValueChange={onToggle}
          // The thumb colour is set explicitly for Android, where the default is
          // a grey that reads as "disabled" even in the on position.
          trackColor={{ false: colors.line, true: colors.brandLight }}
          thumbColor={c.enabled ? colors.brand : colors.white}
          ios_backgroundColor={colors.line}
          accessibilityLabel={`${c.name} notifications`}
          accessibilityState={{ checked: c.enabled }}
          // Enter as well as Space. See switchTakesEnterToo in components/inputs.tsx.
          {...switchTakesEnterToo(() => onToggle(!c.enabled))}
        />
      </View>

      <View style={[styles.statusPill, c.enabled ? { backgroundColor: t.bg } : styles.statusPillOff]}>
        <View style={[styles.statusDot, { backgroundColor: c.enabled ? t.fg : colors.textDim }]} />
        <Text style={[styles.statusText, { color: c.enabled ? t.fg : colors.textDim }]}>
          {c.enabled ? 'Subscribed' : 'Not subscribed'}
        </Text>
      </View>

      {c.topics.length > 0 && (
        <>
          <View style={styles.divider} />
          <View style={styles.chips}>
            {c.topics.map((topic) => {
              const on = topic.subscribed;
              return (
                <Pressable
                  key={topic.id}
                  disabled={!c.enabled}
                  onPress={() => onToggleTopic(topic)}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: on, disabled: !c.enabled }}
                  // ---- Why aria-checked is written out by hand here ----------
                  // This chip is a Pressable, not a <Switch>: there is no native
                  // control underneath it to carry the state. React Native Web
                  // 0.19 sets role="switch" from accessibilityRole but does NOT
                  // translate accessibilityState.checked into aria-checked, so
                  // these 13 topic chips announced as switches with no on/off
                  // state at all — a resident using a screen reader could not
                  // tell which topics they were subscribed to. accessibilityState
                  // stays for the native builds; aria-checked is what the web
                  // build needs, and what an audit tool checks.
                  aria-checked={on}
                  aria-disabled={!c.enabled || undefined}
                  // Space as well as Enter. See switchTakesSpaceToo in
                  // components/inputs.tsx — the ARIA switch pattern specifies
                  // Space, and the native switches on this same screen take it.
                  {...switchTakesSpaceToo(() => { if (c.enabled) onToggleTopic(topic); })}
                  accessibilityLabel={topic.name}
                  style={({ pressed }) => [
                    styles.chip,
                    on ? { backgroundColor: t.bg, borderColor: t.bg } : styles.chipOff,
                    !c.enabled && styles.chipDim,
                    pressed && styles.pressed,
                  ]}
                >
                  {on && <Ionicons name="checkmark" size={13} color={t.fg} />}
                  <Text style={[styles.chipText, { color: on ? t.fg : colors.textDim }]}>{topic.name}</Text>
                </Pressable>
              );
            })}
          </View>
          {!c.enabled && (
            <Text style={styles.helper}>
              {c.name} is switched off, so none of these are sent — turn it back on to choose between them.
            </Text>
          )}
        </>
      )}

      {/* How to be told, under what to be told about — the order matters, because
          "how" is only a sensible question once the answer to "whether" is yes. */}
      {channels.length > 0 && (
        <>
          <View style={styles.divider} />
          {/* The sentence that used to sit here said, once per category, what
              the top of the screen now says once: that the app always gets the
              message and email and text are extra. With six categories on
              screen that was six near-identical paragraphs, and the difference
              between them was only the category's own name — which the heading
              above already carries. Removed rather than shortened: a reader
              comparing two statements of the same thing looks for the
              difference between them, and there was none. */}
          <Text style={styles.channelHead}>How we tell you about {c.name.toLowerCase()}</Text>
          {channels.map((ch) => (
            <ChannelRow
              key={ch.channel}
              ch={ch}
              categoryName={c.name}
              categoryOn={c.enabled}
              tone={t}
              onToggle={(v) => onToggleChannel(ch, v)}
              onOpenAccount={onOpenAccount}
            />
          ))}
        </>
      )}
    </View>
  );
}

/** What the council needs on file before a channel can reach anyone at all. */
const NEEDS_LABEL: Record<'email' | 'mobile' | 'device', string> = {
  email: 'an email address',
  mobile: 'a mobile number',
  // Never actually rendered — the push row explains itself, because unlike the
  // other two there is nothing for the resident to type in anywhere. Present so
  // the map is total and a future channel cannot fall through it silently.
  device: 'a device signed up for alerts',
};

/** The icon for each extra way of being told. */
const CHANNEL_ICON: Record<string, any> = {
  sms: 'chatbubble-ellipses-outline',
  push: 'notifications-outline',
  email: 'mail-outline',
};

/**
 * One extra way of being told: a label, a switch, and — when it cannot work —
 * the reason and the way to fix it.
 *
 * Two separate things can disable this switch, and they are not interchangeable.
 * `unreachable` means the council holds no email address or mobile number for
 * this resident, so the switch would promise a message that could never be sent;
 * the row says which detail is missing and offers the screen where it is added,
 * because "we can't text you" is only useful next to "here is where to fix it".
 * A switched-off CATEGORY disables it for the opposite reason — nothing in the
 * category is being sent at all — and there the choice is left standing exactly
 * as the resident set it, so switching the category back on restores it rather
 * than making them decide again.
 */
function ChannelRow({
  ch, categoryName, categoryOn, tone, onToggle, onOpenAccount,
}: {
  ch: NotificationChannelPref;
  categoryName: string;
  categoryOn: boolean;
  tone: { bg: string; fg: string };
  onToggle: (enabled: boolean) => void;
  /** Null when the council has My Account switched off — see the caller. */
  onOpenAccount: (() => void) | null;
}) {
  const styles = useStyles();
  // `blockedByAccount` is the third reason, and it is the one that used to be
  // invisible: "Receive email notifications" on My Account vetoes every email at
  // send time, so this switch could read "on" while nothing was ever sent. The
  // row now names the switch that is doing it and offers the screen it lives on.
  const blocked = !categoryOn || ch.unreachable || !!ch.blockedByAccount;
  const on = ch.enabled && !ch.unreachable && !ch.blockedByAccount;
  return (
    <View style={[styles.channelRow, blocked && styles.channelRowDim]}>
      <View style={[styles.channelIcon, { backgroundColor: on && categoryOn ? tone.bg : colors.bg }]}>
        <Ionicons
          name={CHANNEL_ICON[ch.channel] || 'mail-outline'}
          size={16}
          color={on && categoryOn ? tone.fg : colors.textDim}
        />
      </View>
      <View style={styles.fill}>
        <Text style={styles.channelLabel}>{ch.label}</Text>
        {/* Push, with nothing subscribed, is unreachable for a reason that has
            no equivalent in the other two channels: nothing is MISSING from the
            council's records, and there is nowhere to go and type it in. The fix
            is the switch at the top of this same screen, so the row points at it
            rather than at My Account, which would send the resident somewhere
            that cannot help them. */}
        {ch.channel === 'push' && ch.unreachable ? (
          <Text style={styles.channelNote}>
            Turn on “Alerts on this device” at the top of this screen first, then choose which kinds you want.
          </Text>
        ) : ch.unreachable ? (
          <>
            <Text style={styles.channelNote}>
              We don’t have {NEEDS_LABEL[ch.needs || 'email']} for you, so we can’t reach you this way yet.
            </Text>
            {onOpenAccount && (
              <Button
                title="Add it under My Account"
                variant="ghost"
                onPress={onOpenAccount}
                style={styles.channelLink}
              />
            )}
          </>
        ) : ch.blockedByAccount ? (
          <>
            <Text style={styles.channelNote}>
              You’ve switched email off for everything under My Account, so nothing is emailed to you.
            </Text>
            {onOpenAccount && (
              <Button
                title="Change it under My Account"
                variant="ghost"
                onPress={onOpenAccount}
                style={styles.channelLink}
              />
            )}
          </>
        ) : !categoryOn ? (
          <Text style={styles.channelNote}>{categoryName} is switched off, so nothing is sent this way.</Text>
        ) : null}
      </View>
      <Switch
        style={switchTargetStyle}
        value={on}
        disabled={blocked}
        onValueChange={onToggle}
        // Matching the category switch: Android's default thumb is a grey that
        // reads as "disabled" even when the switch is on.
        trackColor={{ false: colors.line, true: colors.brandLight }}
        thumbColor={on ? colors.brand : colors.white}
        ios_backgroundColor={colors.line}
        accessibilityLabel={`${ch.label} for ${categoryName}`}
        accessibilityState={{ checked: on, disabled: blocked }}
        // Enter as well as Space. See switchTakesEnterToo in components/inputs.tsx.
        {...switchTakesEnterToo(() => { if (!blocked) onToggle(!on); })}
      />
    </View>
  );
}

const useStyles = makeStyles(() => ({
  card: { backgroundColor: colors.card, borderRadius: radius.md, padding: spacing(4), marginBottom: spacing(3), ...shadow.card },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  badge: { width: 44, height: 44, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  name: { ...type.h3, color: colors.text },
  desc: { color: colors.textDim, fontSize: fs(12.5), lineHeight: 17, marginTop: 2 },
  statusPill: {
    flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start',
    borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 4, marginTop: spacing(3),
  },
  statusPillOff: { backgroundColor: colors.bg },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  statusText: { fontSize: fs(12), fontWeight: '700' },
  divider: { height: 1, backgroundColor: colors.line, marginVertical: spacing(3) },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    borderRadius: radius.pill, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 7,
    // A chip whose label is longer than the card is wide used to run off the
    // right-hand edge instead of wrapping: at 200% zoom "General Announcements"
    // ended 21px past the viewport with no page scroll to reach it
    // (WCAG 1.4.4, 1.4.10).
    maxWidth: '100%',
  },
  chipOff: { backgroundColor: colors.white, borderColor: colors.line },
  chipDim: { opacity: 0.72 },
  chipText: { fontSize: fs(13), fontWeight: '600', flexShrink: 1, minWidth: 0 },
  helper: { color: colors.textDim, fontSize: fs(12), lineHeight: 17, marginTop: spacing(3), fontStyle: 'italic' },
  channelHead: { ...type.label, color: colors.text },
  channelRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: spacing(3) },
  // Dimmed rather than hidden: a switch that vanishes leaves people wondering
  // whether the setting still exists, where a greyed one with a reason does not.
  channelRowDim: { opacity: 0.94 },
  channelIcon: { width: 30, height: 30, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  pushError: { color: colors.danger, fontSize: fs(12.5), lineHeight: 18, marginTop: spacing(2) },
  deviceRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: spacing(2) },
  deviceName: { flex: 1, fontSize: fs(13.5), color: colors.text },
  channelLabel: { fontSize: fs(14), fontWeight: '600', color: colors.text },
  channelNote: { color: colors.textDim, fontSize: fs(12), lineHeight: 17, marginTop: 2 },
  // A compact ghost button: it sits inside a sentence, so it must not carry the
  // full-width, 48-high weight of a form's primary action.
  channelLink: { alignSelf: 'flex-start', minHeight: 0, paddingVertical: 6, paddingHorizontal: 14, marginTop: 6 },
  /* moved from inline styles (Styling R3) */
  fill: { flex: 1 },
  pressed: { opacity: 0.75 },
}));
