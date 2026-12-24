# Prípady použitia

English version: [USE-CASES.md](USE-CASES.md)

Konkrétne situácie, v ktorých je `ssh-mcp` užitočný. Pri každej je príklad zadania, nástroje MCP, ktoré AI klient nakoniec zavolá, a na čo si dať pozor.

Príklady používajú tri stroje z `config.example.json`: `nas`, `web1` a `db1`. Zadania môžeš písať v ľubovoľnom jazyku; popisy nástrojov a hlásenia servera sú po anglicky.

Čo platí pre všetky prípady:

- Klient vie pomenovať iba stroje z tvojej konfigurácie. Adresu zadať nevie.
- `run_command` je jeden príkaz na jednom stroji na jedno volanie a každé volanie je nové SSH spojenie. Nemá stdin, takže interaktívne príkazy nefungujú.
- `run_command`, `write_file`, `upload_file`, `download_file` a `job_kill` sú označené ako deštruktívne. Klient, ktorý označenie rešpektuje, si pri každom volaní môže pýtať potvrdenie. Označenie je rada pre klienta, nie ochrana.
- Výstup príkazov a obsah súborov sa vracia AI klientovi, a teda modelu za ním. Do `audit.log` sa nezapisuje, ale stroj opúšťa.

## 1. Kontrola domáceho labu alebo viacerých serverov naraz

**Situácia.** Máš NAS a niekoľko malých serverov a chceš jeden prehľad namiesto prihlasovania na každý zvlášť.

**Zadanie.**

> Skontroluj nas, web1 a db1: voľné miesto na diskoch, pamäť, záťaž a zlyhané jednotky systemd. Daj mi jednu tabuľku a vypíš iba to, čo si žiada pozornosť.

**Nástroje.** `list_hosts` (skutočné skúšobné prihlásenie na každý stroj, nie ping), potom `run_command` na každom stroji s príkazmi ako `df -h`, `free -m`, `uptime`, `systemctl --failed`.

**Na čo si dať pozor.**

- Naraz beží najviac 16 príkazov; ďalšie server odmietne, kým niektoré neskončia.
- Stroj, ktorý je nedostupný alebo odmietne kľúč, je v `list_hosts` uvedený s posledným riadkom chyby SSH. Neznámy alebo zmenený host kľúč znamená vždy odmietnutie; server kľúč nikdy neprijme sám.
- Nie každý stroj má rovnaké nástroje (`systemctl` na niektorých NAS systémoch chýba). Počítaj s tým, že model skúsi náhradné príkazy; každý pokus je ďalší príkaz v auditnom logu.

## 2. Čítanie logov pri hľadaní chyby v nasadení

**Situácia.** Nasadenie zlyhalo alebo sa služba stále reštartuje a chceš, aby model prečítal logy a ukázal na príčinu.

**Zadanie.**

> Aplikácia na web1 vracia od posledného nasadenia 502. Pozri posledných 200 riadkov chybového logu nginx a žurnál služby app.service za posledných 15 minút a povedz mi najpravdepodobnejšiu príčinu. Nič nemeň.

**Nástroje.** `run_command` (`journalctl -u app.service --since "15 min ago" --no-pager`, `tail -n 200 /var/log/nginx/error.log`, `docker logs --tail 200 <kontajner>`), `read_file` na malé textové súbory.

**Na čo si dať pozor.**

- `read_file` najprv stiahne celý súbor a až potom kontroluje veľkosť (limit `maxReadBytes`, predvolene 512 KiB). Na veľké logy použi `run_command` s `tail`, `head` alebo `grep`.
- Jedna odpoveď nesie najviac 60 000 znakov na prúd; zvyšok sa číta cez `job_output`. Neprečítaný výstup nad 2 MiB na prúd sa zahadzuje, najstarší najprv. Filtruj na stroji, neposielaj všetko.
- Logy obsahujú tokeny, e-mailové adresy a iné osobné údaje častejšie, než by si čakal. Čokoľvek príkaz vypíše, ide do modelu.
- „Nič nemeň“ v zadaní je prosba, nie záruka. Ak má byť stroj iba na čítanie, daj serveru na ňom SSH používateľa s obmedzenými právami.

## 3. Údržba Dockeru a Compose na NAS

**Situácia.** Na NAS beží tucet Compose stackov. Chceš vedieť, čo nie je zdravé, čo zaberá miesto a čo sa dá aktualizovať.

**Zadanie.**

> Na nas vypíš kontajnery, ktoré sa reštartujú alebo nie sú zdravé, ukáž, koľko miesta zaberá Docker, a vypíš obrazy, ktoré nepoužíva žiadny kontajner. Zatiaľ nič nemaž, iba to nahlás.

**Nástroje.** `run_command` (`docker ps -a`, `docker system df`, `docker compose ls`, `docker compose -f <súbor> pull`, `docker compose -f <súbor> up -d`), `read_file` na compose súbory.

**Na čo si dať pozor.**

- S nainštalovaným wrapperom vynúteného príkazu (`ssh-mcp setup-host`) sa na stroji zastaví: `docker swarm`, `docker system|network|volume|image prune`, `docker volume rm`, `docker compose down -v`, rekurzívne `rm` na `/`, `/volumeN` a `/volumeN/docker`, ďalej `reboot`, `shutdown`, `mkfs` a `dd` na disk. Keď to naozaj chceš, sprav to ručne.
- Wrapper chráni pred omylom, nie pred zámerom. Je to textový filter, dá sa obísť a príkazy bežia ako root.
- Na UGREEN UGOS vidí SFTP server iba zdieľané priečinky. Nastav tomu stroju `"scpLegacy": true`, inak sa `read_file`, `write_file` a nástroje na prenos nedostanú k súborom mimo zdieľaných priečinkov, napríklad ku compose súborom.
- `docker compose pull` a `up -d` môžu trvať dlhšie než 30 sekúnd, ktoré `run_command` predvolene čaká; pozri prípad 5.

## 4. Bezpečná úprava konfiguračného súboru

**Situácia.** Chceš zmeniť jedno nastavenie v konfigurácii služby a službu pri tom nerozbiť.

**Zadanie.**

> Na web1 zvýš client_max_body_size na 50m v /etc/nginx/nginx.conf. Súbor najprv zálohuj, ukáž mi rozdiel, spusti nginx -t a nginx znovu načítaj iba vtedy, keď test prejde.

**Nástroje.** `read_file` (súčasný obsah), `run_command` (záloha cez `cp -p`), `write_file` (nový obsah), `run_command` (`diff -u`, `nginx -t`, potom `systemctl reload nginx`).

**Na čo si dať pozor.**

- `write_file` prepíše celý súbor. Model musí poslať úplný nový obsah, preto si pred načítaním vždy vypýtaj zálohu a rozdiel.
- Pred načítaním over konfiguráciu: `nginx -t`, `sshd -t`, `docker compose config`, `visudo -c` a podobne. Napíš to do zadania; server to za teba nespraví.
- `read_file` a `write_file` pracujú iba s textom. Binárny súbor odmietnu; použi `download_file` a `upload_file`.
- Súbor, ktorý `write_file` vytvorí, nie je súkromný. Pri súboroch s tajomstvami potom nastav vlastníka a práva cez `run_command`.
- Pri úprave konfigurácie `sshd` nechaj na stroji otvorené druhé spojenie, kým nové prihlásenie nefunguje.

## 5. Dlho bežiace úlohy

**Situácia.** Záloha, build alebo veľký `rsync` trvá minúty až hodiny, oveľa dlhšie než jedno volanie nástroja.

**Zadanie.**

> Na nas spusti /usr/local/bin/backup.sh s časovým limitom 4 hodiny a s terminálom. Každých pár minút skontroluj stav a po skončení mi povedz návratový kód. Ak vypíše „No space left“, zastav to.

**Nástroje.** `run_command` (s `timeout_s` a `pty`), `job_output` na ďalší výstup, `list_jobs`, `job_kill`.

**Na čo si dať pozor.**

- `run_command` čaká najviac `wait_s` sekúnd (predvolene 30, najviac 120). Ak príkaz dovtedy neskončí, beží ďalej ako job a odpoveď obsahuje `job_id`.
- Predvolený časový limit je `defaultTimeoutSec` (600 s). Na čokoľvek dlhšie nastav `timeout_s`; maximum je 86 400 s.
- Bez `pty: true` sa po vypršaní limitu alebo po `job_kill` preruší iba SSH spojenie a vzdialený proces môže bežať ďalej. S `pty: true` sa ukončí aj vzdialený proces a stderr sa zlúči do stdout.
- Joby žijú v pamäti procesu servera. V režime stdio server končí spolu s AI klientom a s ním aj jeho SSH spojenia. Dokončený job sa po 15 minútach zabudne.
- Úlohu, ktorá má klienta prežiť, spusti na stroji oddelene (`nohup`, `systemd-run`, `tmux`) s výstupom presmerovaným do súboru a model nech ten súbor číta cez `tail`.

## 6. Prenos súborov medzi klientom a strojom

**Situácia.** Potrebuješ dostať archív na server alebo z neho stiahnuť výpis databázy.

**Zadanie.**

> Nahraj C:/work/site.tar.gz na web1 ako /tmp/site.tar.gz, potom stiahni /var/backups/db.sql.gz z db1 do C:/work/db.sql.gz a porovnaj sha256 na oboch stranách.

**Nástroje.** `upload_file`, `download_file`, `run_command` (`sha256sum`, `tar`).

**Na čo si dať pozor.**

- „Lokálny“ znamená počítač, na ktorom beží server, čo nemusí byť zariadenie, na ktorom práve píšeš. Používaj absolútne lokálne cesty.
- Jeden súbor na jedno volanie a cieľ sa prepíše bez otázky. Priečinok najprv zabaľ cez `tar`.
- Bez `transferDir` nástroje odmietnu lokálne cesty v `~/.ssh`, v priečinku s konfiguráciou servera a v priečinku s auditným logom, súbor `known_hosts`, súbor s tokenom a nastavené súbory s kľúčmi. Ak je nastavený `transferDir`, mimo neho sa nesmie nič; v režime HTTP to platí vždy (predvolene `transfers` vedľa konfigurácie).
- Prenos sa ukončí po `defaultTimeoutSec` (predvolene 600 s). Pri veľkých súboroch na pomalej linke ho zvýš.
- Na UGOS nastav `"scpLegacy": true`, aby súbory išli cez vzdialený príkaz `scp` namiesto SFTP.

## 7. Použitie z iného zariadenia cez HTTP v tailnete

**Situácia.** Server beží na tvojom PC alebo v kontajneri na NAS a chceš ho používať z notebooku, ktorý je v tom istom tailnete.

**Nastavenie na počítači so serverom.**

```
ssh-mcp token
ssh-mcp http
tailscale serve --bg 8722
```

`ssh-mcp token` zapíše nový token do súboru a nevypíše ho. `ssh-mcp http` počúva na `http://127.0.0.1:8722/mcp`; TLS a prístup iba z tailnetu potom rieši Tailscale. Na druhom zariadení zaregistruj `https://<počítač>.example.ts.net/mcp` s hlavičkou `Authorization: Bearer <token>` (pozri `examples/http.json`).

**Zadanie.** Rovnaké ako v ostatných prípadoch, napríklad:

> Vypíš moje stroje a povedz, ktoré sú nedostupné.

**Nástroje.** Všetkých deväť; pre klienta sa nič nemení.

**Na čo si dať pozor.**

- Token je povinný a musí mať aspoň 32 znakov. Bez TLS server počúva iba na loopbacku alebo na adrese Tailscale (`100.64.0.0/10`); na inej adrese sa bez `http.tlsCert` a `http.tlsKey` nespustí.
- Kto má token a prístup do tailnetu, má na každom stroji práva nastaveného SSH používateľa. Token chráň ako root heslo.
- Cloudové služby, ktoré sa pripájajú zo svojich serverov, sa do tailnetu nedostanú. Sprístupniť im server by znamenalo otvoriť ho do internetu, čo tento projekt zámerne nerobí.
- Prenášané súbory končia v `transferDir` na počítači so serverom, nie na notebooku.
- Neúspešné prihlásenia sa zapisujú do `audit.log` (najviac jeden riadok za sekundu).
- Pri nasadení cez Docker/Coolify nie sú skutočné `deploy/config.json` a `deploy/known_hosts` vo verejnom repozitári. V súkromnom forku skopíruj `deploy/config.example.json` do `deploy/config.json` a `deploy/known_hosts` naplň výstupom `ssh-keyscan`, ktorý si overil.

## 8. Obmedzený kľúč s auditom pre AI agenta

**Situácia.** Chceš, aby AI agent pracoval na tvojich strojoch, ale nie s tvojím osobným kľúčom, a chceš záznam o tom, čo robil.

**Nastavenie.** Vytvor samostatný kľúč (`ssh-keygen -t ed25519 -f ~/.ssh/ssh_mcp`), nastav ho stroju ako `identityFile` a na klientovi spusti:

```
ssh-mcp setup-host nas | clip
```

(`clip` vo Windows, `pbcopy` v macOS, `xclip` alebo `wl-copy` v Linuxe.) Obsah schránky vlož do root terminálu stroja. Skončí riadkom `SSH_MCP_SETUP_OK`. Blok nainštaluje wrapper vynúteného príkazu, pridá riadok do `authorized_keys` (`restrict,pty,from=,command=`) a do `/etc/ssh/sshd_config.d/` zapíše blok `Match` s `PermitRootLogin forced-commands-only` a `ForceCommand`. Adresa klienta je predvolene Tailscale adresa klienta; inú zadaj ako druhý argument.

Nedá sa na stroji vkladať? Pošli blok ako súbor a spusti ho tam ako root: `ssh-mcp setup-host nas | ssh pouzivatel@nas "tr -d '\r' > ssh-mcp-setup.sh"`, potom `sudo bash ~pouzivatel/ssh-mcp-setup.sh`.

**Zadanie.**

> Na nas ukáž posledných 50 riadkov /root/ai-ssh.log a vypíš každú požiadavku označenú BLOCKED.

**Nástroje.** `run_command`.

**Na čo si dať pozor.**

- Logy sú dva. `audit.log` na počítači so serverom má jeden riadok JSON pred každým príkazom a prenosom a jeden po ňom (čas, stroj, klient, príkaz, návratový kód, trvanie); bežné tvary tajomstiev sa maskujú, čo je najlepšia snaha, nie záruka. `/root/ai-ssh.log` na stroji má každú požiadavku v plnom znení a číta ho iba root.
- Kľúč funguje iba z adresy vo `from=`. Každý klientsky počítač potrebuje vlastný riadok; spusti `setup-host` znova s druhou adresou.
- Prístup odvoláš zmazaním jedného riadku v `authorized_keys` a súboru v `/etc/ssh/sshd_config.d/`.
- Systémy s globálnym `ForceCommand` v `sshd_config` (UGREEN UGOS) potichu prebijú `command=` z kľúča. Preto `setup-host` vynucuje wrapper cez `ForceCommand` v bloku `Match`.
- `PermitRootLogin no` sa uvoľní iba pre adresu klienta a iba pre vynútené príkazy.
- Wrapper chráni pred omylom, nie pred zámerom: filter sa dá obísť a príkazy bežia ako root. Log na stroji môže zmeniť čokoľvek, čo beží ako root, vrátane agenta.

## Kedy ho nepoužívať

- **Stroje, ktoré ti nepatria** alebo ktoré takto spravovať nesmieš.
- **Produkcia bez riadenia zmien.** Server nemá schvaľovací krok, skúšobný beh ani návrat späť. Čo model spustí, to sa spustí.
- **Všade, kde je AI spúšťajúca príkazy ako root neprijateľná.** Zoznam povolených strojov, obmedzený kľúč a wrapper znižujú počet nehôd. Z root shellu bezpečnú vec nerobia.
- **Príkazy s tajomstvami na príkazovom riadku.** Sú viditeľné v zozname procesov na stroji, do logu wrappera na stroji sa zapíšu v plnom znení a maskovanie v `audit.log` je iba najlepšia snaha. Tajomstvá daj radšej do súborov alebo súborov s premennými prostredia na stroji.
- **Interaktívna práca.** Nie je stdin ani interaktívny shell.

## Rýchly štart

Požiadavky: Node.js 20 alebo novší a klient OpenSSH (`ssh`, `scp`) v `PATH`. Na stroje sa pripája výhradne SSH kľúčmi. Testované s klientom na Windows 11 proti stroju s UGOS (postavený na Debiane 12) a s pribaleným lokálnym testovacím SSH serverom; klienti na macOS a Linuxe by mali fungovať, ale testovaní nie sú.

1. Inštalácia:

   ```
   npm install -g github:MrDjrmx/guarded-ssh-mcp
   ```

2. Vytvor konfiguráciu a získaj riadky na registráciu v AI klientovi:

   ```
   ssh-mcp init
   ```

   Príkaz vytvorí `~/.config/ssh-mcp/config.json` z príkladu. Vo Windows PowerShelli so zakázaným spúšťaním skriptov volaj `ssh-mcp.cmd` namiesto `ssh-mcp`.

3. Vytvor samostatný kľúč (`ssh-keygen -t ed25519 -f ~/.ssh/ssh_mcp`) a uprav konfiguráciu: mená strojov, `target` (`používateľ@adresa`) a `identityFile`.

4. Pre každý stroj spusti `ssh-mcp setup-host <stroj> | clip`, výsledok vlož do root terminálu stroja a počkaj na `SSH_MCP_SETUP_OK`. Host kľúč stroja musí byť v tvojom `known_hosts` (raz sa prihlás ručne a potvrď odtlačok); server neznámy kľúč nikdy neprijme.

5. Over a pripoj klienta:

   ```
   ssh-mcp check
   ```

   Potom server zaregistruj v AI klientovi riadkom, ktorý vypísal `ssh-mcp init`.
