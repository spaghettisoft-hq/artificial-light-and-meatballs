# Design

| Layer | Used for | Source |
| --- | --- | --- |
| **Product** | Every screen, control and document in the app | The tokens in `apps/web/src/theme` and the controls in `apps/web/src/ui` |
| **Studio identity** | App icon, launch and empty states, title cards, end cards, slates | The mark in `brand/mark` |

The interface stays calm and the art carries the joke. Never put meatballs behind text, on buttons or in tables.

## Studio identity

The Projectionist is a meatball built into a film projector: two reels on top, a long silver lens, a small red eye. The studio's name sits inside the beam, "ARTIFICIAL LIGHT" in white, a small "AND", and "MEATBALLS" in blue.

- Light always comes from the lens. The red eye stays.
- Use "and" in the full name.
- At 32 pixels and below, drop the legs, rivets and stars. Keep the reels, ball and beam.
- Set the name in Bebas Neue.
- Draw original artwork. Do not imitate another studio's logo or a film franchise.

The masters are in `brand/mark/c`, and `node scripts/export-icons.mjs` makes every size.

## Product

- Themes: `studio-dark` (default), `studio-parchment` and `obsidian-silver`. Each defines the same tokens, and a test checks.
- Fonts: Hubot Sans for titles, Mona Sans for body, JetBrains Mono for timecode, cost and IDs.
- Status always has a word, never only a color.
- Media sits on a neutral black field with no tint, glow or rounded crop, so color and framing can be judged.
- Timecode reads `m:ss:ff` everywhere, and every timecode is a link to that frame.
- Respect reduced motion. Never autoplay sound.
- Layouts must work at 390, 834, 1200 and 1728 pixels wide.

## Tokens

`apps/web/src/theme/tokens.css` has the palettes, type, spacing, corners and motion, and `alm.css` the studio's own, such as the stage and the beam. **Their names and values are frozen.** Use them, and don't add one for a single screen. A change to a token is a design change: it goes in a pull request of its own, with pictures of all three themes.

| Need | Use |
| --- | --- |
| Color | `--alm-bg-*`, `--alm-text-primary`, `-secondary` and `-muted`, `--alm-accent-*`, `--alm-border-*`. No color literals outside `src/theme`, `src/art` and the film itself |
| Pictures and film | `--alm-stage` and its family. Neutral black in every theme |
| Text size | `--alm-text-*` |
| Space and corners | `--alm-space-*` and `--alm-radius-*` |
| Movement | `springs` from `src/motion`, or `--alm-motion-fast`, `-med` and `-slow` with `--alm-ease` |
