import { desktopWindowTitle } from "../../shared/window-title"
import "./linux-titlebar.css"

export function LinuxTitlebar(props: { zoom: number }) {
  return (
    <div class="linux-window-titlebar" aria-hidden="true" style={{ "--linux-window-titlebar-zoom": props.zoom }}>
      <bdi dir="auto">{desktopWindowTitle}</bdi>
    </div>
  )
}
