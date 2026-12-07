// The daily Gazette queue on the news desk: what prints on which morning, how long the queue lasts,
// and scheduling approved stories one per morning. The database prints them at their time, whether
// or not anyone has Chronicle open (pg_cron; see docs/chronicle/TREASURY-AND-DAILY-GAZETTE.md).
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { getCampaignZone, getGazetteTime, listScheduled, reorderSchedule, scheduleDaily, scheduleStory, setGazetteTime } from '../../lib/api.ts';
import { sectionLabel, type NewsSection } from '../../lib/gazette.ts';
import { addDays, move, summarizeQueue } from '../../lib/gazetteQueue.ts';
import { campaignDay, formatInZone, zonedToUtc } from '../../lib/schedule.ts';
import { useLoad } from '../../lib/useLoad.ts';

export interface QueueStory { id: string; slug: string; title: string; version: number; scheduledAt: string | null; approved: boolean; section: NewsSection | null | undefined }

const longDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

export function GazetteQueue({ stories, zone, onChanged }: { stories: QueueStory[]; zone: string; onChanged: (message: string) => void }) {
  const time = useLoad(getGazetteTime, []);
  const morning = time.data ?? '05:45';
  const [now] = useState(() => new Date());
  const today = campaignDay(now, zone);
  const todayDone = (zonedToUtc(`${today}T${morning}`, zone)?.getTime() ?? 0) <= now.getTime();
  const upcoming = useMemo(() => stories.filter((s) => s.scheduledAt && new Date(s.scheduledAt).getTime() > now.getTime())
    .sort((a, b) => a.scheduledAt!.localeCompare(b.scheduledAt!)), [stories, now]);
  const waiting = stories.filter((s) => s.approved && !s.scheduledAt);
  const q = summarizeQueue(upcoming.map((s) => s.scheduledAt!), zone, today);
  const [picked, setPicked] = useState<string[]>([]);
  const [start, setStart] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [editTime, setEditTime] = useState<string | null>(null);
  const from = start || q.nextFree;
  const chosen = picked.filter((id) => waiting.some((w) => w.id === id));

  async function run(action: () => Promise<string>) {
    if (busy) return;
    setBusy(true); setError('');
    try {
      onChanged(await action());
    } catch (e) {
      setError(e instanceof Error ? `Nothing was changed. ${e.message}` : 'Nothing was changed. Try again.');
    } finally {
      setBusy(false);
    }
  }
  const schedule = () => run(async () => {
    const out = await scheduleDaily(chosen, from);
    setPicked([]); setStart('');
    const skipped = out.length && out[out.length - 1]!.date !== addDays(from, out.length - 1);
    return `Scheduled ${out.length} ${out.length === 1 ? 'story' : 'stories'}, one each morning from ${longDay(out[0]!.date)} to ${longDay(out[out.length - 1]!.date)} at ${morning}.${skipped ? ' Mornings that already had a story were skipped.' : ''}`;
  });
  const reorder = (i: number, by: number) => run(async () => {
    await reorderSchedule(move(upcoming, i, by).map((s) => s.id));
    return 'Order changed; the mornings stay the same.';
  });
  const cancel = (s: QueueStory) => run(async () => {
    if (!window.confirm(`Take “${s.title}” off its morning? It stays approved, without a date.`)) return 'Nothing was changed.';
    await scheduleStory(s.id, null, s.version);
    return `“${s.title}” is no longer scheduled. It is still approved.`;
  });

  const warning = q.count === 0 ? 'Nothing is scheduled: no Gazette story will print tomorrow morning.'
    : q.runway === 0 ? 'Tomorrow morning has no story.'
    : q.count <= 3 ? `Only ${q.count} ${q.count === 1 ? 'story is' : 'stories are'} left in the queue.` : '';

  return (
    <section className="panel gz-queue" aria-labelledby="gz-queue-title">
      <h2 id="gz-queue-title">Daily editions</h2>
      <div className="gz-queue-summary" data-testid="queue-summary">
        <strong>{q.count}</strong> {q.count === 1 ? 'story' : 'stories'} scheduled
        {q.through && <> · through <strong>{longDay(q.through)}</strong></>}
        {' · '}<strong>{waiting.length}</strong> approved without a date
        {' · '}prints at{' '}
        {editTime === null ? (
          <><strong>{morning}</strong> ({zone}) <button type="button" className="link-button" onClick={() => setEditTime(morning)}>change</button></>
        ) : (
          <form className="gz-inline" onSubmit={(e) => { e.preventDefault(); void run(async () => { await setGazetteTime(editTime); setEditTime(null); time.reload(); return `The Gazette now prints at ${editTime}. Stories already scheduled keep their times.`; }); }}>
            <label className="visually-hidden" htmlFor="gz-morning">Morning time</label>
            <input id="gz-morning" type="time" step={300} value={editTime} onChange={(e) => setEditTime(e.target.value)} required />
            <button type="submit" className="button small" disabled={busy}>Save</button>
            <button type="button" className="button small secondary" onClick={() => setEditTime(null)}>Cancel</button>
          </form>
        )}
      </div>
      {warning && <p className="notice gz-queue-warning" role="status">{warning} {waiting.length > 0 ? 'Schedule approved stories below.' : 'Approve stories on the desk below first.'}</p>}
      {q.gaps.length > 0 && q.count > 0 && <p className="fine-print">No story on {q.gaps.slice(0, 5).map(longDay).join(', ')}{q.gaps.length > 5 ? ` and ${q.gaps.length - 5} more` : ''}.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}

      {upcoming.length > 0 && (
        <ol className="gz-queue-list">
          {upcoming.map((s, i) => (
            <li key={s.id} data-testid="queue-story">
              <span className="gz-queue-when">{formatInZone(s.scheduledAt!, zone).replace(` (${zone})`, '')}</span>
              <span className="gz-queue-title"><strong>{s.title}</strong> <span className="muted fine-print">· {sectionLabel(s.section ?? undefined)}</span></span>
              <span className="gz-queue-actions">
                <Link className="button small secondary" to={`/dm/news/edit/${s.slug}`}>Open</Link>
                <button type="button" className="button small secondary" disabled={busy || i === 0} aria-label={`Move “${s.title}” earlier`} onClick={() => void reorder(i, -1)}>↑</button>
                <button type="button" className="button small secondary" disabled={busy || i === upcoming.length - 1} aria-label={`Move “${s.title}” later`} onClick={() => void reorder(i, 1)}>↓</button>
                <button type="button" className="button small secondary" disabled={busy} onClick={() => void cancel(s)}>Unschedule</button>
              </span>
            </li>
          ))}
        </ol>
      )}

      {waiting.length > 0 && (
        <fieldset className="gz-queue-pick">
          <legend>Schedule approved stories, one each morning</legend>
          <p className="fine-print">Tick them in the order they should print. Mornings that already have a story are skipped, so stories you placed by hand keep their day.</p>
          <ul>
            {waiting.map((s) => {
              const n = chosen.indexOf(s.id);
              return (
                <li key={s.id}>
                  <label className="checkbox">
                    <input type="checkbox" checked={n >= 0} onChange={() => setPicked((p) => (p.includes(s.id) ? p.filter((x) => x !== s.id) : [...p, s.id]))} aria-label={`Schedule “${s.title}”`} />
                    {' '}{n >= 0 && <span className="badge badge-ok" aria-hidden="true">{n + 1}</span>} {s.title} <span className="muted fine-print">· {sectionLabel(s.section ?? undefined)}</span>
                  </label>
                </li>
              );
            })}
          </ul>
          <div className="row-wrap">
            {waiting.length > 1 && <button type="button" className="link-button" onClick={() => setPicked(waiting.map((w) => w.id))}>Choose all, in this order</button>}
            <label>First morning <input type="date" value={from} min={todayDone ? addDays(today, 1) : today} onChange={(e) => setStart(e.target.value)} /></label>
            <button type="button" className="button" disabled={busy || chosen.length === 0 || !from} onClick={() => void schedule()}>
              {busy ? 'Scheduling…' : chosen.length ? `Schedule ${chosen.length} from ${longDay(from)}` : 'Choose stories to schedule'}
            </button>
          </div>
        </fieldset>
      )}
    </section>
  );
}

/** On the DM desk: a short notice when the daily Gazette is about to run dry. Silent otherwise. */
export function GazetteQueueAlert() {
  const queue = useLoad(async () => {
    const [scheduled, zone] = await Promise.all([listScheduled(), getCampaignZone()]);
    const now = Date.now();
    const times = [...scheduled.values()].filter((t) => new Date(t).getTime() > now);
    return summarizeQueue(times, zone, campaignDay(new Date(), zone));
  }, []);
  const q = queue.data;
  if (!q || q.count > 3) return null;
  return (
    <p className="notice gz-queue-warning" role="status" data-testid="gazette-queue-alert">
      <span>
        {q.count === 0 ? 'The Goblin Gazette has nothing scheduled: no story will print tomorrow morning.' : `The Goblin Gazette has ${q.count} ${q.count === 1 ? 'story' : 'stories'} left, through ${longDay(q.through!)}.`}
        {' '}<Link to="/dm/news">Open the news desk</Link>
      </span>
    </p>
  );
}
