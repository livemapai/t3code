// @effect-diagnostics nodeBuiltinImport:off - electron-builder invokes this hook directly.
import * as NodePath from "node:path";
import { sign as signApplication, type SignOptions } from "@electron/osx-sign";

export default async function sign(options: SignOptions): Promise<void> {
  const helper = NodePath.join(
    options.app,
    "Contents",
    "Frameworks",
    `${NodePath.basename(options.app, ".app")} Helper.app`,
  );

  await signApplication({
    ...options,
    batchCodesignCalls: true,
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
