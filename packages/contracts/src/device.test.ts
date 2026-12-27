import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import {
  DeviceServiceState,
  EasDeviceHostConfig,
  SimlockDeviceHostConfig,
  LimrunDeviceHostConfig,
  LimrunDeviceHostConfigs,
} from "./device.ts";
import { secretSettingsFields } from "./settings.ts";

const decodeLimrun = Schema.decodeUnknownSync(LimrunDeviceHostConfigs);
const encodeState = Schema.encodeSync(DeviceServiceState);
const decodeState = Schema.decodeUnknownSync(DeviceServiceState);
// The host summary as clients decoded it before Expo hosts existed.
const decodeOlderState = Schema.decodeUnknownSync(
  Schema.Struct({
    hosts: Schema.Array(
      Schema.Struct({ id: Schema.String, kind: Schema.Literals(["local", "ssh"]) }),
    ),
  }),
);

describe("configured device hosts", () => {
  it("marks the Expo access token as a secret setting", () => {
    expect(secretSettingsFields(EasDeviceHostConfig)).toEqual(["accessToken"]);
    expect(secretSettingsFields(SimlockDeviceHostConfig)).toEqual(["agentToken"]);
  });

  it("bounds Limrun instances and keeps the API key secret", () => {
    expect(decodeLimrun([{ kind: "limrun", id: "limrun", label: "Limrun" }])).toEqual([
      {
        kind: "limrun",
        id: "limrun",
        label: "Limrun",
        apiKey: "",
        maxSessionMinutes: 30,
        idleMinutes: 10,
        maxConcurrentSessions: 2,
      },
    ]);
    expect(() =>
      decodeLimrun([{ kind: "limrun", id: "limrun", label: "Limrun", jurisdiction: "mars" }]),
    ).toThrow();
    expect(() =>
      decodeLimrun([{ kind: "limrun", id: "limrun", label: "Limrun", maxSessionMinutes: 10 }]),
    ).toThrow();
    expect(secretSettingsFields(LimrunDeviceHostConfig)).toEqual(["apiKey"]);
  });
});

describe("device state for clients from before Expo hosts", () => {
  const summary = {
    label: "Host",
    platforms: [],
    hubInstalled: true,
    agentDeviceInstalled: true,
  };
  const state = {
    hosts: [
      { ...summary, id: "local", kind: "local" as const },
      { ...summary, id: "eas", kind: "eas" as const },
      { ...summary, id: "limrun", kind: "limrun" as const },
      { ...summary, id: "pool", kind: "simlock" as const },
    ],
    hostStatus: "ready" as const,
    hostStatuses: {},
    devices: [],
    sessions: [],
    onboardingCompleted: true,
    agentAccessEnabled: true,
    hubBasePath: "/api/device-hub",
    revision: 1,
  };

  it("sends Expo, Limrun, and Simlock hosts where an older client does not look, and reads them back", () => {
    const wire = encodeState(state);
    expect(decodeOlderState(wire).hosts.map((host) => host.id)).toEqual(["local"]);
    expect(decodeState(wire).hosts).toEqual(state.hosts);
  });
});
