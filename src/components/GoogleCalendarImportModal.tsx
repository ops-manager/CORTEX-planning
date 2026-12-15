import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { Agent, AppUser, Shift } from '../types';
import {
  authorizeGoogleCalendar,
  clearGoogleCalendarAccessToken,
  getGoogleCalendarAccessToken,
  updateUserAccessInFirestore
} from '../firebase';
import {
  CalendarImportProgress,
  CalendarImportResult,
  extractAgentShiftEvents,
  getLocalTimeZone,
  GoogleCalendarAuthError,
  GoogleCalendarListItem,
  importShiftsToGoogleCalendar,
  listWritableGoogleCalendars
} from '../utils/googleCalendarService';
import { formatToDateStr, parseDateStr } from '../utils/dateUtils';
import { getShiftStyle } from '../utils/shiftUtils';
import {
  X,
  Calendar,
  CalendarPlus,
  Clock,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  ShieldCheck,
  User as UserIcon,
  ArrowRight,
  ArrowLeft,
  Loader2,
  Moon,
  ExternalLink,
  Check,
  Info
} from 'lucide-react';

interface GoogleCalendarImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: AppUser | {
    uid: string;
    email?: string | null;
    displayName?: string | null;
    photoURL?: string | null;
    agentId?: string;
    agentName?: string;
  } | null;
  agents: Agent[];
  shifts: Shift[];
  planning: Record<string, string>;
  visibleDateStrings: string[];
  onImportComplete?: (summary: {
    calendarName: string;
    created: number;
    updated: number;
    skipped: number;
    failed: number;
  }) => void;
}

type ModalStep = 'configure' | 'confirm' | 'importing' | 'done';

const SHORT_FR_DAYS = ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'];
const SHORT_FR_MONTHS = [
  'Janv', 'Févr', 'Mars', 'Avr', 'Mai', 'Juin',
  'Juil', 'Août', 'Sept', 'Oct', 'Nov', 'Déc'
];

function formatShortFrenchDate(dateStr: string): string {
  const d = parseDateStr(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  return `${SHORT_FR_DAYS[d.getDay()]} ${d.getDate()} ${SHORT_FR_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

export const GoogleCalendarImportModal: React.FC<GoogleCalendarImportModalProps> = ({
  isOpen,
  onClose,
  currentUser,
  agents,
  shifts,
  planning,
  visibleDateStrings,
  onImportComplete
}) => {
  // Determine default range: from today (or first visible date) to last visible date
  const defaultRange = useMemo(() => {
    const todayStr = formatToDateStr(new Date());
    if (visibleDateStrings.length > 0) {
      const first = visibleDateStrings[0];
      const last = visibleDateStrings[visibleDateStrings.length - 1];
      const start = todayStr >= first && todayStr <= last ? todayStr : first;
      return { start, end: last };
    }
    const endDate = new Date();
    endDate.setDate(endDate.getDate() + 30);
    return { start: todayStr, end: formatToDateStr(endDate) };
  }, [visibleDateStrings]);

  // Bound agent resolution
  const boundAgent = useMemo(() => {
    if (!currentUser?.agentId) return null;
    return agents.find((a) => a.id === currentUser.agentId) || null;
  }, [agents, currentUser?.agentId]);

  const suggestedAgent = useMemo(() => {
    if (boundAgent) return boundAgent;
    const candidateNames = [currentUser?.agentName, currentUser?.displayName]
      .filter(Boolean)
      .map((n) => String(n).trim().toLowerCase());
    if (candidateNames.length === 0) return null;
    return (
      agents.find((a) => {
        const nameLower = a.name.trim().toLowerCase();
        return candidateNames.some(
          (cand) => cand === nameLower || cand.startsWith(`${nameLower} `)
        );
      }) || null
    );
  }, [agents, boundAgent, currentUser?.agentName, currentUser?.displayName]);

  // UI & Workflow States
  const [step, setStep] = useState<ModalStep>('configure');
  const [selectedAgentId, setSelectedAgentId] = useState<string>('');
  const [rememberAgentBinding, setRememberAgentBinding] = useState<boolean>(true);
  const [startDateStr, setStartDateStr] = useState<string>(defaultRange.start);
  const [endDateStr, setEndDateStr] = useState<string>(defaultRange.end);
  const [updateExisting, setUpdateExisting] = useState<boolean>(true);
  const [includeAllDayLeaves, setIncludeAllDayLeaves] = useState<boolean>(false);
  const [titlePrefix, setTitlePrefix] = useState<string>('Shift');

  // Google Auth & Calendar List States
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [isAuthorizing, setIsAuthorizing] = useState<boolean>(false);
  const [isLoadingCalendars, setIsLoadingCalendars] = useState<boolean>(false);
  const [calendars, setCalendars] = useState<GoogleCalendarListItem[]>([]);
  const [selectedCalendarId, setSelectedCalendarId] = useState<string>('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [calendarError, setCalendarError] = useState<string | null>(null);

  // Import Progress & Result States
  const [progress, setProgress] = useState<CalendarImportProgress | null>(null);
  const [importResult, setImportResult] = useState<CalendarImportResult | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const fetchCalendars = useCallback(async (token: string) => {
    setIsLoadingCalendars(true);
    setCalendarError(null);
    setAuthError(null);
    try {
      const list = await listWritableGoogleCalendars(token);
      setCalendars(list);
      setSelectedCalendarId((prev) => {
        if (prev && list.some((c) => c.id === prev)) return prev;
        const primary = list.find((c) => c.primary);
        return primary ? primary.id : list[0]?.id || '';
      });
    } catch (err: any) {
      if (err instanceof GoogleCalendarAuthError) {
        clearGoogleCalendarAccessToken();
        setAccessToken(null);
        setCalendars([]);
        setSelectedCalendarId('');
        setAuthError(err.message);
      } else {
        setCalendarError(
          err instanceof Error
            ? err.message
            : 'Impossible de charger la liste de vos calendriers Google.'
        );
      }
    } finally {
      setIsLoadingCalendars(false);
    }
  }, []);

  // Reset & initialize when modal opens
  useEffect(() => {
    if (!isOpen) return;

    setStep('configure');
    setStartDateStr(defaultRange.start);
    setEndDateStr(defaultRange.end);
    setProgress(null);
    setImportResult(null);
    setAuthError(null);
    setCalendarError(null);
    setSelectedAgentId(boundAgent?.id || suggestedAgent?.id || '');

    const cachedToken = getGoogleCalendarAccessToken();
    if (cachedToken) {
      setAccessToken(cachedToken);
      fetchCalendars(cachedToken);
    } else {
      setAccessToken(null);
      setCalendars([]);
      setSelectedCalendarId('');
    }
  }, [isOpen, defaultRange.start, defaultRange.end, boundAgent?.id, suggestedAgent?.id, fetchCalendars]);

  // Cancel any in-flight import on unmount
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const effectiveAgent = useMemo(() => {
    if (boundAgent) return boundAgent;
    return agents.find((a) => a.id === selectedAgentId) || null;
  }, [boundAgent, agents, selectedAgentId]);

  const selectedCalendar = useMemo(() => {
    return calendars.find((c) => c.id === selectedCalendarId) || null;
  }, [calendars, selectedCalendarId]);

  const shiftColorByCode = useMemo(() => {
    const map = new Map<string, string>();
    shifts.forEach((s) => {
      if (s.code && s.color) {
        map.set(s.code.trim().toUpperCase(), s.color);
      }
    });
    return map;
  }, [shifts]);

  const extraction = useMemo(() => {
    if (!effectiveAgent || !startDateStr || !endDateStr || startDateStr > endDateStr) {
      return {
        events: [],
        skippedRestCount: 0,
        skippedUnparsedCount: 0,
        skippedEmptyCount: 0,
        unparsedShiftCodes: []
      };
    }
    return extractAgentShiftEvents({
      agent: effectiveAgent,
      planning,
      shifts,
      startDateStr,
      endDateStr,
      includeAllDayLeaves,
      titlePrefix
    });
  }, [effectiveAgent, planning, shifts, startDateStr, endDateStr, includeAllDayLeaves, titlePrefix]);

  const handleAuthorizeGoogle = async (options?: { forceConsent?: boolean; switchAccount?: boolean }) => {
    setIsAuthorizing(true);
    setAuthError(null);
    setCalendarError(null);
    try {
      const { accessToken: freshToken } = await authorizeGoogleCalendar({
        forceConsent: options?.forceConsent ?? true,
        switchAccount: options?.switchAccount ?? false
      });
      setAccessToken(freshToken);
      await fetchCalendars(freshToken);
    } catch (err: any) {
      const code = err?.code || '';
      if (code === 'auth/popup-closed-by-user') {
        setAuthError('La fenêtre de connexion Google a été fermée avant la validation.');
      } else if (code === 'auth/popup-blocked') {
        setAuthError(
          'La fenêtre popup a été bloquée par le navigateur. Veuillez autoriser les popups et réessayer.'
        );
      } else if (code === 'auth/cancelled-popup-request') {
        setAuthError('Demande d’autorisation annulée.');
      } else {
        setAuthError(
          err instanceof Error
            ? err.message
            : 'Échec de la connexion à Google Calendar. Veuillez réessayer.'
        );
      }
    } finally {
      setIsAuthorizing(false);
    }
  };

  const applyRangePreset = (preset: 'visible' | '7d' | '30d' | 'month') => {
    const today = new Date();
    const todayStr = formatToDateStr(today);
    if (preset === 'visible') {
      setStartDateStr(defaultRange.start);
      setEndDateStr(defaultRange.end);
      return;
    }
    if (preset === '7d') {
      const end = new Date(today);
      end.setDate(end.getDate() + 6);
      setStartDateStr(todayStr);
      setEndDateStr(formatToDateStr(end));
      return;
    }
    if (preset === '30d') {
      const end = new Date(today);
      end.setDate(end.getDate() + 29);
      setStartDateStr(todayStr);
      setEndDateStr(formatToDateStr(end));
      return;
    }
    if (preset === 'month') {
      const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
      const lastOfMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0);
      setStartDateStr(formatToDateStr(firstOfMonth));
      setEndDateStr(formatToDateStr(lastOfMonth));
    }
  };

  const canProceedToConfirm = Boolean(
    accessToken &&
      selectedCalendar &&
      effectiveAgent &&
      startDateStr &&
      endDateStr &&
      startDateStr <= endDateStr &&
      extraction.events.length > 0 &&
      !isLoadingCalendars
  );

  const handleOpenConfirmation = () => {
    if (!canProceedToConfirm) return;
    setStep('confirm');
  };

  const handleExecuteImport = async () => {
    if (!accessToken || !selectedCalendar || !effectiveAgent || extraction.events.length === 0) {
      return;
    }

    // Optionally bind agent profile to user document once if unbound (permitted by Firestore rules)
    if (currentUser?.uid && !currentUser.agentId && rememberAgentBinding) {
      updateUserAccessInFirestore(currentUser.uid, {
        agentId: effectiveAgent.id,
        agentName: effectiveAgent.name
      }).catch(() => {});
    }

    setStep('importing');
    setProgress({
      completed: 0,
      total: extraction.events.length,
      currentLabel: 'Vérification du calendrier cible...',
      created: 0,
      updated: 0,
      skipped: 0,
      failed: 0
    });

    const controller = new AbortController();
    abortControllerRef.current = controller;

    const targetTimeZone = selectedCalendar.timeZone || getLocalTimeZone();

    try {
      const result = await importShiftsToGoogleCalendar({
        accessToken,
        calendarId: selectedCalendar.id,
        timeZone: targetTimeZone,
        agent: effectiveAgent,
        events: extraction.events,
        updateExisting,
        signal: controller.signal,
        onProgress: (p) => setProgress(p)
      });

      setImportResult(result);
      setStep('done');

      onImportComplete?.({
        calendarName: selectedCalendar.summaryOverride || selectedCalendar.summary,
        created: result.created,
        updated: result.updated,
        skipped: result.skipped,
        failed: result.failed
      });
    } catch (err: any) {
      if (err instanceof GoogleCalendarAuthError) {
        clearGoogleCalendarAccessToken();
        setAccessToken(null);
        setCalendars([]);
        setSelectedCalendarId('');
        setAuthError(err.message);
        setStep('configure');
      } else {
        setImportResult({
          created: progress?.created || 0,
          updated: progress?.updated || 0,
          skipped: progress?.skipped || 0,
          failed: (progress?.failed || 0) + 1,
          aborted: false,
          errors: [
            {
              dateStr: startDateStr,
              shiftCode: 'SYNC',
              message: err instanceof Error ? err.message : 'Erreur lors de la synchronisation.'
            }
          ]
        });
        setStep('done');
      }
    } finally {
      abortControllerRef.current = null;
    }
  };

  const handleClose = () => {
    if (step === 'importing') {
      abortControllerRef.current?.abort();
    }
    onClose();
  };

  if (!isOpen) return null;

  const calendarDisplayName = selectedCalendar
    ? selectedCalendar.summaryOverride || selectedCalendar.summary
    : '';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-labelledby="gcal-modal-title"
    >
      <div
        id="google-calendar-import-modal"
        className="w-full max-w-2xl bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
      >
        {/* Header */}
        <div className="px-6 py-4 bg-slate-950 border-b border-slate-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-600 to-emerald-600 flex items-center justify-center shadow-lg shadow-blue-500/20 border border-blue-400/30 flex-shrink-0">
              <CalendarPlus className="w-5 h-5 text-white" />
            </div>
            <div className="min-w-0">
              <h2
                id="gcal-modal-title"
                className="text-base font-bold text-white tracking-tight truncate"
              >
                Importer mon planning dans Google Calendar
              </h2>
              <p className="text-xs text-slate-400 truncate">
                Synchronisation basée sur les horaires exacts de début et de fin de chaque shift
              </p>
            </div>
          </div>

          <button
            id="gcal-modal-close-btn"
            type="button"
            onClick={handleClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors flex-shrink-0"
            aria-label="Fermer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Step Indicator */}
        <div className="px-6 py-2.5 bg-slate-950/60 border-b border-slate-800/80 flex items-center justify-between text-[11px]">
          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 font-semibold ${
                step === 'configure' ? 'text-blue-400' : 'text-emerald-400'
              }`}
            >
              <span
                className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${
                  step === 'configure'
                    ? 'bg-blue-600 text-white'
                    : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                }`}
              >
                {step === 'configure' ? '1' : <Check className="w-3 h-3" />}
              </span>
              Calendrier & période
            </span>
            <ArrowRight className="w-3 h-3 text-slate-600" />
            <span
              className={`inline-flex items-center gap-1.5 font-semibold ${
                step === 'confirm'
                  ? 'text-blue-400'
                  : step === 'importing' || step === 'done'
                    ? 'text-emerald-400'
                    : 'text-slate-500'
              }`}
            >
              <span
                className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${
                  step === 'confirm'
                    ? 'bg-blue-600 text-white'
                    : step === 'importing' || step === 'done'
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : 'bg-slate-800 text-slate-500'
                }`}
              >
                {step === 'importing' || step === 'done' ? <Check className="w-3 h-3" /> : '2'}
              </span>
              Confirmation
            </span>
            <ArrowRight className="w-3 h-3 text-slate-600" />
            <span
              className={`inline-flex items-center gap-1.5 font-semibold ${
                step === 'importing'
                  ? 'text-blue-400'
                  : step === 'done'
                    ? 'text-emerald-400'
                    : 'text-slate-500'
              }`}
            >
              <span
                className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${
                  step === 'importing'
                    ? 'bg-blue-600 text-white'
                    : step === 'done'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-800 text-slate-500'
                }`}
              >
                3
              </span>
              Importation
            </span>
          </div>

          {accessToken && (
            <span className="hidden sm:inline-flex items-center gap-1 text-emerald-400 font-medium">
              <ShieldCheck className="w-3.5 h-3.5" />
              Google Calendar connecté
            </span>
          )}
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {/* STEP 1: CONFIGURE */}
          {step === 'configure' && (
            <>
              {/* 1. Connected User's Agent Profile */}
              <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-200 uppercase tracking-wider">
                    <UserIcon className="w-4 h-4 text-blue-400" />
                    <span>Mon profil planning</span>
                  </div>
                  {boundAgent && (
                    <span className="text-[11px] px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-medium">
                      Profil associé
                    </span>
                  )}
                </div>

                {boundAgent ? (
                  <div className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg bg-slate-900 border border-slate-800">
                    <div>
                      <div className="text-sm font-bold text-white">{boundAgent.name}</div>
                      <div className="text-xs text-slate-400">
                        Équipe {boundAgent.team}
                        {boundAgent.station ? ` · Station ${boundAgent.station}` : ''}
                      </div>
                    </div>
                    <div className="text-[11px] text-slate-400 text-right">
                      {currentUser?.email}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <p className="text-xs text-slate-400">
                      Sélectionnez votre ligne dans le planning afin d’importer uniquement vos propres shifts :
                    </p>
                    <select
                      id="gcal-agent-select"
                      value={selectedAgentId}
                      onChange={(e) => setSelectedAgentId(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
                    >
                      <option value="">-- Sélectionner mon nom dans le planning --</option>
                      {agents.map((agent) => (
                        <option key={agent.id} value={agent.id}>
                          {agent.name} — {agent.team}
                          {agent.station ? ` (${agent.station})` : ''}
                        </option>
                      ))}
                    </select>

                    {selectedAgentId && (
                      <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={rememberAgentBinding}
                          onChange={(e) => setRememberAgentBinding(e.target.checked)}
                          className="rounded border-slate-600 bg-slate-900 text-blue-600 focus:ring-blue-500"
                        />
                        <span>Mémoriser ce profil agent sur mon compte</span>
                      </label>
                    )}
                  </div>
                )}
              </div>

              {/* 2. Google Calendar Auth & Destination Calendar Selection */}
              <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-200 uppercase tracking-wider">
                    <Calendar className="w-4 h-4 text-emerald-400" />
                    <span>Calendrier Google de destination</span>
                  </div>

                  {accessToken && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => fetchCalendars(accessToken)}
                        disabled={isLoadingCalendars}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-[11px] font-medium transition-colors disabled:opacity-50"
                        title="Actualiser la liste des calendriers"
                      >
                        <RefreshCw className={`w-3 h-3 ${isLoadingCalendars ? 'animate-spin' : ''}`} />
                        <span>Actualiser</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleAuthorizeGoogle({ switchAccount: true })}
                        disabled={isAuthorizing}
                        className="px-2 py-1 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-400 hover:text-slate-200 text-[11px] font-medium transition-colors disabled:opacity-50"
                      >
                        Changer de compte
                      </button>
                    </div>
                  )}
                </div>

                {authError && (
                  <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-800/80 flex items-start gap-2.5 text-rose-200 text-xs">
                    <AlertTriangle className="w-4 h-4 text-rose-400 flex-shrink-0 mt-0.5" />
                    <div className="flex-1">{authError}</div>
                  </div>
                )}

                {calendarError && (
                  <div className="p-3 rounded-xl bg-amber-950/60 border border-amber-800/80 flex items-start justify-between gap-2.5 text-amber-200 text-xs">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
                      <span>{calendarError}</span>
                    </div>
                    {accessToken && (
                      <button
                        type="button"
                        onClick={() => fetchCalendars(accessToken)}
                        className="px-2.5 py-1 rounded-md bg-amber-600 hover:bg-amber-500 text-white font-semibold flex-shrink-0"
                      >
                        Réessayer
                      </button>
                    )}
                  </div>
                )}

                {!accessToken ? (
                  <div className="p-5 rounded-xl bg-slate-900/90 border border-slate-800 flex flex-col items-center text-center gap-3">
                    <div className="w-11 h-11 rounded-xl bg-blue-500/10 border border-blue-500/30 flex items-center justify-center text-blue-400">
                      <Calendar className="w-5 h-5" />
                    </div>
                    <div className="space-y-1 max-w-md">
                      <h3 className="text-sm font-bold text-white">
                        Connectez votre compte Google Calendar
                      </h3>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        Autorisez l’accès à Google Calendar pour consulter la liste de vos calendriers et y importer vos horaires de shifts. Votre jeton reste uniquement en mémoire et n’est jamais stocké.
                      </p>
                    </div>

                    {/* Official-style Sign in with Google button */}
                    <button
                      id="gcal-connect-google-btn"
                      type="button"
                      onClick={() => handleAuthorizeGoogle({ forceConsent: true })}
                      disabled={isAuthorizing}
                      className="mt-1 inline-flex items-center justify-center gap-3 px-5 py-2.5 rounded-lg bg-white hover:bg-slate-100 text-[#1f1f1f] font-medium text-sm border border-[#747775]/40 shadow-sm hover:shadow transition-all active:scale-[0.98] disabled:opacity-60"
                    >
                      {isAuthorizing ? (
                        <Loader2 className="w-4 h-4 animate-spin text-slate-700" />
                      ) : (
                        <svg
                          version="1.1"
                          xmlns="http://www.w3.org/2000/svg"
                          viewBox="0 0 48 48"
                          className="w-5 h-5 block flex-shrink-0"
                        >
                          <path
                            fill="#EA4335"
                            d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                          />
                          <path
                            fill="#4285F4"
                            d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                          />
                          <path
                            fill="#FBBC05"
                            d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                          />
                          <path
                            fill="#34A853"
                            d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                          />
                          <path fill="none" d="M0 0h48v48H0z" />
                        </svg>
                      )}
                      <span>Sign in with Google</span>
                    </button>
                  </div>
                ) : isLoadingCalendars ? (
                  <div className="space-y-2 py-2">
                    {[1, 2, 3].map((n) => (
                      <div
                        key={n}
                        className="h-12 rounded-xl bg-slate-900 border border-slate-800 animate-pulse"
                      />
                    ))}
                    <p className="text-center text-xs text-slate-400 pt-1">
                      Chargement de vos calendriers Google...
                    </p>
                  </div>
                ) : calendars.length === 0 ? (
                  <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 text-center space-y-2">
                    <p className="text-xs text-slate-300">
                      Aucun calendrier modifiable trouvé sur ce compte Google.
                    </p>
                    <button
                      type="button"
                      onClick={() => handleAuthorizeGoogle({ switchAccount: true })}
                      className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition-colors"
                    >
                      Essayer avec un autre compte Google
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                    {calendars.map((cal) => {
                      const isSelected = cal.id === selectedCalendarId;
                      const displayName = cal.summaryOverride || cal.summary;
                      return (
                        <button
                          key={cal.id}
                          type="button"
                          onClick={() => setSelectedCalendarId(cal.id)}
                          className={`w-full text-left px-3.5 py-2.5 rounded-xl border transition-all flex items-center justify-between gap-3 ${
                            isSelected
                              ? 'bg-blue-600/15 border-blue-500/70 ring-1 ring-blue-500/30'
                              : 'bg-slate-900/80 border-slate-800 hover:border-slate-700 hover:bg-slate-900'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span
                              className="w-3.5 h-3.5 rounded-full flex-shrink-0 ring-2 ring-slate-950"
                              style={{ backgroundColor: cal.backgroundColor || '#4285F4' }}
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-semibold text-white truncate">
                                  {displayName}
                                </span>
                                {cal.primary && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300 border border-blue-500/40 font-semibold flex-shrink-0">
                                    Principal
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-400 truncate">
                                {cal.accessRole === 'owner' ? 'Propriétaire' : 'Écriture'}
                                {cal.timeZone ? ` · ${cal.timeZone}` : ''}
                                {cal.description ? ` · ${cal.description}` : ''}
                              </div>
                            </div>
                          </div>

                          <div
                            className={`w-4 h-4 rounded-full border flex items-center justify-center flex-shrink-0 ${
                              isSelected
                                ? 'border-blue-400 bg-blue-500 text-white'
                                : 'border-slate-600 bg-slate-950'
                            }`}
                          >
                            {isSelected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 3. Date Range & Import Options */}
              <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-200 uppercase tracking-wider">
                    <Clock className="w-4 h-4 text-amber-400" />
                    <span>Période & options d’import</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => applyRangePreset('visible')}
                      className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 hover:text-white transition-colors"
                    >
                      Vue actuelle
                    </button>
                    <button
                      type="button"
                      onClick={() => applyRangePreset('7d')}
                      className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 hover:text-white transition-colors"
                    >
                      7 jours
                    </button>
                    <button
                      type="button"
                      onClick={() => applyRangePreset('30d')}
                      className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 hover:text-white transition-colors"
                    >
                      30 jours
                    </button>
                    <button
                      type="button"
                      onClick={() => applyRangePreset('month')}
                      className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 hover:text-white transition-colors"
                    >
                      Mois en cours
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label
                      htmlFor="gcal-start-date"
                      className="block text-[11px] font-medium text-slate-400 mb-1"
                    >
                      Date de début
                    </label>
                    <input
                      id="gcal-start-date"
                      type="date"
                      value={startDateStr}
                      onChange={(e) => setStartDateStr(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="gcal-end-date"
                      className="block text-[11px] font-medium text-slate-400 mb-1"
                    >
                      Date de fin
                    </label>
                    <input
                      id="gcal-end-date"
                      type="date"
                      value={endDateStr}
                      min={startDateStr}
                      onChange={(e) => setEndDateStr(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="gcal-title-prefix"
                      className="block text-[11px] font-medium text-slate-400 mb-1"
                    >
                      Préfixe des événements
                    </label>
                    <input
                      id="gcal-title-prefix"
                      type="text"
                      maxLength={40}
                      value={titlePrefix}
                      onChange={(e) => setTitlePrefix(e.target.value)}
                      placeholder="Shift"
                      className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>

                {startDateStr > endDateStr && (
                  <p className="text-xs text-rose-400 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    La date de début doit être antérieure ou égale à la date de fin.
                  </p>
                )}

                <div className="flex flex-col sm:flex-row gap-3 pt-1">
                  <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={updateExisting}
                      onChange={(e) => setUpdateExisting(e.target.checked)}
                      className="rounded border-slate-600 bg-slate-900 text-blue-600 focus:ring-blue-500"
                    />
                    <span>Mettre à jour les shifts déjà importés (éviter les doublons)</span>
                  </label>

                  <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={includeAllDayLeaves}
                      onChange={(e) => setIncludeAllDayLeaves(e.target.checked)}
                      className="rounded border-slate-600 bg-slate-900 text-blue-600 focus:ring-blue-500"
                    />
                    <span>Inclure les congés (CA) en journée entière</span>
                  </label>
                </div>
              </div>

              {/* 4. Live Preview of Shifts Found */}
              <div className="p-4 rounded-xl bg-slate-950/70 border border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-bold text-slate-200 uppercase tracking-wider">
                    Aperçu des shifts à importer ({extraction.events.length})
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-slate-400">
                    {extraction.skippedRestCount > 0 && (
                      <span>{extraction.skippedRestCount} repos ignoré(s)</span>
                    )}
                    {extraction.skippedUnparsedCount > 0 && (
                      <span className="text-amber-400">
                        {extraction.skippedUnparsedCount} sans horaire ({extraction.unparsedShiftCodes.join(', ')})
                      </span>
                    )}
                  </div>
                </div>

                {!effectiveAgent ? (
                  <p className="text-xs text-slate-400 py-3 text-center">
                    Sélectionnez votre profil agent ci-dessus pour afficher vos shifts planifiés.
                  </p>
                ) : extraction.events.length === 0 ? (
                  <div className="py-5 text-center space-y-1">
                    <p className="text-xs text-slate-300 font-medium">
                      Aucun shift avec horaires trouvé pour {effectiveAgent.name} sur cette période.
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Essayez d’élargir la plage de dates ou vérifiez que vos shifts sont bien renseignés dans le planning.
                    </p>
                  </div>
                ) : (
                  <div className="max-h-44 overflow-y-auto divide-y divide-slate-800/80 rounded-lg border border-slate-800 bg-slate-900/60">
                    {extraction.events.map((ev) => {
                      const style = getShiftStyle(
                        ev.shiftCode,
                        shiftColorByCode.get(ev.shiftCode.toUpperCase())
                      );
                      return (
                        <div
                          key={`${ev.dateStr}_${ev.shiftCode}`}
                          className="px-3 py-2 flex items-center justify-between gap-3 text-xs"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="text-slate-300 font-medium w-32 flex-shrink-0">
                              {formatShortFrenchDate(ev.dateStr)}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded font-mono text-[11px] font-bold border flex-shrink-0 ${style.badgeClass}`}
                              style={style.customStyle}
                            >
                              {ev.shiftCode}
                            </span>
                            <span className="text-slate-400 truncate hidden sm:inline">
                              {ev.summary}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 font-mono text-[11px] text-slate-200 flex-shrink-0">
                            {ev.timeWindow ? (
                              <>
                                <span>
                                  {ev.timeWindow.startTimeLabel} → {ev.timeWindow.endTimeLabel}
                                </span>
                                {ev.timeWindow.isOvernight && (
                                  <span
                                    className="inline-flex items-center gap-0.5 px-1 py-0.2 rounded bg-fuchsia-500/20 text-fuchsia-300 border border-fuchsia-500/40 text-[10px]"
                                    title="Se termine le lendemain"
                                  >
                                    <Moon className="w-2.5 h-2.5" />
                                    +1j
                                  </span>
                                )}
                              </>
                            ) : (
                              <span className="text-sky-300">Journée entière</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}

          {/* STEP 2: MANDATORY EXPLICIT CONFIRMATION */}
          {step === 'confirm' && selectedCalendar && effectiveAgent && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-amber-950/35 border border-amber-500/40 flex items-start gap-3">
                <Info className="w-5 h-5 text-amber-400 flex-shrink-0 mt-0.5" />
                <div className="text-xs text-amber-100 space-y-1 leading-relaxed">
                  <p className="font-bold text-sm text-white">
                    Confirmer l’écriture dans Google Calendar
                  </p>
                  <p>
                    Vous êtes sur le point d’importer{' '}
                    <strong className="text-white">{extraction.events.length} événement(s)</strong>{' '}
                    dans le calendrier Google{' '}
                    <strong className="text-white">« {calendarDisplayName} »</strong>.
                    {updateExisting
                      ? ' Les shifts précédemment importés par CORTEX sur ces mêmes dates seront mis à jour automatiquement pour éviter les doublons.'
                      : ' De nouveaux événements seront ajoutés pour chaque shift listé ci-dessous.'}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-1">
                  <span className="text-[11px] uppercase tracking-wider text-slate-500 font-bold">
                    Calendrier cible
                  </span>
                  <div className="flex items-center gap-2 pt-0.5">
                    <span
                      className="w-3 h-3 rounded-full flex-shrink-0"
                      style={{ backgroundColor: selectedCalendar.backgroundColor || '#4285F4' }}
                    />
                    <span className="text-sm font-bold text-white truncate">
                      {calendarDisplayName}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Fuseau horaire : {selectedCalendar.timeZone || getLocalTimeZone()}
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-1">
                  <span className="text-[11px] uppercase tracking-wider text-slate-500 font-bold">
                    Planning & période
                  </span>
                  <div className="text-sm font-bold text-white pt-0.5">
                    {effectiveAgent.name} ({effectiveAgent.team})
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Du {formatShortFrenchDate(startDateStr)} au {formatShortFrenchDate(endDateStr)}
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-bold text-slate-300">
                  Liste complète des événements qui seront créés ou mis à jour ({extraction.events.length}) :
                </div>
                <div className="max-h-56 overflow-y-auto divide-y divide-slate-800/80 rounded-xl border border-slate-800 bg-slate-950/70">
                  {extraction.events.map((ev) => (
                    <div
                      key={`${ev.dateStr}_${ev.shiftCode}`}
                      className="px-3.5 py-2 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-semibold text-white">{ev.summary}</span>
                        <span className="text-slate-400 ml-2">
                          · {formatShortFrenchDate(ev.dateStr)}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-emerald-300 flex-shrink-0">
                        {ev.timeWindow
                          ? `${ev.timeWindow.startTimeLabel} - ${ev.timeWindow.endTimeLabel}${
                              ev.timeWindow.isOvernight ? ' (+1j)' : ''
                            }`
                          : 'Journée entière'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: IMPORTING IN PROGRESS */}
          {step === 'importing' && progress && (
            <div className="py-6 space-y-5">
              <div className="flex flex-col items-center text-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center">
                  <Loader2 className="w-6 h-6 text-blue-400 animate-spin" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white">
                    Synchronisation avec Google Calendar en cours...
                  </h3>
                  <p className="text-xs text-slate-400 mt-1">{progress.currentLabel}</p>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400">Progression</span>
                  <span className="font-mono font-bold text-blue-300">
                    {progress.completed} / {progress.total} (
                    {Math.round((progress.completed / Math.max(progress.total, 1)) * 100)}%)
                  </span>
                </div>
                <div className="w-full h-2.5 bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-blue-500 to-emerald-500 transition-all duration-200"
                    style={{
                      width: `${Math.round((progress.completed / Math.max(progress.total, 1)) * 100)}%`
                    }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-4 gap-2 text-center text-xs">
                <div className="p-2.5 rounded-xl bg-emerald-950/40 border border-emerald-800/50">
                  <div className="text-lg font-bold text-emerald-300 font-mono">{progress.created}</div>
                  <div className="text-[11px] text-slate-400">Créés</div>
                </div>
                <div className="p-2.5 rounded-xl bg-blue-950/40 border border-blue-800/50">
                  <div className="text-lg font-bold text-blue-300 font-mono">{progress.updated}</div>
                  <div className="text-[11px] text-slate-400">Mis à jour</div>
                </div>
                <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                  <div className="text-lg font-bold text-slate-300 font-mono">{progress.skipped}</div>
                  <div className="text-[11px] text-slate-400">Déjà à jour</div>
                </div>
                <div className="p-2.5 rounded-xl bg-rose-950/40 border border-rose-800/50">
                  <div className="text-lg font-bold text-rose-300 font-mono">{progress.failed}</div>
                  <div className="text-[11px] text-slate-400">Erreurs</div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 4: SUMMARY */}
          {step === 'done' && importResult && (
            <div className="py-4 space-y-5">
              <div className="flex flex-col items-center text-center gap-3">
                <div
                  className={`w-12 h-12 rounded-2xl flex items-center justify-center border ${
                    importResult.failed > 0 || importResult.aborted
                      ? 'bg-amber-500/15 border-amber-500/40 text-amber-400'
                      : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                  }`}
                >
                  {importResult.failed > 0 || importResult.aborted ? (
                    <AlertTriangle className="w-6 h-6" />
                  ) : (
                    <CheckCircle2 className="w-6 h-6" />
                  )}
                </div>

                <div>
                  <h3 className="text-base font-bold text-white">
                    {importResult.aborted
                      ? 'Importation interrompue'
                      : importResult.failed > 0
                        ? 'Importation terminée avec avertissements'
                        : 'Planning importé dans Google Calendar'}
                  </h3>
                  <p className="text-xs text-slate-400 mt-1">
                    Calendrier cible : <strong className="text-slate-200">{calendarDisplayName}</strong>
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center text-xs">
                <div className="p-3 rounded-xl bg-emerald-950/40 border border-emerald-800/50">
                  <div className="text-xl font-bold text-emerald-300 font-mono">
                    {importResult.created}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">Créés</div>
                </div>
                <div className="p-3 rounded-xl bg-blue-950/40 border border-blue-800/50">
                  <div className="text-xl font-bold text-blue-300 font-mono">
                    {importResult.updated}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">Mis à jour</div>
                </div>
                <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                  <div className="text-xl font-bold text-slate-300 font-mono">
                    {importResult.skipped}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">Déjà à jour</div>
                </div>
                <div className="p-3 rounded-xl bg-rose-950/40 border border-rose-800/50">
                  <div className="text-xl font-bold text-rose-300 font-mono">
                    {importResult.failed}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">Erreurs</div>
                </div>
              </div>

              {importResult.errors.length > 0 && (
                <div className="p-3.5 rounded-xl bg-rose-950/40 border border-rose-800/60 space-y-1.5 text-xs">
                  <div className="font-bold text-rose-300">Détail des erreurs :</div>
                  <div className="max-h-32 overflow-y-auto space-y-1 text-rose-200/90">
                    {importResult.errors.map((e, idx) => (
                      <div key={idx}>
                        • {e.dateStr} ({e.shiftCode}) : {e.message}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex justify-center pt-1">
                <a
                  href="https://calendar.google.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-blue-300 hover:text-white border border-slate-700 text-xs font-semibold transition-colors"
                >
                  <span>Ouvrir Google Calendar</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 bg-slate-950 border-t border-slate-800 flex items-center justify-between gap-3">
          {step === 'configure' && (
            <>
              <button
                type="button"
                onClick={handleClose}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-semibold transition-colors"
              >
                Annuler
              </button>

              <button
                id="gcal-prepare-import-btn"
                type="button"
                disabled={!canProceedToConfirm}
                onClick={handleOpenConfirmation}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold shadow-lg shadow-blue-600/20 transition-all active:scale-[0.98] disabled:opacity-45 disabled:pointer-events-none"
              >
                <span>Continuer ({extraction.events.length} shift{extraction.events.length > 1 ? 's' : ''})</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </>
          )}

          {step === 'confirm' && (
            <>
              <button
                id="gcal-back-to-config-btn"
                type="button"
                onClick={() => setStep('configure')}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-semibold transition-colors"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Retour</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleClose}
                  className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white border border-slate-700 text-xs font-semibold transition-colors"
                >
                  Annuler
                </button>
                <button
                  id="gcal-confirm-import-btn"
                  type="button"
                  onClick={handleExecuteImport}
                  className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-lg shadow-emerald-600/25 transition-all active:scale-[0.98]"
                >
                  <CalendarPlus className="w-4 h-4" />
                  <span>Confirmer et importer</span>
                </button>
              </div>
            </>
          )}

          {step === 'importing' && (
            <div className="w-full flex justify-end">
              <button
                id="gcal-abort-import-btn"
                type="button"
                onClick={() => abortControllerRef.current?.abort()}
                className="px-4 py-2 rounded-xl bg-rose-950/80 hover:bg-rose-900 text-rose-200 border border-rose-700/70 text-xs font-semibold transition-colors"
              >
                Interrompre l’importation
              </button>
            </div>
          )}

          {step === 'done' && (
            <>
              <button
                type="button"
                onClick={() => setStep('configure')}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-semibold transition-colors"
              >
                Nouvel import
              </button>
              <button
                id="gcal-done-close-btn"
                type="button"
                onClick={handleClose}
                className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold transition-colors"
              >
                Fermer
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
