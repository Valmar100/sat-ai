import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors } from './theme';

export const call911 = () => Linking.openURL('tel:911');

export function Page({ title, onBack, children }) {
  return (
    <View style={{ flex: 1 }}>
      <View style={s.bar}>
        <Pressable onPress={onBack} hitSlop={12} accessibilityRole="button" accessibilityLabel="Back" style={s.back}>
          <Text style={s.backText}>‹ Back</Text>
        </Pressable>
        <Text style={s.title} accessibilityRole="header">{title}</Text>
      </View>
      <ScrollView contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">{children}</ScrollView>
    </View>
  );
}

export const Step = ({ n, children }) => (
  <View style={s.step}>
    <Text style={s.stepN}>{n}</Text>
    <Text style={s.stepText}>{children}</Text>
  </View>
);

export function Chips({ items, value, onChange, label }) {
  return (
    <View style={s.chips} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {items.map((it) => (
        <Pressable key={it.key} onPress={() => onChange(it.key)} style={[s.chip, value === it.key && s.chipOn]}
          accessibilityRole="radio" accessibilityState={{ selected: value === it.key, checked: value === it.key }}>
          <Text style={s.chipText}>{it.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function Button({ label, hint, onPress, kind = 'main', disabled, style }) {
  const k = { main: s.main, quiet: s.quiet, danger: s.danger }[kind];
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label}
      style={({ pressed }) => [s.btn, k, (pressed || disabled) && { opacity: 0.6 }, style]}>
      <Text style={[s.btnText, kind === 'danger' && { color: colors.white }]}>{label}</Text>
      {!!hint && <Text style={[s.btnHint, kind === 'danger' && { color: colors.white }]}>{hint}</Text>}
    </Pressable>
  );
}

export const Note = ({ children, tone }) => <Text style={[s.note, tone === 'bad' && { color: colors.red }]}>{children}</Text>;

export const s = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 10, backgroundColor: colors.white, borderBottomWidth: 1, borderBottomColor: colors.line },
  back: { paddingVertical: 4, paddingRight: 12 },
  backText: { fontSize: 17, fontWeight: '700', color: colors.sign },
  title: { fontSize: 19, fontWeight: '800', color: colors.ink, flexShrink: 1 },
  body: { padding: 18, paddingBottom: 48 },
  step: { flexDirection: 'row', alignItems: 'center', marginTop: 22, marginBottom: 10 },
  stepN: { width: 28, height: 28, borderRadius: 14, backgroundColor: colors.sign, color: colors.white, textAlign: 'center', lineHeight: 28, fontWeight: '800', marginRight: 10, overflow: 'hidden' },
  stepText: { fontSize: 18, fontWeight: '800', color: colors.ink, flexShrink: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 2, borderColor: colors.line, backgroundColor: colors.white, borderRadius: 24, paddingVertical: 10, paddingHorizontal: 16 },
  chipOn: { borderColor: colors.ink, backgroundColor: colors.yellow },
  chipText: { fontSize: 16, fontWeight: '700', color: colors.ink },
  btn: { borderRadius: 14, paddingVertical: 16, paddingHorizontal: 18, alignItems: 'center', marginTop: 12 },
  main: { backgroundColor: colors.yellow, borderWidth: 2, borderColor: colors.ink },
  quiet: { backgroundColor: colors.white, borderWidth: 2, borderColor: colors.line },
  danger: { backgroundColor: colors.red },
  btnText: { fontSize: 18, fontWeight: '800', color: colors.ink },
  btnHint: { fontSize: 14, color: colors.ink2, marginTop: 3, textAlign: 'center' },
  note: { fontSize: 15, color: colors.ink2, marginTop: 8, lineHeight: 21 },
  input: { backgroundColor: colors.white, borderWidth: 2, borderColor: colors.line, borderRadius: 12, padding: 14, fontSize: 16, color: colors.ink },
});
