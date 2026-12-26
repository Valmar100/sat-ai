import { useState } from 'react';
import { TextInput } from 'react-native';
import { PROBLEMS, issueReport } from './forms';
import { saveCode, sendIssue } from './api';
import { Photos, Where, useWhere } from './pickers';
import { Button, Chips, Note, Page, Step, s } from './ui';
import { colors } from './theme';

// Report a problem: tap what it is, take a photo, send. Location fills itself in.
export default function ReportScreen({ onBack, onSent }) {
  const [problem, setProblem] = useState('');
  const [details, setDetails] = useState('');
  const [media, setMedia] = useState([]);
  const [place, setPlace] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const where = useWhere();

  async function send() {
    const r = issueReport({ problem, details });
    if (r.error) return setError(r.error);
    if (!where.coords && !place) return setError('We need to know where it is. Turn on location or type your city.');
    setError(''); setBusy(true);
    try {
      const out = await sendIssue({ description: r.description, coords: where.coords, placeId: place?.id, media });
      await saveCode(out.code);
      onSent(out.code);
    } catch (e) { setError(e.message); }
    setBusy(false);
  }

  return (
    <Page title="Report a problem" onBack={onBack}>
      <Step n="1">What's wrong?</Step>
      <Chips items={PROBLEMS} value={problem} onChange={setProblem} label="What's wrong?" />
      <TextInput style={[s.input, { marginTop: 12, minHeight: 70, textAlignVertical: 'top' }]} multiline maxLength={500} value={details} onChangeText={setDetails}
        placeholder={problem === 'other' ? 'Tell us in a few words' : 'Anything to add? (optional)'} placeholderTextColor={colors.placeholder} accessibilityLabel="Details" />

      <Step n="2">Add a photo</Step>
      <Photos media={media} setMedia={setMedia} />

      <Step n="3">Where is it?</Step>
      <Where where={where} place={place} setPlace={setPlace} />

      {!!error && <Note tone="bad">{error}</Note>}
      <Button label={busy ? 'Sending…' : 'Send report'} onPress={send} disabled={busy} style={{ marginTop: 26 }} />
      <Note>Danger to someone right now? Call 911 first.</Note>
    </Page>
  );
}
