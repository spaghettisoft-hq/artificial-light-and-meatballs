import { Next } from "../Next";

/** Where the writers come in. Connecting one here is next, and until then the step is passed over. */
export function Writer({ onNext }: { onNext: () => void }) {
  return (
    <>
      <h1>Grow it to three scenes.</h1>
      <p>Writers can add to your film, and they need an AI account of yours for that. Go on without them for now. They’re under Write in your film whenever you want them, and nothing is sent to anybody before that.</p>
      <div className="welcome-ways">
        <Next onPress={onNext}>Skip for now</Next>
      </div>
    </>
  );
}
