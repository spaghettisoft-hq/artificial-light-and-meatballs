import { countOf } from "../cards/OtherWays";
import { otherWays } from "../cards/ways";
import { moveTo } from "../shell/router";
import type { Scene } from "../story/read";
import { BareButton } from "../ui/Button";
import { ArrowLeftRight } from "../ui/icons";

/** Says that a scene could go another way as well. The card is where he sees them. */
export function WaysMark({ scene, name }: { scene: Scene; name: string }) {
  const ways = otherWays(scene);
  if (ways.length === 0) return null;
  const words = `${countOf(ways)} this could go`;
  return (
    <BareButton type="button" className="ways-mark data" data-tip={words} aria-label={`${name}: ${words}`} tabIndex={-1} onClick={() => moveTo({ view: "cards", card: scene.id })}>
      <ArrowLeftRight />
      {ways.length}
    </BareButton>
  );
}
