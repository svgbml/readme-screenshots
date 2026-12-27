# README-screenshots

Maakt na elke wijziging nieuwe screenshots van een webapp en zet ze in de README. Een GitHub Action opent de app, klikt bijvoorbeeld op "Voorbeeld" en slaat de afbeelding alleen op als er echt iets veranderd is.

*English: takes new screenshots of a web app after every change and puts them in the README. Runs as a GitHub Action or by hand with Node.js.*

## Instellen

1. Zet `screenshots.json` in de repository van je app:

   ```json
   {
     "build": "node build.js",
     "page": "dist/Mijn-App.html",
     "shots": [
       { "name": "overview", "alt": "Het voorbeeld in Mijn App", "steps": [{ "click": "#example" }] }
     ]
   }
   ```

2. Zet dit in `.github/workflows/screenshots.yml`:

   ```yaml
   name: Screenshots
   on:
     push:
       branches: [main]
     pull_request:
     workflow_dispatch:
   permissions:
     contents: write
   concurrency: screenshots
   jobs:
     screenshots:
       runs-on: ubuntu-latest
       timeout-minutes: 10
       steps:
         - uses: actions/checkout@v7
         - uses: svgbml/readme-screenshots@v1
   ```

De afbeeldingen komen in `docs/screenshots`. In de README staan ze boven de eerste `##`-kop. Wil je ze ergens anders, zet dan zelf deze twee regels op die plek:

```html
<!-- screenshots:start -->
<!-- screenshots:end -->
```

Wat ertussen staat, wordt bij elke wijziging vervangen.

## Opties

Deze opties gelden per screenshot. Zet je ze bovenaan, naast `shots`, dan gelden ze voor alle screenshots.

| Optie | Betekenis | Standaard |
| --- | --- | --- |
| `name` | bestandsnaam, met a-z, 0-9 en streepjes | verplicht |
| `alt` | beschrijving voor wie de afbeelding niet ziet | verplicht |
| `page` | bestand in de repository, of een webadres | verplicht |
| `steps` | wat er vóór de foto moet gebeuren, zie hieronder | niets |
| `dark` | `true` maakt ook een donkere versie; GitHub toont die bij een donker thema | `false` |
| `width`, `height` | grootte van het venster; onder 600 breed telt het als telefoon | 1200 bij 750 |
| `timezone` | tijdzone | `Europe/Amsterdam` |
| `now` | datum en tijd die de app te zien krijgt | 15 januari 2026, 12:00 |
| `internet` | `true` laat een bestand uit de repository verbinding maken met https-adressen | `false` |

Deze opties gelden voor het hele bestand:

| Optie | Betekenis | Standaard |
| --- | --- | --- |
| `build` | opdracht die eerst wordt uitgevoerd | niets |
| `locale` | taal van de browser | `nl-NL` |

| Stap | Wat het doet |
| --- | --- |
| `{ "click": "#example" }` | wacht tot de knop er is en klikt erop |
| `{ "type": "#zoek", "text": "DNA" }` | vult een veld in |
| `{ "wait": "#result" }` | wacht tot iets zichtbaar is |
| `{ "wait": 500 }` | wacht 500 milliseconden |
| `{ "run": "window.scrollTo(0, 400)" }` | voert JavaScript uit op de pagina |

## Zelf draaien

Nodig: Node.js 22 of nieuwer, en Chrome, Chromium of Edge.

```
node shoot.js pad/naar/je-app
```

Zo maak je de screenshots zonder ze te committen.

## Waar je op moet letten

- De Action maakt zelf een commit op `main`. Doe daarom een `git pull` voordat je verder werkt.
- Gebruik alleen voorbeeldgegevens. Een screenshot blijft in de geschiedenis van de repository staan, ook als je hem later vervangt.
- GitHub gebruikt andere lettertypen dan Windows. De tekst ziet er op de screenshots dus iets anders uit dan op je eigen computer.
- De klok en `Math.random` zijn vastgezet. Anders zou een app met een datum elke dag een nieuwe afbeelding geven.
- Mislukt één screenshot, of geeft de pagina een foutmelding, dan wordt er niets opgeslagen en krijgt de Action een rood kruis.
- Bij een pull request worden de screenshots alleen geprobeerd en niet opgeslagen.
- [shot-scraper](https://shot-scraper.datasette.io/) kan meer, zoals inloggen en pdf's maken. Dit programma is kleiner, installeert niets en werkt de README zelf bij.

## Voor ontwikkelaars

Er zijn geen dependencies. `chrome.js` bestuurt de browser, `shoot.js` doet de rest.

```
node --test
```

Nieuwe versie uitbrengen: zet de branch `v1` op de nieuwe commit met `git push origin main:v1`. Alle apps gebruiken die dan vanzelf.
