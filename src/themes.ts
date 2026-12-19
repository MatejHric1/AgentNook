// Ponuka „Motív“.

import { applyTheme, BUDDIES, type Buddy, currentBuddy, currentTheme, FESTIVE_KEY, isFestive, isQuiet, QUIET_KEY, setBuddy, setFlag, setTheme, THEMES } from "./mascot";
import { currentPetWidth, PET_SIZES, setPetWidth } from "./mascot";
import { menuEl, themeBtn } from "./dom";
import { closeMenu, menuItem } from "./menu";
import { addMessage } from "./messages";
import { active } from "./state";

// --- Ponuka „Motív“: sada (postavička, izba, farby okna) a dva prepínače ---

export function openThemes() {
  if (!menuEl.hidden) return closeMenu();
  menuEl.replaceChildren();
  menuEl.hidden = false;
  const now = currentTheme().id;
  for (const t of THEMES) {
    // Bez postavičky nie je na čo kliknúť, tak rovno povieme, ako sa okno otvára.
    const hint = t.id === "calm" ? "okno potom: Ctrl+Alt+A" : "";
    menuItem(t.name, t.id === now ? "✓" : hint, () => {
      setTheme(t.id);
      if (t.id === "calm" && active) {
        addMessage(active, "note", "Postavička je schovaná. Okno otvoríš skratkou Ctrl+Alt+A alebo ikonou pri hodinách; vrátiš ju v ponuke Motív.");
      }
    });
  }
  menuEl.append(document.createElement("hr"));
  menuItem("Vianočná výzdoba", isFestive() ? "zapnutá" : "vypnutá", () => setFlag(FESTIVE_KEY, !isFestive()));
  menuItem("Hlášky postavičky", isQuiet() ? "vypnuté" : "zapnuté", () => setFlag(QUIET_KEY, !isQuiet()));
  menuEl.append(document.createElement("hr"));
  for (const [width, name] of Object.entries(PET_SIZES)) {
    menuItem(`Izba: ${name}`, Number(width) === currentPetWidth() ? "✓" : "", () => setPetWidth(Number(width)));
  }
  menuEl.append(document.createElement("hr"));
  for (const [kind, name] of Object.entries(BUDDIES) as [Buddy, string][]) {
    menuItem(kind ? `Zvieratko: ${name}` : "Bez zvieratka", kind === currentBuddy() ? "✓" : "", () => setBuddy(kind));
  }
}

applyTheme();
themeBtn.addEventListener("click", openThemes);
