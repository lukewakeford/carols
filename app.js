

    const STORAGE_KEY = "chichester_carols_guitar_hub_v1";
    const MIDI_DEVICE_KEY = `${STORAGE_KEY}_midi_device`;

    // =========================================================================
    // 2. APPLICATION STATE & PERSISTENCE
    // =========================================================================
    let state = loadState();
    let activeSort = "order";
    let reorderingSongs = false;
    let activeTab = "tracker";
    let selectedCallSheetId = state.songs[0]?.id ?? null;
    let fontSizeDrawerOpen = false;
    let showPhraseCues = true;
    let songPickerOpen = false;
    let settingsMenuOpen = false;
    let editingCallSheetSection = null;
    let reorderingCallSheetSongId = null;
    let midiDrawerOpen = false;
    let midiAccess = null;
    let midiOutputId = "";
    let rememberedMidiDevice = loadMidiDevice();
    let midiOpening = null;
    let midiRetryTimer = null;
    let midiAccessRequest = null;
    let midiFormSongId = null;
    let midiClockTimer = null;
    let midiClockOutput = null;
    let midiClockBpm = null;
    let midiClockSongId = null;
    let midiClockNextTick = 0;
    let pendingImport = null;
    let editingSongId = null;
    let deletingSongId = null;

    function normalizeSavedData(parsed) {
      if (!parsed || !Array.isArray(parsed.songs)) throw new Error("Invalid saved setlist.");
      const ids = new Set();
      for (const song of parsed.songs) {
        if (!song || !Number.isSafeInteger(song.id) || song.id < 1 || ids.has(song.id)) {
          throw new Error("Invalid or duplicate song ID.");
        }
        ids.add(song.id);
        if (song.sections !== undefined && (!Array.isArray(song.sections) || !song.sections.every((section) =>
          section && typeof section.chords === "string" &&
          (section.name === undefined || typeof section.name === "string") &&
          (section.timingHint === undefined || typeof section.timingHint === "string") &&
          (section.patch === undefined || typeof section.patch === "string")
        ))) throw new Error("Invalid song sections.");
        if (song.sections?.some((section) => section.name !== undefined) &&
            !song.sections.every((section) => typeof section.name === "string")) {
          throw new Error("Invalid mixed section format.");
        }
      }

      let songs;
      if (parsed.version === 2) {
        if (!parsed.songs.every((song) =>
          typeof song.title === "string" && typeof song.subtitle === "string" &&
          typeof song.rigNote === "string" && typeof song.meter === "string" &&
          typeof song.notes === "string" && typeof song.status === "string" &&
          typeof song.key === "string" && /^[A-G][#b]?m?$/.test(song.key) &&
          Number.isInteger(song.bpm) && song.bpm >= 1 && song.bpm <= 511 &&
          Array.isArray(song.sections) && song.sections.every((section) => typeof section.name === "string")
        )) throw new Error("Invalid song details.");
        songs = parsed.songs;
      } else {
        if (parsed.version !== undefined) throw new Error("Unsupported backup version.");
        if (parsed.songs.some((song) => !LEGACY_SONGS.some((def) => def.id === song.id))) {
          throw new Error("Unknown song in legacy backup.");
        }
        songs = parsed.songs.length === 0 ? [] : LEGACY_SONGS.map((def) => {
          const saved = parsed.songs.find((song) => song.id === def.id);
          const completeSections = Array.isArray(saved?.sections) &&
            saved.sections.every((section) => typeof section.name === "string");
          return {
            ...def,
            ...saved,
            bpm: Number.isInteger(saved?.bpm) ? saved.bpm :
              Number.isInteger(saved?.midi?.bpm) ? saved.midi.bpm : def.bpm,
            sections: completeSections ? saved.sections : def.sections.map((section, index) => ({
              ...section,
              chords: saved?.sections?.[index]?.chords ?? section.chords
            }))
          };
        });
      }
      return {
        version: 2,
        songs: songs.map((song) => ({ ...song, midi: normalizeMidiConfig(song.midi) })),
        stageMode: true,
        midiChannel: Number.isInteger(parsed.midiChannel) && parsed.midiChannel >= 1 && parsed.midiChannel <= 16 ? parsed.midiChannel : 1,
        callSheetFontSize: Number.isInteger(parsed.callSheetFontSize) &&
          parsed.callSheetFontSize >= 14 && parsed.callSheetFontSize <= 28 ? parsed.callSheetFontSize : 16
      };
    }

    function normalizeMidiConfig(config) {
      if (config == null) return { tempoMode: "morningstar", messages: [] };
      if (typeof config !== "object" || Array.isArray(config)) throw new Error("Invalid MIDI settings.");
      const tempoMode = config.tempoMode ?? "morningstar";
      if (!["morningstar", "clock"].includes(tempoMode)) throw new Error("Invalid MIDI tempo mode.");
      const isMidiValue = (value) => Number.isInteger(value) && value >= 0 && value <= 127;
      let messages;
      if (config.messages !== undefined) {
        if (!Array.isArray(config.messages) || !config.messages.every((message) =>
          message && ["pc", "cc"].includes(message.type) && isMidiValue(message.number) &&
          (message.type !== "cc" || isMidiValue(message.value))
        )) throw new Error("Invalid MIDI message list.");
        messages = config.messages.map((message) => message.type === "pc"
          ? { type: "pc", number: message.number }
          : { type: "cc", number: message.number, value: message.value });
      } else {
        if ((config.program != null && !isMidiValue(config.program)) ||
            (config.cc != null && !isMidiValue(config.cc)) ||
            (config.ccValue != null && !isMidiValue(config.ccValue)) ||
            ((config.cc == null) !== (config.ccValue == null))) throw new Error("Invalid MIDI values.");
        messages = [];
        if (config.program != null) messages.push({ type: "pc", number: config.program });
        if (config.cc != null) messages.push({ type: "cc", number: config.cc, value: config.ccValue });
      }
      return { tempoMode, messages };
    }

    function loadState() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        return raw ? normalizeSavedData(JSON.parse(raw)) : { version: 2, songs: [], stageMode: true };
      } catch (err) {
        console.error("Failed to load saved state:", err);
        document.getElementById("mainContent").textContent = `Unable to load saved data: ${err.message}. Your saved data has not been changed.`;
        throw err;
      }
    }

    function saveState() {
      try {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({ version: 2, songs: state.songs, stageMode: true, midiChannel: state.midiChannel || 1, callSheetFontSize: state.callSheetFontSize || 16 })
        );
        return true;
      } catch (err) {
        console.error("Failed to save state:", err);
        showToast("Could not save changes. Keep this page open and try again.");
        return false;
      }
    }

    function showToast(message) {
      const banner = document.getElementById("toastBanner");
      const text = document.getElementById("toastText");
      text.textContent = message;
      banner.classList.remove("hidden");
      clearTimeout(showToast._timer);
      showToast._timer = setTimeout(() => {
        banner.classList.add("hidden");
      }, 2400);
    }

    function toggleDataPanel() {
      document.getElementById("dataPanel").classList.toggle("hidden");
      renderTrackerHeader();
    }

    function exportData() {
      try {
        const data = JSON.stringify({
          version: 2,
          songs: state.songs,
          stageMode: true,
          midiChannel: state.midiChannel || 1,
          callSheetFontSize: state.callSheetFontSize || 16
        }, null, 2);
        const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = "carols-backup.json";
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
        document.getElementById("dataStatus").textContent = "Backup download started. Keep the file somewhere safe.";
      } catch (error) {
        console.error("Backup export failed:", error);
        document.getElementById("dataStatus").textContent = `Export failed: ${error.message}`;
      }
    }

    async function prepareImport(input) {
      pendingImport = null;
      const confirmButton = document.getElementById("confirmImportBtn");
      const status = document.getElementById("dataStatus");
      confirmButton.classList.add("hidden");
      const file = input.files[0];
      if (!file) return;
      try {
        if (file.size > 10 * 1024 * 1024) throw new Error("Backup exceeds 10 MB.");
        const raw = await file.text();
        const data = JSON.parse(raw);
        const normalized = normalizeSavedData(data);
        pendingImport = JSON.stringify(normalized);
        status.textContent = `Ready to import ${normalized.songs.length} songs from ${file.name}. This replaces saved data here.`;
        confirmButton.classList.remove("hidden");
      } catch (error) {
        console.error("Backup import failed:", error);
        status.textContent = `Cannot import: ${error.message}`;
      } finally {
        input.value = "";
      }
    }

    function importData() {
      if (pendingImport === null) return;
      try {
        localStorage.setItem(STORAGE_KEY, pendingImport);
        pendingImport = null;
        window.location.reload();
      } catch (error) {
        console.error("Backup restore failed:", error);
        document.getElementById("dataStatus").textContent = `Import failed: ${error.message}`;
      }
    }

    // =========================================================================
    // 3. CHORD TRANSPOSITION ENGINE
    // =========================================================================
    const SHARP_NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
    const FLAT_NOTES  = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

    function noteToIndex(note) {
      const map = {
        C: 0, "B#": 0,
        "C#": 1, Db: 1,
        D: 2,
        "D#": 3, Eb: 3,
        E: 4, Fb: 4,
        F: 5, "E#": 5,
        "F#": 6, Gb: 6,
        G: 7,
        "G#": 8, Ab: 8,
        A: 9,
        "A#": 10, Bb: 10,
        B: 11, Cb: 11
      };
      return map[note] ?? -1;
    }

    function transposeRoot(note, semitones, preferFlats = false) {
      const idx = noteToIndex(note);
      if (idx === -1) return note;
      const target = (((idx + semitones) % 12) + 12) % 12;
      return preferFlats ? FLAT_NOTES[target] : SHARP_NOTES[target];
    }

    function transposeChordToken(token, semitones, preferFlats = false) {
      if (!semitones) return token;
      // Preserve bracketed notes or N.C.
      if (token.startsWith("[") || token === "N.C.") return token;
      // Match leading note (e.g. F#, Bb, C) + remainder + optional /bassNote
      const match = token.match(/^([A-G][#b]?)((?:(?:maj|min|dim|aug|sus|add|m|M)|[0-9#b+-]|\([0-9#b,+ -]+\))*)(?:\/([A-G][#b]?))?$/);
      if (!match) return token;
      const [, root, qual, bass] = match;
      const newRoot = transposeRoot(root, semitones, preferFlats);
      const newBass = bass ? "/" + transposeRoot(bass, semitones, preferFlats) : "";
      return `${newRoot}${qual}${newBass}`;
    }

    function transposeProgressionString(line, semitones, preferFlats = false) {
      if (!semitones) return line;
      // Split by whitespace while keeping punctuation like | or :|| intact
      return line
        .split(/(\[[^\]]*\]|\s+|[|:]+)/)
        .map((part) => {
          if (/^\s+$/.test(part)) return part;
          if (/^[|:]+$/.test(part) || part.startsWith("(")) return part;
          return transposeChordToken(part, semitones, preferFlats);
        })
        .join("");
    }

    // =========================================================================
    // 4. TRACKER TABLE & CALL SHEET RENDERERS
    // =========================================================================
    const headerIcons = {
      setlist: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
      callSheets: '<path d="M9 18V5l12-2v13M9 9l12-2"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
      edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/>',
      fontSize: '<path d="m3 19 6-14 6 14M5 14h8M17 10h6M20 10v9"/>',
      midi: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 6v7m5-7v7m5-7v7M3 13h18"/>',
      data: '<path d="M4 4h16v16H4zM8 4v5h8V4M8 20v-7h8v7"/>',
      cues: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
      click: '<path d="M5 21h14L15 3H9L5 21ZM12 14l5-6M9 17h6"/>',
      refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.5 9a7 7 0 0 1 11.6-2L20 12M4 12l2.9 5a7 7 0 0 0 11.6-2"/>',
      settings: '<circle cx="12" cy="12" r="3"/><path d="m10 2-.5 2.5-2 .8-2.1-1.4-2.5 2.5 1.4 2.1-.8 2L1 11v3l2.5.5.8 2-1.4 2.1 2.5 2.5 2.1-1.4 2 .8L10 23h4l.5-2.5 2-.8 2.1 1.4 2.5-2.5-1.4-2.1.8-2L23 14v-3l-2.5-.5-.8-2 1.4-2.1-2.5-2.5-2.1 1.4-2-.8L14 2z"/>',
      previous: '<path d="m15 18-6-6 6-6"/>',
      next: '<path d="m9 18 6-6-6-6"/>'
    };

    function headerIcon(name) {
      return `<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${headerIcons[name]}</svg>`;
    }

    function buildSharedHeaderBar(mode, song) {
      const isCallSheet = mode === "callSheets";
      const safeSong = song || state.songs.find((s) => s.id === selectedCallSheetId) || state.songs[0];
      const cuesText = `Cues: ${showPhraseCues ? "ON" : "OFF"}`;
      const btnBaseClass =
        "inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border surface-subtle px-2.5 py-1.5 text-base font-bold transition";
      const menuItemClass = "flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold hover:bg-sky-500/10";
      const settingsId = isCallSheet ? "callSheetSettings" : "trackerSettings";
      const settingsMenu = `
        <div class="relative">
          <button id="${settingsId}Btn" type="button" onclick="event.stopPropagation(); toggleHeaderSettings()"
            class="${btnBaseClass} hover:border-sky-500" title="Settings" aria-label="Settings"
            aria-expanded="${settingsMenuOpen}" aria-controls="${settingsId}Menu">
            ${headerIcon("settings")}
          </button>
          <div id="${settingsId}Menu" class="${settingsMenuOpen ? "" : "hidden "}absolute right-0 top-full z-40 mt-2 max-h-[60vh] w-64 max-w-[90vw] overflow-y-auto rounded-2xl border p-1.5 shadow-xl surface-card">
            ${isCallSheet ? `
              <button type="button" onclick="runHeaderSetting('fontSize')" class="${menuItemClass}" aria-expanded="${fontSizeDrawerOpen}">${headerIcon("fontSize")} Text size</button>
              <button type="button" onclick="runHeaderSetting('cues')" class="${menuItemClass}" aria-pressed="${showPhraseCues}">${headerIcon("cues")} ${escapeHtml(cuesText)}</button>
            ` : `
              <button type="button" onclick="runHeaderSetting('data')" class="${menuItemClass}" aria-expanded="${!document.getElementById("dataPanel").classList.contains("hidden")}">${headerIcon("data")} Backup and restore</button>
            `}
            ${isCallSheet ? `<button type="button" onclick="runHeaderSetting('click')" class="${menuItemClass}" aria-expanded="${!document.getElementById("metronomeDrawer").classList.contains("hidden")}">${headerIcon("click")} Metronome</button>` : ""}
            ${isCallSheet ? "" : `<button type="button" onclick="window.location.reload()" class="${menuItemClass}">${headerIcon("refresh")} Refresh app</button>`}
          </div>
        </div>`;

      const titleHtml = isCallSheet
        ? `<h2 id="callSheetSongTitle" class="min-w-0 truncate text-center text-base font-extrabold tracking-tight sm:text-lg">${escapeHtml(safeSong.title)}</h2>`
        : `<h1 class="min-w-0 truncate text-center text-base font-extrabold tracking-tight sm:text-lg">Setlist</h1>`;
      const viewButton = isCallSheet
        ? `
          <button
            id="callSheetBackToSetlistBtn"
            type="button"
            onclick="songPickerOpen = false; switchTab('tracker');"
            class="${btnBaseClass} shrink-0 text-muted-custom hover:border-sky-500 hover:text-current"
            title="Back to Setlist"
            aria-label="Back to setlist"
          >
            ${headerIcon("setlist")}
          </button>
        `
        : `
          <button
            id="tabCallSheetsBtn"
            type="button"
            onclick="switchTab('callSheets');"
            class="${btnBaseClass} shrink-0 text-muted-custom hover:border-sky-500 hover:text-current"
            title="Open Call Sheets"
            aria-label="Open call sheets"
          >
            ${headerIcon("callSheets")}
          </button>
        `;

      const navigationHtml = isCallSheet
        ? `
          <div class="relative flex w-full items-center gap-2">
            <button
              id="songPickerBtn"
              type="button"
              aria-haspopup="listbox"
              aria-expanded="${songPickerOpen}"
              aria-controls="songPickerMenu"
              onclick="event.stopPropagation(); toggleSongPicker()"
              class="${btnBaseClass} song-picker-button gap-1 hover:border-sky-500"
              title="Choose song from setlist"
            >
              <span id="songPickerIndex" class="font-mono-chord text-sky-600 dark:text-sky-400">#${state.songs.indexOf(safeSong) + 1}</span>
              <span>▾</span>
            </button>
            <button
              id="prevSongBtn"
              type="button"
              onclick="stepCallSheetSong(-1)"
              class="${btnBaseClass} call-sheet-nav-button hover:border-sky-500"
              title="Previous song"
              aria-label="Previous song"
            >
              ${headerIcon("previous")}
            </button>
            <button
              id="nextSongBtn"
              type="button"
              onclick="stepCallSheetSong(1)"
              class="${btnBaseClass} call-sheet-nav-button hover:border-sky-500"
              title="Next song"
              aria-label="Next song"
            >
              ${headerIcon("next")}
            </button>
            <div
              id="songPickerMenu"
              role="listbox"
              aria-label="Select song"
              class="${songPickerOpen ? "" : "hidden "}absolute left-0 top-full z-40 mt-2 max-h-80 w-72 max-w-[90vw] overflow-y-auto rounded-2xl border p-1.5 shadow-xl surface-card"
            >
              ${state.songs
                .map((s) => {
                  const isSelected = s.id === safeSong.id;
                  return `
                    <button
                      type="button"
                      role="option"
                      aria-selected="${isSelected}"
                      onclick="selectCallSheetSong(${s.id})"
                      class="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm transition ${
                        isSelected
                          ? "bg-sky-600 font-bold text-white"
                          : "font-semibold hover:bg-sky-500/10"
                      }"
                    >
                      <span class="truncate">
                        <span class="font-mono-chord opacity-80">#${state.songs.indexOf(s) + 1}</span> · ${escapeHtml(s.title)}
                      </span>
                      <span class="shrink-0 rounded-md px-1.5 py-0.5 font-mono-chord text-xs ${
                        isSelected ? "bg-white/20 text-white" : "surface-subtle text-muted-custom"
                      }">
                        ${escapeHtml(s.key)}
                      </span>
                    </button>
                  `;
                })
                .join("")}
            </div>
          </div>
        `
        : "";

      return `
        <div class="flex flex-col gap-2">
          <div class="header-title-row${isCallSheet ? " has-midi" : ""}">
            <div aria-hidden="true"></div>
            ${titleHtml}
            <div class="flex items-center justify-end gap-2">
              ${isCallSheet ? `<button id="callSheetMidiBtn" type="button" onclick="toggleMidiDrawer()"
                class="${btnBaseClass} ${isMidiConnected() ? "midi-connected" : "midi-disconnected"}"
                title="MIDI: ${isMidiConnected() ? "connected" : "disconnected"}" aria-label="MIDI settings: ${isMidiConnected() ? "connected" : "disconnected"}"
                aria-controls="midiDrawer" aria-expanded="${midiDrawerOpen}">${headerIcon("midi")}</button>` : ""}
              ${settingsMenu}
              ${viewButton}
            </div>
          </div>
          ${navigationHtml}
        </div>
      `;
    }

    function renderTrackerHeader() {
      const slot = document.getElementById("trackerHeaderSlot");
      if (slot) {
        slot.innerHTML = buildSharedHeaderBar("tracker");
      }
      document.getElementById("midiChannel").value = state.midiChannel || 1;
    }

    function renderActiveHeader() {
      if (activeTab === "callSheets") {
        const song = state.songs.find((item) => item.id === selectedCallSheetId);
        if (song) document.getElementById("callSheetHeaderSlot").innerHTML = buildSharedHeaderBar("callSheets", song);
      } else {
        renderTrackerHeader();
      }
    }

    function toggleHeaderSettings() {
      settingsMenuOpen = !settingsMenuOpen;
      songPickerOpen = false;
      renderActiveHeader();
      document.getElementById(activeTab === "callSheets" ? "callSheetSettingsBtn" : "trackerSettingsBtn").focus();
    }

    function toggleSongPicker() {
      songPickerOpen = !songPickerOpen;
      settingsMenuOpen = false;
      renderActiveHeader();
      document.getElementById("songPickerBtn").focus();
    }

    function runHeaderSetting(setting) {
      settingsMenuOpen = false;
      if (setting === "fontSize") fontSizeDrawerOpen = !fontSizeDrawerOpen;
      else if (setting === "cues") showPhraseCues = !showPhraseCues;
      else if (setting === "data") toggleDataPanel();
      else if (setting === "click") toggleMetronomeDrawer();

      if (activeTab === "callSheets") {
        if (setting === "cues") renderCallSheetView();
        else {
          document.getElementById("midiDrawer").classList.toggle("hidden", !midiDrawerOpen);
          document.getElementById("fontSizeDrawer").classList.toggle("hidden", !fontSizeDrawerOpen);
          renderActiveHeader();
        }
      } else {
        renderActiveHeader();
      }
      document.getElementById(activeTab === "callSheets" ? "callSheetSettingsBtn" : "trackerSettingsBtn").focus();
    }

    function toggleMidiDrawer() {
      midiDrawerOpen = !midiDrawerOpen;
      settingsMenuOpen = false;
      songPickerOpen = false;
      document.getElementById("midiDrawer").classList.toggle("hidden", !midiDrawerOpen);
      renderActiveHeader();
      document.getElementById("callSheetMidiBtn").focus();
    }

    function closeConfigPanel(id) {
      if (id === "midiDrawer") midiDrawerOpen = false;
      if (id === "fontSizeDrawer") fontSizeDrawerOpen = false;
      document.getElementById(id).classList.add("hidden");
      renderActiveHeader();
      const buttonId = id === "midiDrawer" ? "callSheetMidiBtn"
        : activeTab === "callSheets" ? "callSheetSettingsBtn" : "trackerSettingsBtn";
      document.getElementById(buttonId)?.focus();
    }

    function escapeHtml(value) {
      return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    }

    function getStatusBadgeClasses(status) {
      switch (status) {
        case "Service-Ready":
          return "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300";
        case "Shaping Up":
          return "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300";
        default:
          return "border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-300";
      }
    }

    function getSortedFilteredSongs() {
      const priorityRank = {
        "Rough Edges": 0,
        "Shaping Up": 1,
        "Service-Ready": 2
      };

      return [...state.songs].sort((a, b) => {
        if (activeSort === "status") {
          const pDiff = (priorityRank[a.status] ?? 9) - (priorityRank[b.status] ?? 9);
          return pDiff !== 0 ? pDiff : state.songs.indexOf(a) - state.songs.indexOf(b);
        }
        return state.songs.indexOf(a) - state.songs.indexOf(b);
      });
    }

    function updateSortHeaderIndicators() {
      const orderInd = document.getElementById("sortOrderIndicator");
      const statusInd = document.getElementById("sortStatusIndicator");
      const orderBtn = document.getElementById("sortOrderHeaderBtn");
      const statusBtn = document.getElementById("sortStatusHeaderBtn");

      if (orderInd) {
        orderInd.textContent = activeSort === "order" ? "▾" : "";
      }
      if (statusInd) {
        statusInd.textContent = activeSort === "status" ? "▾" : "";
      }
      if (orderBtn) {
        orderBtn.classList.toggle("text-sky-400", activeSort === "order");
      }
      if (statusBtn) {
        statusBtn.classList.toggle("text-sky-400", activeSort === "status");
      }
    }

    function toggleHeaderSort(column) {
      activeSort = column === "status" ? "status" : "order";
      renderTrackerTable();
    }

    function renderReadinessSummary() {
      // Optional readiness counters if present in DOM
      const readyCountEl = document.getElementById("readyCount");
      const shapingCountEl = document.getElementById("shapingCount");
      const roughCountEl = document.getElementById("roughCount");
      if (readyCountEl) {
        readyCountEl.textContent = state.songs.filter((s) => s.status === "Service-Ready").length;
      }
      if (shapingCountEl) {
        shapingCountEl.textContent = state.songs.filter((s) => s.status === "Shaping Up").length;
      }
      if (roughCountEl) {
        roughCountEl.textContent = state.songs.filter((s) => s.status === "Rough Edges").length;
      }
    }

    function editSong(id = null) {
      editingSongId = id;
      const song = id === null ? null : state.songs.find((item) => item.id === id);
      document.getElementById("songEditorTitle").textContent = song ? "Edit song" : "Add song";
      document.getElementById("requestDeleteSongBtn").classList.toggle("hidden", !song);
      document.getElementById("songTitle").value = song?.title ?? "";
      document.getElementById("songSubtitle").value = song?.subtitle ?? "";
      document.getElementById("songRig").value = song?.rigNote ?? "";
      document.getElementById("songMeter").value = song?.meter ?? "4/4";
      cancelDeleteSong();
      document.getElementById("songEditor").classList.remove("hidden");
      document.getElementById("songEditor").scrollIntoView({ block: "nearest" });
      document.getElementById("songTitle").focus();
    }

    function closeSongEditor() {
      editingSongId = null;
      document.getElementById("songEditor").classList.add("hidden");
    }

    function saveSong(event) {
      event.preventDefault();
      const title = document.getElementById("songTitle").value.trim();
      const meter = document.getElementById("songMeter").value.trim();
      if (!title || !meter) {
        showToast("Enter a song title and meter.");
        return;
      }
      const fields = {
        title,
        subtitle: document.getElementById("songSubtitle").value.trim(),
        rigNote: document.getElementById("songRig").value.trim(),
        meter
      };
      const previousSongs = state.songs;
      if (editingSongId === null) {
        const id = Math.max(0, ...state.songs.map((song) => song.id)) + 1;
        state.songs = [...state.songs, {
          id, ...fields, key: "C", bpm: 100, status: "Rough Edges",
          notes: "", midi: null, sections: []
        }];
      } else {
        state.songs = state.songs.map((song) =>
          song.id === editingSongId ? { ...song, ...fields } : song
        );
      }
      if (!saveState()) {
        state.songs = previousSongs;
        return;
      }
      if (selectedCallSheetId === null) selectedCallSheetId = state.songs[0].id;
      closeSongEditor();
      renderTrackerTable();
      renderCallSheetView();
      showToast("Song saved.");
    }

    function requestDeleteSong(id) {
      const song = state.songs.find((item) => item.id === id);
      deletingSongId = id;
      closeSongEditor();
      document.getElementById("deleteSongMessage").textContent = `Delete "${song.title}" and its call sheet and MIDI settings?`;
      document.getElementById("deleteSongPanel").classList.remove("hidden");
      document.getElementById("deleteSongPanel").scrollIntoView({ block: "nearest" });
    }

    function cancelDeleteSong() {
      deletingSongId = null;
      document.getElementById("deleteSongPanel").classList.add("hidden");
    }

    function toggleSongReordering() {
      reorderingSongs = !reorderingSongs;
      if (reorderingSongs) activeSort = "order";
      renderTrackerTable();
      document.getElementById("reorderSongsBtn").focus();
    }

    function moveSongTo(from, to, restoreFocus = false) {
      if (from === to || from < 0 || to < 0 || from >= state.songs.length || to >= state.songs.length) return;
      const previousSongs = state.songs;
      state.songs = [...previousSongs];
      const [song] = state.songs.splice(from, 1);
      state.songs.splice(to, 0, song);
      if (!saveState()) {
        state.songs = previousSongs;
        renderTrackerTable();
        if (restoreFocus) document.getElementById(`songPosition-${song.id}`)?.focus();
        return;
      }
      renderTrackerTable();
      renderCallSheetView();
      if (restoreFocus) document.getElementById(`songPosition-${song.id}`)?.focus();
      showToast(`${song.title} moved to #${to + 1}.`);
    }

    function deleteSong() {
      if (deletingSongId === null) return;
      const previousSongs = state.songs;
      state.songs = state.songs.filter((song) => song.id !== deletingSongId);
      if (!saveState()) {
        state.songs = previousSongs;
        return;
      }
      if (midiClockSongId === deletingSongId) stopMidiClock();
      if (selectedCallSheetId === deletingSongId) {
        selectedCallSheetId = state.songs[0]?.id ?? null;
        editingCallSheetSection = null;
        midiFormSongId = null;
      }
      cancelDeleteSong();
      renderTrackerTable();
      renderCallSheetView();
      showToast("Song deleted.");
    }

    function updateSongKey(id, key) {
      const song = state.songs.find((s) => s.id === id);
      const previousKey = song.key;
      const previousSections = song.sections;
      const semitones = noteToIndex(key.replace(/m$/, "")) - noteToIndex(previousKey.replace(/m$/, ""));
      const preferFlats = key.includes("b") || ["F", "Dm", "Gm", "Cm", "Fm"].includes(key);
      song.sections = song.sections.map((section) => ({
        ...section,
        chords: transposeProgressionString(section.chords, semitones, preferFlats)
      }));
      song.key = key;
      const saved = saveState();
      if (!saved) {
        song.key = previousKey;
        song.sections = previousSections;
      }
      renderTrackerTable();
      renderCallSheetView();
      if (saved) showToast(semitones
        ? `Key changed to ${key}; call sheet transposed and saved.`
        : `Key changed to ${key} and saved.`);
    }

    function updateSongBpm(id, input) {
      const song = state.songs.find((s) => s.id === id);
      if (!input.reportValidity() || input.value === "") {
        input.value = song.bpm;
        showToast("Enter a whole BPM from 1 to 511.");
        return;
      }
      const previous = song.bpm;
      song.bpm = Number(input.value);
      if (!saveState()) {
        song.bpm = previous;
        input.value = previous;
        return;
      }
      const selectedSong = state.songs.find((s) => s.id === selectedCallSheetId);
      if (selectedSong) document.getElementById("midiBpm").value = selectedSong.bpm;
      renderTrackerTable();
      sendSongMidi(song, true);
    }

    function updateSongStatus(id, newStatus) {
      const target = state.songs.find((s) => s.id === id);
      if (!target) return;
      target.status = newStatus;
      const saved = saveState();
      renderTrackerTable();
      if (saved) showToast(`#${state.songs.indexOf(target) + 1} marked as ${newStatus}`);
    }

    function updateSongNotes(id, newNotes) {
      const target = state.songs.find((s) => s.id === id);
      if (!target) return;
      target.notes = newNotes;
      if (saveState()) showToast(`Saved guitar notes for #${state.songs.indexOf(target) + 1}`);
    }

    function renderTrackerTable() {
      renderReadinessSummary();
      updateSortHeaderIndicators();
      const reorderButton = document.getElementById("reorderSongsBtn");
      reorderButton.textContent = reorderingSongs ? "Done reordering" : "Reorder songs";
      reorderButton.setAttribute("aria-pressed", String(reorderingSongs));
      reorderButton.disabled = state.songs.length < 2 && !reorderingSongs;
      document.getElementById("songReorderPanel").classList.toggle("hidden", !reorderingSongs);
      document.getElementById("trackerTablePanel").classList.toggle("hidden", reorderingSongs);
      document.getElementById("songReorderList").innerHTML = reorderingSongs ? state.songs.map((song, index) => `
        <div data-reorder-index="${index}" class="flex items-center gap-2 rounded-xl border p-2 surface-subtle">
          <button type="button" onpointerdown="startReorderDrag(event, ${index}, 'songReorderList', moveSongTo)"
            aria-label="Drag ${escapeHtml(song.title)} to reorder" title="Drag to reorder"
            class="section-drag-handle min-h-[44px] min-w-[44px] rounded-lg text-xl text-muted-custom">☰</button>
          <span class="min-w-0 flex-1 break-words font-semibold">#${index + 1} ${escapeHtml(song.title)}</span>
          <label class="text-sm text-muted-custom">Position
            <select id="songPosition-${song.id}" aria-label="Position for ${escapeHtml(song.title)}"
              onchange="moveSongTo(${index}, Number(this.value), true)"
              class="min-h-[44px] rounded-lg border px-2 surface-card">
              ${state.songs.map((_, position) => `<option value="${position}" ${position === index ? "selected" : ""}>${position + 1}</option>`).join("")}
            </select>
          </label>
        </div>
      `).join("") : "";
      const tbody = document.getElementById("trackerTableBody");
      const rows = getSortedFilteredSongs();

      if (rows.length === 0) {
        tbody.innerHTML = `
          <tr>
            <td colspan="7" class="px-6 py-10 text-center text-sm text-muted-custom">
              No songs yet. Add a song to get started.
            </td>
          </tr>
        `;
        return;
      }

      tbody.innerHTML = rows
        .map((song) => {
          return `
            <tr class="align-top transition hover:bg-sky-500/[0.03]">
              <td class="call-sheet-column sticky left-0 z-10 text-center surface-card">
                <button type="button" onclick="openCallSheetForSong(${song.id})"
                  aria-label="Open call sheet for ${escapeHtml(song.title)}" title="Open call sheet"
                  class="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-sky-400 hover:bg-sky-500/20">
                  ${headerIcon("callSheets")}
                </button>
                <button type="button" onclick="editSong(${song.id})"
                  aria-label="Edit ${escapeHtml(song.title)}" title="Edit song"
                  class="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-muted-custom hover:bg-sky-500/20 hover:text-sky-400">
                  ${headerIcon("edit")}
                </button>
              </td>

              <!-- Setlist order -->
              <td class="order-column sticky z-10 border-r px-2 py-1 text-center surface-card" style="border-color: var(--border-subtle);">
                <span class="font-mono-chord text-sm font-extrabold">#${state.songs.indexOf(song) + 1}</span>
              </td>

              <!-- Song & Arrangement -->
              <td class="song-column px-4 py-3.5">
                <div class="font-bold leading-snug">${escapeHtml(song.title)}</div>
                <div class="mt-0.5 text-xs text-muted-custom">${escapeHtml(song.subtitle)}</div>
              </td>

              <!-- Key & Rig -->
              <td class="px-3 py-3.5">
                <label class="inline-flex items-center gap-2 text-sm font-bold">
                  Key
                  <select
                    aria-label="Key for ${escapeHtml(song.title)}"
                    onchange="updateSongKey(${song.id}, this.value)"
                    class="min-h-[44px] rounded-lg border px-2.5 py-1 font-mono-chord text-base font-bold surface-subtle"
                  >
                    ${["", "m"].map((suffix) => `
                      <optgroup label="${suffix ? "Minor" : "Major"}">
                        ${["C", "C#", "Db", "D", "D#", "Eb", "E", "F", "F#", "Gb", "G", "G#", "Ab", "A", "A#", "Bb", "B"].map((note) => {
                          const key = note + suffix;
                          return `<option value="${key}" ${song.key === key ? "selected" : ""}>${key}</option>`;
                        }).join("")}
                      </optgroup>
                    `).join("")}
                  </select>
                </label>
                <div class="mt-1.5 max-w-[180px] text-xs text-muted-custom">
                  ${escapeHtml(song.rigNote)}
                </div>
              </td>

              <!-- Tempo / Meter -->
              <td class="px-3 py-3.5 whitespace-nowrap">
                <label class="inline-flex items-center gap-1 font-mono-chord text-sm font-bold">
                  <input type="number" min="1" max="511" required value="${song.bpm}"
                    aria-label="BPM for ${escapeHtml(song.title)}"
                    onchange="updateSongBpm(${song.id}, this)"
                    class="min-h-[44px] w-20 rounded-lg border px-2 text-base surface-subtle" /> BPM
                </label>
                ${song.secondaryBpm ? `<div class="text-xs text-muted-custom">Alternate: ${song.secondaryBpm} BPM</div>` : ""}
                <div class="mt-0.5 text-xs text-muted-custom">${escapeHtml(song.meter)}</div>
              </td>

              <!-- Status Selector -->
              <td class="px-3 py-3.5 whitespace-nowrap">
                <select
                  aria-label="Status for ${escapeHtml(song.title)}"
                  onchange="updateSongStatus(${song.id}, this.value)"
                  class="rounded-xl border px-2.5 py-1.5 text-xs font-bold cursor-pointer ${getStatusBadgeClasses(song.status)}"
                >
                  <option value="Rough Edges" ${song.status === "Rough Edges" ? "selected" : ""}>Rough Edges</option>
                  <option value="Shaping Up" ${song.status === "Shaping Up" ? "selected" : ""}>Shaping Up</option>
                  <option value="Service-Ready" ${song.status === "Service-Ready" ? "selected" : ""}>Service-Ready</option>
                </select>
              </td>

              <!-- Editable Guitar Notes -->
              <td class="px-4 py-3.5 w-72">
                <textarea
                  rows="3"
                  aria-label="Guitar notes for ${escapeHtml(song.title)}"
                  onchange="updateSongNotes(${song.id}, this.value)"
                  class="h-24 w-full resize-none rounded-xl border px-3 py-2 text-xs leading-relaxed surface-subtle focus:border-sky-500 focus:outline-none"
                >${escapeHtml(song.notes)}</textarea>
              </td>
            </tr>
          `;
        })
        .join("");
    }

    // Split a transposed chord line by '|' bars while preserving repeat markers & prose notes
    function renderBarBlocksHtml(transposedLine) {
      const trimmed = String(transposedLine || "").trim();
      if (!trimmed) return "";

      // If a section is a descriptive prose note with no bar pipes, render cleanly
      if (!trimmed.includes("|")) {
        return `<div class="bar-note-text text-muted-custom">${escapeHtml(trimmed)}</div>`;
      }

      const rawBars = trimmed.split("|");
      let barIndex = 0;

      const items = rawBars
        .map((chunk) => chunk.trim())
        .filter((chunk) => chunk.length > 0)
        .map((chunk) => {
          let prefixMarker = "";
          let suffixMarker = "";
          let content = chunk;

          // Pull leading repeat start (e.g. "||:" or ":") if present
          const leadingRepeat = content.match(/^(\|\|:|:)\s*(.*)$/);
          if (leadingRepeat) {
            prefixMarker = leadingRepeat[1];
            content = leadingRepeat[2].trim();
          }

          // Pull trailing repeat end (e.g. ":||" or ":") if present
          const trailingRepeat = content.match(/^(.*?)\s*([:]*\|\||:)$/);
          if (trailingRepeat && trailingRepeat[1].trim().length > 0) {
            content = trailingRepeat[1].trim();
            suffixMarker = trailingRepeat[2];
          }

          const parts = [];
          if (prefixMarker) {
            parts.push(`<span class="bar-marker text-sky-600 dark:text-sky-400">${escapeHtml(prefixMarker)}</span>`);
          }
          if (content) {
            const shadeClass = barIndex % 2 === 0 ? "bar-cell-even" : "bar-cell-odd";
            barIndex += 1;
            parts.push(`<span class="bar-cell ${shadeClass}">${escapeHtml(content)}</span>`);
          }
          if (suffixMarker) {
            parts.push(`<span class="bar-marker text-sky-600 dark:text-sky-400">${escapeHtml(suffixMarker)}</span>`);
          }

          return `<span class="inline-flex items-center gap-1">${parts.join("")}</span>`;
        })
        .filter((item) => item.length > 0);

      if (items.length === 0) {
        return `<div class="bar-note-text text-muted-custom">${escapeHtml(trimmed)}</div>`;
      }

      return `<div class="bar-grid font-mono-chord text-base font-bold">${items.join("")}</div>`;
    }

    function editCallSheetSection(sectionIndex) {
      editingCallSheetSection = `${selectedCallSheetId}:${sectionIndex}`;
      renderCallSheetView();
      document.getElementById("sectionChordsEditor").focus();
    }

    function updateCallSheetSection(songId, sectionIndex, field, value) {
      const song = state.songs.find((s) => s.id === songId);
      song.sections[sectionIndex][field] = value;
      const saved = saveState();
      document.getElementById("sectionSaveStatus").textContent = saved
        ? "Saved on this device."
        : "Not saved. Keep this page open and try editing again.";
    }

    function finishEditingCallSheetSection() {
      if (!saveState()) return;
      editingCallSheetSection = null;
      renderCallSheetView();
    }

    function applyCallSheetFontSize() {
      const size = state.callSheetFontSize || 16;
      document.getElementById("callSheetContainer").style.setProperty("--call-sheet-font-size", `${size}px`);
      document.getElementById("callSheetFontSize").value = size;
      document.getElementById("fontSizeReadout").textContent = `${size}px`;
    }

    function setCallSheetFontSize(size) {
      state.callSheetFontSize = Math.min(28, Math.max(14, size));
      applyCallSheetFontSize();
      saveState();
    }

    function setMidiStatus(message) {
      document.querySelectorAll(".midi-status").forEach((status) => {
        status.textContent = message;
      });
    }

    function loadMidiDevice() {
      try {
        const device = JSON.parse(localStorage.getItem(MIDI_DEVICE_KEY) || "null");
        if (device === null) return null;
        if (typeof device.id !== "string" || typeof device.name !== "string" ||
            typeof device.manufacturer !== "string") throw new Error("Invalid MIDI device preference.");
        return device;
      } catch (error) {
        console.error("Could not load MIDI device preference:", error);
        return null;
      }
    }

    function isMidiConnected() {
      const output = midiAccess?.outputs.get(midiOutputId);
      return output?.state === "connected" && output.connection === "open";
    }

    function updateMidiIndicator() {
      const button = document.getElementById("callSheetMidiBtn");
      if (!button) return;
      const connected = isMidiConnected();
      button.classList.toggle("midi-connected", connected);
      button.classList.toggle("midi-disconnected", !connected);
      button.title = `MIDI: ${connected ? "connected" : "disconnected"}`;
      button.setAttribute("aria-label", `MIDI settings: ${connected ? "connected" : "disconnected"}`);
    }

    function saveMidiChannel(input) {
      if (!input.reportValidity() || input.value === "") {
        input.value = state.midiChannel || 1;
        setMidiStatus("Enter a MIDI channel from 1 to 16.");
        return;
      }
      const previous = state.midiChannel;
      state.midiChannel = Number(input.value);
      if (!saveState()) {
        state.midiChannel = previous;
        input.value = previous || 1;
        setMidiStatus("MIDI channel not saved.");
      } else {
        setMidiStatus(`MIDI channel ${state.midiChannel} saved.`);
      }
    }

    function refreshMidiOutputs() {
      const select = document.getElementById("midiOutput");
      select.replaceChildren(new Option("Select output", ""));
      for (const output of midiAccess.outputs.values()) {
        if (output.state === "connected") {
          select.add(new Option(output.name || "Unnamed MIDI output", output.id));
        }
      }
      select.value = midiOutputId;
      if (!isMidiConnected()) stopMidiClock();
      updateMidiIndicator();
      if (!isMidiConnected() && rememberedMidiDevice) {
        setMidiStatus("MIDI disconnected. Waiting for the saved output.");
        void reconnectMidiOutput();
      }
    }

    async function reconnectMidiOutput() {
      if (!midiAccess || !rememberedMidiDevice || midiOpening === rememberedMidiDevice || isMidiConnected()) return;
      clearTimeout(midiRetryTimer);
      const device = rememberedMidiDevice;
      const outputs = [...midiAccess.outputs.values()].filter((output) => output.state === "connected");
      let output = outputs.find((port) => port.id === device.id);
      if (!output && device.name) {
        const matches = outputs.filter((port) => port.name === device.name && (port.manufacturer || "") === device.manufacturer);
        if (matches.length === 1) output = matches[0];
      }
      if (output) {
        midiOpening = device;
        try {
          await output.open();
          if (rememberedMidiDevice === device) {
            midiOutputId = output.id;
            document.getElementById("midiOutput").value = output.id;
            setMidiStatus(`Connected: ${output.name || "MIDI output"}.`);
          }
        } catch (error) {
          console.error("MIDI output connection failed:", error);
          setMidiStatus(`MIDI unavailable; retrying: ${error.message}`);
        } finally {
          if (midiOpening === device) midiOpening = null;
        }
      }
      updateMidiIndicator();
      if (!isMidiConnected() && rememberedMidiDevice === device) {
        midiRetryTimer = setTimeout(reconnectMidiOutput, 3000);
      }
    }

    async function connectMidi() {
      if (!navigator.requestMIDIAccess) {
        setMidiStatus("Web MIDI is unavailable in this browser. Open the site in MIDIWeb with MIDI access enabled.");
        return;
      }
      try {
        if (!midiAccessRequest) midiAccessRequest = navigator.requestMIDIAccess();
        midiAccess = await midiAccessRequest;
        midiAccess.onstatechange = refreshMidiOutputs;
        refreshMidiOutputs();
        await reconnectMidiOutput();
        if (!rememberedMidiDevice) setMidiStatus("Select an output. Pair BLE devices in MIDIWeb/iPadOS.");
      } catch (error) {
        midiAccessRequest = null;
        console.error("MIDI access failed:", error);
        setMidiStatus(`MIDI access failed: ${error.message}`);
      }
    }

    async function restoreMidiConnection() {
      if (!rememberedMidiDevice || !navigator.requestMIDIAccess || !navigator.permissions?.query) return;
      try {
        const permission = await navigator.permissions.query({ name: "midi", sysex: false });
        if (permission.state === "granted") await connectMidi();
      } catch (error) {
        console.info("Automatic MIDI permission check unavailable; use Connect MIDI.", error);
      }
    }

    async function selectMidiOutput(id) {
      clearTimeout(midiRetryTimer);
      stopMidiClock();
      midiOutputId = id;
      const output = midiAccess?.outputs.get(id);
      rememberedMidiDevice = output ? {
        id: output.id, name: output.name || "", manufacturer: output.manufacturer || ""
      } : null;
      try {
        if (rememberedMidiDevice) localStorage.setItem(MIDI_DEVICE_KEY, JSON.stringify(rememberedMidiDevice));
        else localStorage.removeItem(MIDI_DEVICE_KEY);
      } catch (error) {
        console.error("Could not save MIDI device preference:", error);
        showToast("Could not remember the MIDI device on this browser.");
      }
      updateMidiIndicator();
      if (output) await reconnectMidiOutput();
      else setMidiStatus("Select a MIDI output.");
    }

    function updateMidiForm(song) {
      document.getElementById("midiBpm").value = song.bpm;
      const config = normalizeMidiConfig(song.midi);
      document.getElementById("midiTempoMode").value = config.tempoMode;
      document.getElementById("midiTempoHelp").textContent = config.tempoMode === "clock"
        ? "24 pulses/beat; no Start/Stop transport. Timing is browser-dependent. Keep app visible; Send now restarts."
        : "CC 5 = floor(BPM / 128), then CC 6 = BPM % 128.";
      document.getElementById("stopMidiClockBtn").classList.toggle("hidden", config.tempoMode !== "clock");
      document.getElementById("stopMidiClockBtn").disabled = midiClockOutput === null;
      document.getElementById("midiMessages").innerHTML = config.messages.map((message, index) => `
        <div class="midi-message-row">
          <label class="text-xs font-semibold">${message.type === "pc" ? "PC" : "CC"}
            <input type="number" min="0" max="127" required value="${message.number}"
              aria-label="${message.type.toUpperCase()} number for message ${index + 1}"
              onchange="editMidiMessage(${index}, 'number', this)"
              class="block w-20 rounded-lg border px-2 text-base surface-subtle" />
          </label>
          ${message.type === "cc" ? `<label class="text-xs font-semibold">Value
            <input type="number" min="0" max="127" required value="${message.value}"
              aria-label="CC value for message ${index + 1}" onchange="editMidiMessage(${index}, 'value', this)"
              class="block w-20 rounded-lg border px-2 text-base surface-subtle" />
          </label>` : ""}
          <button type="button" onclick="removeMidiMessage(${index})" aria-label="Remove message ${index + 1}"
            class="min-h-[44px] min-w-[44px] rounded-lg text-rose-400">&times;</button>
        </div>
      `).join("") || `<p class="text-sm text-muted-custom">No PC/CC messages.</p>`;
    }

    function saveMidiConfig(config, render = true) {
      const song = state.songs.find((s) => s.id === selectedCallSheetId);
      const previousMidi = song.midi;
      song.midi = config;
      const saved = saveState();
      if (!saved) {
        song.midi = previousMidi;
        setMidiStatus("MIDI settings not saved. Keep this page open and try again.");
      } else {
        setMidiStatus("MIDI saved.");
      }
      if (render) updateMidiForm(song);
      return saved;
    }

    function setMidiTempoMode(mode) {
      const song = state.songs.find((s) => s.id === selectedCallSheetId);
      const config = normalizeMidiConfig(song.midi);
      config.tempoMode = mode;
      if (saveMidiConfig(config)) sendSongMidi(song, true);
    }

    function addMidiMessage(type) {
      const song = state.songs.find((s) => s.id === selectedCallSheetId);
      const config = normalizeMidiConfig(song.midi);
      config.messages.push(type === "pc" ? { type, number: 0 } : { type, number: 0, value: 0 });
      if (saveMidiConfig(config)) {
        document.querySelector("#midiMessages .midi-message-row:last-child input").focus();
      }
    }

    function editMidiMessage(index, field, input) {
      const song = state.songs.find((s) => s.id === selectedCallSheetId);
      if (!input.reportValidity()) {
        setMidiStatus("Enter a whole MIDI value from 0 to 127.");
        input.value = normalizeMidiConfig(song.midi).messages[index][field];
        return;
      }
      const config = normalizeMidiConfig(song.midi);
      config.messages[index][field] = Number(input.value);
      if (!saveMidiConfig(config, false)) input.value = normalizeMidiConfig(song.midi).messages[index][field];
    }

    function removeMidiMessage(index) {
      const song = state.songs.find((s) => s.id === selectedCallSheetId);
      const config = normalizeMidiConfig(song.midi);
      config.messages.splice(index, 1);
      saveMidiConfig(config);
    }

    function sendCurrentSongMidi() {
      const song = state.songs.find((s) => s.id === selectedCallSheetId);
      sendSongMidi(song);
    }

    function sendSongMidi(song, tempoOnly = false) {
      const config = normalizeMidiConfig(song.midi);
      const output = midiAccess?.outputs.get(midiOutputId);
      if (!isMidiConnected()) {
        stopMidiClock();
        const message = `MIDI not sent for ${song.title}: connect and select an output.`;
        setMidiStatus(message);
        showToast(message);
        return;
      }
      try {
        const channel = (state.midiChannel || 1) - 1;
        if (config.tempoMode !== "clock" || midiClockOutput !== output || midiClockSongId !== song.id) stopMidiClock();
        if (!tempoOnly) {
          for (const message of config.messages) {
            output.send(message.type === "pc"
              ? [0xC0 | channel, message.number]
              : [0xB0 | channel, message.number, message.value]);
          }
        }
        if (config.tempoMode === "clock") startMidiClock(song, output);
        else {
          output.send([0xB0 | channel, 5, Math.floor(song.bpm / 128)]);
          output.send([0xB0 | channel, 6, song.bpm % 128]);
        }
        setMidiStatus(`MIDI sent for ${song.title} to ${output.name || "selected output"}.`);
      } catch (error) {
        stopMidiClock();
        console.error("MIDI send failed:", error);
        const message = `MIDI send failed for ${song.title}: ${error.message}`;
        setMidiStatus(message);
        showToast(message);
      }
    }

    function stopMidiClock() {
      clearTimeout(midiClockTimer);
      if (midiClockOutput && typeof midiClockOutput.clear === "function") {
        try {
          midiClockOutput.clear();
        } catch (error) {
          console.error("Could not clear queued MIDI clock:", error);
          setMidiStatus(`Could not clear MIDI clock: ${error.message}`);
        }
      }
      midiClockTimer = null;
      midiClockOutput = null;
      midiClockSongId = null;
      document.getElementById("stopMidiClockBtn").disabled = true;
    }

    function startMidiClock(song, output) {
      if (document.hidden) throw new Error("Keep the app visible to send MIDI Clock.");
      midiClockBpm = song.bpm;
      if (midiClockOutput === output && midiClockSongId === song.id) return;
      midiClockOutput = output;
      midiClockSongId = song.id;
      midiClockNextTick = performance.now();
      document.getElementById("stopMidiClockBtn").disabled = false;
      midiClockTimer = setTimeout(scheduleMidiClock, 0);
    }

    function scheduleMidiClock() {
      if (!midiClockOutput) return;
      try {
        if (!isMidiConnected() || midiAccess.outputs.get(midiOutputId) !== midiClockOutput) {
          throw new Error("MIDI output disconnected.");
        }
        const now = performance.now();
        const interval = 60000 / (midiClockBpm * 24);
        // Skip missed ticks rather than emitting a burst after a stalled page.
        if (midiClockNextTick < now - interval) midiClockNextTick = now;
        while (midiClockNextTick < now + 30) {
          midiClockOutput.send([0xF8], midiClockNextTick);
          midiClockNextTick += interval;
        }
        midiClockTimer = setTimeout(scheduleMidiClock, 10);
      } catch (error) {
        console.error("MIDI clock failed:", error);
        stopMidiClock();
        setMidiStatus(`MIDI clock stopped: ${error.message}`);
        showToast("MIDI clock stopped. Check the connection.");
      }
    }

    document.addEventListener("visibilitychange", () => {
      if (document.hidden && midiClockOutput) {
        stopMidiClock();
        setMidiStatus("Clock stopped while app hidden. Use Send now to restart.");
      }
    });
    window.addEventListener("pagehide", stopMidiClock);

    function addCallSheetSection() {
      const song = state.songs.find((s) => s.id === selectedCallSheetId);
      song.sections.push({ name: "New section", chords: "", timingHint: "", patch: "" });
      if (!saveState()) {
        song.sections.pop();
        return;
      }
      reorderingCallSheetSongId = null;
      editCallSheetSection(song.sections.length - 1);
      document.getElementById("sectionTitleEditor").focus();
    }

    function removeCallSheetSection(sectionIndex) {
      const song = state.songs.find((s) => s.id === selectedCallSheetId);
      const [removed] = song.sections.splice(sectionIndex, 1);
      if (!saveState()) {
        song.sections.splice(sectionIndex, 0, removed);
        return;
      }
      editingCallSheetSection = null;
      renderCallSheetView();
      showToast("Section removed.");
    }

    function toggleSectionReordering() {
      if (editingCallSheetSection !== null && !saveState()) return;
      editingCallSheetSection = null;
      reorderingCallSheetSongId = reorderingCallSheetSongId === selectedCallSheetId ? null : selectedCallSheetId;
      renderCallSheetView();
      document.getElementById("reorderSectionsBtn").focus();
    }

    function moveCallSheetSection(from, to, focusDirection = null) {
      const song = state.songs.find((s) => s.id === selectedCallSheetId);
      if (from === to || from < 0 || to < 0 || from >= song.sections.length || to >= song.sections.length) return;
      const previousSections = song.sections;
      song.sections = [...previousSections];
      const [section] = song.sections.splice(from, 1);
      song.sections.splice(to, 0, section);
      if (!saveState()) {
        song.sections = previousSections;
        return;
      }
      renderCallSheetView();
      if (focusDirection !== null) {
        const direction = to === 0 ? 1 : to === song.sections.length - 1 ? -1 : focusDirection;
        document.getElementById(`moveSection-${to}-${direction}`)?.focus();
      }
      showToast(`Section moved to #${to + 1}.`);
    }

    function startReorderDrag(event, from, listId, onDrop) {
      if (!event.isPrimary || event.button !== 0) return;
      const handle = event.currentTarget;
      const list = document.getElementById(listId);
      const rows = [...list.querySelectorAll("[data-reorder-index]")];
      const source = rows[from];
      let target = null;
      let moved = false;
      let pointerX = event.clientX;
      let pointerY = event.clientY;
      let scrollFrame = null;
      handle.setPointerCapture(event.pointerId);
      source.classList.add("section-dragging");

      function updateTarget() {
        const listRect = list.getBoundingClientRect();
        let next = null;
        if (pointerX >= listRect.left && pointerX <= listRect.right &&
            pointerY >= listRect.top && pointerY <= listRect.bottom) {
          next = rows.reduce((closest, row, index) => {
            const rect = row.getBoundingClientRect();
            const distance = Math.abs(pointerY - (rect.top + rect.bottom) / 2);
            return distance < closest.distance ? { index, distance } : closest;
          }, { index: null, distance: Infinity }).index;
        }
        rows.forEach((row, index) => row.classList.toggle("section-drop-target", moved && index === next && next !== from));
        target = next;
      }

      function autoScroll() {
        if (!moved) return;
        const edge = 60;
        const speed = pointerY < edge ? -12 : pointerY > window.innerHeight - edge ? 12 : 0;
        if (speed) {
          window.scrollBy(0, speed);
          updateTarget();
          scrollFrame = requestAnimationFrame(autoScroll);
        } else {
          scrollFrame = null;
        }
      }

      function onMove(moveEvent) {
        pointerX = moveEvent.clientX;
        pointerY = moveEvent.clientY;
        if (Math.hypot(pointerX - event.clientX, pointerY - event.clientY) > 5) moved = true;
        updateTarget();
        if (moved && scrollFrame === null) autoScroll();
      }

      function finish(endEvent) {
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", finish);
        handle.removeEventListener("pointercancel", finish);
        handle.removeEventListener("lostpointercapture", finish);
        if (scrollFrame !== null) cancelAnimationFrame(scrollFrame);
        source.classList.remove("section-dragging");
        rows.forEach((row) => row.classList.remove("section-drop-target"));
        if (endEvent.type === "pointerup" && moved && target !== null) onDrop(from, target);
      }

      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", finish);
      handle.addEventListener("pointercancel", finish);
      handle.addEventListener("lostpointercapture", finish);
    }

    function renderCallSheetView() {
      const song = state.songs.find((s) => s.id === selectedCallSheetId) || state.songs[0];
      if (!song) {
        selectedCallSheetId = null;
        document.getElementById("callSheetHeaderSlot").innerHTML = "";
        document.getElementById("callSheetContainer").innerHTML = "";
        return;
      }
      selectedCallSheetId = song.id;
      if (reorderingCallSheetSongId !== song.id) reorderingCallSheetSongId = null;
      const isReordering = reorderingCallSheetSongId === song.id;

      const headerSlot = document.getElementById("callSheetHeaderSlot");
      if (headerSlot) {
        headerSlot.innerHTML = buildSharedHeaderBar("callSheets", song);
      }

      document.getElementById("fontSizeDrawer").classList.toggle("hidden", !fontSizeDrawerOpen);
      document.getElementById("midiDrawer").classList.toggle("hidden", !midiDrawerOpen);
      if (midiFormSongId !== song.id) {
        updateMidiForm(song);
        midiFormSongId = song.id;
      }
      applyCallSheetFontSize();

      const sectionsHtml = song.sections
        .map((sec, sectionIndex) => {
          const isEditing = editingCallSheetSection === `${song.id}:${sectionIndex}`;
          const hintHtml =
            showPhraseCues && sec.timingHint
              ? `<div class="section-notes mt-1.5 whitespace-pre-wrap text-sm font-medium text-amber-700 dark:text-amber-300">${escapeHtml(
                  sec.timingHint
                )}</div>`
              : "";
          return `
            <div class="${isEditing ? "config-panel " : ""}rounded-xl border p-3 surface-subtle">
              ${isEditing ? `<button type="button" class="panel-close" onclick="finishEditingCallSheetSection()" aria-label="Close section editor">&times;</button>` : ""}
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="min-w-0 flex-1">
                  <h3 class="text-sm font-extrabold uppercase tracking-wider text-sky-600 dark:text-sky-400">
                    ${escapeHtml(sec.name)}
                  </h3>
                  ${sec.patch ? `<div class="section-patch mt-1 break-words text-sm font-semibold text-muted-custom">Patch: ${escapeHtml(sec.patch)}</div>` : ""}
                </div>
                <button
                  type="button"
                  class="min-h-[44px] px-2 py-2 text-xs text-muted-custom hover:text-sky-400"
                  onclick="${isEditing ? "finishEditingCallSheetSection()" : `editCallSheetSection(${sectionIndex})`}"
                  aria-label="${isEditing ? "Done editing" : "Edit section"} ${escapeHtml(sec.name)}"
                >${isEditing ? "Done" : "Edit bars"}</button>
              </div>
              <div class="mt-2">
                ${isEditing ? `
                  <label for="sectionTitleEditor" class="block text-sm font-semibold">Section title</label>
                  <input
                    id="sectionTitleEditor"
                    type="text"
                    value="${escapeHtml(sec.name)}"
                    oninput="updateCallSheetSection(${song.id}, ${sectionIndex}, 'name', this.value)"
                    class="mb-3 mt-2 w-full rounded-xl border p-3 text-base surface-card focus:border-sky-500 focus:outline-none"
                  />
                  <label for="sectionPatchEditor" class="block text-sm font-semibold">Guitar patch</label>
                  <input
                    id="sectionPatchEditor"
                    type="text"
                    value="${escapeHtml(sec.patch || "")}"
                    placeholder="e.g. Clean + shimmer"
                    oninput="updateCallSheetSection(${song.id}, ${sectionIndex}, 'patch', this.value)"
                    class="mb-3 mt-2 w-full rounded-xl border p-3 text-base surface-card focus:border-sky-500 focus:outline-none"
                  />
                  <label for="sectionChordsEditor" class="block text-sm font-semibold">
                    Bars in selected key (${escapeHtml(song.key)})
                  </label>
                  <p id="sectionEditorHelp" class="my-2 text-sm text-muted-custom">
                    Separate bars with | (e.g. C | F | G). Edit chords, add a bar with |,
                    or remove a bar and its separator. Keep repeat markers such as ||: and :||.
                    Changes save automatically on this device, not to other devices.
                  </p>
                  <textarea
                    id="sectionChordsEditor"
                    rows="5"
                    aria-describedby="sectionEditorHelp sectionSaveStatus"
                    oninput="updateCallSheetSection(${song.id}, ${sectionIndex}, 'chords', this.value)"
                    class="w-full rounded-xl border p-3 font-mono-chord text-base leading-relaxed surface-card focus:border-sky-500 focus:outline-none"
                  >${escapeHtml(sec.chords)}</textarea>
                  <label for="sectionNotesEditor" class="mt-3 block text-sm font-semibold">Section notes / cues</label>
                  <textarea
                    id="sectionNotesEditor"
                    rows="3"
                    oninput="updateCallSheetSection(${song.id}, ${sectionIndex}, 'timingHint', this.value)"
                    class="mt-2 w-full rounded-xl border p-3 text-base surface-card focus:border-sky-500 focus:outline-none"
                  >${escapeHtml(sec.timingHint || "")}</textarea>
                  <p id="sectionSaveStatus" role="status" class="mt-2 text-sm text-muted-custom"></p>
                  <button
                    type="button"
                    onclick="removeCallSheetSection(${sectionIndex})"
                    class="mt-3 min-h-[44px] rounded-xl border border-rose-400/40 px-3 py-2 text-sm font-semibold text-rose-400 hover:border-rose-400"
                    aria-label="Remove section ${escapeHtml(sec.name)}"
                  >Remove section</button>
                ` : renderBarBlocksHtml(sec.chords)}
              </div>
              ${isEditing ? "" : hintHtml}
            </div>
          `;
        })
        .join("");

      document.getElementById("callSheetContainer").innerHTML = `
        <div class="${isReordering ? "config-panel " : ""}rounded-2xl border p-4 surface-card shadow-sm">
          ${isReordering ? `
            <button type="button" class="panel-close" onclick="toggleSectionReordering()" aria-label="Close section reordering">&times;</button>
            <p class="mb-3 text-sm text-muted-custom">Drag a handle onto another section, or use the arrows. Changes save automatically.</p>
            <div id="sectionReorderList" class="grid gap-2">
              ${song.sections.map((sec, index) => `
                <div data-reorder-index="${index}" class="section-reorder-row flex items-center gap-2 rounded-xl border p-2 surface-subtle">
                  <button type="button" onpointerdown="startReorderDrag(event, ${index}, 'sectionReorderList', moveCallSheetSection)"
                    aria-label="Drag ${escapeHtml(sec.name || `section ${index + 1}`)} to reorder"
                    title="Drag to reorder" class="section-drag-handle min-h-[44px] min-w-[44px] rounded-lg text-xl text-muted-custom">☰</button>
                  <span class="min-w-0 flex-1 break-words font-semibold">${escapeHtml(sec.name || `Section ${index + 1}`)}</span>
                  <button id="moveSection-${index}--1" type="button" onclick="moveCallSheetSection(${index}, ${index - 1}, -1)"
                    aria-label="Move ${escapeHtml(sec.name || `section ${index + 1}`)} up" title="Move up"
                    ${index === 0 ? "disabled" : ""}
                    class="min-h-[44px] min-w-[44px] rounded-lg text-muted-custom hover:bg-sky-500/20 disabled:opacity-30">↑</button>
                  <button id="moveSection-${index}-1" type="button" onclick="moveCallSheetSection(${index}, ${index + 1}, 1)"
                    aria-label="Move ${escapeHtml(sec.name || `section ${index + 1}`)} down" title="Move down"
                    ${index === song.sections.length - 1 ? "disabled" : ""}
                    class="min-h-[44px] min-w-[44px] rounded-lg text-muted-custom hover:bg-sky-500/20 disabled:opacity-30">↓</button>
                </div>
              `).join("")}
            </div>
          ` : `<div class="grid gap-2.5 md:grid-cols-2">${sectionsHtml}</div>`}
          <button
            type="button"
            onclick="addCallSheetSection()"
            class="mt-3 min-h-[44px] rounded-xl border px-3 py-2 text-sm font-semibold text-muted-custom hover:border-sky-500 surface-subtle"
          >+ Add section</button>
          <button id="reorderSectionsBtn" type="button" onclick="toggleSectionReordering()"
            aria-pressed="${isReordering}" ${song.sections.length < 2 && !isReordering ? "disabled" : ""}
            class="mt-3 min-h-[44px] rounded-xl border px-3 py-2 text-sm font-semibold text-muted-custom hover:border-sky-500 disabled:opacity-30 surface-subtle"
          >${isReordering ? "Done reordering" : "Reorder sections"}</button>
        </div>
      `;
    }

    // =========================================================================
    // 5. WEB AUDIO METRONOME / TAP TEMPO
    // =========================================================================
    // Web Audio Click Track
    let audioCtx = null;
    let metroTimer = null;
    let metroPlaying = false;
    let currentBeat = 0;
    let tapTimes = [];

    function renderBeatDots() {
      const beats = Number(document.getElementById("timeSigSelect").value) || 4;
      const container = document.getElementById("beatDots");
      container.innerHTML = Array.from({ length: beats }, (_, i) => {
        const active = metroPlaying && currentBeat === i;
        return `<span class="h-3.5 w-3.5 rounded-full transition ${
          active
            ? i === 0
              ? "scale-125 bg-amber-400 shadow"
              : "scale-110 bg-sky-500 shadow"
            : "bg-slate-400/30"
        }"></span>`;
      }).join("");
    }

    function playClickSound(isAccent) {
      try {
        if (!audioCtx) {
          audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        }
        if (audioCtx.state === "suspended") audioCtx.resume();
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = "triangle";
        osc.frequency.value = isAccent ? 1050 : 720;
        gain.gain.setValueAtTime(0.18, audioCtx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.06);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start();
        osc.stop(audioCtx.currentTime + 0.065);
      } catch (err) {
        console.error("Click audio error:", err);
      }
    }

    function startMetronome() {
      stopMetronome();
      const bpm = Math.min(240, Math.max(35, Number(document.getElementById("bpmInput").value) || 100));
      const beatsPerBar = Number(document.getElementById("timeSigSelect").value) || 4;
      const intervalMs = (60 / bpm) * 1000;

      metroPlaying = true;
      currentBeat = 0;
      document.getElementById("metroPlayIcon").textContent = "■";
      document.getElementById("metroPlayLabel").textContent = "Stop Click";

      const tick = () => {
        playClickSound(currentBeat === 0);
        renderBeatDots();
        currentBeat = (currentBeat + 1) % beatsPerBar;
      };

      tick();
      metroTimer = setInterval(tick, intervalMs);
    }

    function stopMetronome() {
      metroPlaying = false;
      clearInterval(metroTimer);
      metroTimer = null;
      currentBeat = 0;
      document.getElementById("metroPlayIcon").textContent = "▶";
      document.getElementById("metroPlayLabel").textContent = "Start Click";
      renderBeatDots();
    }

    function toggleMetronomeDrawer() {
      const drawer = document.getElementById("metronomeDrawer");
      drawer.classList.toggle("hidden");
      renderBeatDots();
    }

    document.getElementById("metroPlayBtn").addEventListener("click", () => {
      if (metroPlaying) stopMetronome();
      else startMetronome();
    });
    document.getElementById("bpmInput").addEventListener("change", () => {
      if (metroPlaying) startMetronome();
    });
    document.getElementById("timeSigSelect").addEventListener("change", () => {
      renderBeatDots();
      if (metroPlaying) startMetronome();
    });
    document.getElementById("tapTempoBtn").addEventListener("click", () => {
      const now = performance.now();
      tapTimes = tapTimes.filter((t) => now - t < 2500);
      tapTimes.push(now);
      if (tapTimes.length >= 2) {
        let sum = 0;
        for (let i = 1; i < tapTimes.length; i++) sum += tapTimes[i] - tapTimes[i - 1];
        const avgMs = sum / (tapTimes.length - 1);
        const tappedBpm = Math.min(240, Math.max(35, Math.round(60000 / avgMs)));
        document.getElementById("bpmInput").value = tappedBpm;
      if (metroPlaying) startMetronome();
    }
    playClickSound(true);
  });

  // =========================================================================
    // In switchTab(tabName)
    function switchTab(tabName) {
      if (tabName === "callSheets" && state.songs.length === 0) {
        showToast("Add a song before opening call sheets.");
        return;
      }
      settingsMenuOpen = false;
      songPickerOpen = false;
      activeTab = tabName;
      if (tabName === "tracker") {
        stopMetronome();
        document.getElementById("metronomeDrawer").classList.add("hidden");
      }
      syncHeaderVisibilityForTab(tabName);
      const mainContent = document.getElementById("mainContent");
      const trackerView = document.getElementById("trackerView");
      const callView = document.getElementById("callSheetsView");

      if (tabName === "tracker") {
        if (mainContent) mainContent.classList.remove("hidden");
        trackerView.classList.remove("hidden");
        callView.classList.add("hidden");
        renderTrackerHeader();
      } else {
        if (mainContent) mainContent.classList.add("hidden");
        callView.classList.remove("hidden");
        trackerView.classList.add("hidden");
        renderCallSheetView();
        sendCurrentSongMidi();
      }
    }

    function openCallSheetForSong(id) {
      selectedCallSheetId = id;
      songPickerOpen = false;
      switchTab("callSheets");
      window.scrollTo({ top: 0, behavior: "smooth" });
    }

    function selectCallSheetSong(id) {
      selectedCallSheetId = Number(id);
      songPickerOpen = false;
      renderCallSheetView();
      sendCurrentSongMidi();
    }

    function stepCallSheetSong(delta) {
      songPickerOpen = false;
      settingsMenuOpen = false;
      const songs = state.songs;
      if (!Array.isArray(songs) || songs.length === 0) return;

      const orderedSongs = songs;
      const currentIdx = orderedSongs.findIndex((s) => s.id === selectedCallSheetId);
      const safeIdx = currentIdx === -1 ? 0 : currentIdx;
      const nextIdx = (safeIdx + delta + orderedSongs.length) % orderedSongs.length;
      selectedCallSheetId = orderedSongs[nextIdx].id;
      renderCallSheetView();
      sendCurrentSongMidi();
    }

    document.addEventListener("click", (e) => {
      if (!e.target.isConnected) return;
      const activeHeader = document.getElementById(activeTab === "callSheets" ? "callSheetHeaderSlot" : "trackerHeaderSlot");
      const settingsId = activeTab === "callSheets" ? "callSheetSettings" : "trackerSettings";
      if (settingsMenuOpen && !activeHeader.querySelector(`#${settingsId}Menu`)?.contains(e.target) &&
          !activeHeader.querySelector(`#${settingsId}Btn`)?.contains(e.target)) {
        settingsMenuOpen = false;
        renderActiveHeader();
      } else if (songPickerOpen && !activeHeader.querySelector("#songPickerMenu")?.contains(e.target) &&
          !activeHeader.querySelector("#songPickerBtn")?.contains(e.target)) {
        songPickerOpen = false;
        renderActiveHeader();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || (!settingsMenuOpen && !songPickerOpen)) return;
      const buttonId = settingsMenuOpen
        ? (activeTab === "callSheets" ? "callSheetSettingsBtn" : "trackerSettingsBtn")
        : "songPickerBtn";
      settingsMenuOpen = false;
      songPickerOpen = false;
      renderActiveHeader();
      document.getElementById(buttonId)?.focus();
    });

    function syncHeaderVisibilityForTab(tabName) {
      const mainHeader = document.getElementById("mainHeader");
      if (mainHeader) {
        mainHeader.classList.toggle("hidden", tabName === "callSheets");
      }
    }

    function applyStageMode() {
      state.stageMode = true;
      document.body.classList.add("stage-mode");
    }

    applyStageMode();
    document.getElementById("callSheetControls").appendChild(document.getElementById("metronomeDrawer"));
    renderBeatDots();
    switchTab("tracker");
    renderTrackerTable();
    renderCallSheetView();
    void restoreMidiConnection();
