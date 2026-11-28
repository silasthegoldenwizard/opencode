import { expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import type { BrowserWindow, Session, WebContents, WebRequestFilter } from "electron"
import { SidecarCredentials } from "../service/sidecar-credentials"
import { allowRendererPermissions, receivesPluginPort, wireRendererHeaders } from "./security"

type RequestHandler = NonNullable<Parameters<Session["setPermissionRequestHandler"]>[0]>

type CheckHandler = NonNullable<Parameters<Session["setPermissionCheckHandler"]>[0]>

type Permission = Parameters<RequestHandler>[1]

type RequestDetails = Parameters<RequestHandler>[3]

type CheckDetails = Parameters<CheckHandler>[3]

type HeaderHandler = NonNullable<Parameters<Session["webRequest"]["onBeforeSendHeaders"]>[1]>

type HeaderDetails = Parameters<HeaderHandler>[0]

const url = "oc://renderer/index.html"

const origin = "oc://renderer"

function createSession() {
  let request: RequestHandler | null = null
  let checkHandler: CheckHandler | null = null

  // SAFETY: allowRendererPermissions touches only setPermissionRequestHandler and setPermissionCheckHandler.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- see SAFETY above
  const session = {
    setPermissionRequestHandler(handler: RequestHandler | null) {
      request = handler
    },
    setPermissionCheckHandler(handler: CheckHandler | null) {
      checkHandler = handler
    },
  } as unknown as Session

  const sender = (id: number) => {
    // SAFETY: permission handlers read only `webContents.id`.
    return { id } as WebContents
  }

  const ask = (
    id: number,
    permission: Permission,
    details: RequestDetails = { requestingUrl: url, isMainFrame: true },
  ) =>
    new Promise<boolean>((resolve) => {
      if (!request) throw new Error("Missing permission request handler")
      request(sender(id), permission, resolve, details)
    })

  const check = (
    id: number | null,
    permission: Permission,
    details: CheckDetails = { requestingUrl: url, isMainFrame: true },
  ) => {
    if (!checkHandler) throw new Error("Missing permission check handler")

    return checkHandler(id === null ? null : sender(id), permission, origin, details)
  }

  return { session, ask, check }
}

function createWindow(id: number, session: Session) {
  let destroyed = false
  const winEvents = new EventEmitter()
  const contentsEvents = new EventEmitter()

  // SAFETY: allowRendererPermissions reads only `isDestroyed`, `once`, and `webContents` (`id`, `session`, `isDestroyed`, `once`).
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- see SAFETY above
  const win = {
    isDestroyed: () => destroyed,
    once: winEvents.once.bind(winEvents),
    webContents: {
      id,
      session,
      isDestroyed: () => destroyed,
      once: contentsEvents.once.bind(contentsEvents),
    },
  } as unknown as BrowserWindow

  return {
    win,
    close() {
      destroyed = true
      contentsEvents.emit("destroyed")
      winEvents.emit("closed")
    },
  }
}

function createHeaderSession() {
  const permissions = createSession()
  let before: HeaderHandler | undefined

  const webRequest = {
    onBeforeSendHeaders(_filter: WebRequestFilter, handler: HeaderHandler | null) {
      before = handler ?? undefined
    },
    onHeadersReceived() {},
  }

  const session = Object.assign(permissions.session, { webRequest })
  const window = createWindow(1, session)

  allowRendererPermissions(window.win)
  wireRendererHeaders(window.win)

  return (input: Pick<HeaderDetails, "resourceType"> & Partial<HeaderDetails>) =>
    new Promise<HeaderDetails["requestHeaders"]>((resolve) => {
      if (!before) throw new Error("Missing before-send-headers handler")

      // SAFETY: the handler only reads the request properties below and the frame's URL and parent.
      before(
        {
          url: "http://127.0.0.1:4096/session",
          method: "GET",
          webContentsId: 1,
          frame: { parent: null, url },
          ...input,
          requestHeaders: { ...input.requestHeaders },
        } as HeaderDetails,
        (response) => resolve(response.requestHeaders ?? {}),
      )
    })
}

test("retains permissions across all live windows on a shared session and revokes closed ones", async () => {
  const shared = createSession()
  const first = createWindow(1, shared.session)
  const second = createWindow(2, shared.session)

  allowRendererPermissions(first.win)
  allowRendererPermissions(second.win)

  const audioReq: RequestDetails = { requestingUrl: url, isMainFrame: true, mediaTypes: ["audio"] }
  const audioCheck: CheckDetails = { requestingUrl: url, isMainFrame: true, mediaType: "audio" }

  expect(await shared.ask(1, "notifications")).toBe(true)
  expect(await shared.ask(2, "notifications")).toBe(true)
  expect(await shared.ask(99, "notifications")).toBe(false)

  expect(shared.check(1, "clipboard-sanitized-write")).toBe(true)
  expect(shared.check(2, "clipboard-sanitized-write")).toBe(true)
  expect(shared.check(99, "clipboard-sanitized-write")).toBe(false)

  expect(await shared.ask(1, "media", audioReq)).toBe(true)
  expect(shared.check(1, "media", audioCheck)).toBe(true)

  second.close()
  expect(await shared.ask(2, "notifications")).toBe(false)
  expect(shared.check(2, "clipboard-sanitized-write")).toBe(false)
  expect(await shared.ask(1, "notifications")).toBe(true)
  expect(shared.check(1, "clipboard-sanitized-write")).toBe(true)
  expect(await shared.ask(1, "media", audioReq)).toBe(true)

  first.close()
  expect(await shared.ask(1, "notifications")).toBe(false)
  expect(shared.check(null, "notifications", { isMainFrame: false })).toBe(false)
})

test("hands the plugin port only to the app's own document, never to a page the window went to", () => {
  const window = (url: string, destroyed = false) => ({
    isDestroyed: () => destroyed,
    webContents: { isDestroyed: () => false, mainFrame: { url } },
  })

  expect(receivesPluginPort(window(url))).toBe(true)
  expect(receivesPluginPort(window("oc://renderer/settings.html#/browser"))).toBe(true)
  // A web page, a preview, another host on the app's scheme and an address that only looks like the app's.
  expect(receivesPluginPort(window("https://evil.test/"))).toBe(false)
  expect(receivesPluginPort(window("oc-preview://file/index.html"))).toBe(false)
  expect(receivesPluginPort(window("oc://evil/index.html"))).toBe(false)
  expect(receivesPluginPort(window("https://renderer.evil.test/oc://renderer/index.html"))).toBe(false)
  expect(receivesPluginPort(window(""))).toBe(false)
  expect(receivesPluginPort(window(url, true))).toBe(false)
})

test("credentials application API transports without credentialing document media", async () => {
  SidecarCredentials.set({ url: "http://127.0.0.1:4096", password: "fixture" })
  const request = createHeaderSession()
  const expected = `Basic ${Buffer.from("opencode:fixture").toString("base64")}`

  for (const [resourceType, authorization] of [
    ["xhr", expected],
    ["webSocket", expected],
    ["image", undefined],
    ["media", undefined],
  ] as const) {
    const headers = await request({ resourceType })
    expect(headers.Authorization).toBe(authorization)
  }

  const image = {
    resourceType: "image" as const,
    url: "http://127.0.0.1:4096/api/fs/read/preview.png",
    requestHeaders: { "Sec-Fetch-Mode": "cors" },
    initiatorOrigin: origin,
  }

  for (const [input, authorization] of [
    [image, expected],
    [{ ...image, resourceType: "media", url: "http://127.0.0.1:4096/api/fs/read/clip.webm" }, expected],
    [{ ...image, resourceType: "media", url: "http://127.0.0.1:4096/api/fs/read/clip.wav" }, expected],
    [{ ...image, requestHeaders: { "Sec-Fetch-Mode": "no-cors" } }, undefined],
    [{ ...image, initiatorOrigin: "null" }, undefined],
    [{ ...image, url: "http://127.0.0.1:4096/api/info" }, undefined],
    [{ ...image, method: "POST" }, undefined],
    [{ ...image, url: "http://127.0.0.1:4097/api/fs/read/preview.png" }, undefined],
    [{ ...image, webContentsId: 2 }, undefined],
    [{ ...image, frame: undefined }, undefined],
  ] satisfies [Parameters<typeof request>[0], string | undefined][]) {
    expect((await request(input)).Authorization).toBe(authorization)
  }

  SidecarCredentials.set({ url: "http://127.0.0.1:4096", password: null })
})
