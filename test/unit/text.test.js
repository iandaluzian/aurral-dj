import assert from "node:assert/strict";
import { test } from "node:test";
import { nonLatin, norm, SHORT_SONG_SECONDS, sameWork, songKey, usable } from "../../lib/text.js";

test("norm ignore accents, ponctuation, parenthèses et versions", () => {
  assert.equal(norm("Beyoncé"), "beyonce");
  assert.equal(norm("Peg (Live)"), "peg");
  assert.equal(norm("Peg - 2010 Remaster"), "peg");
  assert.equal(norm("Tom & Jerry's"), "tomjerrys");
  assert.equal(norm(undefined), "");
});

test("norm garde les écritures non latines", () => {
  assert.equal(norm("ヨルシカ"), "ヨルシカ");
  assert.equal(norm("だから僕は音楽を辞めた"), norm("だから僕は音楽を辞めた"));
});

test("songKey a la forme enregistrée par la version 0.3.1", () => {
  assert.equal(songKey("Steely Dan", "Peg (Remastered)"), "steelydan|peg");
});

test("nonLatin repère les noms à romaniser", () => {
  assert.equal(nonLatin("ヨルシカ"), true);
  assert.equal(nonLatin("Beyoncé & Jay-Z"), false);
});

const song = (title, seconds = 200, artist = "Un groupe") => ({ title, seconds, artist });

test("20 vrais titres passent", () => {
  for (const title of [
    "Live and Let Die",
    "Live Forever",
    "Mix Tape Memories",
    "Coverdale Blues",
    "Undercover of the Night",
    "Session Man",
    "Demolition Man",
    "Cover Me Up",
    "Intro to Love",
    "Edited Dreams",
    "Peg",
    "Peg - 2010 Remaster",
    "Teardrop (Remastered 2019)",
    "Acoustic Alchemy",
    "Alternate Ending",
    "Kid Charlemagne [Remastered]",
    "だから僕は音楽を辞めた",
    "Dub Fever",
    "Midnight Rendezvous (feat. A Friend)",
    "Skittles and Rain",
  ])
    assert.equal(usable(song(title)), true, title);
});

test("21 titres sans intérêt sont écartés", () => {
  for (const title of [
    "Peg (Live)",
    "Peg - Live at the Forum",
    "Peg (2009 Mix)",
    "Peg - 2009 Mix",
    "Christmas in L.A.",
    "Jingle Bells",
    "Peg (previously unreleased alternate mix)",
    "Previously Unreleased Jam",
    "Peg [Instrumental]",
    "Peg (Demo)",
    "Peg (Karaoke Version)",
    "Peg (Radio Edit)",
    "Peg - Piano Version",
    "Peg (Acoustic)",
    "Peg (Re-recorded)",
    "Peg (Sped Up)",
    "Greatest Hits Medley",
    "Interlude",
    "A Tribute to Peg",
    "Peg (Outtake)",
    "Peg (Ao Vivo)",
  ])
    assert.equal(usable(song(title)), false, title);
});

test("durée, artiste et Noël", () => {
  assert.equal(usable(song("Peg", 119)), false);
  assert.equal(usable(song("Peg", 119), { minimum: SHORT_SONG_SECONDS }), true);
  assert.equal(usable(song("Peg", 541)), false);
  assert.equal(usable(song("Peg", 200, "Karaoke Universe")), false);
  assert.equal(usable({ title: "Peg", seconds: 200 }), false);
  assert.equal(usable(song("Christmas in L.A."), { christmas: true }), true);
});

test("sameWork : la même œuvre par deux interprètes, pas deux morceaux d'une même suite", () => {
  assert.ok(sameWork("Canon in D", "Canon & Gigue in D Major, P. 37 : Pachelbel: Canon"));
  assert.ok(!sameWork("Swan Lake, Op. 20: No. 1", "Swan Lake, Op. 20: Valse"));
  assert.ok(!sameWork("I Want You", "I Want You Back"));
});
