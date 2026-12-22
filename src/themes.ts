// The "Theme" menu.

import { applyTheme, BUDDIES, type Buddy, currentBuddy, currentTheme, FESTIVE_KEY, isFestive, isQuiet, QUIET_KEY, setBuddy, setFlag, setTheme, THEMES } from "./mascot";
import { currentPetWidth, PET_SIZES, setPetWidth } from "./mascot";
import { menuEl, themeBtn } from "./dom";
import { isAutosaveOn, isEditorOn, setAutosave, setEditorOn } from "./files";
import { type Lang, lang, LANGS, t } from "./i18n";
import { setLang } from "./lang";
import { closeMenu, menuItem } from "./menu";
import { isOnTop, setOnTop } from "./window";
import { addMessage } from "./messages";
import { active } from "./state";

// --- The "Theme" menu: the set (mascot, room, window colours), a few switches and the language ---

export function openThemes() {
  if (!menuEl.hidden) return closeMenu();
  menuEl.replaceChildren();
  menuEl.hidden = false;
  const now = currentTheme().id;
  for (const theme of THEMES) {
    // Without a mascot there is nothing to click, so we say right away how the window opens.
    const hint = theme.id === "calm" ? t("an icon stays on the taskbar") : "";
    menuItem(theme.name, theme.id === now ? "✓" : hint, () => {
      setTheme(theme.id);
      if (theme.id === "calm" && active) {
        addMessage(active, "note", t("Instead of the room there is a small icon on the taskbar – click it to open the window (or press Ctrl+Alt+A). You can bring the mascot back in the Theme menu."));
      }
    });
  }
  menuEl.append(document.createElement("hr"));
  menuItem(t("Christmas decorations"), isFestive() ? t("on") : t("off"), () => setFlag(FESTIVE_KEY, !isFestive()));
  menuItem(t("Mascot remarks"), isQuiet() ? t("muted") : t("shown"), () => setFlag(QUIET_KEY, !isQuiet()));
  menuItem(t("Code editor (Files)"), isEditorOn() ? t("on") : t("off"), () => setEditorOn(!isEditorOn()));
  menuItem(t("Save files automatically"), isAutosaveOn() ? t("on") : t("off"), () => setAutosave(!isAutosaveOn()));
  menuItem(t("Keep the window above other programs"), isOnTop() ? t("on") : t("off"), () => setOnTop(!isOnTop()));
  menuEl.append(document.createElement("hr"));
  for (const [width, name] of Object.entries(PET_SIZES)) {
    menuItem(t("Room: {0}", name), Number(width) === currentPetWidth() ? "✓" : "", () => setPetWidth(Number(width)));
  }
  menuEl.append(document.createElement("hr"));
  for (const [kind, name] of Object.entries(BUDDIES) as [Buddy, string][]) {
    menuItem(kind ? t("Pet: {0}", name) : t("No pet"), kind === currentBuddy() ? "✓" : "", () => setBuddy(kind));
  }
  menuEl.append(document.createElement("hr"));
  // Languages go by their own name, so they are not translated.
  for (const [code, name] of Object.entries(LANGS) as [Lang, string][]) {
    menuItem(name, code === lang ? "✓" : "", () => setLang(code));
  }
}

applyTheme();
themeBtn.addEventListener("click", openThemes);
