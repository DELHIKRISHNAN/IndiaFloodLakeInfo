import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { initializeSchema } from './backend/db/duckdbClient.ts';
import { seedSampleDatasetIfEmpty } from './backend/db/seedSampleData.ts';
import { runDataQualityChecks } from './backend/services/qualityService.ts';
import { getPipelineStatus } from './backend/services/pipelineService.ts';
import { createApiRouter } from './backend/api/routes.ts';

async function startServer() {
  const PORT = 3000;
  const isProd = process.env.NODE_ENV === 'production';

  // 1. Initialize DuckDB Lakehouse schema & seed clearly-labelled sample dataset if empty
  await initializeSchema();
  const seedInfo = await seedSampleDatasetIfEmpty(false);
  if (seedInfo.seeded) {
    console.log(
      `[IndiaFloodLake] Initialized DuckDB Star Schema with SAMPLE_SEED dataset (${seedInfo.rainfallRows} rainfall rows, ${seedInfo.riverRows} river gauge rows).`
    );
  }
  await runDataQualityChecks();
  await getPipelineStatus();

  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true }));

  // 2. Mount Backend API
  app.use('/api', createApiRouter());

  // 3. Serve Frontend via Vite middleware (dev) or static dist (prod)
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[IndiaFloodLake] Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start IndiaFloodLake server:', err);
  process.exit(1);
});
