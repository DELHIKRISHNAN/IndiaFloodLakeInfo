import express from 'express';
import multer from 'multer';
import {
  claimFirstRunAdmin,
  getAuthStatus,
  loginAdmin,
  requireAdminAuth,
  verifyBearerToken,
} from '../services/authService.ts';
import {
  getFilterOptions,
  getGeospatialData,
  getHistoricalFloodAnalysis,
  getOverviewAnalytics,
  getRainfallAnalytics,
  getRiverMonitoring,
} from '../services/analyticsService.ts';
import {
  DatasetType,
  executeFileIngestion,
  getIngestionHistory,
  getSampleTemplateCsv,
  previewUploadedFile,
} from '../services/ingestionService.ts';
import { getQualityReport, runDataQualityChecks } from '../services/qualityService.ts';
import { getPipelineStatus, runMedallionPipeline } from '../services/pipelineService.ts';
import { executeReadOnlySql, getLakehouseInventory } from '../services/lakehouseService.ts';
import { getExportFilePath, listHecRasExports, validateAndGenerateHecRasExport } from '../services/hecrasService.ts';
import { seedSampleDatasetIfEmpty } from '../db/seedSampleData.ts';

const maxMb = Number(process.env.MAX_UPLOAD_MB || 25);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxMb * 1024 * 1024, files: 1 },
});

export function createApiRouter(): express.Router {
  const router = express.Router();

  // Health check
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'IndiaFloodLake', timestamp: new Date().toISOString() });
  });

  // ==========================================
  // ADMIN AUTH ROUTES
  // ==========================================
  router.get('/auth/status', async (req, res, next) => {
    try {
      const status = await getAuthStatus();
      const session = verifyBearerToken(req.headers.authorization);
      res.json({ ...status, authenticated: Boolean(session) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/setup', async (req, res, next) => {
    try {
      const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
      const session = await claimFirstRunAdmin(passcode);
      res.json(session);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Admin setup failed.' });
    }
  });

  router.post('/auth/login', async (req, res) => {
    try {
      const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
      const session = await loginAdmin(passcode);
      res.json(session);
    } catch (err) {
      res.status(401).json({ error: err instanceof Error ? err.message : 'Authentication failed.' });
    }
  });

  // ==========================================
  // ANALYTICS & DASHBOARD ROUTES
  // ==========================================
  router.get('/filters', async (_req, res, next) => {
    try {
      res.json(await getFilterOptions());
    } catch (err) {
      next(err);
    }
  });

  router.get('/analytics/overview', async (req, res, next) => {
    try {
      res.json(
        await getOverviewAnalytics({
          basin: String(req.query.basin || 'ALL'),
          startDate: req.query.startDate ? String(req.query.startDate) : undefined,
          endDate: req.query.endDate ? String(req.query.endDate) : undefined,
        })
      );
    } catch (err) {
      next(err);
    }
  });

  router.get('/analytics/rainfall', async (req, res, next) => {
    try {
      res.json(
        await getRainfallAnalytics({
          basin: String(req.query.basin || 'ALL'),
          startDate: req.query.startDate ? String(req.query.startDate) : undefined,
          endDate: req.query.endDate ? String(req.query.endDate) : undefined,
        })
      );
    } catch (err) {
      next(err);
    }
  });

  router.get('/analytics/rivers', async (req, res, next) => {
    try {
      res.json(
        await getRiverMonitoring({
          basin: String(req.query.basin || 'ALL'),
          stationId: req.query.stationId ? String(req.query.stationId) : undefined,
          startDate: req.query.startDate ? String(req.query.startDate) : undefined,
          endDate: req.query.endDate ? String(req.query.endDate) : undefined,
        })
      );
    } catch (err) {
      next(err);
    }
  });

  router.get('/analytics/geospatial', async (req, res, next) => {
    try {
      res.json(
        await getGeospatialData({
          basin: String(req.query.basin || 'ALL'),
          startDate: req.query.startDate ? String(req.query.startDate) : undefined,
          endDate: req.query.endDate ? String(req.query.endDate) : undefined,
        })
      );
    } catch (err) {
      next(err);
    }
  });

  router.get('/analytics/historical', async (req, res, next) => {
    try {
      res.json(
        await getHistoricalFloodAnalysis({
          basin: req.query.basin ? String(req.query.basin) : 'CAUVERY',
          startDate: req.query.startDate ? String(req.query.startDate) : undefined,
          endDate: req.query.endDate ? String(req.query.endDate) : undefined,
        })
      );
    } catch (err) {
      next(err);
    }
  });

  // ==========================================
  // DATA INGESTION ROUTES
  // ==========================================
  router.get('/ingestion/history', async (_req, res, next) => {
    try {
      res.json({ runs: await getIngestionHistory() });
    } catch (err) {
      next(err);
    }
  });

  router.get('/ingestion/template/:type', (req, res) => {
    const type: DatasetType = req.params.type === 'RIVER_GAUGE' ? 'RIVER_GAUGE' : 'RAINFALL_GRID';
    const tpl = getSampleTemplateCsv(type);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${tpl.fileName}"`);
    res.send(tpl.content);
  });

  router.post('/ingestion/preview', upload.single('file'), async (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Please upload a .csv, .nc, or .parquet file.' });
        return;
      }
      const datasetType: DatasetType = req.body?.datasetType === 'RIVER_GAUGE' ? 'RIVER_GAUGE' : 'RAINFALL_GRID';
      const preview = await previewUploadedFile(req.file.buffer, req.file.originalname, datasetType);
      res.json(preview);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'File validation failed.' });
    }
  });

  router.post('/ingestion/execute', upload.single('file'), async (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Please upload a .csv, .nc, or .parquet file.' });
        return;
      }
      const datasetType: DatasetType = req.body?.datasetType === 'RIVER_GAUGE' ? 'RIVER_GAUGE' : 'RAINFALL_GRID';
      const result = await executeFileIngestion(req.file.buffer, req.file.originalname, datasetType);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Ingestion failed.' });
    }
  });

  // ==========================================
  // DATA QUALITY ROUTES
  // ==========================================
  router.get('/quality/report', async (_req, res, next) => {
    try {
      res.json(await getQualityReport());
    } catch (err) {
      next(err);
    }
  });

  router.post('/quality/run', async (_req, res, next) => {
    try {
      res.json(await runDataQualityChecks());
    } catch (err) {
      next(err);
    }
  });

  // ==========================================
  // PIPELINE MONITORING ROUTES
  // ==========================================
  router.get('/pipeline/status', async (_req, res, next) => {
    try {
      res.json(await getPipelineStatus());
    } catch (err) {
      next(err);
    }
  });

  router.post('/pipeline/trigger', requireAdminAuth, async (_req, res, next) => {
    try {
      res.json(await runMedallionPipeline('MANUAL'));
    } catch (err) {
      next(err);
    }
  });

  // ==========================================
  // LAKEHOUSE EXPLORER & READ-ONLY SQL ROUTES
  // ==========================================
  router.get('/lakehouse/inventory', async (_req, res, next) => {
    try {
      res.json(await getLakehouseInventory());
    } catch (err) {
      next(err);
    }
  });

  router.post('/lakehouse/query', requireAdminAuth, async (req, res) => {
    try {
      const sql = typeof req.body?.sql === 'string' ? req.body.sql : '';
      const result = await executeReadOnlySql(sql);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'SQL execution error.' });
    }
  });

  // ==========================================
  // HEC-RAS EXPORT ROUTES
  // ==========================================
  router.get('/hecras/exports', async (_req, res, next) => {
    try {
      res.json({ exports: await listHecRasExports() });
    } catch (err) {
      next(err);
    }
  });

  router.post('/hecras/export', async (req, res) => {
    try {
      const result = await validateAndGenerateHecRasExport({
        basinCode: String(req.body?.basinCode || 'CAUVERY'),
        stationId: String(req.body?.stationId || ''),
        startDate: String(req.body?.startDate || ''),
        endDate: String(req.body?.endDate || ''),
        includeWaterLevel: Boolean(req.body?.includeWaterLevel),
        includeDischarge: Boolean(req.body?.includeDischarge),
        includeRainfall: Boolean(req.body?.includeRainfall),
        referenceDatum: String(req.body?.referenceDatum || 'MSL (m)'),
        exportFormat: req.body?.exportFormat === 'HECRAS_UNSTEADY_TEXT'
          ? 'HECRAS_UNSTEADY_TEXT'
          : req.body?.exportFormat === 'HECRAS_METADATA_JSON'
          ? 'HECRAS_METADATA_JSON'
          : 'HECRAS_DSS_CSV',
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'HEC-RAS export validation failed.' });
    }
  });

  router.get('/hecras/download/:fileName', (req, res) => {
    try {
      const fullPath = getExportFilePath(req.params.fileName);
      res.download(fullPath);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Export file not found.' });
    }
  });

  // ==========================================
  // ADMIN SETTINGS / RESET SAMPLE DATA
  // ==========================================
  router.post('/admin/reset-sample', requireAdminAuth, async (_req, res, next) => {
    try {
      const seeded = await seedSampleDatasetIfEmpty(true);
      await runDataQualityChecks();
      await runMedallionPipeline('MANUAL');
      res.json({ status: 'reset_complete', ...seeded });
    } catch (err) {
      next(err);
    }
  });

  // Express error handler
  router.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const message = err instanceof Error ? err.message : 'Internal server error';
    res.status(500).json({ error: message });
  });

  return router;
}
