import { createApp } from './app.js';
import { runWatchList } from './jobs/watchlist.js';

const app = await createApp();
const port = Number(process.env.PORT ?? 3000);
app.http.listen(port, () => console.log(`Horizon Travel Group on http://localhost:${port}  (desk: /desk)`));

// Scheduled jobs on the same host. JOBS=1 turns them on (one server only, to avoid double runs).
if (process.env.JOBS === '1') {
  const hours = Number(process.env.WATCHLIST_EVERY_HOURS ?? 24);
  const tick = () => runWatchList(app.search, app.store, app.settings)
    .then(s => console.log(`[jobs] watch list re-priced: ${s.length} searches`))
    .catch(e => console.error('[jobs] watch list failed', e));
  setInterval(tick, hours * 3_600_000);
  console.log(`[jobs] watch list every ${hours}h`);
}
