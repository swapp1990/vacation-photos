import React, { useRef, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import styles from '../styles/reelEditorStyles';
import modalStyles from '../styles/reelModalStyles';
import { colors } from '../styles/theme';

// One-tap directions: what the chip says, and what the editor is told
export const EDITOR_CHIPS = [
  { label: 'Shorter', request: 'Make it shorter.' },
  { label: 'More energy', request: 'More energy: livelier moments and quicker cuts.' },
  { label: 'More people', request: 'More of the people, less scenery.' },
  { label: 'Calmer', request: 'Calmer: slower, quieter moments and longer shots.' },
];

/** Asked once, before anything leaves the phone. */
export function EditorConsent({ onAccept, onDecline }) {
  return (
    <View style={styles.consent}>
      <Ionicons name="sparkles" size={44} color={colors.primary} style={styles.consentIcon} />
      <Text style={styles.consentTitle}>Let the AI editor cut your reel?</Text>
      <Text style={styles.consentBody}>
        To edit your videos, we send small still frames from them, with when and where they were taken, to our
        AI editor. Full videos stay on your phone. Frames are deleted after editing.
      </Text>
      <View style={modalStyles.actions}>
        <TouchableOpacity style={modalStyles.primaryButton} onPress={onAccept} activeOpacity={0.8}>
          <Ionicons name="sparkles" size={18} color={colors.text.inverse} />
          <Text style={modalStyles.primaryButtonText}>Use AI editor</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[modalStyles.secondaryButton, modalStyles.fullWidthButton]}
          onPress={onDecline}
          activeOpacity={0.8}
        >
          <Text style={modalStyles.secondaryButtonText}>Not now</Text>
        </TouchableOpacity>
      </View>
      <Text style={styles.consentSmall}>
        "Not now" makes the reel on your phone instead. You can change this on the reel screen.
      </Text>
    </View>
  );
}

/**
 * The editor's notes on the current version, the direction chips, a box for
 * any other change, and Undo.
 */
export function EditorPanel({ notes, skipped, error, busy, undoCount, onRequest, onUndo, onInputFocus }) {
  // The field keeps its own text, so fast typing never loses keys
  const inputRef = useRef(null);
  const textRef = useRef('');
  const [hasText, setHasText] = useState(false);
  const inputYRef = useRef(0);
  const send = () => {
    const request = textRef.current.trim();
    if (!request || busy) return;
    inputRef.current?.clear();
    textRef.current = '';
    setHasText(false);
    onRequest(request);
  };

  return (
    <View style={styles.panel}>
      <View style={styles.headingRow}>
        <Text style={styles.heading}>Editor's notes</Text>
        {undoCount > 0 && (
          <TouchableOpacity
            style={[styles.undoButton, busy && styles.disabled]}
            onPress={onUndo}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="Undo the last change"
            hitSlop={8}
          >
            <Ionicons name="arrow-undo" size={14} color={colors.text.primary} />
            <Text style={styles.undoText}>Undo</Text>
          </TouchableOpacity>
        )}
      </View>
      {notes.map((note, i) => (
        <View key={i} style={styles.noteRow}>
          <Text style={styles.bullet}>•</Text>
          <Text style={styles.note}>{note}</Text>
        </View>
      ))}
      {skipped > 0 && (
        <Text style={styles.skipped}>
          {skipped === 1
            ? "1 clip or photo couldn't be loaded, so the editor didn't see it."
            : `${skipped} clips and photos couldn't be loaded, so the editor didn't see them.`}
        </Text>
      )}
      {error && <Text style={styles.error}>{error}</Text>}

      <View style={styles.chips}>
        {EDITOR_CHIPS.map((chip) => (
          <TouchableOpacity
            key={chip.label}
            style={[styles.chip, busy && styles.disabled]}
            onPress={() => onRequest(chip.request, chip.label)}
            disabled={busy}
            accessibilityRole="button"
          >
            <Text style={styles.chipText}>{chip.label}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <View style={styles.inputRow} onLayout={(e) => { inputYRef.current = e.nativeEvent.layout.y; }}>
        <TextInput
          ref={inputRef}
          style={styles.input}
          onChangeText={(value) => {
            textRef.current = value;
            setHasText(!!value.trim());
          }}
          placeholder="Tell the editor…"
          placeholderTextColor={colors.text.muted}
          returnKeyType="send"
          onSubmitEditing={send}
          maxLength={300}
          editable={!busy}
          onFocus={() => onInputFocus?.(inputYRef.current)}
          accessibilityLabel="Tell the editor what to change"
        />
        <TouchableOpacity
          style={[styles.sendButton, (busy || !hasText) && styles.disabled]}
          onPress={send}
          disabled={busy || !hasText}
          accessibilityRole="button"
          accessibilityLabel="Send to the editor"
        >
          <Ionicons name="arrow-up" size={20} color={colors.text.inverse} />
        </TouchableOpacity>
      </View>
    </View>
  );
}
