import type { ComponentState } from "@/lib/evidence/record";

const LABELS: Record<ComponentState, string> = {
  established: "established",
  blocked: "blocked",
  failed: "failed",
  "not-established": "not established",
  "not-needed": "not needed",
};

/** Each state has its own shape, so state never depends on colour alone. */
function Shape({ state }: { state: ComponentState }) {
  switch (state) {
    case "established":
      return (
        <rect x="1.5" y="1.5" width="11" height="11" fill="currentColor" stroke="currentColor" />
      );
    case "blocked":
      return (
        <>
          <rect x="1.5" y="1.5" width="11" height="11" fill="none" stroke="currentColor" />
          <rect x="1.5" y="5.5" width="11" height="3" fill="currentColor" />
        </>
      );
    case "failed":
      return (
        <>
          <rect x="1.5" y="1.5" width="11" height="11" fill="none" stroke="currentColor" />
          <path d="M4 4l6 6M10 4l-6 6" stroke="currentColor" strokeWidth="1.6" />
        </>
      );
    case "not-established":
      return (
        <rect
          x="1.5"
          y="1.5"
          width="11"
          height="11"
          fill="none"
          stroke="currentColor"
          strokeDasharray="2.2 1.8"
        />
      );
    case "not-needed":
      return <path d="M3 7h8" stroke="currentColor" strokeWidth="1.6" />;
  }
}

export function stateLabel(state: ComponentState): string {
  return LABELS[state];
}

/** A state's shape and name, coloured by state. */
export function StateMark({
  state,
  size = "small",
}: {
  state: ComponentState;
  size?: "small" | "large";
}) {
  return (
    <span className={`state state--${state} state--${size}`}>
      <svg viewBox="0 0 14 14" aria-hidden="true" className="state__shape">
        <Shape state={state} />
      </svg>
      <span className="state__label">{LABELS[state]}</span>
    </span>
  );
}
