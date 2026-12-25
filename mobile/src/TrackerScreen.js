import { useCallback, useEffect, useRef, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getIncident, mediaUrl, savedCodes } from './api';
import { catColor, colors } from './theme';

const usd = (c) => (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const when = (iso) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
// The agency pays the contractor directly; the contractor then pays SAT.ai's 1% fee.
const PAY = {
  awarded: 'Awarded, work underway', work_submitted: 'Work done, waiting for approval', approved: 'Approved, agency paying the contractor',
  city_paid: 'Contractor paid by the agency', fee_billing: 'Contractor paid by the agency', fee_billed: 'Contractor paid by the agency', fee_paid: 'Contractor paid by the agency',
  pending_funding: 'Awarded, work underway', funding: 'Processing payment', funding_pending: 'Waiting for payment confirmation', funded: 'Awarded, work underway', releasing: 'Releasing payment', paid_out: 'Paid',
};

// Real-Time Incident Tracker. React Native has no built-in EventSource, so this polls every 4 s while
// a report is open. For true push, use a library such as react-native-sse against /api/incidents/:code/stream,
// and Expo push notifications for background updates.
export default function TrackerScreen({ initialCode }) {
  const [code, setCode] = useState(initialCode || '');
  const [active, setActive] = useState(initialCode || '');
  const [saved, setSaved] = useState([]);
  const [t, setT] = useState(null);
  const [error, setError] = useState('');
  const timer = useRef(null);

  useEffect(() => { savedCodes().then(setSaved); }, [active]);
  useEffect(() => { if (initialCode) { setCode(initialCode); setActive(initialCode); } }, [initialCode]);

  const load = useCallback(async (c) => {
    try { setT(await getIncident(c)); setError(''); } catch (e) { setError(e.message); setT(null); }
  }, []);

  useEffect(() => {
    clearInterval(timer.current);
    if (!active) return undefined;
    load(active);
    timer.current = setInterval(() => load(active), 4000);
    return () => clearInterval(timer.current);
  }, [active, load]);

  return (
    <ScrollView contentContainerStyle={s.wrap} keyboardShouldPersistTaps="handled">
      <Text style={s.h1}>Track a report</Text>
      <View style={s.row}>
        <TextInput style={[s.input, { flex: 1 }]} value={code} onChangeText={setCode} placeholderTextColor={colors.placeholder} placeholder="SAT-XXXX-XXXX" autoCapitalize="characters" autoCorrect={false} />
        <Pressable style={s.btn} onPress={() => setActive(code.trim().toUpperCase())} accessibilityRole="button"><Text style={s.btnText}>Show</Text></Pressable>
      </View>
      {!active && saved.length > 0 && (
        <View style={{ marginTop: 18 }}>
          <Text style={s.h2}>Your recent reports</Text>
          {saved.map((c) => <Pressable key={c} onPress={() => { setCode(c); setActive(c); }}><Text style={s.link}>{c}</Text></Pressable>)}
        </View>
      )}
      {!!error && <Text style={s.error} accessibilityRole="alert">{error}</Text>}

      {t && (
        <View style={{ marginTop: 18 }}>
          <Text style={s.h1}>{t.category_label || 'Report received'}</Text>
          <View style={s.pillRow}>
            {t.category && <View style={s.chip}><View style={[s.dot, { backgroundColor: catColor[t.category] }]} /><Text style={s.chipText}>{t.category_label}</Text></View>}
            <Text style={s.status}>{t.status_label}</Text>
          </View>
          <Text style={s.meta}>{t.code}{t.address ? `, ${t.address}` : ''}</Text>
          {!!t.department && <Text style={s.meta}>Handled by {t.department}, {t.jurisdiction}</Text>}
          {t.emergency && <Text style={s.error}>This looks urgent. Staff have been alerted. If anyone is in danger, call 911.</Text>}
          {t.terminal === 'duplicate' && <Text style={s.note}>Someone already reported this spot, so yours was linked to theirs.</Text>}

          <View style={{ marginTop: 18 }}>
            {t.steps.map((st, i) => {
              const last = i === t.steps.length - 1;
              return (
                <View key={st.key} style={s.stepRow}>
                  <View style={s.rail}>
                    <View style={[s.marker, st.state === 'done' && s.markerDone, st.state === 'current' && s.markerCurrent]} />
                    {!last && <View style={[s.line, st.state === 'done' ? s.lineDone : s.lineTodo]} />}
                  </View>
                  <View style={{ flex: 1, paddingBottom: 18 }}>
                    <Text style={[s.stepLabel, st.state === 'todo' && { color: colors.ink2, fontWeight: '600' }]}>{st.label}</Text>
                    {st.key === 'bidding' && t.bidding && <Text style={s.meta}>{t.bidding.bids} proposal{t.bidding.bids === 1 ? '' : 's'} received</Text>}
                  </View>
                </View>
              );
            })}
          </View>

          {t.contract && (
            <View style={s.box}>
              <Text style={s.h2}>Repair contract</Text>
              <Text style={s.p}>{t.contract.vendor_name}</Text>
              <Line k="Contract amount" v={usd(t.contract.amount_cents)} />
              <Line k="Platform fee (1%, paid by the contractor)" v={usd(t.contract.fee_cents)} />
              <Line k="Payment" v={PAY[t.contract.status] || t.contract.status} />
            </View>
          )}

          {t.media.length > 0 && <ScrollView horizontal style={{ marginTop: 14 }}>{t.media.filter((m) => m.kind === 'image').map((m) => <Image key={m.url} source={{ uri: mediaUrl(m.url) }} style={s.photo} />)}</ScrollView>}

          <Text style={[s.h2, { marginTop: 18 }]}>What happened</Text>
          {[...t.events].reverse().map((e, i) => (
            <View key={`${e.at}-${i}`} style={s.event}><Text style={s.meta}>{when(e.at)}</Text><Text style={s.p}>{e.message}</Text></View>
          ))}
        </View>
      )}
    </ScrollView>
  );
}

const Line = ({ k, v }) => (<View style={s.line2}><Text style={s.meta}>{k}</Text><Text style={s.val}>{v}</Text></View>);

const s = StyleSheet.create({
  wrap: { padding: 20, paddingBottom: 60 },
  h1: { fontSize: 28, fontWeight: '800', color: colors.ink, marginBottom: 8 },
  h2: { fontSize: 19, fontWeight: '800', color: colors.ink, marginBottom: 6 },
  p: { fontSize: 16, color: colors.ink },
  meta: { fontSize: 14, color: colors.ink2, marginTop: 2 },
  row: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  input: { backgroundColor: colors.white, borderWidth: 2, borderColor: colors.ink2, borderRadius: 6, padding: 12, fontSize: 16 },
  btn: { backgroundColor: colors.yellow, borderWidth: 2, borderColor: colors.ink, borderRadius: 6, paddingVertical: 12, paddingHorizontal: 18 },
  btnText: { fontWeight: '800', color: colors.ink },
  link: { color: colors.signDeep, textDecorationLine: 'underline', fontSize: 17, paddingVertical: 6 },
  error: { color: colors.red, marginTop: 12, fontWeight: '600' },
  note: { backgroundColor: colors.white, borderLeftWidth: 6, borderLeftColor: colors.yellow, padding: 10, marginTop: 10 },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 6 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.white, borderWidth: 1.5, borderColor: colors.line, borderRadius: 99, paddingVertical: 3, paddingHorizontal: 10 },
  chipText: { fontWeight: '600', fontSize: 13 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  status: { backgroundColor: colors.ink, color: colors.white, fontWeight: '800', paddingVertical: 3, paddingHorizontal: 10, borderRadius: 6, overflow: 'hidden' },
  stepRow: { flexDirection: 'row' },
  rail: { width: 28, alignItems: 'center' },
  marker: { width: 20, height: 20, borderRadius: 10, borderWidth: 3, borderColor: colors.gray, backgroundColor: colors.white },
  markerDone: { backgroundColor: colors.sign, borderColor: colors.sign },
  markerCurrent: { backgroundColor: colors.yellow, borderColor: colors.ink },
  line: { flex: 1, width: 0, borderLeftWidth: 4, marginTop: 2 },
  lineDone: { borderLeftColor: colors.sign },
  lineTodo: { borderLeftColor: colors.gray, borderStyle: 'dashed' },
  stepLabel: { fontSize: 17, fontWeight: '800', color: colors.ink },
  box: { backgroundColor: colors.white, borderWidth: 2, borderColor: colors.ink, borderRadius: 10, padding: 14, marginTop: 8 },
  line2: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3 },
  val: { fontWeight: '700', color: colors.ink },
  photo: { width: 150, height: 110, borderRadius: 8, borderWidth: 2, borderColor: colors.ink, marginRight: 8 },
  event: { borderBottomWidth: 1, borderBottomColor: colors.line, paddingVertical: 8 },
});
