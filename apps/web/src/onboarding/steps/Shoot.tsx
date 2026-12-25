import { Next } from "../Next";

/** Where the final take comes in. Connecting an account and approving a price here is next, and until then setup ends without one. */
export function Shoot({ onNext }: { onNext: () => void }) {
  return (
    <>
      <h1>Shoot the final take.</h1>
      <p>A model films it for real, and that costs money. You see the exact prompt and the price first, and nothing is spent without your yes. It waits under Production in your film.</p>
      <div className="welcome-ways">
        <Next onPress={onNext}>Finish setup</Next>
      </div>
      <p className="welcome-small">Your rough cut is a film already, and it stays as it is.</p>
    </>
  );
}
