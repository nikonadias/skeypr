import { useEffect, useRef } from 'react';
import { Alert } from 'react-native';

import { getConsent, setConsent } from '@/ai/privacy';
import { useAuth } from '@/state/AuthContext';
import { useLanguage } from '@/state/LanguageContext';

/**
 * Older builds turned AI on at sign in without naming who runs it. Those
 * people are asked once, and until they say yes the agent stays off.
 */
export function ConsentRecheck() {
  const auth = useAuth();
  const { t } = useLanguage();
  const asked = useRef(false);

  useEffect(() => {
    if (auth.status !== 'signedIn' || asked.current) return;
    asked.current = true;
    void (async () => {
      const consent = await getConsent();
      if (!consent.skeyprCloud || consent.thirdPartyModels) return;
      Alert.alert(t('consent.title'), t('consent.body'), [
        { text: t('consent.no'), style: 'cancel', onPress: () => void setConsent({ skeyprCloud: false, thirdPartyModels: false }) },
        { text: t('consent.yes'), onPress: () => void setConsent({ skeyprCloud: true, thirdPartyModels: true }) },
      ]);
    })();
  }, [auth.status, t]);

  return null;
}
