/** A ref for a notice window's content: Main sizes the window to it on every change. */
export function fitNotice(panel: HTMLElement | null) {
  if (!panel) {
    return
  }

  const observer = new ResizeObserver(() => void window.desktop.resizeToast(Math.ceil(panel.getBoundingClientRect().height)))
  observer.observe(panel)

  return () => observer.disconnect()
}
