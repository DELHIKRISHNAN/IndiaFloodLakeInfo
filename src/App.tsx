import React, { useCallback, useEffect, useState } from 'react';
import { apiGet, setAdminToken } from './lib/api';
import { AuthStatus, FilterOptionsResponse, NavSection } from './types';
import { Layout } from './components/Layout';
import { AdminAuthModal } from './components/AdminAuthModal';
import { OverviewView } from './views/OverviewView';
import { RainfallAnalyticsView } from './views/RainfallAnalyticsView';
import { RiverMonitoringView } from './views/RiverMonitoringView';
import { GeospatialView } from './views/GeospatialView';
import { HistoricalAnalysisView } from './views/HistoricalAnalysisView';
import { DataIngestionView } from './views/DataIngestionView';
import { LakehouseExplorerView } from './views/LakehouseExplorerView';
import { DataQualityView } from './views/DataQualityView';
import { PipelineMonitoringView } from './views/PipelineMonitoringView';
import { HecRasExportView } from './views/HecRasExportView';
import { SettingsView } from './views/SettingsView';

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('overview');
  const [darkMode, setDarkMode] = useState(false);
  const [filters, setFilters] = useState<FilterOptionsResponse>({
    basins: [],
    stations: [],
    dateBounds: { min_date: '2024-06-01', max_date: '2025-12-31' },
    dataOrigins: [],
  });
  const [authStatus, setAuthStatus] = useState<AuthStatus>({
    envConfigured: false,
    setupRequired: true,
    adminClaimed: false,
    authenticated: false,
  });
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  const loadMetadata = useCallback(async () => {
    try {
      const [filterRes, authRes] = await Promise.all([
        apiGet<FilterOptionsResponse>('/api/filters'),
        apiGet<AuthStatus>('/api/auth/status'),
      ]);
      setFilters(filterRes);
      setAuthStatus(authRes);
    } catch {
      // Handled gracefully by individual views
    }
  }, []);

  useEffect(() => {
    loadMetadata();
  }, [loadMetadata, refreshTick]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  const handleSignOut = () => {
    setAdminToken(null);
    setAuthStatus((prev) => ({ ...prev, authenticated: false }));
  };

  const triggerGlobalRefresh = () => {
    setRefreshTick((t) => t + 1);
  };

  return (
    <>
      <Layout
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        authStatus={authStatus}
        onOpenAuthModal={() => setAuthModalOpen(true)}
        onSignOut={handleSignOut}
      >
        {activeSection === 'overview' && (
          <OverviewView
            key={`overview-${refreshTick}`}
            basins={filters.basins}
            onNavigate={setActiveSection}
          />
        )}
        {activeSection === 'rainfall' && (
          <RainfallAnalyticsView key={`rainfall-${refreshTick}`} basins={filters.basins} />
        )}
        {activeSection === 'rivers' && (
          <RiverMonitoringView key={`rivers-${refreshTick}`} basins={filters.basins} />
        )}
        {activeSection === 'geospatial' && (
          <GeospatialView key={`geo-${refreshTick}`} basins={filters.basins} />
        )}
        {activeSection === 'historical' && (
          <HistoricalAnalysisView key={`hist-${refreshTick}`} basins={filters.basins} />
        )}
        {activeSection === 'ingestion' && (
          <DataIngestionView onIngestionComplete={triggerGlobalRefresh} />
        )}
        {activeSection === 'lakehouse' && (
          <LakehouseExplorerView
            key={`lh-${refreshTick}`}
            authStatus={authStatus}
            onRequestAuth={() => setAuthModalOpen(true)}
          />
        )}
        {activeSection === 'quality' && <DataQualityView key={`dq-${refreshTick}`} />}
        {activeSection === 'pipeline' && (
          <PipelineMonitoringView
            key={`pipe-${refreshTick}`}
            authStatus={authStatus}
            onRequestAuth={() => setAuthModalOpen(true)}
            onPipelineComplete={triggerGlobalRefresh}
          />
        )}
        {activeSection === 'hecras' && (
          <HecRasExportView basins={filters.basins} stations={filters.stations} />
        )}
        {activeSection === 'settings' && (
          <SettingsView
            authStatus={authStatus}
            onRequestAuth={() => setAuthModalOpen(true)}
            onSignOut={handleSignOut}
            onResetComplete={triggerGlobalRefresh}
          />
        )}
      </Layout>

      <AdminAuthModal
        open={authModalOpen}
        authStatus={authStatus}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={loadMetadata}
      />
    </>
  );
}
