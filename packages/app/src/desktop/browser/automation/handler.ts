import { BROWSER_AUTOMATION_COMMAND_NAMES } from "@getpaseo/protocol/browser-automation/rpc-schemas";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import {
  getDesktopHost,
  type DesktopAutomationExecutionContext,
  type DesktopHostBridge,
} from "@/desktop/host";
import {
  ensureResidentBrowserWebview as ensureResidentBrowserWebviewDefault,
  waitForGuestViewport,
  removeResidentBrowserWebview,
  resizeResidentBrowserWebview,
} from "@/desktop/browser/resident-webviews";
import {
  installBrowserProxyRendererBridge,
  prepareHostBrowserPartition as prepareHostBrowserPartitionDefault,
  readHostBrowserRouting as readHostBrowserRoutingDefault,
} from "@/desktop/browser/proxy";
import {
  DEFAULT_BROWSER_PROFILE_SLUG,
  getBrowserProfilePartition,
} from "@/desktop/browser/profiles";
import { i18n } from "@/i18n/i18next";
import { installBrowserFocusGuardBridge } from "./focus-guard";
import {
  createFixedBrowserViewport,
  createWorkspaceBrowser,
  getBrowserRecord,
  resolveBrowserRoutingMode,
  useBrowserStore,
  waitForBrowserHydration,
} from "@/desktop/browser/store";
import { useSessionStore } from "@/stores/session-store";
import { collectAllTabs, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";

type BrowserAutomationExecuteRequest = Extract<
  SessionOutboundMessage,
  { type: "browser.automation.execute.request" }
>;
type BrowserAutomationExecuteResponse = Extract<
  SessionInboundMessage,
  { type: "browser.automation.execute.response" }
>;
type BrowserAutomationResponsePayload = BrowserAutomationExecuteResponse["payload"];
type BrowserAutomationFailurePayload = Extract<BrowserAutomationResponsePayload, { ok: false }>;
type BrowserAutomationErrorCode = BrowserAutomationFailurePayload["error"]["code"];
type BrowserHostRegistration = Parameters<DaemonClient["registerBrowserHost"]>[0];

interface BrowserAutomationClient {
  on(
    type: "browser.automation.execute.request",
    handler: (message: BrowserAutomationExecuteRequest) => void,
  ): () => void;
  sendBrowserAutomationExecuteResponse(response: BrowserAutomationExecuteResponse): void;
}

type ListBrowserProfiles = () => Promise<Array<{ slug: string; name: string }>>;

const listBrowserProfilesDefault: ListBrowserProfiles = async () =>
  (await getDesktopHost()?.browser?.listProfiles?.()) ?? [];

export interface BrowserAutomationHandlerOptions {
  client: BrowserAutomationClient;
  serverId?: string;
  getHost?: () => DesktopHostBridge | null;
  ensureResidentBrowserWebview?: typeof ensureResidentBrowserWebviewDefault;
  readHostBrowserRouting?: typeof readHostBrowserRoutingDefault;
  prepareHostBrowserPartition?: typeof prepareHostBrowserPartitionDefault;
  listBrowserProfiles?: ListBrowserProfiles;
  registrationWaitTimeoutMs?: number;
  registrationPollIntervalMs?: number;
}

export function mountBrowserAutomationHandler(
  options: BrowserAutomationHandlerOptions,
): () => void {
  installBrowserProxyRendererBridge();
  installBrowserFocusGuardBridge();
  const getHost = options.getHost ?? getDesktopHost;
  const unsubscribe = options.client.on("browser.automation.execute.request", (request) => {
    void handleBrowserAutomationRequest({
      client: options.client,
      getHost,
      request,
      serverId: options.serverId,
      ensureResidentBrowserWebview:
        options.ensureResidentBrowserWebview ?? ensureResidentBrowserWebviewDefault,
      readHostBrowserRouting: options.readHostBrowserRouting ?? readHostBrowserRoutingDefault,
      prepareHostBrowserPartition:
        options.prepareHostBrowserPartition ?? prepareHostBrowserPartitionDefault,
      listBrowserProfiles: options.listBrowserProfiles ?? listBrowserProfilesDefault,
      ...(options.registrationWaitTimeoutMs !== undefined
        ? { registrationWaitTimeoutMs: options.registrationWaitTimeoutMs }
        : {}),
      ...(options.registrationPollIntervalMs !== undefined
        ? { registrationPollIntervalMs: options.registrationPollIntervalMs }
        : {}),
    });
  });
  return () => {
    unsubscribe();
  };
}

export function getDesktopBrowserHostRegistration(): BrowserHostRegistration | null {
  const desktop = getDesktopHost();
  if (typeof desktop?.browser?.executeAutomationCommand !== "function") return null;

  return {
    hostKind: "desktop app",
    label: desktop.browserHostLabel,
    instanceId: desktop.browserHostInstanceId,
    supportedCommands: [...BROWSER_AUTOMATION_COMMAND_NAMES],
  };
}

export function mountBrowserAutomationDaemonClientHandler(
  client: DaemonClient,
  registration: BrowserHostRegistration,
  options?: { serverId?: string },
): () => void {
  const observation = client.registerBrowserHost(registration);
  const unmount = mountBrowserAutomationHandler({
    client: {
      on: (_type, handler) =>
        observation.subscribe({
          snapshot: () => {},
          update: (message) => {
            if (message.type === "browser.automation.execute.request") handler(message);
          },
        }),
      sendBrowserAutomationExecuteResponse: (response) =>
        client.sendBrowserAutomationExecuteResponse(response),
    },
    ...(options?.serverId ? { serverId: options.serverId } : {}),
  });
  return () => {
    unmount();
    void observation
      .release()
      .catch((error) => console.warn("Failed to release browser host", error));
  };
}

async function handleBrowserAutomationRequest(params: {
  client: BrowserAutomationHandlerOptions["client"];
  getHost: () => DesktopHostBridge | null;
  request: BrowserAutomationExecuteRequest;
  serverId?: string;
  ensureResidentBrowserWebview: typeof ensureResidentBrowserWebviewDefault;
  readHostBrowserRouting: typeof readHostBrowserRoutingDefault;
  prepareHostBrowserPartition: typeof prepareHostBrowserPartitionDefault;
  listBrowserProfiles: ListBrowserProfiles;
  registrationWaitTimeoutMs?: number;
  registrationPollIntervalMs?: number;
}): Promise<void> {
  const {
    client,
    getHost,
    request,
    serverId,
    ensureResidentBrowserWebview,
    readHostBrowserRouting,
    prepareHostBrowserPartition,
    listBrowserProfiles,
    registrationWaitTimeoutMs,
    registrationPollIntervalMs,
  } = params;
  const browserHost = getHost()?.browser;
  const executeAutomationCommand = browserHost?.executeAutomationCommand;

  if (request.command.command === "new_tab") {
    try {
      client.sendBrowserAutomationExecuteResponse({
        type: "browser.automation.execute.response",
        payload: await openBrowserTabForRequest({
          request,
          serverId,
          browserHost,
          ensureResidentBrowserWebview,
          readHostBrowserRouting,
          prepareHostBrowserPartition,
          listBrowserProfiles,
          ...(registrationWaitTimeoutMs !== undefined ? { registrationWaitTimeoutMs } : {}),
          ...(registrationPollIntervalMs !== undefined ? { registrationPollIntervalMs } : {}),
        }),
      });
    } catch (error) {
      client.sendBrowserAutomationExecuteResponse({
        type: "browser.automation.execute.response",
        payload: normalizeThrownBridgeError(request.requestId, error),
      });
    }
    return;
  }

  if (request.command.command === "resize") {
    client.sendBrowserAutomationExecuteResponse({
      type: "browser.automation.execute.response",
      payload: await resizeBrowserTabForRequest({ request, serverId }).catch((error) =>
        normalizeThrownBridgeError(request.requestId, error),
      ),
    });
    return;
  }

  if (request.command.command === "list_profiles") {
    try {
      client.sendBrowserAutomationExecuteResponse({
        type: "browser.automation.execute.response",
        payload: await listProfilesForRequest({ request, listBrowserProfiles }),
      });
    } catch (error) {
      client.sendBrowserAutomationExecuteResponse({
        type: "browser.automation.execute.response",
        payload: normalizeThrownBridgeError(request.requestId, error),
      });
    }
    return;
  }

  if (request.command.command === "set_routing" || request.command.command === "set_profile") {
    try {
      client.sendBrowserAutomationExecuteResponse({
        type: "browser.automation.execute.response",
        payload: await setBrowserTabRoutingOrProfileForRequest({
          request,
          serverId,
          ensureResidentBrowserWebview,
          readHostBrowserRouting,
          prepareHostBrowserPartition,
          listBrowserProfiles,
        }),
      });
    } catch (error) {
      client.sendBrowserAutomationExecuteResponse({
        type: "browser.automation.execute.response",
        payload: normalizeThrownBridgeError(request.requestId, error),
      });
    }
    return;
  }

  if (request.command.command === "close_tab") {
    try {
      client.sendBrowserAutomationExecuteResponse({
        type: "browser.automation.execute.response",
        payload: await closeBrowserTabForRequest({
          request,
          serverId,
          browserHost,
        }),
      });
    } catch (error) {
      client.sendBrowserAutomationExecuteResponse({
        type: "browser.automation.execute.response",
        payload: normalizeThrownBridgeError(request.requestId, error),
      });
    }
    return;
  }

  if (!executeAutomationCommand) {
    client.sendBrowserAutomationExecuteResponse({
      type: "browser.automation.execute.response",
      payload: browserAutomationFailure({
        requestId: request.requestId,
        code: "browser_unsupported",
        message: "Browser automation is not available in this app runtime.",
      }),
    });
    return;
  }

  client.sendBrowserAutomationExecuteResponse({
    type: "browser.automation.execute.response",
    payload: await forwardAutomationRequest({
      request,
      serverId,
      executeAutomationCommand,
      readHostBrowserRouting,
    }),
  });
}

function resolveWorkspaceUploadRoot(input: {
  serverId: string;
  workspaceId: string;
  readHostBrowserRouting: typeof readHostBrowserRoutingDefault;
}): string | null {
  if (input.readHostBrowserRouting(input.serverId).kind !== "local") {
    return null;
  }
  const directory = useSessionStore
    .getState()
    .sessions[input.serverId]?.workspaces.get(input.workspaceId)
    ?.workspaceDirectory?.trim();
  return directory || null;
}

async function forwardAutomationRequest(params: {
  request: BrowserAutomationExecuteRequest;
  serverId?: string;
  executeAutomationCommand: NonNullable<DesktopHostBridge["browser"]>["executeAutomationCommand"];
  readHostBrowserRouting: typeof readHostBrowserRoutingDefault;
}): Promise<BrowserAutomationResponsePayload> {
  const { request, serverId, executeAutomationCommand, readHostBrowserRouting } = params;
  const normalizedServerId = serverId?.trim();
  const normalizedWorkspaceId = request.workspaceId?.trim();
  if (!normalizedServerId || !normalizedWorkspaceId) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_denied",
      message: "Browser automation requires a server and workspace context.",
    });
  }
  if (!executeAutomationCommand) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_unsupported",
      message: "Browser automation is not available in this app runtime.",
    });
  }

  const uploadRoot = resolveWorkspaceUploadRoot({
    serverId: normalizedServerId,
    workspaceId: normalizedWorkspaceId,
    readHostBrowserRouting,
  });

  try {
    const payload = await executeAutomationCommand(request, {
      serverId: normalizedServerId,
      uploadRoot,
    });
    return annotateTabRouting(
      normalizeBridgePayload(request.requestId, payload),
      readHostBrowserRouting(normalizedServerId).kind === "remote",
    );
  } catch (error) {
    return normalizeThrownBridgeError(request.requestId, error);
  }
}

function annotateTabRouting(
  payload: BrowserAutomationResponsePayload,
  isRemoteHost: boolean,
): BrowserAutomationResponsePayload {
  if (!payload.ok || payload.result.command !== "list_tabs") {
    return payload;
  }
  return {
    ...payload,
    result: {
      ...payload.result,
      tabs: payload.result.tabs.map((tab) => ({
        ...tab,
        routing: resolveBrowserRoutingMode(getBrowserRecord(tab.browserId), isRemoteHost),
        profile: getBrowserRecord(tab.browserId)?.profileSlug ?? DEFAULT_BROWSER_PROFILE_SLUG,
      })),
    },
  };
}

type ProfileResolution = { ok: true; slug: string } | { ok: false; message: string };

async function resolveRequestedProfile(
  requested: string,
  listBrowserProfiles: ListBrowserProfiles,
): Promise<ProfileResolution> {
  const wanted = requested.trim();
  if (wanted === DEFAULT_BROWSER_PROFILE_SLUG) {
    return { ok: true, slug: DEFAULT_BROWSER_PROFILE_SLUG };
  }
  const catalog = await listBrowserProfiles();
  const match =
    catalog.find((entry) => entry.slug === wanted) ??
    catalog.find((entry) => entry.name.toLowerCase() === wanted.toLowerCase());
  if (match) {
    return { ok: true, slug: match.slug };
  }
  const slugs = [DEFAULT_BROWSER_PROFILE_SLUG, ...catalog.map((entry) => entry.slug)];
  return {
    ok: false,
    message: `Unknown browser profile "${wanted}". Available profile slugs: ${slugs.join(", ")}. Profiles are created by the user in Settings.`,
  };
}

/** The webview partition for a profile under the given routing; undefined means the default. */
async function resolveTabPartition(input: {
  serverId: string;
  routing: "host" | "local";
  profileSlug: string;
  prepareHostBrowserPartition: typeof prepareHostBrowserPartitionDefault;
}): Promise<{ ok: true; partition: string } | { ok: false; message: string }> {
  if (input.routing === "host") {
    const prepared = await input.prepareHostBrowserPartition(input.serverId, {
      profileSlug: input.profileSlug,
    });
    return prepared.ok
      ? { ok: true, partition: prepared.partition }
      : { ok: false, message: prepared.message };
  }
  return { ok: true, partition: getBrowserProfilePartition(input.profileSlug) };
}

async function listProfilesForRequest(params: {
  request: BrowserAutomationExecuteRequest;
  listBrowserProfiles: ListBrowserProfiles;
}): Promise<BrowserAutomationResponsePayload> {
  const catalog = await params.listBrowserProfiles();
  return {
    requestId: params.request.requestId,
    ok: true,
    result: {
      command: "list_profiles",
      profiles: [
        {
          slug: DEFAULT_BROWSER_PROFILE_SLUG,
          name: i18n.t("workspace.browser.profiles.default"),
          isDefault: true,
        },
        ...catalog.map((entry) => ({ slug: entry.slug, name: entry.name, isDefault: false })),
      ],
    },
  };
}

async function setBrowserTabRoutingOrProfileForRequest(params: {
  request: BrowserAutomationExecuteRequest;
  serverId?: string;
  ensureResidentBrowserWebview: typeof ensureResidentBrowserWebviewDefault;
  readHostBrowserRouting: typeof readHostBrowserRoutingDefault;
  prepareHostBrowserPartition: typeof prepareHostBrowserPartitionDefault;
  listBrowserProfiles: ListBrowserProfiles;
}): Promise<BrowserAutomationResponsePayload> {
  const {
    request,
    serverId,
    ensureResidentBrowserWebview,
    readHostBrowserRouting,
    prepareHostBrowserPartition,
    listBrowserProfiles,
  } = params;
  const command = request.command as Extract<
    BrowserAutomationExecuteRequest["command"],
    { command: "set_routing" | "set_profile" }
  >;
  const { browserId } = command.args;
  const normalizedServerId = serverId?.trim();
  const workspaceId = request.workspaceId?.trim();
  if (!normalizedServerId || !workspaceId) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_denied",
      message: "Cannot change browser routing or profile without a workspace context.",
    });
  }
  const record = getBrowserRecord(browserId);
  if (
    !record ||
    !findWorkspaceBrowserTab({ serverId: normalizedServerId, workspaceId, browserId })
  ) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_tab_not_found",
      message: `No browser tab found for ID: ${browserId}`,
    });
  }

  const isRemoteHost = readHostBrowserRouting(normalizedServerId).kind === "remote";
  const currentRouting = resolveBrowserRoutingMode(record, isRemoteHost);
  // A local daemon has no host proxy: its tabs always browse locally. Report that truthfully.
  let routing = currentRouting;
  let profileSlug = record.profileSlug;
  if (command.command === "set_routing") {
    routing = isRemoteHost ? command.args.routing : "local";
  } else {
    const resolved = await resolveRequestedProfile(command.args.profile, listBrowserProfiles);
    if (!resolved.ok) {
      return browserAutomationFailure({
        requestId: request.requestId,
        code: "browser_unsupported",
        message: resolved.message,
      });
    }
    profileSlug = resolved.slug;
  }

  const ok = (): BrowserAutomationResponsePayload => ({
    requestId: request.requestId,
    ok: true,
    result:
      command.command === "set_routing"
        ? { command: "set_routing", browserId, routing }
        : {
            command: "set_profile",
            browserId,
            profile: profileSlug,
            ...(isRemoteHost ? { routing } : {}),
          },
  });
  if (routing === currentRouting && profileSlug === record.profileSlug) {
    if (isRemoteHost && record.routingMode !== routing) {
      useBrowserStore.getState().setBrowserRoutingMode(browserId, routing);
    }
    return ok();
  }

  const target = await resolveTabPartition({
    serverId: normalizedServerId,
    routing,
    profileSlug,
    prepareHostBrowserPartition,
  });
  if (!target.ok) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_unsupported",
      message: target.message,
    });
  }

  // A webview's partition is fixed at creation, so swap in a fresh one on the new partition at
  // the tab's current URL. A mounted pane picks it up through the same partition-change path
  // the toolbar toggle and profile selector use; a background tab keeps it as its resident webview.
  ensureResidentBrowserWebview({
    browserId,
    serverId: normalizedServerId,
    workspaceId,
    url: record.url,
    partition: target.partition,
  });
  const store = useBrowserStore.getState();
  if (profileSlug !== record.profileSlug) {
    store.updateBrowser(browserId, {
      profileSlug,
      canGoBack: false,
      canGoForward: false,
      lastError: null,
    });
  }
  if (isRemoteHost && routing !== record.routingMode) {
    store.setBrowserRoutingMode(browserId, routing);
  }
  return ok();
}

async function resizeBrowserTabForRequest(params: {
  request: BrowserAutomationExecuteRequest;
  serverId?: string;
}): Promise<BrowserAutomationResponsePayload> {
  const { request, serverId } = params;
  const command = request.command as Extract<
    BrowserAutomationExecuteRequest["command"],
    { command: "resize" }
  >;
  const browserId = command.args.browserId;
  const normalizedServerId = serverId?.trim();
  const normalizedWorkspaceId = request.workspaceId?.trim();
  if (!normalizedServerId || !normalizedWorkspaceId) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_denied",
      message: "Cannot resize a browser tab without a workspace context.",
    });
  }

  if (
    !findWorkspaceBrowserTab({
      serverId: normalizedServerId,
      workspaceId: normalizedWorkspaceId,
      browserId,
    }) ||
    !getBrowserRecord(browserId)
  ) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_tab_not_found",
      message: `No browser tab found for ID: ${browserId}`,
    });
  }

  const dimensions = resizeResidentBrowserWebview({
    browserId,
    width: command.args.width,
    height: command.args.height,
  });
  if (!dimensions) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_tab_not_found",
      message: `No browser tab found for ID: ${browserId}`,
    });
  }
  useBrowserStore
    .getState()
    .setBrowserViewport(browserId, createFixedBrowserViewport(dimensions.width, dimensions.height));

  if (!(await waitForGuestViewport(browserId, dimensions))) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_timeout",
      message: "The browser page did not reach the requested viewport size.",
    });
  }

  return {
    requestId: request.requestId,
    ok: true,
    result: {
      command: "resize",
      browserId,
      width: dimensions.width,
      height: dimensions.height,
    },
  };
}

async function closeBrowserTabForRequest(params: {
  request: BrowserAutomationExecuteRequest;
  serverId?: string;
  browserHost: DesktopHostBridge["browser"] | undefined;
}): Promise<BrowserAutomationResponsePayload> {
  const { request, serverId, browserHost } = params;
  const command = request.command as Extract<
    BrowserAutomationExecuteRequest["command"],
    { command: "close_tab" }
  >;
  const browserId = command.args.browserId;
  const workspaceId = request.workspaceId;
  const workspaceTab = serverId
    ? findWorkspaceBrowserTab({ serverId, workspaceId, browserId })
    : null;
  if (!workspaceTab && (!serverId || !workspaceId)) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_unsupported",
      message: "Cannot close a browser tab without a workspace context.",
    });
  }
  if (!workspaceTab || !getBrowserRecord(browserId)) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_tab_not_found",
      message: `No browser tab found for ID: ${browserId}`,
    });
  }

  await discardBrowserTab(workspaceTab.workspaceKey, workspaceTab.tabId, browserId, browserHost);

  return {
    requestId: request.requestId,
    ok: true,
    result: { command: "close_tab", browserId },
  };
}

async function discardBrowserTab(
  workspaceKey: string,
  tabId: string | null,
  browserId: string,
  browserHost: DesktopHostBridge["browser"] | undefined,
) {
  if (tabId) useWorkspaceLayoutStore.getState().closeTab(workspaceKey, tabId);
  useBrowserStore.getState().removeBrowser(browserId);
  removeResidentBrowserWebview(browserId);
  await browserHost?.unregisterWorkspaceBrowser?.(browserId);
}

function findWorkspaceBrowserTab(input: {
  serverId: string;
  workspaceId: string | undefined;
  browserId: string;
}): { workspaceKey: string; tabId: string } | null {
  if (!input.workspaceId) {
    return null;
  }
  const workspaceKey = buildWorkspaceTabPersistenceKey({
    serverId: input.serverId,
    workspaceId: input.workspaceId,
  });
  if (!workspaceKey) {
    return null;
  }
  const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey];
  const tab = layout
    ? collectAllTabs(layout.root).find((candidate) => {
        return (
          candidate.target.kind === "browser" && candidate.target.browserId === input.browserId
        );
      })
    : null;
  return tab ? { workspaceKey, tabId: tab.tabId } : null;
}

async function resolveNewTabPlacement(input: {
  serverId: string;
  isRemoteHost: boolean;
  requestedRouting: "host" | "local" | undefined;
  requestedProfile: string | undefined;
  listBrowserProfiles: ListBrowserProfiles;
  prepareHostBrowserPartition: typeof prepareHostBrowserPartitionDefault;
}): Promise<
  | {
      ok: true;
      profileSlug: string;
      routingMode: "host" | "local" | undefined;
      targetPartition: string | undefined;
    }
  | { ok: false; message: string }
> {
  let profileSlug = DEFAULT_BROWSER_PROFILE_SLUG;
  if (input.requestedProfile !== undefined) {
    const resolved = await resolveRequestedProfile(
      input.requestedProfile,
      input.listBrowserProfiles,
    );
    if (!resolved.ok) return resolved;
    profileSlug = resolved.slug;
  }
  let routingMode: "host" | "local" | undefined;
  if (input.isRemoteHost) {
    routingMode = input.requestedRouting === "local" ? "local" : "host";
  }
  if (routingMode !== "host" && profileSlug === DEFAULT_BROWSER_PROFILE_SLUG) {
    return { ok: true, profileSlug, routingMode, targetPartition: undefined };
  }
  const target = await resolveTabPartition({
    serverId: input.serverId,
    routing: routingMode ?? "local",
    profileSlug,
    prepareHostBrowserPartition: input.prepareHostBrowserPartition,
  });
  if (!target.ok) return target;
  return { ok: true, profileSlug, routingMode, targetPartition: target.partition };
}

async function openBrowserTabForRequest(params: {
  request: BrowserAutomationExecuteRequest;
  serverId?: string;
  browserHost: DesktopHostBridge["browser"] | undefined;
  ensureResidentBrowserWebview: typeof ensureResidentBrowserWebviewDefault;
  readHostBrowserRouting: typeof readHostBrowserRoutingDefault;
  prepareHostBrowserPartition: typeof prepareHostBrowserPartitionDefault;
  listBrowserProfiles: ListBrowserProfiles;
  registrationWaitTimeoutMs?: number;
  registrationPollIntervalMs?: number;
}): Promise<BrowserAutomationResponsePayload> {
  const {
    request,
    serverId,
    browserHost,
    ensureResidentBrowserWebview,
    readHostBrowserRouting,
    prepareHostBrowserPartition,
    listBrowserProfiles,
    registrationWaitTimeoutMs,
    registrationPollIntervalMs,
  } = params;
  const command = request.command as Extract<
    BrowserAutomationExecuteRequest["command"],
    { command: "new_tab" }
  >;
  const workspaceId = request.workspaceId;
  if (!serverId || !workspaceId) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_unsupported",
      message: "Cannot create a browser tab without a workspace context.",
    });
  }

  const workspaceKey = buildWorkspaceTabPersistenceKey({ serverId, workspaceId });
  if (!workspaceKey) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_unsupported",
      message: "Cannot create a browser tab without a workspace context.",
    });
  }

  const placement = await resolveNewTabPlacement({
    serverId,
    isRemoteHost: readHostBrowserRouting(serverId).kind === "remote",
    requestedRouting: command.args.routing,
    requestedProfile: command.args.profile,
    listBrowserProfiles,
    prepareHostBrowserPartition,
  });
  if (!placement.ok) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_unsupported",
      message: placement.message,
    });
  }
  const { profileSlug, routingMode, targetPartition } = placement;

  await waitForBrowserHydration();
  const url = command.args.url ?? "about:blank";
  const { browserId, url: normalizedUrl } = createWorkspaceBrowser({
    initialUrl: url,
    routingMode,
    ...(profileSlug !== DEFAULT_BROWSER_PROFILE_SLUG ? { profileSlug } : {}),
  });
  const tabId = useWorkspaceLayoutStore.getState().openTab({
    workspaceKey,
    target: { kind: "browser", browserId },
    intent: "background",
  });

  if (browserHost?.executeAutomationCommand) {
    let registered = false;
    try {
      ensureResidentBrowserWebview({
        browserId,
        serverId,
        workspaceId,
        url: normalizedUrl,
        ...(targetPartition ? { partition: targetPartition } : {}),
      });
      registered = await waitForBrowserRegistration({
        request,
        browserId,
        serverId,
        workspaceId,
        executeAutomationCommand: browserHost.executeAutomationCommand,
        ...(registrationWaitTimeoutMs !== undefined
          ? { timeoutMs: registrationWaitTimeoutMs }
          : {}),
        ...(registrationPollIntervalMs !== undefined
          ? { pollIntervalMs: registrationPollIntervalMs }
          : {}),
      });
    } finally {
      if (!registered) await discardBrowserTab(workspaceKey, tabId, browserId, browserHost);
    }
    if (!registered) {
      return browserAutomationFailure({
        requestId: request.requestId,
        code: "browser_timeout",
        message: `Timed out waiting for browser tab ${browserId} to register with the browser automation host. Try browser_new_tab again.`,
        retryable: true,
      });
    }
  }

  return {
    requestId: request.requestId,
    ok: true,
    result: {
      command: "new_tab",
      browserId,
      workspaceId,
      url: normalizedUrl,
      routing: routingMode ?? "local",
      profile: profileSlug,
    },
  };
}

async function waitForBrowserRegistration(params: {
  request: BrowserAutomationExecuteRequest;
  browserId: string;
  serverId: string;
  workspaceId: string;
  executeAutomationCommand: (
    request: BrowserAutomationExecuteRequest,
    context: DesktopAutomationExecutionContext,
  ) => Promise<BrowserAutomationResponsePayload>;
  timeoutMs?: number;
  pollIntervalMs?: number;
}): Promise<boolean> {
  const deadline = Date.now() + (params.timeoutMs ?? 5_000);
  while (Date.now() < deadline) {
    const payload = await params.executeAutomationCommand(
      {
        type: "browser.automation.execute.request",
        requestId: `${params.request.requestId}:list_tabs`,
        agentId: params.request.agentId,
        cwd: params.request.cwd,
        workspaceId: params.workspaceId,
        command: { command: "list_tabs", args: {} },
      },
      {
        serverId: params.serverId,
        uploadRoot: null,
      },
    );
    if (payload.ok && payload.result.command === "list_tabs") {
      if (payload.result.tabs.some((tab) => tab.browserId === params.browserId)) {
        return true;
      }
    }
    await delay(params.pollIntervalMs ?? 100);
  }
  return false;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeBridgePayload(
  requestId: string,
  payload: BrowserAutomationResponsePayload,
): BrowserAutomationResponsePayload {
  return { ...payload, requestId } as BrowserAutomationResponsePayload;
}

function normalizeThrownBridgeError(
  requestId: string,
  error: unknown,
): BrowserAutomationFailurePayload {
  const typed = readTypedBrowserAutomationError(error);
  if (typed) {
    return browserAutomationFailure({ requestId, ...typed });
  }

  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("No handler registered")) {
    return browserAutomationFailure({
      requestId,
      code: "browser_unsupported",
      message: "Browser automation is not implemented by this app build yet.",
    });
  }

  return browserAutomationFailure({
    requestId,
    code: "browser_unknown_error",
    message: message || "Browser automation failed.",
  });
}

function readTypedBrowserAutomationError(
  value: unknown,
): { code: BrowserAutomationErrorCode; message: string; retryable?: boolean } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.code !== "string" || !record.code.startsWith("browser_")) {
    return null;
  }
  if (typeof record.message !== "string" || record.message.length === 0) {
    return null;
  }
  return {
    code: record.code as BrowserAutomationErrorCode,
    message: record.message,
    ...(typeof record.retryable === "boolean" ? { retryable: record.retryable } : {}),
  };
}

function browserAutomationFailure(params: {
  requestId: string;
  code: BrowserAutomationErrorCode;
  message: string;
  retryable?: boolean;
}): BrowserAutomationFailurePayload {
  return {
    requestId: params.requestId,
    ok: false,
    error: {
      code: params.code,
      message: params.message,
      retryable: params.retryable ?? false,
    },
  };
}
