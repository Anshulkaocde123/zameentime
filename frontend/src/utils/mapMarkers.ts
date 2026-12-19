export function createTargetPinElement(): HTMLDivElement {
  const wrapper = document.createElement("div");
  wrapper.className = "pointer-events-none relative flex items-center justify-center";
  wrapper.setAttribute("role", "presentation");
  wrapper.setAttribute("aria-hidden", "true");
  wrapper.setAttribute("aria-label", "Selected plot marker");
  wrapper.innerHTML = `
    <span class="zt-pin-pulse absolute h-8 w-8 rounded-full border border-white/50 bg-white/15"></span>
    <span class="relative flex h-4 w-4 items-center justify-center rounded-full border-2 border-white bg-[#12151A]/95 shadow-md">
      <span class="h-1.5 w-1.5 rounded-full bg-white"></span>
    </span>
  `;
  return wrapper;
}

export function createHotspotBadgeElement(
  rankLabel: string,
  isSelected: boolean,
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = rankLabel;
  btn.setAttribute("aria-label", `Flood Zone ${rankLabel}`);
  btn.className = isSelected
    ? "cursor-pointer rounded border border-amber-300/80 bg-amber-400 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold leading-none tabular-nums text-[#0A0C0F] shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
    : "cursor-pointer rounded border border-white/15 bg-[#12151A]/92 px-1.5 py-0.5 font-mono text-[9.5px] font-medium leading-none tabular-nums text-[#F3F4F6] shadow backdrop-blur-sm hover:border-white/35 hover:bg-[#1A1F27] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40";
  return btn;
}
