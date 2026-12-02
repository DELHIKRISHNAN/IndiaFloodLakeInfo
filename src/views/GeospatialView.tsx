import React, { useCallback, useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { apiGet } from '../lib/api';
import { BasinOption } from '../types';
import { ErrorPanel, formatNumber, LoadingPanel, StatusText } from '../components/SharedUI';

interface GeoResponse {
  filters: { basin: string; startDate: string; endDate: string };
  basinGeoJson: GeoJSON.FeatureCollection;
  rainfallGrids: Array<{
    grid_key: number;
    latitude: number;
    longitude: number;
    district_name: string;
    basin_code: string;
    basin_name: string;
    total_rainfall_mm: number;
    avg_rainfall_mm: number;
    max_rainfall_mm: number;
    valid_days: number;
    missing_days: number;
    data_origin: string;
  }>;
  riverStations: Array<{
    station_id: string;
    station_name: string;
    river_name: string;
    basin_code: string;
    basin_name: string;
    latitude: number;
    longitude: number;
    reference_datum: string;
    latest_date: string;
    latest_water_level_m: number | null;
    latest_discharge_cumecs: number | null;
    warning_level_m: number | null;
    danger_level_m: number | null;
    alert_status: string;
    data_origin: string;
  }>;
}

function escapeHtml(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function GeospatialView({ basins }: { basins: BasinOption[] }) {
  const [basin, setBasin] = useState('CAUVERY');
  const [startDate, setStartDate] = useState('2025-11-01');
  const [endDate, setEndDate] = useState('2025-11-30');
  const [showBasins, setShowBasins] = useState(true);
  const [showRainGrid, setShowRainGrid] = useState(true);
  const [showStations, setShowStations] = useState(true);
  const [data, setData] = useState<GeoResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<GeoResponse>('/api/analytics/geospatial', {
        basin,
        startDate,
        endDate,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load geospatial datasets.');
    } finally {
      setLoading(false);
    }
  }, [basin, startDate, endDate]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Initialize Leaflet map once
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    const map = L.map(mapContainerRef.current, {
      center: [11.4, 78.3],
      zoom: 7,
      scrollWheelZoom: true,
    });

    L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', {
      attribution: '&copy; OpenStreetMap contributors &copy; CARTO',
      maxZoom: 18,
    }).addTo(map);

    layerGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, []);

  // Render dynamic vector overlays whenever data or toggles change
  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group || !data) return;

    group.clearLayers();
    const bounds = L.latLngBounds([]);

    // 1. River Basin Boundaries GeoJSON
    if (showBasins && data.basinGeoJson.features.length > 0) {
      const geoLayer = L.geoJSON(data.basinGeoJson, {
        style: () => ({
          color: '#0369a1',
          weight: 2,
          fillColor: '#0284c7',
          fillOpacity: 0.08,
          dashArray: '4 3',
        }),
        onEachFeature: (feature, layer) => {
          const props = feature.properties || {};
          layer.bindPopup(
            `<div style="font-size:12px;line-height:1.45;">
              <strong>${escapeHtml(props.basin_name)}</strong><br/>
              Code: <code>${escapeHtml(props.basin_code)}</code><br/>
              States: ${escapeHtml(props.state)}<br/>
              Catchment Area: ${Number(props.area_sq_km || 0).toLocaleString()} km²
            </div>`
          );
        },
      });
      geoLayer.addTo(group);
      try {
        const gb = geoLayer.getBounds();
        if (gb.isValid()) bounds.extend(gb);
      } catch {
        // ignore empty bounds
      }
    }

    // 2. IMD Rainfall Grid Cells
    if (showRainGrid) {
      const maxRain = Math.max(...data.rainfallGrids.map((g) => Number(g.total_rainfall_mm) || 0), 1);
      for (const g of data.rainfallGrids) {
        const rainVal = Number(g.total_rainfall_mm) || 0;
        const ratio = rainVal / maxRain;
        const color = ratio > 0.72 ? '#0c4a6e' : ratio > 0.45 ? '#0284c7' : '#38bdf8';
        const radius = 8 + ratio * 16;

        const circle = L.circleMarker([g.latitude, g.longitude], {
          radius,
          color,
          weight: 1.5,
          fillColor: color,
          fillOpacity: 0.45,
        });

        circle.bindPopup(
          `<div style="font-size:12px;line-height:1.45;">
            <strong>${escapeHtml(g.district_name)} (IMD 0.25° Grid)</strong><br/>
            Coords: <code>${Number(g.latitude).toFixed(2)}°N, ${Number(g.longitude).toFixed(2)}°E</code><br/>
            Total Rainfall: <strong>${rainVal.toFixed(1)} mm</strong><br/>
            Peak Single Day: ${Number(g.max_rainfall_mm || 0).toFixed(1)} mm<br/>
            Missing Days (NULL): ${escapeHtml(g.missing_days)}<br/>
            Origin: ${escapeHtml(g.data_origin)}
          </div>`
        );
        circle.addTo(group);
        bounds.extend([g.latitude, g.longitude]);
      }
    }

    // 3. CWC River Gauge Stations
    if (showStations) {
      for (const s of data.riverStations) {
        const color =
          s.alert_status === 'DANGER'
            ? '#dc2626'
            : s.alert_status === 'WARNING'
            ? '#d97706'
            : '#0d9488';

        const marker = L.circleMarker([s.latitude, s.longitude], {
          radius: 7,
          color: '#ffffff',
          weight: 2,
          fillColor: color,
          fillOpacity: 0.95,
        });

        marker.bindPopup(
          `<div style="font-size:12px;line-height:1.45;">
            <strong>${escapeHtml(s.station_name)}</strong> (${escapeHtml(s.river_name)})<br/>
            ID: <code>${escapeHtml(s.station_id)}</code> · Status: <strong>${escapeHtml(s.alert_status)}</strong><br/>
            Latest Stage (${escapeHtml(s.latest_date)}): <strong>${s.latest_water_level_m !== null ? `${s.latest_water_level_m} m` : 'NULL'}</strong><br/>
            Discharge: ${s.latest_discharge_cumecs !== null ? `${s.latest_discharge_cumecs} m³/s` : 'Not available'}<br/>
            Warn / Danger: ${escapeHtml(s.warning_level_m ?? '—')} m / ${escapeHtml(s.danger_level_m ?? '—')} m<br/>
            Datum: ${escapeHtml(s.reference_datum)}
          </div>`
        );
        marker.addTo(group);
        bounds.extend([s.latitude, s.longitude]);
      }
    }

    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [36, 36], maxZoom: 9 });
    }
  }, [data, showBasins, showRainGrid, showStations]);

  return (
    <div className="space-y-6">
      {/* Controls */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Basin Focus</label>
            <select
              value={basin}
              onChange={(e) => setBasin(e.target.value)}
              className="px-3 py-2 text-xs font-medium bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
            >
              <option value="ALL">All India (5 Monitored Basins)</option>
              {basins.map((b) => (
                <option key={b.basin_code} value={b.basin_code}>
                  {b.basin_name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Start Date</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="px-3 py-2 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">End Date</label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="px-3 py-2 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
            />
          </div>
        </div>

        {/* Layer Toggles */}
        <div className="flex flex-wrap items-center gap-4 text-xs font-medium text-slate-700 dark:text-slate-300">
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={showBasins} onChange={(e) => setShowBasins(e.target.checked)} className="accent-sky-700" />
            Basin Boundaries
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={showRainGrid} onChange={(e) => setShowRainGrid(e.target.checked)} className="accent-sky-700" />
            Rainfall Grid (0.25°)
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={showStations} onChange={(e) => setShowStations(e.target.checked)} className="accent-teal-600" />
            River Gauge Stations
          </label>
        </div>
      </div>

      {error && <ErrorPanel message={error} onRetry={loadData} />}

      {/* Interactive Leaflet Map */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-6 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div>
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              Interactive India Hydrological Map
            </span>
            <span className="mx-1.5 text-slate-400">·</span>
            <span className="text-slate-500 dark:text-slate-400">
              Click any basin polygon, rainfall grid circle, or CWC river gauge marker for inspection
            </span>
          </div>
          <div className="flex items-center gap-4 text-[11px] text-slate-600 dark:text-slate-400">
            <span>Blue circles: Rainfall total (mm)</span>
            <span>Teal: Normal gauge</span>
            <span>Amber: Warning</span>
            <span>Red: Danger</span>
          </div>
        </div>
        <div className="relative">
          {loading && (
            <div className="absolute inset-0 z-20 bg-white/75 dark:bg-slate-950/75 flex items-center justify-center">
              <LoadingPanel message="Rendering spatial layers..." />
            </div>
          )}
          <div ref={mapContainerRef} className="h-[480px] w-full bg-slate-100 dark:bg-slate-950" />
        </div>
      </div>

      {/* Geospatial Station Telemetry Table */}
      {data && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="px-6 py-3.5 border-b border-slate-200 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Mapped River Gauge Telemetry ({data.riverStations.length} stations · {data.rainfallGrids.length} rainfall grid cells)
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-5">Station</th>
                  <th className="py-2.5 px-3">Coordinates</th>
                  <th className="py-2.5 px-3">Basin</th>
                  <th className="py-2.5 px-3 text-right">Water Level (m)</th>
                  <th className="py-2.5 px-3 text-right">Discharge (m³/s)</th>
                  <th className="py-2.5 px-5">Alert State</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.riverStations.map((s) => (
                  <tr key={s.station_id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-5 font-medium text-slate-900 dark:text-slate-100">
                      {s.station_name} <span className="text-slate-400 font-mono text-[11px] ml-1">{s.station_id}</span>
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      {Number(s.latitude).toFixed(2)}°N, {Number(s.longitude).toFixed(2)}°E
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">{s.basin_name}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium text-sky-700 dark:text-sky-400">
                      {formatNumber(s.latest_water_level_m, 2)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-teal-700 dark:text-teal-400">
                      {formatNumber(s.latest_discharge_cumecs, 1)}
                    </td>
                    <td className="py-2.5 px-5">
                      <StatusText status={s.alert_status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
