import { useEffect, useState } from 'react';
import { Alert, Image, Pressable, Text, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import { searchPlaces } from './api';
import { Button, Note, s } from './ui';
import { colors } from './theme';

// Photos: small files (quality 0.5) so they upload quickly on a weak signal. Up to 4 per report.
export function Photos({ media, setMedia }) {
  const add = (r) => { if (!r.canceled) setMedia((m) => [...m, ...r.assets].slice(0, 4)); };
  async function camera() {
    const p = await ImagePicker.requestCameraPermissionsAsync();
    if (!p.granted) return Alert.alert('Camera is off', 'Turn on camera access for SAT.ai in Settings, or choose a photo you already took.');
    add(await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.5, exif: false }));
  }
  async function library() {
    add(await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], allowsMultipleSelection: true, selectionLimit: 4, quality: 0.5, videoMaxDuration: 30 }));
  }
  return (
    <View>
      <Button label="Take a photo" onPress={camera} style={{ marginTop: 0 }} />
      <Pressable onPress={library} accessibilityRole="button" style={{ paddingVertical: 12, alignItems: 'center' }}>
        <Text style={{ fontSize: 16, fontWeight: '700', color: colors.sign }}>Or choose from your photos</Text>
      </Pressable>
      {media.length > 0 && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {media.map((m, i) => (
            <Pressable key={m.uri} onPress={() => setMedia((x) => x.filter((_, j) => j !== i))} accessibilityLabel="Remove this photo">
              <Image source={{ uri: m.uri }} style={{ width: 76, height: 76, borderRadius: 10 }} />
            </Pressable>
          ))}
        </View>
      )}
      {media.length > 0 && <Note>Tap a photo to remove it.</Note>}
    </View>
  );
}

// Where: asks for the phone's location once when the screen opens. If that's off, a city search.
export function useWhere() {
  const [coords, setCoords] = useState(null);
  const [status, setStatus] = useState('finding');
  useEffect(() => {
    let gone = false;
    (async () => {
      try {
        const p = await Location.requestForegroundPermissionsAsync();
        if (gone) return;
        if (!p.granted) { setStatus('off'); return; }
        const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        if (!gone) { setCoords(pos.coords); setStatus('found'); }
      } catch { if (!gone) setStatus('off'); } // location turned off or blocked: show the city search
    })();
    return () => { gone = true; };
  }, []);
  return { coords, status };
}

export function Where({ where, place, setPlace, marked }) {
  const [q, setQ] = useState('');
  const [list, setList] = useState([]);
  useEffect(() => {
    if (place || q.trim().length < 2) { setList([]); return undefined; }
    const t = setTimeout(() => searchPlaces(q).then(setList).catch(() => setList([])), 300);
    return () => clearTimeout(t);
  }, [q, place]);

  if (marked) return <Note>Using the spot you marked.</Note>;
  if (where.coords) return <Note>Using your current location.</Note>;
  return (
    <View>
      <Note>{where.status === 'finding' ? 'Finding your location…' : 'Location is off. Type your city or town instead.'}</Note>
      {where.status !== 'finding' && <>
        <TextInput style={[s.input, { marginTop: 8 }]} value={place ? `${place.name}, ${place.state}` : q} onChangeText={(t) => { setPlace(null); setQ(t); }}
          placeholder="City or town" placeholderTextColor={colors.placeholder} autoCorrect={false} accessibilityLabel="City or town" />
        {!place && list.slice(0, 5).map((p) => (
          <Pressable key={p.id} onPress={() => { setPlace(p); setList([]); }} accessibilityRole="button"
            style={{ backgroundColor: colors.white, paddingVertical: 12, paddingHorizontal: 14, borderBottomWidth: 1, borderBottomColor: colors.line }}>
            <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink }}>{p.name}, {p.state}</Text>
          </Pressable>
        ))}
      </>}
    </View>
  );
}
