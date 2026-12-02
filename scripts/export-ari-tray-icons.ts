#!/usr/bin/env node

// Renders the macOS menu bar icons into apps/desktop/resources/menuBar: the Ari wordmark, whose
// "i" dot turns yellow for new relay messages and red when something failed.
// Run with `node scripts/export-ari-tray-icons.ts`.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import sharp from "sharp";

const MARK_SOURCE = "assets/livemap/ari-mark.svg";
const OUTPUT_DIRECTORY = "apps/desktop/resources/menuBar";

const WHITE = "#ffffff";
const PLUM = "#211a2a";
const YELLOW = "#f6f261";
const RED = "#ff453a";
// In points; the menu bar is 22–24 points tall.
const LOGO_HEIGHT = 14;
const PADDING = 2;
// Yellow on a light menu bar is about 1.1:1, so the dot gets a plum ring this wide, in points.
const RING_WIDTH = 0.9;

interface Variant {
  readonly name: string;
  readonly body: string;
  readonly dot: string;
  readonly ring?: string;
}

const VARIANTS: ReadonlyArray<Variant> = [
  // macOS tints a template image itself: only its alpha counts.
  { name: "ari-idleTemplate", body: "#000000", dot: "#000000" },
  { name: "ari-newMessages-dark", body: WHITE, dot: YELLOW },
  { name: "ari-newMessages-light", body: PLUM, dot: YELLOW, ring: PLUM },
  { name: "ari-error-dark", body: WHITE, dot: RED },
  { name: "ari-error-light", body: PLUM, dot: RED },
];

function iconSvg(input: {
  readonly bodyPath: string;
  readonly dotPath: string;
  readonly variant: Variant;
  readonly markWidth: number;
  readonly markHeight: number;
  readonly pixelScale: number;
}) {
  const scale = LOGO_HEIGHT / input.markHeight;
  const logoWidth = input.markWidth * scale;
  const width = Math.ceil(logoWidth);
  const height = LOGO_HEIGHT + 2 * PADDING;
  const { variant } = input;
  const ring = variant.ring
    ? `<path d="${input.dotPath}" fill="none" stroke="${variant.ring}" stroke-width="${(2 * RING_WIDTH) / scale}"/>`
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width * input.pixelScale}" height="${height * input.pixelScale}" viewBox="0 0 ${width} ${height}">
<g transform="translate(${(width - logoWidth) / 2} ${PADDING}) scale(${scale})">
  <path d="${input.bodyPath}" fill="${variant.body}"/>
  ${ring}
  <path d="${input.dotPath}" fill="${variant.dot}"/>
</g>
</svg>`;
}

const exportAriTrayIcons = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repoRoot = path.resolve(import.meta.dirname, "..");

  const markSvg = yield* fs.readFileString(path.join(repoRoot, MARK_SOURCE));
  const viewBox = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(markSvg);
  const [body, dot] = Array.from(markSvg.matchAll(/\sd="([^"]+)"/g), (match) => match[1]!);
  if (!viewBox || body === undefined || dot === undefined) {
    return yield* Effect.die(
      new Error(`${MARK_SOURCE} needs a 0-origin viewBox, the body path and the dot path.`),
    );
  }

  const outputDirectory = path.join(repoRoot, OUTPUT_DIRECTORY);
  yield* fs.makeDirectory(outputDirectory, { recursive: true });
  for (const variant of VARIANTS) {
    for (const pixelScale of [1, 2]) {
      const svg = iconSvg({
        bodyPath: body,
        dotPath: dot,
        variant,
        markWidth: Number(viewBox[1]),
        markHeight: Number(viewBox[2]),
        pixelScale,
      });
      const png = yield* Effect.promise(() => sharp(Buffer.from(svg)).png().toBuffer());
      const fileName = `${variant.name}${pixelScale === 1 ? "" : `@${pixelScale}x`}.png`;
      yield* fs.writeFile(path.join(outputDirectory, fileName), png);
      yield* Console.log(`${OUTPUT_DIRECTORY}/${fileName}`);
    }
  }
});

if (import.meta.main) {
  exportAriTrayIcons.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
