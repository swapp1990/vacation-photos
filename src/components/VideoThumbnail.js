import React, { memo } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { formatDuration } from '../utils/mediaUtils';

/**
 * A trip video's poster frame, read straight from the photo library
 * (expo-image loads `ph://` assets, iCloud-only ones included), with a play
 * mark and the video's length. `compact` shows only the play mark, for small
 * collage tiles.
 */
export const VideoThumbnail = memo(({ video, style, compact = false }) => (
  <View style={[styles.frame, style]}>
    <Image
      source={{ uri: `ph://${video.id}` }}
      style={StyleSheet.absoluteFill}
      contentFit="cover"
      recyclingKey={video.id}
      transition={120}
    />
    <View style={compact ? styles.playMark : styles.lengthBadge}>
      <Ionicons name="play" size={compact ? 12 : 10} color="#fff" />
      {!compact && <Text style={styles.lengthText}>{formatDuration(video.duration)}</Text>}
    </View>
  </View>
));

const styles = StyleSheet.create({
  frame: {
    overflow: 'hidden',
    backgroundColor: '#E2E8F0',
  },
  lengthBadge: {
    position: 'absolute',
    right: 4,
    bottom: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 8,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
  },
  lengthText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  playMark: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
  },
});

export default VideoThumbnail;
