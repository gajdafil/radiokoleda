# Rádio Koleda

Osobní vánoční internetové rádio. Přehrává **náhodně vybrané skladby z tvého Spotify playlistu** přímo v prohlížeči (Spotify Web Playback SDK) a drží si vlastní **vysílací časovou osu**: program běží podle hodin i tehdy, když je stránka zavřená, a po otevření se rádio „naladí“ na skladbu a pozici, která by právě hrála.

Čisté HTML + CSS + JavaScript (ES moduly), žádný build, žádný server, žádný backend. Hostuje se na GitHub Pages.

> **Nutné:** Spotify **Premium** (vlastník aplikace i posluchač), moderní desktopový prohlížeč (Chrome, Edge, Firefox, Safari na Macu) nebo Chrome na Androidu. Na iPhonu/iPadu Web Playback SDK nefunguje.

---

## 1. Spotify Developer Dashboard

1. Otevři <https://developer.spotify.com/dashboard> a přihlas se svým Premium účtem.
2. **Create app** → vyplň název (např. „Radio Koleda“ – název nesmí začínat „Spot…“) a popis.
3. U otázky *Which API/SDKs are you planning to use?* zaškrtni **Web API** a **Web Playback SDK**.
4. **Redirect URI**: zadej přesnou adresu své stránky, např. `https://TVOJE-JMENO.github.io/radio-koleda/`.
   - Musí odpovídat **znak po znaku** (včetně lomítka na konci) adrese, kterou ukazuje *Nastavení → Redirect URI* v aplikaci.
   - Spotify vyžaduje HTTPS; pro lokální zkoušení lze použít `http://127.0.0.1:8080/` (ne `localhost`).
5. Ulož. V *Settings* aplikace zkopíruj **Client ID** (client secret nepotřebuješ a nikdy ho nikam nevkládej).
6. Aplikace je ve *Development Mode*: pro osobní použití stačí. Platí limity Spotify (od 2/2026): vlastník musí mít Premium, max. 5 uživatelů. Pokud bys rádio chtěl poslouchat z jiného účtu, přidej ho v *User Management*.

### Oprávnění (scopes)
Aplikace žádá pouze: `streaming`, `user-read-private`, `user-read-playback-state`, `user-modify-playback-state`, `playlist-read-private`, `playlist-read-collaborative`. Scopes se zadávají při přihlášení automaticky.

### Důležité omezení playlistu (změna API z února 2026)
Spotify ve Development Mode vrací obsah playlistu (`GET /playlists/{id}/items`) **jen u playlistů, které vlastníš nebo ve kterých spolupracuješ**. Cizí (např. oficiální Spotify) playlisty nelze načíst – zkopíruj si je do vlastního playlistu.

## 2. Nasazení na GitHub Pages

1. Vytvoř repozitář (např. `radio-koleda`) a nahraj obsah této složky (`index.html`, `css/`, `js/`, …).
2. *Settings → Pages* → Source: *Deploy from a branch* → větev `main`, složka `/ (root)`.
3. Počkej na publikaci a otevři `https://TVOJE-JMENO.github.io/radio-koleda/`.
4. Zkontroluj, že adresa z kroku 1.4 přesně odpovídá.

Client ID můžeš buď zadat v aplikaci (*Nastavení*), nebo ho předvyplnit v `js/config.js` (`DEFAULTS.clientId`). Client ID není tajné.

## 3. První spuštění

1. Otevři *Nastavení* → vlož **Client ID** → **Připojit Spotify** → povol přístup.
2. V *Nastavení → Playlist* vlož URL nebo ID svého playlistu → **Načíst playlist**.
3. Na kartě *Vysílání* klikni **Zapnout rádio**. Rádio vylosuje program a začne hrát.
4. Příště: otevři stránku → **Naladit živé vysílání**. Rádio najde skladbu, která podle časové osy právě hraje, a nastaví správnou pozici.

Přihlášení je ve výchozím stavu jen v `sessionStorage` (po zavření karty se zapomene a stačí kliknout na „Připojit Spotify“ – půjde to bez zadávání). Volbou **Zůstat přihlášen na tomto zařízení** se refresh token uloží do LocalStorage.

---

## 4. Jak rádio funguje

### Vysílací časová osa
- Plán je seznam položek `{ skladba, délka, start, end }` v **absolutních časech** (epoch ms), uložený v LocalStorage. Drží se ~40 skladeb dopředu, průběžně se doplňuje.
- Po otevření stránky se plán načte, dopočítá do současnosti (i po týdnu pauzy) a podle hodin se určí skladba a pozice. Rádio spustí tuto skladbu a pomocí `position_ms` nastaví přesnou pozici.
- **Zavření stránky ani pauza nezastaví hodiny.** Plán zastaví jen tlačítko *Nastavení → Zastavit vysílání*; další „Naladit“ pak začne nové vysílání.
- Doba, kdy byla stránka zavřená, se **nezapisuje do historie** (nepředstírá se přehrávání). V programu je vidět jako „Mimo příjem“.
- Čas začátku skladby se při přehrání zakotví na skutečně naměřený čas přehrávače a následující skladby se přepočtou – chyby se tedy nenabalují. Budoucí časy jsou vždy orientační (`~`).
- Změna systémového času / uspání zařízení se pozná (rozdíl mezi `Date.now()` a monotónními hodinami) a rádio se znovu naladí. Čas je uložen jako epoch, takže letní/zimní čas ani pásmo osu neovlivní.

### Náhodný výběr
Vlastní algoritmus (`js/random.js`): `crypto.getRandomValues` s odmítacím vzorkováním (bez modulo biasu). Každá dostupná skladba má stejnou pravděpodobnost; předchozí skladba se vynechá, pokud existuje jiná. Skladby se mohou opakovat; playlist s jednou skladbou ji hraje dokola. Shuffle Spotify se nepoužívá. Duplicitní položky playlistu se sloučí (každá písnička = jedna šance).

### Fronta a Spotify
- Spotify dostane jako kontext **okno 30 URI** z plánu (`PUT /me/player/play` s `uris` a `position_ms`). Skladby tak přechází bez mezer a bez zásahu aplikace.
- Proč ne `POST /me/player/queue`: frontu Spotify nelze vymazat a položky ve frontě mají přednost před kontextem, takže by zbytky z minulé relace rozhodily pořadí. Okno se vždy přepíše celé.
- Když ve Spotify zbývá méně než 8 skladeb, okno se přestaví (může být slyšet krátké zadrhnutí na začátku skladby, cca jednou za hodinu a půl).
- Příkazy přehrávači jsou **serializované**. Událost `player_state_changed` se zpracovává idempotentně: změna skladby se zpracuje jen jednou, historie se zapisuje podle ID položky plánu (nelze zapsat dvakrát).
- Cizí skladba (např. ovládání ze Spotify aplikace), chyba přehrávání nebo odpojení zařízení vede k opětovnému naladění; opakované chyby (5× po sobě / 6 naladění za minutu) rádio zastaví, aby se nezacyklilo. Nedostupná skladba se nahradí jinou náhodnou a odchylka se zapíše do poznámky položky.

### Ovládání (záměrně jen rádiové)
Naladit / Pozastavit příjem, Přeskočit, Hlasitost. Chybí *Previous*, *Seek* a ruční výběr: je to živé rádio, minulost se nepřehrává a do programu nelze zasahovat. (Doplňující požadavky zadání mají přednost před původním seznamem.) **Pozastavit příjem** vypne jen tvůj poslech; hodiny běží dál a po návratu se naladíš na živou pozici. **Přeskočit** ukončí skladbu, zaznamená skutečný konec a **znovu vylosuje celou budoucnost**.

### Historie a statistiky
Záznamy (min. 500, uchovává se až 2000) jsou v LocalStorage a přežijí odhlášení i změnu playlistu. Záznam se uzavírá skutečným koncem; po zavření stránky uprostřed skladby se uzavře podle posledního „tepu“ (každých 5 s) jako *příjem přerušen*. Statistiky se počítají jen z historie.

### Co je v LocalStorage
`koleda.settings.v1`, `koleda.playlist.v1` (cache playlistu), `koleda.plan.v1` (plán), `koleda.history.v1`, `koleda.openPlay.v1` (tep), `koleda.volume.v1`, volitelně `koleda.auth.v1` (refresh token). Poškozená data se při načtení zahodí.

---

## 5. Struktura a zdůvodnění

```
index.html          kostra a sekce (Vysílání, Archiv, Statistiky, Nastavení)
css/styles.css      noční vzhled
js/config.js        konfigurace, klíče úložiště, parsování playlistu
js/spotify-auth.js  PKCE přihlášení, state, obnova tokenu, odhlášení
js/spotify-api.js   klient Web API (401/403/429, stránkování, /items)
js/random.js        rovnoměrný náhodný výběr
js/playlist.js      načtení a cache playlistu
js/program.js       čistá logika časové osy (bez DOM, testovatelná)
js/history.js       trvalá historie, vyhledávání, obnova po pádu
js/statistics.js    statistiky z historie
js/player.js        obal Web Playback SDK + serializovaná fronta příkazů
js/radio.js         ovladač: plán ↔ přehrávač ↔ historie (oproti doporučení navíc)
js/app.js           UI, navigace, nastavení
tests/              testy logiky a simulace s falešným přehrávačem
```
`radio.js` je přidán, aby `player.js` zůstal tenký obal SDK a `program.js` čistá logika; celé stavové řízení je na jednom místě.

## 6. Testy

```bash
node tests/logic.test.mjs     # 17 testů: náhodnost, časová osa, historie, statistiky
bash tests/run-sim.sh         # simulace rádia s falešným přehrávačem (naladění, přechody, skip, pauza, chyby, ochrana proti smyčce)
```
Simulace běží proti falešnému přehrávači – skutečné chování Spotify musíš ověřit ručně (viz kontrolní seznam).

### Ruční kontrola se Spotify
- [ ] Odmítnutí přístupu zobrazí srozumitelnou chybu.
- [ ] Playlist > 100 skladeb se načte celý.
- [ ] Zavři kartu na pár minut, otevři znovu → „Naladit“ začne uprostřed skladby podle plánu.
- [ ] Přeskočení, pauza a návrat, odpojení internetu.
- [ ] Po ≈1 h nepřetržitého poslechu proběhne přestavění okna bez zacyklení.

## 7. Omezení a soulad s Developer Policy

- **Jen osobní použití.** Policy zakazuje webcasting jednoho zdroje více posluchačům a použití pro firmy/veřejné prostory. Rádio je lokální simulace programu pro jednoho Premium posluchače; časová osa je v prohlížeči a nikdo ji nesdílí. Nenahrává, nešíří ani nemění zvuk.
- Nemanipuluje počty přehrání: poslech vždy spouští uživatel kliknutím, aplikace jen sama pokračuje dalšími skladbami v běžící relaci, jako běžný přehrávač.
- Ztráta zvuku při zavřené stránce je nevyhnutelná – program běží jen jako časová osa.
- Prohlížeč musí spustit zvuk po kliknutí (autoplay) – po načtení stránky je proto nutné kliknout na „Naladit“.
- Metadata a obaly mají odkaz zpět do Spotify a stránka uvádí Spotify jako zdroj. Pokud rádio zveřejníš, přidej podle [Branding Guidelines](https://developer.spotify.com/documentation/design) oficiální logo Spotify (ve složce není).
- Statistiky jsou jen z tvé lokální historie a nikam se neposílají. Při odpojení Spotify se smaže token; hudební historie zůstává u tebe v prohlížeči.
- Hlasitost se ukládá lokálně. SDK se může chovat jinak v prohlížečích bez DRM (Widevine).

## 8. Řešení potíží

| Problém | Příčina / řešení |
|---|---|
| `INVALID_CLIENT: Invalid redirect URI` | Redirect URI v Dashboardu se přesně neshoduje s adresou stránky. |
| 403 při načtení playlistu | Playlist není tvůj nebo není sdílený jako spolupráce; zkopíruj ho do vlastního. Zkontroluj i Premium. |
| „Přehrávač Spotify se nepřipojil“ | Zkus Chrome/Edge na počítači; vypni blokování DRM; na iOS SDK nefunguje. |
| Hraje cizí skladba | Někdo ovládá přehrávání ze Spotify aplikace; rádio se samo znovu naladí. |
| Po přihlášení nehraje | Klikni na „Naladit“ (prohlížeč vyžaduje klik pro zvuk). |
