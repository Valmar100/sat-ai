import { Pressable, StyleSheet, Text, View } from 'react-native';
import { call911 } from './ui';
import { DEMO } from './api';
import { colors } from './theme';

// Three big choices and nothing else.
export default function HomeScreen({ go }) {
  return (
    <View style={{ flex: 1, padding: 18 }}>
      <Pressable onPress={call911} accessibilityRole="button" accessibilityLabel="Emergency? Call 911" style={s.sos}>
        <Text style={s.sosText}>Emergency? Call 911</Text>
      </Pressable>
      <Tile label="Report a problem" hint="Pothole, broken light, trash, graffiti" onPress={() => go('report')} color={colors.yellow} />
      <Tile label="Dangerous driving" hint="Reckless, drunk or wrong-way driver, crash" onPress={() => go('driving')} color={colors.white} />
      <Tile label="My reports" hint="See what's being done" onPress={() => go('reports')} color={colors.white} />
      {DEMO
        ? <Text style={s.demo}>Demo mode: reports stay on this phone and reach no office.</Text>
        : <Text style={s.foot}>Your report goes straight to the office that can fix it.</Text>}
    </View>
  );
}

const Tile = ({ label, hint, onPress, color }) => (
  <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint}
    style={({ pressed }) => [s.tile, { backgroundColor: color }, pressed && { opacity: 0.7 }]}>
    <Text style={s.tileText}>{label}</Text>
    <Text style={s.tileHint}>{hint}</Text>
  </Pressable>
);

const s = StyleSheet.create({
  sos: { backgroundColor: colors.red, borderRadius: 12, paddingVertical: 12, alignItems: 'center', marginBottom: 6 },
  sosText: { color: colors.white, fontWeight: '800', fontSize: 17 },
  tile: { flex: 1, maxHeight: 230, borderRadius: 20, borderWidth: 2, borderColor: colors.ink, padding: 20, justifyContent: 'center', marginTop: 12 },
  tileText: { fontSize: 26, fontWeight: '800', color: colors.ink },
  tileHint: { fontSize: 16, color: colors.ink2, marginTop: 6 },
  foot: { textAlign: 'center', color: colors.ink2, fontSize: 14, marginTop: 16 },
  demo: { textAlign: 'center', color: colors.ink, fontSize: 14, marginTop: 16, backgroundColor: colors.yellow, borderRadius: 10, padding: 10, overflow: 'hidden' },
});
