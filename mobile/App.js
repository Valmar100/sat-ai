import { useEffect, useState } from 'react';
import { BackHandler, KeyboardAvoidingView, Platform, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import HomeScreen from './src/HomeScreen';
import ReportScreen from './src/ReportScreen';
import DrivingScreen from './src/DrivingScreen';
import ReportsScreen from './src/ReportsScreen';
import SentScreen from './src/SentScreen';
import { colors } from './src/theme';

// SAT.ai: one home screen with three choices. No navigation library, to keep the app small.
export default function App() {
  const [screen, setScreen] = useState({ name: 'home' });
  const home = () => setScreen({ name: 'home' });
  const sent = (code) => setScreen({ name: 'sent', code });

  // Android back button goes home instead of closing the app.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (screen.name === 'home') return false;
      home(); return true;
    });
    return () => sub.remove();
  }, [screen.name]);

  let body;
  if (screen.name === 'report') body = <ReportScreen onBack={home} onSent={sent} />;
  else if (screen.name === 'driving') body = <DrivingScreen onBack={home} onSent={sent} />;
  else if (screen.name === 'reports') body = <ReportsScreen onBack={home} openCode={screen.code} />;
  else if (screen.name === 'sent') body = <SentScreen code={screen.code} onHome={home} onTrack={() => setScreen({ name: 'reports', code: screen.code })} />;
  else body = <HomeScreen go={(name) => setScreen({ name })} />;

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <SafeAreaView edges={['top']} style={{ backgroundColor: colors.sign }}>
        {screen.name === 'home' && (
          <View style={{ paddingHorizontal: 18, paddingTop: 6, paddingBottom: 12 }}>
            <Text style={{ alignSelf: 'flex-start', color: colors.white, fontWeight: '800', fontSize: 24, borderWidth: 3, borderColor: colors.white, borderRadius: 8, paddingHorizontal: 10 }}>SAT.ai</Text>
            <Text style={{ color: colors.white, fontSize: 14, marginTop: 6, opacity: 0.92 }}>See something wrong? Just <Text style={{ color: colors.yellow, fontWeight: '800' }}>S</Text>end <Text style={{ color: colors.yellow, fontWeight: '800' }}>A</Text>bout <Text style={{ color: colors.yellow, fontWeight: '800' }}>T</Text>hat.</Text>
          </View>
        )}
      </SafeAreaView>
      <SafeAreaView edges={['bottom']} style={{ flex: 1, backgroundColor: colors.paper }}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>{body}</KeyboardAvoidingView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
