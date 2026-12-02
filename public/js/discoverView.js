import {
  bindCatalogImages,
  catalogImageMarkup,
  escapeHtml,
  artistBiography,
  genreColor,
  genreName,
  postJson,
  showToast,
  state,
} from "./api.js";

let activeMode = "for-you";
let discoveryOffset = 0;

const MUSIC_HISTORY_NOTES = [
  {
    title: "L'estudi també és un instrument",
    text: "La producció no és només una fase tècnica: el tipus d'enregistrament, els efectes i la mescla poden canviar la sensació d'una cançó. Per això, quan el catàleg disposa d'aquestes dades, les fitxes també indiquen qui va produir el tema i on es va enregistrar.",
  },
  {
    title: "Els gèneres es transformen",
    text: "Els gèneres no són caixes tancades. Les escenes comparteixen músics, públics i influències, i cada artista pot acostar-se a més d'un estil; al mapa, les connexions i les transicions de color ajuden a veure aquestes proximitats.",
  },
  {
    title: "Una cançó dins del seu àlbum",
    text: "Una cançó també s'entén a través del disc on apareix i del moment de la trajectòria de qui la va crear. Les fitxes relacionen les pistes amb l'àlbum, l'any i les altres cançons del mateix artista que tenim disponibles al catàleg.",
  },
];

function cosineSimilarity(left = [], right = []) {
  const length = Math.min(left.length, right.length);
  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;
  for (let i = 0; i < length; i++) {
    dot += left[i] * right[i];
    leftMagnitude += left[i] ** 2;
    rightMagnitude += right[i] ** 2;
  }
  if (!leftMagnitude || !rightMagnitude) return 0;
  return dot / (Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude));
}

function getAlbums(tracks, tasteVector, artists = []) {
  const albums = new Map();
  const artistMap = new Map(artists.map((artist) => [artist.mbid, artist]));
  for (const track of tracks) {
    const key = `${track.artist_mbid}:${track.album}`;
    if (!albums.has(key)) albums.set(key, []);
    albums.get(key).push(track);
  }

  return Array.from(albums, ([key, albumTracks]) => {
    const representative = albumTracks[0];
    const artist = artistMap.get(representative.artist_mbid);
    const knownYears = albumTracks.map((track) => track.year).filter((year) => year > 0);
    const vector = representative.genre_vector.map((_, index) =>
      albumTracks.reduce((sum, track) => sum + track.genre_vector[index], 0) / albumTracks.length
    );
    return {
      type: "album",
      key,
      title: representative.album,
      artist_name: representative.artist_name,
      artist_mbid: representative.artist_mbid,
      year: knownYears.length ? Math.min(...knownYears) : 0,
      tracks: albumTracks,
      track: representative,
      genreId: representative.primary_genre_id,
      subgenreId: representative.primary_subgenre_id,
      score: cosineSimilarity(tasteVector, vector),
      biography: [
        knownYears.length
          ? `Aquest àlbum de ${representative.artist_name} es va publicar el ${Math.min(...knownYears)}.`
          : `Aquest àlbum forma part de la discografia de ${representative.artist_name}.`,
        `Al catàleg de BEATLAS hi ha ${albumTracks.length} ${albumTracks.length === 1 ? "cançó disponible" : "cançons disponibles"} d'aquest àlbum.`,
        artistBiography(artist),
      ].filter(Boolean).join(" "),
    };
  });
}

function buildCard(item, knownTracks, exploreMode) {
  const color = genreColor(item.genreId);
  const subgenre = genreName(item.subgenreId);
  const score = Math.round(Math.max(0, Math.min(1, item.score)) * 100);
  const year = item.year > 0 ? item.year : "Any desconegut";
  const label = item.type === "artist" ? "Artista" : item.type === "album" ? "Àlbum" : "Cançó";
  const detail = item.type === "artist"
    ? `${item.origin_country || "Artista"} · ${item.formed_year || "—"}`
    : item.type === "album"
      ? `${item.artist_name} · ${year}`
      : `${item.artist_name} · ${item.album} (${year})`;
  const isSaved = item.type === "track" && knownTracks.has(item.key);
  const artwork = item.type === "artist"
    ? `<span class="discover-art-artist">♫</span>`
    : item.type === "album"
      ? `<span class="discover-art-vinyl"><i></i></span>`
      : `<span class="discover-art-track">♪</span>`;
  const imageKind = item.type === "artist" ? "artist" : "track";
  const imageMbid = item.type === "artist" ? item.key : item.type === "album" ? item.track.mbid : item.key;

  return `
    <article class="discover-card" style="--discover-color:${color}">
      <button class="discover-artwork discover-open" data-kind="${item.type}" data-key="${escapeHtml(item.key)}" aria-label="Obre ${escapeHtml(item.title || item.name)}">
        ${artwork}
        ${catalogImageMarkup(imageKind, imageMbid)}
        <span class="discover-type">${label}</span>
      </button>
      <div class="discover-card-copy">
        <span class="discover-genre">${escapeHtml(subgenre)} <span>·</span> ${exploreMode ? "Nou per a tu" : `${score}% afinitat`}</span>
        <button class="discover-title discover-open" data-kind="${item.type}" data-key="${escapeHtml(item.key)}">
          ${escapeHtml(item.title || item.name)}
        </button>
        <p class="discover-card-meta">${escapeHtml(detail)}</p>
        <p class="discover-card-bio">${escapeHtml(item.biography || "Descobreix el context musical d'aquesta peça al catàleg BEATLAS.")}</p>
        <div class="discover-card-actions">
            <button class="btn-secondary discover-map" data-kind="${item.type}" data-key="${escapeHtml(item.type === "album" ? item.track.mbid : item.key)}">Veure al mapa</button>
          ${item.type === "track" ? `<button class="btn-secondary discover-save" data-track="${escapeHtml(item.key)}">${isSaved ? "✓ A la teva llista" : "+ Per escoltar"}</button>` : ""}
        </div>
      </div>
    </article>
  `;
}

function renderSection(title, description, items, knownTracks, emptyText, exploreMode = false) {
  return `
    <section class="discover-section">
      <div class="discover-section-heading">
        <div><h2>${title}</h2><p>${description}</p></div>
      </div>
      <div class="discover-card-grid">
        ${items.length ? items.map((item) => buildCard(item, knownTracks, exploreMode)).join("") : `<div class="review-item">${emptyText}</div>`}
      </div>
    </section>
  `;
}

function renderHistoryCard(item, kind, key, subtitle, biography = item.biography) {
  const typeLabel = kind === "artist" ? "Artista" : kind === "album" ? "Àlbum" : "Cançó";
  const imageKind = kind === "artist" ? "artist" : "track";
  return `
    <article class="music-story-card" style="--discover-color:${genreColor(item.genreId || item.primary_genre_id)}">
      <div class="music-story-artwork">
        <span aria-hidden="true">${kind === "artist" ? "♫" : kind === "album" ? "◉" : "♪"}</span>
        ${catalogImageMarkup(imageKind, key, "music-story-image")}
      </div>
      <span class="music-story-type">${typeLabel}</span>
      <h3>${escapeHtml(item.title || item.name)}</h3>
      <p class="music-story-subtitle">${escapeHtml(subtitle)}</p>
      <p class="music-story-biography">${escapeHtml(biography || "El catàleg BEATLAS recull aquesta peça i el seu context musical.")}</p>
      <button type="button" class="btn-secondary music-story-open" data-story-kind="${kind}" data-story-key="${escapeHtml(key)}">Explora la fitxa →</button>
    </article>
  `;
}

function renderHistorySection(title, description, items, renderItem) {
  return `
    <section class="discover-section">
      <div class="discover-section-heading"><div><h2>${title}</h2><p>${description}</p></div></div>
      <div class="music-story-grid">${items.map(renderItem).join("")}</div>
    </section>
  `;
}

function catalogGenreSummary(items) {
  const counts = new Map();
  for (const item of items) {
    const id = item.primary_subgenre_id;
    if (id) counts.set(id, (counts.get(id) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([id]) => genreName(id))
    .join(" i ");
}

function artistHistoryBiography(artist, artistTracks) {
  const albumCount = new Set(artistTracks.map((track) => `${track.album}\u0000${track.year}`)).size;
  const mainGenres = catalogGenreSummary(artistTracks);
  return [
    artistBiography(artist),
    `Al catàleg actual de BEATLAS hi ha ${artistTracks.length} ${artistTracks.length === 1 ? "cançó" : "cançons"} d'aquest artista, agrupades en ${albumCount} ${albumCount === 1 ? "àlbum" : "àlbums"}.`,
    mainGenres ? `Les pistes disponibles s'associen sobretot amb ${mainGenres}, una manera de situar-ne el so dins del mapa sense reduir tota la seva trajectòria a una sola etiqueta.` : "",
  ].filter(Boolean).join(" ");
}

function albumHistoryBiography(album, artist) {
  const titles = album.tracks.slice(0, 3).map((track) => `“${track.title}”`).join(", ");
  const mainGenres = catalogGenreSummary(album.tracks);
  return [
    `${album.title} és un àlbum de ${album.artist_name}${album.year ? ` publicat el ${album.year}` : ""}.`,
    `BEATLAS en recull ${album.tracks.length} ${album.tracks.length === 1 ? "cançó" : "cançons"}${titles ? `, com ara ${titles}` : ""}; és una selecció del catàleg, no necessàriament la llista completa del disc.`,
    mainGenres ? `Les pistes disponibles el situen especialment a prop de ${mainGenres}.` : "",
    artist ? artistBiography(artist) : "",
  ].filter(Boolean).join(" ");
}

function trackHistoryBiography(track, artist) {
  const credits = track.credits_json || {};
  const recordingDetails = [
    credits.producer ? `La producció s'acredita a ${credits.producer}` : "",
    credits.studio ? `i l'enregistrament s'associa amb ${credits.studio}` : "",
  ].filter(Boolean).join(" ");
  return [
    `“${track.title}” forma part de ${track.album}${track.year ? `, publicat el ${track.year}` : ""}.`,
    `Al mapa s'etiqueta com a ${genreName(track.primary_subgenre_id)} i es connecta amb altres cançons de ${track.artist_name}.`,
    recordingDetails ? `${recordingDetails}.` : "",
    track.bpm ? `El tempo estimat és de ${track.bpm} BPM.` : "",
    artist ? artistBiography(artist) : "",
  ].filter(Boolean).join(" ");
}

function renderMusicHistory(artists, albums, tracks) {
  const historyArtists = artists
    .slice()
    .sort((a, b) => a.formed_year - b.formed_year)
    .slice(0, 6);
  const historyAlbums = albums
    .slice()
    .sort((a, b) => (a.year || Number.MAX_SAFE_INTEGER) - (b.year || Number.MAX_SAFE_INTEGER))
    .slice(0, 6);
  const historyTracks = [];
  const seenArtists = new Set();
  for (const track of tracks.slice().sort((a, b) => a.year - b.year)) {
    if (seenArtists.has(track.artist_mbid)) continue;
    seenArtists.add(track.artist_mbid);
    historyTracks.push(track);
    if (historyTracks.length === 6) break;
  }
  const artistTracks = new Map();
  for (const track of tracks) {
    if (!artistTracks.has(track.artist_mbid)) artistTracks.set(track.artist_mbid, []);
    artistTracks.get(track.artist_mbid).push(track);
  }
  const artistById = new Map(artists.map((artist) => [artist.key, artist]));

  return `
    <section class="music-history-intro">
      <span class="eyebrow">CONTEXTOS I BIOGRAFIES</span>
      <h2>La música també s'explica amb històries</h2>
      <p>Explora les persones, els discos i les cançons del catàleg amb una mica de context sobre el seu so i la seva trajectòria.</p>
      <div class="music-history-notes">
        ${MUSIC_HISTORY_NOTES.map((note) => `
          <article class="music-history-note">
            <h3>${escapeHtml(note.title)}</h3>
            <p>${escapeHtml(note.text)}</p>
          </article>
        `).join("")}
      </div>
    </section>
    ${renderHistorySection("Artistes i trajectòries", "Petites biografies dels artistes que formen el mapa.", historyArtists, (item) =>
      renderHistoryCard(item, "artist", item.key, `${item.origin_country || "Artista"} · ${item.formed_year || "Any desconegut"}`, artistHistoryBiography(item, artistTracks.get(item.key) || []))
    )}
    ${renderHistorySection("Àlbums i el seu context", "Publicacions, anys i artistes que les van crear.", historyAlbums, (item) =>
      renderHistoryCard(item, "album", item.track.mbid, `${item.artist_name} · ${item.year || "Any desconegut"}`, albumHistoryBiography(item, artistById.get(item.artist_mbid)))
    )}
    ${renderHistorySection("Cançons i petites històries", "Una selecció cronològica amb els crèdits i el context de cada cançó.", historyTracks, (item) =>
      renderHistoryCard(item, "track", item.key, `${item.artist_name} · ${item.album} (${item.year || "Any desconegut"})`, trackHistoryBiography(item, artistById.get(item.artist_mbid)))
    )}
  `;
}

function bindCardActions(container, handlers) {
  bindCatalogImages(container);

  container.querySelectorAll(".discover-open").forEach((button) => {
    button.addEventListener("click", () => {
      const { kind, key } = button.dataset;
      if (kind === "artist") handlers.openArtistModal?.(key);
      else {
        const track = state.bootstrap.tracks.find((item) => item.mbid === key);
        const albumTrack = track || getAlbums(state.bootstrap.tracks, state.bootstrap.me.taste_vector).find((item) => item.key === key)?.track;
        if (albumTrack) handlers.openTrackModal?.(albumTrack.mbid);
      }
    });
  });

  container.querySelectorAll(".discover-map").forEach((button) => {
    button.addEventListener("click", () => {
      const { kind, key } = button.dataset;
      if (kind === "artist") {
        const artist = state.bootstrap.artists.find((item) => item.mbid === key);
        if (artist) handlers.jumpToCoords?.(artist.coord_x, artist.coord_y, 2.1);
      } else {
        const track = state.bootstrap.tracks.find((item) => item.mbid === key);
        if (track) handlers.jumpToTrack?.(track.mbid);
      }
    });
  });

  container.querySelectorAll(".discover-save").forEach((button) => {
    button.addEventListener("click", async () => {
      try {
        await postJson("/api/profile/toggle-watchlist", { track_mbid: button.dataset.track });
        showToast(button.textContent.includes("A la teva") ? "Eliminada de Per escoltar." : "Afegida a Per escoltar.", "success");
      } catch (error) {
        showToast(error.message, "warning");
      }
    });
  });

  container.querySelectorAll(".music-story-open").forEach((button) => {
    button.addEventListener("click", () => {
      if (button.dataset.storyKind === "artist") handlers.openArtistModal?.(button.dataset.storyKey);
      else handlers.openTrackModal?.(button.dataset.storyKey);
    });
  });
}

export function renderDiscoverView(handlers) {
  const container = document.getElementById("discover-content");
  const data = state.bootstrap;
  if (!container || !data) return;

  const tasteVector = data.me.taste_vector || [];
  const artistById = new Map(data.artists.map((artist) => [artist.mbid, artist]));
  const artists = data.artists.map((artist) => ({
    ...artist,
    type: "artist",
    key: artist.mbid,
    title: artist.name,
    biography: artistBiography(artist),
    genreId: artist.primary_genre_id,
    subgenreId: artist.primary_subgenre_id,
    score: cosineSimilarity(tasteVector, artist.genre_vector),
  }));
  const tracks = data.tracks.map((track) => {
    const artist = artistById.get(track.artist_mbid);
    return {
      ...track,
      type: "track",
      key: track.mbid,
      title: track.title,
      biography: [
        `"${track.title}" forma part de l'àlbum "${track.album}"${track.year ? ` (${track.year})` : ""}.`,
        track.credits_json?.producer ? `Producció acreditada a ${track.credits_json.producer}.` : "",
        artistBiography(artist),
      ].filter(Boolean).join(" "),
      genreId: track.primary_genre_id,
      subgenreId: track.primary_subgenre_id,
      score: cosineSimilarity(tasteVector, track.genre_vector),
    };
  });
  const albums = getAlbums(data.tracks, tasteVector, data.artists);
  const featuredArtistIds = new Set(
    [...data.me.featured_tracks, ...data.me.watchlist_tracks]
      .map((mbid) => data.tracks.find((track) => track.mbid === mbid)?.artist_mbid)
      .filter(Boolean)
  );
  data.reviews
    .filter((review) => review.user_id === data.me.id)
    .forEach((review) => {
      if (review.target_type === "artist") featuredArtistIds.add(review.target_mbid);
      if (review.target_type === "track") {
        const reviewedTrack = data.tracks.find((track) => track.mbid === review.target_mbid);
        if (reviewedTrack) featuredArtistIds.add(reviewedTrack.artist_mbid);
      }
    });
  const knownTracks = new Set([...data.me.featured_tracks, ...data.me.watchlist_tracks]);

  const forYouContent = `
    ${renderSection("Àlbums per a tu", "Àlbums que connecten amb el teu mapa de gustos.", albums.slice().sort((a, b) => b.score - a.score).slice(0, 4), knownTracks, "Encara no tenim prou dades per recomanar àlbums.")}
    ${renderSection("Artistes afins", "Veus noves amb una sonoritat propera a la teva.", artists.slice().sort((a, b) => b.score - a.score).slice(0, 4), knownTracks, "No hem trobat artistes afins de moment.")}
    ${renderSection("Cançons que et poden agradar", "Pistes seleccionades segons les teves preferències musicals.", tracks.filter((track) => !knownTracks.has(track.key)).sort((a, b) => b.score - a.score).slice(0, 6), knownTracks, "Ja tens totes les recomanacions a la teva llista!")}
  `;

  const unfamiliarArtists = artists
    .filter((artist) => !featuredArtistIds.has(artist.key))
    .sort((a, b) => a.score - b.score);
  const rotatedArtists = unfamiliarArtists.length
    ? unfamiliarArtists.slice(discoveryOffset).concat(unfamiliarArtists.slice(0, discoveryOffset)).slice(0, 6)
    : [];
  const newArtistIds = new Set(rotatedArtists.map((artist) => artist.key));
  const exploreAlbums = albums.filter((album) => newArtistIds.has(album.artist_mbid)).sort((a, b) => a.score - b.score).slice(0, 4);
  const exploreTracks = tracks
    .filter((track) => newArtistIds.has(track.artist_mbid) && !knownTracks.has(track.key))
    .sort((a, b) => a.score - b.score)
    .slice(0, 6);
  const discoverContent = `
    ${renderSection("Artistes per sortir de la teva zona", "Propostes allunyades dels artistes que ja tens destacats o ressenyats.", rotatedArtists, knownTracks, "Ja has explorat tots els artistes del catàleg.", true)}
    ${renderSection("Àlbums per explorar", "Discografia dels artistes que potser encara no coneixes.", exploreAlbums, knownTracks, "No hi ha àlbums nous en aquesta selecció.", true)}
    ${renderSection("Una altra perspectiva", "Cançons que et poden obrir la porta a nous sons.", exploreTracks, knownTracks, "No hi ha cançons noves en aquesta selecció.", true)}
  `;
  const historyContent = renderMusicHistory(artists, albums, tracks);

  container.innerHTML = `
    <header class="discover-hero">
      <span class="eyebrow">EL TEU MAPA, NOVES RUTES</span>
      <h1>Descobreix música</h1>
      <p>Troba música que t’encaixa o deixa’t sorprendre per sons diferents.</p>
      <div class="discover-mode-tabs" role="tablist" aria-label="Mode de descoberta">
        <button class="discover-mode ${activeMode === "for-you" ? "active" : ""}" data-mode="for-you">Per a tu</button>
        <button class="discover-mode ${activeMode === "explore" ? "active" : ""}" data-mode="explore">Descobreix artistes nous</button>
        <button class="discover-mode ${activeMode === "history" ? "active" : ""}" data-mode="history">Històries musicals</button>
        ${activeMode === "explore" ? `<button class="discover-refresh" id="discover-refresh">↻ Més propostes</button>` : ""}
      </div>
    </header>
    <div class="discover-feed">${activeMode === "for-you" ? forYouContent : activeMode === "explore" ? discoverContent : historyContent}</div>
  `;

  container.querySelectorAll("[data-mode]").forEach((button) => {
    button.addEventListener("click", () => {
      activeMode = button.dataset.mode;
      renderDiscoverView(handlers);
    });
  });
  container.querySelector("#discover-refresh")?.addEventListener("click", () => {
    discoveryOffset = (discoveryOffset + 6) % Math.max(unfamiliarArtists.length, 1);
    renderDiscoverView(handlers);
  });
  bindCardActions(container, handlers);
}
