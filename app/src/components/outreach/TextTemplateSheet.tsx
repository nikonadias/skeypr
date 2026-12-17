import { useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Pressable } from '@/components/ui/Press';

import { renderTemplate, type TemplateContact, type TextTemplate } from '@/services/textTemplates';
import { useLanguage } from '@/state/LanguageContext';
import { useTextTemplates } from '@/state/TextTemplatesContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';

/**
 * Bottom sheet shown by the Text action: pick a pre-written template (previewed
 * with the contact's name/company already filled in), send a blank message, or
 * add/edit templates inline. Choosing a row hands the rendered body back via
 * `onSend` — the caller opens the sms: composer and logs the touch.
 */

interface SheetProps {
  contact: TemplateContact;
  onSend: (body?: string) => void;
  onClose: () => void;
}

export function TextTemplateSheet({ visible, ...rest }: SheetProps & { visible: boolean }) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={rest.onClose}>
      {/* Body remounts per open so the editor always starts closed. */}
      {visible ? <SheetBody {...rest} /> : null}
    </Modal>
  );
}

type EditorState =
  | { mode: 'closed' }
  | { mode: 'new' }
  | { mode: 'edit'; template: TextTemplate };

function SheetBody({ contact, onSend, onClose }: SheetProps) {
  const { t } = useLanguage();
  const { templates, addTemplate, updateTemplate, deleteTemplate } = useTextTemplates();
  const [editor, setEditor] = useState<EditorState>({ mode: 'closed' });

  const send = (body?: string) => {
    onSend(body);
    onClose();
  };

  return (
    <Pressable style={styles.backdrop} onPress={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
          <Text style={styles.title}>{t('outreach.templates.title')}</Text>
          <Text style={styles.subtitle}>{contact.name}</Text>

          {editor.mode === 'closed' ? (
            <ScrollView style={styles.listWrap} keyboardShouldPersistTaps="handled">
              {templates.map((tpl) => (
                <View key={tpl.id} style={styles.row}>
                  <Pressable style={styles.rowMain} onPress={() => send(renderTemplate(tpl.body, contact))}>
                    <Text style={styles.rowName}>{tpl.name}</Text>
                    <Text style={styles.rowPreview} numberOfLines={2}>
                      {renderTemplate(tpl.body, contact)}
                    </Text>
                  </Pressable>
                  <Pressable
                    hitSlop={8}
                    onPress={() => setEditor({ mode: 'edit', template: tpl })}>
                    <Text style={styles.editLink}>{t('outreach.templates.edit')}</Text>
                  </Pressable>
                </View>
              ))}

              <Pressable style={styles.row} onPress={() => send(undefined)}>
                <Text style={[styles.rowName, styles.blankText]}>{t('outreach.templates.blank')}</Text>
              </Pressable>

              <Pressable style={styles.newRow} onPress={() => setEditor({ mode: 'new' })}>
                <Text style={styles.newText}>+ {t('outreach.templates.new')}</Text>
              </Pressable>
            </ScrollView>
          ) : (
            <TemplateEditor
              template={editor.mode === 'edit' ? editor.template : undefined}
              onSave={(name, body) => {
                if (editor.mode === 'edit') updateTemplate(editor.template.id, { name, body });
                else addTemplate(name, body);
                setEditor({ mode: 'closed' });
              }}
              onDelete={
                editor.mode === 'edit'
                  ? () => {
                      deleteTemplate(editor.template.id);
                      setEditor({ mode: 'closed' });
                    }
                  : undefined
              }
              onCancel={() => setEditor({ mode: 'closed' })}
            />
          )}
        </Pressable>
      </KeyboardAvoidingView>
    </Pressable>
  );
}

function TemplateEditor({
  template,
  onSave,
  onDelete,
  onCancel,
}: {
  template?: TextTemplate;
  onSave: (name: string, body: string) => void;
  onDelete?: () => void;
  onCancel: () => void;
}) {
  const { t } = useLanguage();
  const [name, setName] = useState(template?.name ?? '');
  const [body, setBody] = useState(template?.body ?? '');
  const canSave = name.trim().length > 0 && body.trim().length > 0;

  return (
    <View style={styles.editor}>
      <TextInput
        style={styles.nameInput}
        placeholder={t('outreach.templates.name')}
        placeholderTextColor={Palette.textMuted}
        value={name}
        onChangeText={setName}
      />
      <TextInput
        style={styles.bodyInput}
        placeholder={t('outreach.templates.body')}
        placeholderTextColor={Palette.textMuted}
        value={body}
        onChangeText={setBody}
        multiline
      />
      <Text style={styles.hint}>{t('outreach.templates.hint')}</Text>

      <View style={styles.actions}>
        <Pressable style={styles.skipBtn} onPress={onCancel} hitSlop={6}>
          <Text style={styles.skipText}>{t('common.cancel')}</Text>
        </Pressable>
        {onDelete && (
          <Pressable style={styles.skipBtn} onPress={onDelete} hitSlop={6}>
            <Text style={styles.deleteText}>{t('common.delete')}</Text>
          </Pressable>
        )}
        <Pressable
          style={[styles.saveBtn, !canSave && styles.saveBtnOff]}
          onPress={() => canSave && onSave(name, body)}
          disabled={!canSave}>
          <Text style={styles.saveText}>{t('common.save')}</Text>
        </Pressable>
      </View>
    </View>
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
    maxHeight: '80%',
  },
  title: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle },
  subtitle: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, marginBottom: 4 },
  listWrap: { flexGrow: 0 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: Palette.ink05,
    borderRadius: Radius.card,
    padding: 12,
    marginBottom: 8,
  },
  rowMain: { flex: 1, gap: 2 },
  rowName: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  rowPreview: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  editLink: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  blankText: { fontFamily: Fonts.serif, color: Palette.textDim },
  newRow: { alignItems: 'center', paddingVertical: 10 },
  newText: { fontFamily: Fonts.serif, color: Palette.green, fontSize: Type.body },
  editor: { gap: 8 },
  nameInput: {
    backgroundColor: Palette.surface1,
    borderRadius: Radius.card,
    padding: 12,
    color: Palette.text,
    fontFamily: Fonts.serif,
    fontSize: Type.body,
  },
  bodyInput: {
    backgroundColor: Palette.surface1,
    borderRadius: Radius.card,
    padding: 12,
    color: Palette.text,
    fontFamily: Fonts.serif,
    fontSize: Type.body,
    minHeight: 84,
  },
  hint: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  actions: { flexDirection: 'row', gap: 10, marginTop: 8 },
  skipBtn: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    justifyContent: 'center',
    backgroundColor: Palette.surface2,
    borderRadius: 14,
  },
  skipText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  deleteText: { fontFamily: Fonts.serif, color: Palette.danger, fontSize: Type.body },
  saveBtn: {
    flex: 1,
    backgroundColor: Palette.greenDeep,
    borderRadius: 14,
    paddingVertical: 12,
    alignItems: 'center',
  },
  saveBtnOff: { backgroundColor: Palette.surface3, opacity: 0.7 },
  saveText: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.body },
});
