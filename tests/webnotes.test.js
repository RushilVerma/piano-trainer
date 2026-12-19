// Run: node --test tests
import test from "node:test";
import assert from "node:assert/strict";
import { notesToSong, MAX_SECONDS } from "../frontend/js/webnotes.js";

const n = (pitchMidi, start, dur, amplitude = 0.8) => ({ pitchMidi, startTimeSeconds: start, durationSeconds: dur, amplitude });

test("notes become the song format, sorted by time then pitch", () => {
  const song = notesToSong([n(64, 1, 0.5), n(60, 0, 1), n(55, 1, 0.5)], "clip.mp3");
  assert.deepEqual(song.notes.map((x) => [x.midi, x.time]), [[60, 0], [55, 1], [64, 1]]);
  assert.equal(song.name, "clip.mp3");
  assert.equal(song.trackCount, 1);
  assert.deepEqual(song.pedal, []);
  assert.ok(song.notes.every((x) => x.track === 0 && x.duration > 0 && x.velocity > 0 && x.velocity <= 1));
});

test("loudness maps to velocity between 0.3 and 1", () => {
  const [quiet, loud] = notesToSong([n(60, 0, 1, 0), n(62, 1, 1, 1)]).notes;
  assert.equal(quiet.velocity, 0.3);
  assert.equal(loud.velocity, 1);
  assert.ok(notesToSong([n(60, 0, 1, 5)]).notes[0].velocity <= 1, "amplitude above 1 is clamped");
  assert.equal(notesToSong([n(60, 0, 1, NaN)]).notes[0].velocity, 0.3 + 0.7 * 0.6, "missing amplitude gets a middle value");
});

test("notes off the piano, negative times and broken numbers are dropped", () => {
  const song = notesToSong([n(20, 0, 1), n(109, 0, 1), n(21, 0, 1), n(108, 0, 1), n(60, -1, 1), n(NaN, 0, 1), n(60, 0, NaN), n(60.4, 2, 1)]);
  assert.deepEqual(song.notes.map((x) => x.midi), [21, 108, 60]);
});

test("very short notes get a minimum length", () => {
  assert.equal(notesToSong([n(60, 0, 0.001)]).notes[0].duration, 0.05);
});

test("no notes gives an empty song with no tracks", () => {
  const song = notesToSong([]);
  assert.deepEqual([song.notes.length, song.trackCount], [0, 0]);
});

test("the length limit is ten minutes", () => {
  assert.equal(MAX_SECONDS, 600);
});
