import React, { useState } from 'react';
import {
  Activity,
  CloudRain,
  Database,
  Download,
  GitBranch,
  History,
  LayoutDashboard,
  Lock,
  Map,
  Menu,
  Moon,
  Settings,
  ShieldCheck,
  Sun,
  Upload,
  Waves,
  X,
} from 'lucide-react';
import { AuthStatus, NavSection } from '../types';

interface NavItem {
  id: NavSection;
  label: string;
  group: 'Monitoring' | 'Lakehouse & Engineering';
  icon: React.ComponentType<{ className?: string }>;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'overview', label: 'Overview', group: 'Monitoring', icon: LayoutDashboard },
  { id: 'rainfall', label: 'Rainfall Analytics', group: 'Monitoring', icon: CloudRain },
  { id: 'rivers', label: 'River Monitoring', group: 'Monitoring', icon: Waves },
  { id: 'geospatial', label: 'Geospatial Analysis', group: 'Monitoring', icon: Map },
  { id: 'historical', label: 'Historical Flood Analysis', group: 'Monitoring', icon: History },
  { id: 'ingestion', label: 'Data Ingestion', group: 'Lakehouse & Engineering', icon: Upload },
  { id: 'lakehouse', label: 'Lakehouse Explorer', group: 'Lakehouse & Engineering', icon: Database },
  { id: 'quality', label: 'Data Quality', group: 'Lakehouse & Engineering', icon: ShieldCheck },
  { id: 'pipeline', label: 'Pipeline Monitoring', group: 'Lakehouse & Engineering', icon: GitBranch },
  { id: 'hecras', label: 'HEC-RAS Export', group: 'Lakehouse & Engineering', icon: Download },
  { id: 'settings', label: 'Settings', group: 'Lakehouse & Engineering', icon: Settings },
];

export function Layout({
  activeSection,
  onSelectSection,
  darkMode,
  onToggleDarkMode,
  authStatus,
  onOpenAuthModal,
  onSignOut,
  children,
}: {
  activeSection: NavSection;
  onSelectSection: (s: NavSection) => void;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  authStatus: AuthStatus;
  onOpenAuthModal: () => void;
  onSignOut: () => void;
  children: React.ReactNode;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const activeItem = NAV_ITEMS.find((n) => n.id === activeSection) || NAV_ITEMS[0];
  const monitoringItems = NAV_ITEMS.filter((i) => i.group === 'Monitoring');
  const engineeringItems = NAV_ITEMS.filter((i) => i.group === 'Lakehouse & Engineering');

  const renderSidebarContent = () => (
    <div className="flex flex-col h-full bg-[#0B1628] text-slate-200 select-none">
      {/* Brand */}
      <div className="h-16 px-5 flex items-center justify-between border-b border-slate-800/80 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-md bg-sky-600/20 border border-sky-500/40 flex items-center justify-center shrink-0">
            <Activity className="w-4 h-4 text-teal-400" />
          </div>
          <span className="font-display font-bold text-base tracking-tight text-white whitespace-nowrap truncate">
            IndiaFloodLake
          </span>
        </div>
        <button
          onClick={() => setMobileOpen(false)}
          className="lg:hidden p-1 text-slate-400 hover:text-white cursor-pointer"
          aria-label="Close navigation"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Navigation Groups */}
      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
        <div>
          <div className="px-3 mb-2 text-[11px] font-medium text-slate-400 tracking-wide">
            Hydrological Monitoring
          </div>
          <ul className="space-y-0.5">
            {monitoringItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeSection === item.id;
              return (
                <li key={item.id}>
                  <button
                    onClick={() => {
                      onSelectSection(item.id);
                      setMobileOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 text-[13px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                      isActive
                        ? 'bg-sky-600/20 text-white'
                        : 'text-slate-300 hover:bg-slate-800/70 hover:text-white'
                    }`}
                  >
                    <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-teal-400' : 'text-slate-400'}`} />
                    <span className="truncate">{item.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>

        <div>
          <div className="px-3 mb-2 text-[11px] font-medium text-slate-400 tracking-wide">
            Lakehouse & Engineering
          </div>
          <ul className="space-y-0.5">
            {engineeringItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeSection === item.id;
              return (
                <li key={item.id}>
                  <button
                    onClick={() => {
                      onSelectSection(item.id);
                      setMobileOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 text-[13px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                      isActive
                        ? 'bg-sky-600/20 text-white'
                        : 'text-slate-300 hover:bg-slate-800/70 hover:text-white'
                    }`}
                  >
                    <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-teal-400' : 'text-slate-400'}`} />
                    <span className="truncate">{item.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </nav>

      {/* Quiet Footer Reference */}
      <div className="px-5 py-3.5 border-t border-slate-800/80 text-[11px] text-slate-400">
        <div>DuckDB Medallion Lakehouse</div>
        <div className="text-slate-500 mt-0.5">IMD · CWC · India-WRIS</div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 border-r border-slate-800 sticky top-0 h-screen">
        {renderSidebarContent()}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="w-64 h-full shadow-2xl">{renderSidebarContent()}</div>
          <div className="flex-1 bg-slate-950/60" onClick={() => setMobileOpen(false)} />
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Clean Top Bar */}
        <header className="h-16 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 dark:text-slate-500 hidden sm:inline whitespace-nowrap">
                {activeItem.group}
              </span>
              <span className="text-slate-300 dark:text-slate-600 hidden sm:inline">/</span>
              <h1 className="font-display font-semibold text-slate-900 dark:text-slate-100 truncate">
                {activeItem.label}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              onClick={onToggleDarkMode}
              aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
              className="p-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            {authStatus.authenticated ? (
              <button
                onClick={onSignOut}
                className="px-3.5 py-2 text-xs font-medium text-teal-800 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/50 border border-teal-200 dark:border-teal-800 rounded-md hover:bg-teal-100 dark:hover:bg-teal-900/50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Admin Active · Sign Out
              </button>
            ) : (
              <button
                onClick={onOpenAuthModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-sky-700 hover:bg-sky-800 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5" />
                {authStatus.setupRequired ? 'Setup Admin' : 'Admin Sign In'}
              </button>
            )}
          </div>
        </header>

        {/* Main Content Area */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
}
