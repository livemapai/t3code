import { INITIAL_VOICE_MODE_STATE, type VoiceModeState } from "@t3tools/client-runtime/voice-mode";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const controls = vi.hoisted(() => ({
  listen: vi.fn<(handler: (event: { source: string; target: string }) => void) => void>(),
  setMuted: vi.fn(),
  stop: vi.fn(),
}));
vi.mock("expo-widgets", () => ({ addUserInteractionListener: controls.listen }));
const factory = vi.hoisted(() => ({
  dismissEnded: vi.fn(),
  getInstances: vi.fn(),
  start: vi.fn(),
}));
vi.mock("expo-constants", () => ({ default: { expoConfig: {} } }));
vi.mock("gt-react-native", () => ({ msg: (text: string) => text }));
vi.mock("../../i18n/messages", () => ({ m: (text: string) => text }));
vi.mock("../../widgets/VoiceConversation", () => ({ default: factory }));
import { observeVoiceLiveActivity } from "./voiceLiveActivity.ios";

const active = {
  ...INITIAL_VOICE_MODE_STATE,
  phase: "active",
  target: { environmentId: "environment", threadId: "thread" },
} satisfies VoiceModeState;

async function observe(initial: VoiceModeState = INITIAL_VOICE_MODE_STATE) {
  let publish = (_: VoiceModeState) => {};
  await observeVoiceLiveActivity({
    getState: () => initial,
    setMuted: controls.setMuted,
    stop: controls.stop,
    subscribe(listener) {
      publish = listener;
      return () => {};
    },
  });
  return publish;
}

beforeEach(() => {
  vi.resetAllMocks();
  factory.getInstances.mockReturnValue([]);
});

it("shows one indicator for the active call, updates mute, and dismisses it on end", async () => {
  const orphan = { end: vi.fn().mockResolvedValue(undefined) };
  factory.getInstances.mockReturnValue([orphan]);
  const activity = {
    update: vi.fn().mockResolvedValue(undefined),
    end: vi.fn().mockResolvedValue(undefined),
  };
  factory.start.mockReturnValue(activity);
  const publish = await observe();
  expect(orphan.end).toHaveBeenCalledWith("immediate");
  publish({ ...active, phase: "connecting" });
  expect(factory.start).not.toHaveBeenCalled();
  publish(active);
  publish({ ...active, captions: [{ role: "user", text: "private", final: false }] });
  expect(factory.start.mock.calls).toEqual([
    [
      {
        muted: false,
        title: "Voice",
        status: "Listening",
        muteLabel: "Mute",
        endLabel: "End call",
      },
    ],
  ]);
  expect(activity.update).not.toHaveBeenCalled();
  publish({ ...active, muted: true });
  await vi.waitFor(() =>
    expect(activity.update).toHaveBeenCalledWith({
      muted: true,
      title: "Voice",
      status: "Muted",
      muteLabel: "Unmute",
      endLabel: "End call",
    }),
  );
  publish(INITIAL_VOICE_MODE_STATE);
  expect(activity.end).toHaveBeenCalledWith("immediate");
});

it("handles an already active call and tolerates Live Activities being disabled", async () => {
  factory.start.mockImplementation(() => {
    throw new Error("disabled");
  });
  const publish = await observe(active);
  publish({ ...active, muted: true });
  expect(factory.start).toHaveBeenCalledTimes(1);
  publish(INITIAL_VOICE_MODE_STATE);
  publish(active);
  expect(factory.start).toHaveBeenCalledTimes(2);
});

it("handles only controls from the current call and ignores stale buttons after hang-up", async () => {
  factory.start.mockReturnValue({
    getId: () => "current",
    end: vi.fn().mockResolvedValue(undefined),
  });
  const publish = await observe(active);
  const press = controls.listen.mock.calls[0]![0];
  press({ source: "other", target: "end" });
  expect(controls.stop).not.toHaveBeenCalled();
  press({ source: "current", target: "mute" });
  press({ source: "current", target: "unmute" });
  expect(controls.setMuted.mock.calls).toEqual([[true], [false]]);
  press({ source: "current", target: "end" });
  publish(INITIAL_VOICE_MODE_STATE);
  press({ source: "current", target: "end" });
  expect(controls.stop).toHaveBeenCalledTimes(1);
});
