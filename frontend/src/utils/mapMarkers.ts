export function createTargetPinElement(): HTMLDivElement {
  const wrapper = document.createElement("div");
  wrapper.className = "pointer-events-none relative flex items-center justify-center";
  wrapper.innerHTML = `
    <span class="zt-pin-pulse absolute h-8 w-8 rounded-full border border-cyan-400/70 bg-cyan-400/20"></span>
    <span class="relative flex h-4 w-4 items-center justify-center rounded-full border-2 border-cyan-300 bg-slate-950/90 shadow-[0_0_12px_rgba(34,211,238,0.9)]">
      <span class="h-1.5 w-1.5 rounded-full bg-cyan-300"></span>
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
  btn.className = isSelected
    ? "cursor-pointer rounded border border-amber-300 bg-amber-500/90 px-1 py-0.5 font-mono text-[9px] font-bold leading-none text-slate-950 shadow-[0_0_10px_rgba(251,191,36,0.7)]"
    : "cursor-pointer rounded border border-amber-400/50 bg-slate-950/85 px-1 py-0.5 font-mono text-[9px] font-semibold leading-none text-amber-300 shadow backdrop-blur-sm hover:border-amber-300 hover:bg-amber-500/20";
  return btn;
}
