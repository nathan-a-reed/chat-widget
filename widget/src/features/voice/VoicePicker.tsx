import { useId, useState } from 'react';
import type { Messages } from '../../i18n/messages.ts';
import type { VoicePreference } from './voice-preference.ts';
import { voiceGroups, type Voice } from './voices.ts';
import styles from './VoicePicker.module.css';

interface VoicePickerProps {
  readonly preference: VoicePreference;
  readonly messages: Messages;
}

/** Chooses the agent's voice before a conversation starts. */
export function VoicePicker({ preference, messages }: VoicePickerProps) {
  const id = useId();
  const [voice, setVoice] = useState(preference.get);

  return (
    <div className={styles.picker}>
      <label className={styles.label} htmlFor={id}>
        {messages.voice.label}
      </label>
      <select
        id={id}
        className={styles.select}
        value={voice}
        onChange={(event) => {
          preference.set(event.target.value);
          setVoice(preference.get());
        }}
      >
        {voiceGroups.map((group) => (
          <optgroup key={group.name} label={group.name}>
            {group.voices.map((option) => (
              <option key={option.id} value={option.id}>
                {describe(option, messages)}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </div>
  );
}

function describe(voice: Voice, messages: Messages): string {
  const parts = [voice.name, messages.voice.styles[voice.style]];
  if (voice.polyglot) {
    parts.push(messages.voice.polyglot);
  }
  return parts.join(', ');
}
