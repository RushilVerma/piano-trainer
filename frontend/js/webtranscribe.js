// Transcribing audio to notes inside the browser, with Spotify's Basic Pitch (Apache-2.0, TensorFlow.js).
// Nothing is uploaded: the audio is decoded and analysed on the visitor's own computer.
import { BasicPitch, noteFramesToTime, addPitchBendsToNoteEvents, outputToNotesPoly }
  from "https://cdn.jsdelivr.net/npm/@spotify/basic-pitch@1.0.1/+esm";
import { Midi } from "https://cdn.jsdelivr.net/npm/@tonejs/midi@2.0.28/+esm";
import { notesToSong, MAX_SECONDS } from "./webnotes.js";

const MODEL_URL = "https://cdn.jsdelivr.net/npm/@spotify/basic-pitch@1.0.1/model/model.json";
const SAMPLE_RATE = 22050; // what the model expects

// Note-finding thresholds. Basic Pitch's own defaults are onset 0.5, frame 0.3, 11 frames (127 ms).
// A higher onset threshold of 0.7 works better for piano: on two 30-second clips, matching Transkun's notes
// (same pitch, onset within 50 ms) improved from F1 0.58 to 0.66 on average, with far fewer extra notes.
// Tried: onset 0.5-0.8, frame 0.3-0.4, minimum 11-15 frames. 0.7 / 0.3 / 11 was best; 0.8 was about equal.
export const DEFAULTS = { onset: 0.7, frame: 0.3, minFrames: 11 };

let model = null; // loaded once, kept for the next song

/** Decode any audio file the browser can play to mono 22.05 kHz, the format the model needs. */
async function decodeAudio(file) {
  const bytes = await file.arrayBuffer();
  const ctx = new AudioContext();
  let decoded;
  try {
    decoded = await ctx.decodeAudioData(bytes);
  } catch {
    throw new Error("This browser can't read that audio file. Try an mp3 or wav.");
  } finally {
    ctx.close();
  }
  if (decoded.duration > MAX_SECONDS) {
    throw new Error(`That file is ${Math.round(decoded.duration / 60)} minutes long; the limit is ${MAX_SECONDS / 60} minutes.`);
  }
  const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * SAMPLE_RATE), SAMPLE_RATE);
  const source = offline.createBufferSource();
  source.buffer = decoded; // channels are mixed down to mono by the offline context
  source.connect(offline.destination);
  source.start();
  return offline.startRendering();
}

/** Returns { song, midiBlob }. onProgress(0..1) is called while the model runs. */
export async function transcribeInBrowser(file, onProgress = () => {}, options = {}) {
  const { onset, frame, minFrames } = { ...DEFAULTS, ...options };
  const audio = await decodeAudio(file);
  model ??= new BasicPitch(MODEL_URL);
  const frames = [], onsets = [], contours = [];
  await model.evaluateModel(
    audio,
    (f, o, c) => { frames.push(...f); onsets.push(...o); contours.push(...c); },
    onProgress,
  );
  const notes = noteFramesToTime(addPitchBendsToNoteEvents(
    contours, outputToNotesPoly(frames, onsets, onset, frame, minFrames)));
  const song = notesToSong(notes, file.name);

  const midi = new Midi();
  const track = midi.addTrack();
  for (const n of song.notes) track.addNote({ midi: n.midi, time: n.time, duration: n.duration, velocity: n.velocity });
  return { song, midiBlob: new Blob([midi.toArray()], { type: "audio/midi" }) };
}
