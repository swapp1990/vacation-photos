import { StyleSheet, Dimensions } from 'react-native';
import { colors, spacing, typography, borderRadius, shadows } from './theme';

const { height: SCREEN_HEIGHT } = Dimensions.get('window');

// 9:16 preview, sized to leave room for the header and the buttons.
export const PREVIEW_HEIGHT = Math.round(SCREEN_HEIGHT * 0.52);
export const PREVIEW_WIDTH = Math.round((PREVIEW_HEIGHT * 9) / 16);

export default StyleSheet.create({
  body: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
  },

  // Working / error states
  statusIcon: {
    marginBottom: spacing.lg,
  },
  statusTitle: {
    ...typography.headline,
    color: colors.text.primary,
    textAlign: 'center',
    marginTop: spacing.lg,
  },
  statusDetail: {
    ...typography.subhead,
    color: colors.text.secondary,
    textAlign: 'center',
    marginTop: spacing.sm,
  },
  progressTrack: {
    width: 220,
    height: 6,
    borderRadius: borderRadius.round,
    backgroundColor: colors.border,
    marginTop: spacing.xl,
    overflow: 'hidden',
  },
  progressFill: {
    height: 6,
    borderRadius: borderRadius.round,
    backgroundColor: colors.primary,
  },

  // Preview
  preview: {
    width: PREVIEW_WIDTH,
    height: PREVIEW_HEIGHT,
    borderRadius: borderRadius.lg,
    overflow: 'hidden',
    backgroundColor: colors.shadow,
    ...shadows.medium,
  },
  video: {
    width: PREVIEW_WIDTH,
    height: PREVIEW_HEIGHT,
  },
  soundButton: {
    position: 'absolute',
    right: spacing.sm,
    bottom: spacing.sm,
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  meta: {
    ...typography.caption,
    color: colors.text.secondary,
    textAlign: 'center',
    marginTop: spacing.md,
  },

  // Actions
  actions: {
    width: '100%',
    marginTop: spacing.xl,
    gap: spacing.md,
  },
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.lg,
    borderRadius: borderRadius.lg,
    backgroundColor: colors.primary,
  },
  primaryButtonText: {
    ...typography.button,
    color: colors.text.inverse,
    marginLeft: spacing.sm,
  },
  secondaryRow: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  secondaryButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.md,
    borderRadius: borderRadius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  secondaryButtonText: {
    ...typography.subhead,
    color: colors.text.primary,
    marginLeft: spacing.sm,
  },
  // For a secondaryButton on its own line in the actions column: flex: 1 there
  // squashes it to almost no height and clips the label, so size it to content.
  fullWidthButton: {
    flex: 0,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  notice: {
    ...typography.caption,
    color: colors.success,
    textAlign: 'center',
  },
});
