const fs = require('fs');
const path = require('path');
const dataDir = path.join(__dirname, '..', 'data');
const resultsFile = path.join(dataDir, 'runs.jsonl');
fs.mkdirSync(dataDir, { recursive: true });
function save(run) { fs.appendFileSync(resultsFile, JSON.stringify({ id: Date.now(), ...run }) + '\n', 'utf8'); }
function recent(limit = 200) {
  if (!fs.existsSync(resultsFile)) return [];
  return fs.readFileSync(resultsFile, 'utf8').split(/\r?\n/).filter(Boolean).slice(-limit).reverse()
    .map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean)
    .map(r => ({ id:r.id, site_id:r.siteId, site_name:r.siteName, started_at:r.startedAt,
      completed_at:r.completedAt, duration_ms:r.durationMs, status:r.status, stage:r.stage,
      error:r.error, final_url:r.finalUrl }));
}
module.exports = { save, recent };
