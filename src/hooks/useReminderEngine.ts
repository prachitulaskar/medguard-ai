import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User as FirebaseUser } from 'firebase/auth';
import type {
  MedicineReminder,
  ReminderLog,
  ReminderLogStatus,
  ReminderSettings,
  ScheduledDoseInstance,
} from '../types';
import {
  createReminder,
  deleteReminder,
  deleteReminderLog,
  fetchReminderLogs,
  fetchReminders,
  fetchReminderSettings,
  recordDoseAction,
  saveReminderSettings,
  updateReminderSchedule,
  type CreateReminderInput,
  type SaveReminderSettingsInput,
  type UpdateReminderScheduleInput,
} from '../services/reminderStore';
import { buildLogId, buildTodaySchedule, formatTime12h } from '../utils/reminderParser';
import { playGentleChime } from '../utils/reminderExports';

export type NotificationSupportStatus =
  | 'granted'
  | 'denied'
  | 'default'
  | 'unsupported'
  | 'blocked_iframe';

function detectIframeRestricted(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function getInitialNotificationPermission(): NotificationSupportStatus {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission === 'granted') return 'granted';
  if (Notification.permission === 'denied') return 'denied';
  if (detectIframeRestricted()) return 'blocked_iframe';
  return 'default';
}

function buildNotificationCopy(
  dose: ScheduledDoseInstance,
  showMedicineNames: boolean,
): { title: string; body: string } {
  const timeLabel = formatTime12h(dose.scheduledTime);
  if (showMedicineNames) {
    return {
      title: `MedGuard AI · ${dose.reminder.medicineName}`,
      body: `Scheduled for ${timeLabel} (${dose.reminder.rawDosage}). Open MedGuard AI to log your dose.`,
    };
  }
  return {
    title: 'MedGuard AI · Medication Reminder',
    body: `You have a scheduled medication check-in at ${timeLabel}. Open MedGuard AI to view details.`,
  };
}

export interface PendingSwAction {
  action: 'taken' | 'snooze';
  reminderId: string;
  scheduledDate: string;
  scheduledTime: string;
}

export function useReminderEngine(
  firebaseUser: FirebaseUser | null,
  enabled: boolean,
  pendingUrlAction?: PendingSwAction | null,
  onClearPendingUrlAction?: () => void,
) {
  const activeUid = enabled && firebaseUser && firebaseUser.emailVerified ? firebaseUser.uid : null;

  const [settings, setSettings] = useState<ReminderSettings | null>(null);
  const [reminders, setReminders] = useState<MedicineReminder[]>([]);
  const [logs, setLogs] = useState<ReminderLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [dueBanner, setDueBanner] = useState<ScheduledDoseInstance | null>(null);
  const [permissionStatus, setPermissionStatus] = useState<NotificationSupportStatus>(
    getInitialNotificationPermission,
  );
  const [swReady, setSwReady] = useState(false);
  const [swNotice, setSwNotice] = useState<string | null>(null);

  const isInIframe = useMemo(() => detectIframeRestricted(), []);

  const swRegistrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const swMessageListenerRef = useRef<((event: MessageEvent) => void) | null>(null);
  const tickerRef = useRef<number | null>(null);
  const snoozeTimeoutsRef = useRef<Map<string, number>>(new Map());
  const openNotificationsRef = useRef<Notification[]>([]);
  const notifiedLogIdsRef = useRef<Set<string>>(new Set());
  const autoMissedAttemptedRef = useRef<Set<string>>(new Set());
  const inFlightLogKeysRef = useRef<Set<string>>(new Set());
  const dismissedBannerIdsRef = useRef<Set<string>>(new Set());
  const urlActionProcessedRef = useRef<string | null>(null);
  const lastRefreshMsRef = useRef<number>(0);

  const firebaseUserRef = useRef<FirebaseUser | null>(firebaseUser);
  const settingsRef = useRef<ReminderSettings | null>(settings);
  const remindersRef = useRef<MedicineReminder[]>(reminders);
  const logsRef = useRef<ReminderLog[]>(logs);

  useEffect(() => {
    firebaseUserRef.current = firebaseUser;
    settingsRef.current = settings;
    remindersRef.current = reminders;
    logsRef.current = logs;
  }, [firebaseUser, settings, reminders, logs]);

  const closeOpenNotifications = useCallback(() => {
    for (const notif of openNotificationsRef.current) {
      try {
        notif.close();
      } catch {
        // Ignore close errors
      }
    }
    openNotificationsRef.current = [];
    if (swRegistrationRef.current?.active) {
      try {
        swRegistrationRef.current.active.postMessage({ type: 'CLEAR_NOTIFICATIONS' });
      } catch {
        // Ignore postMessage errors
      }
    }
  }, []);

  const clearTimersAndListeners = useCallback(() => {
    if (tickerRef.current !== null) {
      window.clearInterval(tickerRef.current);
      tickerRef.current = null;
    }
    for (const timeoutId of snoozeTimeoutsRef.current.values()) {
      window.clearTimeout(timeoutId);
    }
    snoozeTimeoutsRef.current.clear();

    if (swMessageListenerRef.current && 'serviceWorker' in navigator) {
      try {
        navigator.serviceWorker.removeEventListener('message', swMessageListenerRef.current);
      } catch {
        // Ignore removal errors
      }
      swMessageListenerRef.current = null;
    }
    closeOpenNotifications();
  }, [closeOpenNotifications]);

  const cleanup = useCallback(() => {
    clearTimersAndListeners();
    notifiedLogIdsRef.current.clear();
    autoMissedAttemptedRef.current.clear();
    inFlightLogKeysRef.current.clear();
    dismissedBannerIdsRef.current.clear();
    urlActionProcessedRef.current = null;
    setSettings(null);
    setReminders([]);
    setLogs([]);
    setDueBanner(null);
    setError(null);
    setSwNotice(null);
    setSwReady(false);
    swRegistrationRef.current = null;
  }, [clearTimersAndListeners]);

  const refreshAll = useCallback(async () => {
    if (!activeUid) return;
    lastRefreshMsRef.current = Date.now();
    setLoading(true);
    setError(null);
    try {
      const [loadedSettings, loadedReminders, loadedLogs] = await Promise.all([
        fetchReminderSettings(activeUid),
        fetchReminders(activeUid),
        fetchReminderLogs(activeUid),
      ]);
      setSettings(loadedSettings);
      setReminders(loadedReminders);
      setLogs(loadedLogs);
    } catch {
      setError('Could not load your reminders right now. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [activeUid]);

  // Load initial data once per verified sign-in session (zero Firestore polling)
  useEffect(() => {
    if (!activeUid) {
      cleanup();
      return;
    }
    void refreshAll();
  }, [activeUid, cleanup, refreshAll]);

  const registerServiceWorker = useCallback(async (): Promise<ServiceWorkerRegistration | null> => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
      return null;
    }
    if (swRegistrationRef.current) return swRegistrationRef.current;
    try {
      const reg = await navigator.serviceWorker.register('/reminder-sw.js', { scope: '/' });
      swRegistrationRef.current = reg;
      setSwReady(true);
      setSwNotice(null);
      return reg;
    } catch {
      setSwReady(false);
      setSwNotice(
        isInIframe
          ? 'Browser notifications and the Service Worker may be restricted inside an embedded preview frame. In-app banners still work, and you can open the app directly in its own tab.'
          : 'Could not register the notification Service Worker. In-app reminders remain active.',
      );
      return null;
    }
  }, [isInIframe]);

  const dispatchBrowserNotification = useCallback(
    (dose: ScheduledDoseInstance) => {
      const currentSettings = settingsRef.current;
      if (currentSettings?.soundEnabled) {
        playGentleChime();
      }
      if (!currentSettings?.notificationsEnabled) return;
      if (typeof window === 'undefined' || !('Notification' in window)) return;
      if (Notification.permission !== 'granted') return;

      const { title, body } = buildNotificationCopy(
        dose,
        currentSettings.showMedicineNamesInNotifications === true,
      );
      const silent = !currentSettings.soundEnabled;

      const activeWorker = swRegistrationRef.current?.active;
      if (activeWorker) {
        try {
          activeWorker.postMessage({
            type: 'SHOW_NOTIFICATION',
            title,
            body,
            tag: dose.logId,
            silent,
            data: {
              logId: dose.logId,
              reminderId: dose.reminder.reminderId,
              scheduledDate: dose.scheduledDate,
              scheduledTime: dose.scheduledTime,
            },
          });
          return;
        } catch {
          // Fall back to direct window Notification
        }
      }

      try {
        const notif = new Notification(title, {
          body,
          tag: dose.logId,
          silent,
          requireInteraction: true,
        });
        notif.onclick = () => {
          try {
            window.focus();
            notif.close();
          } catch {
            // Ignore
          }
        };
        openNotificationsRef.current.push(notif);
      } catch {
        // Ignore if environment forbids Notification constructor
      }
    },
    [],
  );

  const actOnDose = useCallback(
    async (params: {
      reminderId: string;
      medicineName: string;
      scheduledDate: string;
      scheduledTime: string;
      status: ReminderLogStatus;
      snoozeMinutes?: number;
      note?: string | null;
    }) => {
      const user = firebaseUserRef.current;
      if (!user || !user.emailVerified) return;

      const logId = buildLogId(params.reminderId, params.scheduledDate, params.scheduledTime);
      if (inFlightLogKeysRef.current.has(logId)) return;

      inFlightLogKeysRef.current.add(logId);
      setError(null);
      try {
        const snoozeMins = params.snoozeMinutes ?? settingsRef.current?.defaultSnoozeMinutes ?? 10;
        const result = await recordDoseAction(user, {
          reminderId: params.reminderId,
          medicineName: params.medicineName,
          scheduledDate: params.scheduledDate,
          scheduledTime: params.scheduledTime,
          status: params.status,
          snoozeMinutes: snoozeMins,
          note: params.note,
        });

        setLogs((prev) => {
          const rest = prev.filter((l) => l.logId !== result.log.logId);
          return [result.log, ...rest];
        });

        if (params.status === 'snoozed' && !result.skippedDueToTerminalState) {
          notifiedLogIdsRef.current.delete(logId);
          dismissedBannerIdsRef.current.delete(logId);
          const existingTimer = snoozeTimeoutsRef.current.get(logId);
          if (existingTimer) window.clearTimeout(existingTimer);
          const timeoutId = window.setTimeout(() => {
            snoozeTimeoutsRef.current.delete(logId);
            setNowMs(Date.now());
          }, snoozeMins * 60_000 + 32_000);
          snoozeTimeoutsRef.current.set(logId, timeoutId);
        } else {
          const existingTimer = snoozeTimeoutsRef.current.get(logId);
          if (existingTimer) {
            window.clearTimeout(existingTimer);
            snoozeTimeoutsRef.current.delete(logId);
          }
        }

        setDueBanner((prev) => (prev && prev.logId === logId ? null : prev));
        if (result.skippedDueToTerminalState) {
          setError('This dose was already completed in another tab or window.');
        }
      } catch {
        setError('Could not save that reminder action. Please try again.');
      } finally {
        inFlightLogKeysRef.current.delete(logId);
      }
    },
    [],
  );

  // Register SW message listener for authenticated tab actions
  useEffect(() => {
    if (!activeUid || typeof window === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }

    const handleMessage = (event: MessageEvent) => {
      const payload = event.data;
      if (!payload || typeof payload !== 'object') return;
      if (payload.type !== 'REMINDER_NOTIFICATION_ACTION') return;
      if (!firebaseUserRef.current || !firebaseUserRef.current.emailVerified) return;

      const action = payload.action;
      if (action !== 'taken' && action !== 'snooze') return;
      const reminderId = typeof payload.reminderId === 'string' ? payload.reminderId : '';
      const scheduledDate = typeof payload.scheduledDate === 'string' ? payload.scheduledDate : '';
      const scheduledTime = typeof payload.scheduledTime === 'string' ? payload.scheduledTime : '';
      if (!reminderId || !scheduledDate || !scheduledTime) return;

      const matched = remindersRef.current.find((r) => r.reminderId === reminderId);
      if (!matched) return;

      void actOnDose({
        reminderId,
        medicineName: matched.medicineName,
        scheduledDate,
        scheduledTime,
        status: action === 'taken' ? 'taken' : 'snoozed',
      });
    };

    swMessageListenerRef.current = handleMessage;
    navigator.serviceWorker.addEventListener('message', handleMessage);

    // Opportunistically register SW silently if permission is already granted
    if ('Notification' in window && Notification.permission === 'granted') {
      void registerServiceWorker();
    }

    return () => {
      navigator.serviceWorker.removeEventListener('message', handleMessage);
      if (swMessageListenerRef.current === handleMessage) {
        swMessageListenerRef.current = null;
      }
    };
  }, [activeUid, actOnDose, registerServiceWorker]);

  // Process URL action passed from SW openWindow (/?tab=reminders&action=...)
  useEffect(() => {
    if (!activeUid || !pendingUrlAction || reminders.length === 0) return;
    const key = `${pendingUrlAction.action}_${pendingUrlAction.reminderId}_${pendingUrlAction.scheduledDate}_${pendingUrlAction.scheduledTime}`;
    if (urlActionProcessedRef.current === key) return;
    const matched = reminders.find((r) => r.reminderId === pendingUrlAction.reminderId);
    if (!matched) return;

    urlActionProcessedRef.current = key;
    void actOnDose({
      reminderId: pendingUrlAction.reminderId,
      medicineName: matched.medicineName,
      scheduledDate: pendingUrlAction.scheduledDate,
      scheduledTime: pendingUrlAction.scheduledTime,
      status: pendingUrlAction.action === 'taken' ? 'taken' : 'snoozed',
    }).finally(() => {
      onClearPendingUrlAction?.();
    });
  }, [activeUid, pendingUrlAction, reminders, actOnDose, onClearPendingUrlAction]);

  // 30-second in-memory ticker (zero Firestore reads) + throttled tab-focus refresh
  useEffect(() => {
    if (!activeUid) return;
    tickerRef.current = window.setInterval(() => {
      setNowMs(Date.now());
    }, 30_000);

    const handleVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      setNowMs(Date.now());
      // Refresh at most once every 2 minutes when returning to this tab
      if (Date.now() - lastRefreshMsRef.current > 120_000) {
        void refreshAll();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      if (tickerRef.current !== null) {
        window.clearInterval(tickerRef.current);
        tickerRef.current = null;
      }
    };
  }, [activeUid, refreshAll]);

  const todaySchedule = useMemo(() => {
    if (!activeUid) return [];
    return buildTodaySchedule(
      reminders,
      logs,
      new Date(nowMs),
      settings?.missedGraceMinutes ?? 60,
    );
  }, [activeUid, reminders, logs, nowMs, settings?.missedGraceMinutes]);

  // Fire due notifications & persist overdue missed reminders cleanly
  useEffect(() => {
    if (!activeUid) return;
    const user = firebaseUserRef.current;
    if (!user || !user.emailVerified) return;

    let firstDue: ScheduledDoseInstance | null = null;
    for (const dose of todaySchedule) {
      if (dose.status === 'due') {
        if (!dismissedBannerIdsRef.current.has(dose.logId) && !firstDue) {
          firstDue = dose;
        }
        if (!notifiedLogIdsRef.current.has(dose.logId)) {
          notifiedLogIdsRef.current.add(dose.logId);
          dispatchBrowserNotification(dose);
        }
      } else if (
        dose.status === 'missed' &&
        !dose.log &&
        !autoMissedAttemptedRef.current.has(dose.logId) &&
        !inFlightLogKeysRef.current.has(dose.logId)
      ) {
        autoMissedAttemptedRef.current.add(dose.logId);
        void actOnDose({
          reminderId: dose.reminder.reminderId,
          medicineName: dose.reminder.medicineName,
          scheduledDate: dose.scheduledDate,
          scheduledTime: dose.scheduledTime,
          status: 'missed',
          note: 'Marked missed automatically after grace period.',
        });
      }
    }

    if (firstDue) {
      setDueBanner(firstDue);
    } else {
      setDueBanner((prev) => {
        if (!prev) return null;
        const stillDue = todaySchedule.some((d) => d.logId === prev.logId && d.status === 'due');
        return stillDue ? prev : null;
      });
    }
  }, [activeUid, todaySchedule, dispatchBrowserNotification, actOnDose]);

  // Full cleanup on unmount
  useEffect(() => {
    return () => {
      clearTimersAndListeners();
    };
  }, [clearTimersAndListeners]);

  const requestNotificationPermission = useCallback(async (): Promise<NotificationSupportStatus> => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setPermissionStatus('unsupported');
      setSwNotice('This browser does not support desktop notifications. In-app banners still work.');
      return 'unsupported';
    }
    try {
      const result = await Notification.requestPermission();
      const mapped: NotificationSupportStatus =
        result === 'granted' ? 'granted' : result === 'denied' ? 'denied' : 'default';
      setPermissionStatus(mapped);
      if (mapped === 'granted') {
        await registerServiceWorker();
        if (firebaseUserRef.current && settingsRef.current) {
          const updated = await saveReminderSettings(firebaseUserRef.current, {
            wakeTime: settingsRef.current.wakeTime,
            breakfastTime: settingsRef.current.breakfastTime,
            lunchTime: settingsRef.current.lunchTime,
            dinnerTime: settingsRef.current.dinnerTime,
            sleepTime: settingsRef.current.sleepTime,
            notificationsEnabled: true,
            showMedicineNamesInNotifications: settingsRef.current.showMedicineNamesInNotifications,
            soundEnabled: settingsRef.current.soundEnabled,
            defaultSnoozeMinutes: settingsRef.current.defaultSnoozeMinutes,
            missedGraceMinutes: settingsRef.current.missedGraceMinutes,
            timezone: settingsRef.current.timezone,
          });
          setSettings(updated);
        }
      } else if (mapped === 'denied') {
        setSwNotice('Notifications are blocked in your browser settings. In-app reminders remain active.');
      }
      return mapped;
    } catch {
      const status: NotificationSupportStatus = isInIframe ? 'blocked_iframe' : 'denied';
      setPermissionStatus(status);
      setSwNotice(
        isInIframe
          ? 'Browser notification prompts are blocked inside this preview frame. Open MedGuard AI directly in a new tab to enable them.'
          : 'Could not enable browser notifications.',
      );
      return status;
    }
  }, [isInIframe, registerServiceWorker]);

  const saveSettings = useCallback(async (input: SaveReminderSettingsInput) => {
    const user = firebaseUserRef.current;
    if (!user || !user.emailVerified) return null;
    setError(null);
    const saved = await saveReminderSettings(user, input);
    setSettings(saved);
    if (saved.notificationsEnabled && typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      await registerServiceWorker();
    }
    return saved;
  }, [registerServiceWorker]);

  const addReminder = useCallback(async (input: CreateReminderInput) => {
    const user = firebaseUserRef.current;
    if (!user || !user.emailVerified) return null;
    setError(null);
    const created = await createReminder(user, input);
    setReminders((prev) => [created, ...prev.filter((r) => r.reminderId !== created.reminderId)]);
    setNowMs(Date.now());
    return created;
  }, []);

  const editReminder = useCallback(
    async (existing: MedicineReminder, updates: UpdateReminderScheduleInput) => {
      const user = firebaseUserRef.current;
      if (!user || !user.emailVerified) return null;
      setError(null);
      const updated = await updateReminderSchedule(user, existing, updates);
      setReminders((prev) => prev.map((r) => (r.reminderId === updated.reminderId ? updated : r)));
      setNowMs(Date.now());
      return updated;
    },
    [],
  );

  const removeReminder = useCallback(async (reminderId: string) => {
    const uid = firebaseUserRef.current?.uid;
    if (!uid) return;
    setError(null);
    await deleteReminder(uid, reminderId);
    setReminders((prev) => prev.filter((r) => r.reminderId !== reminderId));
    setDueBanner((prev) => (prev && prev.reminder.reminderId === reminderId ? null : prev));
  }, []);

  const undoLog = useCallback(async (logId: string) => {
    const uid = firebaseUserRef.current?.uid;
    if (!uid) return;
    setError(null);
    await deleteReminderLog(uid, logId);
    setLogs((prev) => prev.filter((l) => l.logId !== logId));
    autoMissedAttemptedRef.current.delete(logId);
    notifiedLogIdsRef.current.delete(logId);
    dismissedBannerIdsRef.current.delete(logId);
    setNowMs(Date.now());
  }, []);

  const dismissBanner = useCallback((logId: string) => {
    dismissedBannerIdsRef.current.add(logId);
    setDueBanner((prev) => (prev && prev.logId === logId ? null : prev));
  }, []);

  const sendTestNotification = useCallback(
    (overrideShowNames?: boolean, overrideSound?: boolean): { ok: boolean; message: string } => {
      const showNames =
        overrideShowNames !== undefined
          ? overrideShowNames
          : settingsRef.current?.showMedicineNamesInNotifications === true;
      const playSound =
        overrideSound !== undefined
          ? overrideSound
          : settingsRef.current?.soundEnabled === true;

      if (playSound) {
        playGentleChime();
      }

      const title = showNames
        ? 'MedGuard AI · Sample Medicine 500 mg (Test)'
        : 'MedGuard AI · Medication Reminder (Test)';
      const body = showNames
        ? 'Preview with medicine names visible on lock screen.'
        : 'Preview with medicine names hidden for privacy.';

      if (typeof window === 'undefined' || !('Notification' in window)) {
        return {
          ok: false,
          message: 'This browser does not support desktop notifications. In-app banners still work.',
        };
      }
      if (Notification.permission !== 'granted') {
        return {
          ok: false,
          message: 'Enable browser notifications first to preview a desktop alert.',
        };
      }

      const activeWorker = swRegistrationRef.current?.active;
      if (activeWorker) {
        try {
          activeWorker.postMessage({
            type: 'SHOW_NOTIFICATION',
            title,
            body,
            tag: 'medguard-test-notification',
            silent: !playSound,
            data: {},
          });
          return {
            ok: true,
            message: showNames
              ? 'Test notification sent (medicine name shown).'
              : 'Test notification sent (medicine name hidden).',
          };
        } catch {
          // Fall back to direct Notification constructor
        }
      }

      try {
        const notif = new Notification(title, {
          body,
          tag: 'medguard-test-notification',
          silent: !playSound,
        });
        openNotificationsRef.current.push(notif);
        return {
          ok: true,
          message: showNames
            ? 'Test notification sent (medicine name shown).'
            : 'Test notification sent (medicine name hidden).',
        };
      } catch {
        return {
          ok: false,
          message: isInIframe
            ? 'Desktop alerts are blocked inside this preview frame. Open MedGuard AI in a direct tab to test them.'
            : 'Could not display a browser notification. Check your system notification settings.',
        };
      }
    },
    [isInIframe],
  );

  return {
    settings,
    hasSavedSettings: settings !== null,
    reminders,
    logs,
    todaySchedule,
    loading,
    error,
    dueBanner,
    permissionStatus,
    swReady,
    swNotice,
    isInIframe,
    refreshAll,
    saveSettings,
    addReminder,
    editReminder,
    removeReminder,
    actOnDose,
    undoLog,
    dismissBanner,
    requestNotificationPermission,
    sendTestNotification,
    cleanup,
    clearError: () => setError(null),
  };
}
