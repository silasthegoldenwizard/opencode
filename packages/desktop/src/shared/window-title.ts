export const desktopWindowTitle = "OpenHades 0.1.0"

export function formatDesktopWindowTitle(backendVersion?: string) {
  return backendVersion ? `${desktopWindowTitle} · OpenCode ${backendVersion}` : desktopWindowTitle
}
