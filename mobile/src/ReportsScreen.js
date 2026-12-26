import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { forgetCode, getReport, mediaUrl, saveCode, savedCodes } from './api';
import { Button, Note, Page, s } from './ui';
import { colors } from './theme';

const when = (iso) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

// My reports: the reports sent from this phone, each with its status. Tap one to see its steps.
export default function ReportsScreen({ onBack, openCode }) {
  const [open, setOpen] = useState(openCode || null);
  if (open) return <ReportDetail code={open} onBack={() => (openCode ? onBack() : setOpen(null))} />;
  return <ReportList onBack={onBack} onOpen={setOpen} />;
}

function ReportList({ onBack, onOpen }) {
  const [codes, setCodes] = useState(null);
  const [info, setInfo] = useState({});
  const [lookup, setLookup] = useState('');
  useEffect(() => {
    let gone = false;
    savedCodes().then((list) => {
      if (gone) return;
      setCodes(list);
      // One request per report, a few at a time is plenty for 12 saved codes.
      list.forEach((c) => getReport(c).then((t) => !gone && setInfo((m) => ({ ...m, [c]: t }))).catch(() => !gone && setInfo((m) => ({ ...m, [c]: null }))));
    });
    return () => { gone = true; };
  }, []);

  return (
    <Page title="My reports" onBack={onBack}>
      {codes === null ? <ActivityIndicator color={colors.sign} />
        : codes.length === 0 ? <Note>Reports you send from this phone show up here.</Note>
          : codes.map((c) => {
            const t = info[c];
            return (
              <Pressable key={c} onPress={() => onOpen(c)} accessibilityRole="button" style={card}>
                <Text style={{ fontSize: 17, fontWeight: '800', color: colors.ink }}>{t ? (t.category_label || 'Report') : c}</Text>
                <Text style={{ fontSize: 15, color: t === null ? colors.red : colors.ink2, marginTop: 2 }}>
                  {t === undefined ? 'Checking…' : t === null ? 'Could not load right now' : `${t.status_label}${t.address ? ` · ${t.address}` : ''}`}
                </Text>
              </Pressable>
            );
          })}
      <Text style={[s.stepText, { marginTop: 26, marginBottom: 8 }]}>Have a report code?</Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <TextInput style={[s.input, { flex: 1 }]} value={lookup} onChangeText={setLookup} placeholder="SAT-XXXX-XXXX" placeholderTextColor={colors.placeholder}
          autoCapitalize="characters" autoCorrect={false} accessibilityLabel="Report code" />
        <Button label="Show" onPress={() => lookup.trim() && onOpen(lookup.trim().toUpperCase())} style={{ marginTop: 0, paddingHorizontal: 22 }} />
      </View>
    </Page>
  );
}

function ReportDetail({ code, onBack }) {
  const [t, setT] = useState(undefined);
  const [error, setError] = useState('');
  const timer = useRef(null);
  const load = useCallback(async () => {
    try { setT(await getReport(code)); setError(''); } catch (e) { setError(e.message); }
  }, [code]);
  // Refreshes every 15 seconds while open, and stops when closed, to save battery and data.
  useEffect(() => { load(); timer.current = setInterval(load, 15000); return () => clearInterval(timer.current); }, [load]);
  useEffect(() => { if (t) saveCode(t.code); }, [t?.code]);

  return (
    <Page title={code} onBack={onBack}>
      {t === undefined && !error && <ActivityIndicator color={colors.sign} />}
      {!!error && <Note tone="bad">{error}</Note>}
      {t && <>
        <Text style={{ fontSize: 26, fontWeight: '800', color: colors.ink }}>{t.category_label || 'Report received'}</Text>
        <Text style={{ alignSelf: 'flex-start', backgroundColor: colors.ink, color: colors.white, fontWeight: '800', paddingVertical: 4, paddingHorizontal: 10, borderRadius: 8, overflow: 'hidden', marginTop: 8 }}>{t.status_label}</Text>
        {!!t.department && <Note>Sent to {t.department}, {t.jurisdiction}</Note>}
        {t.emergency && <Note tone="bad">This looks urgent and staff were alerted. If anyone is in danger, call 911.</Note>}
        {t.terminal === 'duplicate' && <Note>Someone already reported this spot, so yours was added to theirs.</Note>}

        <View style={{ marginTop: 18 }}>
          {t.steps.map((st) => (
            <View key={st.key} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 7 }}>
              <View style={{ width: 22, height: 22, borderRadius: 11, marginRight: 12, borderWidth: 3,
                borderColor: st.state === 'todo' ? colors.gray : st.state === 'current' ? colors.ink : colors.sign,
                backgroundColor: st.state === 'done' ? colors.sign : st.state === 'current' ? colors.yellow : colors.white }} />
              <Text style={{ fontSize: 16, fontWeight: st.state === 'todo' ? '600' : '800', color: st.state === 'todo' ? colors.ink2 : colors.ink, flexShrink: 1 }}>{st.label}</Text>
            </View>
          ))}
        </View>

        {t.media?.some((m) => m.kind === 'image') && (
          <ScrollView horizontal style={{ marginTop: 14 }}>
            {t.media.filter((m) => m.kind === 'image').map((m) => <Image key={m.url} source={{ uri: mediaUrl(m.url) }} style={{ width: 130, height: 96, borderRadius: 10, marginRight: 8 }} />)}
          </ScrollView>
        )}

        <Text style={[s.stepText, { marginTop: 20 }]}>Latest news</Text>
        {[...t.events].reverse().slice(0, 5).map((e, i) => (
          <View key={`${e.at}-${i}`} style={{ borderBottomWidth: 1, borderBottomColor: colors.line, paddingVertical: 8 }}>
            <Text style={{ fontSize: 13, color: colors.ink2 }}>{when(e.at)}</Text>
            <Text style={{ fontSize: 16, color: colors.ink }}>{e.message}</Text>
          </View>
        ))}
        <Pressable onPress={async () => { await forgetCode(t.code); onBack(); }} accessibilityRole="button" style={{ marginTop: 22, alignItems: 'center' }}>
          <Text style={{ color: colors.ink2, fontSize: 15, textDecorationLine: 'underline' }}>Remove from this phone</Text>
        </Pressable>
      </>}
    </Page>
  );
}

const card = { backgroundColor: colors.white, borderRadius: 14, padding: 14, marginBottom: 10, borderWidth: 1, borderColor: colors.line };
