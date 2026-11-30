export function setupDisplayControls() {
  const byId = id => document.getElementById(id);
  const viewport = byId("viewport");
  const bar = byId("fps").parentElement;
  const toggles = [byId("hudToggle"), byId("hudFull")];
  const preference = "hydra-hide-overlay";
  let hidden = false;
  try { hidden = localStorage.getItem(preference) === "true"; } catch {}

  function update() {
    viewport.classList.toggle("quiet", hidden);
    bar.classList.toggle("quiet", hidden);
    for (const button of toggles) button.setAttribute("aria-pressed", String(hidden));
  }
  function toggle() {
    hidden = !hidden;
    try { localStorage.setItem(preference, String(hidden)); } catch {}
    update();
  }
  function expand(on) {
    viewport.classList.toggle("expanded", on);
    document.body.classList.toggle("expanded-view", on);
    byId("exitFull").hidden = !on;
    byId("hudFull").hidden = !on;
    (on ? viewport : bar).append(byId("fps"));
    (on ? viewport : byId("full")).focus();
  }
  for (const button of toggles) button.onclick = toggle;
  byId("full").onclick = async () => {
    try { await viewport.requestFullscreen(); }
    catch { expand(true); }
  };
  byId("exitFull").onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else expand(false);
  };
  document.addEventListener("fullscreenchange", () => expand(document.fullscreenElement === viewport));
  document.addEventListener("keydown", event => {
    if (!viewport.classList.contains("expanded")) return;
    if (event.code === "KeyH" && event.altKey && event.shiftKey) {
      if (!event.repeat) toggle();
    } else if (event.key === "Escape" && !document.fullscreenElement) {
      expand(false);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  update();
}
