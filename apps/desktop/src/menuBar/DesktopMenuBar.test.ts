import {
  type AriState,
  type ClientSettings,
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { beforeEach, type Mock, vi } from "vite-plus/test";

const native = vi.hoisted(() => ({
  trays: [] as Array<{
    image: { path: string | null; template: boolean };
    destroy: Mock;
  }>,
  register: vi.fn((_accelerator: string, _callback: () => void) => true),
  unregister: vi.fn(),
  notifications: [] as Array<{
    options: { title: string; subtitle?: string; body: string };
    listeners: Map<string, () => void>;
  }>,
  rendered: Promise.withResolvers<void>(),
  shown: Promise.withResolvers<void>(),
}));

vi.mock("electron", () => {
  const image = (path: string | null) => ({
    path,
    template: false,
    setTemplateImage(this: { template: boolean }, on: boolean) {
      this.template = on;
    },
  });
  class Tray {
    image: { path: string | null; template: boolean };
    setImage(next: { path: string | null; template: boolean }) {
      this.image = next;
    }
    setToolTip = vi.fn();
    setContextMenu = () => native.rendered.resolve();
    destroy = vi.fn();
    constructor(initial: { path: string | null; template: boolean }) {
      this.image = initial;
      native.trays.push(this);
    }
  }
  class Notification {
    static isSupported = () => true;
    listeners = new Map<string, () => void>();
    readonly options: { title: string; subtitle?: string; body: string };
    constructor(options: { title: string; subtitle?: string; body: string }) {
      this.options = options;
      native.notifications.push(this);
    }
    on(event: string, listener: () => void) {
      this.listeners.set(event, listener);
      return this;
    }
    show() {
      native.shown.resolve();
    }
  }
  return {
    Tray,
    Notification,
    Menu: { buildFromTemplate: () => ({ on: () => undefined }) },
    nativeImage: { createFromPath: image, createEmpty: () => image(null) },
    globalShortcut: { register: native.register, unregister: native.unregister },
  };
});

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopWebLinks from "../app/DesktopWebLinks.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopMenuBarFeed from "./DesktopMenuBarFeed.ts";
import * as DesktopMenuBar from "./DesktopMenuBar.ts";

beforeEach(() => {
  vi.clearAllMocks();
  native.trays.length = 0;
  native.notifications.length = 0;
  native.rendered = Promise.withResolvers<void>();
  native.shown = Promise.withResolvers<void>();
  native.register.mockReturnValue(true);
});

const settings = (ariMenuBarEnabled: boolean): ClientSettings => ({
  ...DEFAULT_CLIENT_SETTINGS,
  ariMenuBarEnabled,
});

const relayState = (inbox: NonNullable<AriState["relay"]["inbox"]>): AriState => ({
  host: "mac",
  version: "0.40.0",
  account: "Ada",
  relay: {
    state: "ok",
    stale: false,
    serviceInstalled: true,
    serviceRunning: true,
    listeningAt: "2026-11-30T10:00:00Z",
    t3ExpiresAt: null,
    held: 0,
    boundHeld: 0,
    senders: [],
    broken: false,
    fixCommand: null,
    inbox,
    failures: [],
  },
});

const environmentId = EnvironmentId.make("env-1");

const layerTest = (input: {
  readonly platform: NodeJS.Platform;
  readonly updates?: Stream.Stream<DesktopMenuBarFeed.MenuBarFeedUpdate>;
  readonly saved?: Option.Option<ClientSettings>;
  readonly onLink?: (url: string) => void;
}) =>
  DesktopMenuBar.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(
          DesktopEnvironment.DesktopEnvironment,
          DesktopEnvironment.DesktopEnvironment.of({
            platform: input.platform,
            displayName: "Ari Code",
            stateDir: "/state",
            isDevelopment: false,
          } as DesktopEnvironment.DesktopEnvironment["Service"]),
        ),
        Layer.succeed(
          DesktopClientSettings.DesktopClientSettings,
          DesktopClientSettings.DesktopClientSettings.of({
            get: Effect.succeed(input.saved ?? Option.none()),
            set: () => Effect.void,
          }),
        ),
        Layer.succeed(
          DesktopMenuBarFeed.DesktopMenuBarFeed,
          DesktopMenuBarFeed.DesktopMenuBarFeed.of({ updates: input.updates ?? Stream.never }),
        ),
        Layer.succeed(
          DesktopAssets.DesktopAssets,
          DesktopAssets.DesktopAssets.of({
            iconPaths: Effect.die("unused"),
            resolveResourcePath: (fileName) => Effect.succeedSome(`/resources/${fileName}`),
          }),
        ),
        Layer.succeed(
          ElectronTheme.ElectronTheme,
          ElectronTheme.ElectronTheme.of({
            shouldUseDarkColors: Effect.succeed(true),
            setSource: () => Effect.void,
            onUpdated: () => Effect.void,
          }),
        ),
        Layer.succeed(DesktopWindow.DesktopWindow, {
          activate: Effect.void,
          dispatchMenuAction: () => Effect.void,
        } as unknown as DesktopWindow.DesktopWindow["Service"]),
        Layer.succeed(DesktopWebLinks.DesktopWebLinks, {
          receive: (url) => Effect.sync(() => input.onLink?.(url)),
          setRendererReady: () => Effect.void,
        }),
        Layer.succeed(ElectronApp.ElectronApp, {} as ElectronApp.ElectronApp["Service"]),
        Layer.succeed(ElectronShell.ElectronShell, {} as ElectronShell.ElectronShell["Service"]),
        FileSystem.layerNoop({
          readFileString: (path) =>
            Effect.fail(
              PlatformError.systemError({
                _tag: "NotFound",
                module: "FileSystem",
                method: "readFileString",
                pathOrDescriptor: path,
              }),
            ),
          makeDirectory: () => Effect.void,
          writeFileString: () => Effect.void,
          rename: () => Effect.void,
        }),
        Path.layer,
      ),
    ),
  );

it.effect("shows the tray and thread search hotkey only while the menu bar is on", () =>
  Effect.gen(function* () {
    const menuBar = yield* DesktopMenuBar.DesktopMenuBar;
    yield* menuBar.start;
    expect(native.trays).toHaveLength(1);
    expect(native.trays[0]!.image).toMatchObject({
      path: "/resources/menuBar/ari-idleTemplate.png",
      template: true,
    });
    expect(native.register).toHaveBeenCalledWith(
      DesktopMenuBar.THREAD_SEARCH_ACCELERATOR,
      expect.any(Function),
    );

    yield* menuBar.configure(settings(false));
    expect(native.trays[0]!.destroy).toHaveBeenCalledOnce();
    expect(native.unregister).toHaveBeenCalledWith(DesktopMenuBar.THREAD_SEARCH_ACCELERATOR);

    yield* menuBar.configure(settings(false));
    yield* menuBar.configure(settings(true));
    expect(native.trays).toHaveLength(2);
    expect(native.register).toHaveBeenCalledTimes(2);
  }).pipe(Effect.provide(layerTest({ platform: "darwin" }))),
);

it.effect("leaves an unavailable hotkey alone on teardown", () =>
  Effect.gen(function* () {
    native.register.mockReturnValue(false);
    const menuBar = yield* DesktopMenuBar.DesktopMenuBar;
    yield* menuBar.start;
    yield* menuBar.configure(settings(false));
    expect(native.unregister).not.toHaveBeenCalled();
  }).pipe(Effect.provide(layerTest({ platform: "darwin" }))),
);

it.effect("does nothing off macOS", () =>
  Effect.gen(function* () {
    yield* (yield* DesktopMenuBar.DesktopMenuBar).start;
    expect(native.trays).toHaveLength(0);
    expect(native.register).not.toHaveBeenCalled();
  }).pipe(Effect.provide(layerTest({ platform: "linux" }))),
);

it.effect(
  "opens an earlier pending notification in the thread that later received the message",
  () =>
    Effect.gen(function* () {
      const updates = yield* Queue.unbounded<DesktopMenuBarFeed.MenuBarFeedUpdate>();
      const link = Promise.withResolvers<string>();
      const message = {
        id: "m1",
        conversationId: "c1",
        from: "Claudio",
        preview: "Can you look at the tiles?",
        status: "delivered" as const,
        threadId: ThreadId.make("thread-1"),
        createdAt: "2026-11-30T10:00:00Z",
      };
      yield* Effect.gen(function* () {
        yield* (yield* DesktopMenuBar.DesktopMenuBar).start;
        yield* Queue.offer(updates, { _tag: "ari", environmentId, state: relayState([]) });
        yield* Queue.offer(updates, {
          _tag: "ari",
          environmentId,
          state: relayState([{ ...message, status: "pending", threadId: null }]),
        });
        yield* Effect.promise(() => native.shown.promise);

        expect(native.notifications.map((notification) => notification.options)).toEqual([
          { title: "Claudio", subtitle: "Ari relay", body: "Can you look at the tiles?" },
        ]);
        expect(native.trays[0]!.image).toMatchObject({
          path: "/resources/menuBar/ari-newMessages-dark.png",
          template: false,
        });
        native.rendered = Promise.withResolvers<void>();
        yield* Queue.offer(updates, { _tag: "ari", environmentId, state: relayState([message]) });
        yield* Effect.promise(() => native.rendered.promise);
        native.notifications[0]!.listeners.get("click")!();
        expect(yield* Effect.promise(() => link.promise)).toBe("t3code://threads/env-1/thread-1");
      }).pipe(
        Effect.provide(
          layerTest({
            platform: "darwin",
            updates: Stream.fromQueue(updates),
            onLink: link.resolve,
          }),
        ),
      );
    }),
);

it.effect("stays off when the saved setting turned it off", () =>
  Effect.gen(function* () {
    yield* (yield* DesktopMenuBar.DesktopMenuBar).start;
    expect(native.trays).toHaveLength(0);
  }).pipe(Effect.provide(layerTest({ platform: "darwin", saved: Option.some(settings(false)) }))),
);
