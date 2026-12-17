import { Component, type ErrorInfo, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Type } from '@/theme/skeypr';

/**
 * The last net under the whole app: a render error shows a way back instead
 * of a white screen. Try again remounts what is inside, and everything the
 * person has lives in the stores, so nothing is lost by remounting.
 */
function Fallback({ onRetry }: { onRetry: () => void }) {
  const { t } = useLanguage();
  return (
    <View style={styles.root} testID="error-boundary">
      <Text style={styles.title}>{t('boundary.title')}</Text>
      <Text style={styles.body}>{t('boundary.body')}</Text>
      <Pressable onPress={onRetry} style={styles.button} accessibilityRole="button" testID="error-boundary-retry">
        <Text style={styles.buttonText}>{t('boundary.retry')}</Text>
      </Pressable>
    </View>
  );
}

interface State {
  failed: boolean;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.warn('Skeypr render error', error.message, info.componentStack);
  }

  render() {
    if (this.state.failed) return <Fallback onRetry={() => this.setState({ failed: false })} />;
    return this.props.children;
  }
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Palette.bg, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12 },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.screenTitle, textAlign: 'center' },
  body: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, lineHeight: 21, textAlign: 'center' },
  button: { marginTop: 8, paddingVertical: 12, paddingHorizontal: 24 },
  buttonText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
});
