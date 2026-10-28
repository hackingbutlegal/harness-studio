import type { Decision } from "@/lib/components/types";

/** The questions to answer before generating, in order, with options as chips. */
export function DecisionList({
  decisions,
  compact = false,
}: {
  decisions: readonly Decision[];
  compact?: boolean;
}) {
  return (
    <ol className="decisions" aria-label="Decisions">
      {decisions.map((decision) => (
        <li key={decision.question} className="decision">
          <strong>{decision.question}</strong>
          {!compact && <p>{decision.why}</p>}
          {!compact && decision.options !== undefined && (
            <ul className="chips" aria-label="Options">
              {decision.options.map((option) => (
                <li key={option} className="chip">
                  {option}
                </li>
              ))}
            </ul>
          )}
          {!compact && decision.default !== undefined && (
            <p className="hint">Default: {decision.default}</p>
          )}
        </li>
      ))}
    </ol>
  );
}
