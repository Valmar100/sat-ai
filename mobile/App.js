import { useState } from 'react';
import { Pressable, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import ReportScreen from './src/ReportScreen';
import DriversScreen from './src/DriversScreen';
import TrackerScreen from './src/TrackerScreen';
import { colors } from './src/theme';

export default function App() {
  const [tab, setTab] = useState('report');
  const [code, setCode] = useState(null);
  return (
    <SafeAreaProvider>
      <StatusBar barStyle="light-content" backgroundColor={colors.sign} />
      <SafeAreaView style={{ backgroundColor: colors.sign }} edges={['top']}>{/* header: only as tall as its content */}
        <View style={s.header}>
          <Text style={s.plaque}>SAT.ai</Text>
          <Text style={s.slogan}>If you see something wrong just <Text style={s.sloganKey}>S</Text>end <Text style={s.sloganKey}>A</Text>bout <Text style={s.sloganKey}>T</Text>hat</Text>
        </View>
      </SafeAreaView>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.paper }} edges={['bottom']}>
        <View style={{ flex: 1 }}>
          {tab === 'report' ? <ReportScreen onSent={(c) => { setCode(c); setTab('track'); }} />
            : tab === 'drivers' ? <DriversScreen onSent={(c) => { setCode(c); setTab('track'); }} />
              : <TrackerScreen initialCode={code} />}
        </View>
        <View style={s.tabs}>
          {[['report', 'Report'], ['drivers', 'Drivers'], ['track', 'Track']].map(([k, label]) => (
            <Pressable key={k} style={[s.tab, tab === k && s.tabOn]} onPress={() => setTab(k)} accessibilityRole="tab" accessibilityState={{ selected: tab === k }}>
              <Text style={[s.tabText, tab === k && { color: colors.ink }]}>{label}</Text>
            </Pressable>
          ))}
        </View>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const s = StyleSheet.create({
  header: { backgroundColor: colors.sign, paddingHorizontal: 16, paddingBottom: 10, borderBottomWidth: 5, borderBottomColor: colors.yellow },
  slogan: { color: '#ffffff', opacity: 0.92, fontSize: 13, marginTop: 6 },
  sloganKey: { color: colors.yellow, fontWeight: '800' },
  plaque: { alignSelf: 'flex-start', color: colors.white, fontWeight: '800', fontSize: 22, borderWidth: 3, borderColor: colors.white, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 1 },
  tabs: { flexDirection: 'row', borderTopWidth: 2, borderTopColor: colors.ink, backgroundColor: colors.white },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 14 },
  tabOn: { backgroundColor: colors.yellow },
  tabText: { fontWeight: '800', fontSize: 16, color: colors.ink2 },
});
