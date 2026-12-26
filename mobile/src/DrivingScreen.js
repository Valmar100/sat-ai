import { useEffect, useRef, useState } from 'react';
import { Pressable, Switch, Text, TextInput, View } from 'react-native';
import * as Location from 'expo-location';
import { DRIVING, PLACES, ROADS, drivingReport, suggestRoadType } from './forms';
import { saveCode, savedMarks, sendDriving, setMarks } from './api';
import { Photos, Where, useWhere } from './pickers';
import { Button, Chips, Note, Page, Step, call911, s } from './ui';
import { colors } from './theme';

// Dangerous driving, sent to the police for that road as an anonymous tip.
// While the phone moves faster than about 10 mph, only two one-tap buttons show: Call 911 and Mark this spot.
// Pennsylvania's hands-free law (75 Pa.C.S. 3316.1) treats more than a single tap as using the phone,
// and allows calling emergency services.
const MOVING_MPS = 4.5;

export default function DrivingScreen({ onBack, onSent }) {
  const [moving, setMoving] = useState(false);
  const [passenger, setPassenger] = useState(false);
  const [fix, setFix] = useState(null);
  const [marks, setMarkList] = useState([]);
  const [mark, setMark] = useState(null);
  const [type, setType] = useState('');
  const [danger, setDanger] = useState('');
  const [placeNow, setPlaceNow] = useState('');
  const [road, setRoad] = useState('');
  const [roadType, setRoadType] = useState('');
  const [details, setDetails] = useState('');
  const [media, setMedia] = useState([]);
  const [truthful, setTruthful] = useState(false);
  const [city, setCity] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const watch = useRef(null);
  const where = useWhere();

  useEffect(() => {
    let gone = false;
    (async () => {
      setMarkList(await savedMarks());
      try {
        const p = await Location.requestForegroundPermissionsAsync();
        if (!p.granted || gone) return;
        watch.current = await Location.watchPositionAsync({ accuracy: Location.Accuracy.High, timeInterval: 3000, distanceInterval: 5 }, (pos) => {
          setFix(pos);
          setMoving(Number(pos.coords.speed) > MOVING_MPS);
        });
      } catch { /* no location: no speed lock, and the form asks for the city */ }
    })();
    return () => { gone = true; watch.current?.remove(); };
  }, []);

  async function markSpot() {
    if (!fix) return;
    const list = [{ lat: fix.coords.latitude, lng: fix.coords.longitude, at: new Date(fix.timestamp || Date.now()).toISOString() }, ...marks].slice(0, 5);
    setMarkList(list); await setMarks(list);
  }

  if (moving && !passenger) {
    return (
      <View style={{ flex: 1, padding: 22, justifyContent: 'center', backgroundColor: colors.paper }}>
        <Text style={{ fontSize: 28, fontWeight: '800', color: colors.ink }}>You're moving.</Text>
        <Note>Please don't use your phone while driving. If someone is in danger, call 911.</Note>
        <Button kind="danger" label="Call 911" onPress={call911} style={{ marginTop: 22, paddingVertical: 26 }} />
        <Button label="Mark this spot" hint={`Saves where and when, to report once you stop${marks.length ? ` (${marks.length} saved)` : ''}`} onPress={markSpot} style={{ paddingVertical: 22 }} />
        <Pressable onPress={() => setPassenger(true)} accessibilityRole="button" style={{ marginTop: 22, alignItems: 'center' }}>
          <Text style={{ color: colors.sign, fontSize: 16, fontWeight: '700' }}>I'm a passenger, not the driver</Text>
        </Pressable>
      </View>
    );
  }

  const crash = type === 'crash';
  async function send() {
    const r = drivingReport({ type, danger, place: placeNow, road, roadType, details, truthful, at: mark?.at });
    if (r.call911) return;
    if (r.error) return setError(r.error);
    const coords = mark ? { latitude: mark.lat, longitude: mark.lng } : where.coords;
    if (!coords && !city) return setError('We need to know where it happened. Turn on location or type the city.');
    setError(''); setBusy(true);
    try {
      const out = await sendDriving({ fields: r.fields, coords, placeId: city?.id, media });
      await saveCode(out.code);
      if (mark) { const rest = marks.filter((m) => m !== mark); setMarkList(rest); await setMarks(rest); }
      onSent(out.code);
    } catch (e) { setError(e.message); }
    setBusy(false);
  }

  return (
    <Page title="Dangerous driving" onBack={onBack}>
      <Button kind="danger" label="Call 911" hint="If the driver is still near you, or anyone is hurt" onPress={call911} style={{ marginTop: 0 }} />

      {marks.length > 0 && <>
        <Step n="•">Report a spot you marked</Step>
        {marks.map((m) => (
          <Pressable key={m.at} onPress={() => setMark(mark === m ? null : m)} accessibilityRole="radio" accessibilityState={{ selected: mark === m, checked: mark === m }} style={[s.chip, { marginBottom: 8 }, mark === m && s.chipOn]}>
            <Text style={s.chipText}>{new Date(m.at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</Text>
          </Pressable>
        ))}
      </>}

      <Step n="1">What did you see?</Step>
      <Chips items={DRIVING} value={type} onChange={(k) => { setType(k); setDanger(''); }} label="What did you see?" />

      {!!type && <>
        <Step n="2">{crash ? 'Is anyone hurt, or a car that can’t be driven?' : 'Is the driver still near you, or anyone in danger?'}</Step>
        <Chips items={[{ key: 'yes', label: 'Yes' }, { key: 'no', label: 'No' }]} value={danger} onChange={setDanger} label="Danger now?" />
      </>}

      {danger === 'yes' && (
        <View style={{ backgroundColor: colors.white, borderLeftWidth: 6, borderLeftColor: colors.red, padding: 14, marginTop: 14, borderRadius: 8 }}>
          <Text style={{ fontSize: 20, fontWeight: '800', color: colors.red }}>Call 911 now.</Text>
          <Note>{crash ? 'Police must be told right away when someone is hurt or a car can’t be driven. A report here doesn’t do that.' : 'This app can’t send help. Tell 911 where you are and which way the car is going. Don’t follow it.'}</Note>
          <Button kind="danger" label="Call 911" onPress={call911} />
        </View>
      )}

      {danger === 'no' && <>
        <Step n="3">Where are you now?</Step>
        <Chips items={PLACES} value={placeNow} onChange={setPlaceNow} label="Where are you now?" />

        <Step n="4">Which road?</Step>
        <TextInput style={s.input} value={road} onChangeText={(t) => { setRoad(t); setRoadType(suggestRoadType(t)); }} placeholder="Like I-95 north or Market St (optional)"
          placeholderTextColor={colors.placeholder} autoCorrect={false} accessibilityLabel="Road name" />
        <View style={{ height: 10 }} />
        <Chips items={ROADS} value={roadType} onChange={setRoadType} label="Kind of road" />

        <Step n="5">Photo and details (optional)</Step>
        <TextInput style={[s.input, { minHeight: 64, textAlignVertical: 'top', marginBottom: 12 }]} multiline maxLength={500} value={details} onChangeText={setDetails}
          placeholder="Car color, make, plate, which way it went" placeholderTextColor={colors.placeholder} accessibilityLabel="Details" />
        <Photos media={media} setMedia={setMedia} />

        <Step n="6">Where did it happen?</Step>
        <Where where={where} place={city} setPlace={setCity} marked={!!mark} />

        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 22, gap: 12 }}>
          <Switch value={truthful} onValueChange={setTruthful} accessibilityLabel="This is true to the best of my knowledge" />
          <Text style={{ fontSize: 16, color: colors.ink, flexShrink: 1 }}>This is true to the best of my knowledge. False reports are a crime.</Text>
        </View>

        {!!error && <Note tone="bad">{error}</Note>}
        <Button label={busy ? 'Sending…' : 'Send to police'} onPress={send} disabled={busy} style={{ marginTop: 22 }} />
        <Note>Sent as an anonymous tip: your name isn't sent, and location data is removed from photos. For a signed report police can follow up on, use the SAT.ai website.</Note>
      </>}
    </Page>
  );
}
