import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { savedCodes, searchPlaces, submitReport } from './api';
import { colors } from './theme';

const SIZE = { metro: 'Major city', large: 'Large city', mid: 'City', town: 'Small city or town', county: 'County' };

export default function ReportScreen({ onSent }) {
  const [description, setDescription] = useState('');
  const [address, setAddress] = useState('');
  const [email, setEmail] = useState('');
  const [media, setMedia] = useState([]);
  const [coords, setCoords] = useState(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [place, setPlace] = useState(null);
  const [busy, setBusy] = useState(false);
  const [locStatus, setLocStatus] = useState('Not shared yet');

  // Type-ahead across all 50 states and DC: "boise" or "springfield, il".
  useEffect(() => {
    if (place || query.trim().length < 2) { setResults([]); return undefined; }
    const t = setTimeout(() => { searchPlaces(query).then((r) => setResults(r.places)).catch(() => setResults([])); }, 250);
    return () => clearTimeout(t);
  }, [query, place]);

  async function capture() {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return Alert.alert('Camera access is off', 'Allow camera access in Settings, or choose from your library.');
    const r = await ImagePicker.launchCameraAsync({ mediaTypes: ['images', 'videos'], quality: 0.7, videoMaxDuration: 30 });
    if (!r.canceled) setMedia((m) => [...m, ...r.assets].slice(0, 6));
  }
  async function pick() {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], allowsMultipleSelection: true, selectionLimit: 6, quality: 0.7 });
    if (!r.canceled) setMedia((m) => [...m, ...r.assets].slice(0, 6));
  }
  async function locate() {
    setLocStatus('Finding you…');
    const perm = await Location.requestForegroundPermissionsAsync();
    if (!perm.granted) return setLocStatus('Location is off. Choose your city below.');
    try {
      const p = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      setCoords(p.coords);
      setLocStatus(p.coords.accuracy > 0 ? `Location captured (within about ${Math.round(p.coords.accuracy)} m)` : 'Location captured');
    } catch { setLocStatus('Could not get your location. Choose your city below.'); }
  }

  async function send() {
    if (description.trim().length < 10) return Alert.alert('Add a little more detail', 'Describe the problem in at least 10 characters.');
    if (!coords && !place) return Alert.alert('Where is it?', 'Share your location or search for the city, town or county.');
    setBusy(true);
    try {
      const r = await submitReport({ description: description.trim(), address, email, coords, jurisdictionId: place?.id, media });
      const list = await savedCodes();
      await AsyncStorage.setItem('sat_codes', JSON.stringify([r.code, ...list.filter((c) => c !== r.code)].slice(0, 12)));
      setDescription(''); setAddress(''); setMedia([]); setPlace(null); setQuery('');
      onSent(r.code);
    } catch (e) { Alert.alert('Not sent', e.message); }
    setBusy(false);
  }

  return (
    <ScrollView contentContainerStyle={s.wrap} keyboardShouldPersistTaps="handled">
      <Text style={s.h1}>Report a problem</Text>
      <Text style={s.p}>Danger to someone right now? Call 911 first.</Text>

      <Text style={s.label}>What is the problem?</Text>
      <TextInput style={[s.input, { minHeight: 110, textAlignVertical: 'top' }]} multiline value={description} onChangeText={setDescription} maxLength={2000}
        placeholderTextColor={colors.placeholder} placeholder="Large pothole in the right lane on Main Street near the bus stop" />

      <Text style={s.label}>Photos or video</Text>
      <View style={s.row}>
        <Pressable style={s.btnQuiet} onPress={capture} accessibilityRole="button"><Text style={s.btnQuietText}>Take photo or video</Text></Pressable>
        <Pressable style={s.btnQuiet} onPress={pick} accessibilityRole="button"><Text style={s.btnQuietText}>Choose from library</Text></Pressable>
      </View>
      <View style={s.thumbs}>
        {media.map((m, i) => (
          <Pressable key={m.uri} onPress={() => setMedia((x) => x.filter((_, j) => j !== i))} accessibilityLabel="Remove this file">
            <Image source={{ uri: m.uri }} style={s.thumb} />
            {(m.type === 'video' || (m.mimeType || '').startsWith('video')) && <Text style={s.badge}>Video</Text>}
          </Pressable>
        ))}
      </View>
      <Text style={s.hint}>Photos help us verify faster. Tap a picture to remove it.</Text>

      <Text style={s.label}>Where is it?</Text>
      <Pressable style={s.btnQuiet} onPress={locate} accessibilityRole="button"><Text style={s.btnQuietText}>Use my current location</Text></Pressable>
      <Text style={s.hint}>{locStatus}</Text>
      <TextInput style={s.input} value={place ? `${place.name}, ${place.state}` : query} onChangeText={(t) => { setPlace(null); setQuery(t); }}
        placeholderTextColor={colors.placeholder} placeholder="Or search a city, town or county" autoCorrect={false} accessibilityLabel="Search a city, town or county" />
      {!place && results.map((p) => (
        <Pressable key={p.id} onPress={() => { setPlace(p); setResults([]); }} style={s.result} accessibilityRole="button">
          <Text style={s.resultName}>{p.name}, {p.state}</Text>
          <Text style={s.hint}>{SIZE[p.size]}{p.kind !== 'county' && p.county ? `, ${p.county}` : ''}</Text>
        </Pressable>
      ))}
      <TextInput style={s.input} value={address} onChangeText={setAddress} placeholderTextColor={colors.placeholder} placeholder="Address or landmark (optional)" />

      <Text style={s.label}>Email for updates (optional)</Text>
      <TextInput style={s.input} value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoComplete="email" />

      <Pressable style={[s.btn, busy && { opacity: 0.6 }]} onPress={send} disabled={busy} accessibilityRole="button">
        {busy ? <ActivityIndicator color={colors.ink} /> : <Text style={s.btnText}>Send report</Text>}
      </Pressable>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  wrap: { padding: 20, paddingBottom: 60 },
  h1: { fontSize: 30, fontWeight: '800', color: colors.ink, marginBottom: 6 },
  p: { color: colors.ink2, marginBottom: 16, fontSize: 16 },
  label: { fontWeight: '700', fontSize: 16, color: colors.ink, marginTop: 18, marginBottom: 6 },
  input: { backgroundColor: colors.white, borderWidth: 2, borderColor: colors.ink2, borderRadius: 6, padding: 12, fontSize: 16, marginTop: 8 },
  hint: { color: colors.ink2, fontSize: 14, marginTop: 6 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  btn: { backgroundColor: colors.yellow, borderWidth: 2, borderColor: colors.ink, borderRadius: 6, padding: 14, alignItems: 'center', marginTop: 24 },
  btnText: { fontWeight: '800', fontSize: 17, color: colors.ink },
  btnQuiet: { backgroundColor: colors.white, borderWidth: 2, borderColor: colors.ink, borderRadius: 6, paddingVertical: 10, paddingHorizontal: 14 },
  btnQuietText: { fontWeight: '700', color: colors.ink },
  thumbs: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  thumb: { width: 84, height: 84, borderRadius: 8, borderWidth: 2, borderColor: colors.ink },
  badge: { position: 'absolute', bottom: 4, left: 4, backgroundColor: colors.ink, color: colors.white, fontSize: 11, paddingHorizontal: 5, borderRadius: 4, overflow: 'hidden' },
  result: { backgroundColor: colors.white, borderBottomWidth: 1, borderBottomColor: colors.line, paddingVertical: 10, paddingHorizontal: 12 },
  resultName: { fontWeight: '700', fontSize: 16, color: colors.ink },
});
