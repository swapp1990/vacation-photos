import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  Modal,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  ScrollView,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useVideoPlayer, VideoView } from 'expo-video';
import Screen from './Screen';
import { formatDateRange } from './ClusterCard';
import { EditorConsent, EditorPanel } from './ReelEditorPanel';
import styles from '../styles/reelModalStyles';
import editorStyles from '../styles/reelEditorStyles';
import { colors, spacing } from '../styles/theme';
import {
  createReel,
  isReelRendererAvailable,
  saveReelToPhotos,
  shareReel,
  openReelInInstagram,
} from '../services/reelService';
import {
  analyzeTrip,
  getEditorChoice,
  isEditorAvailable,
  newReelId,
  renderEdit,
  requestEdit,
  setEditorChoice,
} from '../services/reelEditorService';
import { track, Events } from '../utils/analytics';
import { formatCounts } from '../utils/mediaUtils';

const PHASE = {
  WORKING: 'working',
  CONSENT: 'consent',
  READY: 'ready',
  ERROR: 'error',
  UNAVAILABLE: 'unavailable',
};

// AI versions kept for Undo: the first edit and 10 changes
const MAX_VERSIONS = 11;
const NEW_MIX_REQUEST = 'Make a new version with other moments and a different order, about the same length.';

// Plays muted, like a feed; a reel with clip sound gets a button to hear it.
function ReelPreview({ uri, hasSound, videoStyle }) {
  const [muted, setMuted] = useState(true);
  const player = useVideoPlayer(uri, (p) => {
    p.loop = true;
    p.muted = true;
    p.play();
  });
  const toggleSound = () => {
    player.muted = !muted;
    setMuted(!muted);
  };
  return (
    <View>
      <VideoView player={player} style={videoStyle || styles.video} contentFit="cover" nativeControls={false} />
      {hasSound && (
        <TouchableOpacity
          style={styles.soundButton}
          onPress={toggleSound}
          accessibilityRole="button"
          accessibilityLabel={muted ? 'Turn sound on' : 'Turn sound off'}
          hitSlop={8}
        >
          <Ionicons name={muted ? 'volume-mute' : 'volume-high'} size={18} color="#fff" />
        </TouchableOpacity>
      )}
    </View>
  );
}

function WorkingState({ progress }) {
  let title = 'Picking your best shots…';
  let detail = null;
  let fraction = null;
  const counted = progress?.total ? `${progress.current} of ${progress.total}` : null;
  switch (progress?.phase) {
    case 'preparing':
      title = 'Getting your shots ready';
      detail = counted;
      fraction = progress.total ? progress.current / progress.total : 0;
      break;
    case 'fetching':
      title = 'Getting your clips ready…';
      detail = counted;
      fraction = progress.total ? progress.current / progress.total : 0;
      break;
    case 'watching':
      title = 'Watching your clips…';
      detail = counted;
      fraction = progress.total ? progress.current / progress.total : 0;
      break;
    case 'editing':
      title = 'Editing your reel…';
      detail = 'The AI editor is picking your best moments. This takes about half a minute.';
      break;
    case 'revising':
      title = 'Re-editing…';
      detail = progress.label ? `"${progress.label}"` : null;
      break;
    case 'rendering':
      title = 'Making your reel…';
      detail = 'This takes a few seconds';
      break;
    default:
      break;
  }
  return (
    <View style={styles.body}>
      <ActivityIndicator size="large" color={colors.primary} />
      <Text style={styles.statusTitle}>{title}</Text>
      {detail && <Text style={styles.statusDetail}>{detail}</Text>}
      {fraction !== null && (
        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${Math.round(fraction * 100)}%` }]} />
        </View>
      )}
    </View>
  );
}

function MessageState({ icon, title, detail, actionLabel, onAction, secondaryLabel, onSecondary }) {
  return (
    <View style={styles.body}>
      <Ionicons name={icon} size={48} color={colors.text.muted} style={styles.statusIcon} />
      <Text style={styles.statusTitle}>{title}</Text>
      {detail && <Text style={styles.statusDetail}>{detail}</Text>}
      {(onAction || onSecondary) && (
        <View style={styles.actions}>
          {onAction && (
            <TouchableOpacity style={styles.primaryButton} onPress={onAction} activeOpacity={0.8}>
              <Text style={styles.primaryButtonText}>{actionLabel}</Text>
            </TouchableOpacity>
          )}
          {onSecondary && (
            <TouchableOpacity
              style={[styles.secondaryButton, styles.fullWidthButton]}
              onPress={onSecondary}
              activeOpacity={0.8}
            >
              <Text style={styles.secondaryButtonText}>{secondaryLabel}</Text>
            </TouchableOpacity>
          )}
        </View>
      )}
    </View>
  );
}

const AI_ERROR_TITLES = {
  limit: 'No AI edits left',
  offline: "Couldn't reach the AI editor",
};

/**
 * Makes a vertical video (reel) from a trip as soon as it opens. With the
 * AI editor on, an AI picks and trims the moments and takes changes in plain
 * words; otherwise the reel is made on the phone by fixed rules. Then the
 * user can preview it, save it, share it or open it in Instagram.
 */
export default function ReelModal({ visible, onClose, cluster }) {
  const [phase, setPhase] = useState(PHASE.WORKING);
  const [mode, setMode] = useState('auto');
  const [progress, setProgress] = useState(null);
  const [reel, setReel] = useState(null);
  const [error, setError] = useState(null);
  const [savedAssetId, setSavedAssetId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [variant, setVariant] = useState(0);
  const [versions, setVersions] = useState([]);
  const [editorError, setEditorError] = useState(null);
  const runRef = useRef(0);
  const aiRef = useRef(null);
  const abortRef = useRef(null);
  const scrollRef = useRef(null);
  const panelYRef = useRef(0);

  const city = cluster?.locationName?.split(',')[0] || 'My Trip';
  const dates = cluster ? formatDateRange(cluster.startDate, cluster.endDate) : '';

  // Starts a new run and stops the one before it
  const beginRun = () => {
    abortRef.current?.abort();
    abortRef.current = new AbortController();
    const run = ++runRef.current;
    return { run, live: () => runRef.current === run, signal: abortRef.current.signal };
  };

  const start = useCallback(async (nextVariant = 0) => {
    if (!cluster) return;
    const { run } = beginRun();
    setMode('auto');
    setVariant(nextVariant);
    setReel(null);
    setVersions([]);
    setError(null);
    setSavedAssetId(null);
    setProgress(null);
    if (!isReelRendererAvailable()) {
      setPhase(PHASE.UNAVAILABLE);
      return;
    }
    setPhase(PHASE.WORKING);
    const startedAt = Date.now();
    try {
      const result = await createReel({
        photos: cluster.photos,
        title: city,
        subtitle: dates,
        variant: nextVariant,
        onProgress: (p) => {
          if (runRef.current === run) setProgress(p);
        },
      });
      if (runRef.current !== run) return;
      setReel(result);
      setPhase(PHASE.READY);
      track(Events.REEL_CREATED, {
        photos: result.photoCount,
        videos: result.videoCount,
        sound: result.sound,
        duration_s: Math.round(result.durationMs / 1000),
        render_ms: result.renderMs,
        total_ms: Date.now() - startedAt,
        variant: nextVariant,
      });
    } catch (e) {
      if (runRef.current !== run) return;
      setError({ message: e?.message || 'Something went wrong.' });
      setPhase(PHASE.ERROR);
      track(Events.REEL_FAILED, { reason: String(e?.message || 'unknown').slice(0, 80) });
    }
  }, [cluster, city, dates]);

  const startAI = useCallback(async () => {
    if (!cluster) return;
    const { live, signal } = beginRun();
    setMode('ai');
    setReel(null);
    setVersions([]);
    setEditorError(null);
    setError(null);
    setSavedAssetId(null);
    setProgress(null);
    setPhase(PHASE.WORKING);
    const onProgress = (p) => live() && setProgress(p);
    const startedAt = Date.now();
    try {
      const analysis = await analyzeTrip(cluster.photos, { onProgress, isCancelled: () => !live() });
      if (!live() || !analysis) return;
      aiRef.current = {
        analysis,
        reelId: newReelId(),
        trip: { place: cluster.locationName || city, dates },
      };
      onProgress({ phase: 'editing' });
      const analyzedAt = Date.now();
      const result = await requestEdit({ ...aiRef.current, signal });
      if (!live()) return;
      const editedAt = Date.now();
      const made = await renderEdit({ edit: result.edit, analysis, subtitle: dates, onProgress });
      if (!live()) return;
      setVersions([{ edit: result.edit, reel: made, request: null }]);
      setReel(made);
      setPhase(PHASE.READY);
      track(Events.REEL_AI_EDITED, {
        round: 0,
        clips: analysis.facts.filter((m) => m.kind === 'video').length,
        shots: result.edit.shots.length,
        duration_s: Math.round(made.durationMs / 1000),
        prepare_ms: analyzedAt - startedAt,
        edit_ms: editedAt - analyzedAt,
        total_ms: Date.now() - startedAt,
      });
    } catch (e) {
      if (!live()) return;
      setError({ code: e?.code || 'unavailable', message: e?.message || 'Something went wrong.' });
      setPhase(PHASE.ERROR);
      track(Events.REEL_AI_FAILED, { round: 0, code: e?.code || 'error' });
    }
  }, [cluster, city, dates]);

  // `label` is what the progress screen shows: a chip's name, or the request itself
  const revise = async (request, label = request) => {
    const ai = aiRef.current;
    const current = versions[versions.length - 1];
    if (busy || !ai || !current) return;
    const { live, signal } = beginRun();
    setBusy(true);
    setEditorError(null);
    setProgress({ phase: 'revising', label: label.length > 60 ? `${label.slice(0, 57)}…` : label });
    setPhase(PHASE.WORKING);
    const startedAt = Date.now();
    const history = versions.slice(1).map((v) => v.request).slice(-10);
    try {
      const result = await requestEdit({ ...ai, current: current.edit, request, history, signal });
      if (!live()) return;
      const made = await renderEdit({
        edit: result.edit,
        analysis: ai.analysis,
        subtitle: dates,
        onProgress: (p) => live() && setProgress(p),
      });
      if (!live()) return;
      setVersions((list) => [...list, { edit: result.edit, reel: made, request }].slice(-MAX_VERSIONS));
      setReel(made);
      setSavedAssetId(null);
      track(Events.REEL_AI_EDITED, {
        round: versions.length,
        shots: result.edit.shots.length,
        duration_s: Math.round(made.durationMs / 1000),
        total_ms: Date.now() - startedAt,
      });
    } catch (e) {
      if (!live()) return;
      // The current version stays; the message shows under the notes
      setEditorError(e?.message || "Couldn't make that change.");
      track(Events.REEL_AI_FAILED, { round: versions.length, code: e?.code || 'error' });
    } finally {
      if (live()) {
        setBusy(false);
        setPhase(PHASE.READY);
      }
    }
  };

  const undo = () => {
    if (busy || versions.length < 2) return;
    const list = versions.slice(0, -1);
    setVersions(list);
    setReel(list[list.length - 1].reel);
    setSavedAssetId(null);
    setEditorError(null);
  };

  const begin = useCallback(async () => {
    const { live } = beginRun();
    setPhase(PHASE.WORKING);
    setProgress(null);
    if (!isReelRendererAvailable()) {
      setPhase(PHASE.UNAVAILABLE);
      return;
    }
    if (!isEditorAvailable()) {
      start(0);
      return;
    }
    const choice = await getEditorChoice();
    if (!live()) return;
    if (choice === 'on') startAI();
    else if (choice === 'off') start(0);
    else setPhase(PHASE.CONSENT);
  }, [start, startAI]);

  const choose = async (choice) => {
    await setEditorChoice(choice);
    track(Events.REEL_AI_CHOICE, { choice });
    if (choice === 'on') startAI();
    else start(0);
  };

  // A new reel each time the sheet opens; closing it drops work in progress.
  useEffect(() => {
    if (visible) {
      begin();
    } else {
      runRef.current++;
      abortRef.current?.abort();
      setBusy(false);
    }
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  const ensureSaved = async () => {
    if (savedAssetId) return savedAssetId;
    const asset = await saveReelToPhotos(reel.uri);
    setSavedAssetId(asset.id);
    track(Events.REEL_SAVED, { photos: reel.photoCount, ai: mode === 'ai' });
    return asset.id;
  };

  const runAction = async (action) => {
    if (busy || !reel) return;
    setBusy(true);
    try {
      await action();
    } catch (e) {
      Alert.alert('Reel', e?.message || 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const handleSave = () => runAction(ensureSaved);

  const handleShare = () =>
    runAction(async () => {
      if (await shareReel(reel.uri)) {
        track(Events.REEL_SHARED, { target: 'share_sheet', photos: reel.photoCount, ai: mode === 'ai' });
      }
    });

  const handleInstagram = () =>
    runAction(async () => {
      const assetId = await ensureSaved();
      if (await openReelInInstagram(assetId)) {
        track(Events.REEL_SHARED, { target: 'instagram', photos: reel.photoCount, ai: mode === 'ai' });
      } else {
        Alert.alert(
          'Saved to Photos',
          "Couldn't open Instagram. Open it and pick the reel from your recent photos, or use Share."
        );
      }
    });

  const renderActions = () => (
    <View style={styles.actions}>
      <TouchableOpacity
        style={[styles.primaryButton, busy && styles.buttonDisabled]}
        onPress={handleInstagram}
        disabled={busy}
        activeOpacity={0.8}
      >
        <Ionicons name="logo-instagram" size={20} color={colors.text.inverse} />
        <Text style={styles.primaryButtonText}>Post to Instagram</Text>
      </TouchableOpacity>
      <View style={styles.secondaryRow}>
        <TouchableOpacity
          style={[styles.secondaryButton, (busy || savedAssetId) && styles.buttonDisabled]}
          onPress={handleSave}
          disabled={busy || !!savedAssetId}
          activeOpacity={0.8}
        >
          <Ionicons
            name={savedAssetId ? 'checkmark-circle' : 'download-outline'}
            size={18}
            color={savedAssetId ? colors.success : colors.text.primary}
          />
          <Text style={styles.secondaryButtonText}>{savedAssetId ? 'Saved' : 'Save'}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.secondaryButton, busy && styles.buttonDisabled]}
          onPress={handleShare}
          disabled={busy}
          activeOpacity={0.8}
        >
          <Ionicons name="share-outline" size={18} color={colors.text.primary} />
          <Text style={styles.secondaryButtonText}>Share</Text>
        </TouchableOpacity>
      </View>
      <TouchableOpacity
        style={[styles.secondaryButton, styles.fullWidthButton, busy && styles.buttonDisabled]}
        onPress={() => (mode === 'ai' ? revise(NEW_MIX_REQUEST, 'New mix') : start(variant + 1))}
        disabled={busy}
        activeOpacity={0.8}
      >
        <Ionicons name="shuffle" size={18} color={colors.text.primary} />
        <Text style={styles.secondaryButtonText}>New mix</Text>
      </TouchableOpacity>
    </View>
  );

  const meta = () => (
    <Text style={styles.meta}>
      {formatCounts(reel.photoCount, reel.videoCount)} · {Math.round(reel.durationMs / 1000)}s ·{' '}
      {reel.sound === 'kept' ? 'with clip sound' : 'add music in Instagram'}
    </Text>
  );

  const renderAutoReady = () => (
    <View style={styles.body}>
      <View style={styles.preview}>
        <ReelPreview key={reel.uri} uri={reel.uri} hasSound={reel.sound === 'kept'} />
      </View>
      {meta()}
      {renderActions()}
      {isEditorAvailable() && (
        <TouchableOpacity style={editorStyles.switchLink} onPress={() => setPhase(PHASE.CONSENT)} disabled={busy}>
          <Text style={editorStyles.switchLinkText}>
            Want an edited cut? <Text style={editorStyles.switchLinkAction}>Try the AI editor</Text>
          </Text>
        </TouchableOpacity>
      )}
    </View>
  );

  const renderAIReady = () => {
    const current = versions[versions.length - 1];
    return (
      <ScrollView
        ref={scrollRef}
        style={editorStyles.flex}
        contentContainerStyle={editorStyles.scroll}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        <View style={editorStyles.preview}>
          <ReelPreview
            key={reel.uri}
            uri={reel.uri}
            hasSound={reel.sound === 'kept'}
            videoStyle={editorStyles.video}
          />
        </View>
        {meta()}
        <View style={editorStyles.panelWrap} onLayout={(e) => { panelYRef.current = e.nativeEvent.layout.y; }}>
          <EditorPanel
            notes={current?.edit.notes || []}
            skipped={aiRef.current?.analysis.skipped || 0}
            error={editorError}
            busy={busy}
            undoCount={versions.length - 1}
            onRequest={revise}
            onUndo={undo}
            onInputFocus={(inputY) => {
              // Bring the text box up above the keyboard once it is in
              setTimeout(() => {
                scrollRef.current?.scrollTo({ y: Math.max(0, panelYRef.current + inputY - spacing.xxl), animated: true });
              }, 250);
            }}
          />
        </View>
        {renderActions()}
        <TouchableOpacity style={editorStyles.switchLink} onPress={() => choose('off')} disabled={busy}>
          <Text style={editorStyles.switchLinkText}>
            AI editor is on · <Text style={editorStyles.switchLinkAction}>Turn off</Text>
          </Text>
        </TouchableOpacity>
      </ScrollView>
    );
  };

  let content;
  if (phase === PHASE.READY && reel) {
    content = mode === 'ai' ? renderAIReady() : renderAutoReady();
  } else if (phase === PHASE.CONSENT) {
    content = <EditorConsent onAccept={() => choose('on')} onDecline={() => choose('off')} />;
  } else if (phase === PHASE.ERROR && mode === 'ai') {
    content = (
      <MessageState
        icon={error?.code === 'offline' ? 'cloud-offline-outline' : 'alert-circle-outline'}
        title={AI_ERROR_TITLES[error?.code] || "The AI editor couldn't make this reel"}
        detail={error?.code === 'offline' ? 'Check your connection and try again.' : error?.message}
        actionLabel="Try again"
        onAction={error?.code === 'limit' ? null : startAI}
        secondaryLabel="Make automatic reel instead"
        onSecondary={() => start(0)}
      />
    );
  } else if (phase === PHASE.ERROR) {
    content = (
      <MessageState
        icon="alert-circle-outline"
        title="Couldn't make the reel"
        detail={error?.message}
        actionLabel="Try again"
        onAction={() => start(variant)}
      />
    );
  } else if (phase === PHASE.UNAVAILABLE) {
    content = (
      <MessageState
        icon="film-outline"
        title="Reels need an app update"
        detail={
          __DEV__
            ? 'ReelRenderer is not in this build. Make a new development build.'
            : "This version of the app can't make videos yet."
        }
      />
    );
  } else {
    content = <WorkingState progress={progress} />;
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <Screen.Modal title={`${city} Reel`} onClose={onClose} scrollable={false}>
        {content}
      </Screen.Modal>
    </Modal>
  );
}
