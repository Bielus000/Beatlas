// Central state, API client, theme applier & shared wireframe SVGs

const catalogImageRequests = new Map();

export const state = {
  bootstrap: null,
  activeView: "map",
  selectedNode: null, // { type: 'genre'|'subgenre'|'artist'|'track'|'profile', data }
  mapLayer: 1,
  webMode: "all", // 'all' | 'selected'
  activeChatPeerId: null,
  drawerTab: "chat",
  listeners: new Set(),
};

export function subscribe(fn) {
  state.listeners.add(fn);
  return () => state.listeners.delete(fn);
}

export function notify() {
  for (const fn of state.listeners) fn(state);
}

export function applyTheme(theme) {
  if (!theme) return;
  const root = document.documentElement;
  if (theme.bg) root.style.setProperty("--ui-bg", theme.bg);
  if (theme.surface) root.style.setProperty("--ui-surface", theme.surface);
  if (theme.accent) root.style.setProperty("--ui-accent", theme.accent);
}

export function showToast(message, variant = "info") {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const el = document.createElement("div");
  el.className = `toast ${variant}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity 0.25s ease";
    setTimeout(() => el.remove(), 260);
  }, 4600);
}

export async function loadBootstrap() {
  const res = await fetch("/api/bootstrap");
  if (res.status === 401) window.location.reload();
  if (!res.ok) throw new Error("Error carregant dades");
  state.bootstrap = await res.json();
  applyTheme(state.bootstrap.me?.ui_theme);
  notify();
  return state.bootstrap;
}

export async function postJson(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (res.status === 401) window.location.reload();
  if (!res.ok) throw new Error(data.error || "Error en la petició");
  if (data.bootstrap) {
    state.bootstrap = data.bootstrap;
    applyTheme(state.bootstrap.me?.ui_theme);
    notify();
  }
  return data;
}

export async function fetchChatMessages(peerId) {
  const query = peerId ? `?peer_id=${encodeURIComponent(peerId)}` : "";
  const res = await fetch(`/api/messages${query}`);
  if (res.status === 401) window.location.reload();
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Error carregant els missatges");
  return data;
}

async function readCatalogResponse(res, fallbackMessage) {
  if (res.status === 401) window.location.reload();
  const raw = await res.text();
  let data;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error(
      res.ok ? "El servidor ha retornat una resposta invàlida." : `${fallbackMessage} (HTTP ${res.status})`
    );
  }
  if (!res.ok) throw new Error(data.error || `${fallbackMessage} (HTTP ${res.status})`);
  return data;
}

export async function searchCatalogArtists(query) {
  const res = await fetch(`/api/catalog/search?q=${encodeURIComponent(query)}`);
  const data = await readCatalogResponse(res, "Error cercant artistes");
  return data.artists;
}

export async function fetchCatalogSyncStatus() {
  const res = await fetch("/api/catalog/sync-status");
  return readCatalogResponse(res, "Error consultant la sincronització");
}

export function genreColor(genreId) {
  const g = state.bootstrap?.genres?.find((x) => x.id === genreId);
  return g ? g.color_hex : "#FAF2D8";
}

export function genreName(genreId) {
  const g = state.bootstrap?.genres?.find((x) => x.id === genreId);
  return g ? g.name : genreId;
}

export function artistBiography(artist) {
  if (artist?.bio) return artist.bio;
  if (!artist) return "El catàleg BEATLAS encara no té una biografia per a aquest artista.";

  const details = [
    artist.formed_year ? `format el ${artist.formed_year}` : "",
    artist.origin_country ? `procedent de ${artist.origin_country}` : "",
    artist.primary_subgenre_id ? `associat a ${genreName(artist.primary_subgenre_id)}` : "",
  ].filter(Boolean);
  return details.length
    ? `${artist.name} és un artista del catàleg BEATLAS: ${details.join(", ")}.`
    : `Fitxa de ${artist.name} al catàleg BEATLAS.`;
}

export function catalogImageMarkup(kind, mbid, className = "discover-artwork-image") {
  return `
    <img
      class="${className}"
      data-catalog-image-kind="${kind}"
      data-catalog-image-mbid="${escapeHtml(mbid)}"
      alt=""
      loading="lazy"
      decoding="async"
    />
  `;
}

export function bindCatalogImages(container) {
  const targets = Array.from(container.querySelectorAll("[data-catalog-image-kind]"));
  if (!targets.length) return;

  const loadImage = (image) => {
    const { catalogImageKind: kind, catalogImageMbid: mbid } = image.dataset;
    const cacheKey = `${kind}:${mbid}`;
    let request = catalogImageRequests.get(cacheKey);
    if (!request) {
      const query = new URLSearchParams({ kind, mbid });
      request = fetch(`/api/catalog/image?${query}`)
        .then((response) => {
          if (!response.ok) throw new Error(`No s'ha pogut cercar la imatge (${response.status}).`);
          return response.json();
        })
        .then((payload) => payload.url || null)
        .catch((error) => {
          catalogImageRequests.delete(cacheKey);
          throw error;
        });
      catalogImageRequests.set(cacheKey, request);
    }

    request.then((url) => {
      if (!url || !image.isConnected) return;
      image.addEventListener("load", () => {
        image.classList.add("is-loaded");
        image.closest(".discover-artwork, .music-story-artwork, .vinyl-square, .detail-artwork, .artist-album-artwork")
          ?.classList.add("has-image");
      }, { once: true });
      image.addEventListener("error", () => {
        console.warn("No s'ha pogut carregar una imatge del catàleg.", url);
      }, { once: true });
      image.src = url;
    }).catch((error) => {
      console.warn("No s'ha pogut carregar una imatge del catàleg.", error);
    });
  };

  if (!("IntersectionObserver" in window)) {
    targets.forEach(loadImage);
    return;
  }

  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      observer.unobserve(entry.target);
      loadImage(entry.target);
    });
  }, { rootMargin: "160px" });
  targets.forEach((target) => observer.observe(target));
}

export function renderAvatarSvg(avatarCfg, size = 76) {
  const bg = avatarCfg?.bg || "#FAF2D8";
  const fg = avatarCfg?.fg || "#4A4A4A";
  const noteStyle = avatarCfg?.noteStyle || "eighth";
  // Silueta fidel al wireframe: cap circular + cua de corxera musical + espatlles
  const stem =
    noteStyle === "double"
      ? `<path d="M56 32 L56 17 L68 20 L68 35" stroke="${fg}" stroke-width="4.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
         <circle cx="66" cy="36" r="4" fill="${fg}"/>`
      : `<path d="M54 31 C55 21 63 23 68 18 C67 25 60 27 56 32 Z" fill="${fg}"/>`;

  return `
    <svg viewBox="0 0 100 100" width="${size}" height="${size}" aria-hidden="true">
      <circle cx="50" cy="50" r="49" fill="${bg}" />
      <clipPath id="avClip-${size}">
        <circle cx="50" cy="50" r="48" />
      </clipPath>
      <g clip-path="url(#avClip-${size})">
        <circle cx="48" cy="37" r="14.5" fill="${fg}" />
        ${stem}
        <path d="M18 92 C18 65 82 65 82 92 Z" fill="${fg}" />
      </g>
    </svg>
  `;
}

export function renderProfileAvatar(profile, size = 76) {
  if (profile?.avatar_image_url) {
    return `<img class="profile-avatar-photo" src="${escapeHtml(profile.avatar_image_url)}" alt="" width="${size}" height="${size}" style="width:${size}px;height:${size}px" />`;
  }
  return renderAvatarSvg(profile?.avatar_config, size);
}

export function renderVinylSvg(labelBg = "#FAF2D8") {
  return `
    <svg viewBox="0 0 100 100" width="100%" height="100%" aria-hidden="true">
      <circle cx="50" cy="50" r="46" fill="#2A2A2A" />
      <circle cx="50" cy="50" r="42" fill="none" stroke="#1E1E1E" stroke-width="1" />
      <circle cx="50" cy="50" r="36" fill="none" stroke="#1E1E1E" stroke-width="1" />
      <circle cx="50" cy="50" r="30" fill="none" stroke="#1E1E1E" stroke-width="1" />
      <circle cx="50" cy="50" r="24" fill="none" stroke="#1E1E1E" stroke-width="1" />
      <circle cx="50" cy="50" r="16.5" fill="${labelBg}" />
      <circle cx="50" cy="50" r="3.2" fill="#181818" />
    </svg>
  `;
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
