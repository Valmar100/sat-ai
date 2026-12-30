import { Text, View } from 'react-native';
import { Button, Note } from './ui';
import { colors } from './theme';
import { DEMO } from './api';

export default function SentScreen({ code, onTrack, onHome }) {
  return (
    <View style={{ flex: 1, padding: 24, justifyContent: 'center' }}>
      <Text style={{ fontSize: 34, fontWeight: '800', color: colors.sign }} accessibilityRole="header">Sent. Thank you!</Text>
      <Note>Your report code is</Note>
      <Text selectable style={{ fontSize: 26, fontWeight: '800', color: colors.ink, marginTop: 4, letterSpacing: 1 }}>{code}</Text>
      <Note>It's saved on this phone, so you can check on it any time in My reports.</Note>
      {DEMO && <Note>Demo mode: this report stayed on your phone and went to no office.</Note>}
      <Button label="See progress" onPress={onTrack} style={{ marginTop: 26 }} />
      <Button kind="quiet" label="Done" onPress={onHome} />
    </View>
  );
}
