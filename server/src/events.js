import { EventEmitter } from 'node:events';

// In-process pub/sub that feeds the Server-Sent-Events tracker.
// In a multi-instance deployment replace with Redis pub/sub (same interface).
export const bus = new EventEmitter();
bus.setMaxListeners(0);

export const now = () => new Date().toISOString();

export function addEvent(db, incidentId, type, message) {
  const at = now();
  db.prepare('INSERT INTO incident_events(incident_id,type,message,created_at) VALUES(?,?,?,?)').run(incidentId, type, message, at);
  bus.emit(`incident:${incidentId}`, { type, at });
  bus.emit('incident-changed', { id: incidentId, type });
}

export function setStatus(db, incidentId, status, type, message) {
  db.prepare('UPDATE incidents SET status=?, updated_at=? WHERE id=?').run(status, now(), incidentId);
  addEvent(db, incidentId, type, message);
}

// Tiny in-process job runner. The API responds immediately and AI triage runs behind it.
// Replace with BullMQ / SQS / Cloud Tasks when you scale beyond one process.
export function createJobs() {
  const pending = new Set();
  return {
    run(fn) {
      const p = Promise.resolve()
        .then(fn)
        .catch((e) => console.error('[job]', e))
        .finally(() => pending.delete(p));
      pending.add(p);
      return p;
    },
    async idle() {
      while (pending.size) await Promise.all([...pending]);
    },
  };
}
