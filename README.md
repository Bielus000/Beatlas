# BEATLAS — Plataforma Web de Descobriment, Investigació i Comunitat Musical

Aplicació web interactiva amb mapa generatiu de 4 capes, descobriment musical personalitzat, verificació anti-trolls per distància vectorial, perfil estil vinil, xats comunitaris i un fòrum amb converses, comentaris i vots.

## Execució ràpida (Local)

```powershell
python server.py
```

Obre al navegador: **http://127.0.0.1:8765**

En entrar, crea un compte amb nom d'usuari i contrasenya. Cada compte té un perfil propi; els perfils seed continuen com a membres simulats de la comunitat.
Després del registre, una introducció et demana 3 o 4 cançons per iniciar el teu perfil musical i explica les funcions principals de BEATLAS.
El botó per obrir el perfil és a la cantonada superior dreta. Els xats apareixen després del fòrum a la navegació inferior.
Des de **Perfil → Ajustaments → Aparença del perfil** pots afegir o eliminar una foto de perfil i una imatge de portada; es redimensionen abans de desar-se localment.
Per reduir la càrrega inicial, la interfície només carrega quatre cançons per artista; les dades importades completes es conserven a SQLite.

## Ampliar el catàleg

A **Descobreix** pots sincronitzar les discografies dels artistes actuals o cercar artistes i importar-ne els llançaments i les pistes. Les coincidències dels artistes existents només s'importen automàticament quan el nom és inequívoc; els artistes nous necessiten un gènere principal.

En mode local, l'aplicació identifica les peticions amb l'URL local de BEATLAS. Per a un desplegament públic, configura un contacte accessible (URL del projecte o correu) abans d'iniciar el servidor:

```powershell
$env:MUSICBRAINZ_CONTACT = "https://url-publica-del-teu-projecte"
python server.py
```

La sincronització respecta el límit d'una petició per segon de l'API; completar el catàleg actual pot trigar. Els camps importats són metadades principals de MusicBrainz (CC0), sense portades; l'API gratuïta és per a ús no comercial. Consulta [la llicència de dades](https://musicbrainz.org/doc/About/Data_License) i [les normes de l'API](https://musicbrainz.org/doc/MusicBrainz_API).

## Accés des de la xarxa local

Perquè altres dispositius de la mateixa xarxa hi puguin accedir:

```powershell
python server.py --lan
```

El servidor mostra l'adreça exacta que has d'obrir al mòbil. Si dona timeout, crea una regla d'entrada al tallafoc, limitada al port de BEATLAS i als dispositius de la xarxa local.

**Opció ràpida (PowerShell com a administrador):**

```powershell
New-NetFirewallRule -DisplayName "BEATLAS LAN TCP 8765" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8765 -RemoteAddress LocalSubnet -Profile Any
```

**Opció gràfica:**

1. Obre **Tallafoc de Windows Defender amb seguretat avançada** des del menú Inici.
2. Ves a **Regles d'entrada** → **Regla nova…** → **Personalitzada**.
3. Selecciona **Tots els programes** i, a **Protocol i ports**, tria **TCP** i posa `8765` a **Port local específic**.
4. A **Àmbit**, deixa les IP locals remotes com a **Subxarxa local**.
5. Tria **Permet la connexió** i marca el perfil de xarxa que estàs utilitzant. Si la Wi-Fi és pública, fes-ho només en una xarxa de confiança.
6. Posa-li el nom `BEATLAS LAN TCP 8765` i desa la regla.

No desactivis el tallafoc. Una Wi-Fi d'institut o d'empresa pot aïllar els dispositius entre ells; en aquest cas cal demanar al responsable de xarxa que ho permeti. Cada visitant haurà de crear el seu compte o iniciar sessió.

## Autenticació de demo

- Els comptes i les sessions es desen a `data/sonarmap.db`.
- Les contrasenyes s'emmagatzemen amb PBKDF2-HMAC-SHA256 i sal aleatòria; no es desen en text pla.
- La sessió es gestiona amb una cookie `HttpOnly`, `SameSite=Strict`, i caduca al cap de 14 dies. Tanca sessió des de **Perfil → Ajustaments**.
- Les converses es filtren per usuari i les API de l'aplicació requereixen una sessió.
- Els comptes reals poden enviar-se missatges directes; les converses obertes s'actualitzen automàticament. Els missatges, publicacions i comentaris es poden editar o eliminar només pel seu autor.
- Els comptes nous reben un perfil separat; no poden iniciar sessió als perfils de demostració.

És una implementació per a una demo local: el servidor HTTP no xifra el trànsit ni la cookie amb TLS. Fes-lo servir només en una xarxa de confiança; no reutilitzis contrasenyes reals ni l'exposis directament a Internet.

## Estructura del Projecte

- `server.py` — Servidor HTTP + API REST + Base de dades SQLite (`data/sonarmap.db`).
- `etl/generate_map.py` — Pipeline ETL que projecta vectors de gènere en coordenades 2D i genera el catàleg de mostra inicial (185 artistes i 740 cançons), la teranyina de similitud (`artist_edges`) i perfils comunitaris (`data/seed_data.json`).
- `etl/musicbrainz.py` — Client de MusicBrainz amb identificació d'aplicació, límit d'una petició per segon i paginació de llançaments i pistes.
- `supabase/schema.sql` — Esquema PostgreSQL + `pgvector` llest per a desplegament a Supabase.
- `public/` — Interfície web:
  - `public/js/authView.js` — Formularis d'inici de sessió i registre.
  - `public/js/onboardingView.js` — Selecció musical inicial i tutorial de benvinguda.
  - `public/js/mapEngine.js` — Motor Canvas 2D amb taques difuses de gènere, zoom semàntic en 4 capes, desaturació de capes superiors (`saturate(15%) opacity(0.35)`), restauració al 100% de l'artista pare des de Layer 4, toggle de teranyina i capa d'avatars.
  - `public/js/profileView.js` — Perfil amb avatar, graella 3×3, reviews, llista *Per escoltar*, comunitat i ajustaments integrats.
  - `public/js/discoverView.js` — Feed de recomanacions, cercador d'artistes i controls d'importació de discografies.
  - `public/js/settingsView.js` — Ajustaments de compte, selector de paleta UI en viu i privacitat d'avatars.
  - `public/js/forumView.js` — Fòrum musical amb categories, converses, comentaris i vots.
  - `public/js/modals.js` — Fitxes tècniques, reviews amb filtre anti-trolls, xats per afinitat/contrast i calaix comunitari.
