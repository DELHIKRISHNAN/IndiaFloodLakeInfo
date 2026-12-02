export type NavSection =
  | 'overview'
  | 'rainfall'
  | 'rivers'
  | 'geospatial'
  | 'historical'
  | 'ingestion'
  | 'lakehouse'
  | 'quality'
  | 'pipeline'
  | 'hecras'
  | 'settings';

export interface BasinOption {
  basin_key: number;
  basin_code: string;
  basin_name: string;
  state: string;
  area_sq_km: number;
  primary_river: string;
  center_lat: number;
  center_lon: number;
}

export interface StationOption {
  station_key: number;
  station_id: string;
  station_name: string;
  river_name: string;
  latitude: number;
  longitude: number;
  warning_level_m: number | null;
  danger_level_m: number | null;
  threshold_verified: boolean;
  reference_datum: string;
  basin_code: string;
  basin_name: string;
  state: string;
}

export interface FilterOptionsResponse {
  basins: BasinOption[];
  stations: StationOption[];
  dateBounds: { min_date: string; max_date: string };
  dataOrigins: Array<{ data_origin: string; row_count: number }>;
}

export interface AuthStatus {
  envConfigured: boolean;
  setupRequired: boolean;
  adminClaimed: boolean;
  authenticated: boolean;
}
