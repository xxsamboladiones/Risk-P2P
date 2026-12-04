import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useRiskApplication } from "../application/ApplicationContext";
import { useCallStore } from "../store";
import type { PerformancePolicy, PerformanceSignals, RuntimeActivity } from "./policy";

type PerformanceUiSnapshot = {
  documentVisible: boolean;
  callWorkspaceOpen: boolean;
  roomId: string | null;
  screenShare: boolean;
  gameSessionActive: boolean;
  trackedActivity: RuntimeActivity;
};

type UiPerformanceSignals = Pick<
  PerformanceSignals,
  "documentVisible" | "callWorkspaceVisible" | "activity"
>;

export function performanceSignalsFromUi(input: PerformanceUiSnapshot): UiPerformanceSignals {
  return {
    documentVisible: input.documentVisible,
    callWorkspaceVisible: input.callWorkspaceOpen,
    activity: {
      callActive: Boolean(input.roomId) || input.trackedActivity.callActive,
      transferActive: input.trackedActivity.transferActive,
      screenPublicationActive: input.screenShare || input.trackedActivity.screenPublicationActive,
      gameSessionActive: input.gameSessionActive || input.trackedActivity.gameSessionActive,
    },
  };
}

const getDocumentVisible = () => document.visibilityState === "visible";

const subscribeDocumentVisibility = (listener: () => void): (() => void) => {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
};

type DesktopPerformancePolicyApi = {
  setPerformancePolicy?(policy: {
    chromiumBackgroundThrottlingAllowed: boolean;
  }): Promise<void>;
};

type DesktopWindowVisibilityApi = {
  getWindowVisibility?(): Promise<unknown>;
  onWindowVisibilityChanged?(callback: (visible: unknown) => void): () => void;
};

export function observeDesktopWindowVisibility(
  resolveDesktop: () => DesktopWindowVisibilityApi | undefined,
  onVisibility: (visible: boolean) => void,
  initialDocumentVisibility?: boolean,
): () => void {
  const desktop = resolveDesktop();
  if (!desktop?.getWindowVisibility || !desktop.onWindowVisibilityChanged) return () => {};

  let disposed = false;
  let eventRevision = 0;
  const initialRevision = eventRevision;
  const unsubscribe = desktop.onWindowVisibilityChanged((visible) => {
    if (disposed || typeof visible !== "boolean") return;
    eventRevision += 1;
    onVisibility(visible);
  });
  if (
    eventRevision === initialRevision
    && typeof initialDocumentVisibility === "boolean"
  ) {
    onVisibility(initialDocumentVisibility);
  }
  void desktop.getWindowVisibility().then((visible) => {
    if (
      disposed
      || eventRevision !== initialRevision
      || typeof visible !== "boolean"
    ) return;
    onVisibility(visible);
  }).catch(() => undefined);

  return () => {
    disposed = true;
    unsubscribe();
  };
}

export function createDesktopPerformancePolicyBridge(
  resolveDesktop: () => DesktopPerformancePolicyApi | undefined = () => window.desktop,
): (chromiumBackgroundThrottlingAllowed: boolean) => void {
  let desiredPermission: boolean | undefined;
  let acknowledgedPermission: boolean | undefined;
  let failedAttemptsForDesiredPermission = 0;
  let requestInFlight = false;

  const sendLatestDesiredPermission = () => {
    if (
      requestInFlight
      || desiredPermission === undefined
      || desiredPermission === acknowledgedPermission
    ) return;

    const desktop = resolveDesktop();
    if (!desktop?.setPerformancePolicy) return;

    const requestedPermission = desiredPermission;
    requestInFlight = true;
    let request: Promise<void>;
    try {
      request = Promise.resolve(desktop.setPerformancePolicy({ chromiumBackgroundThrottlingAllowed: requestedPermission }));
    } catch (error) {
      request = Promise.reject(error);
    }
    void request
      .then(() => {
        acknowledgedPermission = requestedPermission;
      })
      .catch(() => {
        if (requestedPermission === desiredPermission) failedAttemptsForDesiredPermission += 1;
      })
      .finally(() => {
        requestInFlight = false;
        if (
          desiredPermission !== acknowledgedPermission
          && (desiredPermission !== requestedPermission || failedAttemptsForDesiredPermission === 1)
        ) sendLatestDesiredPermission();
      });
  };

  return (chromiumBackgroundThrottlingAllowed) => {
    if (desiredPermission !== chromiumBackgroundThrottlingAllowed) {
      desiredPermission = chromiumBackgroundThrottlingAllowed;
      failedAttemptsForDesiredPermission = 0;
    }
    sendLatestDesiredPermission();
  };
}

export function createForegroundResumeBridge(
  resume: () => Promise<void>,
): (visible: boolean | undefined) => void {
  let previousVisibility: boolean | undefined;
  return (visible) => {
    if (visible === undefined) return;
    const previous = previousVisibility;
    previousVisibility = visible;
    if (previous === false && visible) void resume().catch(() => undefined);
  };
}

export function usePerformancePolicy(): PerformancePolicy {
  const { performance } = useRiskApplication();
  return useSyncExternalStore(performance.subscribe, performance.getSnapshot);
}

export function PerformanceRuntimeBridge() {
  const { backgroundChats, call, performance, performanceActivity } = useRiskApplication();
  const documentVisible = useSyncExternalStore(subscribeDocumentVisibility, getDocumentVisible);
  const desktopVisibilityAvailable = Boolean(
    window.desktop?.getWindowVisibility && window.desktop.onWindowVisibilityChanged,
  );
  const [nativeWindowVisible, setNativeWindowVisible] = useState<boolean>();
  const callState = useSyncExternalStore(useCallStore.subscribe, useCallStore.getState);
  const gameState = useSyncExternalStore(call.game.subscribe, call.game.getSnapshot);
  const trackedActivity = useSyncExternalStore(
    performanceActivity.subscribe,
    performanceActivity.getSnapshot,
  );
  const policy = useSyncExternalStore(performance.subscribe, performance.getSnapshot);
  const desktopPerformancePolicyBridge = useMemo(createDesktopPerformancePolicyBridge, []);
  const foregroundResumeBridge = useMemo(
    () => createForegroundResumeBridge(() => backgroundChats.resume()),
    [backgroundChats],
  );

  const gameSessionActive = Boolean(gameState.host || gameState.playing);
  const windowVisible = desktopVisibilityAvailable ? nativeWindowVisible : documentVisible;

  useEffect(() => observeDesktopWindowVisibility(
    () => window.desktop,
    setNativeWindowVisible,
    documentVisible,
  ), []);

  useEffect(() => {
    if (windowVisible === undefined) return;
    performance.update(performanceSignalsFromUi({
      documentVisible: windowVisible,
      callWorkspaceOpen: callState.callWorkspaceOpen,
      roomId: callState.roomId,
      screenShare: callState.localState.screenShare,
      gameSessionActive,
      trackedActivity,
    }));
  }, [
    callState.callWorkspaceOpen,
    callState.localState.screenShare,
    callState.roomId,
    gameSessionActive,
    performance,
    trackedActivity,
    windowVisible,
  ]);

  useEffect(() => {
    desktopPerformancePolicyBridge(policy.chromiumBackgroundThrottlingAllowed);
  }, [
    desktopPerformancePolicyBridge,
    policy.chromiumBackgroundThrottlingAllowed,
  ]);

  useEffect(() => {
    document.documentElement.dataset.riskExecutionMode = policy.mode;
  }, [policy.mode]);

  useEffect(() => {
    foregroundResumeBridge(windowVisible);
  }, [foregroundResumeBridge, windowVisible]);

  return null;
}
