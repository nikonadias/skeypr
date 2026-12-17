import { useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { useLanguage } from '@/state/LanguageContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';
import type { ParsedContact } from '@/types/outreach';

/**
 * Bottom sheet for typing ONE contact into a list by hand.
 *
 * The third way into a list, alongside CSV import and the iOS contact picker.
 * Those two both assume the person already exists somewhere machine-readable;
 * this one is for the person you just met, whose name you have and nothing
 * else. Hence: only the name is required, and Save is live the moment it has
 * a non-blank character.
 *
 * Phones and emails are single fields here even though `ParsedContact` carries
 * arrays — a second number is an edit, not a first capture, and asking for one
 * up front buys a taller form for a field almost nobody fills at this moment.
 */

interface SheetProps {
  listName: string;
  onSave: (contact: ParsedContact) => void;
  onClose: () => void;
}

export function AddContactSheet({ visible, ...rest }: SheetProps & { visible: boolean }) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={rest.onClose}>
      {/* Body remounts per open so the form always starts empty. */}
      {visible ? <SheetBody {...rest} /> : null}
    </Modal>
  );
}

function SheetBody({ listName, onSave, onClose }: SheetProps) {
  const { t } = useLanguage();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [company, setCompany] = useState('');

  const canSave = name.trim().length > 0;

  const save = () => {
    if (!canSave) return;
    const phones = phone.trim() ? [phone.trim()] : [];
    const emails = email.trim() ? [email.trim()] : [];
    onSave({
      name: name.trim(),
      phones,
      emails,
      company: company.trim() || undefined,
      tags: [],
      custom: {},
    });
    onClose();
  };

  return (
    <Pressable style={styles.backdrop} onPress={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
          <Text style={styles.title}>{t('outreach.addContact')}</Text>
          <Text style={styles.subtitle}>{listName}</Text>

          <TextInput
            style={styles.input}
            placeholder={t('outreach.fieldName')}
            placeholderTextColor={Palette.textMuted}
            value={name}
            onChangeText={setName}
            autoFocus
            autoCapitalize="words"
            testID="add-contact-name"
          />
          <TextInput
            style={styles.input}
            placeholder={t('outreach.fieldPhone')}
            placeholderTextColor={Palette.textMuted}
            value={phone}
            onChangeText={setPhone}
            keyboardType="phone-pad"
            testID="add-contact-phone"
          />
          <TextInput
            style={styles.input}
            placeholder={t('outreach.fieldEmail')}
            placeholderTextColor={Palette.textMuted}
            value={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            testID="add-contact-email"
          />
          <TextInput
            style={styles.input}
            placeholder={t('outreach.fieldCompany')}
            placeholderTextColor={Palette.textMuted}
            value={company}
            onChangeText={setCompany}
            testID="add-contact-company"
          />

          <View style={styles.actions}>
            <Pressable style={styles.skipBtn} onPress={onClose} hitSlop={6}>
              <Text style={styles.skipText}>{t('common.cancel')}</Text>
            </Pressable>
            <Pressable
              style={[styles.saveBtn, !canSave && styles.saveBtnOff]}
              onPress={save}
              disabled={!canSave}
              testID="add-contact-save">
              <Text style={styles.saveText}>{t('common.save')}</Text>
            </Pressable>
          </View>
        </Pressable>
      </KeyboardAvoidingView>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: Palette.surface01,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    padding: 20,
    paddingBottom: 36,
    gap: 10,
    borderWidth: 1,
    borderColor: Palette.ink08,
  },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle },
  subtitle: {
    fontFamily: Fonts.serif,
    color: Palette.textDim,
    fontSize: Type.body,
    marginBottom: 4,
  },
  input: {
    backgroundColor: Palette.surface1,
    borderRadius: Radius.card,
    padding: 12,
    color: Palette.text,
    fontFamily: Fonts.serif,
    fontSize: Type.body,
  },
  actions: { flexDirection: 'row', gap: 10, marginTop: 8 },
  skipBtn: {
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: Radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  skipText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  saveBtn: {
    flex: 1,
    backgroundColor: Palette.greenDeep,
    borderWidth: 1,
    borderColor: Palette.green,
    borderRadius: Radius.pill,
    paddingVertical: 12,
    alignItems: 'center',
  },
  saveBtnOff: { opacity: 0.4 },
  saveText: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.body },
});
