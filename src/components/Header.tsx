import React, { useRef, useState, useEffect } from 'react';
import { DatePickerPopover } from './DatePickerPopover';
import { HistoryAction, ShiftSeason, UserRole } from '../types';
import { 
  Undo2, 
  Redo2, 
  Sparkles, 
  Download, 
  Upload, 
  CalendarDays, 
  ChevronLeft, 
  ChevronRight, 
  ChevronDown,
  Layers, 
  Activity, 
  Database,
  Users,
  Code2,
  LogOut,
  ShieldCheck,
  User as UserIcon,
  ArrowLeftRight,
  History,
  CalendarPlus
} from 'lucide-react';

interface HeaderProps {
  currentCenterDate: Date;
  onSelectDate: (date: Date) => void;
  onJumpToday: () => void;
  onPrevRange: () => void;
  onNextRange: () => void;
  canUndo: boolean;
  canRedo: boolean;
  undoCount?: number;
  redoCount?: number;
  lastUndoDescription?: string;
  lastRedoDescription?: string;
  historyStack?: HistoryAction[];
  isUndoRedoBusy?: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onAutoGeneratePattern: () => void;
  onExportCSV: () => void;
  onImportCSVFile: (file: File) => void;
  isBackendConnected?: boolean;
  isFirestoreConnected: boolean;
  totalAgentsCount: number;
  totalShiftsAssigned?: number;
  isLegendOpen: boolean;
  onToggleLegend: () => void;
  onOpenAgentManager: () => void;
  onOpenExtractorModal?: () => void;
  onOpenAccessModal?: () => void;
  onOpenSwapRequestModal?: () => void;
  onOpenSwapManagerModal?: () => void;
  onOpenSwapHistoryModal?: () => void;
  onOpenGoogleCalendarModal?: () => void;
  pendingRequestsCount?: number;
  pendingManagerSwapsCount?: number;
  currentUser?: {
    uid?: string;
    email?: string | null;
    displayName?: string | null;
    photoURL?: string | null;
    role?: UserRole;
    agentId?: string;
    agentName?: string;
  } | null;
  onLogout?: () => void;
  viewRangeDays?: number;
  onChangeViewRangeDays?: (days: number) => void;
  activeSeasonFilter?: ShiftSeason;
  onChangeSeasonFilter?: (season: ShiftSeason) => void;
  onClearSelection?: () => void;
  hasSelection?: boolean;
  onResetDataset?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  currentCenterDate,
  onSelectDate,
  onJumpToday,
  onPrevRange,
  onNextRange,
  canUndo,
  canRedo,
  undoCount = 0,
  redoCount = 0,
  lastUndoDescription,
  lastRedoDescription,
  historyStack = [],
  isUndoRedoBusy = false,
  onUndo,
  onRedo,
  onAutoGeneratePattern,
  onExportCSV,
  onImportCSVFile,
  isFirestoreConnected,
  totalAgentsCount,
  isLegendOpen,
  onToggleLegend,
  onOpenAgentManager,
  onOpenExtractorModal,
  onOpenAccessModal,
  onOpenSwapRequestModal,
  onOpenSwapManagerModal,
  onOpenSwapHistoryModal,
  onOpenGoogleCalendarModal,
  pendingRequestsCount = 0,
  pendingManagerSwapsCount = 0,
  currentUser,
  onLogout
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const historyMenuRef = useRef<HTMLDivElement>(null);
  const [isHistoryMenuOpen, setIsHistoryMenuOpen] = useState(false);

  // Admin / Manager permission check (hide management tools for viewers)
  const isAdminOrManager = currentUser?.role === 'admin' || currentUser?.role === 'manager';

  useEffect(() => {
    if (!isHistoryMenuOpen) return;
    function handleClickOutside(e: MouseEvent) {
      if (historyMenuRef.current && !historyMenuRef.current.contains(e.target as Node)) {
        setIsHistoryMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isHistoryMenuOpen]);

  const handleImportClick = () => {
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onImportCSVFile(file);
    }
  };

  return (
    <header
      id="cortex-app-header"
      className="bg-slate-900/95 border-b border-slate-800 text-slate-100 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 flex-shrink-0 z-40 select-none shadow-md"
    >
      {/* Hidden File Input for CSV Import */}
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleFileChange}
        accept=".csv,text/csv,text/plain"
        className="hidden"
        id="cortex-csv-file-input"
      />

      {/* Brand & App Title */}
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center shadow-lg shadow-blue-500/30 ring-1 ring-blue-400/40">
            <Activity className="w-5 h-5 text-white" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-extrabold tracking-tight bg-gradient-to-r from-white via-slate-100 to-blue-200 bg-clip-text text-transparent">
                CORTEX Planning
              </h1>
              <span className="text-[10px] uppercase font-mono-code font-bold tracking-wider px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-400 border border-blue-500/30">
                OPS
              </span>
            </div>
            <p className="text-[11px] text-slate-400 font-medium">
              Planning & gestion des effectifs
            </p>
          </div>
        </div>

        {/* Firestore Persistence Live Badge */}
        <div className="hidden xl:flex items-center gap-1.5 pl-3 border-l border-slate-800 text-xs">
          <span className="relative flex h-2 w-2">
            <span className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${isFirestoreConnected ? 'bg-emerald-400' : 'bg-amber-400'}`}></span>
            <span className={`relative inline-flex rounded-full h-2 w-2 ${isFirestoreConnected ? 'bg-emerald-500' : 'bg-amber-500'}`}></span>
          </span>
          <span className="text-[11px] text-slate-400 flex items-center gap-1">
            <Database className="w-3.5 h-3.5 text-blue-400" />
            <span className="text-slate-300 font-medium">
              {isFirestoreConnected ? 'Database Active' : 'Firestore Synchro...'}
            </span>
          </span>
        </div>
      </div>

      {/* Center: Date Picker, Aujourd'hui & Navigation */}
      <div className="flex items-center gap-2">
        <button
          id="today-nav-btn"
          onClick={onJumpToday}
          className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-semibold shadow-sm transition-all active:scale-95 hover:shadow-blue-500/25"
        >
          <CalendarDays className="w-3.5 h-3.5" />
          <span>Aujourd'hui</span>
        </button>

        <div className="flex items-center bg-slate-950/60 border border-slate-800 rounded-lg p-0.5">
          <button
            id="prev-week-btn"
            onClick={onPrevRange}
            title="Reculer de 7 jours"
            className="p-1 hover:bg-slate-800 text-slate-400 hover:text-white rounded-md transition-colors"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          {/* Date Picker Popover */}
          <DatePickerPopover
            currentDate={currentCenterDate}
            onSelectDate={onSelectDate}
          />

          <button
            id="next-week-btn"
            onClick={onNextRange}
            title="Avancer de 7 jours"
            className="p-1 hover:bg-slate-800 text-slate-400 hover:text-white rounded-md transition-colors"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Right: Actions & Tools */}
      <div className="flex items-center gap-2">
        {/* Undo / Redo (Managers & Admins only) */}
        {isAdminOrManager && (
          <div ref={historyMenuRef} className="relative flex items-center bg-slate-950/60 border border-slate-800 rounded-lg p-0.5">
            <button
              id="undo-action-btn"
              onClick={onUndo}
              disabled={!canUndo}
              title={
                lastUndoDescription
                  ? `Annuler : ${lastUndoDescription} (Ctrl+Z)`
                  : 'Aucune action à annuler (Ctrl+Z)'
              }
              className={`flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-medium transition-colors ${
                canUndo
                  ? 'text-amber-200 hover:text-white hover:bg-slate-800 active:scale-95'
                  : 'text-slate-500 opacity-45 cursor-not-allowed'
              }`}
            >
              <Undo2 className={`w-3.5 h-3.5 ${isUndoRedoBusy ? 'animate-spin' : ''}`} />
              <span className="hidden lg:inline">Annuler</span>
              {undoCount > 0 && (
                <span className="text-[10px] px-1 py-0.2 bg-amber-500/20 text-amber-300 border border-amber-500/30 rounded font-mono-code">
                  {undoCount}
                </span>
              )}
            </button>

            <button
              id="redo-action-btn"
              onClick={onRedo}
              disabled={!canRedo}
              title={
                lastRedoDescription
                  ? `Rétablir : ${lastRedoDescription} (Ctrl+Y)`
                  : 'Aucune action à rétablir (Ctrl+Y)'
              }
              className="p-1.5 hover:bg-slate-800 text-slate-300 hover:text-white disabled:opacity-40 disabled:hover:bg-transparent rounded-md transition-colors"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>

            {historyStack.length > 0 && (
              <button
                id="undo-history-dropdown-btn"
                type="button"
                onClick={() => setIsHistoryMenuOpen(prev => !prev)}
                title="Voir les dernières actions annulables"
                className="p-1 hover:bg-slate-800 text-slate-400 hover:text-slate-200 rounded-md transition-colors border-l border-slate-800/80 ml-0.5"
              >
                <ChevronDown className={`w-3 h-3 transition-transform ${isHistoryMenuOpen ? 'rotate-180' : ''}`} />
              </button>
            )}

            {isHistoryMenuOpen && historyStack.length > 0 && (
              <div
                id="undo-history-popover"
                className="absolute right-0 top-full mt-2 w-80 bg-slate-900/98 backdrop-blur-md border border-slate-700/90 rounded-xl shadow-2xl p-2 z-50 text-xs"
              >
                <div className="flex items-center justify-between px-2 py-1.5 border-b border-slate-800 mb-1.5">
                  <span className="font-bold text-slate-200 flex items-center gap-1.5">
                    <Undo2 className="w-3.5 h-3.5 text-amber-400" />
                    <span>Historique ({historyStack.length})</span>
                  </span>
                  <kbd className="text-[10px] font-mono-code text-slate-400 bg-slate-950 px-1.5 py-0.5 rounded border border-slate-800">
                    Ctrl+Z
                  </kbd>
                </div>

                <div className="max-h-56 overflow-y-auto space-y-1">
                  {[...historyStack].reverse().slice(0, 10).map((item, idx) => {
                    const isLatest = idx === 0;
                    const timeLabel = new Date(item.timestamp).toLocaleTimeString('fr-FR', {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit'
                    });
                    return (
                      <div
                        key={`${item.timestamp}_${idx}`}
                        className={`px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 ${
                          isLatest
                            ? 'bg-amber-950/40 border border-amber-500/40 text-amber-100'
                            : 'bg-slate-950/50 border border-slate-800/70 text-slate-400'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className={`truncate font-medium ${isLatest ? 'text-white' : 'text-slate-300'}`}>
                            {item.description}
                          </div>
                          <div className="text-[10px] text-slate-500 font-mono-code">
                            {isLatest ? 'Dernière action · ' : ''}{timeLabel}
                          </div>
                        </div>
                        {isLatest && (
                          <button
                            type="button"
                            onClick={() => {
                              onUndo();
                              setIsHistoryMenuOpen(false);
                            }}
                            disabled={!canUndo}
                            className="px-2 py-1 rounded-md bg-amber-600 hover:bg-amber-500 text-white font-semibold text-[10px] transition-colors flex-shrink-0 disabled:opacity-50"
                          >
                            Annuler
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                {redoCount > 0 && (
                  <div className="mt-2 pt-1.5 border-t border-slate-800 flex items-center justify-between px-1 text-[11px] text-slate-400">
                    <span>{redoCount} action(s) à rétablir</span>
                    <button
                      type="button"
                      onClick={() => {
                        onRedo();
                        setIsHistoryMenuOpen(false);
                      }}
                      disabled={!canRedo}
                      className="text-blue-400 hover:text-blue-300 font-semibold disabled:opacity-40"
                    >
                      Rétablir (Ctrl+Y)
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Auto Fill Cyclic Rotation */}
        {isAdminOrManager && (
          <button
            id="auto-fill-rotations-btn"
            onClick={onAutoGeneratePattern}
            title="Générer un cycle de roulement automatique 24/7"
            className="flex items-center gap-1.5 px-2.5 py-1.5 bg-indigo-950/50 hover:bg-indigo-900/60 border border-indigo-700/60 text-indigo-200 hover:text-white rounded-lg text-xs font-medium transition-colors"
          >
            <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
            <span className="hidden md:inline">Cycle 24/7</span>
          </button>
        )}

        {/* Import CSV */}
        {isAdminOrManager && (
          <button
            id="import-csv-btn"
            onClick={handleImportClick}
            title="Importer un planning depuis un fichier CSV"
            className="flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-blue-300 hover:text-white rounded-lg text-xs font-medium transition-colors"
          >
            <Upload className="w-3.5 h-3.5 text-blue-400" />
            <span>Importer</span>
          </button>
        )}

        {/* Export CSV */}
        {isAdminOrManager && (
          <button
            id="export-csv-btn"
            onClick={onExportCSV}
            title="Exporter le planning au format CSV"
            className="flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 hover:text-white rounded-lg text-xs font-medium transition-colors"
          >
            <Download className="w-3.5 h-3.5 text-emerald-400" />
            <span className="hidden sm:inline">Exporter</span>
          </button>
        )}

        {/* API & Shifts Extractor Button */}
        {isAdminOrManager && onOpenExtractorModal && (
          <button
            id="header-open-api-extractor-btn"
            onClick={onOpenExtractorModal}
            title="Extraire les shifts par date via REST API / JSON / CSV"
            className="flex items-center gap-1.5 px-2.5 py-1.5 bg-blue-950/60 hover:bg-blue-900/70 text-blue-300 hover:text-white border border-blue-700/60 rounded-lg text-xs font-semibold shadow-sm transition-all hover:shadow-blue-500/20 active:scale-95"
          >
            <Code2 className="w-3.5 h-3.5 text-blue-400" />
            <span className="hidden sm:inline">API & Extraction</span>
          </button>
        )}

        {/* Database Access Permissions & Auto-Approval Button (Admin only) */}
        {currentUser?.role === 'admin' && onOpenAccessModal && (
          <button
            id="header-open-access-modal-btn"
            onClick={onOpenAccessModal}
            title="Gérer les permissions de la base de données et l'auto-approbation"
            className="flex items-center gap-1.5 px-2.5 py-1.5 bg-emerald-950/50 hover:bg-emerald-900/60 text-emerald-300 hover:text-white border border-emerald-700/60 rounded-lg text-xs font-semibold shadow-sm transition-all hover:shadow-emerald-500/20 active:scale-95 relative"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            <span className="hidden md:inline">Accès & Rôles</span>
            {pendingRequestsCount > 0 && (
              <span className="px-1.5 py-0.2 bg-amber-500 text-slate-950 rounded-full text-[10px] font-black animate-pulse">
                {pendingRequestsCount}
              </span>
            )}
          </button>
        )}

        {/* Manage Agents & Teams Panel */}
        {isAdminOrManager && (
          <button
            id="header-open-agent-manager-btn"
            onClick={onOpenAgentManager}
            title="Gérer les effectifs et équipes"
            className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-lg text-xs font-semibold transition-colors"
          >
            <Users className="w-3.5 h-3.5 text-blue-400" />
            <span className="hidden md:inline">Agents</span>
            <span className="text-[10px] px-1.5 py-0.2 bg-blue-500/20 text-blue-300 rounded-full font-mono-code">
              {totalAgentsCount}
            </span>
          </button>
        )}

        {/* Google Calendar Personal Planning Import (For all connected roles) */}
        {onOpenGoogleCalendarModal && (
          <button
            id="header-google-calendar-btn"
            onClick={onOpenGoogleCalendarModal}
            title="Importer mon planning personnel dans Google Calendar"
            className="flex items-center gap-1.5 px-3 py-1.5 bg-gradient-to-r from-emerald-600/25 to-teal-600/25 hover:from-emerald-600/45 hover:to-teal-600/45 border border-emerald-500/50 text-emerald-200 hover:text-white rounded-lg text-xs font-semibold shadow-sm transition-all active:scale-95"
          >
            <CalendarPlus className="w-3.5 h-3.5 text-emerald-400" />
            <span className="hidden sm:inline">Google Calendar</span>
          </button>
        )}

        {/* Shift Swap Request Button (For Lecteurs and all roles) */}
        {onOpenSwapRequestModal && (
          <button
            id="header-shift-swap-btn"
            onClick={onOpenSwapRequestModal}
            title="Faire une demande d'échange de shift avec un collègue"
            className="flex items-center gap-1.5 px-3 py-1.5 bg-gradient-to-r from-blue-600/30 to-indigo-600/30 hover:from-blue-600/50 hover:to-indigo-600/50 border border-blue-500/50 text-blue-200 hover:text-white rounded-lg text-xs font-semibold shadow-sm transition-all active:scale-95"
          >
            <ArrowLeftRight className="w-3.5 h-3.5 text-blue-400" />
            <span>Demande échange</span>
          </button>
        )}

        {/* Manager Swap Approval Button (Only for Admin/Manager when pending requests exist) */}
        {isAdminOrManager && onOpenSwapManagerModal && pendingManagerSwapsCount > 0 && (
          <button
            id="header-manager-swaps-btn"
            onClick={onOpenSwapManagerModal}
            title="Valider les échanges de shifts approuvés par les agents"
            className="flex items-center gap-1.5 px-2.5 py-1.5 bg-amber-950/70 hover:bg-amber-900/80 text-amber-200 hover:text-white border border-amber-600/70 rounded-lg text-xs font-bold shadow-sm transition-all animate-pulse"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-amber-400" />
            <span>Échanges à valider</span>
            <span className="px-1.5 py-0.2 bg-amber-500 text-slate-950 rounded-full text-[10px] font-black">
              {pendingManagerSwapsCount}
            </span>
          </button>
        )}

        {/* Shift Swap History */}
        {onOpenSwapHistoryModal && (
          <button
            id="header-swap-history-btn"
            onClick={onOpenSwapHistoryModal}
            title="Voir l'historique et le suivi de mes demandes d'échange"
            className="p-1.5 bg-slate-800/80 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700/80 rounded-lg text-xs transition-colors"
          >
            <History className="w-4 h-4 text-slate-400" />
          </button>
        )}

        {/* Toggle Shift Legend */}
        <button
          id="header-toggle-legend-btn"
          onClick={onToggleLegend}
          className={`
            flex items-center gap-1.5 px-3 py-1.5 border rounded-lg text-xs font-semibold transition-colors
            ${isLegendOpen 
              ? 'bg-blue-600/20 text-blue-300 border-blue-500/40' 
              : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border-slate-700'}
          `}
        >
          <Layers className="w-3.5 h-3.5" />
          <span className="hidden lg:inline">Légende</span>
        </button>

        {/* User Profile & Logout */}
        {currentUser && (
          <div className="flex items-center gap-2 pl-2 border-l border-slate-800 ml-1">
            <div 
              className="flex items-center gap-2 px-2 py-1 rounded-lg bg-slate-950/80 border border-slate-800/80 max-w-[160px] sm:max-w-[200px]"
              title={currentUser.email || currentUser.displayName || 'Utilisateur connecté'}
            >
              {currentUser.photoURL ? (
                <img 
                  src={currentUser.photoURL} 
                  alt="Avatar" 
                  referrerPolicy="no-referrer"
                  className="w-5 h-5 rounded-full object-cover border border-blue-400/40"
                />
              ) : (
                <div className="w-5 h-5 rounded-full bg-gradient-to-tr from-blue-600 to-indigo-500 flex items-center justify-center text-[10px] font-bold text-white flex-shrink-0">
                  {currentUser.displayName ? currentUser.displayName.charAt(0).toUpperCase() : (currentUser.email ? currentUser.email.charAt(0).toUpperCase() : 'U')}
                </div>
              )}
              <div className="flex flex-col min-w-0">
                <span className="text-[11px] font-semibold text-slate-200 truncate leading-none">
                  {currentUser.displayName || currentUser.email?.split('@')[0] || 'Utilisateur'}
                </span>
                <span className="text-[9px] text-blue-400 font-mono leading-none mt-0.5 truncate">
                  {currentUser.agentName ? `Agent: ${currentUser.agentName}` : (currentUser.email ? currentUser.email : 'Connecté')}
                </span>
              </div>
            </div>

            {onLogout && (
              <button
                id="header-logout-btn"
                onClick={onLogout}
                title="Se déconnecter de CORTEX Planning"
                className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-rose-950/60 text-slate-400 hover:text-rose-300 border border-slate-700/80 hover:border-rose-700/60 transition-colors"
              >
                <LogOut className="w-4 h-4" />
              </button>
            )}
          </div>
        )}
      </div>
    </header>
  );
};
