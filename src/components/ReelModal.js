import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Modal, TouchableOpacity, ActivityIndicator, Alert } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useVideoPlayer, VideoView } from 'expo-video';
import Screen from './Screen';
import { formatDateRange } from './ClusterCard';
import styles from '../styles/reelModalStyles';
import { colors } from '../styles/theme';
import {
  createReel,
  isReelRendererAvailable,
  saveReelToPhotos,
  shareReel,
  openReelInInstagram,
} from '../services/reelService';
import { track, Events } from '../utils/analytics';
import { formatCounts } from '../utils/mediaUtils';

const PHASE = {
  WORKING: 'working',
  READY: 'ready',
  ERROR: 'error',
  UNAVAILABLE: 'unavailable',
};

// Plays muted, like a feed; a reel with clip sound gets a button to hear it.
function ReelPreview({ uri, hasSound }) {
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
      <VideoView player={player} style={styles.video} contentFit="cover" nativeControls={false} />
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
  if (progress?.phase === 'preparing') {
    title = 'Getting your shots ready';
    detail = `${progress.current} of ${progress.total}`;
    fraction = progress.total ? progress.current / progress.total : 0;
  } else if (progress?.phase === 'rendering') {
    title = 'Making your reel…';
    detail = 'This takes a few seconds';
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

function MessageState({ icon, title, detail, actionLabel, onAction }) {
  return (
    <View style={styles.body}>
      <Ionicons name={icon} size={48} color={colors.text.muted} style={styles.statusIcon} />
      <Text style={styles.statusTitle}>{title}</Text>
      {detail && <Text style={styles.statusDetail}>{detail}</Text>}
      {onAction && (
        <View style={styles.actions}>
          <TouchableOpacity style={styles.primaryButton} onPress={onAction} activeOpacity={0.8}>
            <Text style={styles.primaryButtonText}>{actionLabel}</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

/**
 * Makes a vertical video (reel) from a trip's photos as soon as it opens,
 * then lets the user preview it, save it, share it or open it in Instagram.
 */
export default function ReelModal({ visible, onClose, cluster }) {
  const [phase, setPhase] = useState(PHASE.WORKING);
  const [progress, setProgress] = useState(null);
  const [reel, setReel] = useState(null);
  const [error, setError] = useState(null);
  const [savedAssetId, setSavedAssetId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [variant, setVariant] = useState(0);
  const runRef = useRef(0);

  const city = cluster?.locationName?.split(',')[0] || 'My Trip';
  const dates = cluster ? formatDateRange(cluster.startDate, cluster.endDate) : '';

  const start = useCallback(async (nextVariant = 0) => {
    if (!cluster) return;
    const run = ++runRef.current;
    setVariant(nextVariant);
    setReel(null);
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
      setError(e?.message || 'Something went wrong.');
      setPhase(PHASE.ERROR);
      track(Events.REEL_FAILED, { reason: String(e?.message || 'unknown').slice(0, 80) });
    }
  }, [cluster, city, dates]);

  // A new reel each time the sheet opens; closing it drops a render still in progress.
  useEffect(() => {
    if (visible) {
      start();
    } else {
      runRef.current++;
    }
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  const ensureSaved = async () => {
    if (savedAssetId) return savedAssetId;
    const asset = await saveReelToPhotos(reel.uri);
    setSavedAssetId(asset.id);
    track(Events.REEL_SAVED, { photos: reel.photoCount });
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
        track(Events.REEL_SHARED, { target: 'share_sheet', photos: reel.photoCount });
      }
    });

  const handleInstagram = () =>
    runAction(async () => {
      const assetId = await ensureSaved();
      if (await openReelInInstagram(assetId)) {
        track(Events.REEL_SHARED, { target: 'instagram', photos: reel.photoCount });
      } else {
        Alert.alert(
          'Saved to Photos',
          "Couldn't open Instagram. Open it and pick the reel from your recent photos, or use Share."
        );
      }
    });

  const renderReady = () => (
    <View style={styles.body}>
      <View style={styles.preview}>
        <ReelPreview uri={reel.uri} hasSound={reel.sound === 'kept'} />
      </View>
      <Text style={styles.meta}>
        {formatCounts(reel.photoCount, reel.videoCount)} · {Math.round(reel.durationMs / 1000)}s ·{' '}
        {reel.sound === 'kept' ? 'with clip sound' : 'add music in Instagram'}
      </Text>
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
          onPress={() => start(variant + 1)}
          disabled={busy}
          activeOpacity={0.8}
        >
          <Ionicons name="shuffle" size={18} color={colors.text.primary} />
          <Text style={styles.secondaryButtonText}>New mix</Text>
        </TouchableOpacity>
      </View>
    </View>
  );

  let content;
  if (phase === PHASE.READY && reel) {
    content = renderReady();
  } else if (phase === PHASE.ERROR) {
    content = (
      <MessageState
        icon="alert-circle-outline"
        title="Couldn't make the reel"
        detail={error}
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
