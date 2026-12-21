
/*
 * J.A.R.V.I.S. — Version 0.3
 * Central Controller
 *
 * FEATURES
 * - Voice-first interaction
 * - British English speech output
 * - Notes containers
 * - Notes Focus Mode
 * - Checklist item management
 * - Dashboard panel controls
 * - Local persistent memory
 * - Recent activity
 * - Basic natural command recognition
 *
 * AI integration will be added separately.
 */

// ========================================
// 1. CORE SETTINGS AND STORAGE
// ========================================

const $ = selector => document.querySelector(selector);

const STORAGE = {
  notes: "jarvis_notes_v1",
  activity: "jarvis_activity_v1",
  voice: "jarvis_voice_enabled_v1"
};

function createId() {
  if (crypto.randomUUID) return crypto.randomUUID();

  return "jarvis-" + Date.now() + "-" +
    Math.random().toString(36).slice(2);
}

function readStorage(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch (error) {
    console.error("Storage read failed:", error);
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (error) {
    console.error("Storage write failed:", error);
    return false;
  }
}

// ========================================
// 2. SYSTEM STATE
// ========================================

let notes = [];
let activity = [];
let focusedNoteId = null;

let voiceEnabled = readStorage(STORAGE.voice, true);
let isListening = false;
let availableVoices = [];

const speechEngine = window.speechSynthesis;

const PANEL_IDS = [
  "diagnosticsPanel",
  "activityPanel",
  "notesPanel",
  "modulesPanel"
];

// ========================================
// 3. RESPONSE AND DISPLAY
// ========================================

function showResponse(message, shouldSpeak = true) {
  $("#response").textContent = message;
  $("#systemMessage").textContent = "Response ready.";

  if (shouldSpeak) {
    speak(message);
  }
}

// ========================================
// 4. LIVE CLOCK
// ========================================

function updateClock() {
  const now = new Date();

  $("#clock").textContent =
    now.toLocaleTimeString("en-GB");

  $("#date").textContent =
    now.toLocaleDateString("en-GB", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric"
    }).toUpperCase();
}

updateClock();
setInterval(updateClock, 1000);

// ========================================
// 5. NOTES DATABASE
// ========================================

function createContainer(title, items = []) {
  return {
    id: createId(),
    title,
    created: new Date().toISOString(),
    updated: new Date().toISOString(),

    items: items.map(item => ({
      id: createId(),
      text: typeof item === "string" ? item : item.text,
      done: typeof item === "object"
        ? Boolean(item.done)
        : false
    }))
  };
}

// Upgrade previous prototype notes without discarding them.

function loadNotes() {
  const saved = readStorage(STORAGE.notes, []);

  if (!Array.isArray(saved)) return [];

  const upgraded = saved.map((entry, index) => {

    // Already a container.
    if (Array.isArray(entry.items)) {
      return {
        id: entry.id || createId(),
        title: entry.title || "Untitled note",
        created: entry.created || new Date().toISOString(),
        updated: entry.updated || new Date().toISOString(),

        items: entry.items
          .map(item => ({
            id: item.id || createId(),
            text: String(item.text || ""),
            done: Boolean(item.done)
          }))
          .filter(item => item.text.trim())
      };
    }

    // Previous single-note format.
    if (entry.text) {
      const words = entry.text.trim().split(/\s+/);
      const title = words.slice(0, 4).join(" ");

      return createContainer(
        title || "Saved note " + (index + 1),
        [entry.text]
      );
    }

    return null;

  }).filter(Boolean);

  writeStorage(STORAGE.notes, upgraded);

  return upgraded;
}

notes = loadNotes();

function saveNotes() {
  return writeStorage(STORAGE.notes, notes);
}

// ========================================
// 6. CREATE AND MANAGE CONTAINERS
// ========================================

function findNoteByTitle(title) {
  const query = normalise(title);

  if (!query) return null;

  const exact = notes.filter(note =>
    normalise(note.title) === query
  );

  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;

  const partial = notes.filter(note => {
    const saved = normalise(note.title);

    return saved.includes(query) ||
      query.includes(saved);
  });

  return partial.length === 1 ? partial[0] : null;
}

function createNewNote(title) {
  if (findNoteByTitle(title)) return null;

  const note = createContainer(title);

  notes.push(note);

  if (!saveNotes()) {
    notes.pop();
    return null;
  }

  focusedNoteId = note.id;

  renderNotes();
  recordActivity("Created container: " + title);

  return note;
}

function addNoteItem(noteId, text) {
  const note = notes.find(item => item.id === noteId);

  if (!note || !text.trim()) return false;

  const newItem = {
    id: createId(),
    text: text.trim(),
    done: false
  };

  note.items.push(newItem);
  note.updated = new Date().toISOString();

  if (!saveNotes()) {
    note.items.pop();
    return false;
  }

  renderNotes();
  recordActivity("Added item to " + note.title);

  return true;
}

function toggleNoteItem(noteId, itemId) {
  const note = notes.find(item => item.id === noteId);
  if (!note) return;

  const item = note.items.find(entry => entry.id === itemId);
  if (!item) return;

  item.done = !item.done;
  note.updated = new Date().toISOString();

  saveNotes();
  renderNotes();
}

function removeNoteItem(noteId, itemId) {
  const note = notes.find(item => item.id === noteId);
  if (!note) return false;

  const oldItems = [...note.items];

  note.items = note.items.filter(
    item => item.id !== itemId
  );

  if (!saveNotes()) {
    note.items = oldItems;
    return false;
  }

  renderNotes();
  recordActivity("Removed an item from " + note.title);

  return true;
}

function deleteNote(noteId) {
  const note = notes.find(item => item.id === noteId);
  if (!note) return;

  const confirmed = window.confirm(
    'Delete "' + note.title + '" and all its items?'
  );

  if (!confirmed) return;

  const oldNotes = [...notes];

  notes = notes.filter(item => item.id !== noteId);
  focusedNoteId = null;

  if (!saveNotes()) {
    notes = oldNotes;
    return;
  }

  renderNotes();
  recordActivity("Deleted container: " + note.title);
}

// ========================================
// 7. NOTES FOCUS MODE
// ========================================

function openNote(noteId) {
  const note = notes.find(item => item.id === noteId);
  if (!note) return;

  focusedNoteId = noteId;

  showPanel("notesPanel");
  renderNotes();

  $("#systemMessage").textContent =
    "Prioritising " + note.title + ".";

  recordActivity("Opened container: " + note.title);
}

function showAllNotes() {
  focusedNoteId = null;

  renderNotes();

  $("#systemMessage").textContent =
    "All note containers are visible.";
}

function showNoteContents(note) {
  if (!note.items.length) {
    return "The container is currently empty.";
  }

  const remaining = note.items.filter(item => !item.done);
  const completed = note.items.filter(item => item.done);

  let message = note.title + ". ";

  message += remaining.length
    ? "Items remaining: " +
      remaining.map(item => item.text).join(", ") + ". "
    : "There are no outstanding items. ";

  if (completed.length) {
    message += "Completed: " +
      completed.map(item => item.text).join(", ") + ".";
  }

  return message;
}

// ========================================
// 8. SAFE HTML ELEMENT CREATION
// ========================================

function makeButton(text, className, action, label) {
  const button = document.createElement("button");

  button.type = "button";
  button.textContent = text;
  button.className = className;

  if (label) button.setAttribute("aria-label", label);

  button.addEventListener("click", action);

  return button;
}

// ========================================
// 9. NOTES DISPLAY
// ========================================

function renderNotes() {
  const list = $("#notesList");

  list.replaceChildren();

  const focused = notes.find(
    note => note.id === focusedNoteId
  );

  if (!focused && focusedNoteId) {
    focusedNoteId = null;
  }

  const activeNote = notes.find(
    note => note.id === focusedNoteId
  );

  const visibleNotes = activeNote
    ? [activeNote]
    : notes;

  $("#showAllNotesButton").hidden = !activeNote;

  if (!notes.length) {
    const empty = document.createElement("p");

    empty.className = "note-empty";
    empty.textContent =
      "No containers yet. Create one or ask JARVIS.";

    list.appendChild(empty);
    return;
  }

  visibleNotes.forEach(note => {
    const card = document.createElement("article");

    card.className = "note-card";

    if (activeNote) {
      card.classList.add("is-focused");
    }

    // Container heading.

    const header = document.createElement("div");
    header.className = "note-card-header";

    const title = makeButton(
      note.title,
      "note-title-button",
      () => openNote(note.id),
      "Open " + note.title
    );

    const count = document.createElement("span");

    count.className = "note-count";
    count.textContent = note.items.length +
      (note.items.length === 1 ? " ITEM" : " ITEMS");

    header.append(title, count);
    card.appendChild(header);

    // Compact preview.

    if (!activeNote) {
      const preview = document.createElement("p");

      preview.className = "note-preview";

      preview.textContent = note.items.length
        ? note.items.slice(0, 2)
          .map(item => item.text).join(" · ")
        : "Empty container — select to open.";

      if (note.items.length > 2) {
        preview.textContent +=
          " · +" + (note.items.length - 2) + " more";
      }

      card.appendChild(preview);
    }

    // Expanded focus view.

    if (activeNote) {
      const itemList = document.createElement("div");
      itemList.className = "note-items";

      if (!note.items.length) {
        const empty = document.createElement("p");

        empty.className = "note-card-empty";
        empty.textContent = "This container is empty.";

        itemList.appendChild(empty);
      }

      note.items.forEach(item => {
        const row = document.createElement("div");
        row.className = "note-item";

        if (item.done) row.classList.add("done");

        const check = makeButton(
          item.done ? "✓" : "○",
          "note-check",
          () => toggleNoteItem(note.id, item.id),
          item.done ? "Mark incomplete" : "Mark complete"
        );

        const itemText = document.createElement("span");

        itemText.className = "note-item-text";
        itemText.textContent = item.text;

        const remove = makeButton(
          "×",
          "note-remove",
          () => removeNoteItem(note.id, item.id),
          "Remove " + item.text
        );

        row.append(check, itemText, remove);

        itemList.appendChild(row);
      });

      card.appendChild(itemList);

      // Container action buttons.

      const actions = document.createElement("div");
      actions.className = "note-actions";

      const addButton = makeButton(
        "+ ADD ITEM",
        "small-action",
        () => {
          const value = window.prompt(
            "What should I add to " + note.title + "?"
          );

          if (value && value.trim()) {
            if (addNoteItem(note.id, value)) {
              showResponse(
                "I've added " + value + " to " + note.title + "."
              );
            }
          }
        }
      );

      const deleteButton = makeButton(
        "DELETE CONTAINER",
        "small-action",
        () => deleteNote(note.id)
      );

      actions.append(addButton, deleteButton);
      card.appendChild(actions);
    }

    list.appendChild(card);
  });
}

// ========================================
// 10. MANUAL NOTES CONTROLS
// ========================================

$("#newNoteButton").addEventListener("click", () => {
  const title = window.prompt(
    "What should we call the new container?"
  );

  if (!title || !title.trim()) return;

  const note = createNewNote(title.trim());

  if (note) {
    showPanel("notesPanel");

    showResponse(
      "I've created " + note.title +
      ". What would you like to add?"
    );
  } else {
    showResponse(
      "A container with that name already exists, or storage is unavailable."
    );
  }
});

$("#showAllNotesButton").addEventListener(
  "click",
  showAllNotes
);

// ========================================
// 11. RECENT ACTIVITY
// ========================================

activity = readStorage(STORAGE.activity, []);

if (!Array.isArray(activity)) activity = [];

function recordActivity(text) {
  activity.unshift({
    text,
    created: new Date().toISOString()
  });

  activity = activity.slice(0, 7);

  writeStorage(STORAGE.activity, activity);
  renderActivity();
}

function renderActivity() {
  const list = $("#activityList");

  list.replaceChildren();

  if (!activity.length) {
    const empty = document.createElement("li");

    empty.textContent = "No recent activity.";
    list.appendChild(empty);

    return;
  }

  activity.forEach(entry => {
    const item = document.createElement("li");

    item.textContent = entry.text;
    list.appendChild(item);
  });
}

// ========================================
// 12. DASHBOARD PANEL CONTROL
// ========================================

function showPanel(panelId) {
  const panel = document.getElementById(panelId);

  if (panel) panel.hidden = false;
}

function hidePanel(panelId) {
  const panel = document.getElementById(panelId);

  if (panel) panel.hidden = true;
}

function showEverything() {
  PANEL_IDS.forEach(showPanel);

  showAllNotes();

  $("#systemMessage").textContent =
    "All dashboard panels are visible.";

  recordActivity("Displayed all dashboard panels");
}

function hideEverything() {
  PANEL_IDS.forEach(hidePanel);

  $("#systemMessage").textContent =
    "Side panels collapsed. Central controller remains active.";

  recordActivity("Collapsed dashboard panels");
}

$("#showAllButton").addEventListener(
  "click", showEverything
);

$("#showEverythingFooter").addEventListener(
  "click", showEverything
);

document.querySelectorAll("[data-toggle-panel]").forEach(button => {
  button.addEventListener("click", () => {
    const panel = document.getElementById(
      button.dataset.togglePanel
    );

    if (!panel) return;

    panel.hidden = !panel.hidden;
  });
});

document.querySelectorAll("[data-show-panel]").forEach(button => {
  button.addEventListener("click", () => {
    showPanel(button.dataset.showPanel);
  });
});

// ========================================
// 13. TEXT NORMALISATION
// ========================================

function normalise(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanTarget(text) {
  return normalise(text)
    .replace(/^(?:the|my)\s+/, "")
    .replace(/\s+please$/, "")
    .trim();
}

// ========================================
// 14. PANEL VOICE COMMANDS
// ========================================

const panelRules = [
  {
    id: "activityPanel",
    names: ["recent activity", "activity"]
  },
  {
    id: "notesPanel",
    names: ["notes", "notebook"]
  },
  {
    id: "diagnosticsPanel",
    names: ["diagnostics", "system status"]
  },
  {
    id: "modulesPanel",
    names: ["modules", "available modules"]
  }
];

function processPanelCommand(command) {
  const match = command.match(
    /^(show|display|open|pull up|hide|close|collapse)\s+(?:the\s+)?(.+)$/i
  );

  if (!match) return false;

  const action = match[1].toLowerCase();

  const target = normalise(match[2])
    .replace(/\b(bar|panel|box|section|window)\b/g, "")
    .trim();

  const rule = panelRules.find(entry =>
    entry.names.some(name => target.includes(name))
  );

  if (!rule) return false;

  if (["hide", "close", "collapse"].includes(action)) {
    hidePanel(rule.id);

    showResponse(
      rule.names[0] + " panel hidden."
    );
  } else {
    showPanel(rule.id);

    showResponse(
      rule.names[0] + " panel displayed."
    );
  }

  return true;
}

// ========================================
// 15. BRITISH VOICE OUTPUT
// ========================================

function refreshVoices() {
  if (!speechEngine) return;

  availableVoices = speechEngine.getVoices();

  $("#speechStatus").textContent =
    availableVoices.length ? "READY" : "DEFAULT VOICE";

  $("#speechStatus").className = "good";
}

if (speechEngine) {
  refreshVoices();

  speechEngine.addEventListener(
    "voiceschanged",
    refreshVoices
  );
} else {
  $("#speechStatus").textContent = "UNAVAILABLE";
}

function getBritishVoice() {
  const voices = speechEngine
    ? speechEngine.getVoices()
    : [];

  return (
    voices.find(voice =>
      voice.lang.toLowerCase() === "en-gb" &&
      /daniel|male/i.test(voice.name)
    ) ||
    voices.find(voice =>
      voice.lang.toLowerCase().startsWith("en-gb")
    ) ||
    voices.find(voice =>
      voice.lang.toLowerCase().startsWith("en")
    ) ||
    null
  );
}

function speak(message) {
  if (!voiceEnabled || !speechEngine) return;

  try {
    speechEngine.cancel();

    const utterance =
      new SpeechSynthesisUtterance(message);

    utterance.lang = "en-GB";
    utterance.rate = 0.94;
    utterance.pitch = 0.88;
    utterance.volume = 1;

    const britishVoice = getBritishVoice();

    if (britishVoice) {
      utterance.voice = britishVoice;
    }

    utterance.onstart = () => {
      $("#systemMessage").textContent =
        "Speaking...";

      $(".reactor").classList.add("speaking");
    };

    utterance.onend = () => {
      $("#systemMessage").textContent =
        "Awaiting your instructions.";

      $(".reactor").classList.remove("speaking");
    };

    utterance.onerror = event => {
      console.warn("Speech error:", event.error);

      $("#listeningHint").textContent =
        "Speech error. Please check browser sound settings.";
    };

    speechEngine.resume();
    speechEngine.speak(utterance);

  } catch (error) {
    console.error("Voice output error:", error);
  }
}

function updateVoiceButton() {
  $("#voiceButton").textContent =
    voiceEnabled ? "VOICE: ON" : "VOICE: OFF";
}

$("#voiceButton").addEventListener("click", () => {
  voiceEnabled = !voiceEnabled;

  writeStorage(STORAGE.voice, voiceEnabled);
  updateVoiceButton();

  if (!voiceEnabled && speechEngine) {
    speechEngine.cancel();
  }

  if (voiceEnabled) {
    speak("Voice responses enabled. At your service.");
  }
});

// Direct user interaction for speech playback testing.

$("#voiceTestButton").addEventListener("click", () => {
  voiceEnabled = true;

  writeStorage(STORAGE.voice, voiceEnabled);
  updateVoiceButton();

  if (!speechEngine) {
    showResponse("Speech synthesis is unavailable.");
    return;
  }

  refreshVoices();

  speak(
    "Good afternoon. JARVIS voice system is operational. " +
    "I trust the sound meets your expectations."
  );
});

// ========================================
// 16. COMMAND ROUTER
// ========================================

function processCommand(rawText) {
  const original = String(rawText).trim();

  if (!original) return;

  const command = original
    .replace(/^jarvis[\s,:-]*/i, "")
    .trim();

  const lower = command.toLowerCase();

  recordActivity(original);

  let reply = "";

  // SHOW EVERYTHING

  if (/^(show|display|pull up|open)\s+(everything|all panels|all tabs|all dashboard panels)$/i.test(command)) {
    showEverything();

    reply = "Certainly. All dashboard panels are now visible.";
  }

  // HIDE EVERYTHING

  else if (/^(hide|close|collapse)\s+(everything|all panels|all tabs)$/i.test(command)) {
    hideEverything();

    reply = "Certainly. All side panels are now collapsed.";
  }

  // SHOW ALL NOTES

  else if (/^(show|display|open)\s+all\s+(my\s+)?notes$/i.test(command)) {
    showPanel("notesPanel");
    showAllNotes();

    reply = "All your note containers are now visible.";
  }

  // PANEL CONTROL

  else if (processPanelCommand(command)) {
    return;
  }

  // CREATE A CONTAINER

  else if (/^(create|make|start)\s+/i.test(command)) {
    let title = command.replace(
      /^(create|make|start)\s+/i, ""
    ).trim();

    title = title.replace(
      /^(?:a\s+)?(?:new\s+)?(?:note|list|container)\s+(?:(?:called|named|for)\s+)?/i,
      ""
    ).trim();

    if (!title) {
      reply = "What should I call the new container?";
    } else {
      const existing = findNoteByTitle(title);

      if (existing) {
        focusedNoteId = existing.id;
        showPanel("notesPanel");
        renderNotes();

        reply = "You already have " + existing.title +
          ". I've opened it.";
      } else {
        const note = createNewNote(title);

        if (!note) {
          reply = "I couldn't create that container. Please try again.";
        } else {
          showPanel("notesPanel");

          reply = "I've created " + note.title +
            ". What would you like to add?";
        }
      }
    }
  }

  // ADD AN ITEM

  else if (/^(add|put|include)\s+/i.test(command)) {
    const match = command.match(
      /^(?:add|put|include)\s+(.+?)\s+(?:to|in|into|on)\s+(?:my\s+)?(.+)$/i
    );

    if (!match) {
      reply = "What would you like me to add, and to which note?";
    } else {
      const itemText = match[1].trim();
      const note = findNoteByTitle(match[2]);

      if (!note) {
        reply = "I couldn't find the destination container.";
      } else if (addNoteItem(note.id, itemText)) {
        focusedNoteId = note.id;
        showPanel("notesPanel");
        renderNotes();

        reply = "I've added " + itemText +
          " to " + note.title + ".";
      } else {
        reply = "I couldn't save that item.";
      }
    }
  }

  // REMOVE AN ITEM

  else if (/^remove\s+/i.test(command)) {
    const match = command.match(
      /^remove\s+(.+?)\s+from\s+(?:my\s+)?(.+)$/i
    );

    if (!match) {
      reply = "Please tell me which item and which container.";
    } else {
      const note = findNoteByTitle(match[2]);

      if (!note) {
        reply = "I couldn't find that container.";
      } else {
        const item = note.items.find(entry =>
          normalise(entry.text) === normalise(match[1])
        );

        if (!item) {
          reply = "I couldn't find that item.";
        } else if (removeNoteItem(note.id, item.id)) {
          focusedNoteId = note.id;
          renderNotes();

          reply = "I've removed " + item.text +
            " from " + note.title + ".";
        } else {
          reply = "I couldn't remove that item.";
        }
      }
    }
  }

  // MARK AN ITEM COMPLETE

  else if (/^(mark|check off)\s+/i.test(command)) {
    const match = command.match(
      /^(?:mark|check off)\s+(.+?)(?:\s+(?:as\s+)?(?:done|complete|completed))?$/i
    );

    const found = [];

    if (match) {
      notes.forEach(note => {
        note.items.forEach(item => {
          if (
            normalise(item.text) === normalise(match[1])
          ) {
            found.push({ note, item });
          }
        });
      });
    }

    if (found.length !== 1) {
      reply = "I couldn't uniquely identify that item.";
    } else {
      const entry = found[0];

      entry.item.done = true;
      entry.note.updated = new Date().toISOString();

      saveNotes();

      focusedNoteId = entry.note.id;
      showPanel("notesPanel");
      renderNotes();

      reply = "I've marked " + entry.item.text +
        " as completed.";
    }
  }

  // OPEN / FOCUS / READ A CONTAINER

  else if (/^(open|focus|pull up|show|read)\s+/i.test(command)) {
    let target = command.replace(
      /^(open|focus(?:\s+on)?|pull up|show|read)\s+/i, ""
    ).trim();

    target = target.replace(/^my\s+/i, "");

    if (/^(notes|notebook)$/i.test(target)) {
      showPanel("notesPanel");
      showAllNotes();

      reply = "Your Notes panel is open.";
    } else {
      const note = findNoteByTitle(target);

      if (!note) {
        reply = "I couldn't find a matching note container.";
      } else {
        focusedNoteId = note.id;

        showPanel("notesPanel");
        renderNotes();

        reply = showNoteContents(note);
      }
    }
  }

  // QUICK NOTES

  else if (/^(remember|note down|save)\s+/i.test(command)) {
    const text = command.replace(
      /^(remember|note down|save)\s+(?:that\s+)?/i, ""
    ).trim();

    let quickNote = findNoteByTitle("Quick Notes");

    if (!quickNote) {
      quickNote = createNewNote("Quick Notes");
    }

    if (quickNote && addNoteItem(quickNote.id, text)) {
      reply = "I've saved that in your Quick Notes.";
    } else {
      reply = "I couldn't save that information.";
    }
  }

  // CURRENT TIME

  else if (/\b(time|clock)\b/i.test(lower)) {
    reply = "The current time is " +
      new Date().toLocaleTimeString("en-GB") + ".";
  }

  // HELP

  else if (lower === "help" || lower === "what can you do") {
    reply =
      "I can create note containers, add and remove items, " +
      "read lists, mark items as complete and manage your dashboard panels. " +
      "My external intelligence connection is still being configured.";
  }

  // IDENTITY

  else if (lower.includes("who are you")) {
    reply =
      "I am JARVIS, your personal assistant. " +
      "My systems are developing rather nicely, if I may say so.";
  }

  // FALLBACK

  else {
    reply =
      "An interesting question. My external AI intelligence " +
      "connection is not active yet. My local command and " +
      "Notes systems are operational.";
  }

  showResponse(reply);
}

// ========================================
// 17. MICROPHONE INPUT
// ========================================

const SpeechRecognition =
  window.SpeechRecognition ||
  window.webkitSpeechRecognition;

let recognition = null;

if (SpeechRecognition) {
  recognition = new SpeechRecognition();

  recognition.lang = "en-GB";
  recognition.interimResults = false;
  recognition.maxAlternatives = 3;

  $("#voiceStatus").textContent = "AVAILABLE";
  $("#voiceStatus").className = "good";

  recognition.onstart = () => {
    isListening = true;

    $("#micButton").classList.add("listening");

    $("#micLabel").textContent = "LISTENING...";

    $("#listeningHint").textContent =
      "JARVIS is listening. Speak naturally.";

    $("#systemMessage").textContent =
      "Listening to your instructions...";
  };

  recognition.onresult = event => {
    const transcript =
      event.results[0][0].transcript;

    $("#listeningHint").textContent =
      "Recognised: " + transcript;

    processCommand(transcript);
  };

  recognition.onerror = event => {
    console.warn("Microphone error:", event.error);

    $("#listeningHint").textContent =
      "Microphone issue: " + event.error +
      ". Check your browser permissions.";
  };

  recognition.onend = () => {
    isListening = false;

    $("#micButton").classList.remove("listening");

    $("#micLabel").textContent = "ACTIVATE VOICE";

    $("#systemMessage").textContent =
      "Awaiting your instructions.";
  };

  $("#micButton").addEventListener("click", () => {
    if (isListening) {
      recognition.stop();
      return;
    }

    try {
      recognition.start();
    } catch (error) {
      showResponse(
        "The microphone could not start. Please try again."
      );
    }
  });

} else {
  $("#voiceStatus").textContent = "UNAVAILABLE";
  $("#voiceStatus").className = "pending";

  $("#micButton").disabled = true;

  $("#micLabel").textContent = "VOICE UNAVAILABLE";

  $("#listeningHint").textContent =
    "This browser does not support speech recognition.";
}

// ========================================
// 18. INITIALISE JARVIS
// ========================================

renderNotes();
renderActivity();
updateVoiceButton();

$("#systemMessage").textContent =
  "All local systems initialised.";

console.log("JARVIS 0.3 successfully initialised.");
