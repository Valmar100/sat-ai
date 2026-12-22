import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { savedCodes, submitDrivingReport } from './api';
import { colors } from './theme';

// Drivers report: dangerous, drunk or wrong-way driving and crashes, sent to the police for that road.
//
// Safety first. While the phone is moving faster than about 10 mph the form is locked and only two
// one-tap buttons show: Call 911, and Mark this spot (saves the place and time to finish once stopped).
// Pennsylvania's hands-free law (75 Pa.C.S. 3316.1) counts pressing more than a single button as using a phone,
// and allows contacting emergency services. A passenger can unlock the form with one tap.
const MOVING_MPS = 4.5;
const MARKS_KEY = 'sat_drive_marks';

const TYPES = [
  ['aggressive_driving', 'Aggressive or reckless driving'], ['impaired_driving', 'Possible drunk or drugged driving (DUI)'],
  ['wrong_way', 'Wrong-way driving'], ['unsafe_driving', 'Other unsafe or illegal driving'], ['crash', 'Crash or accident'],
];
const ROADS = [['local', 'City or town street'], ['highway', 'Highway, interstate or expressway'], ['toll', 'Toll road or turnpike'], ['bridge', 'Bridge or tunnel']];
const PLACES = [['stopped', 'I pulled over or parked'], ['passenger', 'I am a passenger'], ['not_in_vehicle', 'I was not in a vehicle']];
const DIRS = ['northbound', 'southbound', 'eastbound', 'westbound'];

function suggestRoadType(r) {
  if (!r.trim()) return '';
  if (/\b(turnpike|tpke?|toll ?(road|way)|I-276|northeast extension)\b/i.test(r)) return 'toll';
  if (/\b(bridge|tunnel)\b/i.test(r)) return 'bridge';
  if (/\b(interstate|I-?\s?\d+|expressway|expy|freeway|fwy|parkway|pkwy|beltway|bypass|highway \d+|SR[- ]?\d+)\b/i.test(r)) return 'highway';
  return 'local';
}

function Chips({ options, value, onChange, label }) {
  return (
    <View style={s.chips} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map(([k, text]) => (
        <Pressable key={k} onPress={() => onChange(k)} style={[s.chip, value === k && s.chipOn]} accessibilityRole="radio" accessibilityState={{ selected: value === k }}>
          <Text style={[s.chipText, value === k && { color: colors.ink }]}>{text}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const call911 = () => Linking.openURL('tel:911');

export default function DriversScreen({ onSent }) {
  const [moving, setMoving] = useState(false);
  const [passenger, setPassenger] = useState(false);
  const [fix, setFix] = useState(null);
  const [marks, setMarks] = useState([]);
  const [where, setWhere] = useState('');
  const [now, setNow] = useState('');
  const [type, setType] = useState('');
  const [hurt, setHurt] = useState('');
  const [tow, setTow] = useState('');
  const [coords, setCoords] = useState(null);
  const [at, setAt] = useState(null);
  const [road, setRoad] = useState('');
  const [roadType, setRoadType] = useState('');
  const [picked, setPicked] = useState(false);
  const [direction, setDirection] = useState('');
  const [vehicle, setVehicle] = useState('');
  const [plate, setPlate] = useState('');
  const [plateState, setPlateState] = useState('');
  const [transit, setTransit] = useState(false);
  const [description, setDescription] = useState('');
  const [media, setMedia] = useState([]);
  const [rtype, setRtype] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [relationship, setRelationship] = useState('');
  const [signature, setSignature] = useState('');
  const [attest, setAttest] = useState(false);
  const [busy, setBusy] = useState(false);
  const watch = useRef(null);

  // Watch speed while this screen is open. No location permission means no lock, so the first question still asks.
  useEffect(() => {
    let gone = false;
    (async () => {
      setMarks(JSON.parse((await AsyncStorage.getItem(MARKS_KEY)) || '[]'));
      const perm = await Location.requestForegroundPermissionsAsync();
      if (!perm.granted || gone) return;
      watch.current = await Location.watchPositionAsync({ accuracy: Location.Accuracy.High, timeInterval: 3000, distanceInterval: 5 }, (p) => {
        setFix(p);
        setMoving(Number(p.coords.speed) > MOVING_MPS);
      });
    })();
    return () => { gone = true; watch.current?.remove(); };
  }, []);

  async function markSpot() {
    if (!fix) return;
    const m = { lat: fix.coords.latitude, lng: fix.coords.longitude, at: new Date(fix.timestamp || Date.now()).toISOString() };
    const list = [m, ...marks].slice(0, 5);
    setMarks(list);
    await AsyncStorage.setItem(MARKS_KEY, JSON.stringify(list));
  }
  async function useMark(m) {
    setCoords({ latitude: m.lat, longitude: m.lng }); setAt(m.at);
    const list = marks.filter((x) => x !== m);
    setMarks(list); await AsyncStorage.setItem(MARKS_KEY, JSON.stringify(list));
  }

  // Locked while moving, unless the person says they are a passenger.
  if (moving && !passenger) {
    return (
      <View style={[s.wrap, s.lock]}>
        <Text style={s.lockH}>You seem to be moving.</Text>
        <Text style={s.lockP}>Please don’t use your phone while driving. Pull over somewhere safe first. If a driver is a danger to others right now, call 911.</Text>
        <Pressable style={[s.big, { backgroundColor: colors.red }]} onPress={call911} accessibilityRole="button" accessibilityLabel="Call 911">
          <Text style={[s.bigText, { color: colors.white }]}>Call 911</Text>
        </Pressable>
        <Pressable style={s.big} onPress={markSpot} accessibilityRole="button" accessibilityLabel="Mark this spot to report later">
          <Text style={s.bigText}>Mark this spot</Text>
          <Text style={s.bigHint}>Saves where and when, so you can report once stopped{marks.length ? ` (${marks.length} saved)` : ''}</Text>
        </Pressable>
        <Pressable onPress={() => setPassenger(true)} accessibilityRole="button" style={{ marginTop: 22 }}>
          <Text style={s.link}>I’m a passenger, not the driver</Text>
        </Pressable>
      </View>
    );
  }

  const crashStop = type === 'crash' && (hurt === 'yes' || tow === 'yes');
  const stop911 = now === 'yes' || crashStop;
  const open = where && now === 'no' && !crashStop;

  async function addMedia(fromCamera) {
    if (fromCamera) {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) return Alert.alert('Camera access is off', 'Allow camera access in Settings, or choose from your library.');
    }
    const opts = { mediaTypes: ['images', 'videos'], quality: 0.7 };
    const r = fromCamera ? await ImagePicker.launchCameraAsync({ ...opts, videoMaxDuration: 30 }) : await ImagePicker.launchImageLibraryAsync({ ...opts, allowsMultipleSelection: true, selectionLimit: 6 });
    if (!r.canceled) setMedia((m) => [...m, ...r.assets].slice(0, 6));
  }

  async function send() {
    const problem = (m) => Alert.alert('Not sent yet', m);
    if (!coords && !fix) return problem('Turn on location, or use a spot you marked, so we know which police to send it to.');
    if (!type) return problem('Choose what you saw.');
    if (type === 'crash' && (hurt !== 'no' || tow !== 'no')) return problem('Answer both crash questions.');
    if (!roadType) return problem('Choose what kind of road it was.');
    if (description.trim().length < 10) return problem('Describe what happened in at least 10 characters.');
    if (!rtype) return problem('Choose a formal report or an anonymous tip.');
    if (rtype === 'formal') {
      if (!name.trim()) return problem('Add your full name, or send an anonymous tip instead.');
      if (!phone.trim() && !email.trim()) return problem('Add a phone number or email so police can reach you.');
      if (!relationship) return problem('Say how you are involved.');
      if (signature.trim().toLowerCase().replace(/\s+/g, ' ') !== name.trim().toLowerCase().replace(/\s+/g, ' ')) return problem('Sign by typing your full name exactly as above.');
    }
    if (!attest) return problem('Confirm that the report is true.');
    setBusy(true);
    try {
      const fields = {
        happening_now: 'no', reporter_place: where, driving_type: type, injuries: type === 'crash' ? 'no' : null, towing: type === 'crash' ? 'no' : null,
        occurred_at: at || new Date().toISOString(), road, road_type: roadType, direction, vehicle, plate, plate_state: plateState,
        transit_vehicle: transit ? 'yes' : null, description: description.trim(), report_type: rtype, attest: 'yes',
        ...(rtype === 'formal' ? { name, phone, email, relationship, signature } : {}),
      };
      // Photos from an anonymous tip are cleaned of location and camera data by the server (JPEG and PNG).
      const r = await submitDrivingReport({ fields, coords: coords || fix.coords, media });
      const list = await savedCodes();
      await AsyncStorage.setItem('sat_codes', JSON.stringify([r.code, ...list.filter((c) => c !== r.code)].slice(0, 12)));
      setType(''); setDescription(''); setMedia([]); setRoad(''); setRoadType(''); setPicked(false); setVehicle(''); setPlate(''); setAttest(false); setCoords(null); setAt(null);
      onSent(r.code);
    } catch (e) { Alert.alert('Not sent', e.message); }
    setBusy(false);
  }

  return (
    <ScrollView contentContainerStyle={s.wrap} keyboardShouldPersistTaps="handled">
      <Text style={s.h1}>Drivers report</Text>
      <Text style={s.p}>Reckless, drunk or wrong-way driving, or a crash. Report it once you are safely stopped. It goes to the police for that road.</Text>
      <Pressable style={[s.btn, { backgroundColor: colors.red, marginTop: 0 }]} onPress={call911} accessibilityRole="button"><Text style={[s.btnText, { color: colors.white }]}>Emergency? Call 911</Text></Pressable>

      <Text style={s.label}>Where are you right now?</Text>
      <Chips label="Where are you right now?" options={[['driving', 'I am driving'], ...PLACES]} value={where} onChange={setWhere} />
      {where === 'driving' && <Text style={s.stop}>Please pull over somewhere safe first, or hand the phone to a passenger.</Text>}

      {where && where !== 'driving' && <>
        <Text style={s.label}>Is the driver still near you, or is anyone hurt or in danger?</Text>
        <Chips label="Still near you or anyone hurt?" options={[['yes', 'Yes'], ['no', 'No, it is over']]} value={now} onChange={setNow} />
      </>}
      {stop911 && (
        <View style={s.alarm}>
          <Text style={s.alarmH}>Call 911 now.</Text>
          <Text style={s.alarmP}>{crashStop ? 'When anyone is hurt or a vehicle cannot be driven away, police must be told right away. An online report does not do that.' : 'This app cannot send help. Tell 911 where you are, which way the vehicle is going and what it looks like. Do not follow it.'}</Text>
          <Pressable style={[s.btn, { marginTop: 10 }]} onPress={call911} accessibilityRole="button"><Text style={s.btnText}>Call 911</Text></Pressable>
        </View>
      )}

      {(open || (where && now === 'no')) && <>
        <Text style={s.label}>What did you see?</Text>
        <Chips label="What did you see?" options={TYPES} value={type} onChange={setType} />
        {type === 'crash' && <>
          <Text style={s.label}>Was anyone hurt?</Text>
          <Chips label="Was anyone hurt?" options={[['yes', 'Yes, or not sure'], ['no', 'No']]} value={hurt} onChange={setHurt} />
          <Text style={s.label}>Does any vehicle need towing?</Text>
          <Chips label="Does any vehicle need towing?" options={[['yes', 'Yes, or not sure'], ['no', 'No']]} value={tow} onChange={setTow} />
        </>}
      </>}

      {open && <>
        <Text style={s.label}>Where and when</Text>
        {marks.map((m) => (
          <Pressable key={m.at} style={s.result} onPress={() => useMark(m)} accessibilityRole="button">
            <Text style={s.resultName}>Use the spot you marked at {new Date(m.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</Text>
          </Pressable>
        ))}
        <Text style={s.hint}>{coords ? 'Using the spot you marked.' : fix ? 'Using where you are now. If it happened elsewhere, mark spots next time.' : 'Turn on location so we know which police to send it to.'}</Text>
        <TextInput style={s.input} value={road} onChangeText={(t) => { setRoad(t); if (!picked) setRoadType(suggestRoadType(t)); }} placeholderTextColor={colors.placeholder} placeholder="Road or highway, e.g. I-95 near exit 22" />
        <Chips label="Kind of road" options={ROADS} value={roadType} onChange={(v) => { setRoadType(v); setPicked(true); }} />
        <Chips label="Direction of travel" options={DIRS.map((d) => [d, d[0].toUpperCase() + d.slice(1)])} value={direction} onChange={setDirection} />

        <Text style={s.label}>Vehicle (optional)</Text>
        <TextInput style={s.input} value={vehicle} onChangeText={setVehicle} maxLength={300} placeholderTextColor={colors.placeholder} placeholder="Color, make, model, anything that stands out" />
        <View style={s.row}>
          <TextInput style={[s.input, { flex: 2 }]} value={plate} onChangeText={setPlate} maxLength={12} autoCapitalize="characters" placeholderTextColor={colors.placeholder} placeholder="License plate" />
          <TextInput style={[s.input, { flex: 1 }]} value={plateState} onChangeText={(t) => setPlateState(t.toUpperCase().slice(0, 2))} autoCapitalize="characters" placeholderTextColor={colors.placeholder} placeholder="State" />
        </View>
        <View style={[s.row, { alignItems: 'center', marginTop: 10 }]}><Switch value={transit} onValueChange={setTransit} accessibilityLabel="It was a public bus, trolley or other transit vehicle" /><Text style={s.hint}>  Public bus, trolley or transit vehicle</Text></View>

        <Text style={s.label}>What happened?</Text>
        <TextInput style={[s.input, { minHeight: 100, textAlignVertical: 'top' }]} multiline value={description} onChangeText={setDescription} maxLength={2000}
          placeholderTextColor={colors.placeholder} placeholder="A pickup weaved across three lanes at high speed and nearly hit a motorcycle" />

        <Text style={s.label}>Photos or dashcam video</Text>
        <View style={s.row}>
          <Pressable style={s.btnQuiet} onPress={() => addMedia(true)} accessibilityRole="button"><Text style={s.btnQuietText}>Take photo</Text></Pressable>
          <Pressable style={s.btnQuiet} onPress={() => addMedia(false)} accessibilityRole="button"><Text style={s.btnQuietText}>Choose from library</Text></Pressable>
        </View>
        <Text style={s.hint}>{media.length ? `${media.length} file${media.length > 1 ? 's' : ''} added. ` : ''}Only after you have stopped, or from a camera that was already recording.</Text>

        <Text style={s.label}>How do you want to send it?</Text>
        <Chips label="Formal report or anonymous tip" options={[['formal', 'Formal report, with my name'], ['anonymous', 'Anonymous tip']]} value={rtype} onChange={setRtype} />
        {rtype === 'formal' && <>
          <TextInput style={s.input} value={name} onChangeText={setName} placeholderTextColor={colors.placeholder} placeholder="Your full name" autoComplete="name" />
          <TextInput style={s.input} value={phone} onChangeText={setPhone} placeholderTextColor={colors.placeholder} placeholder="Phone" keyboardType="phone-pad" />
          <TextInput style={s.input} value={email} onChangeText={setEmail} placeholderTextColor={colors.placeholder} placeholder="Email" keyboardType="email-address" autoCapitalize="none" />
          <Chips label="How are you involved?" options={[['victim', 'It happened to me'], ['witness', 'I saw it'], ['other', 'For someone else']]} value={relationship} onChange={setRelationship} />
          <TextInput style={s.input} value={signature} onChangeText={setSignature} placeholderTextColor={colors.placeholder} placeholder="Sign by typing your full name" />
        </>}
        {rtype === 'anonymous' && <Text style={s.hint}>Police won’t know who sent it and can’t contact you. Dashcam videos may still show where and when they were recorded.</Text>}

        <View style={[s.row, { alignItems: 'center', marginTop: 16 }]}>
          <Switch value={attest} onValueChange={setAttest} accessibilityLabel="This is true to the best of my knowledge" />
          <Text style={[s.hint, { flex: 1 }]}>  This is true to the best of my knowledge. It is not an official police report, and a false report to police is a crime.</Text>
        </View>
        <Pressable style={[s.btn, busy && { opacity: 0.6 }]} onPress={send} disabled={busy} accessibilityRole="button">
          {busy ? <ActivityIndicator color={colors.ink} /> : <Text style={s.btnText}>Send to police</Text>}
        </Pressable>
      </>}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  wrap: { padding: 20, paddingBottom: 60 },
  lock: { flex: 1, justifyContent: 'center' },
  lockH: { fontSize: 30, fontWeight: '800', color: colors.ink, marginBottom: 10 },
  lockP: { fontSize: 18, color: colors.ink2, marginBottom: 24 },
  big: { backgroundColor: colors.yellow, borderWidth: 3, borderColor: colors.ink, borderRadius: 10, paddingVertical: 26, alignItems: 'center', marginTop: 14 },
  bigText: { fontSize: 26, fontWeight: '800', color: colors.ink },
  bigHint: { fontSize: 14, color: colors.ink2, marginTop: 4, textAlign: 'center', paddingHorizontal: 10 },
  link: { fontSize: 16, fontWeight: '700', color: colors.signDeep, textDecorationLine: 'underline', textAlign: 'center' },
  h1: { fontSize: 30, fontWeight: '800', color: colors.ink, marginBottom: 6 },
  p: { color: colors.ink2, marginBottom: 16, fontSize: 16 },
  label: { fontWeight: '700', fontSize: 16, color: colors.ink, marginTop: 18, marginBottom: 6 },
  input: { backgroundColor: colors.white, borderWidth: 2, borderColor: colors.ink2, borderRadius: 6, padding: 12, fontSize: 16, marginTop: 8 },
  hint: { color: colors.ink2, fontSize: 14, marginTop: 6 },
  stop: { color: colors.red, fontWeight: '700', fontSize: 16, marginTop: 10 },
  alarm: { backgroundColor: colors.red, borderRadius: 10, padding: 16, marginTop: 14 },
  alarmH: { color: colors.white, fontSize: 24, fontWeight: '800' },
  alarmP: { color: colors.white, fontSize: 15, marginTop: 6 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  chip: { borderWidth: 2, borderColor: colors.ink, borderRadius: 20, paddingVertical: 8, paddingHorizontal: 12, backgroundColor: colors.white },
  chipOn: { backgroundColor: colors.yellow },
  chipText: { fontWeight: '700', color: colors.ink2 },
  btn: { backgroundColor: colors.yellow, borderWidth: 2, borderColor: colors.ink, borderRadius: 6, padding: 14, alignItems: 'center', marginTop: 24 },
  btnText: { fontWeight: '800', fontSize: 17, color: colors.ink },
  btnQuiet: { backgroundColor: colors.white, borderWidth: 2, borderColor: colors.ink, borderRadius: 6, paddingVertical: 10, paddingHorizontal: 14 },
  btnQuietText: { fontWeight: '700', color: colors.ink },
  result: { backgroundColor: colors.white, borderBottomWidth: 1, borderBottomColor: colors.line, paddingVertical: 10, paddingHorizontal: 12 },
  resultName: { fontWeight: '700', fontSize: 16, color: colors.ink },
});
