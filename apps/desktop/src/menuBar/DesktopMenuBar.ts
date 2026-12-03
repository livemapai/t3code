import {
  type AriRelayInboxItem,
  type ClientSettings,
  DEFAULT_CLIENT_SETTINGS,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { promptLinkDeepLink } from "@t3tools/shared/promptLinks";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as Electron from "electron";
import { msg } from "gt-i18n";

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopWebLinks from "../app/DesktopWebLinks.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import { getDesktopScheme } from "../electron/ElectronProtocol.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import { m, onLocaleChange } from "../i18n/messages.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import {
  acknowledgeMenuBar,
  applySnapshot,
  EMPTY_MENU_BAR_MEMORY,
  inboxItemUrl,
  initialMenuBarModel,
  type ListenerProblem,
  MenuBarMemory,
  type MenuBarEvent,
  menuBarIconFile,
  menuBarIndicator,
  relayPageUrl,
  sendFailureUrl,
} from "./ariMenuBarModel.ts";
import * as DesktopMenuBarFeed from "./DesktopMenuBarFeed.ts";
import {
  applyShellItem,
  emptyMenuBarShell,
  type MenuBarThreadGroup,
  type MenuBarThreadStatus,
  menuBarThreadView,
  sameThreadGroups,
} from "./menuBarThreads.ts";

export const THREAD_SEARCH_ACCELERATOR = "CommandOrControl+Alt+Shift+/";
const MENU_BAR_MEMORY_FILE = "ari-menu-bar.json";
const INBOX_ITEMS = 8;
const MENU_LABEL_LENGTH = 70;
// Shown notifications are kept so their click handlers survive garbage collection.
const KEPT_NOTIFICATIONS = 20;
// Product and command names stay as they are in every language.
const ARI = "Ari";
const ARI_CLI = "ari";
// The sidebar's status dot colours (Tailwind 500s); approvals and questions share amber.
const STATUS_DOT_RGB: Record<MenuBarThreadStatus, readonly [number, number, number]> = {
  running: [14, 165, 233],
  approval: [245, 158, 11],
  input: [245, 158, 11],
  failed: [239, 68, 68],
  completed: [16, 185, 129],
};
// A 12pt square drawn at 2x holding an 8pt dot.
const DOT_IMAGE_PX = 24;
const DOT_RADIUS_PX = 8;
const MENU_BAR_ICON_FILES = [
  menuBarIconFile("idle", false),
  menuBarIconFile("newMessages", true),
  menuBarIconFile("newMessages", false),
  menuBarIconFile("error", true),
  menuBarIconFile("error", false),
];

const MenuBarMemoryJson = Schema.fromJsonString(MenuBarMemory);
const decodeMemory = Schema.decodeEffect(MenuBarMemoryJson);
const encodeMemory = Schema.encodeEffect(MenuBarMemoryJson);

export class DesktopMenuBar extends Context.Service<
  DesktopMenuBar,
  {
    /** Applies the saved client settings; the menu bar is on by default. */
    readonly start: Effect.Effect<void>;
    readonly configure: (settings: ClientSettings) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/menuBar/DesktopMenuBar") {}

type MenuBarActionServices =
  | DesktopWindow.DesktopWindow
  | DesktopWebLinks.DesktopWebLinks
  | ElectronApp.ElectronApp
  | ElectronShell.ElectronShell;

const { logInfo, logWarning, logError } = makeComponentLogger("desktop-menu-bar");

const truncate = (label: string) =>
  label.length > MENU_LABEL_LENGTH ? `${label.slice(0, MENU_LABEL_LENGTH - 1)}…` : label;

function problemText(problem: ListenerProblem, appName: string) {
  const [title, detail] = (() => {
    switch (problem.kind) {
      case "ariMissing":
        return [
          m(msg`${{ cli: ARI_CLI }} is not installed`),
          m(
            msg`The ${{ ari: ARI }} relay needs ${{ cli: ARI_CLI }}, the ${{ ari: ARI }} command line tool.`,
          ),
        ];
      case "signedOut":
        return [
          m(msg`Signed out of ${{ ari: ARI }}`),
          m(msg`Relay messages are not delivered to ${{ appName }} until you sign in again.`),
        ];
      case "unsupported":
        return [
          m(msg`${{ cli: ARI_CLI }} is out of date`),
          m(msg`This version of ${{ cli: ARI_CLI }} is too old for the relay in ${{ appName }}.`),
        ];
      case "forbidden":
        return [
          m(msg`${{ ari: ARI }} relay access denied`),
          m(msg`${{ ari: ARI }} does not let this account read the relay.`),
        ];
      case "notInstalled":
        return [
          m(msg("No relay listener on this Mac")),
          m(msg`Messages to you are not delivered into ${{ appName }} threads.`),
        ];
      case "stopped":
        return [
          m(msg("Relay listener stopped")),
          m(msg("The listener service is installed but not running.")),
        ];
      case "notListening":
        return [
          m(msg("Relay listener not checking the inbox")),
          m(msg("The listener service runs, but has not checked the inbox recently.")),
        ];
      case "unreachable":
        return [
          m(msg`Cannot reach the ${{ ari: ARI }} relay`),
          m(
            msg`${{ cli: ARI_CLI }} could not reach ${{ ari: ARI }}; the menu shows what it saw last.`,
          ),
        ];
    }
  })();
  const fix =
    problem.fixCommand === null
      ? null
      : m(msg`To fix it, run ${{ command: problem.fixCommand }} in Terminal.`);
  return { title, detail, fix };
}

function inboxItemLabel(item: AriRelayInboxItem, unseen: boolean) {
  const label =
    item.status === "held"
      ? m(msg`${{ from: item.from }} (waits for your approval): ${{ preview: item.preview }}`)
      : m(
          msg({
            context: "relay message sender and its first line",
          })`${{ from: item.from }}: ${{ preview: item.preview }}`,
        );
  return truncate(`${unseen ? "● " : ""}${label}`);
}

function threadStatusLabel(status: MenuBarThreadStatus) {
  switch (status) {
    case "approval":
      return m(msg("Pending Approval"));
    case "input":
      return m(msg("Awaiting Input"));
    case "failed":
      return m(msg({ context: "thread status" })`Failed`);
    case "completed":
      return m(msg({ context: "thread status: finished, not opened since" })`Completed`);
    case "running":
      return m(msg({ context: "thread status" })`Working`);
  }
}

/** Native menus take images, not styles, so each status dot is drawn as a bitmap. */
function statusDotImage([red, green, blue]: readonly [number, number, number]) {
  const pixels = Buffer.alloc(DOT_IMAGE_PX * DOT_IMAGE_PX * 4);
  const center = DOT_IMAGE_PX / 2;
  for (let y = 0; y < DOT_IMAGE_PX; y += 1) {
    for (let x = 0; x < DOT_IMAGE_PX; x += 1) {
      // How much of the pixel the circle covers, which antialiases its rim.
      const coverage = Math.min(
        1,
        Math.max(0, DOT_RADIUS_PX + 0.5 - Math.hypot(x + 0.5 - center, y + 0.5 - center)),
      );
      if (coverage === 0) continue;
      // BGRA with premultiplied alpha, the layout of `NativeImage.toBitmap()`.
      const offset = (y * DOT_IMAGE_PX + x) * 4;
      pixels[offset] = Math.round(blue * coverage);
      pixels[offset + 1] = Math.round(green * coverage);
      pixels[offset + 2] = Math.round(red * coverage);
      pixels[offset + 3] = Math.round(255 * coverage);
    }
  }
  return Electron.nativeImage.createFromBitmap(pixels, {
    width: DOT_IMAGE_PX,
    height: DOT_IMAGE_PX,
    scaleFactor: 2,
  });
}

function notificationContent(event: MenuBarEvent, appName: string) {
  switch (event._tag) {
    case "message":
      return {
        title: event.item.from,
        subtitle:
          event.item.status === "held"
            ? m(msg("Waits for your approval"))
            : m(msg`${{ ari: ARI }} relay`),
        body: event.item.preview,
      };
    case "failure":
      return event.failure.reason === "declined"
        ? {
            title: m(msg`Not delivered to ${{ to: event.failure.to }}`),
            subtitle: m(msg({ context: "relay message status" })`Declined`),
            body: event.failure.preview,
          }
        : {
            title: m(msg`Paused: message to ${{ to: event.failure.to }}`),
            subtitle: m(msg("Waits for their approval: the agents went back and forth")),
            body: event.failure.preview,
          };
    case "listener": {
      const text = problemText(event.problem, appName);
      return {
        title: text.title,
        subtitle: m(msg`${{ ari: ARI }} relay listener`),
        body: text.fix === null ? text.detail : `${text.detail}\n${text.fix}`,
      };
    }
  }
}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  const feed = yield* DesktopMenuBarFeed.DesktopMenuBarFeed;
  const assets = yield* DesktopAssets.DesktopAssets;
  const theme = yield* ElectronTheme.ElectronTheme;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context = yield* Effect.context<MenuBarActionServices>();
  const runFork = Effect.runForkWith(context);
  const appName = environment.displayName;
  const scheme = getDesktopScheme(environment.isDevelopment);
  const memoryPath = path.join(environment.stateDir, MENU_BAR_MEMORY_FILE);
  const configureMutex = yield* Semaphore.make(1);
  let active: Scope.Closeable | undefined;

  const runAction = <E>(action: string, effect: Effect.Effect<void, E, MenuBarActionServices>) =>
    runFork(
      effect.pipe(
        Effect.catchCause((cause) => logError("menu bar action failed", { action, cause })),
        Effect.withSpan("desktop.menuBar.action", { attributes: { action } }),
      ),
    );

  const openThread = Effect.fn("desktop.menuBar.openThread")(function* (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) {
    yield* (yield* DesktopWindow.DesktopWindow).activate;
    yield* (yield* DesktopWebLinks.DesktopWebLinks).receive(
      promptLinkDeepLink(`/${environmentId}/${threadId}`, scheme),
    );
  });
  const openExternal = (url: string) =>
    Effect.flatMap(Effect.service(ElectronShell.ElectronShell), (shell) => shell.openExternal(url));
  const dispatchMenuAction = (action: string) =>
    Effect.flatMap(Effect.service(DesktopWindow.DesktopWindow), (window) =>
      window.dispatchMenuAction(action, { reveal: true }),
    );
  const openInboxItem = (item: AriRelayInboxItem, environmentId: EnvironmentId | null) =>
    item.threadId !== null && environmentId !== null
      ? openThread(environmentId, item.threadId)
      : openExternal(inboxItemUrl(item));
  const eventAction = (event: MenuBarEvent, environmentId: EnvironmentId | null) => {
    switch (event._tag) {
      case "message":
        return openInboxItem(event.item, environmentId);
      case "failure":
        return openExternal(sendFailureUrl(event.failure));
      case "listener":
        return dispatchMenuAction("ari.openSettings");
    }
  };

  const readMemory = fileSystem.readFileString(memoryPath).pipe(
    Effect.flatMap(decodeMemory),
    Effect.catchCause((cause) =>
      Effect.as(
        logInfo("starting the menu bar without remembered messages", { cause }),
        EMPTY_MENU_BAR_MEMORY,
      ),
    ),
  );

  const startSession = Effect.gen(function* () {
    const sessionMutex = yield* Semaphore.make(1);
    const sessionScope = yield* Effect.scope;
    let model = initialMenuBarModel(yield* readMemory);
    let writtenMemory = yield* encodeMemory(model.memory).pipe(Effect.orElseSucceed(() => ""));
    let environmentId: EnvironmentId | null = null;
    const shell = emptyMenuBarShell();
    // Null until the shell's snapshot arrives, and again once the connection is lost.
    let shellEnvironmentId: EnvironmentId | null = null;
    let threadGroups: ReadonlyArray<MenuBarThreadGroup> = [];
    let snoozeWake: { readonly at: number; readonly fiber: Fiber.Fiber<void> } | null = null;
    let dark = yield* theme.shouldUseDarkColors;
    const shown = new Set<Electron.Notification>();
    yield* Effect.addFinalizer(() => Effect.sync(() => shown.clear()));

    const iconPaths = new Map<string, string>();
    for (const { fileName } of MENU_BAR_ICON_FILES) {
      const resolved = yield* assets
        .resolveResourcePath(fileName)
        .pipe(Effect.catchCause(() => Effect.succeedNone));
      if (Option.isSome(resolved)) iconPaths.set(fileName, resolved.value);
      else yield* logWarning("menu bar icon missing", { fileName });
    }
    const statusDots = new Map<MenuBarThreadStatus, Electron.NativeImage>();
    const statusDot = (status: MenuBarThreadStatus) => {
      let image = statusDots.get(status);
      if (image === undefined) {
        image = statusDotImage(STATUS_DOT_RGB[status]);
        statusDots.set(status, image);
      }
      return image;
    };
    const icon = () => {
      const { fileName, template } = menuBarIconFile(menuBarIndicator(model), dark);
      const iconPath = iconPaths.get(fileName);
      // Loads the @2x file next to it as well.
      const image =
        iconPath === undefined
          ? Electron.nativeImage.createEmpty()
          : Electron.nativeImage.createFromPath(iconPath);
      image.setTemplateImage(template);
      return image;
    };

    const tray = yield* Effect.acquireRelease(
      Effect.sync(() => new Electron.Tray(icon())),
      (tray) => Effect.sync(() => tray.destroy()),
    );

    const threadSearch = () => runAction("thread-search", dispatchMenuAction("ari.threadSearch"));
    const shortcutRegistered = yield* Effect.acquireRelease(
      Effect.sync(() => Electron.globalShortcut.register(THREAD_SEARCH_ACCELERATOR, threadSearch)),
      (registered) =>
        Effect.sync(() => {
          if (registered) Electron.globalShortcut.unregister(THREAD_SEARCH_ACCELERATOR);
        }),
    );
    if (!shortcutRegistered) {
      yield* logWarning("thread search shortcut is taken by another app", {
        accelerator: THREAD_SEARCH_ACCELERATOR,
      });
    }

    const menuTemplate = (): Electron.MenuItemConstructorOptions[] => {
      const state = model.state;
      const unseen = new Set(model.memory.unseen);
      const template: Electron.MenuItemConstructorOptions[] = [];
      const threadsEnvironmentId = shellEnvironmentId;
      if (threadsEnvironmentId === null) {
        template.push({ label: m(msg("Checking threads…")), enabled: false });
      } else if (threadGroups.length === 0) {
        template.push({ label: m(msg("No active threads")), enabled: false });
      } else {
        for (const group of threadGroups) {
          template.push({ type: "header", label: truncate(group.title) });
          for (const row of group.threads) {
            template.push({
              label: truncate(row.title),
              icon: statusDot(row.status),
              toolTip: threadStatusLabel(row.status),
              click: () => runAction("open-thread", openThread(threadsEnvironmentId, row.threadId)),
            });
          }
        }
      }

      template.push(
        { type: "separator" },
        {
          label:
            state?.account == null
              ? m(msg`${{ ari: ARI }} relay`)
              : m(msg`${{ ari: ARI }} relay · ${{ account: state.account }}`),
          enabled: false,
        },
      );
      if (model.problem !== null) {
        const text = problemText(model.problem, appName);
        template.push({ label: `⚠︎ ${text.title}`, enabled: false });
        template.push({ label: text.detail, enabled: false });
        if (text.fix !== null) template.push({ label: text.fix, enabled: false });
      } else {
        template.push({
          label: state === null ? m(msg("Checking…")) : m(msg`Delivering to ${{ appName }}`),
          enabled: false,
        });
      }

      template.push({ type: "separator" });
      template.push({
        type: "header",
        label: m(msg({ context: "menu section, relay messages to you" })`Inbox`),
      });
      const inbox = state?.relay.inbox?.slice(0, INBOX_ITEMS) ?? [];
      if (inbox.length === 0) template.push({ label: m(msg("No messages")), enabled: false });
      const currentEnvironmentId = environmentId;
      for (const item of inbox) {
        template.push({
          label: inboxItemLabel(item, unseen.has(item.id)),
          toolTip: item.preview,
          click: () => runAction("open-message", openInboxItem(item, currentEnvironmentId)),
        });
      }

      template.push(
        { type: "separator" },
        {
          label: m(msg("Bring Thread to Front…")),
          accelerator: THREAD_SEARCH_ACCELERATOR,
          registerAccelerator: false,
          click: threadSearch,
        },
        {
          label: m(msg`Open ${{ ari: ARI }} Relay Inbox`),
          click: () => runAction("open-inbox", openExternal(relayPageUrl("inbox"))),
        },
        {
          label: m(msg`${{ ari: ARI }} Settings…`),
          click: () => runAction("open-settings", dispatchMenuAction("ari.openSettings")),
        },
        { type: "separator" },
        {
          label: m(msg`Quit ${{ appName }}`),
          click: () =>
            runAction(
              "quit",
              Effect.flatMap(Effect.service(ElectronApp.ElectronApp), (app) => app.quit),
            ),
        },
      );
      return template;
    };

    const toolTip = () => {
      if (model.problem !== null) {
        return m(
          msg`${{ ari: ARI }} relay: ${{ problem: problemText(model.problem, appName).title }}`,
        );
      }
      const count = model.memory.unseen.length;
      return count === 0
        ? m(msg`${{ ari: ARI }} relay`)
        : m(msg`${{ ari: ARI }} relay: ${{ count: String(count) }} new`);
    };

    const persist = Effect.gen(function* () {
      const encoded = yield* encodeMemory(model.memory);
      if (encoded === writtenMemory) return;
      yield* fileSystem.makeDirectory(environment.stateDir, { recursive: true });
      const temporaryPath = `${memoryPath}.tmp`;
      yield* fileSystem.writeFileString(temporaryPath, encoded);
      yield* fileSystem.rename(temporaryPath, memoryPath);
      writtenMemory = encoded;
    }).pipe(
      Effect.catchCause((cause) => logWarning("could not save menu bar messages", { cause })),
    );

    const render = Effect.sync(() => {
      tray.setImage(icon());
      tray.setToolTip(toolTip());
      const menu = Electron.Menu.buildFromTemplate(menuTemplate());
      // The ● marks stay while the menu is open and clear once it closes.
      menu.on("menu-will-close", () => {
        runFork(acknowledge);
      });
      tray.setContextMenu(menu);
    });

    const refreshThreadMenu = Effect.fnUntraced(function* (
      environmentId: EnvironmentId,
      firstSnapshot = false,
    ): Effect.fn.Return<void> {
      const now = yield* DateTime.now;
      const { groups, nextWakeAt } = menuBarThreadView(shell, environmentId, now);
      if ((snoozeWake?.at ?? null) !== nextWakeAt) {
        if (snoozeWake !== null) yield* Fiber.interrupt(snoozeWake.fiber);
        snoozeWake = null;
        if (nextWakeAt !== null) {
          const fiber = yield* Effect.sleep(
            Duration.millis(nextWakeAt - DateTime.toEpochMillis(now)),
          ).pipe(
            Effect.andThen(
              sessionMutex.withPermits(1)(
                Effect.gen(function* () {
                  snoozeWake = null;
                  yield* refreshThreadMenu(environmentId);
                }),
              ),
            ),
            Effect.forkIn(sessionScope),
          );
          snoozeWake = { at: nextWakeAt, fiber };
        }
      }
      if (!firstSnapshot && sameThreadGroups(groups, threadGroups)) return;
      threadGroups = groups;
      yield* render;
    });

    const acknowledge = sessionMutex.withPermits(1)(
      Effect.gen(function* () {
        const next = acknowledgeMenuBar(model);
        if (next === model) return;
        model = next;
        yield* persist;
        yield* render;
      }),
    );

    const notify = (event: MenuBarEvent, eventEnvironmentId: EnvironmentId | null) =>
      Effect.sync(() => {
        if (!Electron.Notification.isSupported()) return;
        const account = model.state?.account;
        const notification = new Electron.Notification(notificationContent(event, appName));
        shown.add(notification);
        for (const old of shown) {
          if (shown.size <= KEPT_NOTIFICATIONS) break;
          shown.delete(old);
        }
        notification.on("click", () => {
          shown.delete(notification);
          if (
            event._tag !== "listener" &&
            (eventEnvironmentId !== environmentId || account !== model.state?.account)
          )
            return;
          const currentItem =
            event._tag === "message"
              ? model.state?.relay.inbox?.find((item) => item.id === event.item.id)
              : undefined;
          if (event._tag === "message" && !currentItem) return;
          if (
            event._tag === "failure" &&
            !model.state?.relay.failures?.some((failure) => failure.id === event.failure.id)
          )
            return;
          runAction(
            "open-notification",
            currentItem
              ? openInboxItem(currentItem, environmentId)
              : eventAction(event, eventEnvironmentId),
          );
        });
        notification.on("close", () => shown.delete(notification));
        // macOS refuses notifications from builds that are not code-signed, and says so only here.
        notification.on("failed", (_event, error) => {
          shown.delete(notification);
          runFork(logWarning("notification failed", { error }));
        });
        notification.show();
      });

    const onUpdate = (update: DesktopMenuBarFeed.MenuBarFeedUpdate | null) =>
      sessionMutex.withPermits(1)(
        Effect.gen(function* () {
          if (update === null) {
            const problem = { kind: "unreachable", fixCommand: null } as const;
            const announce = model.announcedProblem !== problem.kind;
            model = {
              ...model,
              state: null,
              problem,
              unreachableSeen: true,
              announcedProblem: problem.kind,
            };
            environmentId = null;
            shellEnvironmentId = null;
            threadGroups = [];
            shell.projects.clear();
            shell.threads.clear();
            if (snoozeWake !== null) yield* Fiber.interrupt(snoozeWake.fiber);
            snoozeWake = null;
            yield* render;
            if (announce) yield* notify({ _tag: "listener", problem }, null);
            return;
          }
          if (update._tag === "shell") {
            if (!applyShellItem(shell, update.item)) return;
            const loaded = shellEnvironmentId !== null;
            if (update.item.kind === "snapshot") shellEnvironmentId = update.environmentId;
            if (shellEnvironmentId === null) return;
            yield* refreshThreadMenu(shellEnvironmentId, !loaded);
            return;
          }
          const result = applySnapshot(model, update.state);
          model = result.model;
          environmentId = update.environmentId;
          yield* persist;
          yield* render;
          yield* Effect.forEach(result.events, (event) => notify(event, update.environmentId), {
            discard: true,
          });
        }),
      );

    yield* theme.onUpdated(() => {
      runFork(
        Effect.flatMap(theme.shouldUseDarkColors, (next) => {
          if (next === dark) return Effect.void;
          dark = next;
          return Effect.sync(() => tray.setImage(icon()));
        }),
      );
    });
    yield* Effect.acquireRelease(
      Effect.sync(() => onLocaleChange(() => runFork(render))),
      (stop) => Effect.sync(stop),
    );
    yield* render;
    yield* feed.updates.pipe(Stream.runForEach(onUpdate), Effect.forkScoped);
  });

  const configure = Effect.fn("desktop.menuBar.configure")(function* (settings: ClientSettings) {
    if (environment.platform !== "darwin") return;
    yield* configureMutex.withPermits(1)(
      Effect.gen(function* () {
        if (settings.ariMenuBarEnabled === (active !== undefined)) return;
        if (active !== undefined) {
          const scope = active;
          active = undefined;
          yield* Scope.close(scope, Exit.void);
          return;
        }
        const scope = yield* Scope.make();
        const exit = yield* startSession.pipe(Scope.provide(scope), Effect.exit);
        if (Exit.isFailure(exit)) {
          yield* Scope.close(scope, exit);
          yield* logError("menu bar failed to start", { cause: exit.cause });
          return;
        }
        active = scope;
      }),
    );
  });

  yield* Effect.addFinalizer(() =>
    Effect.suspend(() => (active === undefined ? Effect.void : Scope.close(active, Exit.void))),
  );

  return DesktopMenuBar.of({
    start: clientSettings.get.pipe(
      Effect.orElseSucceed(() => Option.none<ClientSettings>()),
      Effect.flatMap((saved) => configure(Option.getOrElse(saved, () => DEFAULT_CLIENT_SETTINGS))),
      Effect.withSpan("desktop.menuBar.start"),
    ),
    configure,
  });
});

export const layer = Layer.effect(DesktopMenuBar, make);
