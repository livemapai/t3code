// oxlint-disable effecttsgo/node-builtin-import -- osx-sign calls `ignore` synchronously.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { sign as signApplication, type SignOptions } from "@electron/osx-sign";

const DATA_DIRECTORIES = [
  "/Contents/Resources/server-compile-cache/",
  "/Contents/Resources/app.asar.unpacked/apps/server/dist/client/assets/",
];

// Thin and universal Mach-O magic numbers in either byte order.
const MACH_O_MAGICS = new Set([
  0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca,
]);

function isMachO(file: string): boolean {
  const descriptor = NodeFS.openSync(file, "r");
  try {
    const magic = Buffer.alloc(4);
    return (
      NodeFS.readSync(descriptor, magic, 0, 4, 0) === 4 && MACH_O_MAGICS.has(magic.readUInt32BE())
    );
  } finally {
    NodeFS.closeSync(descriptor);
  }
}

// osx-sign gives every binary-looking file its own timestamped signature. The app's signature
// already seals its resources, so hundreds of data files only cost about 35s per build.
function isSealedDataFile(file: string): boolean {
  return DATA_DIRECTORIES.some((directory) => file.includes(directory)) && !isMachO(file);
}

export default async function sign(options: SignOptions): Promise<void> {
  const helper = NodePath.join(
    options.app,
    "Contents",
    "Frameworks",
    `${NodePath.basename(options.app, ".app")} Helper.app`,
  );

  const { ignore } = options;
  await signApplication({
    ...options,
    batchCodesignCalls: true,
    ignore: (file) =>
      isSealedDataFile(file) ||
      (typeof ignore === "function"
        ? ignore(file)
        : [ignore ?? []].flat().some((pattern) => file.match(pattern) !== null)),
    optionsForFile(filePath, context) {
      const fileOptions = options.optionsForFile?.(filePath, context);
      // Chromium captures audio in its utility helper. The main app also needs the entitlement
      // when it is signed without the passkey profile's custom entitlements.
      if (filePath === helper || (filePath === options.app && !options.provisioningProfile)) {
        return {
          ...fileOptions,
          entitlements: [
            "com.apple.security.cs.allow-jit",
            "com.apple.security.cs.allow-unsigned-executable-memory",
            "com.apple.security.cs.disable-library-validation",
            "com.apple.security.device.audio-input",
          ],
        };
      }
      return fileOptions ?? {};
    },
  });
}
