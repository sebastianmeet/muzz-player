# Player muzical (Telegram Mini App)

Player static pentru canalul **muzz**. Merge deschis și ca pagină web normală, dar este gândit pentru
**Telegram Mini App**: buton în canal, temă Telegram, haptics și controale în stil nativ.

## Funcții

- **Play / pauză**, piesa anterioară / următoare, derulare și volum cu mute.
- **Shuffle** real: amestecă toată coada, păstrând piesa curentă prima.
- **Repetare** în trei moduri: oprit, toate piesele, piesa curentă.
- **Playlist căutabil** după titlu sau artist.
- **Temporizator**: 15 / 30 / 60 de minute, apoi oprește muzica.
- **Media Session**: controale pe ecranul blocat și pe căștile Bluetooth.
- **Reluare de unde ai rămas**: ultima piesă, poziția, volumul, shuffle și modul de repetare sunt salvate local.
- **Temă Telegram** (light/dark), haptics și safe-area pentru iPhone.
- **Fără dependențe**: HTML, CSS și JavaScript simplu.

## Fișiere

```
player/
├── index.html          pagina playerului
├── styles.css          designul (mobile-first, temă Telegram)
├── app.js              logica playerului
├── playlist.json       lista pieselor (generată)
├── favicon.svg
├── audio/              fișierele MP3
├── covers/             coperți extrase din tag-uri (opțional)
└── tools/
    ├── make-playlist.mjs   generează playlist.json
    ├── overrides.json      corecturi manuale de titlu/artist
    └── serve.mjs           server local cu suport Range
```

## Pornire locală

Din folderul `player/`:

```
node tools/serve.mjs
```

Deschide [http://localhost:4173](http://localhost:4173). Serverul știe să răspundă la cereri
`Range`, deci derularea în piesă funcționează și local.

## Playlist

Pune fișierele în `player/audio/` (MP3, M4A, OGG, OPUS, WAV, FLAC) și rulează:

```
node tools/make-playlist.mjs --channel "muzz"
```

Scriptul:

- citește tag-urile ID3 (titlu, artist, copertă);
- curăță numele de fișier de sufixe YouTube (`[id]`, `(Official Video)`, `ПРЕМЬЕРА` etc.);
- citește durata cu `ffprobe`, dacă este instalat;
- extrage coperțile în `player/covers/`;
- scrie `player/playlist.json`.

Dacă un titlu iese greșit, adaugă o corectură în `tools/overrides.json`, folosind numele exact al
fișierului:

```json
{
  "Artist - Titlu [id].mp3": {
    "artist": "Artist",
    "title": "Titlu"
  }
}
```

Poți folosi și `"skip": true` ca să excluzi un fișier din playlist fără să-l ștergi.

### Format playlist.json

```json
{
  "channel": "muzz",
  "tracks": [
    {
      "title": "Titlu",
      "artist": "Artist",
      "url": "audio/Artist%20-%20Titlu.mp3",
      "cover": "covers/Artist%20-%20Titlu.jpg",
      "duration": 215.4
    }
  ]
}
```

`cover` și `duration` sunt opționale. URL-urile pot fi relative la folderul playerului sau absolute
(dacă fișierele audio sunt găzduite în altă parte).

## Importă muzica din canal

1. În Telegram Desktop, deschide canalul și alege **⋮ → Export chat history**.
2. Bifează **Files**, selectează formatul **JSON** și așteaptă finalizarea exportului. Lasă
   intervalul de la primul mesaj până în prezent.
3. Din `player/`, rulează:

   ```powershell
   node tools/import-telegram.mjs "C:\cale\spre\result.json" "C:\cale\spre\muzz-import"
   ```

Importul generează `playlist.json` și folderul `audio/` în destinația nouă. Păstrează fiecare
postare audio, în ordinea din canal (cele mai noi sus), și folosește duratele din Telegram.
Dacă exportul nu include un fișier audio, comanda se oprește înainte să scrie playlistul final.

Pentru o bibliotecă mai mare decât poate găzdui GitHub Pages, încarcă fișierele din `audio/`
ca asset-uri ale unui GitHub Release. La import poți transmite URL-ul acelui release ca al treilea
argument, de exemplu `https://github.com/sebastianmeet/muzz-player/releases/download/TAG`.
GitHub Pages servește interfața și `playlist.json`, iar fișierele audio sunt redate din release.

## Publicare

Playerul are nevoie de un site static cu **HTTPS**. Variante bune:

- **GitHub Pages** — gratuit pentru repo public; limita recomandată este 1 GB pentru site și
  100 GB trafic pe lună.
- **Netlify Drop** — tragi folderul `player/` în [app.netlify.com/drop](https://app.netlify.com/drop).
- **Cloudflare Pages** — conectezi un repo sau încarci direct; fișiere maxime 25 MiB.
- **Telegram Serverless** — găzduirea de Mini App oferită de Telegram, dacă ai Serverless activat
  în @BotFather.

Nu publica niciodată `.env` sau tokenul botului. Folderul `player/` nu conține secrete.

### GitHub Pages (configurația curentă)

- Repo: [sebastianmeet/muzz-player](https://github.com/sebastianmeet/muzz-player)
- Site: [sebastianmeet.github.io/muzz-player](https://sebastianmeet.github.io/muzz-player/)

Actualizare:

```
cd player
git add -A
git commit -m "Actualizez playerul"
git push
```

GitHub Pages redesenează site-ul automat. Folderul `player/` este un repo git separat; dacă
inițializezi un repo în folderul părinte, tratează-l ca submodul sau exclude-l.

## Aplicația principală și butonul „Open”

1. Din contul care deține botul, deschide [@BotFather](https://t.me/BotFather) și trimite `/mybots`.
2. Alege `@persai_bot` → **Bot Settings** → **Configure Mini App** → **Enable Mini App**.
3. Trimite URL-ul `https://sebastianmeet.github.io/muzz-player/`.

[Linkul aplicației principale](https://t.me/persai_bot?startapp) deschide playerul în Telegram.
În Telegram Desktop, **Open** apare în dreptul conversației citite cu botul. Canalul poate deschide
aceeași aplicație printr-un buton într-o postare.

## Postare în canal

Din folderul `telegram-channel/`:

```
# Buton către aplicația principală (după activarea în BotFather)
node telegram.mjs player --url "https://t.me/persai_bot?startapp"

# Buton către site-ul public
node telegram.mjs player --url https://sebastianmeet.github.io/muzz-player/
```

Comanda trimite un mesaj în canal cu un buton inline. `--pin` fixează mesajul (botul are nevoie de
dreptul **Pin Messages**; altfel comanda se oprește înainte de postare). `--silent` trimite fără
notificare. `--dry-run` arată ce s-ar trimite, fără să posteze.

Postarea este salvată în `data/messages.json` cu categoria `player`, deci o poți șterge cu:

```
node telegram.mjs delete --category player --yes
```

## Depanare

- **Nu pornește muzica** — browserul cere un gest al utilizatorului. Apasă butonul play; nu încerca
  autoplay.
- **Volumul nu se schimbă pe iPhone** — pe iOS volumul este controlat de sistem; sliderul poate să
  nu aibă efect. Folosește butoanele laterale ale telefonului.
- **`playlist.json` nu se încarcă** — verifică să fie în același folder cu `index.html` și să fie
  JSON valid.
- **O piesă dă 404** — URL-ul din playlist trebuie să corespundă exact numelui fișierului, inclusiv
  diacriticile și spațiile encodate.
- **GitHub Pages arată 404** — așteaptă 1–2 minute după primul deploy și verifică să existe
  `.nojekyll` în rădăcina site-ului.
- **Mini App-ul nu se deschide** — verifică în BotFather că aplicația principală este activă și are
  URL-ul HTTPS corect, apoi redeschide `https://t.me/persai_bot?startapp` în Telegram.

## Copyright

Publică doar muzică pentru care ai drepturile necesare. Playerul este doar o interfață; fișierele
audio sunt servite public de hostingul ales.
