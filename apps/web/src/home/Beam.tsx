import "./beam.css";

/** The light from the projector in the corner. It comes up when an idea starts. */
export function Beam({ lit }: { lit: boolean }) {
  return (
    <div className="beam" data-lit={lit ? "" : undefined} aria-hidden="true">
      <i />
      <i />
    </div>
  );
}
