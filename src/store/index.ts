import { useState, useEffect, useCallback } from 'react';
import { merge3, mergeServerWins } from './sync';
import { calcPrayerTimes, resolveLocation, type AsrMethod, type AngleMethodId } from '../utils/prayerTimes';
import type { HeatScheme } from '../utils/dayScore';

// ─── Types ───────────────────────────────────────────────────────────────────

export type PrayerName = 'fajr' | 'dhuhr' | 'asr' | 'maghrib' | 'isha';
export type PrayerStatus = 'pending' | 'ontime' | 'late' | 'missed' | 'qada';
export type DhikrId =
  | 'wirdul_aam_fajr'
  | 'wirdul_aam_maghrib'
  | 'hasbunallah_dhuhr'
  | 'hizbul_bahr_asr'
  | 'salatut_taaziyah';

export const PRAYERS: PrayerName[] = ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'];

export const PRAYER_LABELS: Record<PrayerName, string> = {
  fajr: 'Fajr', dhuhr: 'Dhuhr', asr: 'Asr', maghrib: 'Maghrib', isha: 'Isha',
};

export interface DhikrDef {
  id: DhikrId;
  name: string;
  nameAr: string;
  description: string;
  prayerTime: PrayerName | 'all';
  subItems?: string[];
}

export const DHIKR_DEFS: DhikrDef[] = [
  {
    id: 'wirdul_aam_fajr',
    name: 'Wirdul Aam',
    nameAr: 'الوِرد العام',
    description: 'Morning litany — after Fajr',
    prayerTime: 'fajr',
  },
  {
    id: 'hasbunallah_dhuhr',
    name: 'Hasbunallah',
    nameAr: 'حَسْبُنَا اللَّهُ وَنِعْمَ الوَكِيل',
    description: 'Hasbunallāh wa niʿmal wakīl — after Dhuhr',
    prayerTime: 'dhuhr',
  },
  {
    id: 'hizbul_bahr_asr',
    name: 'Hizbul Bahr',
    nameAr: 'حِزب البحر',
    description: "The Sea Litany of Imam al-Shadhili — after Asr",
    prayerTime: 'asr',
  },
  {
    id: 'wirdul_aam_maghrib',
    name: 'Wirdul Aam',
    nameAr: 'الوِرد العام',
    description: 'Evening litany — after Maghrib',
    prayerTime: 'maghrib',
  },
  {
    id: 'salatut_taaziyah',
    name: "Salatut Ta'ziyah",
    nameAr: 'صلاة التعزية',
    description: 'Consoling salawat — after each of the 5 prayers',
    prayerTime: 'all',
    subItems: ['After Fajr', 'After Dhuhr', 'After Asr', 'After Maghrib', 'After Isha'],
  },
];

// ─── Community & Halaqah notes ────────────────────────────────────────────
// Announcements from the Shaykh/halaqah that aren't part of the fixed Islamic
// calendar — travel dates, performances, ongoing projects (Salawat/Sunnah/
// Qasidah), visits, etc. Added on request (e.g. after pasting halaqah notes)
// rather than user-entered via a form, so this is intentionally freeform.

export type CommunityEventCategory =
  | 'reminder' | 'project' | 'event' | 'performance' | 'travel' | 'study' | 'other';

export interface CommunityEvent {
  id: string;
  title: string;
  category: CommunityEventCategory;
  dateKey?: string;    // YYYY-MM-DD when a firm date is known
  dateLabel?: string;  // human label for ranges/approximate dates ("End of September")
  tentative: boolean;  // true when the date/detail wasn't confirmed in the notes
  notes?: string;
  source?: string;     // where this came from, e.g. "Halaqah — 1 Rabi al-Awwal 1448 / 14 Aug 2026"
  createdAt: number;
}

export interface AppState {
  prayers:      Record<string, Partial<Record<PrayerName, PrayerStatus>>>;
  dhikr:        Record<string, Partial<Record<DhikrId, boolean | boolean[]>>>;
  salawat:      Record<string, number>;
  salawatGoal:  number;
  eventActions: Record<string, Record<string, boolean>>; // key = eventId_hYear
  journal:      Record<string, { text: string; ts: number }>;
  communityEvents: CommunityEvent[];
  updatedAt: number; // bumped on every local write — lets sync tell recency apart, not just "server always wins"
  settings: {
    city:              string;
    darkMode:          'system' | 'light' | 'dark';
    theme?:            Theme; // color palette (missing = 'emerald', the original)
    oled?:             boolean; // pure-black dark mode for OLED screens (missing = off)
    colorblind?:       boolean; // legacy on/off switch; read as heatScheme 'okabe' when heatScheme is unset
    heatScheme?:       HeatScheme; // heatmap colors for Calendar + Prayer History (missing = 'standard')
    notifications:     boolean;
    prayerNotifs:      boolean;
    prayerStartNotifs?: boolean; // alert the moment each prayer time enters (missing = on)
    dhikrNotifs:       boolean;
    eventNotifs:       boolean;
    reflectionNotifs:  boolean; // daily hadith on the virtue of Salah
    eodNudgeNotifs:    boolean; // evening nudge for any prayers still unmarked
    notifLeadMin:      number;
    onboardingDone:    boolean;
    iosPromptDismissed:boolean;
    // Prayer calculation methodology (editable — see SettingsScreen)
    asrMethod:         AsrMethod;      // 'hanafi' (default) | 'shafi'
    angleMethod:       AngleMethodId;  // Fajr/Isha angle preset, default 'mwl'
    // Location: device geolocation preferred when available, city preset as fallback
    useGeolocation:    boolean;
    lat?:              number;
    lng?:              number;
    timeZone?:         string; // IANA zone (DST-aware); backfilled for geolocation
    tzOffsetHours?:    number;
  };
}

// Color palettes. 'emerald' is the original look; the rest are alternative
// Islamically-themed schemes selectable in Settings → Appearance.
export type Theme = 'emerald' | 'midnight' | 'turquoise' | 'violet' | 'rose';

export const THEMES: { id: Theme; label: string; swatch: string }[] = [
  { id: 'emerald',   label: 'Emerald',   swatch: '#1C7A52' },
  { id: 'midnight',  label: 'Midnight',  swatch: '#2E4BA0' },
  { id: 'turquoise', label: 'Turquoise', swatch: '#0E8F8C' },
  { id: 'violet',    label: 'Royal',     swatch: '#6D4BB0' },
  { id: 'rose',      label: 'Rose',      swatch: '#A6364F' },
];

const DEFAULTS: AppState = {
  prayers: {},
  dhikr: {},
  salawat: {},
  salawatGoal: 100,
  eventActions: {},
  communityEvents: [],
  updatedAt: 0,
  journal: {},
  settings: {
    city: 'london',
    darkMode: 'system',
    theme: 'emerald',
    notifications: false,
    prayerNotifs: true,
    prayerStartNotifs: true,
    dhikrNotifs: true,
    eventNotifs: true,
    reflectionNotifs: true,
    eodNudgeNotifs: true,
    notifLeadMin: 10,
    onboardingDone: false,
    iosPromptDismissed: false,
    asrMethod: 'hanafi',
    angleMethod: 'mwl',
    useGeolocation: false,
  },
};

// ─── Date key helpers ─────────────────────────────────────────────────────────

export function toDateKey(d: Date): string {
  // Local calendar date, NOT toISOString() (which is UTC) — using UTC here
  // silently shifted anything done in the evening onto the next day for
  // anyone west of UTC (e.g. after ~8pm in Toronto/EDT, UTC has already
  // rolled over to tomorrow), scattering a day's prayers/dhikr across two
  // different date buckets.
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
// The app's day runs Fajr to Fajr, not midnight to midnight. Between
// midnight and Fajr you are still on the previous day, so its Isha is still
// open and nothing rolls over until the new day's first prayer comes in.
export function activeDate(now: Date = new Date()): Date {
  const settings = getState().settings;
  const loc = resolveLocation(settings, now);
  const { fajrH } = calcPrayerTimes(now, loc.lat, loc.lng, loc.tz, {
    asrMethod: settings.asrMethod,
    angleMethod: settings.angleMethod,
  });
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (now.getHours() + now.getMinutes() / 60 < fajrH) d.setDate(d.getDate() - 1);
  return d;
}
export function todayKey(): string {
  return toDateKey(activeDate());
}
export function dateFromKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

// ─── Auto status detection ─────────────────────────────────────────────────
// Instead of asking the user to self-classify, work out on-time/late/qada
// from the clock: same-day within the prayer's window = on time, same-day
// but the window has closed = late, marked on any later day = qada.
// 'missed' stays an explicit user choice (see cycle below).
//
// IMPORTANT: each prayer's window does NOT run until the *next* prayer's
// time — Fajr's window closes at sunrise (which can be ~90 min after Fajr),
// nowhere near Dhuhr. Only Dhuhr/Asr/Maghrib genuinely run until the next
// prayer's start; Isha runs to the following Fajr, which is also when the
// app's day rolls over (see activeDate), so "next day = qada" lines up.

function computeAutoStatus(settings: AppState['settings'], dateKey: string, prayer: PrayerName): PrayerStatus {
  const today = todayKey();
  if (dateKey < today) return 'qada';
  if (dateKey > today) return 'ontime'; // guard; shouldn't occur in the UI

  const loc = resolveLocation(settings, dateFromKey(dateKey));
  const times = calcPrayerTimes(dateFromKey(dateKey), loc.lat, loc.lng, loc.tz, {
    asrMethod: settings.asrMethod,
    angleMethod: settings.angleMethod,
  });
  const hours: Record<PrayerName, number> = {
    fajr: times.fajrH, dhuhr: times.dhuhrH, asr: times.asrH, maghrib: times.maghribH, isha: times.ishaH,
  };
  const windowEnd: Record<PrayerName, number> = {
    fajr: times.sunriseH,
    dhuhr: hours.asr,
    asr: hours.maghrib,
    maghrib: hours.isha,
    isha: 24 + times.fajrH, // next morning's Fajr, close enough to today's
  };
  // Hours since the start of dateKey's calendar date, so 1am counts as 25
  // while it is still the same Fajr-to-Fajr day.
  const nowH = (Date.now() - dateFromKey(dateKey).getTime()) / 3_600_000;
  return nowH < windowEnd[prayer] ? 'ontime' : 'late';
}

// ─── What can be marked yet ────────────────────────────────────────────────
// On the current day a prayer, and any dhikr said after it, can only be
// marked once that prayer's time has come in. Earlier days can be filled in
// at any time; later days not at all. Clearing a mark is always allowed.

export function hasPrayerStarted(dateKey: string, prayer: PrayerName): boolean {
  const today = todayKey();
  if (dateKey !== today) return dateKey < today;
  const settings = getState().settings;
  const loc = resolveLocation(settings, dateFromKey(dateKey));
  const times = calcPrayerTimes(dateFromKey(dateKey), loc.lat, loc.lng, loc.tz, {
    asrMethod: settings.asrMethod,
    angleMethod: settings.angleMethod,
  });
  const start: Record<PrayerName, number> = {
    fajr: times.fajrH, dhuhr: times.dhuhrH, asr: times.asrH, maghrib: times.maghribH, isha: times.ishaH,
  };
  // Same clock as computeAutoStatus: hours since dateKey's midnight
  const nowH = (Date.now() - dateFromKey(dateKey).getTime()) / 3_600_000;
  return nowH >= start[prayer];
}

// A dhikr follows its prayer; Salatut Ta'ziyah's sub-items follow each of the
// five prayers in turn.
export function canMarkDhikr(dateKey: string, id: DhikrId, subIdx = 0): boolean {
  const def = DHIKR_DEFS.find(d => d.id === id);
  if (!def) return true;
  return hasPrayerStarted(dateKey, def.prayerTime === 'all' ? PRAYERS[subIdx] : def.prayerTime);
}

// ─── Global singleton store ───────────────────────────────────────────────────

function load(): AppState {
  try {
    const raw = localStorage.getItem('murid');
    if (raw) return deepMerge(DEFAULTS, JSON.parse(raw)) as AppState;
  } catch { /* ignore */ }
  return { ...DEFAULTS, settings: { ...DEFAULTS.settings } };
}

function deepMerge(base: unknown, override: unknown): unknown {
  if (typeof base !== 'object' || base === null) return override ?? base;
  if (typeof override !== 'object' || override === null) return base;
  // Arrays replace wholesale rather than merging index-by-index (which would
  // otherwise turn them into plain {0:.., 1:..} objects).
  if (Array.isArray(base) || Array.isArray(override)) return override;
  const result = { ...(base as object) };
  for (const k of Object.keys(override as object)) {
    (result as Record<string, unknown>)[k] = deepMerge(
      (base as Record<string, unknown>)[k],
      (override as Record<string, unknown>)[k]
    );
  }
  return result;
}

let _state = load();
const _listeners = new Set<() => void>();

function getState(): AppState { return _state; }

// ─── Backend sync (best-effort; local write always wins immediately) ─────────
// This app is local-first: every write lands in localStorage synchronously so
// the UI never blocks on the network. The full state is then mirrored to the
// server in the background — on load (server -> local) and after every change
// (debounced local -> server push).
//
// Each device also keeps the server state it last synced with (the "base").
// A push carries the base's updatedAt, and the server refuses it (409) if
// another device has written since. Whenever both sides have changed, they are
// merged against the base (see ./sync.ts) instead of one replacing the other.
// No push happens until the first sync has finished, so a write made while
// the app starts (e.g. the time-zone backfill in App.tsx) can no longer make
// old local data look newer than the server and overwrite it.

const LOCAL_KEY = 'murid';
const BASE_KEY = 'murid-sync-base';

interface SyncBase { updatedAt: number; state: AppState }

function loadBase(): SyncBase | null {
  try {
    // A base without local data (storage cleared) would read as "this device
    // deleted everything" in a merge, so drop it.
    if (!localStorage.getItem(LOCAL_KEY)) { localStorage.removeItem(BASE_KEY); return null; }
    const raw = localStorage.getItem(BASE_KEY);
    if (raw) return JSON.parse(raw) as SyncBase;
  } catch { /* ignore */ }
  return null;
}

let _base: SyncBase | null = typeof window !== 'undefined' ? loadBase() : null;
let _booted = false;   // first sync finished (or failed); pushes wait for it
let _inFlight = false; // one push at a time, so each carries the right base
let _dirty = false;    // a change came in while a push was in flight

function saveLocal(): void {
  try { localStorage.setItem(LOCAL_KEY, JSON.stringify(_state)); } catch { /* ignore */ }
}

function setBase(state: AppState): void {
  _base = { updatedAt: typeof state.updatedAt === 'number' ? state.updatedAt : 0, state };
  try { localStorage.setItem(BASE_KEY, JSON.stringify(_base)); } catch { /* ignore */ }
}

function withoutMeta(s: AppState): Omit<AppState, 'updatedAt'> {
  const { updatedAt: _ignored, ...rest } = s;
  return rest;
}

function localChanged(): boolean {
  return _base ? _state.updatedAt !== _base.updatedAt : _state.updatedAt > 0;
}

// Bring this device in line with a server copy. Adopts it when this device
// has nothing unsynced, otherwise merges the two. Afterwards local differs
// from the base (and needs a push) only if the merge kept local changes.
function reconcile(server: AppState): void {
  const serverAt = typeof server.updatedAt === 'number' ? server.updatedAt : 0;
  if (_base && serverAt === _base.updatedAt) return; // server hasn't moved
  if (!localChanged()) {
    _state = deepMerge(DEFAULTS, server) as AppState;
  } else {
    const merged = _base
      ? merge3(withoutMeta(_base.state), withoutMeta(_state), withoutMeta(server))
      : mergeServerWins(withoutMeta(_state), withoutMeta(server));
    _state = { ...(deepMerge(DEFAULTS, merged) as AppState), updatedAt: Date.now() };
  }
  setBase(server);
  saveLocal();
  _listeners.forEach(cb => cb());
}

let _pushTimer: ReturnType<typeof setTimeout> | null = null;

async function pushNow(): Promise<void> {
  if (!_booted || !localChanged()) return;
  if (_inFlight) { _dirty = true; return; }
  _inFlight = true;
  const sent = _state;
  try {
    // keepalive lets this survive the page being torn down mid-request (e.g.
    // the tab backgrounding right after a tap). If it is lost anyway, the
    // change stays local and goes up on the next launch's sync.
    const res = await fetch('/api/state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: sent, base: _base ? _base.updatedAt : null }),
      keepalive: true,
    });
    if (res.ok) {
      setBase(sent);
    } else if (res.status === 409) {
      const { state } = await res.json();
      if (state) { reconcile(state); _dirty = true; }
    }
  } catch { /* offline — will retry on next local change or launch */ }
  finally {
    _inFlight = false;
    if (_dirty) { _dirty = false; pushNow(); }
  }
}

function schedulePush(): void {
  if (typeof window === 'undefined') return;
  if (_pushTimer) clearTimeout(_pushTimer);
  _pushTimer = setTimeout(() => { _pushTimer = null; pushNow(); }, 800);
}

// Flush any pending debounced write immediately when the app is about to be
// backgrounded/suspended — otherwise an in-flight 800ms timer can get killed
// by iOS before it fires.
function flushPending(): void {
  if (_pushTimer) {
    clearTimeout(_pushTimer);
    _pushTimer = null;
    pushNow();
  }
}

if (typeof window !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPending();
  });
  window.addEventListener('pagehide', flushPending);
}

async function syncFromServer(): Promise<void> {
  try {
    const res = await fetch('/api/state', { cache: 'no-store' });
    if (!res.ok) return;
    const { state } = await res.json();
    if (state) reconcile(state);
  } catch { /* offline on boot — keep local cache, next change will sync up */ }
  finally {
    _booted = true;
    pushNow(); // no-op unless this device has changes the server lacks
  }
}

if (typeof window !== 'undefined') {
  syncFromServer();
}

function setState(fn: (s: AppState) => AppState): void {
  _state = { ...fn(_state), updatedAt: Date.now() };
  saveLocal();
  _listeners.forEach(cb => cb());
  schedulePush();
}

// Clears this device's copy and its sync base. The next launch then takes
// everything from the server again; nothing on the server is deleted.
export function clearLocalData(): void {
  try {
    localStorage.removeItem(LOCAL_KEY);
    localStorage.removeItem(BASE_KEY);
  } catch { /* ignore */ }
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

export function useAppStore() {
  const [, tick] = useState(0);

  useEffect(() => {
    const cb = () => tick(n => n + 1);
    _listeners.add(cb);
    // Also re-render each minute, so prayers and dhikr unlock (see
    // hasPrayerStarted) when their time comes in without a reload.
    const minute = setInterval(cb, 60_000);
    return () => { _listeners.delete(cb); clearInterval(minute); };
  }, []);

  const state = getState();

  const setPrayerStatus = useCallback((dateKey: string, prayer: PrayerName, status: PrayerStatus) => {
    if (status !== 'pending' && !hasPrayerStarted(dateKey, prayer)) return;
    setState(s => ({
      ...s,
      prayers: { ...s.prayers, [dateKey]: { ...s.prayers[dateKey], [prayer]: status } },
    }));
  }, []);

  // Tap cycle: pending -> auto-detected (ontime/late/qada, computed fresh
  // each tap from the clock) -> missed (explicit) -> back to pending.
  const cyclePrayerStatus = useCallback((dateKey: string, prayer: PrayerName) => {
    const cur = getState().prayers[dateKey]?.[prayer] ?? 'pending';
    if (cur === 'pending' && !hasPrayerStarted(dateKey, prayer)) return;
    const next: PrayerStatus =
      cur === 'pending' ? computeAutoStatus(getState().settings, dateKey, prayer)
      : cur === 'missed' ? 'pending'
      : 'missed';
    setState(s => ({
      ...s,
      prayers: { ...s.prayers, [dateKey]: { ...s.prayers[dateKey], [prayer]: next } },
    }));
  }, []);

  const setDhikr = useCallback((dateKey: string, id: DhikrId, value: boolean | boolean[]) => {
    if (value === true && !canMarkDhikr(dateKey, id)) return;
    setState(s => ({
      ...s,
      dhikr: { ...s.dhikr, [dateKey]: { ...s.dhikr[dateKey], [id]: value } },
    }));
  }, []);

  const toggleDhikrSub = useCallback((dateKey: string, id: DhikrId, idx: number, total: number) => {
    const on = (getState().dhikr[dateKey]?.[id] as boolean[] | undefined)?.[idx] ?? false;
    if (!on && !canMarkDhikr(dateKey, id, idx)) return;
    setState(s => {
      const cur = (s.dhikr[dateKey]?.[id] as boolean[] | undefined) ?? Array(total).fill(false);
      const next = [...cur];
      next[idx] = !next[idx];
      return { ...s, dhikr: { ...s.dhikr, [dateKey]: { ...s.dhikr[dateKey], [id]: next } } };
    });
  }, []);

  const incSalawat = useCallback((dateKey: string, by = 1) => {
    setState(s => ({
      ...s,
      salawat: { ...s.salawat, [dateKey]: (s.salawat[dateKey] ?? 0) + by },
    }));
  }, []);

  const setSalawatGoal = useCallback((goal: number) => {
    setState(s => ({ ...s, salawatGoal: Math.max(1, goal) }));
  }, []);

  const resetSalawat = useCallback((dateKey: string) => {
    setState(s => ({ ...s, salawat: { ...s.salawat, [dateKey]: 0 } }));
  }, []);

  const setEventAction = useCallback((eventKey: string, actionId: string, done: boolean) => {
    setState(s => ({
      ...s,
      eventActions: {
        ...s.eventActions,
        [eventKey]: { ...s.eventActions[eventKey], [actionId]: done },
      },
    }));
  }, []);

  const setJournal = useCallback((dateKey: string, text: string) => {
    setState(s => ({
      ...s,
      journal: { ...s.journal, [dateKey]: { text, ts: Date.now() } },
    }));
  }, []);

  const updateSettings = useCallback((patch: Partial<AppState['settings']>) => {
    setState(s => ({ ...s, settings: { ...s.settings, ...patch } }));
  }, []);

  const addCommunityEvent = useCallback((event: Omit<CommunityEvent, 'id' | 'createdAt'>) => {
    const full: CommunityEvent = { ...event, id: `ce_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, createdAt: Date.now() };
    setState(s => ({ ...s, communityEvents: [...s.communityEvents, full] }));
    return full.id;
  }, []);

  const removeCommunityEvent = useCallback((id: string) => {
    setState(s => ({ ...s, communityEvents: s.communityEvents.filter(e => e.id !== id) }));
  }, []);

  // ── Derived helpers ────────────────────────────────────────────────────────

  const prayerStatusFor = (dateKey: string, prayer: PrayerName): PrayerStatus =>
    state.prayers[dateKey]?.[prayer] ?? 'pending';

  const dhikrDoneFor = (dateKey: string, id: DhikrId): boolean | boolean[] => {
    const v = state.dhikr[dateKey]?.[id];
    return v ?? false;
  };

  const salawatFor = (dateKey: string): number => state.salawat[dateKey] ?? 0;

  const prayerStreak = (): number => {
    let streak = 0;
    const d = activeDate();
    for (let i = 0; i < 365; i++) {
      const key = toDateKey(d);
      const day = state.prayers[key] ?? {};
      const done = PRAYERS.every(p => {
        const s = day[p];
        return s === 'ontime' || s === 'late' || s === 'qada';
      });
      if (!done && i > 0) break;
      if (done) streak++;
      d.setDate(d.getDate() - 1);
    }
    return streak;
  };

  const dhikrStreak = (id: DhikrId, subLen?: number): number => {
    let streak = 0;
    const d = activeDate();
    for (let i = 0; i < 365; i++) {
      const key = toDateKey(d);
      const val = state.dhikr[key]?.[id];
      let done: boolean;
      if (subLen && Array.isArray(val)) done = (val as boolean[]).every(Boolean);
      else done = val === true;
      if (!done && i > 0) break;
      if (done) streak++;
      d.setDate(d.getDate() - 1);
    }
    return streak;
  };

  return {
    state,
    setPrayerStatus,
    cyclePrayerStatus,
    setDhikr,
    toggleDhikrSub,
    incSalawat,
    setSalawatGoal,
    resetSalawat,
    setEventAction,
    setJournal,
    updateSettings,
    addCommunityEvent,
    removeCommunityEvent,
    prayerStatusFor,
    dhikrDoneFor,
    salawatFor,
    prayerStreak,
    dhikrStreak,
  };
}
