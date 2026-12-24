type AudioSession = { type: string };

/** Only Safari and the Mac app have one. */
const sessionOf = (): AudioSession | undefined => (navigator as Navigator & { audioSession?: AudioSession }).audioSession;

/** What it goes back to when no microphone is on any more. */
let after = "";
/** Two for a moment, when he stops and goes right on. */
let microphones = 0;

/** For a film with sound. Without this, the mute switch on an iPhone silences Web Audio. */
export function claimSpeakers(): void {
  const session = sessionOf();
  if (!session) return;
  // Taking it now would cut him off in the middle of a sentence.
  if (microphones === 0) session.type = "playback";
  else after = "playback";
}

/** Call it before asking for the microphone, which WebKit refuses to a page that claimed the speakers. Then call what it returns, once. */
export function lendToMicrophone(): () => void {
  const session = sessionOf();
  if (!session) return () => undefined;
  if (microphones === 0) after = session.type;
  microphones += 1;
  session.type = "auto";
  return () => {
    microphones -= 1;
    if (microphones === 0) session.type = after;
  };
}
