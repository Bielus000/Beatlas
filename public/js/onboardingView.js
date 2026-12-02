import { escapeHtml, postJson, showToast, state } from "./api.js";

const TUTORIAL_STEPS = [
  {
    icon: "🗺️",
    title: "Explora el mapa en quatre capes",
    text: "Comença pels gèneres i apropa't per descobrir subgèneres, artistes i cançons. Fes servir els botons de la capçalera per saltar directament a cada vista.",
  },
  {
    icon: "🎧",
    title: "Descobreix música i persones afins",
    text: "A Descobreix trobaràs recomanacions properes als teus gustos i propostes per explorar. Als Xats pots conèixer oients i veure la vostra afinitat musical.",
  },
  {
    icon: "💬",
    title: "Participa i fes teu el perfil",
    text: "Al Fòrum pots conversar sobre cançons, artistes i història musical. Des del Perfil pots destacar música, desar-la per escoltar i ajustar la privacitat i l'aparença.",
  },
];

export function showOnboarding() {
  const screen = document.getElementById("onboarding-screen");
  const content = document.getElementById("onboarding-content");
  const stepLabel = document.getElementById("onboarding-step-label");
  const status = document.getElementById("onboarding-status");
  const backButton = document.getElementById("onboarding-back");
  const nextButton = document.getElementById("onboarding-next");
  const error = document.getElementById("onboarding-error");
  const tracks = [...(state.bootstrap?.tracks || [])].sort((a, b) =>
    a.artist_name.localeCompare(b.artist_name) || a.title.localeCompare(b.title)
  );
  const selected = new Set((state.bootstrap?.me?.featured_tracks || []).slice(0, 4));
  let step = 0;

  const renderTrackList = (query = "") => {
    const list = content.querySelector("#onboarding-track-list");
    if (!list) return;
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const matchingTracks = tracks.filter((track) =>
      `${track.title} ${track.artist_name} ${track.album}`.toLocaleLowerCase().includes(normalizedQuery)
    );
    if (!matchingTracks.length) {
      list.innerHTML = `<p class="onboarding-empty">No hem trobat cap cançó amb aquesta cerca.</p>`;
      return;
    }

    list.innerHTML = matchingTracks.map((track) => {
      const isSelected = selected.has(track.mbid);
      const disabled = !isSelected && selected.size >= 4;
      return `
        <button class="onboarding-track-card ${isSelected ? "selected" : ""}" type="button"
          data-track-id="${escapeHtml(track.mbid)}" aria-pressed="${isSelected}" ${disabled ? "disabled" : ""}>
          <span class="onboarding-track-check">${isSelected ? "✓" : "+"}</span>
          <span class="onboarding-track-copy">
            <strong>${escapeHtml(track.title)}</strong>
            <small>${escapeHtml(track.artist_name)} · ${escapeHtml(track.album)}</small>
          </span>
        </button>
      `;
    }).join("");

    list.querySelectorAll("[data-track-id]").forEach((button) => {
      button.addEventListener("click", () => {
        const trackId = button.dataset.trackId;
        if (selected.has(trackId)) selected.delete(trackId);
        else if (selected.size < 4) selected.add(trackId);
        renderTrackList(content.querySelector("#onboarding-search").value);
        updateControls();
      });
    });
  };

  const updateControls = () => {
    backButton.classList.toggle("hidden", step === 0);
    nextButton.disabled = step === 0 && selected.size < 3;
    nextButton.textContent = step === 0
      ? "Veure el tutorial →"
      : step === TUTORIAL_STEPS.length
        ? "Començar a explorar"
        : "Següent →";
    stepLabel.textContent = `PRIMERA ESCOLTA · PAS ${step + 1} DE ${TUTORIAL_STEPS.length + 1}`;
    status.textContent = step === 0
      ? `${selected.size}/4 cançons · tria'n com a mínim 3`
      : `Tutorial ${step} de ${TUTORIAL_STEPS.length}`;
  };

  const renderStep = () => {
    error.textContent = "";
    if (step === 0) {
      content.innerHTML = `
        <label class="sr-only" for="onboarding-search">Cerca cançons</label>
        <input id="onboarding-search" class="onboarding-search" type="search"
          placeholder="Cerca per cançó, artista o àlbum..." autocomplete="off" />
        <div id="onboarding-track-list" class="onboarding-track-list"></div>
      `;
      const search = content.querySelector("#onboarding-search");
      search.addEventListener("input", () => renderTrackList(search.value));
      renderTrackList();
    } else {
      const tutorial = TUTORIAL_STEPS[step - 1];
      const summary = step === 1
        ? `<div class="onboarding-selected-summary">${tracks
            .filter((track) => selected.has(track.mbid))
            .map((track) => `<span>${escapeHtml(track.title)} · ${escapeHtml(track.artist_name)}</span>`)
            .join("")}</div>`
        : "";
      content.innerHTML = `
        <article class="onboarding-tutorial">
          <span class="onboarding-tutorial-icon" aria-hidden="true">${tutorial.icon}</span>
          <h2>${tutorial.title}</h2>
          <p>${tutorial.text}</p>
          ${summary}
        </article>
      `;
    }
    updateControls();
  };

  backButton.addEventListener("click", () => {
    if (step > 0) {
      step -= 1;
      renderStep();
    }
  });

  nextButton.addEventListener("click", async () => {
    error.textContent = "";
    if (step === 0 || step < TUTORIAL_STEPS.length) {
      step += 1;
      renderStep();
      return;
    }

    nextButton.disabled = true;
    backButton.disabled = true;
    try {
      await postJson("/api/onboarding/complete", { track_mbids: [...selected] });
      screen.classList.add("hidden");
      showToast("El teu mapa musical ja està preparat.", "success");
    } catch (requestError) {
      error.textContent = requestError.message;
      nextButton.disabled = false;
      backButton.disabled = false;
    }
  });

  screen.classList.remove("hidden");
  renderStep();
}
