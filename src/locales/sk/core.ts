// Slovak translations (core). Keys are the English texts used in the code.
//
// These are the fixed messages the Rust side (src-tauri/src) returns to the window. Rust is
// English-only; messages built with format!() carry variable parts and stay in English.

export const core: Record<string, string> = {
  // src-tauri/src/lib.rs
  "This tab has no running agent.": "Táto karta nemá spusteného agenta.",
  "The conversation is not ready yet.": "Rozhovor ešte nie je pripravený.",
  "The Antigravity CLI did not install – it can be installed manually from antigravity.google.": "Antigravity CLI sa nenainštaloval – dá sa nainštalovať ručne z antigravity.google.",
  "The Google sign-in did not finish.": "Prihlásenie účtom Google sa nedokončilo.",
  "The Google sign-in took too long – try again.": "Prihlásenie účtom Google trvalo pridlho – skús to znova.",
  "The project folder does not exist.": "Priečinok projektu neexistuje.",
  "The file does not exist.": "Súbor neexistuje.",
  "The file is outside the project.": "Súbor je mimo projektu.",
  "The file is too large to open here.": "Súbor je priveľký, tu sa neotvorí.",
  "This is not a text file.": "Toto nie je textový súbor.",
  "Only web links can be opened.": "Otvoriť sa dajú len webové odkazy.",
  "The link could not be opened.": "Odkaz sa nepodarilo otvoriť.",
  "The agent is not installed – type /setup to install it.": "Agent nie je nainštalovaný – napíš /setup a doinštaluj ho.",
  "The agent did not return a session id.": "Agent nevrátil číslo relácie.",
  "Node.js is missing – type /setup to install it.": "Chýba Node.js – napíš /setup a doinštaluj ho.",
  "The main window does not exist.": "Hlavné okno neexistuje.",
  "Could not find the screen.": "Nenašiel som obrazovku.",
  "The room window does not exist.": "Okno postavičky neexistuje.",

  // src-tauri/src/acp.rs
  "The agent has no input.": "Agent nemá vstup.",
  "The agent has no output.": "Agent nemá výstup.",
  "The agent has no error output.": "Agent nemá chybový výstup.",
  "The agent exited before it answered.": "Agent sa ukončil skôr, než odpovedal.",
  "The agent is no longer running.": "Agent už nebeží.",

  // src-tauri/src/settings.rs
  "The settings must be an object.": "Nastavenia musia byť objekt.",

  // src-tauri/src/setup.rs
  "Node.js was installed, but Agent Nook cannot see it – try starting Agent Nook again.":
    "Node.js sa nainštaloval, ale Agent Nook ho nevidí – skús Agent Nook spustiť znova.",
  "Node.js is needed first.": "Najprv treba Node.js.",
  "npm (the tool for downloading packages) is missing next to Node.js.":
    "Pri Node.js chýba npm (nástroj na sťahovanie balíčkov).",
  "The picture is too large.": "Obrázok je priveľký.",
  "The C# language server is not installed.": "Jazykový server C# nie je nainštalovaný.",
  "The C# language server does not answer.": "Jazykový server C# neodpovedá.",
  "The C# language server ended right away.": "Jazykový server C# hneď skončil.",
  "The TypeScript language server is not installed.": "Jazykový server TypeScriptu nie je nainštalovaný.",
  "The TypeScript language server does not answer.": "Jazykový server TypeScriptu neodpovedá.",
  "The language server ended right away.": "Jazykový server hneď skončil.",
  "The language server is not running.": "Jazykový server nebeží.",
  "Unknown language server.": "Neznámy jazykový server.",
  "Git took too long.": "Git trval príliš dlho.",
  "Write what the commit is about first.": "Najprv napíš, o čom commit je.",
  "Nothing is chosen to commit.": "Na commit nie je nič vybraté.",
  "This is not a valid branch name.": "Toto nie je platné meno vetvy.",
  "Unknown action.": "Neznáma akcia.",
  "Unknown commit.": "Neznámy commit.",
  "Checking the project took too long.": "Kontrola projektu trvala príliš dlho.",
  "Nothing to check was found here (no .NET project and no tsconfig.json).": "Nie je tu čo kontrolovať (žiadny projekt .NET ani tsconfig.json).",
  "This cannot be debugged.": "Toto sa nedá ladiť.",
  "Debugging works for .NET programs only (for now).": "Ladenie zatiaľ funguje len pre programy .NET.",
  "The build failed.": "Zostavenie zlyhalo.",
  "The built program was not found.": "Zostavený program sa nenašiel.",
  "The debugger is not installed.": "Ladiaci program nie je nainštalovaný.",
  "The debugger ended right away.": "Ladiaci program hneď skončil.",
  "The debugger is not running.": "Ladiaci program nebeží.",
  "The debugger does not answer.": "Ladiaci program neodpovedá.",
  "The download failed.": "Sťahovanie zlyhalo.",
  // Checkpoints (src-tauri/src/checkpoints.rs)
  "This folder is too large to keep track of changes.": "Tento priečinok je príliš veľký na sledovanie zmien.",
  "Keeping track of changes took too long.": "Sledovanie zmien trvalo príliš dlho.",
  "Unknown checkpoint.": "Neznámy uložený stav.",
  "This file cannot be shown as text.": "Tento súbor sa nedá ukázať ako text.",
  "Git could not be installed – get it from git-scm.com.": "Git sa nepodarilo nainštalovať – stiahni ho z git-scm.com.",
  "The terminal is closed.": "Terminál je zavretý.",
  "Nothing to run was found in this folder.": "V tomto priečinku sa nenašlo nič na spustenie (.NET, npm, Cargo, Go, Python).",
  "Nothing answers at this address.": "Na tejto adrese nič neodpovedá – server asi nebeží.",
  "The address did not answer like a web server.": "Adresa neodpovedala ako webový server.",
  "Not an address on this computer.": "Toto nie je adresa na tomto počítači.",
  "Merged the server's commits with yours.": "Commity zo servera sa spojili s tvojimi.",
  "You and the server changed the same places.": "Ty aj server ste zmenili tie isté miesta – vyber pri každom súbore verziu.",
};
