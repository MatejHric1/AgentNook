// Slovak translations (tools). Keys are the English texts used in the code.

export const tools: Record<string, string> = {
  "Claude Code and Codex agents": "Agenti Claude Code a Codex",
  "Gemini (Google's Antigravity CLI)": "Gemini (Antigravity CLI od Googlu)",
  "optional – about 300 MB, downloaded from Google": "nepovinné – asi 300 MB, stiahne sa od Googlu",
  "paste a picture from the clipboard into the message": "vložiť obrázok zo schránky do správy",
  "Close (Esc)": "Zavrieť (Esc)",
  "Close": "Zavrieť",
  "Setup": "Nastavenie",
  "Show usage (/usage)": "Ukázať spotrebu (/usage)",
  "The agent is working – you can change these when it finishes.": "Agent pracuje – zmeniť sa to dá, keď dokončí.",
  // Slash commands (src/commands.ts)
  "Usage: chat context and subscription limits": "Spotreba: kontext rozhovoru a limity predplatného",
  "Pick the model, effort and permissions (or directly: /model sonnet)": "Vybrať model, úsilie a povolenia (alebo rovno: /model sonnet)",
  "Start a new chat in this project (Ctrl+N)": "Začať nový rozhovor v tomto projekte (Ctrl+N)",
  "Delete this chat – asks first (Ctrl+D)": "Zmazať tento rozhovor – najprv sa opýta (Ctrl+D)",
  "Check whether a newer version of Agent Nook is out": "Pozrieť, či nevyšla novšia verzia Agent Nooku",
  "Check and install what Agent Nook needs": "Skontrolovať a doinštalovať, čo Agent Nook potrebuje",
  "Model: {0}": "Model: {0}",
  "Couldn't find the model “{0}” – pick one from the list.": "Model „{0}“ som v ponuke nenašiel – vyber si zo zoznamu.",

  // Usage (src/usage.ts, src/format.ts)
  "5-hour limit": "Limit na 5 hodín",
  "Weekly limit": "Týždenný limit",
  "Weekly limit including extra usage": "Týždenný limit vrátane doplatku",
  "{0}%": "{0} %",
  "Usage – {0}": "Spotreba – {0}",
  "Checking…": "Zisťujem…",
  "{0} of {1} tokens": "{0} z {1} tokenov",
  "estimated cost {0} {1}": "orientačná cena {0} {1}",
  "Context of this chat": "Kontext tohto rozhovoru",
  "resets {0}": "obnoví sa {0}",
  "The agent hasn't sent any data yet – it shows up after the first message.": "Agent zatiaľ žiadne údaje neposlal – objavia sa po prvej správe.",
  "The chat context is still empty.": "Kontext rozhovoru je zatiaľ prázdny.",
  "5-hour": "5 h",
  "weekly": "týždeň",
  "{0} limit {1}%": "limit {0} {1} %",

  // Relative times (src/format.ts)
  "just now": "teraz",
  "{0} min ago": "pred {0} min",
  "{0} h ago": "pred {0} h",
  "yesterday": "včera",

  // Chat settings panel (src/settings-panel.ts)
  "Model": "Model",
  "Who's working": "Kto pracuje",
  "Effort": "Úsilie",
  "faster": "rýchlejšie",
  "more thorough": "dôkladnejšie",
  "Permissions": "Povolenia",

  // Setup guide (src/setup.ts)
  "Everything needed is installed": "Všetko potrebné je nainštalované",
  "A few things still need installing": "Ešte treba doinštalovať",
  "Working… this can take a few minutes.": "Pracujem… môže to trvať pár minút.",
  "installed ({0})": "nainštalovaný ({0})",
  "missing – the agents run in it. Windows will ask for permission.": "chýba – v ňom agenti bežia. Windows sa opýta na povolenie.",
  "Reinstall": "Nainštalovať znova",
  "Install": "Nainštalovať",
  "installed": "nainštalovaní",
  "missing – a few hundred MB will be downloaded": "chýbajú – stiahne sa niekoľko sto MB",
  "Download again": "Stiahnuť znova",
  "Download": "Stiahnuť",

  // Updates (src/update.ts)
  "Update to {0}": "Aktualizovať na {0}",
  "Version {0} is out – the button is up in the title bar.": "Je tu verzia {0} – tlačidlo je hore v lište.",
  "You have the latest version.": "Máš najnovšiu verziu.",
  "Couldn't check for updates: {0}": "Aktualizácie sa nepodarilo overiť: {0}",
  "Downloading the update…": "Sťahujem aktualizáciu…",
  "Update failed – try again": "Aktualizácia zlyhala – skúsiť znova",

  // Theme menu (src/themes.ts)
  "an icon stays on the taskbar": "na lište ostane ikonka",
  "Instead of the room there is a small icon on the taskbar – click it to open the window (or press Ctrl+Alt+A). You can bring the mascot back in the Theme menu.":
    "Namiesto izby je na lište malá ikonka – klikom otvára okno (aj Ctrl+Alt+A). Postavičku vrátiš v ponuke Motív.",
  "Christmas decorations": "Vianočná výzdoba",
  "Code editor (Files)": "Editor kódu (Súbory)",
  "Save files automatically": "Ukladať súbory automaticky",
  "on": "zapnutá",
  "off": "vypnutá",
  "Mascot remarks": "Hlášky postavičky",
  "shown": "zapnuté",
  "muted": "vypnuté",
  "Room: {0}": "Izba: {0}",
  "Pet: {0}": "Zvieratko: {0}",
  "No pet": "Bez zvieratka",

  // Keyboard shortcuts (src/help.ts)
  "show / hide the window (from anywhere)": "ukázať / schovať okno (odkiaľkoľvek)",
  "open a folder as a new project": "otvoriť priečinok ako nový projekt",
  "recent projects": "nedávne projekty",
  "new chat": "nový rozhovor",
  "delete the chat (asks first)": "zmazať rozhovor (opýta sa)",
  "send the message": "odoslať správu",
  "new line in the message": "nový riadok v správe",
  "command menu (/usage, /model, /setup…)": "ponuka príkazov (/usage, /model, /setup…)",
  "bigger / smaller text": "väčšie / menšie písmo",
  "default text size": "pôvodná veľkosť písma",
  "full-screen window / back": "okno na celú obrazovku / späť",
  "this overview": "tento prehľad",
  "close the menu, otherwise hide the window": "zavrieť ponuku, inak schovať okno",
  "Keyboard shortcuts": "Klávesové skratky",

  // Window and title bar (src/window.ts, src/chrome.ts)
  "Quit?": "Ukončiť?",
  "No project": "Žiadny projekt",
  "Stop": "Zastaviť",
  "Send (Enter)": "Odoslať (Enter)",
};
