import "./linux-titlebar.css"

export function LinuxTitlebar(props: { title: string; zoom: number }) {
  return (
    <div class="linux-window-titlebar" aria-hidden="true" style={{ "--linux-window-titlebar-zoom": props.zoom }}>
      <bdi dir="auto">{props.title}</bdi>
    </div>
  )
}
