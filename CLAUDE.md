# Agent Nook

Malá aplikácia pre Windows: okno s AI pomocníkmi na programovanie (Claude Code, Codex/ChatGPT, neskôr ďalší), ktoré sedí na lište pri hodinách, dá sa vyvolať skratkou, pripnúť k dolnému okraju alebo odtrhnúť ako samostatné okno. Nie je viazaná na jeden editor – pracuje nad ľubovoľným priečinkom, takže funguje aj popri Visual Studiu Community (to si zmenené súbory načíta samo).

Do 20. 12. 2026 sa volala „AgentBar“ (to meno aj samotné „Nook“ sú obsadené inými aplikáciami). Priečinok projektu ostal `c:\AgentBar` a podpisový kľúč `agentbar.key`; všetko ostatné (identifikátor `sk.agentnook.app`, kľúče `agentnook.*`, repozitár `MatejHric1/AgentNook`) je už po novom. Nastavenia zo starej verzie sa pri prvom štarte prenesú (`migrate_old` v [src-tauri/src/settings.rs](src-tauri/src/settings.rs)).

Komunikácia s používateľom: **po slovensky**, jednoducho. Používateľ sa na projekte chce naučiť Rust – pri kóde v Ruste krátko vysvetliť, čo je pre nováčika nové (vlastníctvo, `Result`, async), ale nezahlcovať.

## Jazyk kódu a aplikácie (projekt je open source, licencia MIT)
- **Kód, komentáre, commity a README sú po anglicky.** Komentáre v Ruste naďalej vysvetľujú veci pre nováčika – len po anglicky. S používateľom sa ďalej hovorí po slovensky; tento súbor ostáva slovenský.
- **Texty v aplikácii**: v kóde je anglický text ako kľúč, `t("English text", …)` z [src/i18n.ts](src/i18n.ts) (zástupky `{0}`, `{1}`). Slovenčina je slovník v [src/locales/sk.ts](src/locales/sk.ts) + `src/locales/sk/*.ts`; čo v ňom chýba, ukáže sa po anglicky. **Každý nový text pridať aj do slovenského slovníka.** Kľúč musí byť obyčajný reťazec (žiadne `${}`).
- Statické HTML: `data-i18n` (text prvku) a `data-i18n-attrs="title aria-label"` (atribúty), prekladá `applyDom`.
- Rust texty neprekladá: vracia pevné anglické správy a okno ich preloží cez `t(String(error))` (slovník `sk/core.ts`). Ponuku pri hodinách popíše okno príkazom `set_tray_labels`.
- Jazyk: `agentnook.lang` (`en` / `sk`), predvolene podľa Windows; výber je v ponuke „Motív“ (`setLang` v [src/lang.ts](src/lang.ts) obe okná načíta znova). `i18n.ts` nesmie importovať Tauri – používa ho aj `format.ts` a testy (tie bežia vždy po anglicky).

## Stack (rozhodnuté)
- **Tauri 2** – jadro v **Ruste** (spúšťanie agentov, čítanie ich výstupu, okná, ikona na lište, skratka), vzhľad v **TypeScripte** (HTML/CSS vo WebView2).
- Zamietnuté: C/C++ (pekné okno by trvalo mesiace), Go + Wails (slabšia podpora okien a lišty), C# (používateľ ho pozná, chce niečo nové).

## Ako sa pripájajú dodávatelia
- Nepíšeme vlastného agenta. Spúšťame hotové nástroje na pozadí a ich výstup (udalosti v JSON) vykresľujeme. Používa sa tak predplatné používateľa, nie platené kľúče API.
- Claude Code je nainštalovaný (`claude`), režim bez terminálu: `claude -p --output-format stream-json` (prípadne aj `--input-format stream-json`). Presné prepínače overiť v dokumentácii, nie spamäti.
- Codex (`codex`) zatiaľ nainštalovaný nie je.
- **Rozhodnuté: Agent Client Protocol (ACP)** – overené naostro 18. 12. 2026, funguje s predplatným. Rust spúšťa cez `node` oficiálny adaptér `@agentclientprotocol/claude-agent-acp` (je v `node_modules`) a rozpráva sa s ním riadkami JSON-RPC ([src-tauri/src/acp.rs](src-tauri/src/acp.rs)). Pre Codex existuje `@agentclientprotocol/codex-acp` – pôjde tým istým kódom.

- **Karty**: každá karta = priečinok + dodávateľ + vlastný proces agenta, bežia naraz. Rust ich drží v `HashMap` podľa mena karty ([src-tauri/src/lib.rs](src-tauri/src/lib.rs)), okno v poli `tabs` ([src/main.ts](src/main.ts)). Agent sa spúšťa až pri prvom otvorení karty. Karta, ktorá je 15 minút na pozadí bez práce, sa uspí (`sleepTab` v [src/tabs.ts](src/tabs.ts), pravidlo `canSleep` vo `format.ts`): proces agenta sa zastaví, karta ostane a klik ju zobudí a načíta rozhovor späť. Otvorená karta, pracujúca karta ani karta čakajúca na povolenie sa neuspáva.
- **Codex**: adaptér je nainštalovaný a zapojený (prepínač pri poli na písanie). Vyžaduje prihlásenie účtom ChatGPT – ak agent vráti chybu -32000, okno ponúkne tlačidlo (ACP metóda `authenticate`). Prihlásenie kľúčom API zámerne neponúkame.
- **Gemini**: tretí dodávateľ, beží cez **Antigravity CLI** od Googlu (`agy.exe acp`, hovorí ACP sám, bez Node.js). Starý Gemini CLI (`@google/gemini-cli`) Google 18. 6. 2026 pre osobné účty vypol – nepoužívať. `agy` nie je balík npm: inštaluje ho oficiálny skript `https://antigravity.google/cli/install.ps1` do `%LOCALAPPDATA%\agy\bin` (`agy_path`, príkaz `install_gemini` v [src-tauri/src/setup.rs](src-tauri/src/setup.rs)). Prihlásenie len účtom Google (`oauth-personal`); kľúč API a firemnú platformu zámerne neponúkame. Je nepovinný: `setup_status` ho hlási zvlášť (`gemini`), aplikácia je pripravená aj bez neho.
- Udalosti z Rustu do okna nesú meno karty (`{ tab, message }`), podľa neho sa smerujú.
- Model, úsilie a režim povolení sú výbery pod poľom na písanie – berú sa z `configOptions` a `modes`, ktoré agent vráti (`session/set_config_option`, `session/set_mode`). Spotreba (kontext, limit predplatného) sa číta z `usage_update` a `quota/status_update`.
- „Rozhovory ▾“ = `session/list` + `session/load` (agent starý rozhovor prehrá ako bežné udalosti) a nový rozhovor v tej istej karte.
- Karty, ich posledný rozhovor (`resume`) a nedávne projekty sa pamätajú v `localStorage`; po spustení sa obnovia.
- Rozhovor bez projektu: „Len rozhovor (bez projektu)“ pod „+“ otvorí vždy novú kartu „Chat“ (druhá je „Chat 2“…) nad priečinkom `%APPDATA%\sk.agentnook.app\Chat` (príkaz `chat_folder`); medzi nedávne projekty sa nezapisuje.
- Hlavička okna má dva riadky: `.bar` (karty, „+“, tlačidlá okna 📌 ▢ – ✕) a `.toolbar` (priečinok aktívnej karty `#where`, ponuky Rozhovory / písmo / Motív / ?). Nové tlačidlá ponúk dávať do `.toolbar`, nech karty majú miesto.
- Karty sa dajú ťahaním preusporiadať (`pointerdown` v `createTab`, `dropIndex`; HTML5 drag-and-drop vo WebView2 s Tauri nefunguje). Rozhovory v ponuke sa dajú pripnúť navrch (`agentnook.chats.pinned`, `pinnedFirst`).
- Ponuka Rozhovory má pri viac ako 5 rozhovoroch pole na hľadanie (`menuSearch`, `matchesQuery` vo `format.ts`).
- Správa napísaná počas práce agenta sa zaradí do poradia (`tab.queue`, `queuePrompt` v [src/prompt.ts](src/prompt.ts)): čaká bledá v rozhovore, odošle sa po skončení ťahu, klik ju zruší. Po zastavení alebo chybe sa neodoslané texty vrátia do poľa na písanie.
- Počas práce agenta je na konci rozhovoru riadok `.working` (bodky, čo agent robí, čas, pribudnuté tokeny): `showWorking` / `setWorking` / `hideWorking` v [src/messages.ts](src/messages.ts). `append` drží poradie: obsah → správy v poradí → riadok `.working`.
- Izba sa pri zmene šírky alebo motívu načíta znova a stav by zabudla: po štarte pošle `pet-ready` a hlavné okno jej stav zopakuje (`resendToRoom` v [src/mascot.ts](src/mascot.ts)).
- Agent začína každý nový alebo načítaný rozhovor s predvoleným modelom. Karta si preto pamätá voľby používateľa (`tab.prefs`: model, úsilie, režim povolení; ukladá sa s kartami) a `reapplyPrefs` ich po každom štarte rozhovoru nastaví znova.
- Počas práce agenta sa panel modelu dá otvoriť, ale je len na čítanie (`lockPanel`); `/usage` a `/model` bez mena sa vykonajú hneď, neradia sa do poradia.
- Veci „len na pozretie“ (`/usage`, `/setup`) sa ukazujú vo vyskakovacom okienku nad rozhovorom ([src/popup.ts](src/popup.ts), `openPopup` / `closePopup`, Esc zavrie), nie ako karty v rozhovore. Text spotreby pod poľom na písanie ho otvára klikom.
- Obrázky v správe ([src/attachments.ts](src/attachments.ts)): Ctrl+V zo schránky alebo sponka pri odoslaní; čakajú ako náhľady nad poľom (`tab.pictures`), zmenšia sa na max. 1568 bodov a idú agentovi ako ACP bloky `{ type: "image", data, mimeType }` (parameter `images` príkazu `send_prompt`). Klik na náhľad obrázok zväčší (`openPicture` v `popup.ts`). Tlačidlo `#snip` spustí výstrižok Windows (`ms-screenclip:`, príkaz `screen_clip`), počká na zmenu schránky (`clipboard_seq`) a obrázok z nej prečíta cez `tauri-plugin-clipboard-manager` (`readImage`) – `navigator.clipboard.read()` funguje len v okne v popredí, preto nie ním.
- Príkazy s lomkou: `/usage`, `/model`, `/new` vybavuje Agent Nook sám (fungujú pre každého dodávateľa), ostatné idú agentovi. Ponuka po napísaní „/“ spája vlastné príkazy s tými, čo pošle agent (`available_commands_update`).
- Riadok nástroja má telo podľa `content` z `tool_call(_update)`: `diff` (zmena súboru, porovnanie riadkov robí `diffLines`) alebo text (výstup príkazu). Úvahy sú zbalené („Premýšľal 3 s“). Zhutnenie rozhovoru chodí ako nástroj s `_meta.claudeCode.toolName = "compact"`.
- Limity predplatného sa dajú vypýtať hneď požiadavkou `quota/status` (príkaz `quota_status`), netreba čakať na `quota/status_update`.
- Postavička má nálady (`data-mood` v [src/pet.ts](src/pet.ts)): nervózna po minúte s neprečítanou odpoveďou, smutná po pol hodine s neprečítanou odpoveďou, a po 10 minútach ticha (bez neprečítanej odpovede) sa objaví posteľ (`.cot`, kresba `COT`) a ide spať (`asleep`, `data-rest` keď už leží). Návšteva alebo práca ju zobudí. Skúška: udalosť `pet-mood` náladu na minútu vynúti.
- MCP servery, skilly a pluginy si Claude berie z bežných nastavení Claude Code používateľa; Agent Nook zatiaľ žiadne vlastné nepridáva (`mcpServers: []`).

## Ako je okno rozdelené
- [src/main.ts](src/main.ts) je len vstupný bod (zapojenie a obnova kariet). Zvyšok je v moduloch v `src/`: `types` (tvary údajov), `state` (karty, aktívna karta – mení ju len `setActive`), `dom`, `messages` (vykresľovanie), `diff`, `format` (čisté pomôcky), `chrome`, `settings-panel`, `tabs`, `history`, `events` (udalosti od agenta), `commands` (príkazy s lomkou), `prompt`, `usage`, `setup`, `update`, `themes`, `menu`, `window`, `store`.
- Nastavenia (karty, motív, písmo, poloha izby) žijú v `localStorage` a každá zmena sa cez `remember()` zo [src/store.ts](src/store.ts) zapíše aj do `%APPDATA%\\sk.agentnook.app\\settings.json` ([src-tauri/src/settings.rs](src-tauri/src/settings.rs)). Pri štarte sa zo súboru doplní, čo v okne chýba. Nové nastavenie ukladať cez `remember`, nie priamo.
- Testy: `npm test` (vitest, súbory `src/*.test.ts` – čisté funkcie z `diff` a `format`) a `cargo test` v `src-tauri` (ukladanie nastavení). Logiku, ktorá sa dá oddeliť od stránky, dávať do `format.ts` a otestovať.
- Prehľad skratiek je pod tlačidlom „?“ (F1), zoznam `SHORTCUTS` v [src/help.ts](src/help.ts) – novú skratku doň vždy dopísať.
- Veľkosť a poloha hlavného okna ([src/window.ts](src/window.ts)): ťahaním za okraj karty (`.grip`), naplno tlačidlom ▢ / F11 / dvojklikom na lištu (natívne `maximize`), veľkosť sa pamätá (`agentnook.window.size`, príkaz `resize_main`). Pripináčik 📌 (`agentnook.window.pin`, `agentnook.window.pos`, príkaz `pin_main`): pripnuté okno ostáva, kde ho používateľ položil; odopnuté vyrastá z izby. `anchor_main` pripnuté ani roztiahnuté okno neposúva. Krížik ✕ ukončí celú aplikáciu (`quit_app`), až na druhý klik; „–“ okno len schová.
- Skratky v okne: Ctrl+O vybrať priečinok nového projektu, Ctrl+T nedávne projekty, Ctrl+N nový rozhovor, Ctrl+D zmazať rozhovor (vždy s potvrdením; ACP `session/delete`), Ctrl +/−/0 písmo, Esc schovať.

## Editor (vetva `editor`, zatiaľ neverejné)
- Smer: vlastný editor priamo v Agent Nooku pre všetky AI (ako Cursor, ale s predplatnými používateľa). Stavia sa po krokoch na vetve `editor`; **vetvu nepushovať** na GitHub, kým používateľ nepovie (repozitár je verejný).
- Krok 1 hotový: tlačidlo „Súbory“ (Ctrl+E) prepne rozhovor na pohľad so stromom projektu a editorom **Monaco** ([src/files.ts](src/files.ts), [src/monaco.ts](src/monaco.ts) – načíta sa až pri prvom otvorení, vlastný kus ~4 MB). Pole na písanie ostáva, dá sa ďalej hovoriť s agentom. Ctrl+S ukladá, bodka pri mene = neuložené. Rust: [src-tauri/src/files.rs](src-tauri/src/files.rs) (`list_dir`, `read_text_file`, `write_text_file`; `inside` nepustí cestu mimo projektu).
- Workery Monaca sa importujú ako `monaco-editor/editor/editor.worker?worker` (balík má `exports`, cesta `esm/vs/…` nefunguje).
- **Návrhár WinForms** (vlastný, nič sa nesťahuje, nezávisí od verzie .NET – číta len kód): súbor `*.Designer.cs` sa otvorí v pohľade „Návrh“ (tlačidlo `#design-btn` prepína Návrh / Kód). Rust [src-tauri/src/designer.rs](src-tauri/src/designer.rs) (`parse_designer`) prečíta `InitializeComponent` (prvky, vlastnosti s číslami riadkov, rodičia, položky ponúk); [src/designer-model.ts](src/designer-model.ts) ráta rozloženie (dokovanie) a pripraví zmenu riadka (`setProp`); [src/designer.ts](src/designer.ts) formulár nakreslí ako HTML a rieši výber, ťahanie, úchyty, šípky a polia Text / X / Y / W / H. Zmena sa zapíše do kódu v modeli Monaca (`doc.apply`), takže funguje Ctrl+Z aj Ctrl+S, a formulár sa prečíta znova. Výber prvku formulár prekreslí – pri ťahaní preto hľadať živý prvok (`find`), nie držať starý. Zatiaľ nevie: pridať / zmazať prvok, ostatné vlastnosti, presné Table/Flow rozloženia, ďalšie strany TabControl.
- Ďalšie kroky: klik na súbor v rozhovore ho otvorí v editore, zobrazenie zmien agenta (diff), nový súbor / premenovanie / zmazanie, hľadanie v projekte.

## Postavička („pet“)
- Vlastné malé okienko na paneli úloh ([pet.html](pet.html), [src/pet.ts](src/pet.ts), [src/pet.css](src/pet.css)): ohraničená útulná izba v lofi nálade (okno do noci, lampa, polička), nič z nej nevychádza na zvyšok lišty. Dá sa ťahať myšou.
- Hlavné okno nie je samostatná aplikácia: nemá rám ani tlačidlo na lište, klikom na izbu z nej „vyrastie“ (Rust ho ukotví nad ňu, `anchor_main`).
- Izba ukazuje stav ([src/mascot.ts](src/mascot.ts), udalosti `pet-state`, `pet-say`, `pet-seen`): správa sa nesie k počítaču, pri práci postavička píše a bublina hovorí, čo agent robí, odpoveď donesie ako balíček, ktorý ostane ležať s bodkou, kým sa neprečíta.
- Motívy (Vianoce, Lofi noc, Sakura, Daždivý večer, Vesmír, Útulné ráno, Deň a noc, Bez postavičky) sú celé sady v zozname `THEMES` ([src/mascot.ts](src/mascot.ts)): počasie za oknom a hlášky (`lines`). Vzhľad postavičky a izby je v `pet.css`, farby hlavného okna v `styles.css` – oboje pod `[data-theme="…"]`. Nový motív = riadok v `THEMES` + pravidlá v oboch súboroch. Dennú dobu v izbe kreslí `pet.css` podľa `data-time` (`day` / `evening` / `night`), nastavuje ju `applyTime` v `pet.ts`: „Útulné ráno“ má vždy deň, „Deň a noc“ ide podľa hodín (`dayPart`: 6–17 deň, 17–21 večer, inak noc; v noci ide postavička spať už po 2 minútach). Pixelový vzhľad cez SVG filter sme skúšali a zavrhli (pri tejto veľkosti rozbije tvár) – chcelo by to prekresliť scénu.
- Ponuka „Motív ▾“ v lište má okrem motívov dva prepínače (`localStorage`): `agentnook.festive` = vianočná výzdoba v ktoromkoľvek motíve (`data-festive` v `pet.css`), `agentnook.quiet` = bez hlášok postavičky.
- Zvieratko (mačka / pes, `agentnook.buddy`) sa vyberá v tej istej ponuke. Býva v pelechu pri kvetináči: väčšinou spí (`buddyLife` v [src/pet.ts](src/pet.ts)), po izbe nechodí – používateľ to tak chcel.
- Ikona pri hodinách má položku „Spúšťať s Windows“ (`tauri-plugin-autostart`); pri vývoji je vypnutá, zmysel má až v zostavenej aplikácii (`npm run tauri build`).
- Inštalátor (`npm run tauri build`, NSIS) agentov neobsahuje – majú stovky MB. [src-tauri/src/setup.rs](src-tauri/src/setup.rs) zistí, či je Node.js a agenti, a vie ich doinštalovať (`winget`, `npm` do `%LOCALAPPDATA%\sk.agentnook.app\agents`). Pri prvom spustení sa ukáže sprievodca, neskôr príkaz `/setup`. Pri vývoji sa agenti berú z `node_modules` projektu.
- Aktualizácie: `tauri-plugin-updater`, príkazy `check_update` / `install_update`, tlačidlo v lište a `/update`. Vydanie: zvýšiť verziu v `tauri.conf.json`, `npm run release` ([scripts/release.ps1](scripts/release.ps1)), nahrať inštalátor a `latest.json` do GitHub Release `v<verzia>`. Podpisový kľúč je mimo projektu (`~/.tauri/agentbar.key`), do gitu nepatrí. Súbory z Release musia byť verejne stiahnuteľné – pri privátnom repozitári aktualizácia nenájde nič.
- Postavy z existujúcich diel (napr. Luffy) nekreslíme; dá sa spraviť vlastná postavička v podobnom duchu.
- Motív „Bez postavičky“ okno izby neschová, len ho zúži na ikonku (44 bodov, `.app-icon` v [pet.html](pet.html)); bodka na nej ukazuje prácu (žltá) a neprečítanú odpoveď (červená). Šírku okna rieši `fitWindow` v [src/pet.ts](src/pet.ts).
- Šírka izby sa volí v ponuke „Motív“ (malá 200 / stredná 340 / veľká 480, `agentnook.pet.width`, príkaz `resize_pet`); scéna sa po zmene načíta znova, lebo rozmery ráta pri štarte. Keď sa izba presunie, otvorené hlavné okno ide s ňou (`WindowEvent::Moved` → `anchor_main`).
- Izbu drží nad panelom úloh vlákno `keep_pet_on_top`: každých 30 ms skontroluje, či nad ňou niečo je, a ak áno, položí ju navrch jedným `SetWindowPos(HWND_TOPMOST)`. Pri otvorenom Štarte / Hľadaní Windows izbu prekryje panelom (vyššia vrstva, nedá sa obísť) – to isté vlákno vtedy schová aj hlavné okno a potom ho vráti bez pozornosti (`shell_flyout_open`, `show_native`). Nevypínať a nezapínať „vždy navrchu“ – izba vtedy na chvíľu spadne pod panel a bliká.
- Postavička je vlastná kresba (SVG), nie postava z existujúceho anime.

## Postup
1. Okno + ikona na lište + skratka, jeden agent (Claude Code), jeden priečinok, správy tam a späť.
2. Pekné vykreslenie: text, volania nástrojov, zmeny súborov, žiadosti o povolenie.
3. Druhý dodávateľ (Codex) a prepínanie.
4. Viac rozhovorov / priečinkov naraz, pripnutie k okraju obrazovky.

## Zásady
- Vždy svetlý aj tmavý režim.
- Hlavné okno má byť pokojná pracovná aplikácia, nie plagát. Hravosť patrí do sveta postavičky (a dá sa vypnúť).
- Spustenie pri vývoji: `npm run tauri dev` (Rust je v `%USERPROFILE%\.cargo\bin`, nemusí byť v PATH).
- Podobné hotové aplikácie existujú (Claude pre počítač, Codex, otvorené projekty na Tauri) – toto je vlastný nástroj a učenie, nie produkt na predaj.
