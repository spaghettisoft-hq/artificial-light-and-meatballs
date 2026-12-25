# The mark

Three takes on the projector meatball. Open `sheet.html`, or look at `sheet.png`.

| Take | Idea |
| --- | --- |
| `a` The Projectionist | The whole character from the side, painted. |
| `b` Full Beam | Flat enamel. The name is cut into the light and grows with it. |
| `c` Close-Up | He turns the lens on you. The current default. |

**To switch the app icon,** change `take` in `mark.json`, then run:

```sh
npm ci --prefix brand
node scripts/export-icons.mjs
```

That writes the browser icons to `apps/web/public` and `ALM.icns` to `brand/icons`.

- `build/` draws the masters. Edit the drawing code, not the SVG files, then run `npm run build --prefix brand` and `npm run sheet --prefix brand`.
- `icon-32.svg` and `icon-16.svg` are separate, simpler drawings. The exporter uses them at 32 px and below.
- Use the exported PNGs for takes A and C, not `icon.svg`, wherever the exact look matters. Their meat texture is an SVG lighting filter, and Safari draws it coarser than Chrome.
- `lockup.svg` is for dark grounds and `lockup-light.svg` is for light ones. Take B carries its own light, so one file does both.
- `build/projectionist.mjs` draws take C once more for the app, in parts that move, and writes `apps/web/src/art/projectionist-rig.ts`. Run it after a change to `build/c.mjs` or `build/lib.mjs`. A test in the web app fails until then.
- `mono.svg` takes its color from `currentColor`.
