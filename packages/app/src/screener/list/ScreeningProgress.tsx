/** The reading progress under the queue's tools: the label of what is being read, and how far it has gone. */
export function ScreeningProgress({ label, done, total }: { label: string; done: number; total: number }) {
  return (
    <div className="sc-progress">
      <span role="status">{label}</span>
      {total > 0 ? (
        <progress className="sc-progress-track" aria-hidden="true" value={done} max={total} />
      ) : null}
    </div>
  );
}
