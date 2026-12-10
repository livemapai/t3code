#!/usr/bin/env node

// Renders the macOS menu bar icon into apps/desktop/resources/menuBar: the Ari wordmark as a
// template image, which macOS tints for the menu bar. The new-message and failure dots beside it are
// coloured tray titles, see menuBarTitle in apps/desktop/src/menuBar/ariMenuBarModel.ts.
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

// In points; the menu bar is 22–24 points tall.
const LOGO_HEIGHT = 14;
const PADDING = 2;
// macOS tints a template image itself: only its alpha counts. The name must end in "Template".
const ICON_NAME = "ari-wordmarkTemplate";

function iconSvg(input: {
  readonly bodyPath: string;
  readonly dotPath: string;
  readonly markWidth: number;
  readonly markHeight: number;
  readonly pixelScale: number;
}) {
  const scale = LOGO_HEIGHT / input.markHeight;
  const logoWidth = input.markWidth * scale;
  const width = Math.ceil(logoWidth);
  const height = LOGO_HEIGHT + 2 * PADDING;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width * input.pixelScale}" height="${height * input.pixelScale}" viewBox="0 0 ${width} ${height}">
<g transform="translate(${(width - logoWidth) / 2} ${PADDING}) scale(${scale})">
  <path d="${input.bodyPath}" fill="#000000"/>
  <path d="${input.dotPath}" fill="#000000"/>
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
  for (const pixelScale of [1, 2]) {
    const svg = iconSvg({
      bodyPath: body,
      dotPath: dot,
      markWidth: Number(viewBox[1]),
      markHeight: Number(viewBox[2]),
      pixelScale,
    });
    const png = yield* Effect.promise(() => sharp(Buffer.from(svg)).png().toBuffer());
    const fileName = `${ICON_NAME}${pixelScale === 1 ? "" : `@${pixelScale}x`}.png`;
    yield* fs.writeFile(path.join(outputDirectory, fileName), png);
    yield* Console.log(`${OUTPUT_DIRECTORY}/${fileName}`);
  }
});

if (import.meta.main) {
  exportAriTrayIcons.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
