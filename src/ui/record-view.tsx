import type { ResultRecord } from "@/lib/evidence/record";
import { cleanGap } from "@/ui/gap-text";
import { shortTime } from "@/ui/settings";
import { StateMark } from "@/ui/state-mark";

function Items({ title, items, className }: { title: string; items: string[]; className: string }) {
  return (
    <section className={className}>
      <h3>{title}</h3>
      {items.length === 0 ? (
        <p className="hint">None recorded.</p>
      ) : (
        <ul>
          {items.map((item, index) => (
            <li key={`${index}-${item.slice(0, 24)}`}>{item}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * One result record. Observed output, interpretation and open questions stay in separate
 * sections; all text is rendered as text, never as markup.
 */
export function RecordView({ record }: { record: ResultRecord }) {
  return (
    <div className="field">
      <StateMark state={record.state} size="large" />
      {record.gap !== null && <p className="fix-first__gap">{cleanGap(record.gap)}</p>}
      <dl className="meta">
        <div>
          <dt>Checked at</dt>
          <dd className="mono">
            <time dateTime={record.ranAt}>{shortTime(record.ranAt)}</time>
          </dd>
        </div>
        <div>
          <dt>Target revision</dt>
          <dd className="mono">{record.targetRevision}</dd>
        </div>
      </dl>
      <div className="record">
        <Items title="Observed" items={record.observed} className="record--observed" />
        <Items title="Interpreted" items={record.interpreted} className="record--interpreted" />
        <Items title="Open questions" items={record.openQuestions} className="record--open" />
      </div>
      <p>
        <strong>Limit:</strong> {record.limit}
      </p>
    </div>
  );
}
