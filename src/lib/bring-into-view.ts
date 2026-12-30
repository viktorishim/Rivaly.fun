// For messages that appear below a button: on a phone the tab bar would cover them.
export function bringIntoView(el: HTMLElement | null) {
  el?.scrollIntoView({ block: "nearest" });
}
