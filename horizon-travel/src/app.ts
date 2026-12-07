import express, { type NextFunction, type Request, type Response } from 'express';
import { join } from 'node:path';
import { loadSettings, type Settings } from './settings.js';
import { openStore, type Store } from './store/index.js';
import { buildConnectors, type Connector } from './connectors/index.js';
import { SearchService } from './brain/search.js';
import { History } from './brain/history.js';
import { publicRoutes } from './routes/public.js';
import { deskRoutes } from './routes/desk.js';
import { BadRequest } from './validate.js';
import { Mailer } from './mailer.js';
import { LoyaltyService } from './loyalty/service.js';
import { accountRoutes } from './routes/account.js';

// The other Horizon domains exist only to land people on the one real site.
const SECONDARY_HOSTS = ['htgtravel.io', 'htgtravel.org', 'htgtravel.store', 'htgtravel.tech', 'htgtravel.app'];
const PRIMARY_HOST = process.env.PRIMARY_HOST ?? 'htgtravel.ai';

export interface App {
  settings: Settings; store: Store; connectors: Connector[]; search: SearchService; history: History;
  mailer: Mailer; loyalty: LoyaltyService;
  http: express.Express;
}

export async function createApp(opts: { store?: Store; settings?: Settings; connectors?: Connector[] } = {}): Promise<App> {
  const settings = opts.settings ?? loadSettings();
  const store = opts.store ?? await openStore();
  const connectors = opts.connectors ?? buildConnectors();
  const search = new SearchService(connectors, store, settings);
  const history = new History(store, settings);
  const mailer = new Mailer(store);
  const loyalty = new LoyaltyService(store, settings, mailer);

  const http = express();
  http.disable('x-powered-by');
  http.set('trust proxy', 1);
  http.use(express.json({ limit: '50kb' }));
  http.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });

  const app: App = { settings, store, connectors, search, history, http, mailer, loyalty };
  http.use((req, res, next) => {
    const host = (req.hostname ?? '').toLowerCase().replace(/^www\./, '');
    if (SECONDARY_HOSTS.includes(host)) return res.redirect(301, `https://${PRIMARY_HOST}${req.originalUrl}`);
    next();
  });
  http.get('/healthz', (_req, res) => res.json({ ok: true }));
  http.use('/api', publicRoutes(app));
  http.use('/api/desk', deskRoutes(app));
  http.use('/', accountRoutes(app));
  http.use(express.static(join(process.cwd(), 'public'), { extensions: ['html'] }));

  http.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof BadRequest) return res.status(400).json({ error: err.message });
    if ((err as any).type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong - please call or email us.' });
  });
  return app;
}
