import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Agent, Shift, SelectionRange, HistoryAction, ShiftSeason, AppUser, ShiftSwapRequest } from './types';
import { API_IMPORTED_AGENTS, generateInitialSchedule } from './data/mockData';
import { 
  generateDateRange, 
  groupDatesByMonth, 
  formatToDateStr, 
  parseDateStr,
  DateItem 
} from './utils/dateUtils';
import { deduplicateShifts } from './utils/shiftUtils';
import { processPlanningCSV } from './utils/csvUtils';
import { Header } from './components/Header';
import { PlanningGrid } from './components/PlanningGrid';
import { ShiftLegendSidebar } from './components/ShiftLegendSidebar';
import { StatsBar } from './components/StatsBar';
import { AgentManagerModal } from './components/AgentManagerModal';
import { DateShiftExtractorModal } from './components/DateShiftExtractorModal';
import { DatabaseAccessModal } from './components/DatabaseAccessModal';
import { ShiftSwapRequestModal } from './components/ShiftSwapRequestModal';
import { ShiftSwapTargetPrompt } from './components/ShiftSwapTargetPrompt';
import { ShiftSwapManagerModal } from './components/ShiftSwapManagerModal';
import { ShiftSwapAdvisorToasts } from './components/ShiftSwapAdvisorToasts';
import { ShiftSwapHistoryModal } from './components/ShiftSwapHistoryModal';
import { CycleGenerationModal } from './components/CycleGenerationModal';
import { GoogleCalendarImportModal } from './components/GoogleCalendarImportModal';
import { PendingApprovalView } from './components/PendingApprovalView';
import { LoginPage } from './components/LoginPage';
import { CheckCircle2, AlertTriangle, X, Undo2, Redo2 } from 'lucide-react';
import { 
  auth,
  logoutUser,
  initializeFirestoreIfNeeded, 
  resetAllDataToFirestore, 
  savePlanningToFirestore, 
  queuePlanningSaveToFirestore,
  flushPlanningSaveToFirestore,
  hasPendingPlanningSave,
  saveAgentsToFirestore,
  createAgentInFirestore,
  updateAgentInFirestore,
  deleteAgentFromFirestore,
  createShiftInFirestore,
  updateShiftInFirestore,
  deleteShiftFromFirestore,
  getShiftsFromFirestore,
  subscribeToShifts,
  subscribeToAgents,
  subscribeToPlanning,
  syncUserProfileAndCheckAccess,
  subscribeToUserProfile,
  subscribeToAllUsers,
  subscribeToSwapRequests,
  testConnection,
  getCurrentUserIdToken,
  getApiTokensFromFirestore
} from './firebase';
import { onAuthStateChanged, User } from 'firebase/auth';

export default function App() {
  // 0. User Authentication & Access Permissions State
  const [currentUser, setCurrentUser] = useState<{
    uid: string;
    email?: string | null;
    displayName?: string | null;
    photoURL?: string | null;
  } | null>(null);
  const [currentUserProfile, setCurrentUserProfile] = useState<AppUser | null>(null);
  const [isAuthChecking, setIsAuthChecking] = useState<boolean>(true);
  const [isAccessModalOpen, setIsAccessModalOpen] = useState<boolean>(false);
  const [pendingRequestsCount, setPendingRequestsCount] = useState<number>(0);

  // Authenticated fetch helper attaching current user's Firebase ID token
  const authedFetch = useCallback(async (url: string, options: RequestInit = {}) => {
    const idToken = await getCurrentUserIdToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...((options.headers as Record<string, string>) || {})
    };
    if (idToken) {
      headers['Authorization'] = `Bearer ${idToken}`;
    }
    return fetch(url, { ...options, headers });
  }, []);

  // Auth State Listener (Sole Source of Truth)
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      if (user) {
        const u = {
          uid: user.uid,
          email: user.email,
          displayName: user.displayName || user.email?.split('@')[0] || 'Utilisateur',
          photoURL: user.photoURL || undefined
        };
        setCurrentUser(u);
        try {
          sessionStorage.setItem('cortex_user_session', JSON.stringify(u));
        } catch (e) {
          console.warn('Session storage write error:', e);
        }
        testConnection().catch(() => {});
      } else {
        try {
          sessionStorage.removeItem('cortex_user_session');
        } catch {}
        setCurrentUser(null);
        setCurrentUserProfile(null);
        setIsLoading(false);
      }
      setIsAuthChecking(false);
    });

    return () => unsubscribe();
  }, []);

  // Sync user profile & permissions from Firestore in real-time
  useEffect(() => {
    if (!currentUser?.uid) {
      setCurrentUserProfile(null);
      return;
    }

    let isMounted = true;
    syncUserProfileAndCheckAccess(currentUser).then((profile) => {
      if (isMounted) {
        setCurrentUserProfile(profile);
      }
    });

    const unsubUser = subscribeToUserProfile(currentUser.uid, (updatedProfile) => {
      if (isMounted && updatedProfile) {
        setCurrentUserProfile(updatedProfile);
      }
    });

    return () => {
      isMounted = false;
      unsubUser();
    };
  }, [currentUser?.uid]);

  // Subscribe to pending requests count if current user is approved admin
  useEffect(() => {
    if (
      !auth.currentUser ||
      currentUserProfile?.status !== 'approved' ||
      currentUserProfile?.role !== 'admin'
    ) {
      setPendingRequestsCount(0);
      return;
    }

    const unsubAll = subscribeToAllUsers((users) => {
      const count = users.filter((u) => u.status === 'pending').length;
      setPendingRequestsCount(count);
    });

    return () => unsubAll();
  }, [currentUserProfile?.role, currentUserProfile?.status]);

  const handleLogout = useCallback(async () => {
    try {
      sessionStorage.removeItem('cortex_user_session');
      setCurrentUser(null);
      setCurrentUserProfile(null);
      await logoutUser();
    } catch (err) {
      console.warn('Logout warning:', err);
    }
  }, []);

  const handleLoginSuccess = useCallback((user: User | { uid: string; email: string; displayName: string; photoURL?: string }) => {
    const userData = {
      uid: user.uid,
      email: user.email,
      displayName: user.displayName || user.email?.split('@')[0] || 'Utilisateur',
      photoURL: user.photoURL || undefined
    };
    setCurrentUser(userData);
    try {
      sessionStorage.setItem('cortex_user_session', JSON.stringify(userData));
    } catch (e) {
      console.warn('Session storage write error:', e);
    }
  }, []);

  // 1. Backend & Data States
  const [agents, setAgents] = useState<Agent[]>(API_IMPORTED_AGENTS);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [planning, setPlanning] = useState<Record<string, string>>({});
  const [isFirestoreConnected, setIsFirestoreConnected] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [importNotification, setImportNotification] = useState<{
    type: 'success' | 'error';
    title: string;
    details: string;
    warnings?: string[];
  } | null>(null);

  // 2. Date Navigation States
  const [centerDate, setCenterDate] = useState<Date>(() => new Date());
  const [viewRangeDays, setViewRangeDays] = useState<number>(35);

  // 3. Selection & Tools States
  const [selectionRange, setSelectionRange] = useState<SelectionRange | null>(null);
  const [visibleAgentIds, setVisibleAgentIds] = useState<string[]>([]);
  const [activeStampShift, setActiveStampShift] = useState<string | null>(null);
  const [activeSeasonFilter, setActiveSeasonFilter] = useState<ShiftSeason>('all');
  const [isLegendOpen, setIsLegendOpen] = useState<boolean>(true);
  const [isStatsExpanded, setIsStatsExpanded] = useState<boolean>(false);
  const [isAgentManagerOpen, setIsAgentManagerOpen] = useState<boolean>(false);
  const [isExtractorOpen, setIsExtractorOpen] = useState<boolean>(false);
  const [extractorTargetDate, setExtractorTargetDate] = useState<Date>(() => new Date());

  // Shift Swap States
  const [swapRequests, setSwapRequests] = useState<ShiftSwapRequest[]>([]);
  const [isSwapRequestModalOpen, setIsSwapRequestModalOpen] = useState<boolean>(false);
  const [isSwapManagerModalOpen, setIsSwapManagerModalOpen] = useState<boolean>(false);
  const [isSwapHistoryModalOpen, setIsSwapHistoryModalOpen] = useState<boolean>(false);
  const [swapModalTargetAgent, setSwapModalTargetAgent] = useState<Agent | null>(null);
  const [swapModalSelectedDates, setSwapModalSelectedDates] = useState<string[]>([]);
  const [isCycleModalOpen, setIsCycleModalOpen] = useState<boolean>(false);
  const [isGoogleCalendarModalOpen, setIsGoogleCalendarModalOpen] = useState<boolean>(false);

  // 4. Undo / Redo History Stack & Action Toast
  const [historyStack, setHistoryStack] = useState<HistoryAction[]>([]);
  const [redoStack, setRedoStack] = useState<HistoryAction[]>([]);
  const [isUndoRedoBusy, setIsUndoRedoBusy] = useState<boolean>(false);
  const [actionToast, setActionToast] = useState<{
    id: number;
    kind: 'undo' | 'redo' | 'action' | 'error';
    title: string;
    description: string;
    canQuickUndo?: boolean;
    canQuickRedo?: boolean;
  } | null>(null);

  const planningRef = React.useRef<Record<string, string>>(planning);
  const agentsRef = React.useRef<Agent[]>(agents);
  const shiftsRef = React.useRef<Shift[]>(shifts);
  const historyStackRef = React.useRef<HistoryAction[]>(historyStack);
  const redoStackRef = React.useRef<HistoryAction[]>(redoStack);
  const isUndoRedoBusyRef = React.useRef<boolean>(false);
  const actionToastTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => { planningRef.current = planning; }, [planning]);
  useEffect(() => { agentsRef.current = agents; }, [agents]);
  useEffect(() => { shiftsRef.current = shifts; }, [shifts]);
  useEffect(() => { historyStackRef.current = historyStack; }, [historyStack]);
  useEffect(() => { redoStackRef.current = redoStack; }, [redoStack]);

  const isAdminOrManager = useMemo(() => {
    return currentUserProfile?.role === 'admin' || currentUserProfile?.role === 'manager';
  }, [currentUserProfile?.role]);

  const showActionToast = useCallback((toast: {
    kind: 'undo' | 'redo' | 'action' | 'error';
    title: string;
    description: string;
    canQuickUndo?: boolean;
    canQuickRedo?: boolean;
  }) => {
    if (actionToastTimerRef.current) {
      clearTimeout(actionToastTimerRef.current);
    }
    setActionToast({ id: Date.now(), ...toast });
    actionToastTimerRef.current = setTimeout(() => {
      setActionToast(null);
      actionToastTimerRef.current = null;
    }, 5000);
  }, []);

  useEffect(() => {
    return () => {
      if (actionToastTimerRef.current) {
        clearTimeout(actionToastTimerRef.current);
      }
    };
  }, []);

  const pushHistory = useCallback((action: HistoryAction) => {
    const nextHistory = [...historyStackRef.current.slice(-49), action];
    historyStackRef.current = nextHistory;
    redoStackRef.current = [];
    setHistoryStack(nextHistory);
    setRedoStack([]);
  }, []);

  // Generate Date Horizon
  const dates: DateItem[] = useMemo(() => {
    return generateDateRange(centerDate, 5, viewRangeDays);
  }, [centerDate, viewRangeDays]);

  const monthGroups = useMemo(() => {
    return groupDatesByMonth(dates);
  }, [dates]);

  const dateStrings = useMemo(() => {
    return dates.map(d => d.dateStr);
  }, [dates]);

  // Real-time synchronization & initial load gated strictly behind approved Firebase Auth
  useEffect(() => {
    if (!currentUser?.uid || currentUserProfile?.status !== 'approved' || !auth.currentUser) {
      setIsFirestoreConnected(false);
      return;
    }

    let isMounted = true;

    const unsubSwaps = subscribeToSwapRequests((requests) => {
      setSwapRequests(requests);
    });

    const unsubShifts = subscribeToShifts((liveShifts) => {
      const deduped = deduplicateShifts(liveShifts);
      shiftsRef.current = deduped;
      setShifts(deduped);
    });

    const unsubAgents = subscribeToAgents((liveAgents) => {
      if (liveAgents && liveAgents.length > 0) {
        agentsRef.current = liveAgents;
        setAgents(liveAgents);
      }
    });

    const unsubPlanning = subscribeToPlanning((liveAssignments) => {
      if (hasPendingPlanningSave()) return;
      if (liveAssignments && typeof liveAssignments === 'object') {
        planningRef.current = liveAssignments;
        setPlanning(liveAssignments);
      }
    });

    async function loadData() {
      try {
        setIsLoading(true);
        const firestoreData = await initializeFirestoreIfNeeded();

        if (!isMounted) return;

        if (firestoreData) {
          if (firestoreData.agents && firestoreData.agents.length > 0) {
            agentsRef.current = firestoreData.agents;
            setAgents(firestoreData.agents);
          }
          const dedupedShifts = deduplicateShifts(firestoreData.shifts || []);
          shiftsRef.current = dedupedShifts;
          setShifts(dedupedShifts);
          const loadedPlanning = firestoreData.planning || {};
          planningRef.current = loadedPlanning;
          setPlanning(loadedPlanning);
          setIsFirestoreConnected(true);
        }

        if (currentUserProfile?.role === 'admin' || currentUserProfile?.role === 'manager') {
          getApiTokensFromFirestore()
            .then((tokens) => {
              if (isMounted && tokens.length > 0) {
                authedFetch('/api/tokens/sync', {
                  method: 'POST',
                  body: JSON.stringify({ tokens })
                }).catch(() => {});
              }
            })
            .catch(() => {});
        }
      } catch (err) {
        console.warn('Firestore load failed:', err);
      } finally {
        if (isMounted) setIsLoading(false);
      }
    }

    loadData();

    return () => {
      isMounted = false;
      unsubSwaps();
      unsubShifts();
      unsubAgents();
      unsubPlanning();
    };
  }, [currentUser?.uid, currentUserProfile?.status, currentUserProfile?.role, authedFetch]);

  // Synchronize live client state to Express API memory when approved
  useEffect(() => {
    if (!currentUser?.uid || currentUserProfile?.status !== 'approved' || !auth.currentUser) {
      return;
    }
    const timer = setTimeout(() => {
      authedFetch('/api/sync-state', {
        method: 'POST',
        body: JSON.stringify({ agents, shifts, planning })
      }).catch(() => {});
    }, 600);
    return () => clearTimeout(timer);
  }, [agents, shifts, planning, currentUser?.uid, currentUserProfile?.status, authedFetch]);

  // Debounced API backend planning sync timer ref
  const apiSyncTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  // Save changes to Firestore and localStorage with write-exhaustion prevention
  const persistPlanning = useCallback((newPlanning: Record<string, string>, immediate: boolean = false) => {
    try {
      localStorage.setItem('cortex_planning_state', JSON.stringify(newPlanning));

      // Persist to Firestore with debounced, serialized queue
      queuePlanningSaveToFirestore(newPlanning, immediate);

      // Debounce sync to Express backend
      if (apiSyncTimerRef.current) clearTimeout(apiSyncTimerRef.current);
      apiSyncTimerRef.current = setTimeout(() => {
        authedFetch('/api/planning', {
          method: 'POST',
          body: JSON.stringify({ planning: newPlanning })
        }).catch(() => {});
      }, 1000);
    } catch {}
  }, [authedFetch]);

  // Update planning with undo/redo record
  const handleUpdatePlanning = useCallback((
    updates: Record<string, string>,
    actionDescription: string = 'Modification planning'
  ) => {
    if (currentUserProfile && !isAdminOrManager) {
      setImportNotification({
        type: 'error',
        title: 'Accès restreint (Lecture seule)',
        details: 'Votre compte dispose du rôle Lecteur. Vous ne pouvez pas modifier le planning. Contactez un administrateur pour obtenir les droits d\'écriture.'
      });
      return;
    }

    const prev = planningRef.current;
    const nextPlanning: Record<string, string> = { ...prev };
    let hasChanges = false;

    Object.entries(updates).forEach(([key, rawVal]) => {
      const normalized = typeof rawVal === 'string' ? rawVal.trim() : '';
      const existingVal = prev[key] || '';
      if (normalized !== existingVal) {
        hasChanges = true;
      }
      if (normalized === '') {
        delete nextPlanning[key];
      } else {
        nextPlanning[key] = normalized;
      }
    });

    if (!hasChanges) {
      return;
    }

    const action: HistoryAction = {
      type: 'planning',
      description: actionDescription,
      timestamp: Date.now(),
      previousPlanning: { ...prev },
      newPlanning: nextPlanning
    };

    planningRef.current = nextPlanning;
    setPlanning(nextPlanning);
    pushHistory(action);
    persistPlanning(nextPlanning);
  }, [persistPlanning, currentUserProfile, isAdminOrManager, pushHistory]);

  // Execute an Undo or Redo action against local state, Firestore, and Express API
  const applyHistoryAction = useCallback(async (
    action: HistoryAction,
    direction: 'undo' | 'redo'
  ) => {
    const uid = auth.currentUser?.uid || '';

    switch (action.type) {
      case 'planning': {
        const targetPlanning = direction === 'undo' ? action.previousPlanning : action.newPlanning;
        planningRef.current = { ...targetPlanning };
        setPlanning({ ...targetPlanning });
        persistPlanning(targetPlanning, true);
        break;
      }

      case 'agents_reorder': {
        const targetAgents = direction === 'undo' ? action.previousAgents : action.newAgents;
        agentsRef.current = targetAgents;
        setAgents(targetAgents);
        await saveAgentsToFirestore(targetAgents);
        authedFetch('/api/agents/reorder', {
          method: 'POST',
          body: JSON.stringify({ agents: targetAgents })
        }).catch(() => {});
        break;
      }

      case 'agent_create': {
        if (direction === 'undo') {
          await deleteAgentFromFirestore(action.agent.id);
          authedFetch(`/api/agents/${encodeURIComponent(action.agent.id)}`, {
            method: 'DELETE'
          }).catch(() => {});
          const next = agentsRef.current.filter(a => a.id !== action.agent.id);
          agentsRef.current = next;
          setAgents(next);
        } else {
          const restored: Agent = { ...action.agent, ownerId: uid || action.agent.ownerId || '' };
          await createAgentInFirestore(restored);
          authedFetch('/api/agents', {
            method: 'POST',
            body: JSON.stringify(restored)
          }).catch(() => {});
          const next = [...agentsRef.current.filter(a => a.id !== restored.id), restored].sort(
            (a, b) => (a.order ?? 0) - (b.order ?? 0)
          );
          agentsRef.current = next;
          setAgents(next);
        }
        break;
      }

      case 'agent_update': {
        const targetAgent = direction === 'undo' ? action.previousAgent : action.newAgent;
        const { id: _ignoredId, ...patch } = targetAgent;
        await updateAgentInFirestore(action.agentId, patch);
        authedFetch(`/api/agents/${encodeURIComponent(action.agentId)}`, {
          method: 'PUT',
          body: JSON.stringify(patch)
        }).catch(() => {});
        const next = agentsRef.current.map(a => (a.id === action.agentId ? targetAgent : a));
        agentsRef.current = next;
        setAgents(next);
        break;
      }

      case 'agent_delete': {
        if (direction === 'undo') {
          const restored: Agent = { ...action.agent, ownerId: uid || action.agent.ownerId || '' };
          await createAgentInFirestore(restored);
          authedFetch('/api/agents', {
            method: 'POST',
            body: JSON.stringify(restored)
          }).catch(() => {});
          const nextAgents = [...agentsRef.current.filter(a => a.id !== restored.id), restored].sort(
            (a, b) => (a.order ?? 0) - (b.order ?? 0)
          );
          agentsRef.current = nextAgents;
          setAgents(nextAgents);

          planningRef.current = { ...action.previousPlanning };
          setPlanning({ ...action.previousPlanning });
          persistPlanning(action.previousPlanning, true);
        } else {
          await deleteAgentFromFirestore(action.agent.id);
          authedFetch(`/api/agents/${encodeURIComponent(action.agent.id)}`, {
            method: 'DELETE'
          }).catch(() => {});
          const nextAgents = agentsRef.current.filter(a => a.id !== action.agent.id);
          agentsRef.current = nextAgents;
          setAgents(nextAgents);

          planningRef.current = { ...action.newPlanning };
          setPlanning({ ...action.newPlanning });
          persistPlanning(action.newPlanning, true);
        }
        break;
      }

      case 'shift_create': {
        if (direction === 'undo') {
          await deleteShiftFromFirestore(action.shift.id);
          authedFetch(`/api/shifts/${encodeURIComponent(action.shift.id)}`, {
            method: 'DELETE'
          }).catch(() => {});
          const next = shiftsRef.current.filter(s => s.id !== action.shift.id);
          shiftsRef.current = next;
          setShifts(next);
          if (activeStampShift === action.shift.code) {
            setActiveStampShift(null);
          }
        } else {
          const restored: Shift = { ...action.shift, ownerId: uid || action.shift.ownerId || '' };
          await createShiftInFirestore(restored);
          authedFetch('/api/shifts', {
            method: 'POST',
            body: JSON.stringify(restored)
          }).catch(() => {});
          const next = deduplicateShifts([...shiftsRef.current.filter(s => s.id !== restored.id), restored]).sort(
            (a, b) => (a.order ?? 0) - (b.order ?? 0)
          );
          shiftsRef.current = next;
          setShifts(next);
        }
        break;
      }

      case 'shift_update': {
        const targetShift = direction === 'undo' ? action.previousShift : action.newShift;
        const { id: _ignoredId, ...patch } = targetShift;
        await updateShiftInFirestore(action.shiftId, patch);
        authedFetch(`/api/shifts/${encodeURIComponent(action.shiftId)}`, {
          method: 'PUT',
          body: JSON.stringify(patch)
        }).catch(() => {});
        const next = shiftsRef.current.map(s => (s.id === action.shiftId ? targetShift : s));
        shiftsRef.current = next;
        setShifts(next);
        break;
      }

      case 'shift_delete': {
        if (direction === 'undo') {
          const restored: Shift = { ...action.shift, ownerId: uid || action.shift.ownerId || '' };
          await createShiftInFirestore(restored);
          authedFetch('/api/shifts', {
            method: 'POST',
            body: JSON.stringify(restored)
          }).catch(() => {});
          const next = deduplicateShifts([...shiftsRef.current.filter(s => s.id !== restored.id), restored]).sort(
            (a, b) => (a.order ?? 0) - (b.order ?? 0)
          );
          shiftsRef.current = next;
          setShifts(next);
        } else {
          await deleteShiftFromFirestore(action.shift.id);
          authedFetch(`/api/shifts/${encodeURIComponent(action.shift.id)}`, {
            method: 'DELETE'
          }).catch(() => {});
          const next = shiftsRef.current.filter(s => s.id !== action.shift.id);
          shiftsRef.current = next;
          setShifts(next);
          if (activeStampShift === action.shift.code) {
            setActiveStampShift(null);
          }
        }
        break;
      }
    }
  }, [persistPlanning, authedFetch, activeStampShift]);

  // Undo last action
  const handleUndo = useCallback(async () => {
    if (!isAdminOrManager || isUndoRedoBusyRef.current) return;
    const currentHistory = historyStackRef.current;
    if (currentHistory.length === 0) return;

    const lastAction = currentHistory[currentHistory.length - 1];
    isUndoRedoBusyRef.current = true;
    setIsUndoRedoBusy(true);

    try {
      await applyHistoryAction(lastAction, 'undo');
      const nextHistory = currentHistory.slice(0, -1);
      const nextRedo = [...redoStackRef.current.slice(-49), lastAction];
      historyStackRef.current = nextHistory;
      redoStackRef.current = nextRedo;
      setHistoryStack(nextHistory);
      setRedoStack(nextRedo);

      showActionToast({
        kind: 'undo',
        title: 'Action annulée',
        description: lastAction.description,
        canQuickRedo: true
      });
    } catch (err) {
      console.error('Failed to undo last action:', err);
      showActionToast({
        kind: 'error',
        title: 'Échec de l\'annulation',
        description: `Impossible d'annuler : ${lastAction.description}`
      });
    } finally {
      isUndoRedoBusyRef.current = false;
      setIsUndoRedoBusy(false);
    }
  }, [isAdminOrManager, applyHistoryAction, showActionToast]);

  // Redo last undone action
  const handleRedo = useCallback(async () => {
    if (!isAdminOrManager || isUndoRedoBusyRef.current) return;
    const currentRedo = redoStackRef.current;
    if (currentRedo.length === 0) return;

    const nextAction = currentRedo[currentRedo.length - 1];
    isUndoRedoBusyRef.current = true;
    setIsUndoRedoBusy(true);

    try {
      await applyHistoryAction(nextAction, 'redo');
      const nextRedo = currentRedo.slice(0, -1);
      const nextHistory = [...historyStackRef.current.slice(-49), nextAction];
      redoStackRef.current = nextRedo;
      historyStackRef.current = nextHistory;
      setRedoStack(nextRedo);
      setHistoryStack(nextHistory);

      showActionToast({
        kind: 'redo',
        title: 'Action rétablie',
        description: nextAction.description,
        canQuickUndo: true
      });
    } catch (err) {
      console.error('Failed to redo action:', err);
      showActionToast({
        kind: 'error',
        title: 'Échec du rétablissement',
        description: `Impossible de rétablir : ${nextAction.description}`
      });
    } finally {
      isUndoRedoBusyRef.current = false;
      setIsUndoRedoBusy(false);
    }
  }, [isAdminOrManager, applyHistoryAction, showActionToast]);

  // Global keyboard shortcuts for Undo (Ctrl+Z / Cmd+Z) and Redo (Ctrl+Y / Cmd+Shift+Z)
  useEffect(() => {
    if (!currentUser?.uid || currentUserProfile?.status !== 'approved' || !isAdminOrManager) {
      return;
    }

    function handleGlobalKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable
      ) {
        return;
      }

      if (!(e.ctrlKey || e.metaKey) || e.altKey) {
        return;
      }

      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        if (historyStackRef.current.length > 0) {
          e.preventDefault();
          handleUndo();
        }
      } else if ((key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey)) {
        if (redoStackRef.current.length > 0) {
          e.preventDefault();
          handleRedo();
        }
      }
    }

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [currentUser?.uid, currentUserProfile?.status, isAdminOrManager, handleUndo, handleRedo]);

  // Reorder agents & teams with Firestore sync & undo history
  const handleReorderAgents = useCallback(async (newAgents: Agent[]) => {
    if (currentUserProfile && !isAdminOrManager) {
      setImportNotification({
        type: 'error',
        title: 'Accès restreint (Lecture seule)',
        details: 'Vous ne disposez pas des droits nécessaires pour réorganiser les agents.'
      });
      return;
    }

    const previousAgents = agentsRef.current.map(a => ({ ...a }));

    // 1. Assign deterministic sequential order indices (0, 1, 2, ... N - 1)
    const orderedAgents = newAgents.map((ag, idx) => ({
      ...ag,
      order: idx
    }));

    // 2. Immediately update client-side state & record undo entry
    agentsRef.current = orderedAgents;
    setAgents(orderedAgents);
    pushHistory({
      type: 'agents_reorder',
      description: 'Réorganisation des agents / équipes',
      timestamp: Date.now(),
      previousAgents,
      newAgents: orderedAgents
    });

    // 3. Persist batch write to Firestore
    try {
      await saveAgentsToFirestore(orderedAgents);
      setIsFirestoreConnected(true);
    } catch (err) {
      console.warn('Firestore agents sync error:', err);
    }

    // 4. Also persist to Express backend
    try {
      await authedFetch('/api/agents/reorder', {
        method: 'POST',
        body: JSON.stringify({ agents: orderedAgents })
      });
    } catch (err) {
      console.warn('Backend agents reorder API error:', err);
    }
  }, [authedFetch, currentUserProfile, isAdminOrManager, pushHistory]);

  // Reset entire dataset to the imported API data with Firestore persistence
  const handleResetToApiDataset = useCallback(async () => {
    if (!window.confirm('Voulez-vous réinitialiser tout le jeu de données avec les agents et shifts de l\'API vers Firestore ?')) {
      return;
    }
    try {
      setIsLoading(true);
      const result = await resetAllDataToFirestore();
      agentsRef.current = result.agents;
      setAgents(result.agents);
      const dedupedShifts = deduplicateShifts(result.shifts);
      shiftsRef.current = dedupedShifts;
      setShifts(dedupedShifts);
      planningRef.current = result.planning;
      setPlanning(result.planning);
      historyStackRef.current = [];
      redoStackRef.current = [];
      setHistoryStack([]);
      setRedoStack([]);
      setIsFirestoreConnected(true);
      localStorage.setItem('cortex_planning_state', JSON.stringify(result.planning));
    } catch (err) {
      console.error('Failed to reset dataset:', err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  // ==========================================
  // AGENT CRUD HANDLERS
  // ==========================================
  const handleCreateAgent = useCallback(async (newAgent: Agent) => {
    if (currentUserProfile && !isAdminOrManager) {
      throw new Error('Droits insuffisants pour créer un agent.');
    }
    try {
      const agentWithOwner: Agent = {
        ...newAgent,
        ownerId: newAgent.ownerId || auth.currentUser?.uid || ''
      };

      // 1. Save to Firestore
      await createAgentInFirestore(agentWithOwner);

      // 2. Also inform Express server
      authedFetch('/api/agents', {
        method: 'POST',
        body: JSON.stringify(agentWithOwner)
      }).catch(() => {});

      // 3. Update local state & record undo entry
      const next = [...agentsRef.current, agentWithOwner];
      agentsRef.current = next;
      setAgents(next);

      pushHistory({
        type: 'agent_create',
        description: `Ajout de l'agent ${agentWithOwner.name}`,
        timestamp: Date.now(),
        agent: agentWithOwner
      });
    } catch (err) {
      console.error('Failed to create agent:', err);
      throw err;
    }
  }, [authedFetch, currentUserProfile, isAdminOrManager, pushHistory]);

  const handleUpdateAgent = useCallback(async (id: string, updates: Partial<Agent>) => {
    if (currentUserProfile && !isAdminOrManager) {
      throw new Error('Droits insuffisants pour modifier un agent.');
    }
    try {
      const existingAgent = agentsRef.current.find(a => a.id === id);
      const { id: _ignoredId, ...safeUpdates } = updates;

      // 1. Update in Firestore
      await updateAgentInFirestore(id, safeUpdates);

      // 2. Update Express server
      authedFetch(`/api/agents/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(safeUpdates)
      }).catch(() => {});

      // 3. Update local state & record undo entry
      const updatedAgent: Agent | null = existingAgent ? { ...existingAgent, ...safeUpdates } : null;
      const next = agentsRef.current.map(a => a.id === id ? { ...a, ...safeUpdates } : a);
      agentsRef.current = next;
      setAgents(next);

      if (existingAgent && updatedAgent) {
        pushHistory({
          type: 'agent_update',
          description: `Modification de l'agent ${updatedAgent.name}`,
          timestamp: Date.now(),
          agentId: id,
          previousAgent: { ...existingAgent },
          newAgent: { ...updatedAgent }
        });
      }
    } catch (err) {
      console.error('Failed to update agent:', err);
      throw err;
    }
  }, [authedFetch, currentUserProfile, isAdminOrManager, pushHistory]);

  const handleDeleteAgent = useCallback(async (id: string) => {
    if (currentUserProfile && !isAdminOrManager) {
      throw new Error('Droits insuffisants pour supprimer un agent.');
    }
    try {
      const deletedAgent = agentsRef.current.find(a => a.id === id);
      const previousPlanning = { ...planningRef.current };

      // 1. Delete from Firestore
      await deleteAgentFromFirestore(id);

      // 2. Delete from Express server
      authedFetch(`/api/agents/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      }).catch(() => {});

      // 3. Update local agents state
      const nextAgents = agentsRef.current.filter(a => a.id !== id);
      agentsRef.current = nextAgents;
      setAgents(nextAgents);

      // 4. Clean up planning entries for this agent
      const nextPlanning = { ...previousPlanning };
      let hasPlanningChanges = false;
      Object.keys(nextPlanning).forEach(k => {
        if (k.startsWith(`${id}_`)) {
          delete nextPlanning[k];
          hasPlanningChanges = true;
        }
      });

      if (hasPlanningChanges) {
        planningRef.current = nextPlanning;
        setPlanning(nextPlanning);
        persistPlanning(nextPlanning, true);
      }

      if (deletedAgent) {
        pushHistory({
          type: 'agent_delete',
          description: `Suppression de l'agent ${deletedAgent.name}`,
          timestamp: Date.now(),
          agent: { ...deletedAgent },
          previousPlanning,
          newPlanning: nextPlanning
        });
        showActionToast({
          kind: 'action',
          title: 'Agent supprimé',
          description: `${deletedAgent.name} a été supprimé.`,
          canQuickUndo: true
        });
      }
    } catch (err) {
      console.error('Failed to delete agent:', err);
      throw err;
    }
  }, [persistPlanning, authedFetch, currentUserProfile, isAdminOrManager, pushHistory, showActionToast]);

  // ==========================================
  // SHIFT CRUD HANDLERS
  // ==========================================
  const handleCreateShift = useCallback(async (newShift: Shift) => {
    if (currentUserProfile && !isAdminOrManager) {
      throw new Error('Droits insuffisants pour créer un shift.');
    }
    try {
      const shiftWithOwner: Shift = {
        ...newShift,
        ownerId: newShift.ownerId || auth.currentUser?.uid || ''
      };

      // 1. Save to Firestore
      await createShiftInFirestore(shiftWithOwner);

      // 2. Save to Express server
      authedFetch('/api/shifts', {
        method: 'POST',
        body: JSON.stringify(shiftWithOwner)
      }).catch(() => {});

      // 3. Update local state ensuring uniqueness & record undo entry
      const next = deduplicateShifts([...shiftsRef.current.filter(s => s.id !== shiftWithOwner.id), shiftWithOwner]);
      shiftsRef.current = next;
      setShifts(next);

      pushHistory({
        type: 'shift_create',
        description: `Création du shift ${shiftWithOwner.code}`,
        timestamp: Date.now(),
        shift: shiftWithOwner
      });
    } catch (err) {
      console.error('Failed to create shift:', err);
      throw err;
    }
  }, [authedFetch, currentUserProfile, isAdminOrManager, pushHistory]);

  const handleUpdateShift = useCallback(async (id: string, updates: Partial<Shift>) => {
    if (currentUserProfile && !isAdminOrManager) {
      throw new Error('Droits insuffisants pour modifier un shift.');
    }
    try {
      const existingShift = shiftsRef.current.find(s => s.id === id);
      const { id: _ignoredId, ...safeUpdates } = updates;

      // 1. Update in Firestore
      await updateShiftInFirestore(id, safeUpdates);

      // 2. Update Express server
      authedFetch(`/api/shifts/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(safeUpdates)
      }).catch(() => {});

      // 3. Update local state & record undo entry
      const updatedShift: Shift | null = existingShift ? { ...existingShift, ...safeUpdates } : null;
      const next = shiftsRef.current.map(s => s.id === id ? { ...s, ...safeUpdates } : s);
      shiftsRef.current = next;
      setShifts(next);

      if (existingShift && updatedShift) {
        const isVisibilityToggle =
          Object.keys(safeUpdates).length === 1 && 'hidden' in safeUpdates;
        const desc = isVisibilityToggle
          ? `${safeUpdates.hidden ? 'Masquage' : 'Affichage'} du shift ${updatedShift.code}`
          : `Modification du shift ${updatedShift.code}`;

        pushHistory({
          type: 'shift_update',
          description: desc,
          timestamp: Date.now(),
          shiftId: id,
          previousShift: { ...existingShift },
          newShift: { ...updatedShift }
        });
      }
    } catch (err) {
      console.error('Failed to update shift:', err);
      throw err;
    }
  }, [authedFetch, currentUserProfile, isAdminOrManager, pushHistory]);

  const handleDeleteShift = useCallback(async (id: string) => {
    if (currentUserProfile && !isAdminOrManager) {
      throw new Error('Droits insuffisants pour supprimer un shift.');
    }
    try {
      const deletedShift = shiftsRef.current.find(s => s.id === id);

      // 1. Delete from Firestore
      await deleteShiftFromFirestore(id);

      // 2. Delete from Express server
      authedFetch(`/api/shifts/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      }).catch(() => {});

      // 3. Update local state & record undo entry
      const next = shiftsRef.current.filter(s => s.id !== id);
      shiftsRef.current = next;
      setShifts(next);

      if (deletedShift) {
        pushHistory({
          type: 'shift_delete',
          description: `Suppression du shift ${deletedShift.code}`,
          timestamp: Date.now(),
          shift: { ...deletedShift }
        });
        showActionToast({
          kind: 'action',
          title: 'Shift supprimé',
          description: `Le shift ${deletedShift.code} a été supprimé.`,
          canQuickUndo: true
        });
      }
    } catch (err) {
      console.error('Failed to delete shift:', err);
      throw err;
    }
  }, [authedFetch, currentUserProfile, isAdminOrManager, pushHistory, showActionToast]);

  // Apply shift code to all currently selected cells
  const handleApplyShiftToSelection = useCallback((code: string) => {
    if (!selectionRange) return;

    const minR = Math.min(selectionRange.startRow, selectionRange.endRow);
    const maxR = Math.max(selectionRange.startRow, selectionRange.endRow);
    const minC = Math.min(selectionRange.startCol, selectionRange.endCol);
    const maxC = Math.max(selectionRange.startCol, selectionRange.endCol);

    const updates: Record<string, string> = {};
    for (let r = minR; r <= maxR; r++) {
      const agentId = visibleAgentIds[r] || agents[r]?.id;
      if (!agentId) continue;
      for (let c = minC; c <= maxC; c++) {
        const dStr = dateStrings[c];
        if (!dStr) continue;
        updates[`${agentId}_${dStr}`] = code;
      }
    }

    handleUpdatePlanning(updates, `Appliquer shift ${code} (${Object.keys(updates).length} cellules)`);
  }, [selectionRange, visibleAgentIds, agents, dateStrings, handleUpdatePlanning]);

  // Clear selection cells
  const handleClearSelection = useCallback(() => {
    if (!selectionRange) return;
    const minR = Math.min(selectionRange.startRow, selectionRange.endRow);
    const maxR = Math.max(selectionRange.startRow, selectionRange.endRow);
    const minC = Math.min(selectionRange.startCol, selectionRange.endCol);
    const maxC = Math.max(selectionRange.startCol, selectionRange.endCol);

    const updates: Record<string, string> = {};
    for (let r = minR; r <= maxR; r++) {
      const agentId = visibleAgentIds[r] || agents[r]?.id;
      if (!agentId) continue;
      for (let c = minC; c <= maxC; c++) {
        const dStr = dateStrings[c];
        if (!dStr) continue;
        updates[`${agentId}_${dStr}`] = '';
      }
    }

    handleUpdatePlanning(updates, 'Effacer sélection');
  }, [selectionRange, visibleAgentIds, agents, dateStrings, handleUpdatePlanning]);

  // Auto Generate cyclical 24/7 rotation pattern - Opens configuration modal
  const handleAutoGeneratePattern = useCallback(() => {
    setIsCycleModalOpen(true);
  }, []);

  // Apply cyclical rotation pattern to non-empty cells
  const handleApplyCycle = useCallback((updates: Record<string, string>, description: string) => {
    handleUpdatePlanning(updates, description);
    setImportNotification({
      type: 'success',
      title: 'Cycle de roulement généré',
      details: description
    });
    setTimeout(() => {
      setImportNotification(prev => prev?.type === 'success' ? null : prev);
    }, 6000);
  }, [handleUpdatePlanning]);

  // Jump to Today
  const handleJumpToday = useCallback(() => {
    setCenterDate(new Date());
  }, []);

  // Prev / Next Range
  const handlePrevRange = useCallback(() => {
    setCenterDate(prev => {
      const d = new Date(prev);
      d.setDate(d.getDate() - 7);
      return d;
    });
  }, []);

  const handleNextRange = useCallback(() => {
    setCenterDate(prev => {
      const d = new Date(prev);
      d.setDate(d.getDate() + 7);
      return d;
    });
  }, []);

  // Export to CSV
  const handleExportCSV = useCallback(() => {
    const headerRow = ['ID Agent', 'Nom Agent', 'Équipe', 'Station', ...dateStrings];
    const rows: string[][] = [headerRow];

    agents.forEach(agent => {
      const row = [
        agent.id,
        agent.name,
        agent.team,
        agent.station,
        ...dateStrings.map(dStr => planning[`${agent.id}_${dStr}`] || '')
      ];
      rows.push(row);
    });

    const csvContent = 'data:text/csv;charset=utf-8,\uFEFF' + 
      rows.map(e => e.map(val => `"${val.replace(/"/g, '""')}"`).join(';')).join('\n');

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `CORTEX_Planning_${formatToDateStr(centerDate)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }, [agents, dateStrings, planning, centerDate]);

  // Import from CSV
  const handleImportCSVFile = useCallback((file: File) => {
    if (!file) return;
    const reader = new FileReader();

    reader.onload = (e) => {
      try {
        const text = e.target?.result as string;
        if (!text) {
          setImportNotification({
            type: 'error',
            title: 'Fichier vide',
            details: 'Le fichier sélectionné ne contient aucun texte.'
          });
          return;
        }

        const result = processPlanningCSV(text, agents, shifts);

        if (result.cellsCount === 0) {
          setImportNotification({
            type: 'error',
            title: 'Échec de l\'importation CSV',
            details: result.warnings[0] || 'Aucune cellule valide n\'a pu être extraite du fichier CSV.',
            warnings: result.warnings
          });
          return;
        }

        // Apply imported updates
        handleUpdatePlanning(
          result.updates, 
          `Importation CSV (${result.cellsCount} cellules, ${result.agentsMatchedCount} agents)`
        );

        // If imported dates are outside current view, center on imported start date
        if (result.dateRange && result.dateRange.start) {
          try {
            const importStart = parseDateStr(result.dateRange.start);
            if (!isNaN(importStart.getTime())) {
              setCenterDate(importStart);
            }
          } catch {
            // ignore date parsing edge cases
          }
        }

        const cleanedDetails = result.cleanedCodesCount > 0 
          ? ` (${result.cleanedCodesCount} code(s) avec espaces normalisés, ex: "S1 h" → "S1h")`
          : '';

        setImportNotification({
          type: 'success',
          title: 'Importation réussie',
          details: `${result.cellsCount} affectations importées pour ${result.agentsMatchedCount} agent(s).${cleanedDetails}${result.dateRange ? ` Période: ${result.dateRange.start} au ${result.dateRange.end}` : ''}`,
          warnings: result.warnings.length > 0 ? result.warnings : undefined
        });

        // Auto-dismiss after 6 seconds
        setTimeout(() => {
          setImportNotification(prev => prev?.type === 'success' ? null : prev);
        }, 6000);
      } catch (err) {
        console.error('CSV parse error:', err);
        setImportNotification({
          type: 'error',
          title: 'Erreur de lecture',
          details: 'Une erreur est survenue lors de l\'analyse du fichier CSV.'
        });
      }
    };

    reader.onerror = () => {
      setImportNotification({
        type: 'error',
        title: 'Erreur de fichier',
        details: 'Impossible de lire le fichier sélectionné.'
      });
    };

    reader.readAsText(file, 'UTF-8');
  }, [agents, shifts, handleUpdatePlanning]);

  // Pending target swap requests for current user (where current user is targetAgent)
  const pendingTargetRequests = useMemo(() => {
    if (!currentUserProfile && !currentUser) return [];
    const email = (currentUserProfile?.email || currentUser?.email || '').toLowerCase().trim();
    const displayName = (currentUserProfile?.displayName || currentUser?.displayName || '').toLowerCase().trim();
    const agentId = currentUserProfile?.agentId;

    return swapRequests.filter((req) => {
      if (req.status !== 'pending_target') return false;
      if (agentId && req.targetAgentId === agentId) return true;
      if (email && req.targetEmail?.toLowerCase().trim() === email) return true;
      if (displayName && req.targetAgentName?.toLowerCase().trim() === displayName) return true;
      return false;
    });
  }, [swapRequests, currentUserProfile, currentUser]);

  // Pending manager requests (where request status is pending_manager)
  const pendingManagerRequests = useMemo(() => {
    return swapRequests.filter((req) => req.status === 'pending_manager');
  }, [swapRequests]);

  // Current active swap highlight on grid (e.g. for target agent receiving a request, highlight requested dates)
  const activeSwapHighlight = useMemo(() => {
    if (pendingTargetRequests.length > 0) {
      const topReq = pendingTargetRequests[0];
      return {
        dates: topReq.dates,
        agentIds: [topReq.targetAgentId, topReq.requesterAgentId]
      };
    }
    if (isSwapRequestModalOpen && swapModalSelectedDates.length > 0) {
      return {
        dates: swapModalSelectedDates,
        agentIds: [swapModalTargetAgent?.id || '', currentUserProfile?.agentId || ''].filter(Boolean)
      };
    }
    return null;
  }, [pendingTargetRequests, isSwapRequestModalOpen, swapModalSelectedDates, swapModalTargetAgent, currentUserProfile]);

  // Handler to open Shift Swap Request Modal
  const handleOpenSwapModal = useCallback((targetAgent?: Agent, selectedDateStrings?: string[]) => {
    if (targetAgent && selectedDateStrings && selectedDateStrings.length > 0) {
      setSwapModalTargetAgent(targetAgent);
      setSwapModalSelectedDates(selectedDateStrings);
    } else if (selectionRange) {
      const minCol = Math.min(selectionRange.startCol, selectionRange.endCol);
      const maxCol = Math.max(selectionRange.startCol, selectionRange.endCol);
      const selDates = dates.slice(minCol, maxCol + 1).map(d => d.dateStr);

      const minRow = Math.min(selectionRange.startRow, selectionRange.endRow);
      const candidateAgent = agents[minRow] || agents[0];
      setSwapModalTargetAgent(candidateAgent);
      setSwapModalSelectedDates(selDates);
    } else {
      setSwapModalTargetAgent(null);
      setSwapModalSelectedDates([formatToDateStr(centerDate)]);
    }
    setIsSwapRequestModalOpen(true);
  }, [selectionRange, dates, agents, centerDate]);

  // Loading Screen while checking Authentication status or syncing profile
  if (isAuthChecking || (currentUser && !currentUserProfile)) {
    return (
      <div className="min-h-screen w-full bg-slate-950 flex flex-col items-center justify-center text-slate-100 selection:bg-blue-600">
        <div className="relative flex flex-col items-center gap-4">
          <div className="w-14 h-14 rounded-2xl bg-gradient-to-tr from-blue-600 to-indigo-600 flex items-center justify-center shadow-xl shadow-blue-500/20 border border-blue-400/30 animate-pulse">
            <span className="font-bold text-xl font-mono text-white">C</span>
          </div>
          <div className="flex items-center gap-2">
            <div className="w-4 h-4 border-2 border-blue-500/30 border-t-blue-400 rounded-full animate-spin" />
            <span className="text-xs text-slate-400 font-medium">Vérification des autorisations & permissions...</span>
          </div>
        </div>
      </div>
    );
  }

  // Not logged in -> Show Login Page
  if (!currentUser) {
    return <LoginPage onLoginSuccess={handleLoginSuccess} />;
  }

  // Logged in but access is pending or rejected -> Show Pending Approval Screen
  if (currentUserProfile && currentUserProfile.status !== 'approved') {
    return (
      <PendingApprovalView
        currentUser={currentUserProfile}
        onLogout={handleLogout}
        onRefresh={() => {
          syncUserProfileAndCheckAccess(currentUser).then((p) => setCurrentUserProfile(p));
        }}
      />
    );
  }

  return (
    <div id="cortex-app-root" className="flex flex-col h-screen w-screen bg-slate-950 text-slate-100 overflow-hidden font-sans">
      {/* 1. TOP HEADER */}
      <Header
        currentCenterDate={centerDate}
        onSelectDate={(date) => setCenterDate(date)}
        onJumpToday={handleJumpToday}
        onPrevRange={handlePrevRange}
        onNextRange={handleNextRange}
        canUndo={isAdminOrManager && historyStack.length > 0 && !isUndoRedoBusy}
        canRedo={isAdminOrManager && redoStack.length > 0 && !isUndoRedoBusy}
        undoCount={historyStack.length}
        redoCount={redoStack.length}
        lastUndoDescription={historyStack[historyStack.length - 1]?.description}
        lastRedoDescription={redoStack[redoStack.length - 1]?.description}
        historyStack={historyStack}
        isUndoRedoBusy={isUndoRedoBusy}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onAutoGeneratePattern={handleAutoGeneratePattern}
        onExportCSV={handleExportCSV}
        onImportCSVFile={handleImportCSVFile}
        isFirestoreConnected={isFirestoreConnected}
        totalAgentsCount={agents.length}
        isLegendOpen={isLegendOpen}
        onToggleLegend={() => setIsLegendOpen(!isLegendOpen)}
        onOpenAgentManager={() => setIsAgentManagerOpen(true)}
        onOpenExtractorModal={() => {
          setExtractorTargetDate(centerDate);
          setIsExtractorOpen(true);
        }}
        onOpenAccessModal={() => setIsAccessModalOpen(true)}
        pendingRequestsCount={pendingRequestsCount}
        onOpenSwapRequestModal={() => handleOpenSwapModal()}
        onOpenSwapManagerModal={() => setIsSwapManagerModalOpen(true)}
        onOpenSwapHistoryModal={() => setIsSwapHistoryModalOpen(true)}
        onOpenGoogleCalendarModal={() => setIsGoogleCalendarModalOpen(true)}
        pendingManagerSwapsCount={pendingManagerRequests.length}
        currentUser={currentUserProfile || currentUser}
        onLogout={handleLogout}
      />

      {/* Target Agent Top Notification Banner (Never overlapping calendar dates) */}
      <ShiftSwapTargetPrompt
        pendingRequests={pendingTargetRequests}
        currentUser={currentUserProfile || currentUser}
      />

      {/* Requester Advisor Real-time Notifications & Alerts */}
      <ShiftSwapAdvisorToasts
        requests={swapRequests}
        currentUser={currentUserProfile || currentUser}
      />

      {/* Import Status Floating Notification */}
      {importNotification && (
        <div
          id="csv-import-notification-banner"
          className={`
            fixed top-16 right-6 z-50 max-w-md p-4 rounded-xl shadow-2xl border backdrop-blur-md transition-all animate-in fade-in slide-in-from-top-2
            ${importNotification.type === 'success'
              ? 'bg-slate-900/95 border-emerald-500/60 text-emerald-100'
              : 'bg-slate-900/95 border-rose-500/60 text-rose-100'}
          `}
        >
          <div className="flex items-start gap-3">
            {importNotification.type === 'success' ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-400 flex-shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-5 h-5 text-rose-400 flex-shrink-0 mt-0.5" />
            )}
            <div className="flex-1 text-xs">
              <h4 className="font-bold text-sm text-white mb-0.5">
                {importNotification.title}
              </h4>
              <p className="text-slate-300 leading-relaxed">
                {importNotification.details}
              </p>
              {importNotification.warnings && importNotification.warnings.length > 0 && (
                <div className="mt-2 pt-2 border-t border-slate-800 text-[11px] text-amber-300 space-y-0.5">
                  {importNotification.warnings.map((w, idx) => (
                    <div key={idx}>• {w}</div>
                  ))}
                </div>
              )}
              {importNotification.type === 'success' && isAdminOrManager && historyStack.length > 0 && (
                <div className="mt-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setImportNotification(null);
                      handleUndo();
                    }}
                    disabled={isUndoRedoBusy}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-blue-600 text-slate-200 hover:text-white border border-slate-700 hover:border-blue-500 text-[11px] font-semibold transition-colors disabled:opacity-50"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                    <span>Annuler cette action</span>
                  </button>
                </div>
              )}
            </div>
            <button
              onClick={() => setImportNotification(null)}
              className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Undo / Redo Action Feedback Toast */}
      {actionToast && (
        <div
          id="undo-redo-action-toast"
          role="status"
          aria-live="polite"
          className={`
            fixed bottom-16 right-6 z-50 max-w-sm px-3.5 py-2.5 rounded-xl shadow-2xl border backdrop-blur-md flex items-center gap-3 transition-all animate-in fade-in slide-in-from-bottom-2
            ${actionToast.kind === 'error'
              ? 'bg-slate-900/95 border-rose-500/60 text-rose-100'
              : actionToast.kind === 'undo'
                ? 'bg-slate-900/95 border-amber-500/50 text-slate-100'
                : 'bg-slate-900/95 border-blue-500/50 text-slate-100'}
          `}
        >
          <div className={`p-1.5 rounded-lg flex-shrink-0 ${
            actionToast.kind === 'error'
              ? 'bg-rose-500/15 text-rose-400'
              : actionToast.kind === 'undo'
                ? 'bg-amber-500/15 text-amber-400'
                : actionToast.kind === 'redo'
                  ? 'bg-blue-500/15 text-blue-400'
                  : 'bg-emerald-500/15 text-emerald-400'
          }`}>
            {actionToast.kind === 'error' ? (
              <AlertTriangle className="w-4 h-4" />
            ) : actionToast.kind === 'redo' ? (
              <Redo2 className="w-4 h-4" />
            ) : (
              <Undo2 className="w-4 h-4" />
            )}
          </div>
          <div className="flex-1 min-w-0 text-xs">
            <div className="font-bold text-white leading-tight">{actionToast.title}</div>
            <div className="text-[11px] text-slate-300 truncate mt-0.5" title={actionToast.description}>
              {actionToast.description}
            </div>
          </div>
          {actionToast.canQuickUndo && isAdminOrManager && historyStack.length > 0 && (
            <button
              type="button"
              id="toast-quick-undo-btn"
              onClick={handleUndo}
              disabled={isUndoRedoBusy}
              className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold transition-colors flex-shrink-0 disabled:opacity-50"
            >
              Annuler
            </button>
          )}
          {actionToast.canQuickRedo && isAdminOrManager && redoStack.length > 0 && (
            <button
              type="button"
              id="toast-quick-redo-btn"
              onClick={handleRedo}
              disabled={isUndoRedoBusy}
              className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-blue-300 hover:text-white border border-slate-700 text-[11px] font-semibold transition-colors flex-shrink-0 disabled:opacity-50"
            >
              Rétablir
            </button>
          )}
          <button
            type="button"
            onClick={() => setActionToast(null)}
            className="p-1 text-slate-400 hover:text-white rounded-md hover:bg-slate-800 transition-colors flex-shrink-0"
            aria-label="Fermer la notification"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 2. MAIN BODY (Grid + Interactive Sidebar) */}
      <div className="flex flex-1 overflow-hidden relative">
        {/* Central Spreadsheet Grid */}
        <PlanningGrid
          agents={agents}
          shifts={shifts}
          dates={dates}
          monthGroups={monthGroups}
          planning={planning}
          onUpdatePlanning={handleUpdatePlanning}
          onReorderAgents={handleReorderAgents}
          canUndo={isAdminOrManager && historyStack.length > 0 && !isUndoRedoBusy}
          lastUndoDescription={historyStack[historyStack.length - 1]?.description}
          onUndo={handleUndo}
          activeStampShift={activeStampShift}
          onSelectStampShift={setActiveStampShift}
          selectionRange={selectionRange}
          onSelectionChange={setSelectionRange}
          onVisibleAgentIdsChange={setVisibleAgentIds}
          swapHighlight={activeSwapHighlight}
          onRequestShiftSwap={(targetAgent, selectedDates) => handleOpenSwapModal(targetAgent, selectedDates)}
          onOpenDateExtractor={(date) => {
            setExtractorTargetDate(date);
            setIsExtractorOpen(true);
          }}
        />

        {/* Right Sidebar: Shift Legend with Shift CRUD */}
        <ShiftLegendSidebar
          shifts={shifts}
          activeStampShift={activeStampShift}
          onSelectStampShift={setActiveStampShift}
          onApplyShiftToSelection={handleApplyShiftToSelection}
          hasActiveSelection={selectionRange !== null}
          planning={planning}
          isOpen={isLegendOpen}
          onToggleOpen={() => setIsLegendOpen(!isLegendOpen)}
          onCreateShift={handleCreateShift}
          onUpdateShift={handleUpdateShift}
          onDeleteShift={handleDeleteShift}
          activeSeasonFilter={activeSeasonFilter}
          onChangeSeasonFilter={setActiveSeasonFilter}
          isAdminOrManager={currentUserProfile?.role === 'admin' || currentUserProfile?.role === 'manager'}
        />
      </div>

      {/* 3. BOTTOM STATS & COVERAGE BAR */}
      <StatsBar
        agents={agents}
        shifts={shifts}
        dates={dates}
        planning={planning}
        isExpanded={isStatsExpanded}
        onToggleExpand={() => setIsStatsExpanded(!isStatsExpanded)}
      />

      {/* 4. AGENTS MANAGER MODAL (Full Agent CRUD) */}
      {isAgentManagerOpen && (
        <AgentManagerModal
          isOpen={isAgentManagerOpen}
          onClose={() => setIsAgentManagerOpen(false)}
          agents={agents}
          onCreateAgent={handleCreateAgent}
          onUpdateAgent={handleUpdateAgent}
          onDeleteAgent={handleDeleteAgent}
          onReorderAgents={handleReorderAgents}
        />
      )}

      {/* 5. DATE SHIFTS EXTRACTOR & API TESTER MODAL */}
      {isExtractorOpen && (
        <DateShiftExtractorModal
          isOpen={isExtractorOpen}
          onClose={() => setIsExtractorOpen(false)}
          selectedDate={extractorTargetDate}
          agents={agents}
          shifts={shifts}
          planning={planning}
        />
      )}

      {/* 6. DATABASE ACCESS PERMISSIONS & AUTO-APPROVAL MODAL */}
      {isAccessModalOpen && currentUserProfile && (
        <DatabaseAccessModal
          isOpen={isAccessModalOpen}
          onClose={() => setIsAccessModalOpen(false)}
          currentUser={currentUserProfile}
          agents={agents}
        />
      )}

      {/* 7. SHIFT SWAP REQUEST MODAL (Requester Interface) */}
      {isSwapRequestModalOpen && (
        <ShiftSwapRequestModal
          isOpen={isSwapRequestModalOpen}
          onClose={() => setIsSwapRequestModalOpen(false)}
          agents={agents}
          shifts={shifts}
          planning={planning}
          dates={dates}
          currentUser={currentUserProfile || currentUser}
          initialTargetAgent={swapModalTargetAgent}
          initialDates={swapModalSelectedDates}
        />
      )}

      {/* 8. SHIFT SWAP MANAGER APPROVAL MODAL */}
      {isSwapManagerModalOpen && (
        <ShiftSwapManagerModal
          isOpen={isSwapManagerModalOpen}
          onClose={() => setIsSwapManagerModalOpen(false)}
          requests={pendingManagerRequests}
          pendingManagerRequests={pendingManagerRequests}
          planning={planning}
          currentUser={currentUserProfile || currentUser}
          onManagerApprovedSwap={(appliedUpdates, actionDesc) => {
            handleUpdatePlanning(appliedUpdates, actionDesc);
          }}
        />
      )}

      {/* 9. SHIFT SWAP HISTORY & STATUS TRACKING MODAL */}
      {isSwapHistoryModalOpen && (
        <ShiftSwapHistoryModal
          isOpen={isSwapHistoryModalOpen}
          onClose={() => setIsSwapHistoryModalOpen(false)}
          requests={swapRequests}
          currentUser={currentUserProfile || currentUser}
          agents={agents}
          isAdminOrManager={Boolean(currentUserProfile && ['admin', 'superadmin', 'manager'].includes(currentUserProfile.role))}
        />
      )}

      {/* 10. CYCLE GENERATION MODAL */}
      {isCycleModalOpen && (
        <CycleGenerationModal
          isOpen={isCycleModalOpen}
          onClose={() => setIsCycleModalOpen(false)}
          agents={agents}
          shifts={shifts}
          planning={planning}
          visibleDateStrings={dateStrings}
          onApplyCycle={handleApplyCycle}
        />
      )}

      {/* 11. GOOGLE CALENDAR PERSONAL PLANNING IMPORT MODAL */}
      {isGoogleCalendarModalOpen && (
        <GoogleCalendarImportModal
          isOpen={isGoogleCalendarModalOpen}
          onClose={() => setIsGoogleCalendarModalOpen(false)}
          currentUser={currentUserProfile || currentUser}
          agents={agents}
          shifts={shifts}
          planning={planning}
          visibleDateStrings={dateStrings}
          onImportComplete={({ calendarName, created, updated, skipped, failed }) => {
            showActionToast({
              kind: failed > 0 ? 'error' : 'action',
              title: failed > 0 ? 'Import Google Calendar partiel' : 'Google Calendar synchronisé',
              description: `${calendarName} : ${created} créé(s), ${updated} mis à jour, ${skipped} déjà à jour${failed > 0 ? `, ${failed} erreur(s)` : ''}.`
            });
          }}
        />
      )}
    </div>
  );
}
