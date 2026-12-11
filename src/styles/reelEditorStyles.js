import { StyleSheet, Dimensions } from 'react-native';
import { colors, spacing, typography, borderRadius, shadows } from './theme';

const { height: SCREEN_HEIGHT } = Dimensions.get('window');

// A smaller preview, so the editor's notes and chips fit under it
export const COMPACT_PREVIEW_HEIGHT = Math.round(SCREEN_HEIGHT * 0.42);
export const COMPACT_PREVIEW_WIDTH = Math.round((COMPACT_PREVIEW_HEIGHT * 9) / 16);

export default StyleSheet.create({
  flex: {
    flex: 1,
  },
  scroll: {
    alignItems: 'center',
    padding: spacing.xl,
    paddingBottom: spacing.xxxl,
  },
  preview: {
    width: COMPACT_PREVIEW_WIDTH,
    height: COMPACT_PREVIEW_HEIGHT,
    borderRadius: borderRadius.lg,
    overflow: 'hidden',
    backgroundColor: colors.shadow,
    ...shadows.medium,
  },
  video: {
    width: COMPACT_PREVIEW_WIDTH,
    height: COMPACT_PREVIEW_HEIGHT,
  },

  // Editor's notes and directions
  panelWrap: {
    width: '100%',
  },
  panel: {
    width: '100%',
    marginTop: spacing.lg,
    padding: spacing.lg,
    borderRadius: borderRadius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  headingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
  },
  heading: {
    ...typography.subhead,
    color: colors.text.secondary,
  },
  undoButton: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: borderRadius.round,
    backgroundColor: colors.divider,
  },
  undoText: {
    ...typography.caption,
    color: colors.text.primary,
    marginLeft: spacing.xs,
  },
  noteRow: {
    flexDirection: 'row',
    marginTop: spacing.xs,
  },
  bullet: {
    ...typography.body,
    color: colors.primary,
    width: spacing.lg,
  },
  note: {
    ...typography.body,
    color: colors.text.primary,
    flex: 1,
    minWidth: 0,
  },
  skipped: {
    ...typography.caption,
    color: colors.text.muted,
    marginTop: spacing.sm,
  },
  error: {
    ...typography.subhead,
    color: colors.error,
    marginTop: spacing.md,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.lg,
  },
  chip: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: borderRadius.round,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipText: {
    ...typography.subhead,
    color: colors.primaryDark,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: spacing.md,
    gap: spacing.sm,
  },
  input: {
    ...typography.body,
    flex: 1,
    minWidth: 0,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    borderRadius: borderRadius.lg,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
    color: colors.text.primary,
  },
  sendButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
  },
  disabled: {
    opacity: 0.4,
  },

  // Consent
  consent: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xxl,
  },
  consentIcon: {
    marginBottom: spacing.lg,
  },
  consentTitle: {
    ...typography.title,
    color: colors.text.primary,
    textAlign: 'center',
  },
  consentBody: {
    ...typography.body,
    color: colors.text.secondary,
    textAlign: 'center',
    marginTop: spacing.md,
    lineHeight: 22,
  },
  consentSmall: {
    ...typography.caption,
    color: colors.text.muted,
    textAlign: 'center',
    marginTop: spacing.lg,
  },

  // "AI editor is on · Turn off" and "Try the AI editor"
  switchLink: {
    marginTop: spacing.lg,
    paddingVertical: spacing.sm,
  },
  switchLinkText: {
    ...typography.caption,
    color: colors.text.secondary,
    textAlign: 'center',
  },
  switchLinkAction: {
    color: colors.primaryDark,
  },
});
