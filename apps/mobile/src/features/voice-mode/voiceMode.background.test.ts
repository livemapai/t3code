import { expect, it, vi } from "vite-plus/test";

const device = vi.hoisted(() => ({
  platform: "ios",
  service: {} as object | null,
  change: (_state: string) => {},
}));
vi.mock("react-native", () => ({
  Alert: {},
  AppState: {
    addEventListener: (_: string, change: typeof device.change) => {
      device.change = change;
    },
  },
  NativeModules: {},
  Platform: {
    get OS() {
      return device.platform;
    },
  },
}));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => device.service }));
vi.mock("./voiceAudio", () => ({ setVoiceAudioActive: vi.fn() }));
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: {} }));
vi.mock("../../i18n/messages", () => ({ m: (text: string) => text }));

it.each([
  ["ios", false, "active", false],
  ["android", true, "active", false],
  ["android", false, "active", true],
  ["ios", false, "connecting", true],
  ["android", true, "connecting", true],
] as const)(
  "handles backgrounding on %s (service %s, phase %s)",
  async (platform, hasService, phase, shouldStop) => {
    vi.resetModules();
    device.platform = platform;
    device.service = hasService ? {} : null;
    const { voiceMode } = await import("./voiceMode");
    vi.spyOn(voiceMode, "getState").mockReturnValue({ ...voiceMode.getState(), phase });
    const stop = vi.spyOn(voiceMode, "stop");
    device.change("background");
    device.change("active");
    expect(stop).toHaveBeenCalledTimes(shouldStop ? 1 : 0);
  },
);
