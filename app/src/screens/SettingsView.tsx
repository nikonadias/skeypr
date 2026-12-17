import { StorageUsage } from '@/components/StorageUsage';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReactNode } from 'react';
import DateTimePicker, { DateTimePickerEvent } from '@react-native-community/datetimepicker';
import * as Location from 'expo-location';
import { useRouter, type Href } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useState } from 'react';
import { Alert, Platform, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { Pressable } from '@/components/ui/Press';
import Svg, { Line, Polyline } from 'react-native-svg';

import Constants from 'expo-constants';

import { ColorPickerField } from '@/components/ColorPickerField';
import {
  hapticsEnabled,
  loadHapticsEnabled,
  setHapticsEnabled,
  tapFeedback,
} from '@/services/haptics';
import { PerfectWeekPreview } from '@/components/geometry/PerfectWeekPreview';
import LanguageSelector from '@/components/LanguageSelector';
import { RotatingMotto } from '@/components/RotatingMotto';
import { Screen, ScreenTitle } from '@/components/Screen';
import { BackLink } from '@/components/ui/BackLink';
import { loadAppearance, setAppearance, type AppearanceChoice } from '@/lib/appearance';
import { useDemoUnlock } from '@/lib/demoUnlock';
import { getIntroReplay, setIntroReplay } from '@/lib/onboardingFlags';
import { dayShort, type TransKey } from '@/lib/translations';
import type { Element, ElementSchedule, Signal, SignalNotification } from '@/lib/types';
import { exportBackup, getLastBackupAt } from '@/services/dataExport';
import { formatRelative } from '@/services/outreachHelpers';
import { hourLabel, sameWindow, sleepWindowFromElements, useSleepWindow } from '@/services/sleepWindow';
import { getWeatherOptIn, setTempUnit, setWeatherOptIn } from '@/services/weather';
import { useTempUnit } from '@/components/WeatherChip';
import { suggestedSleepWindow } from '@/services/whoop';
import { isBeta } from '@/lib/releaseChannel';
import { useAuth } from '@/state/AuthContext';
import { useCalendar } from '@/state/CalendarContext';
import { useLanguage } from '@/state/LanguageContext';
import { vaultFileSupported } from '../../modules/skeypr-vault-file';
import { featureOn } from '@/lib/releaseChannel';
import { wipeVault } from '@/services/rambleVault';
import { useAppleHealth, useEventsOnScreen } from '@/state/AppleHealthContext';
import { useLinkedCalendars } from '@/state/LinkedCalendarsContext';
import { formatSyncStatus, useSyncStatus } from '@/state/SyncContext';
import { useLock } from '@/state/LockContext';
import { useProfile } from '@/state/ProfileContext';
import { useTour } from '@/state/TourContext';
import { Fonts, Palette, Radius, Type } from '@/theme/skeypr';
import { goBack } from '@/components/ui/goBack';

// 'main' is the Utilities hub; 'settings' is the Settings utility (config).
// Your Week and Categories moved to Your Data (/you) on 2026-10-31.
export type Section = 'main' | 'settings' | 'account' | 'app' | 'privacy' | 'about' | 'legal';
const SECTIONS: readonly Section[] = ['main', 'settings', 'account', 'app', 'privacy', 'about', 'legal'];
export function isSettingsSection(v: unknown): v is Section {
  return typeof v === 'string' && (SECTIONS as readonly string[]).includes(v);
}

// LOGIC constants — Element.schedules.activeDays are stored as these two-letter
// English codes, so they must never be translated. Display labels come from
// dayShort(lang, index) at render time.
const DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const UNITS: SignalNotification['unit'][] = ['minutes', 'hours', 'days'];
const UNIT_KEY: Record<SignalNotification['unit'], TransKey> = {
  minutes: 'settings.unit.minutes',
  hours: 'settings.unit.hours',
  days: 'settings.unit.days',
};

export function newId() {
  return `${Date.now()}_${Math.round(Math.random() * 1e6)}`;
}
const id = newId;

function timeToDate(t: string) {
  const [h, m] = (t || '09:00').split(':').map((n) => parseInt(n, 10));
  const d = new Date();
  d.setHours(Number.isNaN(h) ? 9 : h, Number.isNaN(m) ? 0 : m, 0, 0);
  return d;
}
function dateToTime(d: Date) {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Small inline check icon (matches the web polyline 20 6 9 17 4 12). */
function CheckIcon({ size = 12, color = Palette.text }: { size?: number; color?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
      <Polyline points="20 6 9 17 4 12" />
    </Svg>
  );
}
/** Small inline X icon. */
function XIcon({ size = 12, color = Palette.text }: { size?: number; color?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Line x1="18" y1="6" x2="6" y2="18" />
      <Line x1="6" y1="6" x2="18" y2="18" />
    </Svg>
  );
}

function Card({ label, children, height }: { label: string; children: React.ReactNode; height?: number }) {
  return (
    <View style={[styles.card, height ? { minHeight: height } : null]}>
      <Text style={styles.cardLabel}>{label}</Text>
      <View style={styles.cardContent}>{children}</View>
    </View>
  );
}

/**
 * Measured sleep is only ever offered. Nothing changes until the person taps
 * Use these hours, and one tap gives the day view back to their Sleep category.
 */
function SleepSuggestion() {
  const { t } = useLanguage();
  const { events: stored, elements } = useCalendar();
  const events = useEventsOnScreen(stored);
  const health = useAppleHealth();
  const [accepted, setAccepted] = useSleepWindow();
  const connected = useLinkedCalendars().some((s) => s.provider.key === 'whoop' && s.connected) || health.on;
  const range = (w: { from: number; to: number }) => t('settings.sleepRange').replace('{from}', hourLabel(w.from)).replace('{to}', hourLabel(w.to));
  if (accepted) {
    return (
      <Card label={t('settings.sleep')}>
        <Text style={styles.bodyStrong}>{range(accepted)}</Text>
        <Pressable onPress={() => void setAccepted(null)} hitSlop={6} testID="sleep-suggestion-undo">
          <Text style={styles.link}>{t('settings.sleepUseMine')}</Text>
        </Pressable>
      </Card>
    );
  }
  if (!connected) return null;
  const suggestion = suggestedSleepWindow(events, new Date());
  if (!suggestion || sameWindow(suggestion, sleepWindowFromElements(elements))) return null;
  return (
    <Card label={t('settings.sleep')}>
      <Text style={styles.bodyStrong}>{`${t('settings.sleepMeasured')} ${range(suggestion)}`}</Text>
      <Text style={styles.subtitle}>{t('settings.sleepSub')}</Text>
      <Pressable onPress={() => void setAccepted(suggestion)} hitSlop={6} testID="sleep-suggestion-accept">
        <Text style={styles.link}>{t('settings.sleepAccept')}</Text>
      </Pressable>
    </Card>
  );
}

type EditableItem = { id: string; name: string; color: string; desc?: string };

/** Reusable add/edit/delete list — used for Reminder categories. */
export function EditableList({
  title,
  subtitle,
  items,
  shape,
  withDesc,
  max = 7,
  onAdd,
  onEdit,
  onDelete,
  onBack,
}: {
  title: string;
  subtitle: string;
  items: EditableItem[];
  shape: 'square' | 'circle';
  withDesc?: boolean;
  max?: number;
  onAdd: (d: { name: string; color: string; desc?: string }) => void;
  onEdit: (id: string, updates: { name?: string; color?: string; desc?: string }) => void;
  onDelete: (id: string) => void;
  /** When given, a back link is drawn at the top of the list; Your Data hosts these under its own button and passes none. */
  onBack?: () => void;
}) {
  const { t } = useLanguage();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState<string>(Palette.green);
  const swatchRadius = shape === 'circle' ? 11 : 3;

  const submitNew = () => {
    if (!newName.trim()) return;
    onAdd({ name: newName.trim(), color: newColor, desc: withDesc ? '' : undefined });
    setNewName('');
    setNewColor(Palette.green);
    setAdding(false);
  };

  return (
    <ScrollView contentContainerStyle={styles.list}>
      {onBack ? <BackLink onPress={onBack} /> : null}
      <Text style={styles.editorTitle}>{title}</Text>
      <Text style={styles.editorSub}>{subtitle}</Text>

      {items.map((it) => (
        <View key={it.id} style={styles.editRow}>
          <Pressable
            style={styles.editRowHead}
            onPress={() => setEditingId(editingId === it.id ? null : it.id)}
            hitSlop={4}>
            <View style={[styles.swatch, { backgroundColor: it.color, borderRadius: swatchRadius }]} />
            <Text style={styles.editName}>{it.name || t('common.untitled')}</Text>
            <Text style={styles.editPencil}>{editingId === it.id ? t('common.done') : t('common.edit')}</Text>
          </Pressable>

          {editingId === it.id && (
            <View style={styles.editBody}>
              <TextInput
                value={it.name}
                onChangeText={(v) => onEdit(it.id, { name: v })}
                placeholder={t('editor.name')}
                placeholderTextColor={Palette.textMuted}
                style={styles.input}
              />
              {withDesc && (
                <TextInput
                  value={it.desc ?? ''}
                  onChangeText={(v) => onEdit(it.id, { desc: v })}
                  placeholder={t('settings.descPlaceholder')}
                  placeholderTextColor={Palette.textMuted}
                  style={styles.input}
                />
              )}
              <ColorPickerField value={it.color} onChange={(c) => onEdit(it.id, { color: c })} shape={shape} />
              <Pressable
                onPress={() =>
                  Alert.alert(t('common.delete'), t('common.deleteNameConfirm').replace('{name}', it.name), [
                    { text: t('common.cancel'), style: 'cancel' },
                    { text: t('common.delete'), style: 'destructive', onPress: () => { onDelete(it.id); setEditingId(null); } },
                  ])
                }
                hitSlop={6}>
                <Text style={styles.deleteText}>{t('common.delete')}</Text>
              </Pressable>
            </View>
          )}
        </View>
      ))}

      {adding ? (
        <View style={styles.editBody}>
          <TextInput
            value={newName}
            onChangeText={setNewName}
            placeholder={t('settings.newNamePlaceholder')}
            placeholderTextColor={Palette.textMuted}
            style={styles.input}
            autoFocus
          />
          <ColorPickerField value={newColor} onChange={setNewColor} shape={shape} />
          <View style={styles.addBtnRow}>
            <Pressable style={[styles.addBtn, !newName.trim() && styles.addBtnOff]} onPress={submitNew} disabled={!newName.trim()}>
              <Text style={styles.addBtnText}>{t('common.create')}</Text>
            </Pressable>
            <Pressable style={styles.cancelBtn} onPress={() => { setAdding(false); setNewName(''); }}>
              <Text style={styles.cancelText}>{t('common.cancel')}</Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <Pressable
          style={[styles.addRow, items.length >= max && styles.addBtnOff]}
          onPress={() => setAdding(true)}
          disabled={items.length >= max}>
          <Text style={styles.addRowText}>
            {items.length >= max ? t('settings.maxN').replace('{n}', String(max)) : `+ ${t('common.add')}`}
          </Text>
        </Pressable>
      )}
    </ScrollView>
  );
}

/** Three-pill unit selector for notification lead-times. */
function UnitPills({ value, onChange }: { value: SignalNotification['unit']; onChange: (u: SignalNotification['unit']) => void }) {
  const { t } = useLanguage();
  return (
    <View style={styles.unitRow}>
      {UNITS.map((u) => (
        <Pressable key={u} onPress={() => onChange(u)} style={[styles.unitPill, value === u && styles.unitPillActive]}>
          <Text style={[styles.unitPillText, value === u && styles.unitPillTextActive]}>{t(UNIT_KEY[u])}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** Elements editor — per-element Layout (schedule) editing. */
export function ElementsEditor({
  elements,
  max = 7,
  onAdd,
  onEdit,
  onDelete,
  onBack,
}: {
  elements: Element[];
  max?: number;
  onAdd: (d: { name: string; color: string }) => void;
  onEdit: (id: string, u: Partial<Element>) => void;
  onDelete: (id: string) => void;
  /** When given, a back link is drawn at the top of the list; Your Data hosts these under its own button and passes none. */
  onBack?: () => void;
}) {
  const { lang, t } = useLanguage();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState<string>(Palette.green);
  const [picker, setPicker] = useState<{ scheduleId: string; rangeIndex: number; field: 'startTime' | 'endTime' } | null>(null);

  const editingEl = elements.find((e) => e.id === editingId);

  const setSchedules = (el: Element, schedules: ElementSchedule[]) => onEdit(el.id, { schedules });

  const toggleDay = (el: Element, sched: ElementSchedule, day: string) => {
    const days = sched.activeDays.includes(day)
      ? sched.activeDays.filter((d) => d !== day)
      : [...sched.activeDays, day];
    setSchedules(el, (el.schedules || []).map((s) => (s.id === sched.id ? { ...s, activeDays: days } : s)));
  };

  const updateRange = (el: Element, scheduleId: string, i: number, field: 'startTime' | 'endTime', value: string) => {
    setSchedules(el, (el.schedules || []).map((s) =>
      s.id === scheduleId ? { ...s, timeRanges: s.timeRanges.map((r, ri) => (ri === i ? { ...r, [field]: value } : r)) } : s,
    ));
  };

  const removeRange = (el: Element, sched: ElementSchedule, i: number) => {
    setSchedules(el, (el.schedules || []).map((s) =>
      s.id === sched.id ? { ...s, timeRanges: s.timeRanges.filter((_, ri) => ri !== i) } : s,
    ));
  };

  const addRange = (el: Element, sched: ElementSchedule) => {
    setSchedules(el, (el.schedules || []).map((s) =>
      s.id === sched.id ? { ...s, timeRanges: [...s.timeRanges, { startTime: '09:00', endTime: '17:00' }] } : s,
    ));
  };

  const deleteLayout = (el: Element, sched: ElementSchedule) =>
    setSchedules(el, (el.schedules || []).filter((s) => s.id !== sched.id));

  const addLayout = (el: Element) =>
    setSchedules(el, [...(el.schedules || []), { id: id(), activeDays: [], timeRanges: [{ startTime: '09:00', endTime: '17:00' }] }]);

  const pickerValue = () => {
    if (!picker || !editingEl) return new Date();
    const sched = (editingEl.schedules || []).find((s) => s.id === picker.scheduleId);
    const range = sched?.timeRanges[picker.rangeIndex];
    return timeToDate(range ? range[picker.field] : '09:00');
  };

  const onPickerChange = (event: DateTimePickerEvent, date?: Date) => {
    if (!picker || !editingEl || event.type === 'dismissed') {
      setPicker(null);
      return;
    }
    if (date) updateRange(editingEl, picker.scheduleId, picker.rangeIndex, picker.field, dateToTime(date));
    if (Platform.OS !== 'ios') setPicker(null);
  };

  const submitNew = () => {
    if (!newName.trim()) return;
    onAdd({ name: newName.trim(), color: newColor });
    setNewName('');
    setNewColor(Palette.green);
    setAdding(false);
  };

  return (
    <ScrollView contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled">
      {onBack ? <BackLink onPress={onBack} /> : null}
      <Text style={styles.editorTitle}>{t('settings.elements')}</Text>
      <Text style={styles.editorSub}>{t('settings.elementsSub')}</Text>

      {/* Live sundial preview of the planned perfect week — updates as schedules change. */}
      <View style={styles.previewWrap}>
        <PerfectWeekPreview size={230} />
      </View>

      {elements.map((el) => {
        const editing = editingId === el.id;
        return (
          <View key={el.id} style={[styles.editRow, editing && styles.editRowActive]}>
            <Pressable style={styles.editRowHead} onPress={() => { setEditingId(editing ? null : el.id); setPicker(null); }} hitSlop={4}>
              <View style={[styles.swatch, { backgroundColor: el.color, borderRadius: 3 }]} />
              <Text style={styles.editName}>{el.name || t('common.untitled')}</Text>
              <Text style={styles.editPencil}>{editing ? t('common.done') : t('common.edit')}</Text>
            </Pressable>

            {editing && (
              <View style={styles.editBody}>
                <TextInput
                  value={el.name}
                  onChangeText={(v) => onEdit(el.id, { name: v })}
                  placeholder={t('settings.elementName')}
                  placeholderTextColor={Palette.textMuted}
                  style={styles.input}
                />
                <ColorPickerField value={el.color} onChange={(c) => onEdit(el.id, { color: c })} shape="square" />

                <View style={{ gap: 12 }}>
                  {(el.schedules || []).length === 0 && (
                    <Text style={styles.emptyLayouts}>{t('settings.noLayouts')}</Text>
                  )}

                  {(el.schedules || []).map((sched, sIdx) => (
                    <View key={sched.id} style={styles.layoutCard}>
                      <View style={styles.layoutHead}>
                        <Text style={styles.layoutLabel}>{t('settings.layoutN').replace('{n}', String(sIdx + 1))}</Text>
                        <Pressable style={styles.deleteLayoutBtn} onPress={() => deleteLayout(el, sched)} hitSlop={4}>
                          <Text style={styles.deleteLayoutText}>{t('settings.deleteLayout')}</Text>
                        </Pressable>
                      </View>

                      <Text style={styles.fieldLabel}>{t('settings.activeDays')}</Text>
                      <View style={styles.dayRow}>
                        {DAYS.map((day, dayIdx) => {
                          const active = sched.activeDays.includes(day);
                          const usedElsewhere = (el.schedules || []).some((s) => s.id !== sched.id && s.activeDays.includes(day));
                          return (
                            <Pressable
                              key={day}
                              disabled={usedElsewhere}
                              onPress={() => toggleDay(el, sched, day)}
                              style={[styles.dayPill, active ? styles.dayPillActive : usedElsewhere ? styles.dayPillUsed : styles.dayPillIdle]}>
                              <Text style={[styles.dayPillText, active ? styles.dayPillTextActive : usedElsewhere ? styles.dayPillTextUsed : styles.dayPillTextIdle]}>
                                {/* Two-letter display label ('Su' / 'Do'); the stored value stays English. */}
                                {dayShort(lang, dayIdx).charAt(0) + dayShort(lang, dayIdx).charAt(1).toLowerCase()}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>

                      <Text style={styles.fieldLabel}>{t('settings.timeIntervals')}</Text>
                      <View style={{ gap: 8 }}>
                        {sched.timeRanges.map((range, tIdx) => (
                          <View key={tIdx} style={styles.intervalRow}>
                            <Pressable style={styles.timeBtn} onPress={() => setPicker({ scheduleId: sched.id, rangeIndex: tIdx, field: 'startTime' })}>
                              <Text style={styles.timeText}>{range.startTime}</Text>
                            </Pressable>
                            <Text style={styles.timeDash}>to</Text>
                            <Pressable style={styles.timeBtn} onPress={() => setPicker({ scheduleId: sched.id, rangeIndex: tIdx, field: 'endTime' })}>
                              <Text style={styles.timeText}>{range.endTime}</Text>
                            </Pressable>
                            <Pressable style={styles.intervalRemove} onPress={() => removeRange(el, sched, tIdx)} hitSlop={6}>
                              <Text style={styles.intervalRemoveText}>✕</Text>
                            </Pressable>
                          </View>
                        ))}
                        <Pressable style={styles.addIntervalBtn} onPress={() => addRange(el, sched)}>
                          <Text style={styles.addIntervalText}>{t('settings.addInterval')}</Text>
                        </Pressable>
                      </View>
                    </View>
                  ))}

                  <Pressable style={styles.addLayoutBtn} onPress={() => addLayout(el)}>
                    <Text style={styles.addLayoutText}>{t('settings.addLayout')}</Text>
                  </Pressable>
                </View>

                {picker && (
                  <View style={styles.pickerWrap}>
                    <DateTimePicker
                      value={pickerValue()}
                      mode="time"
                      is24Hour
                      display={Platform.OS === 'ios' ? 'spinner' : 'default'}
                      onChange={onPickerChange}
                    />
                    {Platform.OS === 'ios' && (
                      <Pressable style={styles.pickerDone} onPress={() => setPicker(null)}>
                        <Text style={styles.pickerDoneText}>{t('common.done')}</Text>
                      </Pressable>
                    )}
                  </View>
                )}

                <View style={styles.actionRow}>
                  <Pressable style={styles.doneBtn} onPress={() => { setEditingId(null); setPicker(null); }}>
                    <CheckIcon />
                    <Text style={styles.doneBtnText}>{t('common.done')}</Text>
                  </Pressable>
                  <Pressable
                    style={styles.deleteElBtn}
                    onPress={() =>
                      Alert.alert(t('common.delete'), t('common.deleteNameConfirm').replace('{name}', el.name), [
                        { text: t('common.cancel'), style: 'cancel' },
                        { text: t('common.delete'), style: 'destructive', onPress: () => { onDelete(el.id); setEditingId(null); } },
                      ])
                    }>
                    <XIcon />
                    <Text style={styles.deleteElBtnText}>{t('settings.deleteElement')}</Text>
                  </Pressable>
                </View>
              </View>
            )}
          </View>
        );
      })}

      {adding ? (
        <View style={styles.editBody}>
          <TextInput
            value={newName}
            onChangeText={setNewName}
            placeholder={t('settings.elementNameEg')}
            placeholderTextColor={Palette.textMuted}
            style={styles.input}
            autoFocus
          />
          <ColorPickerField value={newColor} onChange={setNewColor} shape="square" />
          <View style={styles.addBtnRow}>
            <Pressable style={[styles.addBtn, !newName.trim() && styles.addBtnOff]} onPress={submitNew} disabled={!newName.trim()}>
              <Text style={styles.addBtnText}>{t('common.create')}</Text>
            </Pressable>
            <Pressable style={styles.cancelBtn} onPress={() => { setAdding(false); setNewName(''); }}>
              <Text style={styles.cancelText}>{t('common.cancel')}</Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <Pressable
          style={[styles.addRow, elements.length >= max && styles.addBtnOff]}
          onPress={() => setAdding(true)}
          disabled={elements.length >= max}>
          <Text style={styles.addRowText}>
            {elements.length >= max ? t('settings.maxN').replace('{n}', String(max)) : `+ ${t('settings.addElement')}`}
          </Text>
        </Pressable>
      )}
    </ScrollView>
  );
}

/** Signals (event categories) editor — name/color/desc + default notifications. */
export function SignalsEditor({
  signals,
  max = 7,
  onAdd,
  onEdit,
  onDelete,
  onBack,
}: {
  signals: Signal[];
  max?: number;
  onAdd: (d: { name: string; color: string; desc?: string; notifications?: SignalNotification[] }) => void;
  onEdit: (id: string, u: Partial<Signal>) => void;
  onDelete: (id: string) => void;
  /** When given, a back link is drawn at the top of the list; Your Data hosts these under its own button and passes none. */
  onBack?: () => void;
}) {
  const { t } = useLanguage();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState<string>(Palette.green);
  const [newDesc, setNewDesc] = useState('');
  const [newNotifs, setNewNotifs] = useState<SignalNotification[]>([]);

  // Shared "add notification" draft. `notifTarget` = signal id being edited, or '__new__' for the add-form.
  const [notifTarget, setNotifTarget] = useState<string | null>(null);
  const [notifValue, setNotifValue] = useState('');
  const [notifUnit, setNotifUnit] = useState<SignalNotification['unit']>('minutes');

  const resetNotifDraft = () => { setNotifTarget(null); setNotifValue(''); setNotifUnit('minutes'); };

  const commitNotif = (existing: SignalNotification[], apply: (list: SignalNotification[]) => void) => {
    const v = Number(notifValue);
    if (!notifValue.trim() || Number.isNaN(v) || v <= 0) return;
    apply([...existing, { value: v, unit: notifUnit }]);
    resetNotifDraft();
  };

  const submitNew = () => {
    if (!newName.trim()) return;
    onAdd({ name: newName.trim(), color: newColor, desc: newDesc, notifications: newNotifs });
    setNewName('');
    setNewColor(Palette.green);
    setNewDesc('');
    setNewNotifs([]);
    resetNotifDraft();
    setAdding(false);
  };

  const renderNotifList = (list: SignalNotification[], onRemove: (idx: number) => void) => (
    <View style={{ gap: 6 }}>
      {list.map((n, idx) => (
        <View key={idx} style={styles.notifChip}>
          <Text style={styles.notifChipText}>{n.value} {t(UNIT_KEY[n.unit])} {t('settings.before')}</Text>
          <Pressable onPress={() => onRemove(idx)} hitSlop={8}>
            <Text style={styles.notifChipRemove}>×</Text>
          </Pressable>
        </View>
      ))}
    </View>
  );

  const renderNotifDraft = (existing: SignalNotification[], apply: (list: SignalNotification[]) => void) => (
    <View style={styles.notifDraft}>
      <View style={styles.notifDraftTop}>
        <TextInput
          value={notifValue}
          onChangeText={setNotifValue}
          keyboardType="number-pad"
          placeholder="15"
          placeholderTextColor={Palette.textMuted}
          style={styles.notifInput}
        />
        <UnitPills value={notifUnit} onChange={setNotifUnit} />
        <Text style={styles.notifBefore}>{t('settings.before')}</Text>
      </View>
      <View style={styles.notifDraftBtns}>
        <Pressable style={styles.notifOk} onPress={() => commitNotif(existing, apply)}>
          <CheckIcon size={11} />
        </Pressable>
        <Pressable style={styles.notifCancel} onPress={resetNotifDraft}>
          <XIcon size={11} color={Palette.danger} />
        </Pressable>
      </View>
    </View>
  );

  return (
    <ScrollView contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled">
      {onBack ? <BackLink onPress={onBack} /> : null}
      <Text style={styles.editorTitle}>{t('settings.eventCategories')}</Text>
      <Text style={styles.editorSub}>{t('settings.signalsSub')}</Text>

      {signals.map((s) => {
        const editing = editingId === s.id;
        return (
          <View key={s.id} style={[styles.editRow, editing && styles.editRowActive]}>
            <Pressable style={styles.editRowHead} onPress={() => { setEditingId(editing ? null : s.id); resetNotifDraft(); }} hitSlop={4}>
              <View style={[styles.swatch, { backgroundColor: s.color, borderRadius: 11 }]} />
              <Text style={styles.editName}>{s.name || t('common.untitled')}</Text>
              <Text style={styles.editPencil}>{editing ? t('common.done') : t('common.edit')}</Text>
            </Pressable>

            {editing && (
              <View style={styles.editBody}>
                <TextInput
                  value={s.name}
                  onChangeText={(v) => onEdit(s.id, { name: v })}
                  placeholder={t('settings.eventName')}
                  placeholderTextColor={Palette.textMuted}
                  style={styles.input}
                />
                <ColorPickerField value={s.color} onChange={(c) => onEdit(s.id, { color: c })} shape="circle" />
                <TextInput
                  value={s.desc ?? ''}
                  onChangeText={(v) => onEdit(s.id, { desc: v })}
                  placeholder={t('settings.useFor')}
                  placeholderTextColor={Palette.textMuted}
                  style={styles.input}
                />

                <View style={{ gap: 8 }}>
                  <View style={styles.notifHeader}>
                    <Text style={styles.fieldLabel}>{t('settings.defaultNotifs')}</Text>
                    <Pressable
                      style={styles.notifAddBtn}
                      onPress={() => (notifTarget === s.id ? resetNotifDraft() : setNotifTarget(s.id))}
                      hitSlop={6}>
                      <Text style={styles.notifAddBtnText}>+</Text>
                    </Pressable>
                  </View>

                  {renderNotifList(s.notifications || [], (idx) =>
                    onEdit(s.id, { notifications: (s.notifications || []).filter((_, i) => i !== idx) }),
                  )}

                  {notifTarget === s.id &&
                    renderNotifDraft(s.notifications || [], (list) => onEdit(s.id, { notifications: list }))}
                </View>

                <View style={styles.actionRow}>
                  <Pressable style={styles.doneBtn} onPress={() => { setEditingId(null); resetNotifDraft(); }}>
                    <CheckIcon />
                    <Text style={styles.doneBtnText}>{t('common.save')}</Text>
                  </Pressable>
                  <Pressable
                    style={styles.deleteElBtn}
                    onPress={() =>
                      Alert.alert(t('common.delete'), t('common.deleteNameConfirm').replace('{name}', s.name), [
                        { text: t('common.cancel'), style: 'cancel' },
                        { text: t('common.delete'), style: 'destructive', onPress: () => { onDelete(s.id); setEditingId(null); } },
                      ])
                    }>
                    <XIcon />
                    <Text style={styles.deleteElBtnText}>{t('common.delete')}</Text>
                  </Pressable>
                </View>
              </View>
            )}
          </View>
        );
      })}

      {adding ? (
        <View style={styles.editBody}>
          <TextInput
            value={newName}
            onChangeText={setNewName}
            placeholder={t('settings.categoryEg')}
            placeholderTextColor={Palette.textMuted}
            style={styles.input}
            autoFocus
          />
          <ColorPickerField value={newColor} onChange={setNewColor} shape="circle" />
          <TextInput
            value={newDesc}
            onChangeText={setNewDesc}
            placeholder={t('settings.categoryFor')}
            placeholderTextColor={Palette.textMuted}
            style={styles.input}
          />

          <View style={{ gap: 8 }}>
            <View style={styles.notifHeader}>
              <Text style={styles.fieldLabel}>{t('settings.defaultNotifs')}</Text>
              <Pressable
                style={styles.notifAddBtn}
                onPress={() => (notifTarget === '__new__' ? resetNotifDraft() : setNotifTarget('__new__'))}
                hitSlop={6}>
                <Text style={styles.notifAddBtnText}>+</Text>
              </Pressable>
            </View>
            {renderNotifList(newNotifs, (idx) => setNewNotifs((prev) => prev.filter((_, i) => i !== idx)))}
            {notifTarget === '__new__' && renderNotifDraft(newNotifs, setNewNotifs)}
          </View>

          <View style={styles.addBtnRow}>
            <Pressable style={[styles.addBtn, !newName.trim() && styles.addBtnOff]} onPress={submitNew} disabled={!newName.trim()}>
              <Text style={styles.addBtnText}>{t('settings.createCategory')}</Text>
            </Pressable>
            <Pressable
              style={styles.cancelBtn}
              onPress={() => { setAdding(false); setNewName(''); setNewDesc(''); setNewNotifs([]); resetNotifDraft(); }}>
              <Text style={styles.cancelText}>{t('common.cancel')}</Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <Pressable
          style={[styles.addRow, signals.length >= max && styles.addBtnOff]}
          onPress={() => setAdding(true)}
          disabled={signals.length >= max}>
          <Text style={styles.addRowText}>
            {signals.length >= max ? t('settings.maxN').replace('{n}', String(max)) : `+ ${t('settings.addCategory')}`}
          </Text>
        </Pressable>
      )}
    </ScrollView>
  );
}

/** A tappable row inside a grouped card: swatches/text on the left. */
function GroupRow({
  title,
  detail,
  onPress,
  swatches,
  shape = 'square',
  last,
}: {
  title: string;
  detail?: string;
  onPress: () => void;
  swatches?: string[];
  shape?: 'square' | 'circle';
  last?: boolean;
}) {
  return (
    <Pressable onPress={onPress} hitSlop={4} style={[styles.groupRow, !last && styles.groupRowDivider]}>
      <View style={styles.groupRowBody}>
        <Text style={styles.bodyStrong}>{title}</Text>
        {swatches && swatches.length > 0 ? (
          <View style={styles.swatchRow}>
            {swatches.map((c, i) => (
              <View key={`${c}${i}`} style={[styles.miniSwatch, { backgroundColor: c, borderRadius: shape === 'circle' ? 7 : 3 }]} />
            ))}
          </View>
        ) : detail ? (
          <Text style={styles.subtitle}>{detail}</Text>
        ) : null}
      </View>
    </Pressable>
  );
}

/**
 * The account, in one row: who is signed in and the sync state, or the way to
 * sign in, or — in a build with no Firebase config — that it is unavailable.
 * Never a dead button.
 */
function AccountRow() {
  const { t } = useLanguage();
  const router = useRouter();
  const auth = useAuth();
  const sync = useSyncStatus();
  // Everything is free for now: no tier, no plans, no daily count to show.
  if (auth.status === 'unavailable') {
    return <Text style={styles.mission}>{t('account.unavailable')}</Text>;
  }
  if (auth.status === 'signedIn' && auth.user) {
    return (
      <GroupRow
        title={t('account.signedInAs').replace('{email}', auth.user.email ?? t('account.providerApple'))}
        detail={formatSyncStatus(sync, t)}
        last
        onPress={() => router.push('/account')}
      />
    );
  }
  return <GroupRow title={t('account.signIn')} detail={t('account.signInRow')} last onPress={() => router.push('/sign-in')} />;
}

function Row({ label, sub, value, onValueChange, testID }: { label: string; sub?: string; value: boolean; onValueChange: (v: boolean) => void; testID?: string }) {
  return (
    <View style={styles.toggleRow}>
      <View style={styles.toggleText}>
        <Text style={styles.bodyStrong}>{label}</Text>
        {sub ? <Text style={styles.subtitle}>{sub}</Text> : null}
      </View>
      <Switch
        testID={testID}
        value={value}
        onValueChange={onValueChange}
        trackColor={{ true: Palette.greenDeep, false: Palette.surface4 }}
        thumbColor={Palette.text}
      />
    </View>
  );
}

export function SettingsView({ section = 'main' }: { section?: Section } = {}) {
  const router = useRouter();
  const {
    username,
    signOut,
  } = useProfile();
  const { lockEnabled, setLockEnabled } = useLock();
  const { lang, t } = useLanguage();
  const [langOpen, setLangOpen] = useState(false);
  // Going deeper pushes this same route again with the next level, so each
  // level is its own sheet laid on the one before, and back lifts it off.
  // It used to be one screen swapping its contents in place.
  const open = (next: Section) => router.push({ pathname: '/settings', params: { section: next } });
  const [backingUp, setBackingUp] = useState(false);
  const [lastBackupAt, setLastBackupAt] = useState<string | null>(null);
  useEffect(() => {
    void getLastBackupAt().then(setLastBackupAt);
  }, []);
  const [weatherOn, setWeatherOn] = useState(false);
  const tempUnit = useTempUnit();
  const tour = useTour();

  useEffect(() => {
    getWeatherOptIn().then(setWeatherOn);
  }, []);

  // Launch video: replays on every cold launch by default so anyone opening
  // the app gets the full experience. Off here when it stops being wanted.
  const [introReplay, setIntroReplayState] = useState(false);
  const linked = useLinkedCalendars();
  const appleHealth = useAppleHealth();
  const earlyNames = [...linked.map((l) => l.provider.name), ...(appleHealth.available ? [t('feeds.healthName')] : [])];
  // Seven taps on the version line reveal the demo switch below.
  const demo = useDemoUnlock();

  useEffect(() => {
    getIntroReplay().then(setIntroReplayState);
  }, []);

  const toggleIntroReplay = (on: boolean) => {
    setIntroReplayState(on);
    void setIntroReplay(on);
  };

  const clearAllData = () =>
    Alert.alert(t('settings.clearAll'), t('settings.clearAllBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('settings.clearEverything'),
        style: 'destructive',
        onPress: async () => {
          try {
            const keys = await AsyncStorage.getAllKeys();
            await AsyncStorage.multiRemove(keys.filter((k) => k.startsWith('skeypr_') || k.startsWith('activity_')));
            if (vaultFileSupported) await wipeVault();
          } catch {
            // best-effort
          }
          signOut();
        },
      },
    ]);

  // Haptics: the cache in services/haptics is the source of truth (gesture
  // handlers read it synchronously), so mirror it into local state for the
  // switch rather than the other way round.
  const [haptics, setHaptics] = useState(hapticsEnabled());
  const [appearance, setAppearanceChoice] = useState<AppearanceChoice>('system');
  useEffect(() => {
    void loadAppearance().then(setAppearanceChoice);
  }, []);
  useEffect(() => {
    void loadHapticsEnabled().then(setHaptics);
  }, []);
  const toggleHaptics = async (on: boolean) => {
    setHaptics(on);
    await setHapticsEnabled(on);
    // Buzz on the way ON so the setting demonstrates itself.
    if (on) tapFeedback();
  };

  const toggleWeather = async (on: boolean) => {
    if (on) {
      const res = await Location.requestForegroundPermissionsAsync();
      if (!res.granted) {
        Alert.alert(t('settings.locationOffTitle'), t('settings.weatherLocBody'));
        return;
      }
    }
    await setWeatherOptIn(on);
    setWeatherOn(on);
  };

  // ── The "Settings" utility: all configuration, in as few sections as possible. ──
  // Eli, 2026-11-04: five tabs. Account, App settings, Privacy, About, Legal.
  const sub = (title: string, body: ReactNode) => (
    <Screen onBack={() => goBack(router)}>
      <ScreenTitle>{title}</ScreenTitle>
      <ScrollView contentContainerStyle={styles.list}>{body}</ScrollView>
      <LanguageSelector visible={langOpen} onClose={() => setLangOpen(false)} />
    </Screen>
  );

  if (section === 'account') {
    return sub(
      t('settings.account'),
      <>
        {/* Profile: the local name and the account beside it. The old "Sign out"
            here wiped the local username; the local reset lives only under
            Clear all data now. */}
        <Card label={t('settings.profile')}>
          <Text style={styles.bodyStrong}>{username || t('settings.guest')}</Text>
          <AccountRow />
        </Card>

        {/* Data & backup: contacts are hand entered or CSV imported and Skeypr
            never reads the address book, so this file is the only way the CRM
            can be recovered after a bad update. */}
        <Card label={t('settings.dataBackup')}>
          <StorageUsage />
          <GroupRow
            title={backingUp ? `${t('settings.exportBackup')}…` : t('settings.exportBackup')}
            detail={
              lastBackupAt
                ? t('settings.lastBackup').replace('{when}', formatRelative(lastBackupAt, new Date(), lang))
                : t('settings.neverBackedUp')
            }
            last
            onPress={() => {
              if (backingUp) return;
              setBackingUp(true);
              void exportBackup()
                .then((r) => {
                  if (!r.uri) {
                    Alert.alert(t('settings.backupFailed'), r.summary);
                    return;
                  }
                  void getLastBackupAt().then(setLastBackupAt);
                  Alert.alert(t('settings.backupDone'), t('settings.backupDoneSub'));
                })
                .finally(() => setBackingUp(false));
            }}
          />
        </Card>

        <Pressable onPress={clearAllData} hitSlop={6} style={styles.dangerRow}>
          <Text style={styles.danger}>{t('settings.clearAll')}</Text>
        </Pressable>
      </>,
    );
  }

  if (section === 'app') {
    return sub(
      t('settings.appSettings'),
      <>
        <Card label={t('settings.language')}>
          <Pressable onPress={() => setLangOpen(true)} hitSlop={6} testID="settings-language">
            <Text style={styles.link}>{lang === 'es' ? 'Español' : 'English'}</Text>
          </Pressable>
        </Card>

        {/* Light mode (Eli, 2026-11-04): follow the phone, dark, or light. */}
        <Card label={t('settings.appearance')}>
          <Text style={styles.subtitle}>{t('settings.appearanceSub')}</Text>
          <View style={styles.choiceRow}>
            {(['system', 'dark', 'light'] as const).map((c) => {
              const on = appearance === c;
              const key = c === 'system' ? 'settings.appearanceSystem' : c === 'dark' ? 'settings.appearanceDark' : 'settings.appearanceLight';
              return (
                <Pressable key={c} onPress={() => { setAppearanceChoice(c); void setAppearance(c); }} style={[styles.choice, on && styles.choiceOn]} hitSlop={6} accessibilityRole="button" accessibilityState={{ selected: on }} testID={'appearance-' + c}>
                  <Text style={[styles.choiceText, on && styles.choiceTextOn]}>{t(key)}</Text>
                </Pressable>
              );
            })}
          </View>
          <Row
            label={t('settings.haptics')}
            sub={t('settings.hapticsSub')}
            value={haptics}
            onValueChange={toggleHaptics}
          />
        </Card>

        {/* Sleep hours come from the Sleep category in Your Week; the day view reads them there. */}
        <SleepSuggestion />

        {/* Intro: the launch film and the guided tour. The every-launch switch
            is a demo control, revealed by seven taps on the version line. */}
        <Card label={t('settings.intro')}>
          {demo.unlocked || introReplay ? (
            <Row
              label={t('settings.introReplay')}
              sub={t('settings.introReplaySub')}
              value={introReplay}
              onValueChange={toggleIntroReplay}
            />
          ) : null}
          <Pressable onPress={() => router.push('/intro')} hitSlop={6}>
            <Text style={styles.link}>{t('settings.introWatch')}</Text>
          </Pressable>
          <Pressable onPress={() => tour.start()} hitSlop={6} testID="tour-again">
            <Text style={styles.link}>{t('settings.tourAgain')}</Text>
          </Pressable>
        </Card>

        {/* TestFlight only: what is new here and how to talk to us. */}
        {isBeta ? (
          <Card label={t('early.title')}>
            <Text style={styles.subtitle}>
              {earlyNames.length > 0 ? earlyNames.join(', ') : t('early.none')}
            </Text>
            <Text style={styles.subtitle}>{t('early.feedback')}</Text>
          </Card>
        ) : null}
      </>,
    );
  }

  if (section === 'privacy') {
    return sub(
      t('settings.privacy'),
      <Card label={t('settings.privacy')}>
        <GroupRow
          title={t('onboarding.title')}
          detail={t('settings.aiPrivacySub')}
          last
          onPress={() => router.push('/onboarding')}
        />
        <GroupRow title={t('ownKey.row')} detail={t('ownKey.rowSub')} last onPress={() => router.push('/own-key')} />
        <Row
          label={t('settings.weatherCal')}
          sub={t('settings.weatherCalSub')}
          value={weatherOn}
          onValueChange={toggleWeather}
          testID="weather-switch"
        />
        <Row
          label={t('settings.fahrenheit')}
          sub={t('settings.fahrenheitSub')}
          value={tempUnit === 'f'}
          onValueChange={(on) => void setTempUnit(on ? 'f' : 'c')}
          testID="fahrenheit-switch"
        />
        <Row
          label={t('settings.faceId')}
          sub={t('settings.faceIdSub')}
          value={lockEnabled}
          onValueChange={setLockEnabled}
        />
      </Card>,
    );
  }

  if (section === 'about') {
    return sub(
      t('util.about'),
      <Card label={t('util.about')}>
        <Pressable onPress={demo.tap} hitSlop={6}>
          <Text style={styles.bodyStrong}>v{Constants.expoConfig?.version ?? '1.1.0'}</Text>
        </Pressable>
        <Text style={styles.subtitle}>{t('brand.tagline')}</Text>
        <Text style={styles.mission}>{t('settings.mission')}</Text>
        <Text style={styles.subtitle}>{t('settings.missionBody')}</Text>
        <Pressable onPress={() => router.push('/pro')} hitSlop={6}>
          <Text style={styles.link}>{t('util.aboutTitle')}</Text>
        </Pressable>
      </Card>,
    );
  }

  if (section === 'legal') {
    return sub(
      t('settings.legal'),
      <Card label={t('settings.legal')}>
        {/* The live site is skeypr.com. Apple's standard EULA applies until a
            terms page of our own exists; a link to a 404 is worse than no link. */}
        <Pressable onPress={() => WebBrowser.openBrowserAsync('https://skeypr.com/privacy')} hitSlop={6}>
          <Text style={styles.link}>{t('settings.privacyPolicy')}</Text>
        </Pressable>
        <Pressable onPress={() => WebBrowser.openBrowserAsync('https://www.apple.com/legal/internet-services/itunes/dev/stdeula/')} hitSlop={6}>
          <Text style={styles.link}>{t('settings.eula')}</Text>
        </Pressable>
      </Card>,
    );
  }

  if (section === 'settings') {
    const tabs: { key: Section; label: TransKey; sub: TransKey; testID: string }[] = [
      { key: 'account', label: 'settings.account', sub: 'settings.accountSub', testID: 'settings-account' },
      { key: 'app', label: 'settings.appSettings', sub: 'settings.appSettingsSub', testID: 'settings-app' },
      { key: 'privacy', label: 'settings.privacy', sub: 'settings.privacySub', testID: 'settings-privacy' },
      { key: 'about', label: 'util.about', sub: 'settings.aboutSub', testID: 'settings-about' },
      { key: 'legal', label: 'settings.legal', sub: 'settings.legalSub', testID: 'settings-legal' },
    ];
    return (
      <Screen onBack={() => goBack(router)}>
        <ScreenTitle>{t('settings.title')}</ScreenTitle>
        <ScrollView contentContainerStyle={styles.list}>
          {tabs.map((tab) => (
            <Pressable key={tab.key} onPress={() => open(tab.key)} testID={tab.testID}>
              <Card label={t(tab.label)}>
                <Text style={styles.bodyStrong}>{t(tab.sub)}</Text>
              </Card>
            </Pressable>
          ))}
        </ScrollView>
      </Screen>
    );
  }

  // ── Utilities hub — one card per tool, Settings last. ──
  return (
    <Screen>
      <ScreenTitle>{t('util.title')}</ScreenTitle>
      <BackLink float onPress={() => goBack(router)} />
      <ScrollView contentContainerStyle={styles.list}>
        {/* Your data, Habits and Study time used to be three separate cards
            landing on three separate screens; they are one screen with three
            segments now, so this is one card. */}
        <Pressable onPress={() => router.push('/you')}>
          <Card label={t('settings.yourData')}>
            <Text style={styles.bodyStrong}>{t('settings.yourDataDetail')}</Text>
          </Card>
        </Pressable>

        <Pressable onPress={() => router.push('/assistant')}>
          <Card label="Ramble">
            <Text style={styles.bodyStrong}>{t('settings.rambleDetail')}</Text>
          </Card>
        </Pressable>

        {/* The Vault is inside Ramble now (Eli, 2026-11-22: "lets put the vault within the ramble"). */}

        {/* Contacts & Lists is no longer offered (Eli, 2026-11-18: 'remove the contacts and lists and the whole notion of call notes and all that mumbo jumbo we are going to aim and hit for being able to accurately manage our times set goals and reaching them').
            The screens, the routes and everything a person already saved are
            still in the app, just not linked from anywhere. */}

        {/* Sessions: its own tool, out of Your Data (Eli, 2026-10-31). */}
        <Pressable onPress={() => router.push('/sessions')}>
          <Card label={t('util.sessions')}>
            <Text style={styles.bodyStrong}>{t('util.sessionsSub')}</Text>
          </Card>
        </Pressable>

        {/* Connected assistants, out of the tab bar and in here. */}
        <Pressable onPress={() => router.push('/connect')}>
          <Card label={t('tab.connect')}>
            <Text style={styles.bodyStrong}>{t('util.connectSub')}</Text>
          </Card>
        </Pressable>

        {/* Calendar feeds live inside Connect now (Calendars segment). */}

        {/* Settings — always the last utility. */}
        <Pressable onPress={() => open('settings')}>
          <Card label={t('settings.title')}>
            <Text style={styles.bodyStrong}>{t('util.settingsSub')}</Text>
          </Card>
        </Pressable>

        <RotatingMotto />
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  choiceRow: { flexDirection: 'row', gap: 8, paddingHorizontal: 14, paddingBottom: 12 },
  choice: { flex: 1, paddingVertical: 9, borderRadius: Radius.pill, backgroundColor: Palette.ink08, alignItems: 'center' },
  choiceOn: { backgroundColor: Palette.greenDeep },
  choiceText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  choiceTextOn: { color: Palette.onAccent },
  list: { paddingTop: 12, paddingHorizontal: 18, gap: 14, paddingBottom: 120 },
  // Stacked card: section label on top, content indented beneath it (no divider line),
  // so long titles get the full card width instead of a squeezed 84px column.
  card: { backgroundColor: Palette.card, borderRadius: Radius.card, paddingVertical: 12, paddingHorizontal: 14, gap: 8 },
  cardLabel: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.cardTitle },
  cardContent: { gap: 8, paddingLeft: 12 },
  swatchRow: { flexDirection: 'row', gap: 7, flexWrap: 'wrap' },
  square: { width: 21, height: 21 },
  circle: { width: 21, height: 21, borderRadius: 11 },
  // Grouped-card rows
  groupRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 },
  groupRowDivider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: Palette.ink25 },
  groupRowBody: { flex: 1, gap: 5 },
  miniSwatch: { width: 14, height: 14 },
  linkRow: { flexDirection: 'row', gap: 18 },
  subtitle: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body, opacity: 0.92 },
  bodyStrong: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  signOut: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body, marginTop: 2 },
  link: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body, marginTop: 2 },
  mission: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.caption, marginTop: 2 },
  // Connected assistants
  connectEmpty: { gap: 4, paddingVertical: 4 },
  connectRow: { alignItems: 'flex-start' },
  connectDisconnect: { fontFamily: Fonts.serifBold, color: Palette.danger, fontSize: Type.caption },
  connectShared: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.caption, opacity: 0.75, paddingVertical: 6 },
  connectHow: { gap: 10, paddingTop: 8, paddingBottom: 4 },
  connectUrl: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.caption, opacity: 0.9 },
  connectCopy: { alignSelf: 'flex-start', backgroundColor: Palette.surface2, borderRadius: 12, paddingVertical: 9, paddingHorizontal: 14 },
  connectCopyText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.caption },
  connectActivity: { gap: 4, paddingTop: 12 },
  connectActivityLabel: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.caption, opacity: 0.7 },
  connectWhat: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.caption, opacity: 0.7, paddingTop: 12 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  toggleText: { flex: 1, gap: 2 },
  dangerRow: { alignItems: 'center', paddingVertical: 6 },
  danger: { fontFamily: Fonts.serif, color: Palette.danger, fontSize: Type.body },
  // Editor screens
  back: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.body },
  editorTitle: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: 20, marginTop: 4 },
  editorSub: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body, marginBottom: 6 },
  previewWrap: { alignItems: 'center', marginBottom: 4 },
  editRow: { backgroundColor: Palette.card, borderRadius: Radius.card, padding: 12 },
  editRowActive: { borderWidth: 1, borderColor: Palette.green },
  editRowHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  swatch: { width: 20, height: 20 },
  editName: { flex: 1, fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.cardTitle },
  editPencil: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  editBody: { gap: 12, marginTop: 10, backgroundColor: Palette.card, borderRadius: Radius.card, padding: 12 },
  input: { backgroundColor: Palette.surface1, borderRadius: Radius.card, padding: 12, color: Palette.text, fontFamily: Fonts.serif, fontSize: Type.cardTitle },
  deleteText: { fontFamily: Fonts.serif, color: Palette.danger, fontSize: Type.body, marginTop: 2 },
  addRow: { backgroundColor: Palette.greenDeep, borderRadius: 16, paddingVertical: 14, alignItems: 'center' },
  addRowText: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.cardTitle },
  addBtnRow: { flexDirection: 'row', gap: 10 },
  addBtn: { flex: 1, backgroundColor: Palette.greenDeep, borderRadius: 14, paddingVertical: 12, alignItems: 'center' },
  addBtnOff: { backgroundColor: Palette.surface3, opacity: 0.7 },
  addBtnText: { fontFamily: Fonts.serifBold, color: Palette.onAccent, fontSize: Type.body },
  cancelBtn: { paddingHorizontal: 18, justifyContent: 'center', backgroundColor: Palette.surface2, borderRadius: 14 },
  cancelText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },

  // Layouts (Element schedules)
  emptyLayouts: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption, fontStyle: 'italic', textAlign: 'center' },
  layoutCard: { backgroundColor: Palette.ink05, borderRadius: 10, padding: 12, gap: 10 },
  layoutHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  layoutLabel: { fontFamily: Fonts.serifBold, color: Palette.textDim, fontSize: 10, letterSpacing: 1 },
  deleteLayoutBtn: { backgroundColor: 'rgba(239,68,68,0.1)', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  deleteLayoutText: { fontFamily: Fonts.serif, color: Palette.danger, fontSize: 10 },
  fieldLabel: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: 10, letterSpacing: 1 },
  dayRow: { flexDirection: 'row', justifyContent: 'space-between' },
  dayPill: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  dayPillActive: { backgroundColor: Palette.bg },
  dayPillIdle: { backgroundColor: 'rgba(0,0,0,0.25)' },
  dayPillUsed: { backgroundColor: 'rgba(0,0,0,0.25)' },
  dayPillText: { fontFamily: Fonts.serif, fontSize: 10 },
  dayPillTextActive: { color: Palette.onAccent },
  dayPillTextIdle: { color: Palette.textDim },
  dayPillTextUsed: { color: 'rgba(255,255,255,0.45)', textDecorationLine: 'line-through' },
  intervalRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  timeBtn: { flex: 1, backgroundColor: 'rgba(0,0,0,0.3)', borderRadius: 6, borderWidth: 1, borderColor: Palette.ink10, paddingVertical: 8, alignItems: 'center' },
  timeText: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  timeDash: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.body },
  intervalRemove: { paddingHorizontal: 4 },
  intervalRemoveText: { color: Palette.danger, fontSize: 14 },
  addIntervalBtn: { borderWidth: 1, borderStyle: 'dashed', borderColor: 'rgba(255,255,255,0.2)', borderRadius: 8, paddingVertical: 8, alignItems: 'center' },
  addIntervalText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  addLayoutBtn: { backgroundColor: Palette.ink05, borderRadius: 10, paddingVertical: 10, alignItems: 'center' },
  addLayoutText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.body },
  pickerWrap: { backgroundColor: Palette.ink05, borderRadius: 10, paddingVertical: 6 },
  pickerDone: { alignSelf: 'flex-end', paddingHorizontal: 16, paddingVertical: 6 },
  pickerDoneText: { fontFamily: Fonts.serifBold, color: Palette.text, fontSize: Type.body },
  actionRow: { flexDirection: 'row', gap: 10, marginTop: 4 },
  doneBtn: { flex: 1, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,128,0,0.2)', borderRadius: 8, paddingVertical: 10 },
  doneBtnText: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },
  deleteElBtn: { flex: 1, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(239,68,68,0.1)', borderRadius: 8, paddingVertical: 10 },
  deleteElBtnText: { fontFamily: Fonts.serif, color: Palette.text, fontSize: Type.body },

  // Signal notifications
  notifHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  notifAddBtn: { width: 20, height: 20, borderRadius: 10, backgroundColor: Palette.green, alignItems: 'center', justifyContent: 'center' },
  notifAddBtnText: { color: Palette.onAccent, fontSize: 14, lineHeight: 16, fontWeight: '600' },
  notifChip: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: Palette.ink05, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 6 },
  sleepRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 10 },
  sleepChip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: Radius.pill, backgroundColor: Palette.surface3 },
  sleepChipOn: { backgroundColor: Palette.greenDeep },
  sleepChipText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  sleepChipTextOn: { color: Palette.onAccent, fontFamily: Fonts.serifBold },
  notifChipText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  notifChipRemove: { color: Palette.danger, fontSize: 16, paddingHorizontal: 4 },
  notifDraft: { backgroundColor: 'rgba(0,0,0,0.3)', borderRadius: 8, borderWidth: 1, borderColor: Palette.ink10, padding: 8, gap: 8 },
  notifDraftTop: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  notifInput: { width: 48, backgroundColor: 'rgba(0,0,0,0.3)', borderRadius: 6, borderWidth: 1, borderColor: Palette.ink10, paddingVertical: 6, textAlign: 'center', color: Palette.text, fontFamily: Fonts.serif, fontSize: Type.body },
  notifBefore: { fontFamily: Fonts.serif, color: Palette.textMuted, fontSize: Type.caption },
  notifDraftBtns: { flexDirection: 'row', gap: 8, justifyContent: 'flex-end' },
  notifOk: { width: 24, height: 24, borderRadius: 12, backgroundColor: Palette.green, alignItems: 'center', justifyContent: 'center' },
  notifCancel: { width: 24, height: 24, borderRadius: 12, backgroundColor: 'rgba(239,68,68,0.2)', alignItems: 'center', justifyContent: 'center' },
  unitRow: { flexDirection: 'row', gap: 6 },
  unitPill: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 12, backgroundColor: Palette.ink05 },
  unitPillActive: { backgroundColor: Palette.green },
  unitPillText: { fontFamily: Fonts.serif, color: Palette.textDim, fontSize: Type.caption },
  unitPillTextActive: { color: Palette.onAccent },
});
