
/*
 * J.A.R.V.I.S.
 * Version 0.1
 * First working prototype
 *
 * Features:
 * - Live clock
 * - Local notes
 * - Recent activity
 * - British English voice output
 * - Microphone input where supported
 * - Basic command processing
 */

const $ = (selector) => document.querySelector(selector);

// STORAGE

const NOTES_KEY = "jarvis_notes_v1";
const ACTIVITY_KEY = "jarvis_activity_v1";
const VOICE_KEY = "jarvis_voice_enabled_v1";

function readStorage(key, fallback) {
  try {
    const saved = localStorage.getItem(key);
    return saved ? JSON.parse(saved) : fallback;
  } catch (error) {
    console.warn("Storage read failed:", error);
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

let notes = readStorage(NOTES_KEY, []);
let activity = readStorage(ACTIVITY_KEY, []);
let voiceEnabled = readStorage(VOICE_KEY, true);

// RESPONSE SYSTEM

function showResponse(message, shouldSpeak = true) {
  $("#response").textContent = message;
  $("#systemMessage").textContent = "Response ready.";

  if (shouldSpeak) {
    speak(message);
  }
}

// CLOCK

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

// VOICE OUTPUT

function speak(message) {
  if (!voiceEnabled || !("speechSynthesis" in window)) {
    return;
  }

  window.speechSynthesis.cancel();

  const speech = new SpeechSynthesisUtterance(message);

  speech.lang = "en-GB";
  speech.rate = 0.94;
  speech.pitch = 0.93;

  const voices = window.speechSynthesis.getVoices();

  const britishVoice = voices.find(
    voice => voice.lang.toLowerCase() === "en-gb"
  );

  if (britishVoice) {
    speech.voice = britishVoice;
  }

  window.speechSynthesis.speak(speech);
}

// NOTES MODULE

function saveNote(message) {
  notes.push({
    id: crypto.randomUUID(),
    text: message,
    created: new Date().toISOString()
  });

  notes = notes.slice(-100);

  if (!writeStorage(NOTES_KEY, notes)) {
    notes.pop();
    showResponse("I'm afraid I couldn't save that note. Your browser storage may be full.");
    return;
  }

  renderNotes();
  return true;
}

function renderNotes() {
  const list = $("#notesList");
  list.replaceChildren();

  if (notes.length === 0) {
    const item = document.createElement("li");
    item.textContent = "No notes stored yet.";
    list.appendChild(item);
    return;
  }

  notes.slice(-5).reverse().forEach(note => {
    const item = document.createElement("li");
    item.textContent = note.text;
    list.appendChild(item);
  });
}

// ACTIVITY MODULE

function recordActivity(message) {
  activity.unshift({
    text: message,
    created: new Date().toISOString()
  });

  activity = activity.slice(0, 7);
  writeStorage(ACTIVITY_KEY, activity);

  renderActivity();
}

function renderActivity() {
  const list = $("#activityList");
  list.replaceChildren();

  if (activity.length === 0) {
    const item = document.createElement("li");
    item.textContent = "No recent activity.";
    list.appendChild(item);
    return;
  }

  activity.forEach(entry => {
    const item = document.createElement("li");
    item.textContent = entry.text;
    list.appendChild(item);
  });
}

// COMMAND ROUTER
// The AI router will replace and expand this later.

function processCommand(rawText) {
  const original = rawText.trim();

  if (!original) return;

  const command = original
    .replace(/^jarvis[\s,:-]*/i, "")
    .trim();

  const lower = command.toLowerCase();

  recordActivity(original);

  let reply;

  // TIME

  if (/\b(time|clock)\b/.test(lower)) {
    reply =
      "The current time is " +
      new Date().toLocaleTimeString("en-GB") +
      ".";
  }

  // SAVE NOTE

  else if (
    /^(remember|note|save)(\s+down)?(\s+that)?\s+/i.test(command) ||
    /^take a note(\s+that)?\s+/i.test(command)
  ) {
    const note = command.replace(
      /^(remember|note|save)(\s+down)?(\s+that)?\s+|^take a note(\s+that)?\s+/i,
      ""
    ).trim();

    if (!note) {
      reply = "Certainly. What would you like me to write down?";
    } else if (saveNote(note)) {
      reply = "Of course. I've added that to your notes.";
    } else {
      return;
    }
  }

  // SHOW NOTES

  else if (
    /^(show|read|find|list).*\bnotes\b/.test(lower) ||
    lower === "notes"
  ) {
    reply = notes.length === 0
      ? "Your notebook is currently empty."
      : "You have " + notes.length +
        " saved notes. I've displayed your latest notes on the dashboard.";
  }

  // HELP

  else if (
    lower === "help" ||
    lower === "what can you do"
  ) {
    reply =
      "My current prototype can tell you the time, save notes and remember recent activity. My full intelligence system is still under development.";
  }

  // PERSONALITY

  else if (
    lower.includes("who are you")
  ) {
    reply =
      "I am JARVIS, your personal assistant. My intelligence is still being configured, but I assure you, the best is yet to come.";
  }

  // FALLBACK

  else {
    reply =
      "An interesting question. My external intelligence connection isn't active yet. I'm currently capable of handling basic commands and local notes. We're working on the rest.";
  }

  showResponse(reply);
}

// TEXT INPUT

$("#commandForm").addEventListener("submit", event => {
  event.preventDefault();

  const input = $("#commandInput");
  processCommand(input.value);

  input.value = "";
  input.focus();
});

// VOICE SETTINGS

function updateVoiceButton() {
  $("#voiceButton").textContent =
    voiceEnabled ? "VOICE: ON" : "VOICE: OFF";
}

$("#voiceButton").addEventListener("click", () => {
  voiceEnabled = !voiceEnabled;

  writeStorage(VOICE_KEY, voiceEnabled);
  updateVoiceButton();

  if (!voiceEnabled && "speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  } else {
    speak("Voice responses enabled.");
  }
});

// MICROPHONE INPUT

const SpeechRecognition =
  window.SpeechRecognition ||
  window.webkitSpeechRecognition;

if (SpeechRecognition) {
  $("#voiceStatus").textContent = "READY";

  const recognition = new SpeechRecognition();

  recognition.lang = "en-GB";
  recognition.interimResults = false;
  recognition.maxAlternatives = 3;

  $("#micButton").addEventListener("click", () => {
    try {
      recognition.start();
      $("#systemMessage").textContent =
        "Listening for your instructions...";

      $("#micButton").textContent = "LISTENING...";
    } catch (error) {
      showResponse(
        "The microphone is already active. Please try again."
      );
    }
  });

  recognition.onresult = event => {
    const transcript =
      event.results[0][0].transcript;

    $("#commandInput").value = transcript;

    processCommand(transcript);

    $("#commandInput").value = "";
  };

  recognition.onerror = event => {
    showResponse(
      "I couldn't access the microphone. Please check your browser permissions. " +
      event.error
    );
  };

  recognition.onend = () => {
    $("#micButton").textContent = "🎙 SPEAK";
    $("#systemMessage").textContent =
      "Awaiting your instructions.";
  };

} else {
  $("#voiceStatus").textContent = "UNAVAILABLE";

  $("#micButton").addEventListener("click", () => {
    showResponse(
      "Voice recognition isn't supported here. Please use the text command box."
    );
  });
}

// DASHBOARD NAVIGATION

document.querySelectorAll(".nav-button").forEach(button => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".nav-button")
      .forEach(item => item.classList.remove("active"));

    button.classList.add("active");

    const module = button.dataset.module;

    if (module === "Notes") {
      $("#notesList").scrollIntoView({
        behavior: "smooth",
        block: "center"
      });
    } else if (module === "Voice") {
      $("#commandInput").focus();
    } else if (module !== "Overview") {
      showResponse(
        module +
        " is currently being developed. Its independent module will be added in a future update."
      );
    }
  });
});

// START JARVIS

renderNotes();
renderActivity();
updateVoiceButton();

$("#voiceStatus").textContent =
  SpeechRecognition ? "READY" : "UNAVAILABLE";

console.log("JARVIS 0.1 successfully initialised.");
