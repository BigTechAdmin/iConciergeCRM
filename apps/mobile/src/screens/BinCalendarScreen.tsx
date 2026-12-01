import React, { useCallback, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { colors, radius, spacing, type, makeStyles, fs } from '../theme';
import { Banner, Card, EmptyState, Loading } from '../components/ui';
import { ContactCouncilButton } from '../components/ContactLink';
import { Ionicons } from '../components/icons';
import { Screen } from '../components/Screen';
import { Calendar, type CalendarDot } from '../components/Calendar';
import { BinContents, Lid, NextCollections, whenWords } from '../components/BinDays';
import { portal } from '../api/portal';
import type { BinCollection } from '../api/types';
import type { AppScreenProps } from '../navigation/types';

/* =============================================================================
 * MY BIN DAYS - the whole year, for one property.
 *
 * ========================== WHY IT FETCHES ONCE ==============================
 *
 * The council publishes a window (its own setting, usually twelve months) and
 * this asks for the lot in one request, then draws whichever month is on
 * screen from what it already has. A month-at-a-time fetch would be a spinner
 * every time somebody taps the arrow, on a phone, outside, standing next to a
 * bin. The whole year for one property is a few hundred small objects.
 *
 * It also means paging BACKWARDS works, which matters more than it sounds:
 * "was that collected last Tuesday or did I miss it" is a real question, and
 * the generator answers it, so the screen lets you ask.
 *
 * ====================== WHAT IT DOES NOT CLAIM TO KNOW =======================
 *
 * A property with no kerbside service recorded says exactly that and offers the
 * council's contact route. It does NOT fall back to a guess, because a wrong
 * bin day in front of a resident is the one failure this module exists to
 * prevent: they put the bins out, the truck does not come, and they ring.
 * ===========================================================================*/

export function BinCalendarScreen({ route }: AppScreenProps<'BinCalendar'>) {
  const styles = useStyles();
  const { id, address } = route.params;
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const today = new Date();
  const [month, setMonth] = useState({ y: today.getFullYear(), m: today.getMonth() });
  const [selected, setSelected] = useState<string | null>(null);

  /* THE WHOLE PUBLISHED RANGE, NOT THE DEFAULT FIVE WEEKS.
     This asked for the collections with no window, and the server's default is
     last week to four weeks ahead. So paging the calendar back one month or
     forward two gave a grid of blank days, and tapping any of them said "No
     collection that day" - which reads as "the council has no record", not as
     "we did not load it".
     The header on this screen already states the intent: asking for the lot in
     one request is what makes paging BACKWARDS work, and "was that collected last
     Tuesday or did I miss it" is the question this screen exists to answer. It
     was the one question it could not answer.
     A year behind and a year ahead. The server clamps both ends to what the
     council has actually published, so asking for more than exists costs nothing
     and returns what there is. */
  const load = useCallback(async () => {
    try {
      setError(null);
      const now = new Date();
      const iso = (dt: Date) => dt.toISOString().slice(0, 10);
      const from = iso(new Date(now.getFullYear() - 1, now.getMonth(), 1));
      const to = iso(new Date(now.getFullYear() + 1, now.getMonth() + 1, 0));
      setData(await portal.propertyCollections(id, from, to));
    } catch (e: any) {
      setError(e?.message || 'Could not load your bin days.');
      setData({ collections: [], next: [], unserviced: false, failed: true });
    }
  }, [id]);

  useFocusEffect(useCallback(() => { load(); }, [load]));
  const onRefresh = async () => { setRefreshing(true); await load(); setRefreshing(false); };

  const all: BinCollection[] = data?.collections ?? [];

  /* One entry per day, in the order the bins are listed on the service, so the
     dots on the calendar and the list underneath always read the same way. */
  const byDay = useMemo(() => {
    const m: Record<string, BinCollection[]> = {};
    for (const c of all) (m[c.date] ||= []).push(c);
    return m;
  }, [all]);

  const dots = useMemo(() => {
    const m: Record<string, CalendarDot[]> = {};
    for (const [date, cs] of Object.entries(byDay)) {
      m[date] = cs.map((c) => ({ colour: c.lidColour, label: c.shortName }));
    }
    return m;
  }, [byDay]);

  /* The bins on this service, each one once: the "what goes in which bin" list
     at the bottom. Taken from the collections rather than asked for separately,
     so it cannot describe a bin this property does not have. */
  const bins = useMemo(() => {
    const seen = new Map<string, BinCollection>();
    for (const c of all) if (!seen.has(c.binTypeId)) seen.set(c.binTypeId, c);
    return [...seen.values()];
  }, [all]);

  const chosen = selected ? (byDay[selected] ?? []) : [];

  if (!data && !error) return <Screen title="My Bin Days"><Loading label="Loading your bin days…" /></Screen>;

  return (
    <Screen title="My Bin Days" refreshing={refreshing} onRefresh={onRefresh}>
      <Banner kind="error">{error}</Banner>

      <Card>
        <Text style={styles.addr} numberOfLines={2}>{data?.address || address}</Text>
        {!!data?.zone?.name && (
          <Text style={styles.round}>
            {data.zone.name}{data?.serviceType?.name ? ` · ${data.serviceType.name}` : ''}
          </Text>
        )}
      </Card>

      {data?.unserviced ? (
        <>
          <EmptyState
            icon={<Ionicons name="trash-outline" size={44} color={colors.brandLight} />}
            title="No kerbside collection recorded"
            body={'The council has no bin round recorded against this address. If your bins are collected, contact the council and they will put it right. '
              + 'We would rather say nothing than tell you the wrong day.'}
          />
          {/* The sentence says to contact the council, and this is one of the
              likelier screens on which somebody actually will: a resident whose
              bins ARE collected is reading an app that says they are not. Until
              now that instruction was a full stop. */}
          <ContactCouncilButton />
        </>
      ) : all.length === 0 ? (
        <EmptyState
          icon={<Ionicons name="calendar-outline" size={44} color={colors.brandLight} />}
          title="No collections published yet"
          body="The council has not published a calendar for this address yet. Pull down to check again."
        />
      ) : (
        <>
          {(data?.next?.length ?? 0) > 0 && (
            <Card style={styles.top3}>
              <Text style={styles.section}>Next collection</Text>
              <NextCollections items={data.next} />
            </Card>
          )}

          <Card style={styles.top3}>
            {/* Past days stay selectable. "Was it collected last Tuesday" is a
                real question and the calendar knows the answer. */}
            <Calendar
              month={month}
              onMonthChange={(m) => { setMonth(m); setSelected(null); }}
              selected={selected}
              onSelect={(d) => setSelected(d === selected ? null : d)}
              dots={dots}
              allowPast
            />
          </Card>

          <Card style={styles.top3}>
            <Text style={styles.section}>
              {selected ? whenWords(selected) : 'Tap a day'}
            </Text>
            {!selected ? (
              <Text style={styles.hint}>Tap any day on the calendar to see which bins go out.</Text>
            ) : chosen.length === 0 ? (
              <Text style={styles.hint}>No collection that day.</Text>
            ) : (
              chosen.map((c) => (
                <View key={c.binTypeId} style={styles.dayBin}>
                  <View style={styles.dayBinHead}>
                    <Lid colour={c.lidColour} size={16} />
                    <Text style={styles.dayBinName}>{c.name}</Text>
                  </View>
                  {!!c.changeReason && (
                    <Text style={styles.moved}>
                      Moved{c.movedFrom ? ` from ${new Date(c.movedFrom + 'T00:00:00').toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' })}` : ''}: {c.changeReason}
                    </Text>
                  )}
                  <BinContents bin={c} />
                </View>
              ))
            )}
          </Card>

          <Card style={styles.cardTopBottom}>
            <Text style={styles.section}>Your bins</Text>
            {bins.map((b) => (
              <View key={b.binTypeId} style={styles.dayBin}>
                <View style={styles.dayBinHead}>
                  <Lid colour={b.lidColour} size={16} />
                  {/* The colour in words as well as in colour: this is the line
                      somebody reads off a printed calendar, or hears. */}
                  <Text style={styles.dayBinName}>{b.name}{b.lidColourName ? ` (${b.lidColourName} lid)` : ''}</Text>
                </View>
                <BinContents bin={b} />
              </View>
            ))}
          </Card>
        </>
      )}
    </Screen>
  );
}

const useStyles = makeStyles(() => ({
  addr: { ...type.h3, color: colors.text },
  round: { color: colors.textDim, fontSize: fs(13), marginTop: 3 },
  section: { color: colors.text, fontSize: fs(13), fontWeight: '800', marginBottom: 6 },
  hint: { color: colors.textDim, fontSize: fs(13), lineHeight: 19 },
  dayBin: { paddingVertical: 9, borderTopWidth: 1, borderTopColor: colors.line },
  dayBinHead: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  dayBinName: { flex: 1, color: colors.text, fontSize: fs(14), fontWeight: '600' },
  moved: { color: colors.warn, fontSize: fs(12.5), lineHeight: 18, marginTop: 5 },
  wrap: { borderRadius: radius.md },
  /* moved from inline styles (Styling R3) */
  top3: { marginTop: spacing(3) },
  cardTopBottom: { marginTop: spacing(3), marginBottom: spacing(4) },
}));
