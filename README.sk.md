[English](README.md) | [Prípady použitia](docs/USE-CASES.sk.md) | [Bezpečnosť](SECURITY.md)

# ssh-mcp

MCP server, cez ktorý AI klient ovláda tvoje vlastné stroje cez SSH: spúšťa príkazy (aj dlho bežiace), číta a zapisuje súbory, prenáša súbory a ukazuje stav strojov.

Server beží **iba na jednom stroji**: na počítači pri klientovi (stdio) alebo v kontajneri (Streamable HTTP). Na ovládaných strojoch sa neinštaluje žiadny agent; stačí im SSH server a verejný kľúč v `authorized_keys`.

Repozitár sa volá `guarded-ssh-mcp`, balík npm aj príkaz sa volajú `ssh-mcp`. Balík nie je zverejnený v registri npm, inštaluje sa priamo z GitHubu.

## Vlastnosti

- **Zoznam povolených strojov.** Klient zadáva iba meno stroja z konfigurácie, adresu zadať nevie.
- **Iba SSH kľúče.** Heslá nie sú podporované; konfigurácia s heslom sa odmietne.
- **Prísna kontrola host kľúčov.** Neznámy alebo zmenený host kľúč znamená odmietnutie, server ho nikdy neprijme sám.
- **Systémový OpenSSH.** Server volá `ssh` a `scp`; súkromný kľúč sám nikdy nečíta.
- **Auditný log.** Každý príkaz a prenos je riadok JSON zapísaný ešte pred spustením; bez zápisu sa nič nespustí.
- **Dlho bežiace príkazy.** Príkaz, ktorý neskončí včas, beží ďalej ako job a výstup sa číta po častiach.
- **Dva transporty.** stdio pre lokálneho klienta a Streamable HTTP s povinným tokenom pre vzdialeného.
- **Obmedzený kľúč na stroji.** Príkaz `setup-host` pripraví blok, ktorý na stroji nainštaluje vynútený wrapper s vlastným logom a zoznamom zakázaných príkazov.
- **Nasadenie v kontajneri.** Docker Compose pre Coolify so sidecarom Tailscale, bez zverejneného portu.
- **Malý kód.** Okolo 550 riadkov v `src/`, tri závislosti (oficiálne MCP SDK a `zod`).

## Požiadavky

- Node.js 20 alebo novší.
- Klient OpenSSH (`ssh`, `scp`) v `PATH`. Vo Windows 11 je vstavaný.
- Na stroje sa pristupuje výhradne SSH kľúčmi.

Otestované je to s klientom na Windows 11 proti stroju s UGOS (postavený na Debiane 12) a proti pribalenému lokálnemu testovaciemu SSH serveru. Klienti na macOS a Linuxe by mali fungovať, ale otestované to nie je.

## Inštalácia

```
npm install -g github:MrDjrmx/guarded-ssh-mcp
```

```
ssh-mcp init
```

`ssh-mcp init` vytvorí `~/.config/ssh-mcp/config.json` z príkladu (ak ešte neexistuje) a vypíše presné riadky na registráciu u klientov. Potom:

1. V `~/.config/ssh-mcp/config.json` uprav stroje (`target` je `používateľ@adresa`) a cestu ku kľúču.
2. Na každý stroj sa raz prihlás ručne (`ssh používateľ@adresa`) a potvrď odtlačok host kľúča. Server neznámy kľúč nikdy neprijme sám.
3. Over: `ssh-mcp check`. Vypíše každý stroj a či sa naň dá prihlásiť.

Vo Windows PowerShelli so zakázaným spúšťaním skriptov volaj `ssh-mcp.cmd` namiesto `ssh-mcp`.

Príkazy:

| Príkaz | Čo robí |
|---|---|
| `ssh-mcp init` | vytvorí konfiguráciu z príkladu a vypíše riadky na registráciu u klientov |
| `ssh-mcp stdio` | MCP cez stdio (predvolené; spúšťa ho klient) |
| `ssh-mcp http` | MCP cez Streamable HTTP na `/mcp` (token je povinný) |
| `ssh-mcp check` | vypíše stroje z konfigurácie a či sa na každý dá prihlásiť |
| `ssh-mcp token` | vygeneruje nový token pre HTTP do súboru s tokenom (nevypíše ho) |
| `ssh-mcp setup-host <stroj> [adresa klienta]` | vypíše blok na vloženie do root terminálu stroja; nastaví na ňom kľúč tohto servera |

Serveru daj vlastný kľúč, nie svoj osobný (dá sa odvolať zmazaním jedného riadku na stroji):

```
ssh-keygen -t ed25519 -f ~/.ssh/ssh_mcp -C ssh-mcp
```

SSH beží v režime `BatchMode`, na heslo ku kľúču sa teda nikdy nepýta: kľúč musí byť bez hesla alebo načítaný v agentovi.

## Konfigurácia

Jeden súbor, `~/.config/ssh-mcp/config.json`; inú cestu určí premenná `SSH_MCP_CONFIG`. Vzor je v `config.example.json`:

```json
{
  "hosts": {
    "nas": { "target": "root@100.64.0.10", "identityFile": "~/.ssh/ssh_mcp", "os": "linux", "description": "NAS" },
    "web1": { "target": "deploy@100.64.0.11", "identityFile": "~/.ssh/ssh_mcp", "os": "linux" },
    "db1": { "target": "root@db1.example.ts.net", "port": 22, "identityFile": "~/.ssh/ssh_mcp", "os": "linux" }
  },
  "defaultTimeoutSec": 600,
  "http": { "host": "127.0.0.1", "port": 8722 }
}
```

| Kľúč | Predvolené | Význam |
|---|---|---|
| `hosts` | povinné | objekt strojov; aspoň jeden. Meno stroja: písmená, číslice, `_` a `-` |
| `hosts.<meno>.target` | povinné | `[používateľ@]adresa`; povolené sú iba písmená, číslice, `.`, `_` a `-` |
| `hosts.<meno>.port` | `22` | port SSH |
| `hosts.<meno>.identityFile` | nie je | súkromný kľúč pre tento stroj; bez neho platí `~/.ssh/config` a agent. Vyžaduje ho `setup-host` |
| `hosts.<meno>.scpLegacy` | `false` | `true`: súbory sa prenášajú vzdialeným príkazom `scp` namiesto SFTP. Potrebné tam, kde SFTP nevidí celý disk (UGREEN UGOS) |
| `hosts.<meno>.os`, `hosts.<meno>.description` | nie sú | informácia pre klienta, zobrazuje ju `list_hosts` |
| `knownHostsFile` | štandardný súbor OpenSSH | vlastný súbor `known_hosts` |
| `sshConfigFile` | štandardný súbor OpenSSH | vlastný konfiguračný súbor `ssh` |
| `auditLog` | `audit.log` vedľa konfigurácie | cesta k auditnému logu |
| `transferDir` | nie je; v HTTP režime `transfers` vedľa konfigurácie | ak je nastavený, `upload_file` a `download_file` nesmú s lokálnou cestou mimo neho |
| `defaultTimeoutSec` | `600` | po koľkých sekundách sa príkaz alebo prenos ukončí |
| `connectTimeoutSec` | `10` | časový limit spojenia |
| `maxReadBytes` | `524288` (512 KiB) | najväčší súbor pre `read_file` |
| `http.host` | `127.0.0.1` | adresa, na ktorej počúva HTTP režim |
| `http.port` | `8722` | port HTTP režimu |
| `http.tokenFile` | `token` vedľa konfigurácie | súbor s tokenom |
| `http.tlsCert`, `http.tlsKey` | nie sú | certifikát a kľúč; s oboma server počúva cez HTTPS |
| `http.behindProxy` | `false` | `true`: server je za proxy, ktorá končí TLS (sidecar Tailscale); adresa klienta sa berie z hlavičiek proxy |

Relatívne cesty sa počítajú od priečinka s konfiguráciou, `~/` je domovský priečinok. Kľúče `password` a `passphrase` pri stroji konfiguráciu zneplatnia.

Premenné prostredia: `SSH_MCP_CONFIG` (cesta ku konfigurácii) a `SSH_MCP_TOKEN` (token pre HTTP režim, má prednosť pred súborom).

## Pripojenie klientov

Presné riadky s cestou k `index.js` vypíše `ssh-mcp init`.

**Claude Code**

```
claude mcp add --scope user ssh -- node "C:\cesta\k\ssh-mcp\src\index.js"
```

**Claude Desktop** (`claude_desktop_config.json`) **a všeobecný MCP klient so stdio** (vzor v `examples/stdio.json`)

```json
{
  "mcpServers": {
    "ssh": {
      "command": "node",
      "args": ["C:\\cesta\\k\\ssh-mcp\\src\\index.js"]
    }
  }
}
```

**Vzdialený klient cez Streamable HTTP** (vzor v `examples/http.json`)

```json
{
  "mcpServers": {
    "ssh": {
      "type": "http",
      "url": "https://ssh-mcp.example.ts.net/mcp",
      "headers": { "Authorization": "Bearer ${SSH_MCP_TOKEN}" }
    }
  }
}
```

V Claude Code (PowerShell):

```
claude mcp add --scope user --transport http ssh-remote https://ssh-mcp.example.ts.net/mcp --header "Authorization: Bearer $env:SSH_MCP_TOKEN"
```

Klient musí byť v tvojom tailnete. Cloudové služby, ktoré sa pripájajú zo svojich serverov, sa do tailnetu nedostanú; sprístupniť im server by znamenalo otvoriť ho do internetu, čo tento projekt zámerne nerobí.

## Nastavenie stroja s obmedzeným kľúčom

Odporúčané pre každý stroj, na ktorý sa server prihlasuje ako root. Celé nastavenie je jeden príkaz na klientovi a jedno vloženie na stroji:

```
ssh-mcp setup-host nas | clip
```

`clip` je pre Windows; na macOS použi `pbcopy`, na Linuxe `xclip` alebo `wl-copy`. Príkaz vloží do schránky blok pre stroj `nas` z konfigurácie. Vlož ho do root terminálu stroja; skončí riadkom `SSH_MCP_SETUP_OK`.

Ak je vkladanie nepohodlné (webová konzola, terminál, ktorý dlhý text pokazí), pošli blok ako súbor. Použi ľubovoľný účet, ktorým sa na stroj už vieš prihlásiť, a súbor potom na stroji spusti ako root (cez `sudo`, alebo v root termináli bez neho):

```
ssh-mcp setup-host nas | ssh pouzivatel@nas "tr -d '\r' > ssh-mcp-setup.sh"
```

```
sudo bash ~pouzivatel/ssh-mcp-setup.sh
```

`tr -d '\r'` odstráni znaky návratu vozíka (CR), ktoré do textu pridáva Windows PowerShell. V súbore je wrapper a verejný kľúč, žiadne tajomstvo; po použití ho zmaž. V oboch prípadoch spúšťaj `ssh-mcp setup-host` na klientovi, nikdy na stroji: stroj ten príkaz nemá.

- Stroj musí mať v konfigurácii `identityFile` a vedľa neho musí existovať verejný kľúč (`~/.ssh/ssh_mcp.pub`).
- Adresa klienta je predvolene Tailscale adresa tohto počítača (zistí ju `tailscale ip -4`). Inú zadaj ako ďalší argument, musí to byť IP adresa: `ssh-mcp setup-host nas 100.64.0.1`.
- Blok sa dá spustiť opakovane; starý riadok s tým istým kľúčom nahradí.
- Blok je napísaný pre cieľ `root` na linuxovom stroji s `bash` a systemd.

### Čo presne sa na stroji zmení

1. Vznikne `/root/.ssh/ai-ssh-wrapper` (práva 700), kópia `deploy/ai-ssh-wrapper`.
2. `/root/.ssh/authorized_keys` sa zálohuje do `authorized_keys.bak` a pribudne v ňom riadok:

   ```
   restrict,pty,from="100.64.0.1",command="/root/.ssh/ai-ssh-wrapper" ssh-ed25519 AAAA… ssh-mcp
   ```

   - `from=` pustí kľúč iba z jednej adresy. Každý klient má vlastný riadok.
   - `restrict,pty` vypne presmerovanie portov, agenta a X11, terminál ponechá (potrebuje ho `pty: true`).
   - `command=` vynúti wrapper namiesto ľubovoľného príkazu.
3. Ak `/etc/ssh/sshd_config` načítava `/etc/ssh/sshd_config.d/`, vznikne súbor `/etc/ssh/sshd_config.d/10-ssh-mcp-<adresa>.conf`:

   ```
   Match User root Address 100.64.0.1
       PermitRootLogin forced-commands-only
       ForceCommand /root/.ssh/ai-ssh-wrapper
   ```

   Potom sa nastavenie overí cez `sshd -t` a `sshd` sa znovu načíta. Ak ho `sshd` odmietne, súbor sa odstráni a blok skončí chybou. Ak `sshd_config` tento priečinok nenačítava a root je zakázaný alebo má iný `ForceCommand`, blok skončí chybou a nastavenie `sshd` treba doplniť ručne.

Wrapper potom pri každom spojení:

- zapíše požiadavku do `/root/ai-ssh.log` (čas, adresa klienta, príkaz v plnom znení); ak sa log nedá zapísať, nič sa nespustí,
- nedá interaktívny shell,
- prepustí SFTP (prenos súborov),
- zastaví známe nehody: `shutdown`, `reboot`, `poweroff`, `halt`, `systemctl reboot|poweroff|halt|kexec`, `init 0|6`, `mkfs*`, `dd` na disk, `rm -r` na `/`, `/*` a `/volumeN`, `docker swarm`, `docker … prune`, `docker volume rm`, `docker compose down -v`,
- ostatné príkazy spustí cez `/bin/bash -c`.

**Wrapper chráni pred omylom, nie pred zámerom.** Je to textový filter a dá sa obísť; príkazy bežia ako root. Log na stroji obsahuje príkazy v plnom znení, preto ho číta iba root.

### Ako to vrátiť

Na stroji ako root:

```
rm /etc/ssh/sshd_config.d/10-ssh-mcp-100.64.0.1.conf
systemctl reload ssh || systemctl reload sshd
```

Potom zmaž riadok s kľúčom z `/root/.ssh/authorized_keys` (alebo obnov `authorized_keys.bak`, ak sa súbor medzitým nemenil) a odstráň `/root/.ssh/ai-ssh-wrapper`. Log `/root/ai-ssh.log` si nechaj alebo zmaž.

### Úskalia

1. **Globálny `ForceCommand`.** Systémy, ktoré majú v `sshd_config` vlastný globálny `ForceCommand` (UGREEN UGOS NAS), potichu prebijú `command=` z kľúča. Preto `setup-host` vynucuje wrapper aj cez `ForceCommand` v bloku `Match`.
2. **SFTP na UGOS.** SFTP server tam ukazuje iba zdieľané priečinky. Nastav stroju `"scpLegacy": true`, súbory potom idú cez vzdialený príkaz `scp`.
3. **`PermitRootLogin no`.** Uvoľni ho iba pre adresu klienta a iba pre vynútené príkazy (`forced-commands-only` v bloku `Match`), nie globálne. Presne to robí `setup-host`.
4. **Blok `Match` platí pre každé prihlásenie roota z tej adresy**, nielen pre tento kľúč. Interaktívne SSH spojenie roota z tej istej adresy klienta prestane fungovať, lebo wrapper shell nedá. Na vlastnú správu použi iného používateľa alebo inú adresu.

Wrapper spúšťa SFTP z cesty `/usr/lib/openssh/sftp-server` (Debian). Na systéme s inou cestou uprav premennú `SFTP` vo wrapperi alebo použi `scpLegacy`.

## HTTP režim

```
ssh-mcp token
ssh-mcp http
```

`ssh-mcp token` vygeneruje token do `~/.config/ssh-mcp/token` a nevypíše ho. `ssh-mcp http` počúva na `http://127.0.0.1:8722/mcp`.

- Token (aspoň 32 znakov, hlavička `Authorization: Bearer …`) je povinný vždy. Berie sa z premennej `SSH_MCP_TOKEN` alebo, ak nie je nastavená, zo súboru `http.tokenFile`. Bez platného tokenu server odpovie 401.
- Bez TLS server počúva iba na loopbacku alebo na adrese Tailscale (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`). Na inej adrese sa bez `http.tlsCert` a `http.tlsKey` nespustí; výnimkou je `http.behindProxy` pre kontajner bez zverejneného portu, ktorému TLS končí na sidecare Tailscale. Audit potom berie adresu klienta z hlavičky `X-Forwarded-For` a používateľa z `Tailscale-User-Login`. Nenastavuj ho na serveri, ktorý je dostupný priamo.
- Lokálne cesty pre `upload_file` a `download_file` sú v HTTP režime vždy obmedzené na `transferDir`.
- Neúspešné prihlásenia sa zapisujú do auditu, najviac jeden riadok za sekundu.
- Odporúčané v tailnete: nechaj `127.0.0.1` a pusti `tailscale serve --bg 8722`; TLS aj prístup iba z tailnetu potom rieši Tailscale.

## Nasadenie v Dockeri/Coolify s Tailscale sidecarom

`docker-compose.coolify.yml` spustí dve služby: `ssh-mcp` a sidecar `tailscale`. Žiadny port sa nezverejňuje; dnu aj von sa ide iba cez Tailscale a adresa je `https://ssh-mcp.example.ts.net/mcp` (meno uzla určuje `TS_HOSTNAME`, predvolene `ssh-mcp`).

Skutočné súbory `deploy/config.json` a `deploy/known_hosts` vo verejnom repozitári nie sú (sú v `.gitignore`), ale obraz ich pri zostavení potrebuje. Postup:

1. Urob si súkromný fork (alebo súkromnú kópiu) repozitára.
2. Skopíruj `deploy/config.example.json` do `deploy/config.json` a uprav stroje. `identityFile` nechaj na `/data/id_ed25519`.
3. Naplň `deploy/known_hosts` výstupom `ssh-keyscan`, ktorý si overil:

   ```
   ssh-keyscan 100.64.0.10 100.64.0.11 > deploy/known_hosts
   ssh-keygen -lf deploy/known_hosts
   ```

   Odtlačky porovnaj s tým, čo vypíše `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` priamo na stroji.
4. Oba súbory pridaj do súkromného forku (`git add -f`, lebo sú v `.gitignore`). Do verejného repozitára nepatria.
5. V Coolify vytvor aplikáciu zo súkromného forku, build pack Docker Compose, súbor `docker-compose.coolify.yml`.
6. Nastav premennú `TS_AUTHKEY` (kľúč z administrácie Tailscale; treba ho iba pri prvom štarte). Token `SERVICE_PASSWORD_64_SSHMCP` vygeneruje Coolify sám a nájdeš ho medzi premennými.
7. Po prvom štarte je v logu služby `ssh-mcp` verejný kľúč kontajnera. Pridaj ho do `authorized_keys` na strojoch, ktoré má ovládať, najlepšie obmedzeným riadkom s `from=` nastaveným na Tailscale adresu kontajnera (pozri vyššie).

Súkromný kľúč vzniká vo zväzku `data` a nikdy ho neopustí; je tam aj audit (`/data/audit.log`) a priečinok prenosov (`/data/transfers`). Kontajner beží bez práv roota, so súborovým systémom iba na čítanie a bez capabilities. SSH spojenia odchádzajú cez SOCKS5 proxy sidecaru (`deploy/ssh_config`). Sieť `edge` má v compose pevný rozsah `10.213.77.0/28`; ak u teba koliduje, zmeň ho.

## Nástroje

| Nástroj | Čo robí | Anotácia |
|---|---|---|
| `list_hosts` | zoznam povolených strojov; s `check` (predvolené) overí každý skúšobným prihlásením | iba čítanie, otvorený svet |
| `run_command` | spustí príkaz na stroji; parametre `host`, `command`, `timeout_s`, `wait_s`, `pty` | deštruktívny, otvorený svet |
| `job_output` | ďalšia časť výstupu bežiaceho alebo dokončeného jobu; na dokončenie čaká najviac `wait_s` sekúnd (predvolene 20) | iba čítanie |
| `list_jobs` | bežiace a nedávno dokončené joby | iba čítanie |
| `job_kill` | ukončí bežiaci job (jeho SSH spojenie) | deštruktívny, idempotentný, otvorený svet |
| `read_file` | prečíta textový súbor (najviac `maxReadBytes`) | iba čítanie, otvorený svet |
| `write_file` | zapíše textový súbor; existujúci prepíše celý | deštruktívny, idempotentný, otvorený svet |
| `upload_file` | skopíruje súbor (aj binárny) z počítača so serverom na stroj; cieľ prepíše | deštruktívny, idempotentný, otvorený svet |
| `download_file` | skopíruje súbor (aj binárny) zo stroja na počítač so serverom; cieľ prepíše | deštruktívny, idempotentný, otvorený svet |

`run_command` čaká najviac `wait_s` sekúnd (predvolene 30, najviac 120). Ak príkaz neskončí, beží ďalej ako job a výstup sa číta po častiach cez `job_output`. Po `timeout_s` (predvolene `defaultTimeoutSec`, najviac 86400) sa ukončí. Vzdialený proces sa po timeoute alebo `job_kill` ukončí iste iba s `pty: true`; bez neho sa preruší len spojenie. S `pty: true` sa stderr zlúči do stdout. Príkazy nemajú stdin, interaktívne príkazy nefungujú.

Limity: naraz beží najviac 16 príkazov; dokončený job sa po 15 minútach zabudne (a drží sa najviac 50 dokončených); neprečítaný výstup sa drží do 2 MiB na prúd (staršie dáta sa zahodia a odpoveď to oznámi); jedna odpoveď nesie najviac 60 000 znakov na prúd.

Opisy nástrojov, hlásenia za behu a komentáre v kóde sú po anglicky.

### Prečo sú nástroje označené takto

MCP anotácie (`readOnlyHint`, `destructiveHint`) sú rady pre klienta, podľa ktorých si vie vypýtať potvrdenie. Nie sú ochranou a klient ich môže ignorovať.

- `run_command` je označený ako deštruktívny vždy. Server sa nepokúša triediť príkazy na bezpečné a nebezpečné: taký filter sa dá obísť (`sh -c`, premenné, presmerovania) a dával by falošný pocit istoty. Dôsledok: klient sa pri každom príkaze môže pýtať; v klientoch sa to dá povoliť natrvalo pre konkrétny nástroj.
- Nástroje na čítanie sú označené `readOnlyHint`, aby ich klient mohol púšťať bez pýtania.
- Zápisy a prenosy sú deštruktívne, lebo prepisujú cieľ; `download_file` prepisuje lokálny súbor.
- `job_kill` je deštruktívny, lebo preruší bežiacu prácu.

## Bezpečnostný model a hranice

Kto má prístup k tomuto serveru, má na strojoch práva nastaveného SSH používateľa. Token a prístup do tailnetu chráň ako root heslo.

Čo server vynucuje:

- **Iba kľúče.** SSH beží s `BatchMode=yes`, `PasswordAuthentication=no` a `KbdInteractiveAuthentication=no`; konfigurácia s kľúčom `password` alebo `passphrase` sa odmietne.
- **Server kľúče nečíta.** Používa systémový OpenSSH, ktorý si kľúč alebo agenta rieši sám.
- **Host kľúče.** `StrictHostKeyChecking=yes`: neznámy alebo zmenený kľúč znamená odmietnutie.
- **Povolené stroje.** Meno stroja sa hľadá v konfigurácii; adresu klient zadať nevie.
- **Audit.** Každý príkaz, prenos, kontrola stroja a neúspešné prihlásenie cez HTTP je riadok JSON v `audit.log`: čas, udalosť, klient (`stdio` alebo `http:<adresa>`), stroj, príkaz, návratový kód, trvanie. Pri príkaze a prenose sa jeden riadok zapíše pred spustením (`exec_start`, `…_start`) a ďalší po ňom; ak sa úvodný zápis nepodarí, nič sa nespustí. Kontrola stroja je jeden riadok zapísaný po nej. Výstupy príkazov a obsah súborov sa nelogujú. Bežné tvary tajomstiev v príkaze (`TOKEN=…`, `--password …`, `Bearer …`, heslo v URL, súkromný kľúč) sa maskujú; je to najlepšia snaha, nie záruka. Pri každom príkaze je aj `sha256` a dĺžka pôvodného znenia, takže sa dá overiť, čo presne bežalo.
- **HTTP.** Vždy token; bez TLS iba loopback alebo Tailscale.
- **Lokálne súbory.** Bez `transferDir` smú `upload_file` a `download_file` na ľubovoľnú lokálnu cestu okrem `~/.ssh`, priečinka s konfiguráciou, priečinka s auditným logom, súboru `known_hosts`, súboru s tokenom a nastavených súborov s kľúčmi. S `transferDir` nesmú mimo neho vôbec.

Čo server nerobí:

- Nefiltruje príkazy. Zakázané príkazy pozná iba wrapper na stroji, a ten chráni pred omylom, nie pred zámerom: textový filter sa dá obísť a príkazy bežia ako root.
- Neobmedzuje, čo smie SSH používateľ na stroji. Kto chce stroj iba na čítanie, nech mu dá používateľa s obmedzenými právami.
- Nechráni pred klientom, ktorý má platný token alebo lokálny prístup k stdio.
- Symbolické odkazy vnútri `transferDir` nerozbaľuje; nedávaj doň právo zápisu nikomu cudziemu.
- Auditný log na počítači so serverom môže zmazať každý, kto má na ňom práva jeho používateľa. Log wrappera na stroji je od neho nezávislý.

Skutočné hranice sú teda: zoznam povolených strojov, práva SSH používateľa na stroji, obmedzenie kľúča (`from=`, `restrict`, vynútený wrapper) a oba logy. Chyby v bezpečnosti hlás podľa [SECURITY.md](SECURITY.md).

## Vývoj a testy

```
git clone https://github.com/MrDjrmx/guarded-ssh-mcp
cd guarded-ssh-mcp
npm ci
npm test
```

Testy si spustia vlastný SSH server na `127.0.0.1` (`test/sshd.js`, knižnica `ssh2`) s jednorazovými kľúčmi a volajú proti nemu skutočné `ssh` a `scp`. Na tvoje stroje nesiahajú a `~/.ssh` nečítajú. Testy wrappera a `setup-host` potrebujú `bash`; bez neho sa preskočia.

`npm run install:global` nainštaluje globálne verziu z pracovného priečinka a spustí `ssh-mcp init`.

## Prečo nie existujúci SSH MCP server

Existujúce open-source SSH MCP servery spĺňali v čase vzniku tohto projektu vždy len časť požiadaviek: niektoré prijmú neznámy host kľúč pri prvom spojení, iné podporujú heslá, nemajú audit alebo HTTP s tokenom. Server, ktorý má plnú moc nad všetkými strojmi, je zároveň kód, ktorý treba celý prečítať; tento má okolo 550 riadkov nad oficiálnym MCP SDK a systémovým OpenSSH.

## Licencia

[MIT](LICENSE)
