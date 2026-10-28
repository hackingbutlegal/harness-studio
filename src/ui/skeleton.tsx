const ROW_WIDTHS = ["92%", "76%", "84%", "61%"];

/**
 * A loading placeholder shaped like the page that is coming: one heading bar and a few lines.
 * `label` names what is loading for assistive technology; sighted users see the shape pulse.
 */
export function Skeleton({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div className="skeleton" role="status" aria-live="polite" aria-label={label}>
      <div className="skeleton__bar skeleton__bar--lead" />
      {ROW_WIDTHS.slice(0, rows).map((width) => (
        <div key={width} className="skeleton__bar" style={{ width }} />
      ))}
    </div>
  );
}
