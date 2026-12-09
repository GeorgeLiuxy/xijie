import 'reflect-metadata';
import { Pool } from 'pg';
import { requireGiftsSchema } from './schema-readiness.js';
import { readConfig } from './config.js';
import { Dependencies } from './dependencies.js';
import { GiftsStore } from './store.js';
import { createGiftsApp } from './http.js';
import {CommerceStore} from './commerce.js';
import {createCommerceIntegration} from './jeepay-provider.js';
const config = readConfig(), pool = new Pool({ connectionString: config.databaseUrl, connectionTimeoutMillis: 5000, statement_timeout: 10000 }), store = new GiftsStore(pool, new Dependencies(config),{returnEnabled:config.returnEnabled,financialRetention:config.financialRetention});
pool.on('error', () => console.error('Gifts database interrupted.'));
try {
    await requireGiftsSchema(pool);
    await store.seedCatalog();
    const commerce=new CommerceStore(store,createCommerceIntegration(config.commerce));
    const app = await createGiftsApp(config, store,commerce);
    app.enableShutdownHooks();
    app.getHttpServer().once('close', () => { commerce.stop();void pool.end(); });
    await app.listen(config.port, config.host);
    console.log('Gifts service listening on ' + config.host + ':' + config.port);
}
catch {
    await pool.end();
    console.error('Gifts startup failed.');
    process.exitCode = 1;
}
