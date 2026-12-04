import { expect, it, vi } from "vitest";
import { PerformanceCoordinator } from "./coordinator";
import {
  createDesktopPerformancePolicyBridge,
  createForegroundResumeBridge,
  observeDesktopWindowVisibility,
  performanceSignalsFromUi,
} from "./PerformanceRuntimeBridge";

it("separates call presentation from critical activity", () => {
  expect(performanceSignalsFromUi({
    documentVisible: false,
    callWorkspaceOpen: false,
    roomId: "room",
    screenShare: true,
    gameSessionActive: false,
    trackedActivity: {
      callActive: false,
      transferActive: true,
      screenPublicationActive: false,
      gameSessionActive: false,
    },
  })).toMatchObject({
    documentVisible: false,
    callWorkspaceVisible: false,
    activity: {
      callActive: true,
      transferActive: true,
      screenPublicationActive: true,
      gameSessionActive: false,
    },
  });
});

it("sends the desktop permission only when its boolean value changes", async () => {
  const sent: Array<{ chromiumBackgroundThrottlingAllowed: boolean }> = [];
  const bridge = createDesktopPerformancePolicyBridge(() => ({
    setPerformancePolicy: async (policy) => { sent.push(policy); },
  }));

  bridge(true);
  bridge(true);
  bridge(false);
  bridge(false);
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(sent).toEqual([
    { chromiumBackgroundThrottlingAllowed: true },
    { chromiumBackgroundThrottlingAllowed: false },
  ]);
});

it("retries a rejected desktop permission and suppresses duplicate successful sends", async () => {
  vi.useFakeTimers();
  try {
    let rejectFirst!: (reason: Error) => void;
    let resolveRetry!: () => void;
    const sent: Array<{ chromiumBackgroundThrottlingAllowed: boolean }> = [];
    const bridge = createDesktopPerformancePolicyBridge(() => ({
      setPerformancePolicy: (policy) => {
        sent.push(policy);
        if (sent.length === 1) return new Promise<void>((_resolve, reject) => { rejectFirst = reject; });
        return new Promise<void>((resolve) => { resolveRetry = resolve; });
      },
    }));

    bridge(false);
    rejectFirst(new Error("IPC unavailable"));
    await vi.advanceTimersByTimeAsync(100);

    expect(sent).toEqual([
      { chromiumBackgroundThrottlingAllowed: false },
      { chromiumBackgroundThrottlingAllowed: false },
    ]);

    resolveRetry();
    await vi.advanceTimersByTimeAsync(0);
    bridge(false);
    expect(sent).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

it("retries only the latest desired permission after an in-flight request rejects", async () => {
  vi.useFakeTimers();
  try {
    let rejectFirst!: (reason: Error) => void;
    let rejectLatest!: (reason: Error) => void;
    let resolveLatest!: () => void;
    const sent: Array<{ chromiumBackgroundThrottlingAllowed: boolean }> = [];
    const bridge = createDesktopPerformancePolicyBridge(() => ({
      setPerformancePolicy: (policy) => {
        sent.push(policy);
        if (sent.length === 1) return new Promise<void>((_resolve, reject) => { rejectFirst = reject; });
        if (sent.length === 2) return new Promise<void>((_resolve, reject) => { rejectLatest = reject; });
        return new Promise<void>((resolve) => { resolveLatest = resolve; });
      },
    }));

    bridge(true);
    bridge(false);
    rejectFirst(new Error("IPC unavailable"));
    await vi.advanceTimersByTimeAsync(100);

    expect(sent).toEqual([
      { chromiumBackgroundThrottlingAllowed: true },
      { chromiumBackgroundThrottlingAllowed: false },
    ]);

    rejectLatest(new Error("IPC unavailable"));
    bridge(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(sent).toEqual([
      { chromiumBackgroundThrottlingAllowed: true },
      { chromiumBackgroundThrottlingAllowed: false },
      { chromiumBackgroundThrottlingAllowed: false },
    ]);

    resolveLatest();
    await vi.advanceTimersByTimeAsync(0);
    bridge(false);
    expect(sent).toHaveLength(3);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps retrying transient policy failures with capped backoff until acknowledged", async () => {
  vi.useFakeTimers();
  try {
    let attempts = 0;
    const bridge = createDesktopPerformancePolicyBridge(() => ({
      setPerformancePolicy: () => {
        attempts += 1;
        return attempts < 3 ? Promise.reject(new Error("IPC unavailable")) : Promise.resolve();
      },
    }));

    bridge(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toBe(1);

    await vi.advanceTimersByTimeAsync(99);
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toBe(2);

    await vi.advanceTimersByTimeAsync(199);
    expect(attempts).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toBe(3);

    bridge(false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(attempts).toBe(3);
  } finally {
    vi.useRealTimers();
  }
});

it("does not send again after disposal while a policy request is pending", async () => {
  let rejectPending!: (reason: Error) => void;
  let attempts = 0;
  const bridge = createDesktopPerformancePolicyBridge(() => ({
    setPerformancePolicy: () => {
      attempts += 1;
      return new Promise<void>((_resolve, reject) => { rejectPending = reject; });
    },
  }));

  bridge(false);
  bridge.dispose();
  rejectPending(new Error("IPC unavailable"));
  await new Promise((resolve) => setTimeout(resolve, 0));

  bridge(false);
  expect(attempts).toBe(1);
});

it("cancels a pending policy retry when disposed", async () => {
  vi.useFakeTimers();
  try {
    let attempts = 0;
    const bridge = createDesktopPerformancePolicyBridge(() => ({
      setPerformancePolicy: () => {
        attempts += 1;
        return Promise.reject(new Error("IPC unavailable"));
      },
    }));

    bridge(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toBe(1);

    bridge.dispose();
    await vi.advanceTimersByTimeAsync(20_000);
    bridge(false);
    expect(attempts).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

it("treats a missing desktop policy API as a no-op", () => {
  const bridge = createDesktopPerformancePolicyBridge(() => undefined);

  expect(() => bridge(false)).not.toThrow();
});

it("requests a refresh only when actual window visibility returns", () => {
  const resume = vi.fn(async () => undefined);
  const bridge = createForegroundResumeBridge(resume);

  bridge(undefined);
  bridge(true);
  bridge(false);
  bridge(false);
  bridge(true);
  bridge(true);

  expect(resume).toHaveBeenCalledOnce();
});

it("uses native hide and restore events without letting a late initial read overwrite them", async () => {
  let resolveInitial!: (value: boolean) => void;
  const initialVisibility = new Promise<boolean>((resolve) => { resolveInitial = resolve; });
  let emitVisibility!: (value: unknown) => void;
  const unsubscribe = vi.fn();
  const coordinator = new PerformanceCoordinator();
  coordinator.update({
    documentVisible: true,
    callWorkspaceVisible: true,
    activity: {
      callActive: true,
      transferActive: false,
      screenPublicationActive: false,
      gameSessionActive: false,
    },
  });

  const stop = observeDesktopWindowVisibility(() => ({
    getWindowVisibility: () => initialVisibility,
    onWindowVisibilityChanged: (callback) => {
      emitVisibility = callback;
      return unsubscribe;
    },
  }), (visible) => coordinator.update({ documentVisible: visible }));

  emitVisibility("false");
  expect(coordinator.getSnapshot().mode).toBe("foreground-call");
  emitVisibility(false);
  expect(coordinator.getSnapshot()).toMatchObject({
    mode: "background-call",
    chromiumBackgroundThrottlingAllowed: false,
  });

  resolveInitial(true);
  await initialVisibility;
  await Promise.resolve();
  expect(coordinator.getSnapshot().mode).toBe("background-call");

  emitVisibility(true);
  expect(coordinator.getSnapshot()).toMatchObject({
    mode: "foreground-call",
    chromiumBackgroundThrottlingAllowed: false,
  });

  stop();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it("keeps a native event delivered synchronously during subscription authoritative", async () => {
  const coordinator = new PerformanceCoordinator();
  coordinator.update({
    documentVisible: true,
    callWorkspaceVisible: true,
    activity: {
      callActive: true,
      transferActive: false,
      screenPublicationActive: false,
      gameSessionActive: false,
    },
  });

  const stop = observeDesktopWindowVisibility(() => ({
    getWindowVisibility: async () => true,
    onWindowVisibilityChanged: (callback) => {
      callback(false);
      return () => {};
    },
  }), (visible) => coordinator.update({ documentVisible: visible }), true);

  await Promise.resolve();
  await Promise.resolve();

  expect(coordinator.getSnapshot()).toMatchObject({
    mode: "background-call",
    chromiumBackgroundThrottlingAllowed: false,
  });
  stop();
});

it("keeps document visibility when the desktop visibility API is missing", () => {
  const observed: boolean[] = [];
  const stop = observeDesktopWindowVisibility(() => undefined, (visible) => observed.push(visible));

  expect(observed).toEqual([]);
  expect(() => stop()).not.toThrow();
});

it.each([
  ["a rejected read", () => Promise.reject(new Error("visibility unavailable"))],
  ["a malformed read", () => Promise.resolve("visible")],
])("bootstraps critical activity from document visibility after %s", async (_label, readVisibility) => {
  const coordinator = new PerformanceCoordinator();
  const criticalActivity = {
    callActive: true,
    transferActive: false,
    screenPublicationActive: false,
    gameSessionActive: false,
  };
  const stop = observeDesktopWindowVisibility(() => ({
    getWindowVisibility: readVisibility,
    onWindowVisibilityChanged: () => () => {},
  }), (visible) => coordinator.update({
    documentVisible: visible,
    callWorkspaceVisible: true,
    activity: criticalActivity,
  }), true);

  await Promise.resolve();
  await Promise.resolve();

  expect(coordinator.getSnapshot()).toMatchObject({
    mode: "foreground-call",
    hasCriticalBackgroundWork: true,
    chromiumBackgroundThrottlingAllowed: false,
  });
  stop();
});
