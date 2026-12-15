import { Agent, Shift } from '../types';
import { formatToDateStr, parseDateStr, getDatesBetween } from './dateUtils';

const GOOGLE_CALENDAR_API_BASE = 'https://www.googleapis.com/calendar/v3';
const DATE_STR_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export interface GoogleCalendarListItem {
  id: string;
  summary: string;
  summaryOverride?: string;
  description?: string;
  timeZone?: string;
  backgroundColor?: string;
  foregroundColor?: string;
  primary?: boolean;
  accessRole: 'freeBusyReader' | 'reader' | 'writer' | 'owner';
}

export interface ParsedShiftTimeWindow {
  startHour: number;
  startMinute: number;
  endHour: number;
  endMinute: number;
  startTimeLabel: string; // "HH:mm"
  endTimeLabel: string; // "HH:mm"
  isOvernight: boolean;
  startDateStr: string; // "YYYY-MM-DD"
  endDateStr: string; // "YYYY-MM-DD" (next day if overnight)
  durationHours: number;
}

export interface PlannedCalendarShiftEvent {
  dateStr: string;
  shiftCode: string;
  shiftLabel: string;
  hoursRaw: string;
  pause?: string;
  isAllDay: boolean;
  timeWindow: ParsedShiftTimeWindow | null;
  summary: string;
  description: string;
  existingEventId?: string;
  syncAction?: 'create' | 'update' | 'skip';
}

export interface ShiftExtractionResult {
  events: PlannedCalendarShiftEvent[];
  skippedRestCount: number;
  skippedUnparsedCount: number;
  skippedEmptyCount: number;
  unparsedShiftCodes: string[];
}

export interface CalendarImportProgress {
  completed: number;
  total: number;
  currentLabel: string;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
}

export interface CalendarImportResult {
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  aborted: boolean;
  errors: { dateStr: string; shiftCode: string; message: string }[];
}

export class GoogleCalendarAuthError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'GoogleCalendarAuthError';
    this.status = status;
  }
}

/**
 * Sanitize text sent to Google Calendar API (strip control characters, enforce max length)
 */
function sanitizeCalendarText(value: string, maxLength: number): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLength);
}

/**
 * Parse a shift hours string (e.g. "06:00 - 14:00", "15:00 - 00:00", "16h00-01h00")
 * into a structured start/end time window anchored on `dateStr`.
 * Returns null for rest/leave/zero-duration strings such as "00:00 - 00:00".
 */
export function parseShiftTimeWindow(
  dateStr: string,
  hoursStr?: string
): ParsedShiftTimeWindow | null {
  if (!DATE_STR_REGEX.test(dateStr) || !hoursStr) {
    return null;
  }

  const normalized = hoursStr
    .trim()
    .replace(/[–—]/g, '-')
    .replace(/(\d{1,2})[hH](\d{0,2})/g, (_, h, m) => `${h}:${m || '00'}`);

  const match = normalized.match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
  if (!match) {
    return null;
  }

  const startHour = Number(match[1]);
  const startMinute = Number(match[2]);
  const endHour = Number(match[3]);
  const endMinute = Number(match[4]);

  if (
    startHour < 0 ||
    startHour > 23 ||
    startMinute < 0 ||
    startMinute > 59 ||
    endHour < 0 ||
    endHour > 24 ||
    endMinute < 0 ||
    endMinute > 59 ||
    (endHour === 24 && endMinute > 0)
  ) {
    return null;
  }

  const startTotalMinutes = startHour * 60 + startMinute;
  const rawEndTotalMinutes = endHour === 24 ? 24 * 60 : endHour * 60 + endMinute;

  // Treat "00:00 - 00:00" or identical start/end as non-timed (rest/leave)
  if (startTotalMinutes === rawEndTotalMinutes) {
    return null;
  }

  const isOvernight = rawEndTotalMinutes <= startTotalMinutes || endHour === 24;
  const effectiveEndHour = endHour === 24 ? 0 : endHour;
  const effectiveEndMinutes = isOvernight
    ? rawEndTotalMinutes === 24 * 60
      ? 24 * 60
      : rawEndTotalMinutes + 24 * 60
    : rawEndTotalMinutes;

  const durationHours = Number(((effectiveEndMinutes - startTotalMinutes) / 60).toFixed(2));

  let endDateStr = dateStr;
  if (isOvernight) {
    const nextDay = parseDateStr(dateStr);
    nextDay.setDate(nextDay.getDate() + 1);
    endDateStr = formatToDateStr(nextDay);
  }

  const pad2 = (n: number) => String(n).padStart(2, '0');
  return {
    startHour,
    startMinute,
    endHour: effectiveEndHour,
    endMinute,
    startTimeLabel: `${pad2(startHour)}:${pad2(startMinute)}`,
    endTimeLabel: `${pad2(effectiveEndHour)}:${pad2(endMinute)}`,
    isOvernight,
    startDateStr: dateStr,
    endDateStr,
    durationHours
  };
}

/**
 * Compute RFC3339 timezone offset (e.g., "+02:00", "-05:00", "+00:00") for a target
 * IANA timezone at a given calendar date and wall-clock time.
 */
function getTimeZoneOffsetString(
  dateStr: string,
  hour: number,
  minute: number,
  timeZone: string
): string {
  const [year, month, day] = dateStr.split('-').map(Number);

  const extractOffset = (instant: Date): string | null => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'longOffset'
    }).formatToParts(instant);
    const tzPart = parts.find((p) => p.type === 'timeZoneName')?.value || '';
    if (tzPart === 'GMT' || tzPart === 'UTC') {
      return '+00:00';
    }
    const offsetMatch = tzPart.match(/([+-]\d{2}:\d{2})$/);
    return offsetMatch ? offsetMatch[1] : null;
  };

  try {
    const initialProbe = new Date(Date.UTC(year, month - 1, day, hour, minute, 0));
    const initialOffset = extractOffset(initialProbe);
    if (initialOffset) {
      const sign = initialOffset.startsWith('-') ? -1 : 1;
      const [oh, om] = initialOffset.slice(1).split(':').map(Number);
      const offsetMs = sign * (oh * 60 + om) * 60 * 1000;
      const refinedProbe = new Date(initialProbe.getTime() - offsetMs);
      return extractOffset(refinedProbe) || initialOffset;
    }
  } catch {
    // Fallback to browser local timezone offset below
  }

  const localDate = new Date(year, month - 1, day, hour, minute, 0);
  const offsetMinutes = -localDate.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absMinutes = Math.abs(offsetMinutes);
  const offH = String(Math.floor(absMinutes / 60)).padStart(2, '0');
  const offM = String(absMinutes % 60).padStart(2, '0');
  return `${sign}${offH}:${offM}`;
}

/**
 * Build a valid RFC3339 dateTime string with explicit timezone offset for Google Calendar API v3
 */
export function buildRFC3339DateTime(
  dateStr: string,
  hour: number,
  minute: number,
  timeZone: string
): string {
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const offset = getTimeZoneOffsetString(dateStr, hour, minute, timeZone);
  return `${dateStr}T${pad2(hour)}:${pad2(minute)}:00${offset}`;
}

/**
 * Resolve the user's preferred IANA timezone safely
 */
export function getLocalTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Paris';
  } catch {
    return 'Europe/Paris';
  }
}

/**
 * Check if a shift code represents a rest day (e.g. RH, REPOS, OFF)
 */
function isRestShiftCode(code: string): boolean {
  const upper = code.trim().toUpperCase();
  return upper === 'RH' || upper === 'REPOS' || upper === 'OFF' || upper === 'R';
}

/**
 * Extract all Google Calendar events to import for a specific agent over [startDateStr, endDateStr].
 */
export function extractAgentShiftEvents(params: {
  agent: Agent;
  planning: Record<string, string>;
  shifts: Shift[];
  startDateStr: string;
  endDateStr: string;
  includeAllDayLeaves?: boolean;
  titlePrefix?: string;
}): ShiftExtractionResult {
  const {
    agent,
    planning,
    shifts,
    startDateStr,
    endDateStr,
    includeAllDayLeaves = false,
    titlePrefix = 'Shift'
  } = params;

  const dates = getDatesBetween(startDateStr, endDateStr);
  const shiftByCode = new Map<string, Shift>();
  shifts.forEach((s) => {
    if (s.code) {
      shiftByCode.set(s.code.trim().toUpperCase(), s);
    }
  });

  const events: PlannedCalendarShiftEvent[] = [];
  let skippedRestCount = 0;
  let skippedUnparsedCount = 0;
  let skippedEmptyCount = 0;
  const unparsedCodesSet = new Set<string>();

  const cleanPrefix = sanitizeCalendarText(titlePrefix, 40);

  for (const dateStr of dates) {
    const rawCode = planning[`${agent.id}_${dateStr}`];
    if (!rawCode || !rawCode.trim()) {
      skippedEmptyCount++;
      continue;
    }

    const code = rawCode.trim();
    const shiftDef = shiftByCode.get(code.toUpperCase());
    const hoursRaw = shiftDef?.hours || '';
    const shiftLabel = shiftDef?.label?.trim() || '';

    const timeWindow = parseShiftTimeWindow(dateStr, hoursRaw);

    if (timeWindow) {
      const titleParts = [
        cleanPrefix ? `${cleanPrefix} ${code}` : code,
        shiftLabel && shiftLabel.toUpperCase() !== code.toUpperCase() ? `— ${shiftLabel}` : ''
      ].filter(Boolean);

      const descLines = [
        `Planning CORTEX — ${agent.name}${agent.team ? ` (${agent.team})` : ''}`,
        `Shift : ${code}${shiftLabel ? ` (${shiftLabel})` : ''}`,
        `Horaires : ${timeWindow.startTimeLabel} - ${timeWindow.endTimeLabel}${
          timeWindow.isOvernight ? ' (+1j)' : ''
        } (${timeWindow.durationHours}h)`
      ];
      if (agent.station) {
        descLines.push(`Station : ${agent.station}`);
      }
      if (shiftDef?.defaultPause) {
        descLines.push(`Pause prévue : ${shiftDef.defaultPause}`);
      }

      events.push({
        dateStr,
        shiftCode: code,
        shiftLabel: shiftLabel || code,
        hoursRaw: `${timeWindow.startTimeLabel} - ${timeWindow.endTimeLabel}`,
        pause: shiftDef?.defaultPause || undefined,
        isAllDay: false,
        timeWindow,
        summary: sanitizeCalendarText(titleParts.join(' '), 160),
        description: sanitizeCalendarText(descLines.join('\n'), 1000)
      });
    } else if (isRestShiftCode(code)) {
      skippedRestCount++;
    } else if (includeAllDayLeaves && (hoursRaw === '00:00 - 00:00' || hoursRaw === '' || code.toUpperCase() === 'CA')) {
      const title = cleanPrefix ? `${cleanPrefix} ${code}` : code;
      const descLines = [
        `Planning CORTEX — ${agent.name}${agent.team ? ` (${agent.team})` : ''}`,
        `Code : ${code}${shiftLabel ? ` (${shiftLabel})` : ''}`,
        'Événement journée entière'
      ];
      events.push({
        dateStr,
        shiftCode: code,
        shiftLabel: shiftLabel || code,
        hoursRaw: 'Journée entière',
        isAllDay: true,
        timeWindow: null,
        summary: sanitizeCalendarText(
          shiftLabel && shiftLabel.toUpperCase() !== code.toUpperCase()
            ? `${title} — ${shiftLabel}`
            : title,
          160
        ),
        description: sanitizeCalendarText(descLines.join('\n'), 1000)
      });
    } else {
      if (hoursRaw === '00:00 - 00:00') {
        skippedRestCount++;
      } else {
        skippedUnparsedCount++;
        unparsedCodesSet.add(code);
      }
    }
  }

  return {
    events,
    skippedRestCount,
    skippedUnparsedCount,
    skippedEmptyCount,
    unparsedShiftCodes: Array.from(unparsedCodesSet)
  };
}

/**
 * Helper to inspect Google Calendar HTTP responses and raise typed auth errors on 401/403
 */
async function parseGoogleApiResponse<T>(res: Response): Promise<T> {
  if (res.status === 401) {
    throw new GoogleCalendarAuthError(
      'Votre session Google Calendar a expiré. Veuillez vous reconnecter à Google.',
      401
    );
  }
  if (res.status === 403) {
    let detail = '';
    try {
      const body = await res.json();
      detail = body?.error?.message || '';
    } catch {
      // ignore
    }
    if (
      detail.toLowerCase().includes('insufficient') ||
      detail.toLowerCase().includes('scope') ||
      detail.toLowerCase().includes('permission')
    ) {
      throw new GoogleCalendarAuthError(
        'Autorisations Google Calendar insuffisantes. Veuillez accorder l’accès à votre calendrier.',
        403
      );
    }
    throw new Error(detail || 'Accès refusé à ce calendrier Google.');
  }

  if (!res.ok) {
    let errMsg = `Erreur Google Calendar (${res.status})`;
    try {
      const body = await res.json();
      if (body?.error?.message) {
        errMsg = body.error.message;
      }
    } catch {
      // ignore
    }
    throw new Error(errMsg);
  }

  return (await res.json()) as T;
}

/**
 * List all Google Calendars where the connected user has writer or owner permissions.
 */
export async function listWritableGoogleCalendars(
  accessToken: string
): Promise<GoogleCalendarListItem[]> {
  const url = `${GOOGLE_CALENDAR_API_BASE}/users/me/calendarList?minAccessRole=writer&showDeleted=false&showHidden=false&maxResults=100`;
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json'
    }
  });

  const data = await parseGoogleApiResponse<{ items?: GoogleCalendarListItem[] }>(res);
  const items = Array.isArray(data.items) ? data.items : [];

  // Sort primary calendar first, then alphabetically by display name
  return items.sort((a, b) => {
    if (a.primary && !b.primary) return -1;
    if (!a.primary && b.primary) return 1;
    const nameA = (a.summaryOverride || a.summary || '').toLowerCase();
    const nameB = (b.summaryOverride || b.summary || '').toLowerCase();
    return nameA.localeCompare(nameB, 'fr');
  });
}

interface ExistingGoogleEvent {
  id: string;
  summary?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  extendedProperties?: {
    private?: {
      cortexSource?: string;
      cortexAgentId?: string;
      cortexDate?: string;
      cortexShiftCode?: string;
      cortexHours?: string;
    };
  };
}

/**
 * Fetch previously imported CORTEX events in the selected calendar for smart deduplication / updates.
 */
export async function listExistingCortexEvents(params: {
  accessToken: string;
  calendarId: string;
  agentId: string;
  startDateStr: string;
  endDateStr: string;
  timeZone: string;
}): Promise<Map<string, ExistingGoogleEvent>> {
  const { accessToken, calendarId, agentId, startDateStr, endDateStr, timeZone } = params;

  const startDay = parseDateStr(startDateStr);
  startDay.setDate(startDay.getDate() - 1);
  const endDay = parseDateStr(endDateStr);
  endDay.setDate(endDay.getDate() + 2);

  const timeMin = buildRFC3339DateTime(formatToDateStr(startDay), 0, 0, timeZone);
  const timeMax = buildRFC3339DateTime(formatToDateStr(endDay), 23, 59, timeZone);

  const query = new URLSearchParams({
    timeMin,
    timeMax,
    singleEvents: 'true',
    maxResults: '2500'
  });
  query.append('privateExtendedProperty', 'cortexSource=cortex-planning');
  query.append('privateExtendedProperty', `cortexAgentId=${agentId}`);

  const url = `${GOOGLE_CALENDAR_API_BASE}/calendars/${encodeURIComponent(calendarId)}/events?${query.toString()}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json'
    }
  });

  const data = await parseGoogleApiResponse<{ items?: ExistingGoogleEvent[] }>(res);
  const map = new Map<string, ExistingGoogleEvent>();
  (data.items || []).forEach((item) => {
    const cortexDate = item.extendedProperties?.private?.cortexDate;
    if (cortexDate && item.id) {
      map.set(cortexDate, item);
    }
  });
  return map;
}

/**
 * Build Google Calendar v3 Event request body from a PlannedCalendarShiftEvent
 */
function buildGoogleEventPayload(
  event: PlannedCalendarShiftEvent,
  agent: Agent,
  timeZone: string
): Record<string, unknown> {
  const extendedProperties = {
    private: {
      cortexSource: 'cortex-planning',
      cortexAgentId: agent.id,
      cortexDate: event.dateStr,
      cortexShiftCode: event.shiftCode,
      cortexHours: event.hoursRaw
    }
  };

  if (event.isAllDay || !event.timeWindow) {
    const nextDay = parseDateStr(event.dateStr);
    nextDay.setDate(nextDay.getDate() + 1);
    return {
      summary: event.summary,
      description: event.description,
      start: { date: event.dateStr },
      end: { date: formatToDateStr(nextDay) },
      extendedProperties
    };
  }

  const { startDateStr, endDateStr, startHour, startMinute, endHour, endMinute } = event.timeWindow;
  return {
    summary: event.summary,
    description: event.description,
    start: {
      dateTime: buildRFC3339DateTime(startDateStr, startHour, startMinute, timeZone),
      timeZone
    },
    end: {
      dateTime: buildRFC3339DateTime(endDateStr, endHour, endMinute, timeZone),
      timeZone
    },
    extendedProperties
  };
}

/**
 * Import (create or update) a list of shift events into the chosen Google Calendar.
 * Supports deduplication, progress callbacks, and cooperative cancellation via AbortSignal.
 */
export async function importShiftsToGoogleCalendar(params: {
  accessToken: string;
  calendarId: string;
  timeZone: string;
  agent: Agent;
  events: PlannedCalendarShiftEvent[];
  updateExisting: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: CalendarImportProgress) => void;
}): Promise<CalendarImportResult> {
  const {
    accessToken,
    calendarId,
    timeZone,
    agent,
    events,
    updateExisting,
    signal,
    onProgress
  } = params;

  const result: CalendarImportResult = {
    created: 0,
    updated: 0,
    skipped: 0,
    failed: 0,
    aborted: false,
    errors: []
  };

  if (events.length === 0) {
    return result;
  }

  let existingByDate = new Map<string, ExistingGoogleEvent>();
  if (updateExisting) {
    const sortedDates = events.map((e) => e.dateStr).sort();
    existingByDate = await listExistingCortexEvents({
      accessToken,
      calendarId,
      agentId: agent.id,
      startDateStr: sortedDates[0],
      endDateStr: sortedDates[sortedDates.length - 1],
      timeZone
    });
  }

  const encodedCalId = encodeURIComponent(calendarId);

  for (let i = 0; i < events.length; i++) {
    if (signal?.aborted) {
      result.aborted = true;
      break;
    }

    const ev = events[i];
    onProgress?.({
      completed: i,
      total: events.length,
      currentLabel: `${ev.dateStr} · ${ev.shiftCode} (${ev.hoursRaw})`,
      created: result.created,
      updated: result.updated,
      skipped: result.skipped,
      failed: result.failed
    });

    try {
      const payload = buildGoogleEventPayload(ev, agent, timeZone);
      const existing = updateExisting ? existingByDate.get(ev.dateStr) : undefined;

      if (existing) {
        const existingCode = existing.extendedProperties?.private?.cortexShiftCode;
        const existingHours = existing.extendedProperties?.private?.cortexHours;
        if (existingCode === ev.shiftCode && existingHours === ev.hoursRaw && existing.summary === ev.summary) {
          result.skipped++;
          continue;
        }

        const patchUrl = `${GOOGLE_CALENDAR_API_BASE}/calendars/${encodedCalId}/events/${encodeURIComponent(existing.id)}`;
        const patchRes = await fetch(patchUrl, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/json'
          },
          body: JSON.stringify(payload),
          signal
        });
        await parseGoogleApiResponse(patchRes);
        result.updated++;
      } else {
        const insertUrl = `${GOOGLE_CALENDAR_API_BASE}/calendars/${encodedCalId}/events`;
        const postRes = await fetch(insertUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/json'
          },
          body: JSON.stringify(payload),
          signal
        });
        await parseGoogleApiResponse(postRes);
        result.created++;
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || signal?.aborted) {
        result.aborted = true;
        break;
      }
      if (err instanceof GoogleCalendarAuthError) {
        throw err;
      }
      result.failed++;
      result.errors.push({
        dateStr: ev.dateStr,
        shiftCode: ev.shiftCode,
        message: err instanceof Error ? err.message : 'Erreur inconnue'
      });
    }
  }

  onProgress?.({
    completed: result.aborted
      ? result.created + result.updated + result.skipped + result.failed
      : events.length,
    total: events.length,
    currentLabel: result.aborted ? 'Importation interrompue' : 'Terminé',
    created: result.created,
    updated: result.updated,
    skipped: result.skipped,
    failed: result.failed
  });

  return result;
}
