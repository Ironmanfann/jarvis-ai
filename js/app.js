
/*
====================================================
J.A.R.V.I.S. — CENTRAL CONTROLLER
VERSION 0.4
====================================================

SYSTEMS:
- Voice controller
- Notes and shopping lists
- Persistent local memory
- Dashboard management
- Recent activity
- Gesture Control module
- Camera activation and status
- British English speech output

GESTURE CONTROL:
- Independent module
- Camera permission management
- Two-hand tracking
- Two independent pointers
- Air-tap button selection
- Pinch and drag
- Two-hand zoom
- Scrolling

AI CONNECTION:
Not yet configured.

====================================================
*/

// ================================================
// 1. IMPORT INDEPENDENT MODULES
// ================================================

import {
  createGestureController
} from "./modules/gesture-control.js?v=5";


// ================================================
// 2. CENTRAL SETTINGS
// ================================================

const $ = selector => document.querySelector(selector);

const STORAGE = {
  notes: "jarvis_notes_v1",
  activity: "jarvis_activity_v1",
  voice: "jarvis_voice_enabled_v1"
};

const PANEL_IDS = [
  "diagnosticsPanel",
  "activityPanel",
  "notesPanel",
  "modulesPanel"
];

function createId() {

  if (window.crypto?.randomUUID) {
    return crypto.randomUUID();
  }

  return "jarvis-" + Date.now() +
    Math.random().toString(36).slice(2);
}

function readStorage(key, fallback) {

  try {

    const value = localStorage.getItem(key);

    return value ? JSON.parse(value) : fallback;

  } catch (error) {

    console.error("JARVIS storage error:", error);

    return fallback;
  }
}

function writeStorage(key, value) {

  try {

    localStorage.setItem(
      key,
      JSON.stringify(value)
    );

    return true;

  } catch (error) {

    console.error("JARVIS could not save data:", error);

    return false;
  }
}


// ================================================
// 3. SYSTEM STATE
// ================================================

let voiceEnabled = readStorage(
  STORAGE.voice,
  true
);

let notes = [];

let activity = [];

let focusedNoteId = null;

let isListening = false;

let availableVoices = [];

const speechEngine = window.speechSynthesis;

const gestureController =
  createGestureController();


// ================================================
// 4. CLOCK
// ================================================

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


// ================================================
// 5. VOICE OUTPUT
// ================================================

function refreshVoices() {

  if (!speechEngine) return;

  availableVoices = speechEngine.getVoices();

  const status = $("#speechStatus");

  if (status) {

    status.textContent =
      availableVoices.length
        ? "READY"
        : "DEFAULT VOICE";

    status.className = "good";
  }
}

if (speechEngine) {

  refreshVoices();

  speechEngine.addEventListener(
    "voiceschanged",
    refreshVoices
  );

} else if ($("#speechStatus")) {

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

      $(".reactor")?.classList.add("speaking");
    };

    utterance.onend = () => {

      $("#systemMessage").textContent =
        "Awaiting your instructions.";

      $(".reactor")?.classList.remove("speaking");
    };

    utterance.onerror = event => {

      console.warn(
        "JARVIS speech error:",
        event.error
      );

      $("#listeningHint").textContent =
        "Voice output encountered a problem.";
    };

    speechEngine.resume();

    speechEngine.speak(utterance);

  } catch (error) {

    console.error("Voice failure:", error);
  }
}

function updateVoiceButton() {

  const button = $("#voiceButton");

  if (button) {

    button.textContent =
      voiceEnabled ? "VOICE: ON" : "VOICE: OFF";
  }
}

function showResponse(message, shouldSpeak = true) {

  $("#response").textContent = message;

  $("#systemMessage").textContent =
    "Response ready.";

  if (shouldSpeak) {
    speak(message);
  }
}

$("#voiceButton")?.addEventListener(
  "click",
  () => {

    voiceEnabled = !voiceEnabled;

    writeStorage(
      STORAGE.voice,
      voiceEnabled
    );

    updateVoiceButton();

    if (!voiceEnabled && speechEngine) {

      speechEngine.cancel();

    } else if (voiceEnabled) {

      speak(
        "Voice responses enabled. At your service."
      );
    }
  }
);

$("#voiceTestButton")?.addEventListener(
  "click",
  () => {

    voiceEnabled = true;

    writeStorage(
      STORAGE.voice,
      true
    );

    updateVoiceButton();

    if (!speechEngine) {

      showResponse(
        "Your browser does not support speech synthesis."
      );

      return;
    }

    refreshVoices();

    speak(
      "Good afternoon. JARVIS voice system is operational. " +
      "I trust the sound meets your expectations."
    );
  }
);


// ================================================
// 6. NOTES DATABASE
// ================================================

function createContainer(title, items = []) {

  return {

    id: createId(),

    title,

    created: new Date().toISOString(),

    updated: new Date().toISOString(),

    items: items.map(item => ({

      id: createId(),

      text: typeof item === "string"
        ? item
        : item.text,

      done: typeof item === "object"
        ? Boolean(item.done)
        : false
    }))
  };
}

// Upgrade the original prototype notes.

function loadNotes() {

  const saved = readStorage(
    STORAGE.notes,
    []
  );

  if (!Array.isArray(saved)) {
    return [];
  }

  const upgraded = saved.map((entry, index) => {

    if (Array.isArray(entry.items)) {

      return {

        id: entry.id || createId(),

        title: entry.title || "Untitled note",

        created:
          entry.created ||
          new Date().toISOString(),

        updated:
          entry.updated ||
          new Date().toISOString(),

        items: entry.items.map(item => ({

          id: item.id || createId(),

          text: String(item.text || ""),

          done: Boolean(item.done)

        })).filter(item => item.text.trim())
      };
    }

    // Import older single-note records.

    if (entry.text) {

      const title = entry.text
        .trim()
        .split(/\s+/)
        .slice(0, 4)
        .join(" ");

      return createContainer(
        title || "Saved note " + (index + 1),
        [entry.text]
      );
    }

    return null;

  }).filter(Boolean);

  writeStorage(
    STORAGE.notes,
    upgraded
  );

  return upgraded;
}

notes = loadNotes();

function saveNotes() {

  const success = writeStorage(
    STORAGE.notes,
    notes
  );

  if (!success) {

    showResponse(
      "I couldn't save that. Browser storage may be full."
    );
  }

  return success;
}

function normalise(text) {

  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function findNoteByTitle(title) {

  const query = normalise(title)
    .replace(/^(my|the)\s+/, "");

  if (!query) return null;

  const exact = notes.filter(note =>
    normalise(note.title) === query
  );

  if (exact.length === 1) {
    return exact[0];
  }

  if (exact.length > 1) {
    return null;
  }

  const partial = notes.filter(note => {

    const saved = normalise(note.title);

    return saved.includes(query) ||
      query.includes(saved);
  });

  return partial.length === 1
    ? partial[0]
    : null;
}


// ================================================
// 7. CONTAINER MANAGEMENT
// ================================================

function createNewNote(title) {

  if (findNoteByTitle(title)) {
    return null;
  }

  const note = createContainer(title);

  notes.push(note);

  if (!saveNotes()) {

    notes.pop();

    return null;
  }

  focusedNoteId = note.id;

  renderNotes();

  recordActivity(
    "Created container: " + title
  );

  return note;
}

function addNoteItem(noteId, text) {

  const note = notes.find(
    item => item.id === noteId
  );

  if (!note || !text.trim()) {
    return false;
  }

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

  recordActivity(
    "Added item to " + note.title
  );

  return true;
}

function toggleNoteItem(noteId, itemId) {

  const note = notes.find(
    item => item.id === noteId
  );

  if (!note) return;

  const item = note.items.find(
    entry => entry.id === itemId
  );

  if (!item) return;

  item.done = !item.done;

  note.updated = new Date().toISOString();

  saveNotes();

  renderNotes();
}

function removeNoteItem(noteId, itemId) {

  const note = notes.find(
    item => item.id === noteId
  );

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

  recordActivity(
    "Removed an item from " + note.title
  );

  return true;
}

function deleteNote(noteId) {

  const note = notes.find(
    item => item.id === noteId
  );

  if (!note) return;

  if (!window.confirm(
    'Delete "' + note.title +
    '" and all its items?'
  )) {
    return;
  }

  const oldNotes = [...notes];

  notes = notes.filter(
    item => item.id !== noteId
  );

  focusedNoteId = null;

  if (!saveNotes()) {

    notes = oldNotes;

    return;
  }

  renderNotes();

  recordActivity(
    "Deleted container: " + note.title
  );
}


// ================================================
// 8. NOTES FOCUS MODE
// ================================================

function openNote(noteId) {

  const note = notes.find(
    item => item.id === noteId
  );

  if (!note) return;

  focusedNoteId = noteId;

  showPanel("notesPanel");

  renderNotes();

  $("#systemMessage").textContent =
    "Prioritising " + note.title + ".";

  recordActivity(
    "Opened container: " + note.title
  );
}

function showAllNotes() {

  focusedNoteId = null;

  renderNotes();

  $("#systemMessage").textContent =
    "All note containers are visible.";
}

function describeNote(note) {

  if (!note.items.length) {
    return note.title +
      " is currently empty.";
  }

  const remaining = note.items.filter(
    item => !item.done
  );

  const completed = note.items.filter(
    item => item.done
  );

  let message = note.title + ". ";

  message += remaining.length
    ? "Outstanding items: " +
      remaining.map(item => item.text).join(", ") + ". "
    : "There are no outstanding items. ";

  if (completed.length) {

    message += "Completed items: " +
      completed.map(item => item.text).join(", ");
  }

  return message;
}


// ================================================
// 9. CREATE SAFE DISPLAY ELEMENTS
// ================================================

function makeButton(text, className, action, label) {

  const button = document.createElement("button");

  button.type = "button";

  button.textContent = text;

  button.className = className;

  if (label) {
    button.setAttribute(
      "aria-label",
      label
    );
  }

  button.addEventListener(
    "click",
    action
  );

  return button;
}


// ================================================
// 10. RENDER NOTES
// ================================================

function renderNotes() {

  const list = $("#notesList");

  if (!list) return;

  list.replaceChildren();

  const activeNote = notes.find(
    note => note.id === focusedNoteId
  );

  if (!activeNote && focusedNoteId) {
    focusedNoteId = null;
  }

  const focused = notes.find(
    note => note.id === focusedNoteId
  );

  const visibleNotes = focused
    ? [focused]
    : notes;

  $("#showAllNotesButton").hidden =
    !focused;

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

    card.dataset.gestureDraggable = "true";

    if (focused) {
      card.classList.add("is-focused");
    }

    // HEADER

    const header = document.createElement("div");

    header.className = "note-card-header";

    const title = makeButton(
      note.title,
      "note-title-button",
      () => openNote(note.id)
    );

    const count = document.createElement("span");

    count.className = "note-count";

    count.textContent =
      note.items.length +
      (note.items.length === 1
        ? " ITEM"
        : " ITEMS");

    header.append(title, count);

    card.appendChild(header);

    // NORMAL PREVIEW

    if (!focused) {

      const preview = document.createElement("p");

      preview.className = "note-preview";

      preview.textContent = note.items.length
        ? note.items.slice(0, 2)
          .map(item => item.text)
          .join(" · ")
        : "Empty container — select to open.";

      if (note.items.length > 2) {

        preview.textContent +=
          " · +" + (note.items.length - 2) + " more";
      }

      card.appendChild(preview);
    }

    // EXPANDED VIEW

    if (focused) {

      const itemList = document.createElement("div");

      itemList.className = "note-items";

      if (!note.items.length) {

        const empty = document.createElement("p");

        empty.className = "note-card-empty";

        empty.textContent =
          "This container is empty.";

        itemList.appendChild(empty);
      }

      note.items.forEach(item => {

        const row = document.createElement("div");

        row.className = "note-item";

        if (item.done) {
          row.classList.add("done");
        }

        const check = makeButton(
          item.done ? "✓" : "○",
          "note-check",
          () => toggleNoteItem(note.id, item.id)
        );

        const text = document.createElement("span");

        text.className = "note-item-text";

        text.textContent = item.text;

        const remove = makeButton(
          "×",
          "note-remove",
          () => removeNoteItem(note.id, item.id)
        );

        row.append(check, text, remove);

        itemList.appendChild(row);
      });

      card.appendChild(itemList);

      // ACTIONS

      const actions = document.createElement("div");

      actions.className = "note-actions";

      const addButton = makeButton(
        "+ ADD ITEM",
        "small-action",
        () => {

          const value = window.prompt(
            "What would you like to add to " +
            note.title + "?"
          );

          if (value && value.trim()) {

            if (addNoteItem(note.id, value)) {

              showResponse(
                "I've added " + value +
                " to " + note.title + "."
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

      actions.append(
        addButton,
        deleteButton
      );

      card.appendChild(actions);
    }

    list.appendChild(card);
  });
}


// ================================================
// 11. MANUAL NOTES CONTROLS
// ================================================

$("#newNoteButton")?.addEventListener(
  "click",
  () => {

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
        "That container already exists or storage is unavailable."
      );
    }
  }
);

$("#showAllNotesButton")?.addEventListener(
  "click",
  showAllNotes
);


// ================================================
// 12. RECENT ACTIVITY
// ================================================

activity = readStorage(
  STORAGE.activity,
  []
);

if (!Array.isArray(activity)) {
  activity = [];
}

function recordActivity(text) {

  activity.unshift({

    text,

    created: new Date().toISOString()
  });

  activity = activity.slice(0, 7);

  writeStorage(
    STORAGE.activity,
    activity
  );

  renderActivity();
}

function renderActivity() {

  const list = $("#activityList");

  if (!list) return;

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


// ================================================
// 13. DASHBOARD PANELS
// ================================================

function showPanel(panelId) {

  const panel = document.getElementById(
    panelId
  );

  if (panel) {
    panel.hidden = false;
  }
}

function hidePanel(panelId) {

  const panel = document.getElementById(
    panelId
  );

  if (panel) {
    panel.hidden = true;
  }
}

function showEverything() {

  PANEL_IDS.forEach(showPanel);

  showAllNotes();

  $("#systemMessage").textContent =
    "All dashboard panels are visible.";

  recordActivity(
    "Displayed all dashboard panels"
  );
}

function hideEverything() {

  PANEL_IDS.forEach(hidePanel);

  $("#systemMessage").textContent =
    "Dashboard panels collapsed. Central controller remains active.";

  recordActivity(
    "Collapsed dashboard panels"
  );
}

$("#showAllButton")?.addEventListener(
  "click",
  showEverything
);

$("#showEverythingFooter")?.addEventListener(
  "click",
  showEverything
);

document.querySelectorAll(
  "[data-toggle-panel]"
).forEach(button => {

  button.addEventListener(
    "click",
    () => {

      const panel = document.getElementById(
        button.dataset.togglePanel
      );

      if (panel) {
        panel.hidden = !panel.hidden;
      }
    }
  );
});

document.querySelectorAll(
  "[data-show-panel]"
).forEach(button => {

  button.addEventListener(
    "click",
    () => {

      showPanel(button.dataset.showPanel);
    }
  );
});


// ================================================
// 14. GESTURE CONTROL DASHBOARD INTEGRATION
// ================================================

function createGestureDashboard() {

  const panel = $("#modulesPanel");

  if (!panel) {
    console.warn("Gesture dashboard panel unavailable.");
    return;
  }

  if ($("#gestureModuleCard")) {
    return;
  }

  const card = document.createElement("div");

  card.className = "module-card";

  card.id = "gestureModuleCard";

  const icon = document.createElement("span");

  icon.textContent = "✥";

  const information = document.createElement("div");

  const title = document.createElement("b");

  title.textContent = "Gesture Control";

  const subtitle = document.createElement("small");

  subtitle.textContent = "Camera hand tracking";

  information.append(title, subtitle);

  const button = makeButton(
    "ACTIVATE",
    "small-action",
    toggleGestureControl
  );

  button.id = "gestureToggleButton";

  card.append(icon, information, button);

  const status = document.createElement("p");

  status.id = "gestureStatusText";

  status.className = "gesture-status-text";

  status.textContent =
    "Camera inactive · Ready";

  const firstModule = panel.querySelector(
    ".module-card"
  );

  if (firstModule) {
    panel.insertBefore(card, firstModule);
  } else {
    panel.appendChild(card);
  }

  panel.appendChild(status);
}

function updateGestureDashboard(
  message,
  active,
  loading
) {

  const status = $("#gestureStatusText");

  const button = $("#gestureToggleButton");

  if (status) {

    status.textContent = message;

    status.style.color = active
      ? "#4ce7b0"
      : "";
  }

  if (button) {

    button.textContent = loading
      ? "LOADING"
      : active
        ? "DEACTIVATE"
        : "ACTIVATE";

    button.disabled = loading;
  }
}

async function toggleGestureControl() {

  if (gestureController.loading) {
    return;
  }

  if (gestureController.active) {

    await gestureController.stop();

  } else {

    // This button click initiates camera access.
    // Chrome will request permission if needed.

    await gestureController.start();
  }
}

createGestureDashboard();

window.addEventListener(
  "jarvis:gesture-status",
  event => {

    const detail = event.detail || {};

    updateGestureDashboard(
      detail.message || "UNKNOWN",
      Boolean(detail.active),
      Boolean(detail.loading)
    );
  }
);

window.addEventListener(
  "jarvis:gesture-error",
  event => {

    const message =
      event.detail?.message ||
      "Unknown camera error.";

    updateGestureDashboard(
      "Error: " + message,
      false,
      false
    );

    showResponse(
      "Gesture Control encountered a problem: " +
      message
    );
  }
);

window.addEventListener(
  "pagehide",
  () => {

    gestureController.stop();
  }
);


// ================================================
// 15. COMMAND UTILITIES
// ================================================

function cleanTarget(text) {

  return normalise(text)
    .replace(/^(my|the)\s+/, "")
    .replace(/\s+please$/, "")
    .trim();
}

function getNoteItem(note, text) {

  const target = normalise(text);

  return note.items.find(item =>
    normalise(item.text) === target
  );
}


// ================================================
// 16. PANEL VOICE COMMANDS
// ================================================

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
    entry.names.some(name =>
      target.includes(name)
    )
  );

  if (!rule) return false;

  if (
    ["hide", "close", "collapse"].includes(action)
  ) {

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


// ================================================
// 17. MAIN COMMAND ROUTER
// ================================================

function processCommand(rawText) {

  const original = String(rawText).trim();

  if (!original) return;

  const command = original
    .replace(/^jarvis[\s,:-]*/i, "")
    .trim();

  const lower = command.toLowerCase();

  recordActivity(original);

  let reply = "";


  // GESTURE ACTIVATION

  if (
    /^(activate|enable|start|turn on)\s+(the\s+)?gesture control$/i.test(command)
  ) {

    if (gestureController.active) {

      reply =
        "Gesture Control is already active.";

    } else if (gestureController.loading) {

      reply =
        "Gesture Control is already initialising.";

    } else {

      reply =
        "Activating Gesture Control. " +
        "Please allow camera access if prompted.";

      gestureController.start();
    }
  }


  // GESTURE DEACTIVATION

  else if (
    /^(deactivate|disable|stop|turn off)\s+(the\s+)?gesture control$/i.test(command)
  ) {

    gestureController.stop();

    reply =
      "Gesture Control deactivated. " +
      "Your camera is now off.";
  }


  // SHOW EVERYTHING

  else if (
    /^(show|display|pull up|open)\s+(everything|all panels|all tabs|all dashboard panels)$/i.test(command)
  ) {

    showEverything();

    reply =
      "Certainly. All dashboard panels are visible.";
  }


  // HIDE EVERYTHING

  else if (
    /^(hide|close|collapse)\s+(everything|all panels|all tabs)$/i.test(command)
  ) {

    hideEverything();

    reply =
      "Certainly. All side panels are collapsed.";
  }


  // SHOW ALL NOTES

  else if (
    /^(show|display|open)\s+all\s+(my\s+)?notes$/i.test(command)
  ) {

    showPanel("notesPanel");

    showAllNotes();

    reply =
      "All your note containers are visible.";
  }


  // PANEL CONTROL

  else if (
    processPanelCommand(command)
  ) {

    return;
  }


  // CREATE CONTAINER

  else if (
    /^(create|make|start)\s+/i.test(command)
  ) {

    let title = command.replace(
      /^(create|make|start)\s+/i,
      ""
    ).trim();

    title = title.replace(
      /^(?:a|an|new)\s+/i,
      ""
    ).trim();

    title = title.replace(
      /^(?:note|container|list)\s+(?:called|named|for)\s+/i,
      ""
    ).trim();

    if (!title) {

      reply =
        "What should I call the new container?";

    } else {

      const existing =
        findNoteByTitle(title);

      if (existing) {

        focusedNoteId = existing.id;

        showPanel("notesPanel");

        renderNotes();

        reply =
          "You already have " +
          existing.title +
          ". I've opened it.";

      } else {

        const note = createNewNote(title);

        if (note) {

          showPanel("notesPanel");

          reply =
            "I've created " + note.title +
            ". What would you like to add?";

        } else {

          reply =
            "I couldn't create that container.";
        }
      }
    }
  }


  // ADD ITEM

  else if (
    /^(add|put|include)\s+/i.test(command)
  ) {

    const match = command.match(
      /^(?:add|put|include)\s+(.+?)\s+(?:to|in|into|on)\s+(?:my\s+)?(.+)$/i
    );

    if (!match) {

      reply =
        "What should I add, and which container should I use?";

    } else {

      const itemText = match[1].trim();

      const note = findNoteByTitle(match[2]);

      if (!note) {

        reply =
          "I couldn't find the destination container.";

      } else if (
        addNoteItem(note.id, itemText)
      ) {

        focusedNoteId = note.id;

        showPanel("notesPanel");

        renderNotes();

        reply =
          "I've added " + itemText +
          " to " + note.title + ".";

      } else {

        reply =
          "I couldn't save that item.";
      }
    }
  }


  // REMOVE ITEM

  else if (
    /^remove\s+/i.test(command)
  ) {

    const match = command.match(
      /^remove\s+(.+?)\s+from\s+(?:my\s+)?(.+)$/i
    );

    if (!match) {

      reply =
        "Please specify which item and which container.";

    } else {

      const note =
        findNoteByTitle(match[2]);

      if (!note) {

        reply =
          "I couldn't find that container.";

      } else {

        const item =
          getNoteItem(note, match[1]);

        if (!item) {

          reply =
            "I couldn't find that item.";

        } else if (
          removeNoteItem(note.id, item.id)
        ) {

          focusedNoteId = note.id;

          renderNotes();

          reply =
            "I've removed " + item.text +
            " from " + note.title + ".";

        } else {

          reply =
            "I couldn't remove that item.";
        }
      }
    }
  }


  // MARK ITEM COMPLETE

  else if (
    /^(mark|check off)\s+/i.test(command)
  ) {

    const match = command.match(
      /^(?:mark|check off)\s+(.+?)(?:\s+(?:as\s+)?(?:done|complete|completed))?$/i
    );

    const found = [];

    if (match) {

      notes.forEach(note => {

        note.items.forEach(item => {

          if (
            normalise(item.text) ===
            normalise(match[1])
          ) {

            found.push({
              note,
              item
            });
          }
        });
      });
    }

    if (found.length !== 1) {

      reply =
        "I couldn't uniquely identify that item.";

    } else {

      const entry = found[0];

      entry.item.done = true;

      entry.note.updated =
        new Date().toISOString();

      saveNotes();

      focusedNoteId = entry.note.id;

      showPanel("notesPanel");

      renderNotes();

      reply =
        "I've marked " +
        entry.item.text +
        " as completed.";
    }
  }


  // OPEN / FOCUS / READ CONTAINER

  else if (
    /^(open|focus|pull up|show|read)\s+/i.test(command)
  ) {

    let target = command.replace(
      /^(open|focus(?:\s+on)?|pull up|show|read)\s+/i,
      ""
    ).trim();

    target = cleanTarget(target);

    if (
      target === "notes" ||
      target === "notebook"
    ) {

      showPanel("notesPanel");

      showAllNotes();

      reply =
        "Your Notes panel is open.";

    } else {

      const note =
        findNoteByTitle(target);

      if (!note) {

        reply =
          "I couldn't find a matching note container. Would you like me to create one?";

      } else {

        focusedNoteId = note.id;

        showPanel("notesPanel");

        renderNotes();

        reply = describeNote(note);
      }
    }
  }


  // QUICK NOTES

  else if (
    /^(remember|note down|save)\s+/i.test(command)
  ) {

    const text = command.replace(
      /^(remember|note down|save)\s+(?:that\s+)?/i,
      ""
    ).trim();

    let quickNote =
      findNoteByTitle("Quick Notes");

    if (!quickNote) {

      quickNote =
        createNewNote("Quick Notes");
    }

    if (
      quickNote &&
      addNoteItem(quickNote.id, text)
    ) {

      reply =
        "I've saved that in your Quick Notes.";

    } else {

      reply =
        "I couldn't save that information.";
    }
  }


  // TIME

  else if (
    /\b(time|clock)\b/i.test(lower)
  ) {

    reply =
      "The current time is " +
      new Date().toLocaleTimeString("en-GB") +
      ".";
  }


  // IDENTITY

  else if (
    lower.includes("who are you")
  ) {

    reply =
      "I am JARVIS, your personal assistant. " +
      "My systems are developing rather nicely, if I may say so.";
  }


  // HELP

  else if (
    lower === "help" ||
    lower === "what can you do"
  ) {

    reply =
      "I can manage your Notes, create shopping lists, " +
      "add and remove items, open dashboard panels, " +
      "and activate Gesture Control. " +
      "My full AI intelligence connection is still being configured.";
  }


  // AI NOT CONNECTED

  else {

    reply =
      "An interesting question. My external intelligence " +
      "connection isn't active yet. My local Notes, " +
      "voice and gesture systems are being developed.";
  }

  showResponse(reply);
}


// ================================================
// 18. MICROPHONE INPUT
// ================================================

const SpeechRecognition =
  window.SpeechRecognition ||
  window.webkitSpeechRecognition;

let recognition = null;

if (SpeechRecognition) {

  recognition = new SpeechRecognition();

  recognition.lang = "en-GB";

  recognition.interimResults = false;

  recognition.maxAlternatives = 3;

  if ($("#voiceStatus")) {

    $("#voiceStatus").textContent =
      "AVAILABLE";

    $("#voiceStatus").className =
      "good";
  }

  recognition.onstart = () => {

    isListening = true;

    $("#micButton")?.classList.add("listening");

    if ($("#micLabel")) {
      $("#micLabel").textContent =
        "LISTENING...";
    }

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

    console.warn(
      "Microphone error:",
      event.error
    );

    $("#listeningHint").textContent =
      "Microphone issue: " +
      event.error +
      ". Check your browser permissions.";
  };

  recognition.onend = () => {

    isListening = false;

    $("#micButton")?.classList.remove("listening");

    if ($("#micLabel")) {
      $("#micLabel").textContent =
        "ACTIVATE VOICE";
    }

    $("#systemMessage").textContent =
      "Awaiting your instructions.";
  };

  $("#micButton")?.addEventListener(
    "click",
    () => {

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
    }
  );

} else {

  if ($("#voiceStatus")) {

    $("#voiceStatus").textContent =
      "UNAVAILABLE";

    $("#voiceStatus").className =
      "pending";
  }

  if ($("#micLabel")) {

    $("#micLabel").textContent =
      "VOICE UNAVAILABLE";
  }

  if ($("#micButton")) {
    $("#micButton").disabled = true;
  }

  $("#listeningHint").textContent =
    "This browser does not support speech recognition.";
}


// ================================================
// 19. INITIALISE JARVIS
// ================================================

renderNotes();

renderActivity();

updateVoiceButton();

createGestureDashboard();

$("#systemMessage").textContent =
  "All local systems initialised.";

console.log(
  "JARVIS 0.4 successfully initialised."
);

/*
==================================================
J.A.R.V.I.S. — LIVE DEVICE DIAGNOSTICS
HOME SCREEN INTEGRATION
==================================================
*/

(() => {
  "use strict";

  const batteryValue =
    document.getElementById("batteryStatus");

  const batteryDetail =
    document.getElementById("batteryDetail");

  const networkValue =
    document.getElementById("networkStatus");

  const wifiValue =
    document.getElementById("wifiStatus");

  const connectionValue =
    document.getElementById("connectionType");

  const fpsValue =
    document.getElementById("fpsStatus");


  // ================================================
  // DIAGNOSTIC DISPLAY HELPER
  // ================================================

  function setDiagnostic(element, value, state = "pending") {
    if (!element) return;

    element.textContent = value;
    element.className = state;
  }


  // ================================================
  // BATTERY STATUS
  // ================================================

  async function initialiseBatteryStatus() {
    if (!batteryValue || !batteryDetail) return;

    if (typeof navigator.getBattery !== "function") {
      setDiagnostic(batteryValue, "UNAVAILABLE");

      batteryDetail.textContent =
        "This browser does not expose battery information.";

      return;
    }

    try {
      const battery = await navigator.getBattery();

      const updateBattery = () => {
        const percentage = Math.round(
          battery.level * 100
        );

        const charging = battery.charging;

        setDiagnostic(
          batteryValue,
          `${percentage}%`,
          percentage <= 15 && !charging
            ? "pending"
            : "good"
        );

        batteryDetail.textContent = charging
          ? "Charging"
          : "Running on battery";
      };

      updateBattery();

      battery.addEventListener(
        "levelchange",
        updateBattery
      );

      battery.addEventListener(
        "chargingchange",
        updateBattery
      );

    } catch (error) {
      console.warn(
        "JARVIS battery information unavailable:",
        error
      );

      setDiagnostic(
        batteryValue,
        "UNAVAILABLE"
      );

      batteryDetail.textContent =
        "Battery information was blocked or unavailable.";
    }
  }


  // ================================================
  // INTERNET AND CONNECTION STATUS
  // ================================================

  function updateNetworkStatus() {
    const online = navigator.onLine;

    const connection =
      navigator.connection ||
      navigator.mozConnection ||
      navigator.webkitConnection ||
      null;

    setDiagnostic(
      networkValue,
      online ? "ONLINE" : "OFFLINE",
      online ? "good" : "pending"
    );

    if (!connection) {
      setDiagnostic(
        wifiValue,
        "TYPE NOT EXPOSED"
      );

      setDiagnostic(
        connectionValue,
        "UNAVAILABLE"
      );

      return;
    }

    const rawType =
      typeof connection.type === "string"
        ? connection.type.toLowerCase()
        : "";

    if (rawType === "wifi") {
      setDiagnostic(
        wifiValue,
        "WI-FI",
        "good"
      );

    } else if (rawType === "cellular") {
      setDiagnostic(
        wifiValue,
        "CELLULAR",
        "pending"
      );

    } else if (rawType === "ethernet") {
      setDiagnostic(
        wifiValue,
        "WIRED",
        "good"
      );

    } else if (rawType === "none") {
      setDiagnostic(
        wifiValue,
        "NO CONNECTION",
        "pending"
      );

    } else {
      setDiagnostic(
        wifiValue,
        "TYPE NOT EXPOSED"
      );
    }

    const details = [];

    if (rawType) {
      details.push(rawType.toUpperCase());
    }

    if (typeof connection.effectiveType === "string") {
      details.push(
        connection.effectiveType.toUpperCase()
      );
    }

    if (
      Number.isFinite(connection.downlink) &&
      connection.downlink > 0
    ) {
      details.push(
        `${connection.downlink} MBPS`
      );
    }

    if (
      Number.isFinite(connection.rtt) &&
      connection.rtt > 0
    ) {
      details.push(
        `${Math.round(connection.rtt)} MS RTT`
      );
    }

    setDiagnostic(
      connectionValue,
      details.length
        ? details.join(" · ")
        : "DETAILS NOT EXPOSED",
      details.length ? "good" : "pending"
    );
  }


  // ================================================
  // REAL DASHBOARD FRAME RATE
  // ================================================

  let fpsFrames = 0;
  let fpsWindowStart = 0;
  let fpsAnimationId = null;

  function measureDashboardFps(timestamp) {
    if (!fpsValue) return;

    if (document.hidden) {
      fpsWindowStart = 0;
      fpsFrames = 0;

      setDiagnostic(
        fpsValue,
        "PAUSED"
      );

      fpsAnimationId =
        requestAnimationFrame(measureDashboardFps);

      return;
    }

    if (!fpsWindowStart) {
      fpsWindowStart = timestamp;
      fpsFrames = 0;
    }

    fpsFrames += 1;

    const elapsed =
      timestamp - fpsWindowStart;

    if (elapsed >= 1500) {
      const measuredFps = Math.round(
        (fpsFrames * 1000) / elapsed
      );

      setDiagnostic(
        fpsValue,
        `${measuredFps} FPS`,
        measuredFps >= 30 ? "good" : "pending"
      );

      fpsWindowStart = timestamp;
      fpsFrames = 0;
    }

    fpsAnimationId =
      requestAnimationFrame(measureDashboardFps);
  }


  // ================================================
  // INITIALISE DIAGNOSTICS
  // ================================================

  initialiseBatteryStatus();

  updateNetworkStatus();

  window.addEventListener(
    "online",
    updateNetworkStatus
  );

  window.addEventListener(
    "offline",
    updateNetworkStatus
  );

  const networkConnection =
    navigator.connection ||
    navigator.mozConnection ||
    navigator.webkitConnection ||
    null;

  networkConnection?.addEventListener?.(
    "change",
    updateNetworkStatus
  );


  // ================================================
  // START FPS MONITOR
  // ================================================

  if (fpsValue) {
    fpsAnimationId =
      requestAnimationFrame(measureDashboardFps);
  }

  document.addEventListener(
    "visibilitychange",
    () => {
      if (
        !document.hidden &&
        fpsValue &&
        fpsAnimationId === null
      ) {
        fpsWindowStart = 0;
        fpsFrames = 0;

        fpsAnimationId =
          requestAnimationFrame(measureDashboardFps);
      }
    }
  );

  window.addEventListener(
    "pagehide",
    () => {
      if (fpsAnimationId !== null) {
        cancelAnimationFrame(fpsAnimationId);
        fpsAnimationId = null;
      }
    }
  );

  console.log(
    "JARVIS live device diagnostics initialised."
  );

})();
