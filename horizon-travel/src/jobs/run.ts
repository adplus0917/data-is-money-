// One-shot job runner for cron:  npm run jobs
import { createApp } from '../app.js';
import { runWatchList } from './watchlist.js';

const app = await createApp();
const summary = await runWatchList(app.search, app.store, app.settings);
console.table(summary);
await app.store.close();
