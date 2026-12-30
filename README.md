# OLX Scraper

Pilnuje wyszukiwań na OLX i wysyła powiadomienia push na telefon: nowe oferty, obniżki cen i okazje poniżej mediany. Bez przeglądarki, sam `fetch`.

## Start

1. Zainstaluj na telefonie aplikację [ntfy](https://ntfy.sh) (Android, iOS). Konto nie jest potrzebne.
2. Skopiuj ustawienia i wpisz w `.env` losowy `NTFY_TOPIC`:

   ```bash
   cp example.env .env
   echo "olx-$(openssl rand -hex 12)"   # gotowa wartość do wklejenia
   ```

3. W aplikacji dodaj subskrypcję tematu o tej samej nazwie.
4. Uruchom scraper w Dockerze albo bez niego (niżej).
5. Otwórz http://localhost:4545 i dodaj pierwsze wyszukiwanie.

Nazwa tematu działa jak hasło: kto ją zna, może czytać i wysyłać powiadomienia. Scraper musi działać cały czas, żeby alerty przychodziły.

### Docker

```bash
docker compose pull              # pobiera najnowszy obraz
docker compose up -d             # start, także po pobraniu nowego obrazu
docker compose logs -f           # logi i adresy strony
docker compose down              # stop, dane zostają
```

Obraz `ghcr.io/hubertkuch/olx-scraper` (amd64) buduje GitHub Actions po każdym pushu na `main`, jeśli przejdą testy. Tag `latest` to najnowsza wersja, a pełny hash commita wskazuje konkretną. Własne zmiany w kodzie i inne procesory (np. Raspberry Pi) zbudujesz lokalnie: `docker compose up -d --build`.

Wyszukiwania i historia ofert leżą w wolumenie `data`, więc przeżywają przebudowę i restart. `docker compose down -v` je kasuje. Po zmianie `.env` odpal ponownie `docker compose up -d`.

Kontener używa sieci hosta (`network_mode: host`), co działa na Linuksie. Na Docker Desktop (Windows, macOS) trzeba włączyć host networking w ustawieniach.

### Bez Dockera

Potrzebujesz Node.js **>= 22.19** (albo Buna).

```bash
npm install
npm start             # albo: bun index.ts
```

## Strona WWW

Na http://localhost:4545 dodajesz, edytujesz i usuwasz wyszukiwania, oglądasz pasujące oferty i odpalasz sprawdzenie od ręki. Wyniki ostatniego sprawdzenia zapisują się w `data/results.json`, więc widać je też po restarcie.

W formularzu wybierasz:

- **kategorię** z całego drzewa OLX i jej filtry, np. stan, liczbę pokoi, metraż albo sprzedawcę prywatnego
- **lokalizację**: miejscowość z promieniem i dzielnicą albo całe województwo

Możesz też wkleić link z OLX, a formularz sam rozłoży go na pola. Zapisuje się zwykły link, więc „Zobacz na OLX” pokaże to samo wyszukiwanie w serwisie. Gdy kilka miejscowości ma tę samą nazwę, OLX wybiera jedną. Sprawdź województwo pod polem, a jeśli się nie zgadza, wklej link z właściwą.

Strona działa na każdym urządzeniu w sieci lokalnej: adresy są w logach przy starcie. Nie ma hasła, więc każdy w tej sieci (także przez VPN) może zmieniać wyszukiwania. Połączenia z internetu są odrzucane. Port zmienisz przez `WEB_PORT` w `.env`.

## Wyszukiwania z terminala

| Polecenie | Co robi |
| --- | --- |
| `node cli.ts dodaj iphone 13 od:500 do:1500 -etui` | Obserwuje frazę w przedziale cen, bez ofert z „etui” w tytule |
| `node cli.ts dodaj Rower "https://www.olx.pl/..." do:2000` | Obserwuje link z przeglądarki, z jego filtrami. Link musi być w cudzysłowie |
| `node cli.ts dodaj ps5 od:800 okazje` | Alerty tylko o cenach wyraźnie poniżej mediany |
| `node cli.ts dodaj Mieszkanie "https://www.olx.pl/..." do:50000 -opis:syndyk` | Odrzuca oferty ze słowem „syndyk” (też „syndyka”) w tytule albo opisie |
| `node cli.ts lista` | Pokazuje wyszukiwania |
| `node cli.ts usun 2` | Usuwa numer 2 z listy |

W Dockerze poprzedź polecenie `docker compose exec scraper`, np. `docker compose exec scraper node cli.ts lista`.

Działający scraper zauważa zmianę w kilka sekund i od razu sprawdza OLX.

Przy pierwszym sprawdzeniu dostajesz podsumowanie i 5 najtańszych ofert. Potem tylko zmiany:

- 🆕 oferta dodana po rozpoczęciu obserwacji
- 📉 obniżka względem poprzednio widzianej ceny
- 🔥 cena co najmniej 25% poniżej mediany wyników, z wyższym priorytetem

Stuknięcie w powiadomienie otwiera ofertę. Na jedno sprawdzenie wyszukiwania przychodzi najwyżej 10 osobnych powiadomień, reszta w zbiorczym.

## data/config.json

Plik powstaje po dodaniu pierwszego wyszukiwania. Strona i polecenia zapisują się tutaj, ale możesz też edytować go ręcznie. Zmiana `cron` wymaga restartu.

```json
{
  "cron": "*/30 * * * *",
  "searches": [
    { "name": "iPhone 13", "query": "iphone 13", "minPrice": 500, "maxPrice": 1500, "exclude": ["etui", "szkło"] },
    { "name": "Mieszkanie", "url": "https://www.olx.pl/nieruchomosci/mieszkania/wynajem/krakow/", "maxPrice": 3000 }
  ]
}
```

| Pole | Domyślnie | Znaczenie |
| --- | --- | --- |
| `name` | wymagane | Unikalna nazwa. Zmiana nazwy, frazy albo linku zaczyna obserwację od nowa |
| `query` / `url` | jedno z dwóch | Fraza albo link z OLX |
| `minPrice`, `maxPrice` | brak | Przedział cen w zł. Odrzuca też oferty bez ceny w zł |
| `exclude` | brak | Początki słów, które wykluczają ofertę |
| `excludeAnywhere` | brak | To samo, ale w tytule i opisie |
| `strict` | `true` | Sprawdza frazę w ofercie (niżej). `false` pokazuje wszystko, co zwróci OLX |
| `dealPercent` | `25` | Od ilu % poniżej mediany cena jest okazją |
| `onlyDeals` | `false` | Tylko okazje |
| `dropPercent` | `5` | Od ilu % obniżki wysyłać alert |
| `pages` | `2` | Ile stron wyników sprawdzać, ok. 40 ofert na stronę |

OLX dorzuca do wyników niepasujące oferty, dlatego scraper sam sprawdza frazę:

- **Pierwsze słowo musi być w tytule**, więc zaczynaj od przedmiotu: `wiertarka makita`, nie `makita wiertarka`. Pozostałe słowa mogą być w opisie.
- **Oznaczenia z cyframi muszą być w tytule** i zgadzać się dokładnie. `13` pasuje do „iPhone13”, ale nie do „2013”, a `ps5` także do „PS 5”.
- **Odmiana, zdrobnienia, polskie znaki i drobne literówki nie przeszkadzają**: `łóżko dziecięce` znajdzie też „łóżeczko dla dziecka”.

Dwie rzeczy, które warto wiedzieć:

- **Ustaw `minPrice` przy okazjach.** Bez tego etui i kable zaniżą medianę. Mediana wymaga co najmniej 8 ofert z ceną.
- **Obniżki widać tylko na sprawdzanych stronach.** Zawęź wyszukiwanie albo zwiększ `pages`.

W ofertach pracy działają tylko alerty o nowych ogłoszeniach. Widełki ustaw filtrem na OLX i wklej link.

## Proxy

W `.env` podaj proxy HTTP(S) po przecinku:

```env
PROXY_URLS=http://user:haslo@host1:8080,http://host2:3128
```

Zapytania do OLX idą przez nie po kolei. Gdy jedno nie działa, scraper próbuje następnego, najwyżej 3 razy na stronę. Z ustawionym proxy nigdy nie łączy się z OLX bezpośrednio. Powiadomienia idą bez proxy. SOCKS nie jest obsługiwany.

## Gdy coś nie działa

- **`OLX zwrócił 403` albo `429`**: OLX blokuje ruch. Zmniejsz częstotliwość crona i `pages`.
- **`Na stronie nie ma listy ofert`**: link nie prowadzi do wyników albo OLX zmienił format strony.
- **Nie ma powiadomień**: sprawdź, czy temat w aplikacji jest identyczny jak `NTFY_TOPIC`.
- **`ntfy zwróciło 429`**: przekroczony limit publicznego serwera. Zawęź wyszukiwania albo postaw własny (`NTFY_SERVER`).

Testy: `npm test`, typy: `npm run typecheck`.

## Uwaga

Scraping może naruszać regulamin serwisu. Używaj z umiarem i nie ustawiaj agresywnego crona.
